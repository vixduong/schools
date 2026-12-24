"""A Preschool child's health record for the child's Guardians (docs/slices/6-slice-3.md): what the
School has on it, and what they tell it. A child outside the member's reach, or who has left, is a
404."""

from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.exceptions import PermissionDenied
from rest_framework.generics import GenericAPIView
from rest_framework.response import Response

from accounts.permissions import HasMembership
from permissions.actor import Actor
from permissions.engine import can
from permissions.matrix import Scope

from . import health_serializers as serializers
from .health_views import add_condition, conditions_of, growth_as_it_stands
from .portal_views import child_in_care


class ChildHealthRecordView(GenericAPIView):
    permission_classes = [HasMembership]
    serializer_class = serializers.ChildHealthSerializer

    def get(self, request, pk):
        child = child_in_care(request, pk)
        body = {
            "conditions": conditions_of(child),
            "growth": growth_as_it_stands().filter(student=child),
        }
        return Response(self.get_serializer(body).data)


class ProposeConditionView(GenericAPIView):
    """A Guardian tells the School of an allergy, a condition or a diet. The class sees it at once,
    as not accepted yet; staff accept it or end it."""

    permission_classes = [HasMembership]
    serializer_class = serializers.ChildConditionSerializer

    @extend_schema(
        responses={
            201: serializers.ChildConditionSerializer,
            400: serializers.HealthConditionRefusedSerializer,
        }
    )
    def post(self, request, pk):
        child = child_in_care(request, pk)
        if not can(Actor.of(request), "child_health.propose", child, scope=Scope.LINKED):
            raise PermissionDenied
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        created = add_condition(request, child, body.validated_data, proposed=True)
        return Response(self.get_serializer(created).data, status=status.HTTP_201_CREATED)
