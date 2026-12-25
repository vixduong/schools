"""The API of attendance and points (docs/slices/5-slice-2.md): who takes attendance, who adjusts,
and who reads a student's points."""

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext

from accounts.models import RoleAssignment
from activities.models import ActivityMark, ActivityPointAdjustment, Registration
from grades.models import ConductRating
from schools.models import SchoolYear, Term
from schools.tests.factories import make_class
from tenancy.rls import school_scope

from .conftest import BOARD, DAY, HOMEROOM, TODAY, behind

ADMIN, LEAD = "admin-a@example.com", "t1@example.com"
GUARDIAN, STUDENT, OTHER = "g@example.com", "s_an@example.com", "other@example.com"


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
def path_of(session_of):
    """`path_of(activity)`: the marks of its first session."""

    def get(activity, session=None):
        return f"activities/{activity.pk}/sessions/{(session or session_of(activity)).pk}/marks/"

    return get


@pytest.fixture
def marks(p):
    """`marks(an="present", bao=("absent", 12))`: a body; the second says what it expects."""

    def body(**given):
        rows = []
        for student, value in given.items():
            status, expected = value if isinstance(value, tuple) else (value, None)
            rows.append({"student": p[student].pk, "status": status, "expected": expected})
        return {"marks": rows}

    return body


@pytest.fixture
def stored(schools):
    def read():
        with school_scope(schools[0].pk):
            rows = ActivityMark.objects.order_by("id")
            return list(rows.values_list("student__full_name", "status", "by__account__email"))

    return read


# --- the sheet ------------------------------------------------------------------------------------


def test_the_sheet_of_a_session(p, api, make_activity, join, ask, path_of, session_of):
    activity = make_activity(session_on=TODAY - DAY, capacity=2)
    join(activity, "bao", "an")
    ask(activity, "eve")  # waits
    session = session_of(activity)
    assert ok(api(LEAD, "get", path_of(activity))) == {
        "activity": activity.pk,
        "title": "Hội trại xuân",
        "session": session.pk,
        "on": (TODAY - DAY).isoformat(),
        "starts_at": "08:00:00",
        "ends_at": "11:00:00",
        "can_take": True,
        "students": [
            {"id": p[key].pk, "name": name, "class_name": "7A", "locked": False, "mark": None}
            for key, name in (("an", "An"), ("bao", "Bao"))
        ],
    }


@pytest.mark.parametrize("days,can_take", [(1, False), (0, True), (-14, True), (-15, False)])
def test_when_attendance_is_taken(api, make_activity, join, path_of, marks, stored, days, can_take):
    activity = make_activity(session_on=TODAY + days * DAY)
    join(activity, "an")
    assert ok(api(LEAD, "get", path_of(activity)))["can_take"] is can_take
    response = api(LEAD, "put", path_of(activity), marks(an="present"))
    if can_take:
        ok(response)
        assert stored() == [("An", "present", LEAD)]
    else:
        [constraint] = refusal(response)["constraint"]
        assert constraint in ("activitymark_day_has_come", "activitymark_open_for_14_days")
        assert stored() == []


def test_attendance_is_saved_and_corrected(api, make_activity, join, path_of, marks, stored):
    activity = make_activity(session_on=TODAY - DAY)
    join(activity, "an", "bao")
    path = path_of(activity)
    saved = ok(api(LEAD, "put", path, marks(an="present", bao="excused")))["students"]
    assert [row["mark"]["status"] for row in saved] == ["present", "excused"]
    an, bao = (row["mark"]["id"] for row in saved)
    again = marks(an=("absent", an), bao=("excused", bao))
    corrected = ok(api(BOARD, "put", path, again))["students"]
    assert corrected[0]["mark"]["status"] == "absent"
    assert corrected[1]["mark"] == saved[1]["mark"]
    assert stored() == [("An", "present", LEAD), ("Bao", "excused", LEAD), ("An", "absent", BOARD)]


