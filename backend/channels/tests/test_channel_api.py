"""The paid channels through the API: the settings, the estimate, the send against the limit, the
ledger, a Guardian's own yes or no, and who may see or do any of it."""

import threading
import time
from io import StringIO

import pytest
from django.core.management import CommandError, call_command
from django.db import connection, connections
from django.test.utils import CaptureQueriesContext
from django_tasks_db.models import DBTaskResult

from audit.models import AuditEvent
from channels.models import ChannelConsent, ChannelSend, ChannelSetting, Message
from channels.providers import NotNow, Sent
from channels.sending import guardians
from channels.tasks import send_messages
from schools.models import Student
from tenancy.rls import school_scope
from testing import A, B, make_account, member, owner_role, sign_in

from .conftest import PHONES

pytestmark = pytest.mark.usefixtures("provider", "clock")

EVERYONE = ("admin", "board", "gl_math", "hr_7a", "t_math", "g_an", "s_an", "nobody")


@pytest.fixture
def call(paid):
    """`call("board", "get", "channels/")`: as that member, under /api/setup/ unless it says."""
    clients = {}

    def request(who, method, path, body=None, host=A):
        if who not in clients:
            clients[who] = sign_in(host, f"{who}@example.com")
        url = path if path.startswith("/") else f"/api/setup/{path}"
        return getattr(clients[who], method)(
            url, body, content_type="application/json", HTTP_HOST=host
        )

    return request


@pytest.fixture
def ask(paid, call):
    """`ask("hr_7a", "7A", 400)`: send that notice on Zalo, having been shown 400 đồng for two."""

    def post(who, notice, cost, channel="zalo", recipients=2):
        path = f"notices/{paid['notices'][notice].pk}/channels/{channel}/"
        return call(who, "post", path, {"estimated_cost": cost, "recipients": recipients})

    return post


def count(scope, *models):
    with scope():
        return [model.objects.count() for model in models]


# --- the settings ---------------------------------------------------------------------------------


def test_the_board_sets_the_limit_and_the_switch_and_the_school_admin_reads(call, scope):
    rows = call("admin", "get", "channels/").json()
    assert rows == call("board", "get", "channels/").json()
    assert rows[0] == {
        "channel": "zalo",
        "connected": True,
        "enabled": True,
        "price": 200,
        "monthly_limit": 1000,
        "template_id": "template-zalo",
        "sender_name": "TRUONG A",
        "used": 0,
        "remaining": 1000,
    }
    assert [row["channel"] for row in rows] == ["zalo", "sms"]
    raised = {"monthly_limit": 50_000, "shown_limit": 1000}
    changed = call("board", "patch", "channels/zalo/", raised)
    assert (changed.status_code, changed.json()["monthly_limit"]) == (200, 50_000)
    assert changed.json()["enabled"] is True
    off = call("board", "patch", "channels/zalo/", {"enabled": False}).json()
    assert (off["enabled"], off["monthly_limit"]) == (False, 50_000)
    with scope():
        events = AuditEvent.objects.filter(target_table="channels_channelsetting", action="update")
        assert [e.details for e in events.order_by("id")] == [
            {"monthly_limit": [1000, 50_000]},
            {"enabled": [True, False]},
        ]


def test_who_reads_and_who_changes_the_settings_and_the_ledger(call):
    reads = {"admin", "board"}
    for who in EVERYONE:
        expected = 200 if who in reads else 403
        assert call(who, "get", "channels/").status_code == expected, who
        assert call(who, "get", "channels/usage/").status_code == expected, who
        body = {"monthly_limit": 1, "shown_limit": 1000}
        changed = call(who, "patch", "channels/zalo/", body).status_code
        assert changed == (200 if who == "board" else 403), who


