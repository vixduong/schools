"""Sending paid messages (channels/tasks.py): each is handed to the provider at most once, only by
day, only to a Guardian who still agrees, and what is known of its result and cost is on its row."""

import json
import logging
import threading
from datetime import timedelta

import pytest
from django.core.management import call_command
from django.db import connections
from django.utils import timezone
from django_tasks.base import TaskResultStatus
from django_tasks_db.models import DBTaskResult

from accounts.models import Account, Membership
from channels.models import ChannelConsent, ChannelSend, ChannelSetting, Message
from channels.providers import Delivered, Refused, Sent
from channels.tasks import CHECKS, check_messages, send_messages
from config.observability import JsonFormatter
from notices.tests.conftest import link
from schools.models import GuardianLink, Student
from testing import owner_role

from .conftest import PHONES, without_triggers

pytestmark = pytest.mark.usefixtures("provider", "clock")

TASKS = "channels.tasks."


@pytest.fixture
def send(scope, make_send):
    with scope():
        return make_send()


@pytest.fixture
def run(paid):
    return lambda send: send_messages.func(school_id=paid["school"].pk, send_id=send.pk)


@pytest.fixture
def check(paid):
    return lambda send, turn=0: check_messages.func(
        school_id=paid["school"].pk, send_id=send.pk, turn=turn
    )


@pytest.fixture
def results(scope):
    """The messages of a send by id: (status, error code, cost)."""

    def read(send):
        with scope():
            rows = Message.objects.filter(send=send).order_by("id")
            return list(rows.values_list("status", "error_code", "cost"))

    return read


@pytest.fixture
def status(scope):
    def read(send):
        with scope():
            return ChannelSend.objects.get(pk=send.pk).status

    return read


def queued(name="send_messages"):
    """When each waiting turn of a task begins."""
    rows = DBTaskResult.objects.filter(task_path=TASKS + name, status=TaskResultStatus.READY)
    return sorted(rows.values_list("run_after", flat=True))


def stale(paid, send):
    """A message handed over eleven minutes ago."""
    with without_triggers(paid["school"]):
        Message.objects.filter(send=send, status="sending").update(
            claimed_at=timezone.localtime() - timedelta(days=1)
        )


# --- what is sent ---------------------------------------------------------------------------------


def test_each_guardian_gets_the_template_with_the_school_the_given_name_and_the_address(
    paid, scope, send, run, results, status, provider, settings
):
    settings.SECURE_COOKIES = True
    with scope():
        Student.objects.filter(pk=paid["students"]["an"].pk).update(full_name="Nguyễn Thị Minh An")
    run(send)
    assert [call["to"] for call in provider.sent] == [PHONES["g_an"], PHONES["g_chi"]]
    first = provider.sent[0]
    assert (first["template_id"], first["sender_name"]) == ("template-zalo", "TRUONG A")
    assert first["params"] == {"school": "A", "student": "An", "url": "https://a.localhost"}
    with scope():
        [an, chi] = Message.objects.filter(send=send).order_by("id")
        assert first["reference"] == str(an.reference) != str(chi.reference)
        assert (an.provider, an.provider_ref) == ("fake", f"SECRET-ref-{an.reference}")
    assert results(send) == [("sent", "", 200)] * 2
    assert status(send) == "done"


def test_a_guardian_of_two_students_gets_one_message(paid, scope, make_send, run, provider):
    with scope():
        link(paid["school"], paid["m"]["g_an"], paid["students"]["chi"])
        send = make_send(to=["g_an"])
    run(send)
    assert [call["params"]["student"] for call in provider.sent] == ["An"]


def test_a_student_without_a_name_stops_nobody_elses_message(
    paid, scope, send, run, results, provider
):
    with scope():
        Student.objects.filter(pk=paid["students"]["an"].pk).update(full_name=" ")
    run(send)
    assert [call["params"]["student"] for call in provider.sent] == ["", "Chi"]


# --- never twice ----------------------------------------------------------------------------------


