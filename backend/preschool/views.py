from datetime import timedelta

from django.db import connection
from django.db.models import Exists, OuterRef, Prefetch, Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.exceptions import NotFound, ValidationError
from rest_framework.fields import DateField
from rest_framework.generics import GenericAPIView
from rest_framework.permissions import SAFE_METHODS
from rest_framework.response import Response

from accounts.permissions import HasMembership
from audit import log as audit
from permissions.actor import Actor
from permissions.drf import Can, CanPermission
from permissions.engine import can, visible_students
from schools.models import Enrollment, GuardianLink, Level, SchoolClass, SchoolYear, Student
from schools.views import database_rules
from timetable.views import approved_leaves, roster, sheet_misfit

from . import serializers
from .health_marks import health_marks
from .models import (
    DayAttendance,
    DayLog,
    DayLogCorrection,
    DayLogRelease,
    HealthNote,
    MedicineGiven,
    MedicineRequest,
)

OPEN_FOR = timedelta(days=7)  # `dayattendance_open_for_7_days`, and the daily log's


class CanUseDay(CanPermission):
    """The day of the class in the URL: `attendance.view` to read it (its homeroom teachers, the
    principal board), `day_attendance.take` to save it (its homeroom teachers)."""

    def has_permission(self, request, view):
        action = "attendance.view" if request.method in SAFE_METHODS else "day_attendance.take"
        return Can(action, lambda request, view: view.get_class())().has_permission(request, view)


def class_in_url(request, view):
    return view.get_class()


def is_open(on):
    today = timezone.localdate()
    return today - OPEN_FOR <= on <= today


def lock_day(klass, students):
    """The rows the day's triggers and foreign keys read, in the order every path takes them: year,
    class, student, enrollment (the import holds a student and wants the enrollment)."""
    year = "SELECT * FROM schools_schoolyear WHERE id = %s FOR SHARE"
    list(SchoolYear.objects.raw(year, [klass.school_year_id]))
    # Two saves of a class take turns: what is read next is what the other committed.
    SchoolClass.objects.select_for_update(no_key=True).get(pk=klass.pk)
    # FOR SHARE: a class change holds the enrollment and then takes the student so.
    children = "SELECT * FROM schools_student WHERE id = ANY(%s) ORDER BY id FOR SHARE"
    list(Student.objects.raw(children, [students]))


def lock_enrollments(students):
    """The triggers' last lock, before the class list is read: what the database refuses it logs,
    with what was written."""
    rows = "SELECT * FROM schools_enrollment WHERE student_id = ANY(%s) ORDER BY id FOR SHARE"
    list(Enrollment.objects.raw(rows, [students]))


class ClassDayView(GenericAPIView):
    """Base of the views of a Preschool class's day: the class and the date of the URL."""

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

    def date_asked(self):
        return self.kwargs["on"]

    def day(self):
        """The class and the date of the URL, a day of its School year."""
        klass = self.get_class()
        if klass.grade.level.kind != Level.Kind.PRESCHOOL:
            raise ValidationError({"school_class": ["not_preschool"]})
        on = DateField().run_validation(self.date_asked())
        if not klass.school_year.starts_on <= on <= klass.school_year.ends_on:
            raise ValidationError({"on": ["outside_school_year"]})
        return klass, on

    def open_day(self):
        """`day()`, which can still be written."""
        klass, on = self.day()
        if on > timezone.localdate():
            raise ValidationError({"on": ["not_after_today"]})
        if not is_open(on):
            raise ValidationError({"on": ["more_than_7_days_ago"]})
        return klass, on


