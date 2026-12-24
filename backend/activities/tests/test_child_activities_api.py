"""The portal API of activities: what a child may join, asking, consenting and withdrawing
(docs/slices/5-slice-1.md)."""

import hashlib
import json

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext

from activities.models import Registration
from schools.models import Enrollment, GuardianLink
from tenancy.rls import school_scope

from .conftest import CONSENT, DAY, TODAY, behind

GUARDIAN, STUDENT, OTHER = "g@example.com", "s_an@example.com", "other@example.com"
AGREED = {"text_sha256": hashlib.sha256(CONSENT.encode()).hexdigest()}


def ok(response):
    assert response.status_code == 200, response.content
    return response.json()


def refusal(response):
    assert response.status_code == 400, response.content
    return response.json()


@pytest.fixture
def shown(p, portal, client_of):
    """`shown()`: An's activities as the Guardian sees them, by title."""

    def get(who=GUARDIAN, child="an"):
        rows = ok(portal(client_of(who), f"children/{p[child].pk}/activities/"))
        return {row["title"]: row for row in rows}

    return get


@pytest.fixture
def act(p, portal_post, client_of):
    """`act("register", activity, body, who=..., child=...)`: the response."""

    def post(what, activity, body=None, who=GUARDIAN, child="an"):
        path = f"children/{p[child].pk}/activities/{activity.pk}/{what}/"
        return portal_post(client_of(who), path, body)

    return post


# --- what is listed ------------------------------------------------------------------------------


def test_an_open_activity_as_a_family_sees_it(make_activity, ask, shown):
    activity = make_activity(consent=True, capacity=3)
    ask(activity, "bao", status="awaiting_consent")
    ask(make_activity(title="Bóng đá", capacity=2), "bao")
    found = shown()
    [session] = found["Hội trại xuân"].pop("sessions")
    assert session["on"] == (TODAY + 10 * DAY).isoformat()
    assert found["Hội trại xuân"] == {
        "id": activity.pk,
        "title": "Hội trại xuân",
        "description": "BI-MAT mô tả",
        "place": "Sân trường",
        "class_name": None,
        "status": "open",
        "cancel_reason": "",
        "capacity": 3,
        "places_left": 3,
        "registers_until": (TODAY + 7 * DAY).isoformat(),
        "needs_consent": True,
        "consent_text": CONSENT,
        "consent_text_sha256": AGREED["text_sha256"],
        "registration": None,
    }
    assert found["Bóng đá"]["places_left"] == 1


def test_a_place_the_queue_is_about_to_take_is_not_left(schools, p, make_activity, ask, shown):
    ask(make_activity(capacity=1), "eve", "bao")
    with school_scope(schools[0].pk):  # Bao has the place at the next move, not whoever asks now
        Enrollment.objects.filter(student=p["eve"]).update(
            valid_to=TODAY - DAY, reason_ended=Enrollment.ReasonEnded.TRANSFER_OUT
        )
    assert shown()["Hội trại xuân"]["places_left"] == 0


def test_only_what_the_child_may_join_is_listed(p, make_activity, shown):
    for title, fields in {
        "own class": {"school_class": p["7A"]},
        "own grade": {"grades": [7]},
        "last day": {"registers_until": TODAY},
        "other class": {"school_class": p["7B"]},
        "other grade": {"grades": [3]},
        "over": {"registers_until": TODAY - DAY},
        "draft": {"status": "draft"},
        "closed": {"status": "closed"},
        "cancelled": {"status": "cancelled"},
    }.items():
        make_activity(title=title, **fields)
    mine = {"own class", "own grade", "last day"}
    assert set(shown()) == set(shown(STUDENT)) == mine
    assert set(shown(child="binh")) == {"other class", "own grade", "last day"}


def test_what_the_child_asked_for_stays_listed(p, make_activity, ask, change, shown):
    for title, over in {
        "closed": {"status": "closed"},
        "over": {"registers_until": TODAY - DAY},
        "cancelled": {"status": "cancelled", "cancel_reason": "Trời mưa"},
    }.items():
        activity = make_activity(title=title)
        ask(activity, "an")
        change(activity, **over)
    found = shown()
    assert {title: row["status"] for title, row in found.items()} == {
        "closed": "closed",
        "over": "open",
        "cancelled": "cancelled",
    }
    assert found["cancelled"]["cancel_reason"] == "Trời mưa"


def test_a_family_sees_why_a_registration_was_removed(make_activity, ask, turn, shown):
    [an] = ask(make_activity(), "an")
    turn(an, "removed", reason="Trùng lịch thi")
    for who in (GUARDIAN, STUDENT):
        found = shown(who)["Hội trại xuân"]["registration"]
        assert (found["status"], found["reason"]) == ("removed", "Trùng lịch thi")