def test_a_second_run_sends_nothing(send, run, results, provider):
    run(send)
    run(send)
    assert len(provider.sent) == 2
    assert results(send) == [("sent", "", 200)] * 2


def test_the_row_says_sending_and_is_committed_before_the_call(paid, send, run, provider, app_conn):
    seen = []

    def look(call):
        app_conn.execute("SELECT set_config('app.school_id', %s, false)", [str(paid["school"].pk)])
        row = app_conn.execute(
            "SELECT status, provider FROM channels_message WHERE reference = %s",
            [call["reference"]],
        )
        seen.append(row.fetchone())
        return Sent("ref")

    provider.answer = staticmethod(look)
    run(send)
    assert seen == [("sending", "fake")] * 2


def raising(error):
    def fail(call):
        raise error

    return fail


@pytest.mark.parametrize(
    "answer",
    [
        raising(ConnectionError("SECRET 0912000101")),
        raising(TimeoutError()),
        lambda call: None,
        lambda call: "sent",
        lambda call: Delivered(),
    ],
    ids=["exception", "timeout", "nothing", "a text", "another answer"],
)
def test_an_answer_that_never_came_is_unknown_paid_for_and_never_sent_again(
    send, run, results, status, provider, answer
):
    provider.answer = staticmethod(answer)
    run(send)
    assert results(send) == [("failed", "unknown", 200)] * 2
    assert status(send) == "done"
    provider.answer = staticmethod(lambda call: Sent("ref"))
    run(send)
    assert len(provider.sent) == 2


class Killed(BaseException):
    pass


def test_a_worker_that_died_after_the_call_sends_that_message_no_more_and_another_goes_on(
    paid, send, run, results, status, provider
):
    provider.answer = staticmethod(raising(Killed()))
    with pytest.raises(Killed):
        run(send)
    assert results(send) == [("sending", "", 200), ("queued", "", 200)]
    assert len(queued()) == 1  # the next turn was there before the call
    provider.answer = staticmethod(lambda call: Sent("ref"))
    run(send)  # it may still be at work: its message is left alone
    assert results(send) == [("sending", "", 200), ("sent", "", 200)]
    assert status(send) == "sending"
    stale(paid, send)
    run(send)
    assert results(send) == [("failed", "unknown", 200), ("sent", "", 200)]
    assert status(send) == "done"
    assert [call["to"] for call in provider.sent] == [PHONES["g_an"], PHONES["g_chi"]]


def test_an_answer_that_came_late_is_still_recorded(paid, send, run, results, provider):
    def late(call):
        if len(provider.sent) == 1:
            stale(paid, send)
            run(send)  # another worker's turn, which gives up on the first message
            assert results(send)[0] == ("failed", "unknown", 200)
        return Sent("ref")

    provider.answer = staticmethod(late)
    run(send)
    assert results(send) == [("sent", "", 200)] * 2
    assert len(provider.sent) == 2


def test_two_workers_at_once_send_each_message_once(send, run, results, status, provider):
    both_in = threading.Barrier(2, timeout=20)

    def meet(call):
        both_in.wait()
        return Sent("ref")

    provider.answer = staticmethod(meet)
    errors = []

    def work():
        try:
            run(send)
        except BaseException as error:
            errors.append(error)
        finally:
            connections.close_all()

    threads = [threading.Thread(target=work) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(30)
    assert errors == []
    assert sorted(call["to"] for call in provider.sent) == [PHONES["g_an"], PHONES["g_chi"]]
    assert results(send) == [("sent", "", 200)] * 2
    assert status(send) == "done"


# --- by day ---------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("at", "opens"), [((21, 0), (7, 0, 1)), ((23, 59), (7, 0, 1)), ((0, 0), (7,)), ((6, 59), (7,))]
)
def test_a_send_by_night_waits_for_seven_in_the_morning(
    send, run, results, status, provider, clock, at, opens
):
    clock(*at)
    run(send)
    assert provider.sent == []
    assert (results(send), status(send)) == ([("queued", "", 200)] * 2, "queued")
    assert queued() == [clock(*opens)]
    run(send)
    assert len(provider.sent) == 2