def test_a_sheet_is_saved_whole_or_not_at_all(
    p, api, make_activity, join, path_of, marks, mark, session_of, stored
):
    activity = make_activity(session_on=TODAY - DAY)
    join(activity, "an", "bao")
    path = path_of(activity)
    an, bao, binh = (p[name].pk for name in ("an", "bao", "binh"))
    assert refusal(api(LEAD, "put", path, marks(an="present", binh="present"))) == {
        "students": {"missing": [bao], "extra": [binh]}
    }
    twice = {"marks": marks(an="present", bao="present")["marks"] + marks(an="absent")["marks"]}
    assert refusal(api(LEAD, "put", path, twice)) == {"students": {"missing": [], "extra": [an]}}
    assert stored() == []
    mark(session_of(activity), "bao", "absent")  # meanwhile
    given = marks(an="present", bao="present")
    assert refusal(api(LEAD, "put", path, given)) == {
        "marks": [{"student": bao, "code": "changed_meanwhile"}]
    }
    assert [row[0] for row in stored()] == ["Bao"]
    ok(api(LEAD, "put", path, marks(an="present", bao="absent")))  # says the same: no conflict


def test_who_was_marked_stays_on_the_sheet_after_a_backdated_move(
    p, api, make_activity, join, path_of, marks, stored, change_class
):
    activity = make_activity(session_on=TODAY - DAY, school_class=p["7A"])
    join(activity, "an", "bao")
    path = path_of(activity)
    ok(api(LEAD, "put", path, marks(an="present", bao="present")))
    change_class("an", TODAY - 2 * DAY)
    seen = {row["name"]: row["mark"] for row in ok(api(LEAD, "get", path))["students"]}
    assert set(seen) == {"An", "Bao"}
    ok(
        api(
            LEAD,
            "put",
            path,
            marks(an=("absent", seen["An"]["id"]), bao=("present", seen["Bao"]["id"])),
        )
    )
    assert stored()[-1] == ("An", "absent", LEAD)


def test_a_removed_student_and_one_who_has_not_agreed_are_not_on_the_sheet(
    api, make_activity, join, ask, turn, path_of, marks
):
    activity = make_activity(session_on=TODAY - DAY)
    an, _ = join(activity, "an", "bao")
    turn(an, "removed", reason="Trùng lịch")
    path = path_of(activity)
    assert [row["name"] for row in ok(api(LEAD, "get", path))["students"]] == ["Bao"]
    assert "students" in refusal(api(LEAD, "put", path, marks(an="present", bao="present")))
    asks = make_activity(session_on=TODAY - DAY, consent=True)
    ask(asks, "an", status="awaiting_consent")
    assert ok(api(LEAD, "get", path_of(asks)))["students"] == []
    assert "students" in refusal(api(LEAD, "put", path_of(asks), marks(an="present")))


def test_a_locked_class_does_not_hold_up_the_others(
    p, api, make_activity, join, path_of, marks, semester_step, stored
):
    activity = make_activity(session_on=TODAY - DAY)
    join(activity, "an", "binh")
    semester_step("lock")  # 7A
    path = path_of(activity)
    rows = ok(api(LEAD, "get", path))["students"]
    assert [(row["name"], row["locked"]) for row in rows] == [("An", True), ("Binh", False)]
    assert refusal(api(LEAD, "put", path, marks(an="present", binh="present"))) == {
        "marks": [{"student": p["an"].pk, "code": "semester_locked"}]
    }
    ok(api(LEAD, "put", path, marks(binh="present")))
    assert stored() == [("Binh", "present", LEAD)]


def test_a_cancelled_activity_takes_no_attendance(api, make_activity, join, change, path_of, marks):
    activity = make_activity(session_on=TODAY - DAY)
    join(activity, "an")
    change(activity, status="cancelled", cancel_reason="Trời mưa")
    assert ok(api(LEAD, "get", path_of(activity)))["can_take"] is False
    assert refusal(api(LEAD, "put", path_of(activity), marks(an="present"))) == {
        "constraint": ["activitymark_activity_live"]
    }


