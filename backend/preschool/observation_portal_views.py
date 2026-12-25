"""What a Preschool child's Guardians read by School year (docs/slices/6-slice-4.md, 6-slice-6.md):
the notes marked for them, the stages that are released now and the attendance, also once the child
is in another Level. A child outside the member's reach is a 404, as in `portal.views`. After the
child has left the Preschool for good, stages and attendance stay until that School year ends; the
notes do not. A child who left from another Level opens nothing here."""

from django.db.models import OuterRef, Subquery
from django.utils import timezone
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework.exceptions import NotFound
from rest_framework.generics import GenericAPIView
from rest_framework.response import Response

from accounts.permissions import HasMembership
from permissions.actor import Actor
from portal.views import asked_of, form_of, get_child, latest_enrollments, may_read
from schools.models import Level, SchoolYear

from . import observation_serializers as serializers
from .models import DayAttendance
from .observation_models import Observation, StageAssessment, StageRelease
from .observation_views import in_domain_order, uses_marks

YEAR = OpenApiParameter(
    "year", int, description="A School year of the child in the Preschool; default the latest"
)


def preschool_year(request, child):
    """The year of `?year=`, None for a child never in the Preschool, and what the answer says of
    the years. A 404 for a child who left the School from another Level."""
    at_school = Actor.of(request).student_access[child.pk].at_school
    if not at_school and form_of(latest_enrollments([child]).get()) != "preschool":
        raise NotFound
    years = SchoolYear.objects.filter(
        enrollment__student=child,
        enrollment__valid_from__lte=timezone.localdate(),
        enrollment__school_class__grade__level__kind=Level.Kind.PRESCHOOL,
    )
    years = list(years.distinct().order_by("-starts_on"))
    year = asked_of(request, "year", years) or next(iter(years), None)
    return year, {"year": year and year.pk, "years": years}


def released_stages(child, year):
    """The released stages of the year that say something of the child, each with its
    `assessments`. A mark only while the School uses them and did when the stage was released; a
    domain without a text or a mark to show is left out, and so is a stage without a domain."""
    last = StageRelease.objects.filter(stage=OuterRef("stage")).order_by("-id")
    rows = (
        StageAssessment.objects.filter(student=child, stage__school_class__school_year=year)
        .annotate(
            last_action=Subquery(last.values("action")[:1]),
            with_marks=Subquery(last.values("with_marks")[:1]),
        )
        .filter(last_action=StageRelease.Action.RELEASE)
        .select_related("stage", "by__account")
        .order_by("-stage__to_on", "-stage_id")
    )
    marks, stages = uses_marks(), {}
    for row in rows:
        row.mark = row.mark if marks and row.with_marks else None
        if row.text or row.mark:
            stages.setdefault(row.stage_id, (row.stage, []))[1].append(row)
    for stage, assessments in stages.values():
        stage.assessments = in_domain_order(assessments)
    return [stage for stage, _ in stages.values()]


class ChildObservationsView(GenericAPIView):
    permission_classes = [HasMembership]
    serializer_class = serializers.ChildObservationsSerializer

    @extend_schema(
        parameters=[YEAR],
        responses={
            200: serializers.ChildObservationsSerializer,
            400: serializers.ChildYearRefusedSerializer,
        },
    )
    def get(self, request, pk):
        child, actor = get_child(request, pk), Actor.of(request)
        if not may_read(actor, "observation.write", child, released=True):
            raise NotFound
        year, body = preschool_year(request, child)
        notes = Observation.objects.none()
        if year and actor.student_access[child.pk].at_school:
            days = (year.starts_on, year.ends_on)
            notes = Observation.objects.filter(student=child, for_family=True, on__range=days)
        body["notes"] = notes.select_related("by__account").order_by("-on", "-id")
        body["stages"] = released_stages(child, year)
        return Response(self.get_serializer(body).data)


class ChildAttendanceView(GenericAPIView):
    """The days of the year a mark was taken, the latest first."""

    permission_classes = [HasMembership]
    serializer_class = serializers.ChildAttendanceSerializer

    @extend_schema(
        parameters=[YEAR],
        responses={
            200: serializers.ChildAttendanceSerializer,
            400: serializers.ChildYearRefusedSerializer,
        },
    )
    def get(self, request, pk):
        child = get_child(request, pk)
        if not may_read(Actor.of(request), "day_attendance.view", child, released=True):
            raise NotFound
        year, body = preschool_year(request, child)
        marks = DayAttendance.objects.filter(student=child, school_class__school_year=year)
        body["days"] = marks.order_by("-on")
        return Response(self.get_serializer(body).data)
