"""Who collects a Preschool child, for the child's Guardians (docs/slices/6-slice-5.md). A child who
is not theirs, or has left the School, is a 404. A Guardian the School bars reads and changes
nothing here and is told to ask the School, not why."""

from datetime import timedelta

from django.shortcuts import get_object_or_404
from django.utils import timezone
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.generics import GenericAPIView
from rest_framework.response import Response

from accounts.permissions import HasMembership
from config.uploads import BoundedUploadMixin
from content.images import MAX_IMAGE_BYTES
from permissions.actor import Actor
from permissions.engine import can
from permissions.matrix import Scope
from schools.models import Student
from schools.views import database_rules

from . import pickup_serializers as serializers
from .models import Collector, DayPermission
from .pickup_views import (
    add_collector,
    ask,
    end_collector,
    hand_overs,
    on_the_list,
    permissions_given,
    private_file,
)
from .views import ask_first

SHOWN_FOR = timedelta(days=30)


def child_of_guardian(request, pk):
    child = Student.objects.filter(pk=pk).first()
    actor = Actor.of(request)
    if child is None or not can(actor, "pickup.manage", child, scope=Scope.LINKED):
        raise NotFound
    if not ask("pickup_guardian_may", child.school_id, request.membership.pk, child.pk):
        raise PermissionDenied("ask_the_school")
    return child


class ChildCollectorsView(BoundedUploadMixin, GenericAPIView):
    """Who may collect the child beside their Guardians, whoever listed them; and a Guardian lists
    somebody, from today or a later day on."""

    permission_classes = [HasMembership]
    serializer_class = serializers.CollectorInputSerializer
    upload_field = "photo"
    max_upload_bytes = MAX_IMAGE_BYTES

    @extend_schema(responses=serializers.CollectorSerializer(many=True))
    def get(self, request, pk):
        rows = on_the_list().filter(student=child_of_guardian(request, pk))
        return Response(serializers.CollectorSerializer(rows, many=True).data)

    @extend_schema(
        request={"multipart/form-data": serializers.CollectorInputSerializer},
        responses={201: serializers.CollectorSerializer, 400: serializers.PickupRefusedSerializer},
    )
    def post(self, request, pk):
        child = child_of_guardian(request, pk)
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        row = add_collector(request, child, body.validated_data)
        return Response(serializers.CollectorSerializer(row).data, status=status.HTTP_201_CREATED)


class ChildEndCollectorView(GenericAPIView):
    """Any Guardian of the child takes somebody off the list, whoever listed them."""

    permission_classes = [HasMembership]
    serializer_class = None

    @extend_schema(request=None, responses={204: None})
    def post(self, request, pk, collector):
        child = child_of_guardian(request, pk)
        return end_collector(request, Collector.objects.filter(student=child), collector)


class ChildCollectorPhotoView(GenericAPIView):
    permission_classes = [HasMembership]
    serializer_class = None

    @extend_schema(responses={(200, "image/*"): OpenApiTypes.BINARY})
    def get(self, request, pk, collector):
        rows = on_the_list().filter(student=child_of_guardian(request, pk)).exclude(photo="")
        return private_file(get_object_or_404(rows, pk=collector).photo, f"collector-{collector}")


class ChildDayPermissionsView(GenericAPIView):
    """The permissions for today and later that nobody withdrew, whichever Guardian gave them; and
    a Guardian gives one, for at most 14 days ahead."""

    permission_classes = [HasMembership]
    serializer_class = serializers.DayPermissionSerializer

    @extend_schema(responses=serializers.DayPermissionSerializer(many=True))
    def get(self, request, pk):
        child = child_of_guardian(request, pk)
        rows = permissions_given().filter(student=child, on__gte=timezone.localdate())
        return Response(self.get_serializer(rows, many=True).data)

    @extend_schema(
        responses={
            201: serializers.DayPermissionSerializer,
            400: serializers.PickupRefusedSerializer,
        }
    )
    def post(self, request, pk):
        child = child_of_guardian(request, pk)
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        given = body.validated_data
        giver = request.membership
        with database_rules():
            ask_first("day_permission_refusal", child.school_id, pk, giver.pk, given["on"])
            same = {"student": child, "on": given["on"], "phone": given["phone"]}
            if DayPermission.objects.filter(withdrawn_at=None, **same).exists():
                raise ValidationError({"constraint": ["daypermission_not_given_twice"]})
            row = DayPermission.objects.create(
                school=request.school, student=child, given_by=giver, **given
            )
        created = permissions_given().get(pk=row.pk)
        return Response(self.get_serializer(created).data, status=status.HTTP_201_CREATED)


class WithdrawDayPermissionView(GenericAPIView):
    """Any Guardian of the child withdraws a permission until it is used. One already withdrawn
    stays so."""

    permission_classes = [HasMembership]
    serializer_class = None

    @extend_schema(request=None, responses={204: None, 400: serializers.PickupRefusedSerializer})
    def post(self, request, pk, permission):
        found = DayPermission.objects.filter(student=child_of_guardian(request, pk))
        with database_rules():
            row = get_object_or_404(found.select_for_update(no_key=True), pk=permission)
            if row.withdrawn_at is None:
                found.filter(pk=permission).update(withdrawn_at=timezone.now())
        return Response(status=status.HTTP_204_NO_CONTENT)


class ChildHandOversView(GenericAPIView):
    """To whom the child was handed in the last 30 days, latest first, corrections and what they
    correct alike."""

    permission_classes = [HasMembership]
    serializer_class = serializers.HandOverSerializer

    @extend_schema(responses=serializers.HandOverSerializer(many=True))
    def get(self, request, pk):
        child = child_of_guardian(request, pk)
        since = timezone.localdate() - SHOWN_FOR
        rows = hand_overs().filter(student=child, on__gte=since).order_by("-on", "-id")
        return Response(self.get_serializer(rows, many=True).data)