def test_who_takes_attendance(p, api, make_activity, join, path_of, marks, stored):
    """The person in charge and whoever runs the activity. A homeroom teacher who sees the own
    students of a whole-School activity does not."""
    everyone = make_activity(session_on=TODAY - DAY)
    of_class = make_activity(session_on=TODAY - DAY, school_class=p["7A"], lead=p["t3"])
    for activity in (everyone, of_class):
        join(activity, "an")
    for activity, answers in (
        (everyone, {BOARD: 200, LEAD: 200, HOMEROOM: 403, "t2@example.com": 404}),
        (of_class, {BOARD: 200, "t3@example.com": 200, HOMEROOM: 200, LEAD: 404}),
    ):
        for who in (ADMIN, GUARDIAN, STUDENT):
            answers[who] = 404
        for who, status in answers.items():
            before = stored()
            assert api(who, "get", path_of(activity)).status_code == status, who
            response = api(who, "put", path_of(activity), marks(an="present"))
            assert response.status_code == status, who
            if status != 200:
                assert stored() == before


def test_a_lead_whose_work_here_ended_takes_none(schools, p, api, make_activity, join, path_of):
    activity = make_activity(session_on=TODAY - DAY)
    join(activity, "an")
    with school_scope(schools[0].pk):
        RoleAssignment.objects.filter(membership=p["t1"]).update(valid_to=TODAY - DAY)
    assert api(LEAD, "get", path_of(activity)).status_code == 404


def test_a_session_of_another_activity_is_not_found(api, make_activity, session_of, path_of, marks):
    one, two = make_activity(session_on=TODAY), make_activity(session_on=TODAY)
    path = path_of(one, session_of(two))
    assert api(LEAD, "get", path).status_code == 404
    assert api(LEAD, "put", path, marks()).status_code == 404


# --- what an activity is worth --------------------------------------------------------------------


def test_the_points_are_set_on_a_draft_and_guarded_with_its_revision(api, make_activity):
    draft = make_activity("draft")
    path = f"activities/{draft.pk}/"
    now = ok(api(BOARD, "get", path))
    assert (now["points"], now["sessions_needed"]) == (0, None)
    given = {"expected": now["revision"], "points": 5, "sessions_needed": 1}
    edited = ok(api(BOARD, "patch", path, given))
    assert (edited["points"], edited["sessions_needed"]) == (5, 1)
    assert edited["revision"] != now["revision"]
    for wrong in ({"points": 11}, {"points": -1}, {"sessions_needed": 0}):
        assert set(wrong) == set(
            refusal(api(BOARD, "patch", path, {"expected": edited["revision"], **wrong}))
        )
    more = {"expected": edited["revision"], "sessions_needed": 2}
    edited = ok(api(BOARD, "patch", path, more))
    assert refusal(api(BOARD, "post", f"{path}open/")) == {
        "constraint": ["activity_sessions_needed_held"]
    }
    ok(api(BOARD, "patch", path, {"expected": edited["revision"], "sessions_needed": None}))
    opened = ok(api(BOARD, "post", f"{path}open/"))
    late = {"expected": opened["revision"], "points": 6}
    assert refusal(api(BOARD, "patch", path, late)) == {"constraint": ["activity_frozen"]}


# --- adjustments ----------------------------------------------------------------------------------


@pytest.fixture
def played(make_activity, join, mark, session_of):
    """`played("an", points=5)`: an activity of one session, yesterday, they were all present at."""

    def make(*students, on=TODAY - DAY, **fields):
        activity = make_activity(session_on=on, **{"points": 5, **fields})
        join(activity, *students)
        for student in students:
            mark(session_of(activity), student)
        return activity

    return make


def test_an_edit_that_moves_the_queue_beside_a_student_import_does_not_deadlock(
    schools, p, api, played, ask, app_conn, lock_wait
):
    """More places take who waits, a new session who is marked: together, by id, as the import."""
    marked, waiting = sorted(("an", "bao"), key=lambda student: p[student].pk)
    activity = played(marked, capacity=1)
    ask(activity, waiting)
    path = f"activities/{activity.pk}/"
    now = ok(api(BOARD, "get", path))
    session = {"on": str(TODAY + DAY), "starts_at": "08:00", "ends_at": "11:00"}
    given = {"capacity": 2, "sessions": [*now["sessions"], session], "expected": now["revision"]}
    hold = "SELECT 1 FROM schools_student WHERE id = %s FOR UPDATE"
    response = behind(
        app_conn,
        lock_wait,
        schools[0],
        hold,
        [p[marked].pk],
        lambda: api(BOARD, "patch", path, given),
        then=(hold, [p[waiting].pk]),
    )
    assert ok(response)["accepted"] == 2