def test_a_student_who_left_is_not_counted_before_the_child(schools, p, make_activity, ask, shown):
    activity = make_activity(capacity=1)
    ask(activity, "eve", "bao", "an")
    assert shown()["Hội trại xuân"]["registration"]["queue_place"] == 2
    with school_scope(schools[0].pk):
        Enrollment.objects.filter(student=p["bao"]).update(
            valid_to=TODAY - DAY, reason_ended=Enrollment.ReasonEnded.TRANSFER_OUT
        )
    assert shown()["Hội trại xuân"]["registration"]["queue_place"] == 1


def test_a_child_who_left_keeps_the_activities_of_the_class_left(
    schools, p, make_activity, ask, act, shown
):
    of_class = make_activity(title="class", school_class=p["7A"])
    ask(of_class, "an")
    ask(make_activity(title="school"), "an")
    make_activity(title="new", school_class=p["7A"])
    with school_scope(schools[0].pk):
        Enrollment.objects.filter(student=p["an"]).update(
            valid_to=TODAY - DAY, reason_ended=Enrollment.ReasonEnded.TRANSFER_OUT
        )
    found = shown()
    assert set(found) == {"class"}
    assert found["class"]["registration"]["left"] is True
    assert act("withdraw", of_class).status_code == 403


def test_another_familys_child_is_not_found(schools, p, make_activity, act, portal, client_of):
    activity = make_activity()
    for who in (OTHER, "t1@example.com", "t2@example.com"):  # t1 teaches An
        path = f"children/{p['an'].pk}/activities/"
        assert portal(client_of(who), path).status_code == 404
        for what, given in (("register", {}), ("withdraw", {}), ("consent", {"given": False})):
            assert act(what, activity, given, who=who).status_code == 404
    with school_scope(schools[0].pk):
        GuardianLink.objects.filter(membership=p["g"]).update(valid_to=TODAY - DAY)
    assert act("register", activity).status_code == 404


# --- asking --------------------------------------------------------------------------------------


def test_a_student_registers_and_the_guardian_agrees(make_activity, act):
    activity = make_activity(consent=True)
    asked = ok(act("register", activity, who=STUDENT))["registration"]
    assert asked == {
        "status": "awaiting_consent",
        "reason": "",
        "queue_place": None,
        "consent": "missing",
        "left": False,
        "sessions_present": 0,
        "points": 0,
    }
    assert act("consent", activity, {"given": True, **AGREED}, who=STUDENT).status_code == 403
    agreed = ok(act("consent", activity, {"given": True, **AGREED}))["registration"]
    assert (agreed["status"], agreed["consent"]) == ("accepted", "given")


def test_a_guardian_registers_and_agrees_in_one_request(make_activity, act):
    found = ok(act("register", make_activity(consent=True), {"consent": AGREED}))
    assert found["registration"]["status"] == "accepted"


def test_a_student_does_not_agree_for_the_guardian(schools, make_activity, act):
    response = act("register", make_activity(consent=True), {"consent": AGREED}, who=STUDENT)
    assert response.status_code == 403
    with school_scope(schools[0].pk):
        assert not Registration.objects.exists()


def test_a_text_that_was_not_the_one_shown_is_not_agreed_to(schools, make_activity, act):
    activity = make_activity(consent=True)
    changed = {"text_sha256": hashlib.sha256("Khác".encode()).hexdigest()}
    wrong = {"text_sha256": ["changed_meanwhile"]}
    assert refusal(act("register", activity, {"consent": changed})) == wrong
    with school_scope(schools[0].pk):
        assert not Registration.objects.exists()
    ok(act("register", activity))
    assert refusal(act("consent", activity, {"given": True, **changed})) == wrong
    assert refusal(act("consent", activity, {"given": True})) == wrong


def test_the_answer_says_the_place_in_the_queue_and_no_other_name(p, make_activity, ask, act):
    activity = make_activity(capacity=1)
    ask(activity, "bao", "eve")
    found = ok(act("register", activity))
    assert found["registration"] == {
        "status": "waiting",
        "reason": "",
        "queue_place": 2,
        "consent": "not_needed",
        "left": False,
        "sessions_present": 0,
        "points": 0,
    }
    assert found["places_left"] == 0
    assert not {"Bao", "Eve"} & set(json.dumps(found).replace('"', " ").split())


