"""Activities for the staff who run them (docs/slices/5-slice-1.md): the principal board, the
homeroom teacher of the class, and the person in charge, who takes attendance and reads the rest;
and the points taking part is worth (docs/slices/5-slice-2.md). The database holds the rules
(migrations 0002, 0003, 0006 and 0007); a view that moves a registration takes the activity FOR
UPDATE first, as the queue does."""

from datetime import timedelta

from django.db.models import BooleanField, CharField, F, Func, IntegerField, Prefetch, Q, Value
from django.db.models.expressions import RawSQL
from django.shortcuts import get_object_or_404
from django.utils import timezone
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import status
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.generics import GenericAPIView
from rest_framework.response import Response

from accounts.models import Membership, RoleAssignment
from accounts.permissions import HasMembership
from grades.conduct_views import AskedMixin, asked_class, check_term, term_students
from grades.serializers import LockSemesterSerializer
from permissions.actor import Actor
from permissions.drf import Can
from permissions.engine import can, visible_classes, visible_students
from schools.models import Student
from schools.views import database_rules
from timetable.views import sheet_misfit

from . import serializers
from .models import Activity, ActivityMark, ActivityPointAdjustment, ActivitySession, Registration

PARTICIPANTS = "activity.view_participants"
OPEN_FOR = timedelta(days=14)  # `activitymark_open_for_14_days`
MOVES_FROM = {
    Activity.Status.OPEN: [Activity.Status.DRAFT],
    Activity.Status.CLOSED: [Activity.Status.OPEN],
    Activity.Status.CANCELLED: [
        Activity.Status.DRAFT,
        Activity.Status.OPEN,
        Activity.Status.CLOSED,
    ],
}


def counted(registration_status):
    """The registrations in a status, without the students who left (SQL `activity_count`)."""
    return Func(
        F("school_id"),
        F("id"),
        Value(registration_status),
        function="activity_count",
        output_field=IntegerField(),
    )


def activities_shown():
    """The activities as both sides show them, in two queries."""
    sessions = ActivitySession.objects.order_by("on", "starts_at", "id")
    return (
        Activity.objects.select_related("school_class", "lead__account")
        .prefetch_related(Prefetch("activitysession_set", queryset=sessions))
        .annotate(
            accepted=counted(Registration.Status.ACCEPTED),
            waiting=counted(Registration.Status.WAITING),
        )
    )


def registrations_shown():
    """The registrations with `class_name`, null for a student the activity is no longer for, and
    `consent_given`."""
    return Registration.objects.select_related("activity", "student").annotate(
        class_name=RawSQL(
            "SELECT c.name FROM activity_students(activities_registration.school_id,"
            " activities_registration.activity_id) s"
            " JOIN schools_schoolclass c ON c.id = s.class_id"
            " WHERE s.student_id = activities_registration.student_id",
            [],
            output_field=CharField(),
        ),
        consent_given=Func(
            F("school_id"),
            F("id"),
            F("asked_at"),
            function="registration_consent",
            output_field=BooleanField(null=True),
        ),
    )


def lock(activity):
    """The activity, held to the end of the request: what is read next is what others committed."""
    return Activity.objects.select_for_update().get(pk=activity.pk)


def activities_done(school, students, term=None):
    """What the students, by id, took part in, of the term only when given: each activity with
    `student_id`, `sessions_present` and `has_points` (SQL `activity_points`)."""
    of_term = "" if term is None else "WHERE activity_term(a.school_id, a.id) = %s"
    return Activity.objects.raw(
        "SELECT a.id, a.title, p.student_id, p.present AS sessions_present, p.points AS has_points"
        " FROM activity_points(%s, %s::bigint[]) p JOIN activities_activity a"
        f" ON a.id = p.activity_id {of_term} ORDER BY a.title, a.id",
        [school.pk, list(students), *([] if term is None else [term.pk])],
    )


