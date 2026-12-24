"""A Preschool child's days and medicine for their Guardians (docs/slices/6-slice-2.md). A child
outside the member's reach is a 404, as in `portal.views`, and so is one who has left the School:
a child's health is not a post-leave read."""

from datetime import timedelta

from django.db.models import Exists, OuterRef
from django.shortcuts import get_object_or_404
from django.utils import timezone
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import status
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.fields import DateField
from rest_framework.generics import GenericAPIView
from rest_framework.response import Response

from accounts.permissions import HasMembership
from permissions.actor import Actor
from permissions.engine import can
from portal.views import get_child, may_read
from schools.views import database_rules

from . import serializers
from .models import DayLog, DayLogRelease, HealthNote, MedicineRequest
from .views import (
    ask_first,
    latest_values,
    lock_child,
    notes_shown,
    requests_on,
    sender_is_linked,
)


def month_param(request):
    """The first and last day of `?month=` (YYYY-MM), default this month."""
    raw = request.query_params.get("month")
    first = timezone.localdate().replace(day=1)
    if raw is not None:
        try:
            first = DateField().run_validation(f"{raw}-01")
        except ValidationError as error:
            raise ValidationError({"month": error.detail}) from None
    try:
        return first, (first + timedelta(days=31)).replace(day=1) - timedelta(days=1)
    except OverflowError:  # 9999-12
        raise ValidationError({"month": ["out_of_range"]}) from None


def child_in_care(request, pk):
    """The child, whose health the member reads as their Guardian."""
    child = get_child(request, pk)
    if not may_read(Actor.of(request), "child_health.view", child, released=False):
        raise NotFound
    return child


class ChildDaysView(GenericAPIView):
    """The days of a month the School wrote something of, latest first: the child's log once the
    class's day is sent, as it stands now, and the health notes at once. A log sent blank says
    nothing and is left out."""

    permission_classes = [HasMembership]
    serializer_class = serializers.ChildMonthSerializer

    @extend_schema(
        parameters=[OpenApiParameter("month", str, description="YYYY-MM; default this month")],
        responses=serializers.ChildMonthSerializer,
    )
    def get(self, request, pk):
        child = child_in_care(request, pk)
        first, last = month_param(request)
        days = {}

        def day(on):
            return days.setdefault(on, {"on": on, "log": None, "health_notes": []})

        if may_read(Actor.of(request), "day_log.write", child, released=True):
            sent = DayLogRelease.objects.filter(
                school_class=OuterRef("school_class"), on=OuterRef("on")
            )
            logs = DayLog.objects.filter(Exists(sent), student=child, on__range=(first, last))
            for log, now in latest_values(logs):
                if now.corrected or now.values() != DayLog().values():
                    day(log.on)["log"] = now
        notes = HealthNote.objects.filter(student=child, on__range=(first, last))
        for note in notes_shown(notes):
            day(note.on)["health_notes"].append(note)
        body = {
            "month": f"{first:%Y-%m}",
            "days": [days[on] for on in sorted(days, reverse=True)],
        }
        return Response(self.get_serializer(body).data)


def requests_shown(child):
    return requests_on(MedicineRequest.objects.filter(student=child), timezone.localdate())


def may_ask(request, child):
    if not can(Actor.of(request), "medicine.request", child):
        raise PermissionDenied


class ChildMedicineView(GenericAPIView):
    """The medicine asked for the child, newest first, whichever Guardian sent it; and a Guardian
    asks for one, from today and for at most 14 days."""

    permission_classes = [HasMembership]
    serializer_class = serializers.ChildMedicineSerializer

    @extend_schema(responses=serializers.ChildMedicineSerializer(many=True))
    def get(self, request, pk):
        requests = requests_shown(child_in_care(request, pk)).order_by("-id")
        return Response(self.get_serializer(requests, many=True).data)

    @extend_schema(
        responses={
            201: serializers.ChildMedicineSerializer,
            400: serializers.MedicineRefusedSerializer,
        }
    )
    def post(self, request, pk):
        child = child_in_care(request, pk)
        may_ask(request, child)
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        asked = body.validated_data
        overlapping = MedicineRequest.objects.filter(
            student=child,
            status=MedicineRequest.Status.OPEN,
            from_on__lte=asked["to_on"],
            to_on__gte=asked["from_on"],
        )

        def same(requests):  # compared here: no statement holds the words before they are allowed
            words = ("medicine", "dose", "when_to_give")
            return [r.pk for r in requests if all(getattr(r, w) == asked[w] for w in words)]

        with database_rules():
            # One whose sender is no longer a Guardian is not given: this one takes its place.
            # First, as a giving takes the request before the child.
            ended = same(overlapping.filter(~sender_is_linked(timezone.localdate())))
            overlapping.filter(pk__in=ended).update(status=MedicineRequest.Status.WITHDRAWN)
            lock_child(child, asked["from_on"])
            ask_first(
                "medicine_request_refusal",
                child.school_id,
                pk,
                request.membership.pk,
                asked["from_on"],
                asked["to_on"],
            )
            if same(overlapping):
                raise ValidationError({"constraint": ["medicinerequest_not_sent_twice"]})
            created = MedicineRequest.objects.create(
                school=request.school, student=child, guardian=request.membership, **asked
            )
        shown = requests_shown(child).get(pk=created.pk)
        return Response(self.get_serializer(shown).data, status=status.HTTP_201_CREATED)


class WithdrawMedicineView(GenericAPIView):
    """It is given no more; what was given stays. Any Guardian of the child may: the one who sent
    it may no longer be one. A request already withdrawn is returned as it is."""

    permission_classes = [HasMembership]
    serializer_class = serializers.ChildMedicineSerializer

    @extend_schema(request=None, responses=serializers.ChildMedicineSerializer)
    def post(self, request, pk, medicine):
        child = child_in_care(request, pk)
        may_ask(request, child)
        found = MedicineRequest.objects.filter(student=child, pk=medicine)
        with database_rules():
            asked = get_object_or_404(found.select_for_update(no_key=True))
            if asked.status == MedicineRequest.Status.OPEN:
                found.update(status=MedicineRequest.Status.WITHDRAWN)
        return Response(self.get_serializer(requests_shown(child).get(pk=medicine)).data)
