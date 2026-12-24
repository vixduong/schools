"""What a Preschool child's Guardians read of the observations (docs/slices/6-slice-4.md): the notes
marked for them and the stages that are released now. A child outside the member's reach is a 404,
as in `portal.views`, and so is one who has left the School."""

from django.db.models import OuterRef, Subquery
from drf_spectacular.utils import extend_schema
from rest_framework.exceptions import NotFound
from rest_framework.generics import GenericAPIView
from rest_framework.response import Response

from accounts.permissions import HasMembership
from permissions.actor import Actor
from portal.views import get_child, may_read

from . import observation_serializers as serializers
from .observation_models import Observation, StageAssessment, StageRelease
from .observation_views import in_domain_order, uses_marks


def released_stages(child):
    """The released stages that say something of the child, each with its `assessments`. A mark
    only while the School uses them and did when the stage was released; a domain without a text
    or a mark to show is left out, and so is a stage without a domain."""
    last = StageRelease.objects.filter(stage=OuterRef("stage")).order_by("-id")
    rows = (
        StageAssessment.objects.filter(student=child)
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

    @extend_schema(responses=serializers.ChildObservationsSerializer)
    def get(self, request, pk):
        child = get_child(request, pk)
        if not may_read(Actor.of(request), "observation.write", child, released=True):
            raise NotFound
        # shortcut: all the child's years in one answer; by year with 6-slice-6
        notes = Observation.objects.filter(student=child, for_family=True)
        body = {
            "notes": notes.select_related("by__account").order_by("-on", "-id"),
            "stages": released_stages(child),
        }
        return Response(self.get_serializer(body).data)