class ActivityBase(GenericAPIView):
    permission_classes = [HasMembership]
    serializer_class = serializers.ActivitySerializer

    @property
    def actor(self):
        return Actor.of(self.request)

    def sees_all(self, activity):
        """Every participant, or those of the own class only."""
        return self.leads(activity) or can(
            self.actor, PARTICIPANTS, activity.school_class or self.request.school
        )

    def leads(self, activity):
        return activity.lead_id == self.actor.membership.pk and bool(self.actor.assignments)

    def readable(self):
        """What the member runs, is in charge of, or has students of the own class in."""
        shown = activities_shown().annotate(
            awaiting_consent=counted(Registration.Status.AWAITING_CONSENT)
        )
        if can(self.actor, PARTICIPANTS, self.request.school):
            return shown
        classes = visible_classes(self.actor, PARTICIPANTS)
        reach = Q(school_class__in=classes)
        if classes.exists():
            reach |= Q(school_class__isnull=True) & ~Q(status=Activity.Status.DRAFT)
        if self.actor.assignments:
            reach |= Q(lead=self.actor.membership)
        return shown.filter(reach)

    def found(self):
        return get_object_or_404(self.readable(), pk=self.kwargs["pk"])

    def has(self, activity, student):
        """(sessions present, points)"""
        for done in activities_done(self.request.school, [student]):
            if done.pk == activity.pk:
                return done.sessions_present, done.has_points
        return 0, 0

    def check_manages(self, school_class):
        if not can(self.actor, "activity.manage", school_class or self.request.school):
            raise PermissionDenied

    def managed(self):
        activity = self.found()
        self.check_manages(activity.school_class)
        return activity

    def answer(self, pk, status_code=status.HTTP_200_OK):
        activity = self.readable().get(pk=pk)
        return Response(self.get_serializer(activity).data, status=status_code)

    def locked(self, activity, students, read="activity_points_locked"):
        """Which of the students, by id, have the activity's semester locked;
        `activity_points_hold` holds the rows this and the marks' trigger read, in one order."""
        rows = Student.objects.raw(
            f"SELECT student_id AS id FROM {read}(%s, %s, %s::bigint[])",
            [self.request.school.pk, activity.pk, students],
        )
        return {row.pk for row in rows}

    def save_sessions(self, activity, sessions):
        """`sessions` is the whole list; one with an id is that session, changed."""
        stored = {session.pk: session for session in activity.activitysession_set.all()}
        for given in sessions:
            pk = given.pop("id", None)
            session = (
                ActivitySession(school=self.request.school, activity=activity)
                if pk is None
                else stored.pop(pk, None)
            )
            if session is None:
                raise ValidationError({"sessions": ["unknown"]})
            for name, value in given.items():
                setattr(session, name, value)
            session.save(update_fields=None if pk is None else list(given))
        if stored:
            ActivitySession.objects.filter(pk__in=stored).delete()


REFUSED = {400: serializers.ActivityRefusedSerializer}


class ActivitiesView(ActivityBase):
    """GET: the activities the member runs, is in charge of or has students in, the latest first.
    POST: make a draft."""

    # shortcut: every school year in one list; a `?school_year=` when a School has hundreds
    @extend_schema(
        operation_id="setup_activities_list",
        responses=serializers.ActivitySerializer(many=True),
    )
    def get(self, request):
        return Response(self.get_serializer(self.readable().order_by("-id"), many=True).data)

    @extend_schema(responses={201: serializers.ActivitySerializer, **REFUSED})
    def post(self, request):
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        given = {"lead": request.membership, **body.validated_data}
        sessions = given.pop("activitysession_set", [])
        self.check_manages(given.get("school_class"))
        with database_rules():
            activity = Activity.objects.create(
                school=request.school, made_by=request.membership, **given
            )
            self.save_sessions(activity, sessions)
        return self.answer(activity.pk, status.HTTP_201_CREATED)


class LeadsView(ActivityBase):
    """Whom an activity may be put in charge of (trigger `activity_rules`), for whoever makes
    one: names only."""

    serializer_class = serializers.LeadSerializer

    @extend_schema(responses=serializers.LeadSerializer(many=True))
    def get(self, request):
        manages = visible_classes(self.actor, "activity.manage")
        if not (can(self.actor, "activity.manage", request.school) or manages.exists()):
            raise PermissionDenied
        staff = RoleAssignment.objects.in_force().filter(school=request.school)
        leads = Membership.objects.filter(pk__in=staff.values("membership"))
        rows = leads.select_related("account").order_by("account__display_name", "id")
        return Response(self.get_serializer(rows, many=True).data)


class ActivityView(ActivityBase):
    @extend_schema(
        operation_id="setup_activities_retrieve", responses=serializers.ActivitySerializer
    )
    def get(self, request, pk):
        return Response(self.get_serializer(self.found()).data)

    @extend_schema(
        request=serializers.EditActivitySerializer,
        responses={200: serializers.ActivitySerializer, **REFUSED},
    )
    def patch(self, request, pk):
        activity = self.managed()
        body = serializers.EditActivitySerializer(
            activity, data=request.data, partial=True, context=self.get_serializer_context()
        )
        body.is_valid(raise_exception=True)
        given = body.validated_data
        with database_rules():
            lock(activity)
            activity = self.managed()
            if given.pop("expected", None) != body.get_revision(activity):
                raise ValidationError({"expected": ["changed_meanwhile"]})
            sessions = given.pop("activitysession_set", None)
            self.check_manages(given.get("school_class", activity.school_class))
            if sessions is not None:
                # More places hold who waits, then a session who is marked: both at once, by id.
                waiting = activity.registration_set.filter(status=Registration.Status.WAITING)
                marked = ActivityMark.objects.filter(session__activity=activity)
                both = waiting.values_list("student").union(marked.values_list("student"))
                self.locked(activity, [pk for (pk,) in both], "activity_points_hold")
            for name, value in given.items():
                setattr(activity, name, value)
            activity.save(update_fields=list(given))
            if sessions is not None:
                self.save_sessions(activity, sessions)
        return self.answer(pk)