def test_one_registers_once_and_again_after_withdrawing(make_activity, act, turn, schools):
    activity = make_activity()
    wrong = {"status": ["wrong_state"]}
    assert refusal(act("withdraw", activity)) == wrong
    ok(act("register", activity))
    assert refusal(act("register", activity)) == wrong
    assert ok(act("withdraw", activity))["registration"]["status"] == "withdrawn"
    assert refusal(act("withdraw", activity)) == wrong
    assert ok(act("register", activity, who=STUDENT))["registration"]["status"] == "accepted"
    with school_scope(schools[0].pk):
        registration = Registration.objects.get()
    turn(registration, "removed", reason="Trùng lịch")
    assert refusal(act("register", activity)) == wrong


def test_what_a_child_may_not_join_is_not_found_and_after_the_last_day_refused(
    p, make_activity, act
):
    for fields in ({"school_class": p["7B"]}, {"grades": [3]}, {"status": "draft"}):
        assert act("register", make_activity(**fields)).status_code == 404
    assert refusal(act("register", make_activity(registers_until=TODAY - DAY))) == {
        "constraint": ["registration_deadline"]
    }


def test_a_guardian_takes_the_consent_back(make_activity, act):
    before = make_activity(consent=True)
    ok(act("register", before, {"consent": AGREED}))
    assert ok(act("consent", before, {"given": False}))["registration"]["status"] == "withdrawn"
    started = make_activity(consent=True, session_on=TODAY - DAY)
    ok(act("register", started, {"consent": AGREED}))
    found = ok(act("consent", started, {"given": False}))["registration"]
    assert (found["status"], found["consent"]) == ("accepted", "withdrawn")


def test_consent_without_a_registration_is_refused(make_activity, act):
    activity = make_activity(consent=True)
    given = {"given": True, **AGREED}
    assert refusal(act("consent", activity, given)) == {"status": ["wrong_state"]}


# --- two at once ---------------------------------------------------------------------------------


def test_two_requests_for_the_last_place(
    schools, p, make_activity, act, states, app_conn, lock_wait
):
    activity = make_activity(capacity=1)
    response = behind(
        app_conn,
        lock_wait,
        schools[0],
        "INSERT INTO activities_registration (school_id, activity_id, student_id, status,"
        " asked_by_id, reason) VALUES (%s, %s, %s, 'waiting', %s, '')",
        [schools[0].pk, activity.pk, p["bao"].pk, p["other"].pk],
        lambda: act("register", activity),
    )
    assert ok(response)["registration"]["queue_place"] == 1
    assert states(activity) == {"Bao": "accepted", "An": "waiting"}


def test_a_withdrawal_takes_the_activity_before_the_registration(
    schools, p, make_activity, ask, act, states, app_conn, lock_wait
):
    """While An, first in the queue, withdraws, Bao's withdrawal gives An the place. Had An's
    request held the registration while it waited for the activity, the two would deadlock."""
    activity = make_activity(capacity=1)
    bao, _ = ask(activity, "bao", "an")

    def then_bao_withdraws():
        lock_wait()
        app_conn.execute(
            "UPDATE activities_registration SET status = 'withdrawn' WHERE id = %s", [bao.pk]
        )

    response = behind(
        app_conn,
        then_bao_withdraws,
        schools[0],
        "SELECT 1 FROM activities_activity WHERE id = %s FOR UPDATE",
        [activity.pk],
        lambda: act("withdraw", activity),
    )
    assert ok(response)["registration"]["status"] == "withdrawn"
    assert states(activity) == {"Bao": "withdrawn", "An": "withdrawn"}


def test_a_guardian_and_the_student_register_at_once(
    schools, p, make_activity, act, states, app_conn, lock_wait
):
    activity = make_activity()
    response = behind(
        app_conn,
        lock_wait,
        schools[0],
        "INSERT INTO activities_registration (school_id, activity_id, student_id, status,"
        " asked_by_id, reason) VALUES (%s, %s, %s, 'waiting', %s, '')",
        [schools[0].pk, activity.pk, p["an"].pk, p["g"].pk],
        lambda: act("register", activity, who=STUDENT),
    )
    assert refusal(response) == {"status": ["wrong_state"]}
    assert states(activity) == {"An": "accepted"}


def test_the_list_costs_the_same_queries_for_one_and_for_many(
    p, portal, client_of, make_activity, ask
):
    client = client_of(GUARDIAN)

    def cost():
        with CaptureQueriesContext(connection) as queries:
            ok(portal(client, f"children/{p['an'].pk}/activities/"))
        return len(queries)

    ask(make_activity(), "an")
    one = cost()
    for _ in range(3):
        ask(make_activity(), "bao", "an")
    assert cost() == one <= 20
