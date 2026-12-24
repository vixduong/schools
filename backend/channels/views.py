"""The paid channels of a School (docs/slices/5-slice-3.md): the principal board's settings and the
ledger, what sending a notice would cost, and the send. Amounts are whole đồng."""

import re
from datetime import datetime

from django.db import models
from django.db.models.functions import Coalesce
from django.shortcuts import get_object_or_404
from django.utils import timezone
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import status
from rest_framework.exceptions import APIException, NotFound, PermissionDenied, ValidationError
from rest_framework.generics import GenericAPIView
from rest_framework.response import Response

from accounts.permissions import HasMembership
from notices.models import Notice
from permissions.actor import Actor
from permissions.drf import Can
from permissions.engine import can, visible_students
from permissions.matrix import Scope
from schools.views import database_rules

from . import providers, serializers
from .models import (
    CHANNEL_OFF,
    Channel,
    ChannelConsent,
    ChannelSend,
    ChannelSetting,
    Message,
)
from .sending import agreed, estimates, reserve, used
from .tasks import send_messages

# As `notices.views.SEND_SCOPE`; a notice to another audience goes on no paid channel.
SEND_SCOPE = {
    Notice.Audience.SCHOOL: Scope.SCHOOL,
    Notice.Audience.HOMEROOM_GUARDIANS: Scope.HOMEROOM_CLASS,
}
REFUSED = serializers.ChannelRefusedSerializer


class NoProvider(APIException):
    status_code = status.HTTP_409_CONFLICT


def no_provider():
    return NoProvider({"status": ["no_provider"]})


def known(channel: str) -> str:
    if channel not in Channel.values:
        raise NotFound
    return channel


def settings_by_channel() -> dict[str, ChannelSetting | None]:
    found = {setting.channel: setting for setting in ChannelSetting.objects.all()}
    return {channel: found.get(channel) for channel in Channel.values}


def described(school, channel, setting) -> dict:
    spent = used(school, channel)
    limit = setting.monthly_limit if setting else 0
    return {
        "channel": channel,
        "connected": setting is not None and providers.is_configured(channel),
        "enabled": setting is not None and setting.enabled,
        "price": setting and setting.price,
        "monthly_limit": limit,
        "template_id": setting.template_id if setting else "",
        "sender_name": setting.sender_name if setting else "",
        "used": spent,
        "remaining": max(limit - spent, 0),
    }


def channel_sends():
    """Sends with their cost and, per status, the number of their messages."""
    return ChannelSend.objects.select_related("notice__school_class", "asked_by__account").annotate(
        cost=Coalesce(models.Sum("message__cost"), 0),
        **{
            value: models.Count("message", filter=models.Q(message__status=value))
            for value in Message.Status.values
        },
    )


class ChannelsView(GenericAPIView):
    """Both paid channels with their settings and what is used of this month's limit."""

    permission_classes = [HasMembership, Can("channel.configure", read=True)]
    serializer_class = serializers.ChannelSettingSerializer

    @extend_schema(responses=serializers.ChannelSettingSerializer(many=True))
    def get(self, request):
        rows = [described(request.school, *each) for each in settings_by_channel().items()]
        return Response(self.get_serializer(rows, many=True).data)