def test_whoever_runs_the_activity_adjusts_and_a_second_click_does_not(
    schools, p, api, played, alice_member
):
    activity = played("an", school_class=p["7A"])
    path = f"activities/{activity.pk}/adjustments/"
    given = {"student": p["an"].pk, "points": 3, "reason": "Trưởng nhóm", "expected": 5}
    for who, status in ((LEAD, 403), ("t2@example.com", 404), (GUARDIAN, 404), (ADMIN, 404)):
        assert api(who, "post", path, given).status_code == status, who
    assert ok(api(HOMEROOM, "post", path, given), 201) == {
        "student": p["an"].pk,
        "sessions_present": 1,
        "points": 8,
    }
    assert refusal(api(HOMEROOM, "post", path, given)) == {"expected": ["changed_meanwhile"]}
    assert ok(api(BOARD, "post", path, {**given, "points": -8, "expected": 8}), 201)["points"] == 0
    with school_scope(schools[0].pk):
        rows = ActivityPointAdjustment.objects.order_by("id")
        assert list(rows.values_list("points", "reason", "by"))[0] == (
            3,
            "Trưởng nhóm",
            alice_member.pk,
        )
        assert rows.count() == 2


@pytest.fixture
def participant_points(schools, p, api):
    """`participant_points(activity, "an")`: the response to the board, or to `who`."""

    def get(activity, student, who=BOARD):
        with school_scope(schools[0].pk):
            row = Registration.objects.get(activity=activity, student=p[student])
        return api(who, "get", f"activities/{activity.pk}/registrations/{row.pk}/points/")

    return get


def test_a_participants_points_are_read_by_whoever_may_adjust_them(
    p, api, played, join, adjust, participant_points
):
    activity = played("an", school_class=p["7A"], sessions_needed=1)
    join(activity, "bao")
    adjust(activity, "an", 3)
    for who in (BOARD, HOMEROOM):
        assert ok(participant_points(activity, "an", who)) == {
            "student": p["an"].pk,
            "sessions_present": 1,
            "sessions_needed": 1,
            "points": 8,
        }
    found = ok(participant_points(activity, "bao"))
    assert (found["student"], found["sessions_present"], found["points"]) == (p["bao"].pk, 0, 0)
    for who, status in ((LEAD, 403), ("t2@example.com", 404), (GUARDIAN, 404), (ADMIN, 404)):
        assert participant_points(activity, "an", who).status_code == status, who
    everyones = played("an")
    assert ok(participant_points(everyones, "an"))["sessions_needed"] is None  # all of them
    assert participant_points(everyones, "an", HOMEROOM).status_code == 403
    with school_scope(p["an"].school_id):
        elsewhere = Registration.objects.get(activity=everyones, student=p["an"]).pk
    path = f"activities/{activity.pk}/registrations/{elsewhere}/points/"
    assert api(BOARD, "get", path).status_code == 404


def test_a_participants_points_do_not_wait_for_the_term_or_stay_with_a_class(
    p, api, played, add_session, change_class, participant_points
):
    """The last session is in a term that has not begun, and the student is now in 7B: no list of a
    class has the points yet, and they are adjusted as they are read."""
    activity = played("an", sessions_needed=1)
    add_session(activity, p["hk2"].starts_on + DAY)
    change_class("an", TODAY)
    found = ok(participant_points(activity, "an"))
    assert (found["sessions_present"], found["points"]) == (1, 5)
    given = {"student": p["an"].pk, "points": 2, "reason": "x", "expected": found["points"]}
    assert (
        ok(api(BOARD, "post", f"activities/{activity.pk}/adjustments/", given), 201)["points"] == 7
    )


def test_two_adjustments_at_once_do_not_both_count(
    schools, p, played, client_of, call, board_member, app_conn, lock_wait
):
    activity = played("an")
    client = client_of(BOARD)  # signed in before the thread starts
    given = {"student": p["an"].pk, "points": 1, "reason": "x", "expected": 5}
    response = behind(
        app_conn,
        lock_wait,
        schools[0],
        "INSERT INTO activities_activitypointadjustment"
        " (school_id, activity_id, student_id, points, reason, by_id)"
        " VALUES (%s, %s, %s, 1, 'x', %s)",
        [schools[0].pk, activity.pk, p["an"].pk, p["t1"].pk],
        lambda: call(client, "post", f"activities/{activity.pk}/adjustments/", given),
    )
    assert refusal(response) == {"expected": ["changed_meanwhile"]}