@pytest.mark.parametrize(
    ("body", "field"),
    [
        ({"monthly_limit": -1}, "monthly_limit"),
        ({"monthly_limit": 1_000_000_001}, "monthly_limit"),
        ({"monthly_limit": None}, "monthly_limit"),
        ({"enabled": "maybe"}, "enabled"),
        ({"monthly_limit": 500}, "shown_limit"),
        ({"monthly_limit": 500, "shown_limit": None}, "shown_limit"),
    ],
)
def test_a_setting_is_validated(call, body, field):
    response = call("board", "patch", "channels/zalo/", body)
    assert (response.status_code, list(response.json())) == (400, [field])


def test_a_limit_that_is_not_the_one_shown_any_more_is_not_confirmed(call, change_setting, scope):
    change_setting(monthly_limit=2000)  # someone else's, since the screen was read
    for body in ({"monthly_limit": 500}, {"enabled": True}):
        refused = call("board", "patch", "channels/zalo/", {**body, "shown_limit": 1000})
        assert (refused.status_code, refused.json()) == (400, {"monthly_limit": ["changed"]}), body
    with scope():
        assert ChannelSetting.objects.get(channel="zalo").monthly_limit == 2000
    again = call("board", "patch", "channels/zalo/", {"monthly_limit": 500, "shown_limit": 2000})
    assert (again.status_code, again.json()["monthly_limit"]) == (200, 500)


def test_the_price_and_the_template_are_not_the_boards_to_change(call, scope):
    body = {"price": 1, "template_id": "x", "sender_name": "x", "enabled": True}
    assert call("board", "patch", "channels/zalo/", body).json()["price"] == 200
    with scope():
        zalo = ChannelSetting.objects.get(channel="zalo")
        assert (zalo.price, zalo.template_id) == (200, "template-zalo")


def test_an_unknown_channel_is_not_found(paid, call, ask):
    assert call("board", "patch", "channels/fax/", {"enabled": True}).status_code == 404
    assert ask("hr_7a", "7A", 400, "fax").status_code == 404
    assert call("g_an", "put", "/api/portal/channels/fax/", {"given": True}).status_code == 404


# --- turning a channel off ------------------------------------------------------------------------


@pytest.fixture
def run(paid):
    return lambda send: send_messages.func(school_id=paid["school"].pk, send_id=send)


@pytest.fixture
def results(scope):
    def read(send):
        with scope():
            rows = Message.objects.filter(send=send).order_by("id")
            return list(rows.values_list("status", "error_code", "cost"))

    return read


SKIPPED = ("skipped", "channel_off", 0)


def test_messages_waiting_when_a_channel_is_turned_off_do_not_go_out_once_it_is_on_again(
    scope, call, ask, run, results, provider, clock
):
    clock(21)
    send = ask("hr_7a", "7A", 400).json()["id"]
    sms = ask("hr_7a", "7A", 600, "sms").json()["id"]
    run(send)  # it is night: they wait
    off = call("board", "patch", "channels/zalo/", {"enabled": False})
    assert (off.status_code, off.json()["used"], off.json()["remaining"]) == (200, 0, 1000)
    assert results(send) == [SKIPPED] * 2
    assert results(sms) == [("queued", "", 300)] * 2
    assert call("board", "patch", "channels/zalo/", {"enabled": True}).status_code == 200
    clock(7, days=1)
    run(send)
    assert provider.sent == []
    assert results(send) == [SKIPPED] * 2
    with scope():
        assert ChannelSend.objects.get(pk=send).status == "done"


