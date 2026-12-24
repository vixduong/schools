"""Activities for a student and their Guardians (docs/slices/5-slice-1.md): what the child may join
and what became of the asking. A child outside the member's reach is a 404, as in `portal.views`,
and so is an activity that is not the child's to see."""

from django.db.models import BooleanField, Exists, IntegerField, OuterRef, Q
from django.db.models.expressions import RawSQL
from django.utils import timezone
from drf_spectacular.utils import extend_schema
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.generics import GenericAPIView
from rest_framework.response import Response

from accounts.permissions import HasMembership
from permissions.actor import Actor
from permissions.engine import can, visible_classes
from portal.views import get_child
from schools.views import database_rules

from . import serializers
from .models import Activity, ActivityConsent, Registration
from .views import activities_done, activities_shown, lock, registrations_shown

Status = Registration.Status
LIVE = (Status.AWAITING_CONSENT, Status.WAITING, Status.ACCEPTED)

IS_FOR_CHILD = (
    "EXISTS (SELECT 1 FROM activity_students(activities_activity.school_id, activities_activity.id)"
    " s WHERE s.student_id = %s)"
)
# Those who left are passed over, so they are not counted before the child.
QUEUE_PLACE = """
SELECT nullif(count(*), 0) FROM activities_registration ahead
 WHERE activities_registration.status = 'waiting' AND ahead.status = 'waiting'
   AND ahead.school_id = activities_registration.school_id
   AND ahead.activity_id = activities_registration.activity_id
   AND (ahead.asked_at, ahead.id) <= (activities_registration.asked_at, activities_registration.id)
   AND EXISTS (SELECT 1 FROM activity_students(ahead.school_id, ahead.activity_id) s
                WHERE s.student_id = ahead.student_id)
"""


class ChildActivityBase(GenericAPIView):
    permission_classes = [HasMembership]
    serializer_class = serializers.ChildActivitySerializer

    @property
    def actor(self):
        return Actor.of(self.request)

    def activities(self, child):
        """The open activities the child may join, also after the last day; and those the child
        asked for: a class's as `class_activities.view` says, the School's while they are at it."""
        asked = Exists(Registration.objects.filter(activity=OuterRef("pk"), student=child))
        shown = Q(school_class__in=visible_classes(self.actor, "class_activities.view"))
        if self.actor.student_access[child.pk].at_school:
            shown |= Q(school_class__isnull=True)
        rows = activities_shown().annotate(
            asked=asked, is_for_child=RawSQL(IS_FOR_CHILD, [child.pk], output_field=BooleanField())
        )
        reach = Q(asked=True) & shown
        if can(self.actor, "activity.register", child):
            reach |= Q(is_for_child=True, status=Activity.Status.OPEN)
        return rows.filter(reach).order_by("registers_until", "id")

    def data(self, child, activities):
        found = {
            row.activity_id: row
            for row in registrations_shown()
            .filter(student=child, activity__in=[activity.pk for activity in activities])
            .annotate(queue_place=RawSQL(QUEUE_PLACE, [], output_field=IntegerField()))
        }
        done = {row.pk: row for row in activities_done(self.request.school, [child.pk])}
        for activity in activities:
            activity.registration = registration = found.get(activity.pk)
            if registration:
                has = done.get(activity.pk)
                registration.sessions_present = has.sessions_present if has else 0
                registration.points = has.has_points if has else 0
        return self.get_serializer(activities, many=True).data


class ChildActivitiesView(ChildActivityBase):
    """The activities the child may join now, and those they asked for, whatever became of it."""

    @extend_schema(
        operation_id="portal_children_activities_list",
        responses=serializers.ChildActivitySerializer(many=True),
    )
    def get(self, request, pk):
        child = get_child(request, pk)
        rows = self.activities(child).filter(
            Q(asked=True) | Q(registers_until__gte=timezone.localdate())
        )
        return Response(self.data(child, list(rows)))


class ChildActivityWriteView(ChildActivityBase):
    """A write to the child's registration, under the activity's lock; answers with the activity."""

    action = "activity.register"
    body = None

    def write(self, request, pk, activity):
        child = get_child(request, pk)
        if not can(self.actor, self.action, child):
            raise PermissionDenied
        given = {}
        if self.body:
            body = self.body(data=request.data)
            body.is_valid(raise_exception=True)
            given = body.validated_data
        found = self.activities(child).filter(pk=activity).first()
        if found is None:
            raise NotFound
        with database_rules():
            found = lock(found)
            registration = Registration.objects.filter(activity=found, student=child).first()
            self.change(child, found, registration, given)
        [data] = self.data(child, [self.activities(child).get(pk=activity)])
        return Response(data)

    def change(self, child, activity, registration, given):
        raise NotImplementedError

    def check_live(self, registration):
        if registration is None or registration.status not in LIVE:
            raise ValidationError({"status": ["wrong_state"]})

    def consent(self, activity, registration, given, text_sha256):
        if given and text_sha256 != serializers.sha256(activity.consent_text):
            raise ValidationError({"text_sha256": ["changed_meanwhile"]})
        ActivityConsent.objects.create(
            school=self.request.school,
            registration=registration,
            guardian=self.request.membership,
            given=given,
        )


ANSWERS = {
    200: serializers.ChildActivitySerializer,
    400: serializers.RegisterRefusedSerializer,
}


class RegisterView(ChildActivityWriteView):
    """Ask for a place, again after a withdrawal. It is the database that gives one."""

    body = serializers.RegisterSerializer

    @extend_schema(request=serializers.RegisterSerializer, responses=ANSWERS)
    def post(self, request, pk, activity):
        return self.write(request, pk, activity)

    def change(self, child, activity, registration, given):
        if registration is None:
            registration = Registration(
                school=self.request.school, activity=activity, student=child
            )
        elif registration.status != Status.WITHDRAWN:
            raise ValidationError({"status": ["wrong_state"]})
        registration.status = Status.AWAITING_CONSENT if activity.needs_consent else Status.WAITING
        registration.asked_by = self.request.membership
        registration.save(update_fields=["status", "asked_by"] if registration.pk else None)
        if "consent" in given:
            if not can(self.actor, "activity.consent", child):
                raise PermissionDenied
            self.consent(activity, registration, True, given["consent"]["text_sha256"])


class WithdrawView(ChildActivityWriteView):
    @extend_schema(request=None, responses=ANSWERS)
    def post(self, request, pk, activity):
        return self.write(request, pk, activity)

    def change(self, child, activity, registration, given):
        self.check_live(registration)
        registration.status = Status.WITHDRAWN
        registration.save(update_fields=["status"])


class ConsentView(ChildActivityWriteView):
    """A Guardian agrees, or takes it back: before the first session that ends the registration."""

    action = "activity.consent"
    body = serializers.ConsentInputSerializer

    @extend_schema(request=serializers.ConsentInputSerializer, responses=ANSWERS)
    def post(self, request, pk, activity):
        return self.write(request, pk, activity)

    def change(self, child, activity, registration, given):
        self.check_live(registration)
        self.consent(activity, registration, given["given"], given.get("text_sha256"))