@pytest.mark.parametrize("at", [(7, 0), (20, 59)])
def test_the_day_is_from_seven_to_nine_in_the_evening(send, run, provider, clock, at):
    clock(*at)
    run(send)
    assert len(provider.sent) == 2


def test_a_send_still_going_at_nine_stops_until_the_morning(send, run, results, provider, clock):
    def last(call):
        clock(21)
        return Sent("ref")

    provider.answer = staticmethod(last)
    run(send)
    assert results(send) == [("sent", "", 200), ("queued", "", 200)]
    clock(7, days=1)
    run(send)
    assert len(provider.sent) == 2


# --- who no longer gets it ------------------------------------------------------------------------


def withdraw(paid):
    ChannelConsent.objects.create(
        school=paid["school"], membership=paid["m"]["g_an"], channel="zalo", given=False
    )


def end_link(paid):
    GuardianLink.objects.filter(membership=paid["m"]["g_an"]).update(
        valid_to=timezone.localdate() - timedelta(days=1)
    )


def leave(paid):
    Membership.objects.filter(pk=paid["m"]["g_an"].pk).update(status="inactive")


def lose_number(paid):
    Account.objects.filter(pk=paid["m"]["g_an"].account_id).update(phone=None)


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        (withdraw, "not_agreed"),
        (end_link, "not_linked"),
        (leave, "not_linked"),
        (lose_number, "no_number"),
    ],
)
def test_who_is_asked_again_at_the_moment_of_sending(
    paid, scope, send, run, results, status, provider, change, reason
):
    with owner_role(), scope():
        change(paid)
    run(send)
    assert [call["to"] for call in provider.sent] == [PHONES["g_chi"]]
    assert results(send) == [("skipped", reason, 0), ("sent", "", 200)]
    assert status(send) == "done"


def test_nothing_goes_out_once_the_channel_is_off(scope, send, run, results, status, provider):
    with scope():
        ChannelSetting.objects.filter(channel="zalo").update(enabled=False)
    run(send)
    assert provider.sent == []
    assert results(send) == [("skipped", "channel_off", 0)] * 2
    assert status(send) == "done"


def broken(self):
    raise RuntimeError("SECRET key")


def test_nothing_is_sent_without_a_provider(send, run, results, provider, settings):
    settings.CHANNEL_PROVIDERS = {"zalo": "", "sms": ""}
    run(send)
    assert provider.sent == []
    assert results(send) == [("skipped", "no_provider", 0)] * 2


def test_a_provider_that_cannot_be_loaded_is_none(
    send, run, results, provider, monkeypatch, caplog
):
    monkeypatch.setattr(provider, "__init__", broken)
    run(send)
    assert results(send) == [("skipped", "no_provider", 0)] * 2
    assert "RuntimeError" in caplog.text and "SECRET" not in caplog.text


def test_a_text_that_grew_past_what_was_reserved_is_not_sent(
    paid, scope, make_send, run, results, provider
):
    with scope():
        send = make_send(channel="sms", to=["g_an", "g_chi"], parts=1)
        Student.objects.filter(pk=paid["students"]["an"].pk).update(full_name="A" * 60)
    run(send)
    assert results(send) == [("skipped", "text_changed", 0), ("sent", "", 300)]


# --- results --------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("answer", "found"),
    [
        (Refused("no_credit"), ("failed", "no_credit", 0)),
        (Refused("-124"), ("failed", "-124", 0)),
        (Refused("blocked", charged=True), ("failed", "blocked", 200)),
        (Refused("unknown"), ("failed", "other", 0)),
        (Refused("No such number 0912000101"), ("failed", "other", 0)),
        (Refused("0912000101"), ("failed", "other", 0)),
        (Refused("0912-000-101"), ("failed", "other", 0)),
        (Refused(None), ("failed", "other", 0)),
        (Sent("x" * 201), ("sent", "", 200)),
        (Sent(None), ("sent", "", 200)),
    ],
)
def test_what_the_provider_answers_is_on_the_row(send, run, results, provider, answer, found):
    provider.answer = staticmethod(lambda call: answer)
    run(send)
    assert results(send) == [found] * 2


