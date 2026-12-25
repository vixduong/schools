"""A Preschool child's health record (docs/slices/6-slice-3.md), for the homeroom teachers of the
child's class and the principal board: allergies, conditions and diet, height and weight, one child
at a time or the whole class. The app keeps the figures and judges none. Whether something may be
written is the database's to say too (migration 0011): a view asks it first, so that no refused
statement carries a child's health into the database's log."""

from django.db.models import Exists, F, OuterRef
from django.shortcuts import get_object_or_404
from django.utils import timezone
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import status
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.generics import GenericAPIView
from rest_framework.permissions import SAFE_METHODS
from rest_framework.response import Response

from accounts.permissions import HasMembership
from audit import log as audit
from permissions.actor import Actor
from permissions.drf import Can, CanPermission
from permissions.engine import can, visible_students
from permissions.matrix import Scope
from schools.models import Enrollment, Level, Student
from schools.views import database_rules
from timetable.views import roster, sheet_misfit

from . import health_serializers as serializers
from .models import Growth, HealthCondition
from .views import (
    ClassDayView,
    ask_first,
    class_in_url,
    is_open,
    lock_child,
    lock_day,
    lock_enrollments,
)


def reaches(request, action, child, read=False):
    """As the principal board, or as a homeroom teacher of the Preschool class the child is in
    today: the record of a child who moved up is not for the teachers of another Level, and a
    Guardian reads it in the portal. `read`: as `can`'s."""
    actor = Actor.of(request)
    if can(actor, action, child, read=read, scope=Scope.SCHOOL):
        return True
    in_preschool = Enrollment.objects.in_force().filter(
        student=child, school_class__grade__level__kind=Level.Kind.PRESCHOOL
    )
    may = can(actor, action, child, read=read, scope=Scope.HOMEROOM_CLASS)
    return may and in_preschool.exists()


def conditions_of(child):
    """All of them, those in force first."""
    rows = HealthCondition.objects.filter(student=child)
    names = ("by__account", "accepted_by__account", "ended_by__account")
    return rows.select_related(*names).order_by(F("ended_on").desc(nulls_first=True), "kind", "id")


def growth_as_it_stands():
    """Of each child and day, the measurement nothing corrects."""
    later = Growth.objects.filter(corrects=OuterRef("pk"))
    return Growth.objects.filter(~Exists(later)).select_related("by__account").order_by("on", "id")


def add_condition(request, child, given, *, proposed):
    """A new condition of the child, by the member; the one it corrects ends with it."""
    by, corrects = request.membership, given.get("corrects_id")
    with database_rules():
        lock_child(child, timezone.localdate())
        refusal = ("health_condition_refusal", child.school_id, child.pk, by.pk, proposed)
        ask_first(*refusal, given["from_on"], corrects)
        created = HealthCondition.objects.create(
            school=request.school,
            student=child,
            by=by,
            accepted_by=None if proposed else by,
            **given,
        )
        if corrects:
            HealthCondition.objects.filter(pk=corrects).update(
                ended_on=timezone.localdate(), ended_by=by
            )
    return created


class ChildHealthView(GenericAPIView):
    """Base of the views of one child's health record, for staff."""

    permission_classes = [HasMembership]

    def get_student(self):
        child = get_object_or_404(Student, pk=self.kwargs["pk"])
        reading = self.request.method in SAFE_METHODS
        if not reaches(
            self.request, "child_health.view" if reading else "child_health.write", child
        ):
            raise PermissionDenied
        return child


class HealthRecordView(ChildHealthView):
    """The whole record of a child. Every read is logged, of an empty one too: an entry does not say
    whether there is something in it."""

    serializer_class = serializers.HealthRecordSerializer

    def get(self, request, pk):
        child = self.get_student()
        audit.record("child_health.view", child)
        child.can_write = reaches(request, "child_health.write", child)
        child.conditions = conditions_of(child)
        child.growth = growth_as_it_stands().filter(student=child)
        return Response(self.get_serializer(child).data)


class HealthConditionsView(ChildHealthView):
    """Writes an allergy, a condition or a diet of a child, on the class's screens from that moment.
    One with `corrects` takes the place of one in force."""

    serializer_class = serializers.HealthConditionSerializer

    @extend_schema(
        responses={
            201: serializers.HealthConditionSerializer,
            400: serializers.HealthConditionRefusedSerializer,
        }
    )
    def post(self, request, pk):
        child = self.get_student()
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        created = add_condition(request, child, body.validated_data, proposed=False)
        return Response(self.get_serializer(created).data, status=status.HTTP_201_CREATED)


class ChangeConditionView(GenericAPIView):
    """Base of what changes a condition: its row, held so that two changes take turns. One of a
    child the member has no right on is a 404, as one that does not exist."""

    permission_classes = [HasMembership]
    serializer_class = None

    def change(self, request, pk):
        raise NotImplementedError

    @extend_schema(
        request=None, responses={204: None, 400: serializers.HealthConditionRefusedSerializer}
    )
    def post(self, request, pk):
        found = HealthCondition.objects.select_related("student").filter(pk=pk).first()
        if found is None or not reaches(request, "child_health.write", found.student):
            raise NotFound
        with database_rules():
            self.change(request, HealthCondition.objects.select_for_update(no_key=True).get(pk=pk))
        return Response(status=status.HTTP_204_NO_CONTENT)


