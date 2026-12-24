"""Activities for the staff who run them (docs/slices/5-slice-1.md): the principal board, the
homeroom teacher of the class, and the person in charge, who reads only. The database holds the
rules (migrations 0002 and 0003); a view that moves a registration takes the activity FOR UPDATE
first, as the queue does."""

from django.db.models import BooleanField, CharField, F, Func, IntegerField, Prefetch, Q, Value
from django.db.models.expressions import RawSQL
from django.shortcuts import get_object_or_404
from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.generics import GenericAPIView
from rest_framework.response import Response

from accounts.models import Membership, RoleAssignment
from accounts.permissions import HasMembership
from permissions.actor import Actor
from permissions.engine import can, visible_classes, visible_students
from schools.views import database_rules

from . import serializers
from .models import Activity, ActivitySession, Registration

PARTICIPANTS = "activity.view_participants"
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
