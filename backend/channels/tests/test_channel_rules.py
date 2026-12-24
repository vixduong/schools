"""The database rules of the paid channels: the monthly limit, a message's one hand-over and its
cost, who may be written to, the narrow grants, the audit and RLS."""

import threading
from contextlib import contextmanager
from datetime import timedelta

import pytest
from django.db import IntegrityError, ProgrammingError, connection, connections
from django.utils import timezone

from audit.models import AuditEvent
from channels.models import ChannelConsent, ChannelSend, ChannelSetting, Message
from schools.models import GuardianLink
from tenancy.rls import school_scope

from .conftest import PHONES, without_triggers

S = Message.Status


@contextmanager
def refused(constraint):
    with pytest.raises(IntegrityError) as error:
        yield
    assert error.value.__cause__.diag.constraint_name == constraint


def used(paid, channel="zalo"):
    with connection.cursor() as cursor:
        cursor.execute("SELECT channel_used(%s, %s)", [paid["school"].pk, channel])
        return cursor.fetchone()[0]


# --- the limit --------------------------------------------------------------------------------


def test_messages_written_past_the_limit_are_refused_with_the_whole_send(
    paid, scope, make_send, change_setting
):
    change_setting(monthly_limit=399)
    with refused("message_within_limit"), scope():
        make_send()  # 2 x 200
    with scope():
        assert ChannelSend.objects.count() == Message.objects.count() == 0
    change_setting(monthly_limit=400)
    with scope():
        make_send()
        assert used(paid) == 400


def test_two_sends_at_once_cannot_pass_the_limit_together(paid, scope, make_send, change_setting):
    """The second waits for the first and then counts it, though it began before the commit."""
    change_setting(monthly_limit=600)
    first_wrote, results = threading.Event(), {}

    def second():
        try:
            first_wrote.wait(10)
            with school_scope(paid["school"].pk):
                make_send("school")
            results["second"] = "sent"
        except IntegrityError as error:
            results["second"] = str(error)
        finally:
            connections.close_all()

    thread = threading.Thread(target=second)
    thread.start()
    with scope():
        make_send("7A")
        first_wrote.set()
        thread.join(1)
        assert thread.is_alive(), "the second did not wait for the first"
    thread.join(10)
    assert "message_within_limit" in results["second"]
    with scope():
        assert used(paid) == 400


def test_a_channel_has_a_limit_of_its_own(paid, scope, make_send, change_setting):
    change_setting("zalo", monthly_limit=400)
    with scope():
        make_send(channel="zalo")
        make_send(channel="sms")
        assert (used(paid, "zalo"), used(paid, "sms")) == (400, 600)


def test_the_month_counts_what_was_handed_over_in_it_and_whatever_still_waits(
    paid, scope, make_send
):
    """The School's month, not UTC's; a message queued last month is paid for in this one."""
    with scope():
        [an, chi] = Message.objects.filter(send=make_send()).order_by("id")
    first = timezone.localtime().replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    for claimed_at, counted in (
        (first, 400),
        (first - timedelta(seconds=1), 200),
        (first - timedelta(days=40), 200),
    ):
        with without_triggers(paid["school"]):
            Message.objects.filter(pk=an.pk).update(status=S.SENT, claimed_at=claimed_at)
        with scope():
            assert used(paid) == counted, claimed_at


def test_what_is_not_to_be_paid_frees_the_limit_and_an_unknown_answer_does_not(
    paid, scope, make_send
):
    with scope():
        [an, chi] = Message.objects.filter(send=make_send()).order_by("id")
        rows = Message.objects.filter(pk=an.pk)
        rows.update(status=S.SENDING)
        assert used(paid) == 400
        rows.update(status=S.FAILED, error_code="unknown")
        assert used(paid) == 400
        rows.update(status=S.FAILED, error_code="no_credit", cost=0)
        Message.objects.filter(pk=chi.pk).update(status=S.SKIPPED, error_code="not_agreed", cost=0)
        assert used(paid) == 0


# --- a message is handed over once --------------------------------------------------------------

MOVES = {
    S.QUEUED: {S.SENDING, S.SKIPPED},
    S.SENDING: {S.SENT, S.FAILED, "unknown", "try_later"},
    S.SENT: {S.DELIVERED, S.FAILED},
    S.DELIVERED: set(),
    S.FAILED: set(),
    S.SKIPPED: set(),
    "unknown": {S.SENT, S.DELIVERED, S.FAILED},
    "try_later": {S.SENDING, S.SKIPPED},
}


def state(name):
    if name == "unknown":
        return {"status": S.FAILED, "error_code": "unknown"}
    if name == "try_later":  # the provider did not take it: queued again, with that mark alone
        return {"status": S.QUEUED, "error_code": "try_later"}
    code = {S.FAILED: "no_credit", S.SKIPPED: "not_agreed"}.get(name, "")
    return {"status": name, "error_code": code, **({"cost": 0} if name == S.SKIPPED else {})}