class ChannelView(GenericAPIView):
    """Turn a channel on or off and set its monthly limit. Turning it off skips the messages still
    queued, so that none goes out when it is on again. The price, the template and the sender's
    name are the platform operator's (`manage.py set_channel`)."""

    permission_classes = [HasMembership, Can("channel.configure")]
    serializer_class = serializers.ChannelSettingSerializer

    @extend_schema(
        request=serializers.ChangeChannelSerializer,
        responses={200: serializers.ChannelSettingSerializer, 400: REFUSED, 409: REFUSED},
    )
    def patch(self, request, channel):
        rows = ChannelSetting.objects.filter(channel=known(channel))
        body = serializers.ChangeChannelSerializer(data=request.data, partial=True)
        body.is_valid(raise_exception=True)
        change = body.validated_data
        shown = change.pop("shown_limit", None)
        with database_rules():
            # Before the messages, as a send locks them.
            setting = rows.select_for_update(no_key=True).first()
            if setting is None:
                raise no_provider()
            if shown not in (None, setting.monthly_limit):
                raise ValidationError({"monthly_limit": ["changed"]})
            if change:
                rows.update(**change)
            if change.get("enabled") is False:
                # Waits for a message that a worker holds. `status` is asked of the row itself, not
                # through a join: it is then asked again, and one handed over meanwhile is left.
                Message.objects.filter(
                    send__in=ChannelSend.objects.filter(channel=channel),
                    status=Message.Status.QUEUED,
                ).update(status=Message.Status.SKIPPED, error_code=CHANNEL_OFF, cost=0)
        setting = rows.first()
        return Response(self.get_serializer(described(request.school, channel, setting)).data)


