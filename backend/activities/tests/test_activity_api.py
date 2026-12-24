"""The staff API of activities (docs/slices/5-slice-1.md): who makes, runs and reads them."""

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext

from accounts.models import Membership, RoleAssignment
from activities.models import Activity, ActivitySession, Registration
from schools.models import Enrollment
from schools.tests.factories import make_class
from tenancy.rls import school_scope

from .conftest import BOARD, CONSENT, DAY, HOMEROOM, TODAY, behind

ADMIN = "admin-a@example.com"
LEAD = "t1@example.com"


def ok(response, status=200):
    assert response.status_code == status, response.content
    return response.json()


def refusal(response):
    assert response.status_code == 400, response.content
    return response.json()


@pytest.fixture
def api(call, client_of, board_member):
    """`api(BOARD, "post", "activities/1/open/", {...})`"""
    return lambda who, method, path, body=None: call(client_of(who), method, path, body)


@pytest.fixture
def body(p):
    """What the editor sends for a draft of the whole School."""

    def make(**fields):
        return {
            "school_year": p["year"].pk,
            "school_class": None,
            "title": "Hội trại xuân",
            "description": "Mang theo nước uống",
            "place": "Sân trường",
            "capacity": 20,
            "grades": [],
            "needs_consent": True,
            "consent_text": CONSENT,
            "off_grounds": False,
            "registers_until": (TODAY + 7 * DAY).isoformat(),
            "lead": p["t1"].pk,
            "sessions": [
                {
                    "on": (TODAY + 10 * DAY).isoformat(),
                    "starts_at": "08:00:00",
                    "ends_at": "11:00:00",
                }
            ],
            **fields,
        }

    return make


# --- making and editing --------------------------------------------------------------------------


def test_the_board_makes_an_activity_as_a_draft(p, api, body):
    made = ok(api(BOARD, "post", "activities/", body(grades=[8, 7, 7])), 201)
    [session] = made.pop("sessions")
    assert session.pop("id") and session == body()["sessions"][0]
    assert made.pop("id") and made.pop("revision")
    assert made == {
        **{k: v for k, v in body(grades=[7, 8]).items() if k != "sessions"},
        "class_name": None,
        "lead_name": "Thầy Một",
        "status": "draft",
        "cancel_reason": "",
        "accepted": 0,
        "waiting": 0,
        "awaiting_consent": 0,
        "points": 0,
        "sessions_needed": None,
        "can_manage": True,
        "own_class_only": False,
    }


def test_a_homeroom_teacher_makes_one_for_the_own_class_only(p, api, body, alice_member):
    mine = body(school_class=p["7A"].pk)
    del mine["lead"]
    made = ok(api(HOMEROOM, "post", "activities/", mine), 201)
    assert (made["class_name"], made["lead"]) == ("7A", alice_member.pk)
    for klass in (p["7B"].pk, None):
        response = api(HOMEROOM, "post", "activities/", body(school_class=klass))
        assert response.status_code == 403


def test_others_make_none(p, api, body):
    for who in (LEAD, ADMIN, "g@example.com", "s_an@example.com"):
        for klass in (p["7A"].pk, None):
            response = api(who, "post", "activities/", body(school_class=klass))
            assert response.status_code == 403, who


def test_the_databases_rule_is_named(p, api, body):
    for fields, constraint in (
        ({"lead": p["g"].pk}, "activity_lead_is_staff"),
        ({"consent_text": ""}, "activity_consent_text_when_needed"),
        ({"off_grounds": True, "needs_consent": False}, "activity_off_grounds_needs_consent"),
        ({"school_class": p["7A"].pk, "grades": [7]}, "activity_class_has_no_grades"),
    ):
        assert refusal(api(BOARD, "post", "activities/", body(**fields))) == {
            "constraint": [constraint]
        }
    assert "capacity" in refusal(api(BOARD, "post", "activities/", body(capacity=5001)))