def test_a_student_id_past_a_bigint_is_refused(p, api, played, path_of):
    activity = played("an")
    given = {"student": 2**63, "points": 1, "reason": "x", "expected": 5}
    assert set(refusal(api(BOARD, "post", f"activities/{activity.pk}/adjustments/", given))) == {
        "student"
    }
    body = {"marks": [{"student": 2**63, "status": "present", "expected": None}]}
    assert set(refusal(api(BOARD, "put", path_of(activity), body))["marks"]["0"]) == {"student"}


def test_an_adjustment_that_is_refused(p, api, played, semester_step):
    activity = played("an")
    path = f"activities/{activity.pk}/adjustments/"

    def adjust(**fields):
        given = {"student": p["an"].pk, "points": 1, "reason": "x", "expected": 5, **fields}
        return refusal(api(BOARD, "post", path, given))

    for field, value in (("points", 0), ("points", 11), ("points", -11), ("reason", " ")):
        assert set(adjust(**{field: value})) in ({field}, {"constraint"})
    assert adjust(points=-6) == {"constraint": ["activitypointadjustment_not_below_0"]}
    took_no_part = {"student": p["bao"].pk, "expected": 0}
    assert adjust(**took_no_part) == {"constraint": ["activitypointadjustment_took_part"]}
    semester_step("lock")
    assert adjust() == {"constraint": ["activitypointadjustment_semester_open"]}


# --- a class's points -----------------------------------------------------------------------------


@pytest.fixture
def class_points(p, api):
    """`class_points()`: 7A's in HK I as alice sees them, by the student's name."""

    def get(term="hk1", klass="7A", who=HOMEROOM):
        query = f"school_class={p[klass].pk}&term={p[term].pk}"
        found = ok(api(who, "get", f"activities/points/?{query}"))
        assert (found["school_class"], found["term"]) == (p[klass].pk, p[term].pk)
        return {row["name"]: row for row in found["students"]}

    return get


def test_a_class_with_each_students_activities_and_points(p, played, adjust, class_points):
    camp = played("an", "bao")
    ball = played("an", title="Bóng đá", points=0)
    played("binh", title="7B")
    adjust(camp, "an", 2)
    found = class_points()
    assert set(found) == {"An", "Bao", "Eve"}  # Dung left, Binh is in 7B
    assert found["An"] == {
        "id": p["an"].pk,
        "name": "An",
        "points": 7,
        "activities": [
            {"id": ball.pk, "title": "Bóng đá", "sessions_present": 1, "points": 0},
            {"id": camp.pk, "title": "Hội trại xuân", "sessions_present": 1, "points": 7},
        ],
    }
    assert found["Bao"]["points"] == 5
    assert (found["Eve"]["points"], found["Eve"]["activities"]) == (0, [])


def test_who_reads_a_classs_points(p, api, played):
    """The principal board and the class's homeroom teacher: no other teacher, not the person in
    charge, no family, not the School admin."""
    played("an", lead=p["t1"])
    for klass, answers in (
        ("7A", {BOARD: 200, HOMEROOM: 200}),
        ("7B", {BOARD: 200}),
    ):
        path = f"activities/points/?school_class={p[klass].pk}&term={p['hk1'].pk}"
        for who in (BOARD, HOMEROOM, LEAD, "t2@example.com", ADMIN, GUARDIAN, OTHER, STUDENT):
            assert api(who, "get", path).status_code == answers.get(who, 403), (klass, who)
        assert api(BOARD, "put", path, {}).status_code == 405


def test_the_points_of_each_term(two_terms, played, add_session, class_points):
    played("an", on=TODAY - 12 * DAY, title="HK I")
    played("an", on=TODAY - DAY, title="HK II")
    both = played("an", on=TODAY - 12 * DAY, title="both")
    add_session(both, TODAY + DAY)
    titles = {
        term: [a["title"] for a in class_points(term)["An"]["activities"]]
        for term in ("hk1", "hk2")
    }
    assert titles == {"hk1": ["HK I"], "hk2": ["both", "HK II"]}
    both_now = class_points("hk2")["An"]["activities"][0]
    assert (both_now["sessions_present"], both_now["points"]) == (1, 0)  # one is to come