@pytest.mark.parametrize("before", MOVES)
def test_a_message_moves_only_forward(paid, scope, make_send, before):
    with scope():
        pk = Message.objects.filter(send=make_send(to=["g_an"])).get().pk
    for after in MOVES:
        if after == before:
            continue
        with without_triggers(paid["school"]):
            Message.objects.filter(pk=pk).update(**{"cost": 200, **state(before)})
        try:
            with scope():
                Message.objects.filter(pk=pk).update(**state(after))
            moved = True
        except IntegrityError as error:
            assert "message_lifecycle" in str(error)
            moved = False
        assert moved == (after in MOVES[before]), (before, after)


def test_the_database_says_when_a_message_was_handed_over_and_answered(paid, scope, make_send):
    with scope():
        rows = Message.objects.filter(send=make_send(to=["g_an"]))
        rows.update(status=S.SENDING)
        sending = rows.get()
        assert sending.claimed_at and sending.result_at is None
        rows.update(status=S.SENT)
        sent = rows.get()
        assert sent.claimed_at == sending.claimed_at and sent.result_at


@pytest.mark.parametrize(
    "fields",
    [
        {"status": S.SENDING, "cost": 100},
        {"status": S.SENDING, "cost": 0},
        {"status": S.SENDING, "cost": 300},
    ],
)
def test_a_cost_never_changes_while_it_may_be_paid(paid, scope, make_send, fields):
    with scope():
        pk = Message.objects.filter(send=make_send(to=["g_an"])).get().pk
    with refused("message_lifecycle"), scope():
        Message.objects.filter(pk=pk).update(**fields)


def test_an_unknown_answer_keeps_its_cost(paid, scope, make_send):
    with scope():
        rows = Message.objects.filter(send=make_send(to=["g_an"]))
        rows.update(status=S.SENDING)
        pk = rows.get().pk
    with refused("message_lifecycle"), scope():
        Message.objects.filter(pk=pk).update(status=S.FAILED, error_code="unknown", cost=0)


def test_a_message_costs_the_price_of_that_day(paid, scope, make_send, change_setting):
    with refused("message_costs_the_price"), scope():
        make_send(cost=1)
    with scope():
        make_send(parts=2, to=["g_an"])
    change_setting(price=500)
    with scope():
        assert Message.objects.get().cost == 400  # written before the price changed
    with refused("message_costs_the_price"), scope():
        make_send("7A again")  # still at 200


def test_nothing_is_written_for_a_channel_that_is_off(paid, scope, make_send, change_setting):
    change_setting(enabled=False)
    with refused("message_costs_the_price"), scope():
        make_send()


@pytest.mark.parametrize("code", ["0912000101", "0912-000-101", "+84 912", "Số 0912", "x" * 41])
def test_an_error_code_is_a_code_and_never_a_text(paid, scope, make_send, code):
    with scope():
        rows = Message.objects.filter(send=make_send(to=["g_an"]))
        rows.update(status=S.SENDING)
        pk = rows.get().pk
    with pytest.raises(Exception, match="message_error_code_is_a_code|too long"), scope():
        Message.objects.filter(pk=pk).update(status=S.FAILED, error_code=code)


# --- a send --------------------------------------------------------------------------------------


def test_a_notice_is_sent_once_on_a_channel_unless_the_limit_refused_it(paid, scope):
    def create(status):
        return ChannelSend.objects.create(
            school=paid["school"],
            notice=paid["notices"]["7A"],
            channel="zalo",
            asked_by=paid["m"]["hr_7a"],
            recipients=1,
            estimated_cost=200,
            status=status,
        )

    with scope():
        create("refused_limit")
        create("refused_limit")
        create("queued")
    with refused("channelsend_once_per_notice"), scope():
        create("queued")


@pytest.mark.parametrize("status", ["sending", "done"])
def test_a_send_begins_queued_and_its_messages_come_with_it(paid, scope, make_send, status):
    with scope():
        send = make_send()
    for step in ("sending", "done"):
        with scope():
            ChannelSend.objects.filter(pk=send.pk).update(status=step)
        if step == status:
            break
    with refused("message_lifecycle"), scope():
        Message.objects.create(
            school=paid["school"], send=send, membership=paid["m"]["hr_7a"], parts=1, cost=200
        )
    with refused("channelsend_lifecycle"), scope():
        ChannelSend.objects.filter(pk=send.pk).update(status="queued")
    with refused("channelsend_lifecycle"), scope():
        ChannelSend.objects.create(
            school=paid["school"],
            notice=paid["notices"]["school"],
            channel="zalo",
            asked_by=paid["m"]["board"],
            recipients=1,
            estimated_cost=200,
            status=status,
        )


