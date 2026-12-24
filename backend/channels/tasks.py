"""Handing paid messages to the provider, each at most once (docs/slices/5-slice-3.md). The School
scopes are short and the provider is called between them, outside any transaction.

Nothing the provider raises leaves a task: the worker stores an exception's text in a table without
RLS. The log says ids and types of exceptions, never a number, a name or a reference."""

import logging
import re
from datetime import timedelta

from django.db.models import Q
from django.db.models.functions import Now
from django.utils import timezone
from django_tasks import task

from tenancy.rls import school_scope, set_actor

from . import providers
from .models import CHANNEL_OFF, TRY_LATER, UNKNOWN, ChannelSend, ChannelSetting, Message
from .sending import agreed, guardians, opens_at, parts, template_params

logger = logging.getLogger(__name__)

# A send's next turn is queued before this one calls the provider, so that a worker that dies
# leaves it to go on. A message handed over longer ago than ANSWER_WITHIN has lost its answer.
NEXT_TURN = timedelta(minutes=15)
ANSWER_WITHIN = timedelta(minutes=10)
# How long after a send, and after each time before, the provider is asked what became of it.
CHECKS = (
    timedelta(minutes=10),
    timedelta(hours=1),
    timedelta(hours=6),
    timedelta(days=1),
    timedelta(days=3),
)

# As a class's files: a signing request expires after ten minutes, a message can wait.
# shortcut: one turn holds its worker until every message is out, run a second db_worker when
# signing requests expire meanwhile.
BELOW_THE_REST = -10

Status = Message.Status
WITHOUT_ANSWER = Q(status=Status.FAILED, error_code=UNKNOWN)


@task(priority=BELOW_THE_REST)
def send_messages(school_id: int, send_id: int) -> None:
    """One turn of a send: every message still queued, unless it is night. Two turns at once share
    the messages between them. A send without a turn is given one by `manage.py resume_sends`."""
    now = timezone.now()
    opens = opens_at(now)
    with school_scope(school_id):
        send = ChannelSend.objects.select_related("notice__school").get(pk=send_id)
        if send.status == ChannelSend.Status.DONE:
            return
        send_messages.using(run_after=opens if opens > now else now + NEXT_TURN).enqueue(
            school_id=school_id, send_id=send_id
        )
        if opens > now:
            return
        _move(send, ChannelSend.Status.QUEUED, ChannelSend.Status.SENDING)
        # By the database's clock, which said when they were handed over.
        Message.objects.filter(
            send=send, status=Status.SENDING, claimed_at__lte=Now() - ANSWER_WITHIN
        ).update(status=Status.FAILED, error_code=UNKNOWN)
    provider = _provider(send.channel)
    while _send_next(send, provider):
        pass
    with school_scope(school_id):
        waiting = Message.objects.filter(send=send, status__in=[Status.QUEUED, Status.SENDING])
        if not waiting.exists() and _move(
            send, ChannelSend.Status.SENDING, ChannelSend.Status.DONE
        ):
            check_messages.using(run_after=now + CHECKS[0]).enqueue(
                school_id=school_id, send_id=send_id, turn=0
            )


def _move(send, before, after) -> int:
    """The audit log's actor is the member who asked for the send."""
    set_actor("member", send.asked_by_id)
    return ChannelSend.objects.filter(pk=send.pk, status=before).update(status=after)


def _provider(channel):
    try:
        return providers.provider(channel)
    except Exception as error:
        logger.error("no provider for %s (%s)", channel, type(error).__name__)
        return None