def test_an_edit_changes_what_is_given_and_its_sessions(a_draft, api):
    first = a_draft["sessions"][0]
    later = {"on": (TODAY + 11 * DAY).isoformat(), "starts_at": "13:00:00", "ends_at": "15:00:00"}
    path = f"activities/{a_draft['id']}/"
    edited = ok(
        api(
            BOARD,
            "patch",
            path,
            {
                "expected": a_draft["revision"],
                "title": "Hội trại",
                "sessions": [{**first, "starts_at": "09:00:00"}, later],
            },
        )
    )
    assert (edited["title"], edited["place"]) == ("Hội trại", "Sân trường")
    assert edited["sessions"][0] == {**first, "starts_at": "09:00:00"}
    assert edited["sessions"][1] == {**later, "id": edited["sessions"][1]["id"]}
    left = {"expected": edited["revision"], "sessions": edited["sessions"][1:]}
    assert ok(api(BOARD, "patch", path, left))["sessions"] == edited["sessions"][1:]


@pytest.fixture
def a_draft(api, body):
    return ok(api(BOARD, "post", "activities/", body()), 201)


def test_an_edit_of_what_changed_meanwhile_is_refused(a_draft, api):
    path = f"activities/{a_draft['id']}/"
    session = {**a_draft["sessions"][0], "starts_at": "09:00:00"}
    ok(api(BOARD, "patch", path, {"expected": a_draft["revision"], "sessions": [session]}))
    for stale in ({"expected": a_draft["revision"]}, {}):
        assert refusal(api(BOARD, "patch", path, {**stale, "title": "Khác"})) == {
            "expected": ["changed_meanwhile"]
        }


def test_a_session_of_another_activity_is_unknown(schools, a_draft, api, make_activity):
    activity = make_activity()
    with school_scope(schools[0].pk):
        other = ActivitySession.objects.get(activity=activity).pk
    given = {"expected": a_draft["revision"], "sessions": [{**a_draft["sessions"][0], "id": other}]}
    assert refusal(api(BOARD, "patch", f"activities/{a_draft['id']}/", given)) == {
        "sessions": ["unknown"]
    }


def test_a_homeroom_teacher_does_not_move_a_draft_out_of_the_own_class(p, api, body):
    made = ok(api(HOMEROOM, "post", "activities/", body(school_class=p["7A"].pk)), 201)
    for klass in (p["7B"].pk, None):
        given = {"expected": made["revision"], "school_class": klass}
        assert api(HOMEROOM, "patch", f"activities/{made['id']}/", given).status_code == 403


def test_an_open_activity_keeps_whom_it_is_for(a_draft, api):
    path = f"activities/{a_draft['id']}/"
    opened = ok(api(BOARD, "post", f"{path}open/"))
    given = {"expected": opened["revision"], "consent_text": "Khác"}
    assert refusal(api(BOARD, "patch", path, given)) == {"constraint": ["activity_frozen"]}
    given = {"expected": opened["revision"], "sessions": []}
    assert refusal(api(BOARD, "patch", path, given)) == {"constraint": ["activitysession_kept"]}
    given = {"expected": opened["revision"], "place": "Nhà thi đấu"}
    assert ok(api(BOARD, "patch", path, given))["place"] == "Nhà thi đấu"


def test_a_raised_capacity_moves_the_queue(api, make_activity, ask, states):
    activity = make_activity(capacity=1)
    ask(activity, "an", "bao")
    path = f"activities/{activity.pk}/"
    now = ok(api(BOARD, "get", path))
    assert (now["accepted"], now["waiting"]) == (1, 1)
    raised = ok(api(BOARD, "patch", path, {"expected": now["revision"], "capacity": 2}))
    assert (raised["accepted"], raised["waiting"]) == (2, 0)
    lower = {"expected": raised["revision"], "capacity": 1}
    assert refusal(api(BOARD, "patch", path, lower)) == {"constraint": ["activity_capacity_taken"]}


# --- its status ----------------------------------------------------------------------------------