def test_a_subject_teachers_notice_goes_on_no_paid_channel(paid, scope, make_send):
    with refused("channelsend_audience"), scope():
        make_send("class")


# --- who is written to ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("notice", "who"),
    [
        ("school", "g_binh"),  # never agreed
        ("school", "s_an"),  # a student
        ("7A", "g_an_ended"),  # their link ended
        ("7A", "g_inactive"),
        ("7A", "hr_7a"),  # agreed, a Guardian of the class, not a recipient of their own notice
        ("7A", "t_math"),
    ],
)
def test_only_a_linked_guardian_who_agreed_and_got_the_notice_is_written_to(
    paid, scope, make_send, notice, who
):
    with refused("message_to_a_guardian_who_agreed"), scope():
        make_send(notice, to=["g_an", who])


def test_a_guardian_who_took_it_back_or_whose_link_ended_is_not_written_to(paid, scope, make_send):
    with scope():
        ChannelConsent.objects.create(
            school=paid["school"], membership=paid["m"]["g_an"], channel="zalo", given=False
        )
        GuardianLink.objects.filter(membership=paid["m"]["g_chi"]).update(
            valid_to=timezone.localdate() - timedelta(days=1)
        )
    for who in ("g_an", "g_chi"):
        with refused("message_to_a_guardian_who_agreed"), scope():
            make_send(to=[who])
    with scope():
        make_send(channel="sms", to=["g_an"])  # still agrees to SMS


@pytest.mark.parametrize("who", ["g_an_ended", "g_inactive", "t_math", "s_an"])
def test_only_a_linked_guardian_can_agree_and_anyone_can_say_no(paid, scope, who):
    def say(given):
        ChannelConsent.objects.create(
            school=paid["school"], membership=paid["m"][who], channel="zalo", given=given
        )

    with refused("channelconsent_by_a_guardian"), scope():
        say(True)
    with scope():
        say(False)


# --- grants, RLS, audit --------------------------------------------------------------------------


@pytest.mark.parametrize(
    "sql",
    [
        "UPDATE channels_channelsetting SET price = 1",
        "UPDATE channels_channelsetting SET template_id = 'x'",
        "UPDATE channels_channelsetting SET sender_name = 'x'",
        "INSERT INTO channels_channelsetting (school_id) VALUES (1)",
        "DELETE FROM channels_channelsetting",
        "UPDATE channels_channelsend SET estimated_cost = 0",
        "UPDATE channels_channelsend SET notice_id = 1",
        "DELETE FROM channels_channelsend",
        "UPDATE channels_message SET membership_id = 1",
        "UPDATE channels_message SET parts = 1",
        "UPDATE channels_message SET reference = reference",
        "UPDATE channels_message SET claimed_at = now()",
        "DELETE FROM channels_message",
        "UPDATE channels_channelconsent SET given = true",
        "DELETE FROM channels_channelconsent",
    ],
)
def test_the_app_role_changes_no_more_than_the_api_does(scope, sql):
    with pytest.raises(ProgrammingError, match="permission denied"), scope():
        connection.cursor().execute(sql)


@pytest.mark.parametrize("price", [0, 10_001])
def test_a_price_is_never_nothing(change_setting, price):
    with refused("channelsetting_price_1_to_10000"):
        change_setting(price=price)


def test_a_school_sees_nothing_of_another_schools_channels(schools, paid, scope, make_send):
    with scope():
        make_send()
    models = (ChannelSetting, ChannelSend, Message, ChannelConsent)
    with school_scope(schools[1].pk):
        assert [m.objects.count() for m in models] == [0, 0, 0, 0]
        assert used(paid) == 0
    with scope():
        assert 0 not in [m.objects.count() for m in models]


def test_the_log_says_how_many_and_what_they_cost_and_never_to_whom(paid, scope, make_send):
    with scope():
        send = make_send()
        Message.objects.filter(send=send).update(status=S.SENDING)
        ChannelSetting.objects.filter(channel="zalo").update(monthly_limit=900)
        events = AuditEvent.objects.filter(target_table__startswith="channels_")
        assert not events.filter(target_table="channels_message").exists()
        logged = events.get(target_table="channels_channelsend")
        assert (logged.details["recipients"], logged.details["estimated_cost"]) == (2, 400)
        [limit] = events.filter(target_table="channels_channelsetting", action="update")
        assert limit.details == {"monthly_limit": [1000, 900]}
        text = str(list(events.exclude(target_table="channels_channelconsent").values("details")))
    assert not [phone for phone in PHONES.values() if phone in text]
    assert "G An" not in text and "Bí mật" not in text