def test_a_message_a_worker_holds_while_the_channel_is_turned_off_goes_out_and_no_other(
    call, ask, run, results, provider, monkeypatch
):
    send = ask("hr_7a", "7A", 400).json()["id"]
    call("board", "get", "channels/")  # signed in before the race
    found = {}

    def turn_off():
        try:
            found["off"] = call("board", "patch", "channels/zalo/", {"enabled": False}).status_code
        finally:
            connections.close_all()

    turning = threading.Thread(target=turn_off)

    def waits_for_this_worker():
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT count(*) FROM pg_locks"
                " WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))"
            )
            return cursor.fetchone()[0] > 0

    def held(notice, **only):
        """The worker has locked its message and read that the channel is on."""
        if turning.ident is None:
            turning.start()
            until = time.monotonic() + 10
            while not waits_for_this_worker():
                assert turning.is_alive() and time.monotonic() < until, "it did not wait"
                time.sleep(0.02)
        return guardians(notice, **only)

    def answer(handed):
        turning.join(20)  # the message is committed as handed over: the turning off goes on
        return Sent("ref")

    monkeypatch.setattr("channels.tasks.guardians", held)
    provider.answer = staticmethod(answer)
    try:
        run(send)
    finally:
        turning.join(20)
    assert found == {"off": 200}
    assert results(send) == [("sent", "", 200), SKIPPED]
    assert len(provider.sent) == 1


def test_a_message_not_taken_while_the_channel_is_turned_off_does_not_wait_for_it_to_be_on(
    call, ask, run, results, provider
):
    send = ask("hr_7a", "7A", 400).json()["id"]

    def answer(handed):
        call("board", "patch", "channels/zalo/", {"enabled": False})
        return NotNow()

    provider.answer = staticmethod(answer)
    run(send)
    assert results(send) == [SKIPPED] * 2
    call("board", "patch", "channels/zalo/", {"enabled": True})
    provider.answer = staticmethod(lambda handed: Sent("ref"))
    run(send)
    assert len(provider.sent) == 1


# --- the estimate ---------------------------------------------------------------------------------


def test_the_estimate_says_who_will_get_it_and_who_not_and_what_it_costs(paid, call):
    path = f"notices/{paid['notices']['school'].pk}/channels/"
    zalo, sms = call("board", "get", path).json()
    assert zalo == {
        "channel": "zalo",
        "connected": True,
        "enabled": True,
        "price": 200,
        "recipients": 2,
        "without_number": 1,
        "not_agreed": 1,
        "estimated_cost": 400,
        "remaining": 1000,
        "send": None,
    }
    assert (sms["price"], sms["estimated_cost"]) == (300, 600)


def test_an_sms_costs_its_parts_each_with_seventy_letters(paid, scope, call, ask, settings):
    """Vietnamese letters make it UCS-2: 70 to a single message, 67 to a part of a longer one."""
    settings.SECURE_COOKIES = False  # the address is http then
    text = "A: An có thông báo mới từ nhà trường. Xem tại http://a.localhost"
    path = f"notices/{paid['notices']['7A'].pk}/channels/"
    for name, parts in ((2 + 70 - len(text), 1), (3 + 70 - len(text), 2), (137 - len(text), 3)):
        with scope():
            Student.objects.filter(pk=paid["students"]["an"].pk).update(full_name="Ă" * name)
        sms = call("hr_7a", "get", path).json()[1]
        assert sms["estimated_cost"] == 300 * (parts + 1), name  # and Chi's
    assert ask("hr_7a", "7A", 1200, "sms").json()["status"] == "refused_limit"


def test_who_may_send_what_on_a_paid_channel(paid, call, ask):
    may = {"school": "board", "7A": "hr_7a", "class": None}
    for notice, sender in may.items():
        path = f"notices/{paid['notices'][notice].pk}/channels/"
        for who in EVERYONE:
            expected = 200 if who == sender else 403
            assert call(who, "get", path).status_code == expected, (notice, who)
            if who != sender:
                assert ask(who, notice, 400).status_code == 403, (notice, who)
    assert ask("board", "school", 400).status_code == 201
    assert ask("hr_7a", "7A", 400).status_code == 201


# --- sending --------------------------------------------------------------------------------------