def test_open_close_and_cancel(a_draft, api):
    path = f"activities/{a_draft['id']}/"
    wrong = {"status": ["wrong_state"]}
    assert refusal(api(BOARD, "post", f"{path}close/")) == wrong
    assert ok(api(BOARD, "post", f"{path}open/"))["status"] == "open"
    assert refusal(api(BOARD, "post", f"{path}open/")) == wrong
    assert ok(api(BOARD, "post", f"{path}close/"))["status"] == "closed"
    assert refusal(api(BOARD, "post", f"{path}open/")) == wrong
    assert "reason" in refusal(api(BOARD, "post", f"{path}cancel/", {"reason": " "}))
    done = ok(api(BOARD, "post", f"{path}cancel/", {"reason": "Trời mưa"}))
    assert (done["status"], done["cancel_reason"]) == ("cancelled", "Trời mưa")
    assert refusal(api(BOARD, "post", f"{path}cancel/", {"reason": "x"})) == wrong


@pytest.mark.parametrize("step", ["open", "cancel"])
def test_a_draft_that_left_the_own_class_meanwhile_is_not_moved(
    schools, p, api, make_activity, app_conn, lock_wait, step
):
    draft = make_activity("draft", school_class=p["7A"])
    given = {"reason": "Trời mưa"} if step == "cancel" else None
    response = behind(
        app_conn,
        lock_wait,
        schools[0],
        "UPDATE activities_activity SET school_class_id = %s WHERE id = %s",
        [p["7B"].pk, draft.pk],
        lambda: api(HOMEROOM, "post", f"activities/{draft.pk}/{step}/", given),
    )
    assert response.status_code == 404
    with school_scope(schools[0].pk):
        assert Activity.objects.get(pk=draft.pk).status == "draft"


def test_opening_needs_a_session(api, body):
    made = ok(api(BOARD, "post", "activities/", body(sessions=[])), 201)
    assert refusal(api(BOARD, "post", f"activities/{made['id']}/open/")) == {
        "constraint": ["activity_has_session"]
    }


# --- who reads and runs which --------------------------------------------------------------------


@pytest.fixture
def some(p, make_activity):
    """Whole-School ones, led by t1, and a class one of each class, led by t3."""
    return {
        "school": make_activity(title="school").pk,
        "draft": make_activity("draft", title="draft").pk,
        "7A": make_activity(title="7A", school_class=p["7A"], lead=p["t3"]).pk,
        "7B": make_activity(title="7B", school_class=p["7B"], lead=p["t3"]).pk,
    }


@pytest.mark.parametrize(
    "who,seen,managed",
    [
        (BOARD, {"school", "draft", "7A", "7B"}, {"school", "draft", "7A", "7B"}),
        (HOMEROOM, {"school", "7A"}, {"7A"}),
        (LEAD, {"school", "draft"}, set()),
        ("t3@example.com", {"7A", "7B"}, set()),
        ("t2@example.com", set(), set()),
        (ADMIN, set(), set()),
        ("g@example.com", set(), set()),
        ("s_an@example.com", set(), set()),
    ],
)
def test_who_sees_and_runs_which(some, api, who, seen, managed):
    listed = ok(api(who, "get", "activities/"))
    assert {row["title"] for row in listed} == seen
    assert {row["title"] for row in listed if row["can_manage"]} == managed
    for title, pk in some.items():
        path = f"activities/{pk}/"
        assert api(who, "get", path).status_code == (200 if title in seen else 404)
        assert api(who, "get", f"{path}registrations/").status_code == (
            200 if title in seen else 404
        )
        if title not in managed:
            refused = 403 if title in seen else 404
            assert api(who, "patch", path, {}).status_code == refused
            for move in ("open", "close", "cancel"):
                given = {"reason": "x"} if move == "cancel" else None
                assert api(who, "post", f"{path}{move}/", given).status_code == refused