def _send_next(send, provider) -> bool:
    """Hand over the next queued message, or skip it. False ends the turn: there is none, night
    fell, this worker has no provider, or the provider takes no more now."""
    with school_scope(send.school_id):
        if opens_at(now := timezone.now()) > now:
            return False
        message = (
            Message.objects.select_for_update(no_key=True, skip_locked=True)
            .filter(send=send, status=Status.QUEUED)
            .order_by("id")
            .first()
        )
        if message is None:
            return False
        row = Message.objects.filter(pk=message.pk)
        setting = ChannelSetting.objects.get(channel=send.channel)
        found = guardians(send.notice, membership=message.membership_id)
        student, phone = found.get(message.membership_id, ("", None))
        params = template_params(send.notice.school, student) if found else {}
        if not setting.enabled:
            reason = CHANNEL_OFF
        elif provider is None:
            return False  # this worker's configuration, not the message's: it stays queued
        elif not found:
            reason = "not_linked"
        elif not phone:
            reason = "no_number"
        elif (send.channel, message.membership_id) not in agreed([message.membership_id]):
            reason = "not_agreed"
        elif parts(send.channel, params) > message.parts:
            reason = "text_changed"
        else:
            reason = None
        if reason:
            row.update(status=Status.SKIPPED, error_code=reason, cost=0)
            return True
        row.update(status=Status.SENDING, provider=provider.name, error_code="")
    try:
        answer = provider.send(
            phone, setting.template_id, setting.sender_name, params, str(message.reference)
        )
    except Exception as error:
        logger.warning("message %s: no answer (%s)", message.pk, type(error).__name__)
        answer = None
    if not isinstance(answer, providers.Sent | providers.Refused | providers.NotNow):
        answer = None
    _record(send.school_id, message.pk, answer)
    return not isinstance(answer, providers.NotNow)


def _record(school_id, message_id, answer) -> None:
    """What the provider says of a message. A result that is known stays."""
    with school_scope(school_id):
        row = Message.objects.filter(pk=message_id)
        match answer:
            case providers.Sent(ref):
                ref = ref if isinstance(ref, str) and len(ref) <= 200 else ""  # the column's length
                row.filter(WITHOUT_ANSWER | Q(status=Status.SENDING)).update(
                    status=Status.SENT, provider_ref=ref, error_code=""
                )
            case providers.Delivered():
                row.filter(WITHOUT_ANSWER | Q(status=Status.SENT)).update(
                    status=Status.DELIVERED, error_code=""
                )
            case providers.Refused(code, charged):
                row.filter(WITHOUT_ANSWER | Q(status__in=[Status.SENDING, Status.SENT])).update(
                    status=Status.FAILED, error_code=_code(code), **({} if charged else {"cost": 0})
                )
            case providers.NotNow():
                # The setting first, as a send and the turning off lock them: a channel turned off
                # since the message was handed over had no queued message here to skip.
                setting = ChannelSetting.objects.select_for_update(no_key=True).get(
                    channel__in=row.values("send__channel")
                )
                if (
                    row.filter(status=Status.SENDING).update(
                        status=Status.QUEUED, error_code=TRY_LATER
                    )
                    and not setting.enabled
                ):
                    row.update(status=Status.SKIPPED, error_code=CHANNEL_OFF, cost=0)
            case _:
                row.filter(status=Status.SENDING).update(status=Status.FAILED, error_code=UNKNOWN)


def _code(code) -> str:
    """The provider's code if it is one: never a text or a number of someone's."""
    text = str(code or "")
    is_code = re.fullmatch(r"[A-Za-z0-9_-]{1,40}", text) and len(re.findall(r"\d", text)) < 7
    return text if is_code and text != UNKNOWN else "other"


@task(priority=BELOW_THE_REST)
def check_messages(school_id: int, send_id: int, turn: int) -> None:
    """Ask the provider what became of a send's messages, those without an answer too, and queue
    the next time while one is open. After the last time a row stays as it is."""
    with school_scope(school_id):
        send = ChannelSend.objects.get(pk=send_id)
        waiting = list(
            Message.objects.filter(WITHOUT_ANSWER | Q(status=Status.SENT), send=send).order_by("id")
        )
        if waiting and turn + 1 < len(CHECKS):
            check_messages.using(run_after=timezone.now() + CHECKS[turn + 1]).enqueue(
                school_id=school_id, send_id=send_id, turn=turn + 1
            )
    provider = _provider(send.channel)
    for message in waiting if provider else ():
        if message.provider != provider.name:
            continue
        try:
            answer = provider.status(str(message.reference), message.provider_ref)
        except Exception as error:
            logger.warning("message %s: not checked (%s)", message.pk, type(error).__name__)
            continue
        _record(school_id, message.pk, answer)
