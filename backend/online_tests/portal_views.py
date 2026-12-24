"""The released results of a child's online tests, for their Guardians (docs/slices/3-slice-4.md):
the title, the date and the result, never the questions (docs/phase-3.md Q9)."""

from drf_spectacular.utils import extend_schema
from rest_framework.generics import GenericAPIView
from rest_framework.response import Response

from accounts.permissions import HasMembership
from portal.views import get_child

from . import serializers
from .models import Attempt
from .results import released_results


class ChildTestResultsView(GenericAPIView):
    """The latest first. A child outside the member's reach is a 404."""

    permission_classes = [HasMembership]
    serializer_class = serializers.ChildTestResultSerializer

    @extend_schema(responses=serializers.ChildTestResultSerializer(many=True))
    def get(self, request, pk):
        child = get_child(request, pk)
        rows = released_results(Attempt.objects.filter(student=child))
        rows.sort(key=lambda row: row.sitting.attempt.submitted_at, reverse=True)
        return Response(serializers.ChildTestResultSerializer(rows, many=True).data)