def test_whoever_makes_activities_chooses_the_lead_from_the_active_staff(
    schools, p, api, body, alice_member
):
    with school_scope(schools[0].pk):
        RoleAssignment.objects.filter(membership=p["t3"]).update(valid_to=TODAY - DAY)
        Membership.objects.filter(pk=p["t2"].pk).update(status=Membership.Status.INACTIVE)
        board = Membership.objects.get(account__email=BOARD)
        admin = Membership.objects.get(account__email=ADMIN)
    for who in (BOARD, HOMEROOM):
        listed = ok(api(who, "get", "activities/leads/"))
        assert {row["id"] for row in listed} == {
            p["t1"].pk,
            alice_member.pk,
            board.pk,
            admin.pk,
        }, who
        assert {"id": p["t1"].pk, "name": "Thầy Một"} in listed  # and nothing else of them
    mine = body(school_class=p["7A"].pk, lead=p["t1"].pk)
    assert ok(api(HOMEROOM, "post", "activities/", mine), 201)["lead_name"] == "Thầy Một"
    for who in (LEAD, ADMIN, "g@example.com", "s_an@example.com"):
        assert api(who, "get", "activities/leads/").status_code == 403, who


def test_the_board_chooses_a_lead_in_a_school_without_a_class_yet(api):
    assert [row["name"] for row in ok(api(BOARD, "get", "activities/leads/"))] == ["Board"]


def test_a_lead_whose_work_here_ended_sees_nothing(schools, p, some, api):
    with school_scope(schools[0].pk):
        RoleAssignment.objects.filter(membership=p["t1"]).update(valid_to=TODAY - DAY)
    assert ok(api(LEAD, "get", "activities/")) == []


# --- its participants ----------------------------------------------------------------------------


def names(rows):
    return [row["student_name"] for row in rows]


def test_the_registrations_with_name_class_status_and_consent(
    schools, p, api, make_activity, ask, agree
):
    activity = make_activity(consent=True, capacity=1)
    an, bao, _ = ask(activity, "an", "bao", "eve", status="awaiting_consent")
    agree(an)
    agree(bao, "other")
    with school_scope(schools[0].pk):  # An moves to no class, and keeps the place for now
        Enrollment.objects.filter(student=p["an"]).update(
            valid_to=TODAY - DAY, reason_ended="transfer_out"
        )
    rows = ok(api(BOARD, "get", f"activities/{activity.pk}/registrations/"))
    base = {"class_name": "7A", "left": False}
    assert [{k: v for k, v in r.items() if k not in ("id", "asked_at")} for r in rows] == [
        {
            "student": p["an"].pk,
            "student_name": "An",
            "class_name": None,
            "left": True,
            "status": "accepted",
            "consent": "given",
        },
        {
            **base,
            "student": p["bao"].pk,
            "student_name": "Bao",
            "status": "waiting",
            "consent": "given",
        },
        {
            **base,
            "student": p["eve"].pk,
            "student_name": "Eve",
            "status": "awaiting_consent",
            "consent": "missing",
        },
    ]
    counts = ok(api(BOARD, "get", f"activities/{activity.pk}/"))
    assert [counts[k] for k in ("accepted", "waiting", "awaiting_consent")] == [0, 1, 1]


def test_a_consent_withdrawn_after_the_first_session_is_seen(api, make_activity, ask, agree):
    activity = make_activity(consent=True, session_on=TODAY - DAY)
    [an] = ask(activity, "an", status="awaiting_consent")
    agree(an)
    agree(an, given=False)
    [row] = ok(api(LEAD, "get", f"activities/{activity.pk}/registrations/"))
    assert (row["status"], row["consent"]) == ("accepted", "withdrawn")


def test_a_homeroom_teacher_sees_the_own_students_of_a_whole_school_activity(
    p, api, make_activity, ask
):
    everyone = make_activity()
    ask(everyone, "an", "binh", "chi")
    path = f"activities/{everyone.pk}/"
    for who, seen in {
        HOMEROOM: ["An"],
        BOARD: ["An", "Binh", "Chi"],
        LEAD: ["An", "Binh", "Chi"],
    }.items():
        assert names(ok(api(who, "get", f"{path}registrations/"))) == seen
        assert ok(api(who, "get", path))["own_class_only"] == (who == HOMEROOM)