def month_range(raw: str | None) -> tuple[datetime, datetime]:
    """The School's month `YYYY-MM` (default this one): its first moment and the next one's."""
    now = timezone.localtime()
    year, month = now.year, now.month
    if raw is not None:
        if not re.fullmatch(r"20\d\d-(0[1-9]|1[0-2])", raw, re.ASCII):
            raise ValidationError({"month": ["invalid"]})
        year, month = map(int, raw.split("-"))
    first = datetime(year, month, 1, tzinfo=now.tzinfo)
    after = datetime(year + month // 12, month % 12 + 1, 1, tzinfo=now.tzinfo)
    return first, after


class ChannelUsageView(GenericAPIView):
    """The sends asked for in a month, newest first, each with its cost and results."""

    permission_classes = [HasMembership, Can("channel.configure", read=True)]
    serializer_class = serializers.ChannelSendSerializer

    @extend_schema(
        parameters=[OpenApiParameter("month", str, description="YYYY-MM; default this month")],
        responses=serializers.ChannelSendSerializer(many=True),
    )
    def get(self, request):
        first, after = month_range(request.query_params.get("month"))
        sends = channel_sends().filter(created_at__gte=first, created_at__lt=after)
        return Response(self.get_serializer(sends.order_by("-id"), many=True).data)


class NoticeChannelBase(GenericAPIView):
    permission_classes = [HasMembership]

    def get_notice(self, pk) -> Notice:
        """A notice of the School whose paid sending is this member's: the board's for one to the
        whole School, the homeroom teacher's for one to the class's Guardians."""
        notice = get_object_or_404(Notice.objects.select_related("school", "school_class"), pk=pk)
        scope = SEND_SCOPE.get(notice.audience)
        target = notice.school_class or self.request.school
        if scope is None or not can(Actor.of(self.request), "channel.send", target, scope=scope):
            raise PermissionDenied
        return notice


class NoticeChannelsView(NoticeChannelBase):
    """What sending this notice on each paid channel would take now, and what became of it."""

    serializer_class = serializers.NoticeChannelSerializer

    @extend_schema(responses=serializers.NoticeChannelSerializer(many=True))
    def get(self, request, pk):
        notice = self.get_notice(pk)
        found = estimates(notice)
        latest = {
            send.channel: send for send in channel_sends().filter(notice=notice).order_by("id")
        }
        rows = []
        for channel, setting in settings_by_channel().items():
            estimate = found[channel]
            rows.append(
                {
                    **described(request.school, channel, setting),
                    "recipients": len(estimate.parts),
                    "without_number": estimate.without_number,
                    "not_agreed": estimate.not_agreed,
                    "estimated_cost": estimate.cost(setting.price) if setting else 0,
                    "send": latest.get(channel),
                }
            )
        return Response(self.get_serializer(rows, many=True).data)


class NoticeChannelSendView(NoticeChannelBase):
    """Send the notice on a paid channel, once. The channel's row is locked first, so the price,
    the people and the month's use are those the messages are written with. A send that would pass
    the monthly limit is kept as `refused_limit` and sends nothing. The provider hears of the
    messages after the commit, from the task."""

    serializer_class = serializers.ChannelSendSerializer

    @extend_schema(
        request=serializers.SendOnChannelSerializer,
        responses={201: serializers.ChannelSendSerializer, 400: REFUSED, 409: REFUSED},
    )
    def post(self, request, pk, channel):
        notice = self.get_notice(pk)
        body = serializers.SendOnChannelSerializer(data=request.data)
        if not providers.is_configured(known(channel)):
            raise no_provider()
        body.is_valid(raise_exception=True)
        school = request.school
        with database_rules():
            setting = (
                ChannelSetting.objects.select_for_update(no_key=True)
                .filter(channel=channel)
                .first()
            )
            if setting is None:
                raise no_provider()
            if not setting.enabled:
                raise ValidationError({"status": ["off"]})
            before = ChannelSend.objects.filter(notice=notice, channel=channel)
            if before.exclude(status=ChannelSend.Status.REFUSED_LIMIT).exists():
                raise ValidationError({"status": ["already_sent"]})
            estimate = estimates(notice)[channel]
            cost = estimate.cost(setting.price)
            if not estimate.parts:
                raise ValidationError({"recipients": ["none"]})
            now = {"estimated_cost": cost, "recipients": len(estimate.parts)}
            changed = [name for name in now if now[name] != body.validated_data[name]]
            if changed:
                raise ValidationError({name: ["changed"] for name in changed})
            within = reserve(school, channel, cost)
            send = ChannelSend.objects.create(
                school=school,
                notice=notice,
                channel=channel,
                asked_by=request.membership,
                recipients=len(estimate.parts),
                estimated_cost=cost,
                status=(ChannelSend.Status.QUEUED if within else ChannelSend.Status.REFUSED_LIMIT),
            )
            if within:
                Message.objects.bulk_create(
                    Message(
                        school=school,
                        send=send,
                        membership_id=member,
                        parts=parts,
                        cost=setting.price * parts,
                    )
                    for member, parts in estimate.parts.items()
                )
                # With the send, not after it: without the task its messages would hold the limit.
                send_messages.enqueue(school_id=school.pk, send_id=send.pk)
        data = self.get_serializer(channel_sends().get(pk=send.pk)).data
        return Response(data, status=status.HTTP_201_CREATED)


def consents(member) -> list[dict]:
    yes = agreed([member.pk])
    return [
        {
            "channel": channel,
            "connected": setting is not None and providers.is_configured(channel),
            "given": (channel, member.pk) in yes,
        }
        for channel, setting in settings_by_channel().items()
    ]


class ChannelConsentsView(GenericAPIView):
    """Whether this member agreed to messages on each paid channel. Nobody did until they say so."""

    permission_classes = [HasMembership]
    serializer_class = serializers.ChannelConsentSerializer

    @extend_schema(responses=serializers.ChannelConsentSerializer(many=True))
    def get(self, request):
        return Response(self.get_serializer(consents(request.membership), many=True).data)


class ChannelConsentView(GenericAPIView):
    """Agree to a channel (a linked Guardian, for themself alone), or take it back (anyone)."""

    permission_classes = [HasMembership]
    serializer_class = serializers.ChannelConsentSerializer

    @extend_schema(
        request=serializers.GiveChannelConsentSerializer,
        responses={200: serializers.ChannelConsentSerializer, 400: REFUSED},
    )
    def put(self, request, channel):
        body = serializers.GiveChannelConsentSerializer(data=request.data)
        known(channel)
        body.is_valid(raise_exception=True)
        given, member = body.validated_data["given"], request.membership
        if given and not visible_students(Actor.of(request), "channel.consent").exists():
            raise PermissionDenied
        if given != ((channel, member.pk) in agreed([member.pk])):
            with database_rules():
                ChannelConsent.objects.create(
                    school=request.school, membership=member, channel=channel, given=given
                )
        [row] = [row for row in consents(member) if row["channel"] == channel]
        return Response(self.get_serializer(row).data)