def test_the_points_follow_a_student_to_the_next_class(p, played, change_class, class_points):
    played("an", school_class=p["7A"])
    change_class("an", TODAY)
    assert "An" not in class_points()
    assert class_points(klass="7B", who=BOARD)["An"]["points"] == 5


def test_the_class_of_the_terms_last_day_keeps_its_points(
    two_terms, played, change_class, class_points
):
    played("an", on=TODAY - 12 * DAY)
    change_class("an", TODAY)
    assert class_points("hk1")["An"]["points"] == 5
    assert "An" not in class_points("hk2")


def test_a_term_of_another_year_and_another_schools_class(schools, p, api, admin_b):
    ends_on = p["year"].ends_on
    with school_scope(schools[0].pk):
        year = SchoolYear.objects.create(
            school=schools[0], name="next", starts_on=ends_on + DAY, ends_on=ends_on + 300 * DAY
        )
        term = Term.objects.create(
            school=schools[0],
            school_year=year,
            name="I",
            starts_on=year.starts_on,
            ends_on=year.ends_on,
        )
    path = f"activities/points/?school_class={p['7A'].pk}&term={term.pk}"
    assert refusal(api(BOARD, "get", path)) == {"term": ["not_in_class_year"]}
    with school_scope(schools[1].pk):
        theirs = make_class(schools[1])
    path = f"activities/points/?school_class={theirs.pk}&term={p['hk1'].pk}"
    assert "school_class" in refusal(api(BOARD, "get", path))


def test_the_conduct_sheet_is_as_before(schools, p, api, played, adjust):
    path = f"conduct/?school_class={p['7A'].pk}&term={p['hk1'].pk}"
    before = ok(api(HOMEROOM, "get", path))
    adjust(played("an", "bao", points=10), "an", 10)
    assert ok(api(HOMEROOM, "get", path)) == before
    with school_scope(schools[0].pk):
        assert not ConductRating.objects.exists()


# --- the family's side ----------------------------------------------------------------------------


def test_a_family_sees_the_own_childs_points_only(p, portal, client_of, played, adjust, turn):
    adjust(played("an", "bao"), "an", 2)
    for who in (GUARDIAN, STUDENT):
        [found] = ok(portal(client_of(who), f"children/{p['an'].pk}/activities/"))
        registration = found["registration"]
        assert (registration["sessions_present"], registration["points"]) == (1, 7), who
        classmate = portal(client_of(who), f"children/{p['bao'].pk}/activities/")
        assert classmate.status_code == 404


def test_a_registration_without_a_mark_has_no_points(p, portal, client_of, make_activity, join):
    join(make_activity(points=5), "an")
    [found] = ok(portal(client_of(GUARDIAN), f"children/{p['an'].pk}/activities/"))
    registration = found["registration"]
    assert (registration["sessions_present"], registration["points"]) == (0, 0)


# --- what the reads cost --------------------------------------------------------------------------


def test_the_reads_cost_the_same_queries_for_one_and_for_many(
    p, call, client_of, alice_member, make_activity, join, mark, session_of, path_of
):
    client = client_of(HOMEROOM)
    activity = make_activity(session_on=TODAY - DAY, school_class=p["7A"], points=5)
    paths = (
        path_of(activity),
        f"activities/points/?school_class={p['7A'].pk}&term={p['hk1'].pk}",
    )

    def cost(path):
        with CaptureQueriesContext(connection) as queries:
            ok(call(client, "get", path))
        return len(queries)

    join(activity, "an")
    mark(session_of(activity), "an")
    one = [cost(path) for path in paths]
    join(activity, "bao")
    mark(session_of(activity), "bao")
    more = make_activity(session_on=TODAY - DAY, points=5)
    join(more, "an", "bao")
    mark(session_of(more), "an")
    assert [cost(path) for path in paths] == one
    assert max(one) <= 21  # 13 of them open the request and say who asks