def test_a_send_writes_a_row_for_every_message_and_queues_the_task(paid, scope, call, ask):
    response = ask("hr_7a", "7A", 400)
    assert response.status_code == 201
    sent = response.json()
    created_at = sent.pop("created_at")
    assert created_at
    assert sent == {
        "id": sent["id"],
        "notice": paid["notices"]["7A"].pk,
        "audience": "homeroom_guardians",
        "class_name": "7A",
        "channel": "zalo",
        "asked_by_name": "Hr 7A",
        "status": "queued",
        "recipients": 2,
        "estimated_cost": 400,
        "cost": 400,
        "messages": {
            "queued": 2,
            "sending": 0,
            "sent": 0,
            "delivered": 0,
            "failed": 0,
            "skipped": 0,
        },
    }
    with scope():
        rows = Message.objects.filter(send=sent["id"])
        assert {(r.membership_id, r.parts, r.cost, r.status) for r in rows} == {
            (paid["m"][name].pk, 1, 200, "queued") for name in ("g_an", "g_chi")
        }
        [event] = AuditEvent.objects.filter(target_table="channels_channelsend")
        assert event.actor_membership_id == paid["m"]["hr_7a"].pk
    [task] = DBTaskResult.objects.all()
    assert task.args_kwargs["kwargs"] == {"school_id": paid["school"].pk, "send_id": sent["id"]}
    again = call("hr_7a", "get", f"notices/{sent['notice']}/channels/").json()[0]
    assert (again["send"]["id"], again["remaining"]) == (sent["id"], 600)


def test_a_send_that_would_pass_the_limit_is_kept_as_refused_and_sends_nothing(
    paid, scope, call, ask, change_setting
):
    change_setting(monthly_limit=399)
    refused = ask("hr_7a", "7A", 400)
    assert (refused.status_code, refused.json()["status"]) == (201, "refused_limit")
    assert (refused.json()["cost"], refused.json()["estimated_cost"]) == (0, 400)
    assert count(scope, ChannelSend, Message) == [1, 0]
    assert DBTaskResult.objects.count() == 0
    change_setting(monthly_limit=400)  # the board raises it: the notice may be asked for again
    assert ask("hr_7a", "7A", 400).json()["status"] == "queued"
    assert ask("board", "school", 400).json()["status"] == "refused_limit"


def test_two_notices_at_once_do_not_pass_the_limit(paid, scope, call, ask, change_setting):
    change_setting(monthly_limit=700)
    for who in ("board", "hr_7a"):
        call(who, "get", "notices/")  # signed in before the race
    gate, found = threading.Barrier(2), {}

    def go(who, notice):
        try:
            gate.wait()
            found[who] = ask(who, notice, 400).json()["status"]
        finally:
            connections.close_all()

    threads = [threading.Thread(target=go, args=a) for a in (("board", "school"), ("hr_7a", "7A"))]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(20)
    assert sorted(found.values()) == ["queued", "refused_limit"]
    assert count(scope, ChannelSend, Message) == [2, 2]


def test_a_notice_is_paid_for_once_on_a_channel_also_when_asked_twice_at_once(paid, scope, ask):
    clients = [sign_in(A, "hr_7a@example.com") for _ in range(2)]
    gate, found = threading.Barrier(2), []

    def go(client):
        try:
            gate.wait()
            response = client.post(
                f"/api/setup/notices/{paid['notices']['7A'].pk}/channels/zalo/",
                {"estimated_cost": 400, "recipients": 2},
                content_type="application/json",
                HTTP_HOST=A,
            )
            found.append((response.status_code, response.json().get("status")))
        finally:
            connections.close_all()

    threads = [threading.Thread(target=go, args=(client,)) for client in clients]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(20)
    assert sorted(found, key=str) == [(201, "queued"), (400, ["already_sent"])]
    assert count(scope, ChannelSend, Message) == [1, 2]
    assert ask("hr_7a", "7A", 600, "sms").status_code == 201  # the other channel is its own


def test_a_send_whose_price_or_people_changed_since_it_was_shown_is_refused(
    paid, scope, ask, change_setting
):
    change_setting(price=250)
    assert ask("hr_7a", "7A", 400).json() == {"estimated_cost": ["changed"]}
    assert ask("hr_7a", "7A", 500).status_code == 201
    with scope():
        ChannelConsent.objects.create(
            school=paid["school"], membership=paid["m"]["g_an"], channel="sms", given=False
        )
    response = ask("hr_7a", "7A", 600, "sms")
    both = {"recipients": ["changed"], "estimated_cost": ["changed"]}
    assert (response.status_code, response.json()) == (400, both)
    assert count(scope, ChannelSend) == [1]