@pytest.mark.parametrize(
    ("becomes", "found"),
    [
        (Delivered(), ("delivered", "", 200)),
        (Sent("ref-2"), ("sent", "", 200)),
        (Refused("not_received"), ("failed", "not_received", 0)),
        (Refused("phone_off", charged=True), ("failed", "phone_off", 200)),
        (None, None),
        ("?", None),
    ],
)
@pytest.mark.parametrize("answered", [True, False])
def test_the_provider_is_asked_later_what_became_of_a_message(
    scope, send, run, check, results, provider, becomes, found, answered
):
    if not answered:
        provider.answer = staticmethod(raising(TimeoutError()))
    run(send)
    before = results(send)
    provider.becomes = staticmethod(lambda reference, ref: becomes)
    check(send)
    with scope():
        asked = list(Message.objects.filter(send=send).order_by("id").values_list("reference"))
    assert [reference for reference, _ in provider.asked] == [str(r) for (r,) in asked]
    assert all(bool(ref) == answered for _, ref in provider.asked)
    assert results(send) == ([found] * 2 if found else before)
    assert len(provider.sent) == 2


def test_an_error_while_asking_changes_nothing(send, run, check, results, provider, caplog):
    run(send)
    provider.becomes = staticmethod(lambda *args: raising(OSError("SECRET 0912000101"))(args))
    check(send)
    assert results(send) == [("sent", "", 200)] * 2
    assert "OSError" in caplog.text and "SECRET" not in caplog.text


def test_it_is_asked_a_few_times_and_not_once_all_is_known(send, run, check, provider, clock):
    now = clock(10)
    run(send)
    assert queued("check_messages") == [now + CHECKS[0]]
    for turn in range(len(CHECKS)):
        check(send, turn)
    assert len(queued("check_messages")) == len(CHECKS)  # the last turn queues no other
    provider.becomes = staticmethod(lambda *args: Delivered())
    check(send)
    waiting = len(queued("check_messages"))
    provider.asked.clear()
    check(send)
    assert provider.asked == [] and len(queued("check_messages")) == waiting


# --- the real worker, the logs --------------------------------------------------------------------


def test_the_worker_leaves_no_number_name_or_secret_in_the_log_or_its_table(
    paid, scope, send, results, provider, caplog
):
    caplog.set_level(logging.DEBUG)
    with scope():
        Student.objects.filter(pk=paid["students"]["an"].pk).update(full_name="Lê Tuệ-Nhi")

    def answer(call):
        if len(provider.sent) == 1:
            raise ConnectionError(f"SECRET {call['to']} {call['params']['student']}")
        return Refused(f"no {call['to']}")

    provider.answer = staticmethod(answer)
    with scope():
        ids = {"school_id": send.school_id, "send_id": send.pk}
    send_messages.enqueue(**ids)
    call_command("db_worker", batch=True, reload=False, startup_delay=False, interval=0)
    assert results(send) == [("failed", "unknown", 200), ("failed", "other", 0)]
    rows = DBTaskResult.objects.filter(task_path__startswith=TASKS)
    assert [r.status for r in rows.filter(finished_at__isnull=False)] == ["SUCCESSFUL"]
    lines = [JsonFormatter().format(record) for record in caplog.records]
    ours = [line for line in lines if json.loads(line)["logger"].startswith("channels")]
    assert any("ConnectionError" in line for line in ours)
    text = str(rows.values()) + "".join(ours)
    for secret in ("SECRET", *PHONES.values(), "Tuệ-Nhi", "Bí mật"):
        assert secret not in text, secret
    assert set(rows.first().args_kwargs["kwargs"]) >= {"school_id", "send_id"}