class EndConditionView(ChangeConditionView):
    """Ends a condition, at once and for good; it stays on the record with who ended it. One already
    ended stays as it is."""

    def change(self, request, row):
        if row.ended_on is None:
            HealthCondition.objects.filter(pk=row.pk).update(
                ended_on=timezone.localdate(), ended_by=request.membership
            )


class AcceptConditionView(ChangeConditionView):
    """Staff accept what a Guardian said. One already accepted stays as it is."""

    def change(self, request, row):
        if row.ended_on is not None:
            raise ValidationError({"constraint": ["healthcondition_ended_once"]})
        if row.proposed:
            HealthCondition.objects.filter(pk=row.pk).update(accepted_by=request.membership)


class ChildGrowthView(ChildHealthView):
    """Writes a child's height and weight of a day, up to 7 days after it. One with `corrects`
    replaces the measurement of that day, however long ago."""

    serializer_class = serializers.GrowthInputSerializer

    @extend_schema(
        responses={201: serializers.GrowthSerializer, 400: serializers.GrowthRefusedSerializer}
    )
    def post(self, request, pk):
        child = self.get_student()
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        given = body.validated_data
        with database_rules():
            lock_child(child, given["on"])
            ask_first("growth_refusal", child.school_id, pk, given["on"], given["corrects_id"])
            created = Growth.objects.create(
                school=request.school, student=child, by=request.membership, **given
            )
        return Response(serializers.GrowthSerializer(created).data, status=status.HTTP_201_CREATED)


class CanUseClassGrowth(CanPermission):
    """`child_health.view` on the class to read its sheet, `child_health.write` to save it."""

    def has_permission(self, request, view):
        action = "child_health.view" if request.method in SAFE_METHODS else "child_health.write"
        return Can(action, class_in_url)().has_permission(request, view)


ON = OpenApiParameter("on", OpenApiTypes.DATE, description="default today")


class ClassGrowthView(ClassDayView):
    """Measuring a Preschool class: GET its children of a day with each one's measurement; PUT those
    of any of them, all or nothing, up to 7 days after it. A change is a correction. A child who has
    left the class since is another's, and not on the sheet."""

    permission_classes = [HasMembership, CanUseClassGrowth]
    serializer_class = serializers.SaveGrowthSerializer

    def date_asked(self):
        return self.request.query_params.get("on", str(timezone.localdate()))

    def children(self, request, klass, on, action):
        """[(id, name)]: in the class that day, and whose health the member reaches today."""
        reached = set(visible_students(Actor.of(request), action).values_list("pk", flat=True))
        students = roster(klass, on, Growth.objects.none())
        return [(pk, name) for pk, name, _ in students if pk in reached]

    def sheet(self, request, klass, on):
        students = self.children(request, klass, on, "child_health.view")
        growth = growth_as_it_stands().filter(student__in=[pk for pk, _ in students])
        measured = {row.student_id: row for row in growth.filter(on=on)}
        earlier = growth.filter(on__lt=on, height_cm__isnull=False).order_by("student_id", "-on")
        last = {row.student_id: row for row in earlier.distinct("student_id")}
        if measured or last:
            audit.record("child_health.view", klass, {"on": on})
        body = {
            "school_class": klass.pk,
            "class_name": klass.name,
            "on": on,
            "can_write": is_open(on) and can(Actor.of(request), "child_health.write", klass),
            "students": [
                {"id": pk, "name": name, "measured": measured.get(pk), "last": last.get(pk)}
                for pk, name in students
            ],
        }
        return Response(serializers.GrowthSheetSerializer(body).data)

    @extend_schema(
        parameters=[ON],
        responses={
            200: serializers.GrowthSheetSerializer,
            400: serializers.GrowthSheetRefusedSerializer,
        },
    )
    def get(self, request, pk):
        return self.sheet(request, *self.day())

    @extend_schema(
        parameters=[ON],
        request=serializers.SaveGrowthSerializer,
        responses={
            200: serializers.GrowthSheetSerializer,
            400: serializers.GrowthSheetRefusedSerializer,
        },
    )
    def put(self, request, pk):
        klass, on = self.open_day()
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        given = body.validated_data["measurements"]
        ids = [entry["student"] for entry in given]
        with database_rules():
            lock_day(klass, ids)
            lock_enrollments(ids)
            students = self.children(request, klass, on, "child_health.write")
            # Who was not measured is left out: nobody is missing.
            refusal = sheet_misfit([(pk, name, False) for pk, name in students], ids)
            refusal = refusal or self.save(request, on, given)
        if refusal:  # not a ValidationError, which would turn the ids into text
            return Response(refusal, status=status.HTTP_400_BAD_REQUEST)
        return self.sheet(request, klass, on)

    @staticmethod
    def save(request, on, given):
        """Adds the measurements that differ; or nothing, returning those that changed meanwhile."""
        rows = growth_as_it_stands().filter(on=on, student__in=[e["student"] for e in given])
        standing = {row.student_id: row for row in rows}
        created, stale = [], []
        for entry in given:
            figures = {name: entry[name] for name in serializers.FIGURES}
            now = standing.get(entry["student"])
            if all(getattr(now, name, None) == value for name, value in figures.items()):
                continue
            if (now.pk if now else None) != entry["expected"]:
                stale.append({"student": entry["student"], "code": "changed_meanwhile"})
                continue
            created.append(
                Growth(
                    school=request.school,
                    student_id=entry["student"],
                    on=on,
                    corrects=now,
                    by=request.membership,
                    **figures,
                )
            )
        if stale:
            return {"measurements": stale}
        Growth.objects.bulk_create(created)
        return None
