from datetime import timedelta

from django.utils import timezone
from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.exceptions import NotFound, ValidationError
from rest_framework.fields import DateField
from rest_framework.generics import GenericAPIView
from rest_framework.permissions import SAFE_METHODS
from rest_framework.response import Response

from accounts.permissions import HasMembership
from permissions.actor import Actor
from permissions.drf import Can, CanPermission
from permissions.engine import can
from schools.models import Level, SchoolClass, SchoolYear, Student
from schools.views import database_rules
from timetable.views import approved_leaves, roster, sheet_misfit

from . import serializers
from .models import DayAttendance

OPEN_FOR = timedelta(days=7)  # `dayattendance_open_for_7_days`


class CanUseDay(CanPermission):
    """The day of the class in the URL: `attendance.view` to read it (its homeroom teachers, the
    principal board), `day_attendance.take` to save it (its homeroom teachers)."""

    def has_permission(self, request, view):
        action = "attendance.view" if request.method in SAFE_METHODS else "day_attendance.take"
        return Can(action, lambda request, view: view.get_class())().has_permission(request, view)


class DayAttendanceView(GenericAPIView):
    """The attendance of a Preschool class for one day of its School year: GET the children in the
    class that day (and anyone marked in it who has left the class since) with each one's mark;
    PUT the whole sheet, all or nothing, from the day itself to 7 days after it."""

    permission_classes = [HasMembership, CanUseDay]
    serializer_class = serializers.SaveDaySerializer

    def get_class(self):
        if not hasattr(self, "klass"):
            self.klass = (
                SchoolClass.objects.select_related("school_year", "grade__level")
                .filter(pk=self.kwargs["pk"])
                .first()
            )
        if self.klass is None:
            raise NotFound
        return self.klass

    def day(self):
        """The class and the date of the URL, a day of its School year."""
        klass = self.get_class()
        if klass.grade.level.kind != Level.Kind.PRESCHOOL:
            raise ValidationError({"school_class": ["not_preschool"]})
        on = DateField().run_validation(self.kwargs["on"])
        if not klass.school_year.starts_on <= on <= klass.school_year.ends_on:
            raise ValidationError({"on": ["outside_school_year"]})
        return klass, on

    def sheet(self, request, klass, on):
        students = roster(klass, on, DayAttendance.objects.filter(school_class=klass, on=on))
        ids = [pk for pk, _, _ in students]
        # Whatever class took it: a child who changed class since keeps the day's one mark.
        marks = {m.student_id: m for m in DayAttendance.objects.filter(student__in=ids, on=on)}
        leaves = approved_leaves(on, ids)
        today = timezone.localdate()
        body = {
            "school_class": klass.pk,
            "class_name": klass.name,
            "on": on,
            "can_take": today - OPEN_FOR <= on <= today
            and can(Actor.of(request), "day_attendance.take", klass),
            "students": [
                {"id": pk, "name": name, "mark": marks.get(pk), "leave": leaves.get(pk)}
                for pk, name, _ in students
            ],
        }
        return Response(serializers.DaySheetSerializer(body).data)

    @extend_schema(
        responses={200: serializers.DaySheetSerializer, 400: serializers.DayRefusedSerializer}
    )
    def get(self, request, pk, on):
        return self.sheet(request, *self.day())

    @extend_schema(
        request=serializers.SaveDaySerializer,
        responses={200: serializers.DaySheetSerializer, 400: serializers.DayRefusedSerializer},
    )
    def put(self, request, pk, on):
        klass, on = self.day()
        today = timezone.localdate()
        if on > today:
            raise ValidationError({"on": ["not_after_today"]})
        if on < today - OPEN_FOR:
            raise ValidationError({"on": ["more_than_7_days_ago"]})
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        given = body.validated_data["marks"]
        with database_rules():
            # The rows its trigger and foreign keys read, in the order every path takes them: year,
            # class, student, enrollment (the import holds a student and wants the enrollment).
            year = "SELECT * FROM schools_schoolyear WHERE id = %s FOR SHARE"
            list(SchoolYear.objects.raw(year, [klass.school_year_id]))
            # Two saves of a class take turns: what is read next is what the other committed.
            SchoolClass.objects.select_for_update(no_key=True).get(pk=klass.pk)
            # FOR SHARE: a class change holds the enrollment and then takes the student so.
            children = "SELECT * FROM schools_student WHERE id = ANY(%s) ORDER BY id FOR SHARE"
            list(Student.objects.raw(children, [[mark["student"] for mark in given]]))
            students = roster(klass, on, DayAttendance.objects.filter(school_class=klass, on=on))
            refusal = sheet_misfit(students, [mark["student"] for mark in given])
            refusal = refusal or self.save_marks(request, klass, on, given)
        if refusal:  # not a ValidationError, which would turn the ids into text
            return Response(refusal, status=status.HTTP_400_BAD_REQUEST)
        return self.sheet(request, klass, on)

    @staticmethod
    def save_marks(request, klass, on, given):
        """Writes the marks that differ; or nothing, returning those that changed meanwhile."""
        # Locked, for a child whose class changed since: the other class's sheet holds the mark too.
        rows = DayAttendance.objects.select_for_update().order_by("pk")
        rows = rows.filter(student__in=[mark["student"] for mark in given], on=on)
        existing = {row.student_id: row for row in rows}
        now = timezone.now()
        created, changed, stale = [], [], []
        for mark in given:
            student, values = mark["student"], (mark["status"], mark["arrived_at"])
            old = existing.get(student)
            if old and (old.status, old.arrived_at) == values and old.school_class_id == klass.pk:
                continue
            if (old.at if old else None) != mark["expected"]:
                stale.append({"student": student, "code": "changed_meanwhile"})
                continue
            row = old or DayAttendance(school=request.school, student_id=student, on=on)
            row.school_class, row.by, row.at = klass, request.membership, now
            row.status, row.arrived_at = values
            (changed if old else created).append(row)
        if stale:
            return {"marks": stale}
        DayAttendance.objects.bulk_create(created)
        DayAttendance.objects.bulk_update(
            changed, ["school_class", "status", "arrived_at", "by", "at"]
        )
        return None