class MoveActivityView(ActivityBase):
    """Open a draft, or close an open activity: no one registers any more."""

    to = None

    def move(self, to, **fields):
        activity = self.managed()
        with database_rules():
            lock(activity)
            if self.managed().status not in MOVES_FROM[to]:
                raise ValidationError({"status": ["wrong_state"]})
            Activity.objects.filter(pk=activity.pk).update(status=to, **fields)
        return self.answer(activity.pk)

    @extend_schema(request=None, responses={200: serializers.ActivitySerializer, **REFUSED})
    def post(self, request, pk):
        return self.move(self.to)


class CancelActivityView(MoveActivityView):
    """Final, from any status."""

    @extend_schema(
        request=serializers.ReasonSerializer,
        responses={200: serializers.ActivitySerializer, **REFUSED},
    )
    def post(self, request, pk):
        body = serializers.ReasonSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        return self.move(Activity.Status.CANCELLED, cancel_reason=body.validated_data["reason"])


class RegistrationsView(ActivityBase):
    """Who asked to take part, in the order they asked: everyone, or a homeroom teacher's own
    students of an activity they do not run."""

    serializer_class = serializers.RegistrationSerializer

    def registrations(self, activity):
        rows = registrations_shown().filter(activity=activity).order_by("asked_at", "id")
        if not self.sees_all(activity):
            rows = rows.filter(student__in=visible_students(self.actor, PARTICIPANTS))
        return Response(self.get_serializer(rows, many=True).data)

    @extend_schema(responses=serializers.RegistrationSerializer(many=True))
    def get(self, request, pk):
        return self.registrations(self.found())


class RemoveRegistrationView(RegistrationsView):
    """Whoever runs the activity takes a student off it, for good; the answer is the list after
    it, as the queue moved."""

    @extend_schema(
        request=serializers.ReasonSerializer,
        responses={200: serializers.RegistrationSerializer(many=True), **REFUSED},
    )
    def post(self, request, pk, registration):
        activity = self.managed()
        body = serializers.ReasonSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        with database_rules():
            lock(activity)
            row = get_object_or_404(Registration, pk=registration, activity=activity)
            if row.status in (Registration.Status.WITHDRAWN, Registration.Status.REMOVED):
                raise ValidationError({"status": ["wrong_state"]})
            row.status, row.reason = Registration.Status.REMOVED, body.validated_data["reason"]
            row.save(update_fields=["status", "reason"])
        return self.registrations(activity)


