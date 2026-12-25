"""The School's menu, a week at a time (docs/slices/6-slice-6.md): written by the principal board,
read by the homeroom teachers of the Preschool classes and, in the portal, by the Guardians."""

from datetime import timedelta

from django.utils import timezone
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.fields import DateField
from rest_framework.generics import GenericAPIView
from rest_framework.response import Response

from accounts.permissions import HasMembership
from permissions.actor import Actor
from permissions.engine import can, visible_classes
from portal.views import form_of, get_child, latest_enrollments, may_read
from schools.models import Level
from schools.views import database_rules

from . import serializers
from .models import Menu

WEEK = OpenApiParameter("week", str, description="Any day of it (YYYY-MM-DD); default this week")


def week_param(request):
    """The Monday and the Sunday of `?week=`."""
    raw = request.query_params.get("week")
    on = timezone.localdate()
    if raw is not None:
        try:
            on = DateField().run_validation(raw)
        except ValidationError as error:
            raise ValidationError({"week": error.detail}) from None
    monday = on - timedelta(days=on.weekday())
    try:
        return monday, monday + timedelta(days=6)
    except OverflowError:  # the last days of 9999
        raise ValidationError({"week": ["out_of_range"]}) from None


def menu_of(first, last):
    meals = Menu.objects.filter(on__range=(first, last)).exclude(text="").order_by("on", "meal")
    return {"from_on": first, "to_on": last, "meals": meals}


class MenuView(GenericAPIView):
    permission_classes = [HasMembership]
    serializer_class = serializers.SaveMenuSerializer

    def sheet(self, request, week):
        may = can(Actor.of(request), "menu.write", request.school)
        body = {**menu_of(*week), "can_write": may}
        return Response(serializers.StaffMenuWeekSerializer(body).data)

    @extend_schema(
        parameters=[WEEK],
        responses={
            200: serializers.StaffMenuWeekSerializer,
            400: serializers.MenuRefusedSerializer,
        },
    )
    def get(self, request):
        actor = Actor.of(request)
        if not can(actor, "menu.write", request.school, read=True):
            classes = visible_classes(actor, "menu.write", read=True)
            if not classes.filter(grade__level__kind=Level.Kind.PRESCHOOL).exists():
                raise PermissionDenied
        return self.sheet(request, week_param(request))

    @extend_schema(
        parameters=[WEEK],
        responses={
            200: serializers.StaffMenuWeekSerializer,
            400: serializers.MenuRefusedSerializer,
        },
    )
    def put(self, request):
        if not can(Actor.of(request), "menu.write", request.school):
            raise PermissionDenied
        first, last = week_param(request)
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        meals = body.validated_data["meals"]
        if any(not first <= meal["on"] <= last for meal in meals):
            raise ValidationError({"meals": ["outside_week"]})
        if len({(meal["on"], meal["meal"]) for meal in meals}) < len(meals):
            raise ValidationError({"meals": ["meal_twice"]})
        by_whom = {"school": request.school, "by": request.membership, "at": timezone.now()}
        # In one order, so that two saves at once take turns; of one meal the last counts.
        meals.sort(key=lambda meal: (meal["on"], meal["meal"]))
        with database_rules():
            Menu.objects.bulk_create(
                [Menu(**meal, **by_whom) for meal in meals],
                update_conflicts=True,
                unique_fields=["school", "on", "meal"],
                update_fields=["text", "by", "at"],
            )
        return self.sheet(request, (first, last))


class ChildMenuView(GenericAPIView):
    """The menu for the Guardians of a child in the Preschool; for any other child a 404."""

    permission_classes = [HasMembership]
    serializer_class = serializers.MenuWeekSerializer

    @extend_schema(
        parameters=[WEEK],
        responses={200: serializers.MenuWeekSerializer, 400: serializers.MenuRefusedSerializer},
    )
    def get(self, request, pk):
        child = get_child(request, pk)
        may = may_read(Actor.of(request), "menu.write", child, released=False)
        if not may or form_of(latest_enrollments([child]).get()) != "preschool":
            raise NotFound
        return Response(self.get_serializer(menu_of(*week_param(request))).data)