def test_fewer_people_at_a_higher_price_are_not_those_that_were_confirmed(
    paid, scope, ask, change_setting
):
    change_setting(price=400)
    with scope():
        ChannelConsent.objects.create(
            school=paid["school"], membership=paid["m"]["g_an"], channel="zalo", given=False
        )
    response = ask("hr_7a", "7A", 400)  # as shown: 2 at 200 đồng
    assert (response.status_code, response.json()) == (400, {"recipients": ["changed"]})
    assert count(scope, ChannelSend) == [0]
    assert ask("hr_7a", "7A", 400, recipients=1).status_code == 201


@pytest.mark.parametrize("field", ["estimated_cost", "recipients"])
@pytest.mark.parametrize("wrong", ["missing", None, -1])
def test_the_estimate_shown_is_asked_for(paid, call, field, wrong):
    path = f"notices/{paid['notices']['7A'].pk}/channels/zalo/"
    body = {"estimated_cost": 400, "recipients": 2, field: wrong}
    if wrong == "missing":
        del body[field]
    response = call("hr_7a", "post", path, body)
    assert (response.status_code, list(response.json())) == (400, [field])


def test_a_send_to_nobody_or_on_a_channel_that_is_off_is_refused(paid, scope, ask, change_setting):
    with scope():
        for name in ("g_an", "g_chi"):
            ChannelConsent.objects.create(
                school=paid["school"], membership=paid["m"][name], channel="zalo", given=False
            )
    assert ask("hr_7a", "7A", 0).json() == {"recipients": ["none"]}
    change_setting("sms", enabled=False)
    assert ask("hr_7a", "7A", 600, "sms").json() == {"status": ["off"]}
    assert count(scope, ChannelSend, Message) == [0, 0]


def test_without_a_provider_or_a_price_nothing_is_sent_and_the_screens_can_say_so(
    paid, scope, call, ask, settings
):
    settings.CHANNEL_PROVIDERS = {"zalo": "", "sms": ""}
    refused = ask("hr_7a", "7A", 400)
    assert (refused.status_code, refused.json()) == (409, {"status": ["no_provider"]})
    path = f"notices/{paid['notices']['7A'].pk}/channels/"
    assert [row["connected"] for row in call("hr_7a", "get", path).json()] == [False, False]
    assert [row["connected"] for row in call("board", "get", "channels/").json()] == [False, False]
    assert ask("t_math", "7A", 400).status_code == 403  # the right comes first
    assert count(scope, ChannelSend, Message) == [0, 0]


def test_a_school_the_operator_has_not_set_up_is_not_connected(schools, call, provider):
    with owner_role():
        member(schools[1], make_account("board-b@example.com"), "principal_board")
    client = sign_in(B, "board-b@example.com")
    rows = client.get("/api/setup/channels/", HTTP_HOST=B).json()
    assert rows[0] == {
        "channel": "zalo",
        "connected": False,
        "enabled": False,
        "price": None,
        "monthly_limit": 0,
        "template_id": "",
        "sender_name": "",
        "used": 0,
        "remaining": 0,
    }
    changed = client.patch(
        "/api/setup/channels/zalo/", {"enabled": True}, content_type="application/json", HTTP_HOST=B
    )
    assert (changed.status_code, changed.json()) == (409, {"status": ["no_provider"]})


def test_another_schools_notice_send_or_ledger_is_never_reached(schools, paid, scope, ask):
    ask("hr_7a", "7A", 400)
    with owner_role():
        member(schools[1], make_account("board-b@example.com"), "principal_board")
    client = sign_in(B, "board-b@example.com")
    path = f"/api/setup/notices/{paid['notices']['school'].pk}/channels/"
    assert client.get(path, HTTP_HOST=B).status_code == 404
    body = {"estimated_cost": 400, "recipients": 2}
    posted = client.post(f"{path}zalo/", body, content_type="application/json", HTTP_HOST=B)
    assert posted.status_code == 404
    assert client.get("/api/setup/channels/usage/", HTTP_HOST=B).json() == []
    assert count(scope, ChannelSend) == [1]