class SessionMarksView(ActivityBase):
    """The attendance of one session, for the person in charge and whoever runs the activity: GET
    those who had a place in it, each with their mark; PUT the whole sheet, all or nothing, from
    the day itself to 14 days after. Only what differs is written."""

    serializer_class = serializers.SaveSessionSerializer

    def taken(self):
        activity = self.found()
        target = activity.school_class or self.request.school
        if not (self.leads(activity) or can(self.actor, "activity.take_attendance", target)):
            raise PermissionDenied
        return activity, get_object_or_404(
            ActivitySession, pk=self.kwargs["session"], activity=activity
        )

    def rows(self, activity, session):
        takes_part = Func(
            F("school_id"),
            Value(session.pk),
            F("student_id"),
            function="activity_takes_part",
            output_field=BooleanField(),
        )
        students = (
            registrations_shown()
            .annotate(takes_part=takes_part)
            .filter(activity=activity, takes_part=True)
            .order_by("student__full_name", "student_id")
        )
        marks = {
            mark.student_id: mark
            for mark in ActivityMark.objects.filter(session=session)
            .order_by("student_id", "-id")
            .distinct("student_id")
        }
        locked = self.locked(activity, [row.student_id for row in students])
        return [
            {
                "id": row.student_id,
                "name": row.student.full_name,
                "class_name": row.class_name,
                "locked": row.student_id in locked,
                "mark": marks.get(row.student_id),
            }
            for row in students
        ]

    def sheet(self, activity, session):
        today = timezone.localdate()
        body = {
            "activity": activity.pk,
            "title": activity.title,
            "session": session.pk,
            "on": session.on,
            "starts_at": session.starts_at,
            "ends_at": session.ends_at,
            "can_take": activity.status != Activity.Status.CANCELLED
            and today - OPEN_FOR <= session.on <= today,
            "students": self.rows(activity, session),
        }
        return Response(serializers.SessionSheetSerializer(body).data)

    @extend_schema(responses=serializers.SessionSheetSerializer)
    def get(self, request, pk, session):
        return self.sheet(*self.taken())

    @extend_schema(
        request=serializers.SaveSessionSerializer,
        responses={
            200: serializers.SessionSheetSerializer,
            400: serializers.SessionRefusedSerializer,
        },
    )
    def put(self, request, pk, session):
        activity, _ = self.taken()
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        given = body.validated_data["marks"]
        with database_rules():
            lock(activity)
            activity, session = self.taken()
            self.locked(activity, [mark["student"] for mark in given], "activity_points_hold")
            refusal = self.save_marks(self.rows(activity, session), session, given)
        if refusal:  # not a ValidationError, which would turn the ids into text
            return Response(refusal, status=status.HTTP_400_BAD_REQUEST)
        return self.sheet(activity, session)

    def save_marks(self, rows, session, given):
        """Writes the marks that differ; or nothing, returning what refuses the sheet."""
        roster = [(row["id"], row["name"], not row["locked"]) for row in rows]
        if misfit := sheet_misfit(roster, [mark["student"] for mark in given]):
            return misfit
        by_student = {row["id"]: row for row in rows}
        errors, changed = [], []
        for mark in given:
            row = by_student[mark["student"]]
            now = row["mark"]
            if now and now.status == mark["status"]:
                continue
            code = None
            if row["locked"]:
                code = "semester_locked"
            elif (now.pk if now else None) != mark["expected"]:
                code = "changed_meanwhile"
            if code:
                errors.append({"student": row["id"], "code": code})
            changed.append(
                ActivityMark(
                    school=self.request.school,
                    session=session,
                    student_id=row["id"],
                    status=mark["status"],
                    by=self.request.membership,
                )
            )
        if errors:
            return {"marks": errors}
        ActivityMark.objects.bulk_create(changed)
        return None


class AdjustPointsView(ActivityBase):
    """Whoever runs the activity adds to a student's points of it, or takes from them."""

    serializer_class = serializers.AdjustmentSerializer

    @extend_schema(
        responses={
            201: serializers.AdjustedSerializer,
            400: serializers.AdjustmentRefusedSerializer,
        }
    )
    def post(self, request, pk):
        activity = self.managed()
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        given = body.validated_data
        student = given["student_id"]
        with database_rules():
            lock(activity)
            self.managed()
            if self.has(activity, student)[1] != given.pop("expected"):
                raise ValidationError({"expected": ["changed_meanwhile"]})
            ActivityPointAdjustment.objects.create(
                school=request.school, activity=activity, by=request.membership, **given
            )
        present, points = self.has(activity, student)
        data = {"student": student, "sessions_present": present, "points": points}
        return Response(serializers.AdjustedSerializer(data).data, status=status.HTTP_201_CREATED)


class ParticipantPointsView(ActivityBase):
    """What one participant has of the activity, for whoever may adjust it."""

    serializer_class = serializers.ParticipantPointsSerializer

    def get(self, request, pk, registration):
        activity = self.managed()
        student = get_object_or_404(Registration, pk=registration, activity=activity).student_id
        present, points = self.has(activity, student)
        data = {
            "student": student,
            "sessions_present": present,
            "sessions_needed": activity.sessions_needed,
            "points": points,
        }
        return Response(self.get_serializer(data).data)


class ClassPointsView(AskedMixin, GenericAPIView):
    """What a class's students did in the activities of a term, beside the conduct sheet: for the
    class's homeroom teacher and the principal board. It rates nothing."""

    permission_classes = [HasMembership, Can(PARTICIPANTS, asked_class)]
    serializer_class = serializers.ClassPointsSerializer
    query = LockSemesterSerializer

    @extend_schema(
        parameters=[OpenApiParameter(name, int, required=True) for name in ("school_class", "term")]
    )
    def get(self, request):
        given = self.asked(request)
        term, klass = given["term"], given["school_class"]
        check_term(klass, term)
        students = {
            row["id"]: {"id": row["id"], "name": row["name"], "points": 0, "activities": []}
            for row in term_students(klass, term, timezone.localdate())
            if row["rateable"]
        }
        for done in activities_done(request.school, students, term):
            row = students[done.student_id]
            row["points"] += done.has_points
            row["activities"].append(
                {
                    "id": done.pk,
                    "title": done.title,
                    "sessions_present": done.sessions_present,
                    "points": done.has_points,
                }
            )
        body = {"school_class": klass.pk, "term": term.pk, "students": students.values()}
        return Response(self.get_serializer(body).data)