class DayAttendanceView(ClassDayView):
    """The attendance of a Preschool class for one day of its School year: GET the children in the
    class that day (and anyone marked in it who has left the class since) with each one's mark;
    PUT the whole sheet, all or nothing, from the day itself to 7 days after it."""

    permission_classes = [HasMembership, CanUseDay]
    serializer_class = serializers.SaveDaySerializer

    def sheet(self, request, klass, on):
        students = roster(klass, on, DayAttendance.objects.filter(school_class=klass, on=on))
        ids = [pk for pk, _, _ in students]
        # Whatever class took it: a child who changed class since keeps the day's one mark.
        marks = {m.student_id: m for m in DayAttendance.objects.filter(student__in=ids, on=on)}
        leaves = approved_leaves(on, ids)
        conditions = health_marks(request, klass, ids)
        body = {
            "school_class": klass.pk,
            "class_name": klass.name,
            "on": on,
            "can_take": is_open(on) and can(Actor.of(request), "day_attendance.take", klass),
            "students": [
                {
                    "id": pk,
                    "name": name,
                    "mark": marks.get(pk),
                    "leave": leaves.get(pk),
                    "conditions": conditions[pk],
                }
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
        klass, on = self.open_day()
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        given = body.validated_data["marks"]
        with database_rules():
            lock_day(klass, [mark["student"] for mark in given])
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


def latest_values(logs):
    """[(log, what it says now)]: its latest correction, else the log itself, with `corrected`."""
    logs = list(logs.select_related("by__account"))
    corrections = (
        DayLogCorrection.objects.filter(log__in=logs)
        .order_by("log_id", "-id")
        .distinct("log_id")
        .select_related("by__account")
    )
    latest = {row.log_id: row for row in corrections}
    found = [(log, latest.get(log.pk, log)) for log in logs]
    for log, now in found:
        now.corrected = now is not log
    return found


def sent_classes(logs, on):
    """Of the classes that hold these logs, those whose day is sent."""
    held = DayLogRelease.objects.filter(school_class__in={log.school_class_id for log in logs})
    return set(held.filter(on=on).values_list("school_class_id", flat=True))


def notes_shown(notes):
    """In the order of the day, each with whether a later note, of any day, corrects it."""
    later = HealthNote.objects.filter(corrects=OuterRef("pk"))
    return (
        notes.annotate(corrected=Exists(later)).select_related("by__account").order_by("time", "id")
    )


class DayLogView(ClassDayView):
    """The daily log of a Preschool class: GET its children that day (and anyone with a log in it
    who has left the class since) with their attendance, log and health notes of the day; PUT the
    logs of any of them, all or nothing, up to 7 days after it. Once the day is sent, a change of
    a log is a correction, which the family sees at once."""

    permission_classes = [HasMembership, Can("day_log.write", class_in_url, read=True)]
    serializer_class = serializers.SaveLogsSerializer

    def sheet(self, request, klass, on):
        students = roster(klass, on, DayLog.objects.filter(school_class=klass, on=on))
        ids = [pk for pk, _, _ in students]
        marks = DayAttendance.objects.filter(student__in=ids, on=on)
        attendance = dict(marks.values_list("student_id", "status"))
        # Whatever class wrote it, as the day's mark.
        found = latest_values(DayLog.objects.filter(student__in=ids, on=on))
        sent = sent_classes([log for log, _ in found], on)
        logs = {}
        for log, now in found:
            now.sent = log.school_class_id in sent
            logs[log.student_id] = now
        actor = Actor.of(request)
        notes = {pk: [] for pk in ids}
        # A child who has left the class since is another's: their health is not read here.
        readable = visible_students(actor, "child_health.view").filter(pk__in=ids)
        for note in notes_shown(HealthNote.objects.filter(student__in=readable, on=on)):
            notes[note.student_id].append(note)
        if any(notes.values()):
            audit.record("child_health.view", klass, {"on": on})
        conditions = health_marks(request, klass, ids)
        release = DayLogRelease.objects.filter(school_class=klass, on=on)
        body = {
            "school_class": klass.pk,
            "class_name": klass.name,
            "on": on,
            "can_write": is_open(on) and can(actor, "day_log.write", klass),
            "sent": release.select_related("by__account").first(),
            "students": [
                {
                    "id": pk,
                    "name": name,
                    "attendance": attendance.get(pk),
                    "log": logs.get(pk),
                    "health_notes": notes[pk],
                    "conditions": conditions[pk],
                }
                for pk, name, _ in students
            ],
        }
        return Response(serializers.LogSheetSerializer(body).data)

    @extend_schema(
        responses={200: serializers.LogSheetSerializer, 400: serializers.LogRefusedSerializer}
    )
    def get(self, request, pk, on):
        return self.sheet(request, *self.day())

    @extend_schema(
        request=serializers.SaveLogsSerializer,
        responses={200: serializers.LogSheetSerializer, 400: serializers.LogRefusedSerializer},
    )
    def put(self, request, pk, on):
        klass, on = self.open_day()
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        given = body.validated_data["logs"]
        ids = [log["student"] for log in given]
        with database_rules():
            lock_day(klass, ids)
            lock_enrollments(ids)
            sent = DayLogRelease.objects.filter(school_class=klass, on=on).exists()
            if sent != body.validated_data["sent"]:
                raise ValidationError({"sent": ["changed_meanwhile"]})
            students = roster(klass, on, DayLog.objects.filter(school_class=klass, on=on))
            # An absent child has no log: nobody is missing.
            refusal = sheet_misfit([(pk, name, False) for pk, name, _ in students], ids)
            refusal = refusal or self.save_logs(request, klass, on, given)
        if refusal:  # not a ValidationError, which would turn the ids into text
            return Response(refusal, status=status.HTTP_400_BAD_REQUEST)
        return self.sheet(request, klass, on)

    @staticmethod
    def save_logs(request, klass, on, given):
        """Writes the logs that differ; or nothing, returning those that changed meanwhile."""
        # Locked, for a child whose class changed since: the other class's day holds the log too.
        rows = DayLog.objects.select_for_update(of=("self",)).order_by("pk")
        rows = rows.filter(student__in=[log["student"] for log in given], on=on)
        existing = {log.student_id: (log, now) for log, now in latest_values(rows)}
        sent = sent_classes([log for log, _ in existing.values()], on)
        by_whom = {"school": request.school, "by": request.membership, "at": timezone.now()}
        created, changed, corrections, stale = [], [], [], []
        for entry in given:
            values = {name: entry[name] for name in DayLog.VALUES}
            log, now = existing.get(entry["student"], (None, DayLog()))
            is_sent = log is not None and log.school_class_id in sent
            stands = log is None or is_sent or log.school_class_id == klass.pk
            if stands and now.values() == values:
                continue
            if ((log and now.at), is_sent) != (entry["expected"], entry["sent"]):
                stale.append({"student": entry["student"], "code": "changed_meanwhile"})
            elif log is None:
                row = {"school_class": klass, "student_id": entry["student"], "on": on}
                created.append(DayLog(**row, **values, **by_whom))
            elif is_sent:
                corrections.append(DayLogCorrection(log=log, **values, **by_whom))
            else:
                for name, value in {"school_class": klass, **values, **by_whom}.items():
                    setattr(log, name, value)
                changed.append(log)
        if stale:
            return {"logs": stale}
        DayLog.objects.bulk_create(created)
        DayLog.objects.bulk_update(changed, ["school_class", *DayLog.VALUES, "by", "at"])
        DayLogCorrection.objects.bulk_create(corrections)
        return None


class SendDayLogView(DayLogView):
    """Sends the class's day to the Guardians. A day already sent is returned as it is."""

    permission_classes = [HasMembership, Can("day_log.write", class_in_url)]
    http_method_names = ["post", "options"]

    @extend_schema(
        request=None,
        responses={200: serializers.LogSheetSerializer, 400: serializers.LogRefusedSerializer},
    )
    def post(self, request, pk, on):
        klass, on = self.open_day()
        with database_rules():
            lock_day(klass, [])
            if not DayLogRelease.objects.filter(school_class=klass, on=on).exists():
                DayLogRelease.objects.create(
                    school=request.school, school_class=klass, on=on, by=request.membership
                )
        return self.sheet(request, klass, on)


def ask_first(function, *args):
    """Asks the database the rule its trigger holds, before a text is written: a statement it
    refuses is in its log, with the text."""
    with connection.cursor() as cursor:
        cursor.execute(f"SELECT {function}({', '.join(['%s'] * len(args))})", args)
        [refused] = cursor.fetchone()
    if refused:
        raise ValidationError({"constraint": [refused]})


def lock_child(child, on):
    """`lock_day` of the class the child is in on the day: two writes about the child take turns."""
    enrollment = Enrollment.objects.in_force(on).filter(student=child)
    if found := enrollment.select_related("school_class").first():
        lock_day(found.school_class, [child.pk])


class HealthNotesView(GenericAPIView):
    """Writes a health note of a child, which their Guardians see at once. One with `corrects`
    puts right an earlier note of the child, once."""

    permission_classes = [
        HasMembership,
        Can("child_health.write", lambda request, view: view.get_student()),
    ]
    serializer_class = serializers.HealthNoteSerializer

    def get_student(self):
        return get_object_or_404(Student, pk=self.kwargs["pk"])

    @extend_schema(
        responses={
            201: serializers.HealthNoteSerializer,
            400: serializers.HealthNoteRefusedSerializer,
        }
    )
    def post(self, request, pk):
        child = self.get_student()
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        note = body.validated_data
        with database_rules():
            lock_child(child, note["on"])
            corrects = note["corrects_id"]
            ask_first(
                "health_note_refusal", child.school_id, pk, note["on"], note["time"], corrects
            )
            created = HealthNote.objects.create(
                school=request.school, student=child, by=request.membership, **note
            )
        created.corrected = False
        return Response(self.get_serializer(created).data, status=status.HTTP_201_CREATED)


def sender_is_linked(on):
    """Of a medicine request: who sent it is a Guardian of the child on that day."""
    return Exists(
        GuardianLink.objects.filter(
            Q(valid_to__isnull=True) | Q(valid_to__gte=on),
            membership=OuterRef("guardian"),
            student=OuterRef("student"),
            valid_from__lte=on,
        )
    )


def requests_on(requests, on):
    """With what `givings` reads and `in_force`: whether the request holds on that day."""
    given = MedicineGiven.objects.select_related("by__account")
    return requests.annotate(
        in_force=Q(sender_is_linked(on), status=MedicineRequest.Status.OPEN)
    ).prefetch_related(Prefetch("medicinegiven_set", given))


class DayMedicineView(ClassDayView):
    """The medicine Guardians ask to be given to the class's children on the day, with who gave it
    and when; one withdrawn before that day only when it was given."""

    permission_classes = [HasMembership, Can("child_health.view", class_in_url)]
    serializer_class = serializers.DayMedicineSerializer

    @extend_schema(
        responses={
            200: serializers.DayMedicineSerializer(many=True),
            400: serializers.DayRefusedSerializer,
        }
    )
    def get(self, request, pk, on):
        klass, on = self.day()
        in_class = Enrollment.objects.in_force(on).filter(school_class=klass).values("student")
        # A child who has left the class since is another's.
        children = visible_students(Actor.of(request), "child_health.view").filter(pk__in=in_class)
        of_day = MedicineRequest.objects.filter(
            student__in=children, from_on__lte=on, to_on__gte=on
        )
        requests = []
        for asked in (
            requests_on(of_day, on)
            .select_related("student", "guardian__account")
            .order_by("student__full_name", "student_id", "id")
        ):
            asked.given = asked.givings(on)
            withdrawn = asked.withdrawn_at and timezone.localdate(asked.withdrawn_at)
            # Withdrawn that day or later, what was given before it can still be recorded.
            if asked.given or withdrawn is None or withdrawn >= on:
                requests.append(asked)
        if requests:
            audit.record("child_health.view", klass, {"on": on})
        return Response(self.get_serializer(requests, many=True).data)


class MedicineGivenView(GenericAPIView):
    """Records that the medicine of a request was given, on a day of its period, by the member. One
    with `corrects` puts right an earlier giving of the request, once, and may say it was not."""

    permission_classes = [
        HasMembership,
        Can("child_health.write", lambda request, view: view.get_asked().student),
    ]
    serializer_class = serializers.MedicineGivenSerializer

    def get_asked(self):
        requests = MedicineRequest.objects.select_related("student")
        return get_object_or_404(requests, pk=self.kwargs["pk"])

    @extend_schema(
        responses={
            201: serializers.MedicineGivenSerializer,
            400: serializers.MedicineGivenRefusedSerializer,
        }
    )
    def post(self, request, pk):
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        given = body.validated_data
        with database_rules():
            # Two givings take turns, and so do one and a withdrawal.
            asked = MedicineRequest.objects.select_for_update(no_key=True).get(pk=pk)
            ask_first(
                "medicine_given_refusal",
                asked.school_id,
                pk,
                given["on"],
                given["time"],
                given["was_given"],
                given["corrects_id"],
            )
            created = MedicineGiven.objects.create(
                school=request.school, request=asked, by=request.membership, **given
            )
        return Response(self.get_serializer(created).data, status=status.HTTP_201_CREATED)