def test_no_view_answers_someone_outside_with_a_message(client, paid):
    """No provider calls back: what became of a message is only ever asked for (tasks.py)."""
    for path in ("channels/", "channels/usage/", "channels/callback/", "channels/zalo/"):
        response = client.post(f"/api/setup/{path}", {}, HTTP_HOST=A)
        assert response.status_code in (403, 404), path


# --- the ledger -----------------------------------------------------------------------------------


def test_the_ledger_lists_a_months_sends_with_cost_and_results_and_names_nobody(
    paid, scope, call, ask, change_setting
):
    ask("hr_7a", "7A", 400)
    ask("board", "school", 600, "sms")
    with scope():
        row = Message.objects.filter(send__channel="zalo").order_by("id")[:1].get()
        Message.objects.filter(pk=row.pk).update(status="sending")
        Message.objects.filter(pk=row.pk).update(status="failed", error_code="no_credit", cost=0)
    response = call("admin", "get", "channels/usage/")
    sms, zalo = response.json()
    assert (zalo["cost"], zalo["estimated_cost"]) == (200, 400)
    assert (zalo["messages"]["failed"], zalo["messages"]["queued"]) == (1, 1)
    assert (sms["cost"], sms["audience"], sms["class_name"]) == (600, "school", None)
    text = response.content.decode()
    for hidden in (*PHONES.values(), "G An", "Bí mật", "SECRET", "template"):
        assert hidden not in text, hidden
    assert call("board", "get", "channels/").json()[0]["used"] == 200


def test_the_ledger_goes_by_the_schools_month(scope, call, ask):
    ask("hr_7a", "7A", 400)
    with owner_role(), scope(), connection.cursor() as cursor:
        cursor.execute("ALTER TABLE channels_channelsend DISABLE TRIGGER USER")
        cursor.execute("UPDATE channels_channelsend SET created_at = '2026-10-31 17:00+00'")
        cursor.execute("ALTER TABLE channels_channelsend ENABLE TRIGGER USER")
    assert len(call("board", "get", "channels/usage/?month=2026-11").json()) == 1
    assert call("board", "get", "channels/usage/?month=2026-10").json() == []
    for bad in ("2026-13", "2026", "x", "2026-11-01"):
        response = call("board", "get", f"channels/usage/?month={bad}")
        assert (response.status_code, response.json()) == (400, {"month": ["invalid"]}), bad


# --- a Guardian's own word ------------------------------------------------------------------------

PORTAL = "/api/portal/channels/"


def test_a_guardian_agrees_and_takes_it_back_themself(paid, scope, call, ask):
    assert call("g_binh", "get", PORTAL).json() == [
        {"channel": "zalo", "connected": True, "given": False},
        {"channel": "sms", "connected": True, "given": False},
    ]
    said = call("g_binh", "put", f"{PORTAL}zalo/", {"given": True})
    assert said.json() == {"channel": "zalo", "connected": True, "given": True}
    call("g_binh", "put", f"{PORTAL}zalo/", {"given": True})  # the same again adds nothing
    with scope():
        rows = ChannelConsent.objects.filter(membership=paid["m"]["g_binh"])
        assert [r.given for r in rows] == [True]
    assert ask("board", "school", 600, recipients=3).json()["recipients"] == 3
    call("g_an", "put", f"{PORTAL}zalo/", {"given": False})
    assert ask("hr_7a", "7A", 200, recipients=1).json()["recipients"] == 1
    given = [row["given"] for row in call("g_an", "get", PORTAL).json()]
    assert given == [False, True]