def test_removing_a_participant_moves_the_queue(p, api, make_activity, ask):
    activity = make_activity(capacity=1, school_class=p["7A"])
    an, _ = ask(activity, "an", "bao")
    path = f"activities/{activity.pk}/registrations/{an.pk}/remove/"
    assert api(LEAD, "post", path, {"reason": "x"}).status_code == 403
    assert "reason" in refusal(api(HOMEROOM, "post", path, {"reason": ""}))
    rows = ok(api(HOMEROOM, "post", path, {"reason": "Trùng lịch thi"}))
    assert [(r["student_name"], r["status"]) for r in rows] == [
        ("An", "removed"),
        ("Bao", "accepted"),
    ]
    assert refusal(api(HOMEROOM, "post", path, {"reason": "x"})) == {"status": ["wrong_state"]}


def test_a_removal_takes_the_activity_before_the_registration(
    schools, api, make_activity, ask, states, app_conn, lock_wait
):
    """While An, first in the queue, is removed, Bao's withdrawal gives An the place. Had the
    request held the registration while it waited for the activity, the two would deadlock."""
    activity = make_activity(capacity=1)
    bao, an = ask(activity, "bao", "an")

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
        lambda: api(
            BOARD,
            "post",
            f"activities/{activity.pk}/registrations/{an.pk}/remove/",
            {"reason": "Trùng lịch"},
        ),
    )
    assert response.status_code == 200, response.content
    assert states(activity) == {"Bao": "withdrawn", "An": "removed"}


def test_a_registration_of_another_activity_is_not_found(api, make_activity, ask):
    [an] = ask(make_activity(), "an")
    path = f"activities/{make_activity().pk}/registrations/{an.pk}/remove/"
    assert api(BOARD, "post", path, {"reason": "x"}).status_code == 404


def test_an_edit_that_waited_behind_another_is_refused(
    schools, api, make_activity, app_conn, lock_wait
):
    activity = make_activity()
    now = ok(api(BOARD, "get", f"activities/{activity.pk}/"))
    given = {"expected": now["revision"], "title": "Của tôi"}
    response = behind(
        app_conn,
        lock_wait,
        schools[0],
        "UPDATE activities_activity SET title = 'Khác' WHERE id = %s",
        [activity.pk],
        lambda: api(BOARD, "patch", f"activities/{activity.pk}/", given),
    )
    assert refusal(response) == {"expected": ["changed_meanwhile"]}


def test_another_schools_activity_is_not_found(schools, p, api, make_activity, admin_b):
    b = schools[1]
    with school_scope(b.pk):
        klass = make_class(b)
        lead = RoleAssignment.objects.get().membership
        theirs = Activity.objects.create(
            school=b,
            school_year=klass.school_year,
            title="B",
            needs_consent=False,
            registers_until=TODAY,
            lead=lead,
            made_by=lead,
        )
    assert api(BOARD, "get", f"activities/{theirs.pk}/").status_code == 404
    assert ok(api(BOARD, "get", "activities/")) == []


@pytest.mark.parametrize("who", [BOARD, HOMEROOM])
def test_the_reads_cost_the_same_queries_for_one_and_for_many(
    schools, p, call, client_of, board_member, alice_member, make_activity, ask, who
):
    client = client_of(who)
    activity = make_activity()

    def cost(path):
        with CaptureQueriesContext(connection) as queries:
            ok(call(client, "get", path))
        return len(queries)

    paths = ("activities/", f"activities/{activity.pk}/registrations/")
    ask(activity, "an")
    one = [cost(path) for path in paths]
    ask(activity, "bao", "eve", "binh")
    ask(make_activity(school_class=p["7A"]), "an")
    assert [cost(path) for path in paths] == one
    assert max(one) <= 17  # 13 of them open the request and say who asks
    with school_scope(schools[0].pk):
        assert Registration.objects.count() == 5