def test_an_adapter_that_cannot_be_built_blocks_no_answer_and_no_withdrawal(
    paid, scope, call, ask, provider, monkeypatch
):
    def broken(self):
        raise RuntimeError("no key")

    monkeypatch.setattr(provider, "__init__", broken)
    assert call("g_an", "put", f"{PORTAL}zalo/", {"given": False}).json()["given"] is False
    with scope():
        assert not ChannelConsent.objects.filter(membership=paid["m"]["g_an"]).last().given
    assert [row["connected"] for row in call("g_an", "get", PORTAL).json()] == [True, True]
    assert [row["connected"] for row in call("board", "get", "channels/").json()] == [True, True]
    path = f"notices/{paid['notices']['7A'].pk}/channels/"
    assert [row["connected"] for row in call("hr_7a", "get", path).json()] == [True, True]
    # It waits, as for a worker without one.
    assert ask("hr_7a", "7A", 200, recipients=1).status_code == 201


def test_only_a_linked_guardian_agrees_and_for_nobody_else(paid, scope, call):
    for who in ("admin", "board", "t_math", "s_an", "g_an_ended", "nobody"):
        assert call(who, "put", f"{PORTAL}zalo/", {"given": True}).status_code == 403, who
        assert call(who, "put", f"{PORTAL}zalo/", {"given": False}).status_code == 200, who
    body = {"given": True, "membership": paid["m"]["g_chi"].pk}
    before = count(scope, ChannelConsent)
    call("g_an", "put", f"{PORTAL}zalo/", body)
    assert count(scope, ChannelConsent) == before  # g_an had agreed; nothing of g_chi is written


# --- the operator's command -----------------------------------------------------------------------


def set_channel(*args, **options):
    given = {"price": 250, "template_id": "t-9", "operator": "duong", **options}
    out = StringIO()
    with owner_role():
        call_command("set_channel", *args, **given, stdout=out)
    return out.getvalue()


def test_the_operator_enters_the_price_and_leaves_the_boards_choices(schools, paid, scope):
    set_channel("a", "zalo")
    set_channel("b", "sms", sender_name="TRUONG B")
    with scope():
        zalo = ChannelSetting.objects.get(channel="zalo")
        assert (zalo.price, zalo.template_id) == (250, "t-9")
        assert (zalo.enabled, zalo.monthly_limit) == (True, 1000)
        event = AuditEvent.objects.filter(target_table="channels_channelsetting").latest("id")
        assert event.actor == "operator:duong"
    with school_scope(schools[1].pk):
        sms = ChannelSetting.objects.get()
        assert (sms.enabled, sms.monthly_limit, sms.price) == (False, 0, 250)


@pytest.mark.parametrize(
    ("args", "options"),
    [
        (("nowhere", "zalo"), {}),
        (("a", "zalo"), {"price": 0}),
        (("a", "zalo"), {"price": 10_001}),
        (("a", "sms"), {}),  # an SMS names its sender
    ],
)
def test_the_operators_command_refuses_what_cannot_be(paid, scope, args, options):
    with pytest.raises(CommandError):
        set_channel(*args, **options)
    with scope():
        assert set(ChannelSetting.objects.values_list("price", flat=True)) == {200, 300}


# --- queries --------------------------------------------------------------------------------------


def test_the_reads_take_the_same_queries_whatever_the_number_of_people(paid, scope, call, ask):
    estimate = f"notices/{paid['notices']['school'].pk}/channels/"
    call("board", "get", "channels/usage/")

    def queries(who, url):
        with CaptureQueriesContext(connection) as captured:
            assert call(who, "get", url).status_code == 200
        return len(captured)

    empty = queries("board", "channels/usage/")
    before = queries("board", estimate)
    call("g_binh", "put", f"{PORTAL}zalo/", {"given": True})
    assert queries("board", estimate) == before
    ask("hr_7a", "7A", 400)
    ask("board", "school", 900, "sms")
    ask("hr_7a", "7A again", 400)
    assert queries("board", "channels/usage/") == empty
