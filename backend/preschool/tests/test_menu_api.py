"""The School's menu of a week, for the principal board, the teachers and the families
(docs/slices/6-slice-6.md)."""

from datetime import timedelta

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext
from drf_spectacular.generators import SchemaGenerator
from jsonschema import validate

from grades.tests.conftest import behind
from preschool.models import HealthCondition
from schools.models import Enrollment
from schools.tests.factories import make_student, make_subject
from tenancy.rls import school_scope
from testing import A, B, enroll, make_account, member, sign_in
from timetable.tests.test_timetable import teach, teacher

from .conftest import AUNT, DAY, MOTHER, OTHER, TODAY, guardian_of

CO1, BOARD = "co1@example.com", "board@example.com"
MONDAY = TODAY - timedelta(days=TODAY.weekday())
SUNDAY = MONDAY + 6 * DAY


def ok(response, status=200):
    assert response.status_code == status, response.content
    return response.json()


def meal(text, on=MONDAY, kind="lunch"):
    return {"on": str(on), "meal": kind, "text": text}


def over(seen, sent):
    return {**sent, "expected": seen}


@pytest.fixture
def staff_menu(ask):
    """`staff_menu(client)` reads a week, with `meals` it saves them, over nothing seen unless they
    say otherwise."""

    def call(client, meals=None, week=TODAY, host=A):
        body = None if meals is None else {"meals": [{"expected": "", **one} for one in meals]}
        return ask(client, f"preschool/menu/?week={week}", body, "put", host)

    return call


@pytest.fixture
def family_menu(ask, n):
    def call(client, student="bong", query="", host=A):
        return ask(client, f"portal/children/{n[student].pk}/menu/{query}", host=host)

    return call


def test_the_board_writes_a_week_and_staff_and_families_read_it(n, staff_menu, family_menu):
    board, co1, mother = (sign_in(A, who) for who in (BOARD, CO1, MOTHER))
    week = {"from_on": str(MONDAY), "to_on": str(SUNDAY)}
    assert ok(staff_menu(board)) == {**week, "can_write": True, "meals": []}
    given = [meal("Bánh mì", SUNDAY, "breakfast"), meal("Chè", kind="snack"), meal("Canh chua")]
    shown = [meal("Canh chua"), meal("Chè", kind="snack"), meal("Bánh mì", SUNDAY, "breakfast")]
    assert ok(staff_menu(board, given)) == {**week, "can_write": True, "meals": shown}
    assert ok(staff_menu(co1)) == {**week, "can_write": False, "meals": shown}
    assert ok(family_menu(mother)) == {**week, "meals": shown}
    # The next week is another one.
    after = MONDAY + 7 * DAY
    ok(staff_menu(board, [meal("Phở", after)], after))
    assert ok(family_menu(mother)) == {**week, "meals": shown}
    assert ok(family_menu(mother, query=f"?week={after + 3 * DAY}"))["meals"] == [
        meal("Phở", after)
    ]


def test_a_save_changes_the_meals_it_names_and_a_blank_one_is_gone(n, staff_menu, family_menu):
    board, mother = sign_in(A, BOARD), sign_in(A, MOTHER)
    ok(staff_menu(board, [meal("Canh chua"), meal("Chè", kind="snack")]))
    ok(staff_menu(board, [over("Canh chua", meal("Canh cua"))]))
    assert ok(staff_menu(board))["meals"] == [meal("Canh cua"), meal("Chè", kind="snack")]
    ok(staff_menu(board, [over("Chè", meal("  ", kind="snack"))]))
    assert ok(staff_menu(board))["meals"] == [meal("Canh cua")]
    assert ok(family_menu(mother))["meals"] == [meal("Canh cua")]


CHANGED = {"expected": ["changed_meanwhile"]}


def test_a_meal_changed_since_it_was_seen_is_named_and_nothing_is_saved(n, staff_menu):
    board = sign_in(A, BOARD)
    ok(staff_menu(board, [meal("Canh chua"), meal("Chè", kind="snack")]))
    stands = [meal("Canh chua"), meal("Chè", kind="snack")]
    fresh = meal("Phở", kind="breakfast")
    for stale in ([meal("Canh cua")], [over("Canh bí", meal("Canh cua"))], [meal("")]):
        refused = staff_menu(board, [over("Chè", meal("Sữa", kind="snack")), fresh, *stale])
        assert (refused.status_code, refused.json()) == (400, {"meals": {"2": CHANGED}})
        assert ok(staff_menu(board))["meals"] == stands
    # Both want the same: nothing of anybody's is lost.
    assert ok(staff_menu(board, [meal("Canh chua"), fresh]))["meals"] == [fresh, *stands]
    # One taken away meanwhile is changed too.
    ok(staff_menu(board, [over("Chè", meal("", kind="snack"))]))
    refused = staff_menu(board, [over("Chè", meal("Sữa", kind="snack"))])
    assert (refused.status_code, refused.json()) == (400, {"meals": {"0": CHANGED}})


def test_a_week_that_does_not_fit_saves_nothing(n, staff_menu):
    board = sign_in(A, BOARD)
    good = meal("Canh chua")
    for bad, field in (
        ([good, meal("x", MONDAY - DAY)], {"meals": ["outside_week"]}),
        ([good, meal("x", SUNDAY + DAY)], {"meals": ["outside_week"]}),
        ([good, good], {"meals": ["meal_twice"]}),
    ):
        refused = staff_menu(board, bad)
        assert (refused.status_code, refused.json()) == (400, field)
    for bad, errors in (
        (meal("x" * 501), {"text": ["Ensure this field has no more than 500 characters."]}),
        (meal("x", kind="dinner"), {"meal": ['"dinner" is not a valid choice.']}),
        ({"on": str(MONDAY), "meal": "lunch"}, {"text": ["This field is required."]}),
        (over(None, meal("x", kind="snack")), {"expected": ["This field may not be null."]}),
    ):
        refused = staff_menu(board, [good, bad])
        assert (refused.status_code, refused.json()) == (400, {"meals": {"1": errors}})
    for week in ("nope", "9999-12-31"):
        for refused in (staff_menu(board, week=week), staff_menu(board, [], week=week)):
            assert (refused.status_code, list(refused.json())) == (400, ["week"])
    assert ok(staff_menu(board))["meals"] == []
    assert ok(staff_menu(board, [meal("x" * 500)]))["meals"] == [meal("x" * 500)]


def test_the_declared_refusal_holds_each_that_is_answered(n, staff_menu):
    board, good = sign_in(A, BOARD), meal("Canh chua")
    schema = SchemaGenerator().get_schema(public=True)["components"]["schemas"]["MenuRefused"]
    for refused in (
        staff_menu(board, week="nope"),
        staff_menu(board, [good, good]),
        staff_menu(board, [good, meal("x" * 501)]),
        staff_menu(board, [over("Canh bí", good)]),
    ):
        assert refused.status_code == 400
        validate(refused.json(), schema)


def test_two_saves_at_once_take_turns_and_the_second_is_told(
    schools, n, staff_menu, app_conn, lock_wait
):
    """The other save has the first meal and goes on to the second; this one names them the other
    way round, and holds neither while it waits."""
    insert = """INSERT INTO preschool_menu (school_id, "on", meal, text, by_id, at)
      VALUES (%s, %s, %s, 'Của người kia', %s, now())"""
    a, by, board = schools[0], n["co1"].pk, sign_in(A, BOARD)
    breakfast, lunch = meal("Xôi", kind="breakfast"), meal("Canh chua")
    response = behind(
        app_conn,
        lock_wait,
        a,
        insert,
        [a.pk, MONDAY, "breakfast", by],
        lambda: staff_menu(board, [lunch, breakfast]),
        then=(insert, [a.pk, MONDAY, "lunch", by]),
    )
    assert (response.status_code, response.json()) == (
        400,
        {"meals": {"0": CHANGED, "1": CHANGED}},
    )
    theirs = "Của người kia"
    assert ok(staff_menu(board))["meals"] == [
        meal(theirs, kind="breakfast"),
        meal(theirs),
    ]


def test_a_save_that_waited_behind_a_change_of_a_meal_is_told(
    schools, n, staff_menu, app_conn, lock_wait
):
    a, board = schools[0], sign_in(A, BOARD)
    ok(staff_menu(board, [meal("Canh chua")]))
    response = behind(
        app_conn,
        lock_wait,
        a,
        "UPDATE preschool_menu SET text = 'Của người kia' WHERE school_id = %s",
        [a.pk],
        lambda: staff_menu(board, [over("Canh chua", meal("Canh cua")), meal("Chè", kind="snack")]),
    )
    assert (response.status_code, response.json()) == (400, {"meals": {"0": CHANGED}})
    assert ok(staff_menu(board))["meals"] == [meal("Của người kia")]


def test_who_writes_and_reads_the_menu(schools, n, staff_menu, admin_a):
    a = schools[0]
    music = teacher(a, "music@example.com")
    with school_scope(a.pk):
        teach(a, music, make_subject(a, "MUSIC"), n["7A"])
    ok(staff_menu(sign_in(A, BOARD), [meal("Canh chua")]))
    assert staff_menu(sign_in(A, CO1), [meal("x")]).status_code == 403
    # alice leads 7A: only a Preschool class's teachers read it.
    for who in ("alice@example.com", "music@example.com", "admin-a@example.com", MOTHER):
        client = sign_in(A, who)
        for response in (staff_menu(client), staff_menu(client, [meal("x")])):
            assert response.status_code == 403, who
            assert "Canh" not in response.content.decode()


def test_a_family_reads_it_while_a_child_is_in_the_preschool(schools, n, staff_menu, family_menu):
    a = schools[0]
    guardian_of(a, AUNT, "Cô của Bông", n["bong"], valid_to=TODAY - DAY)
    guardian_of(a, OTHER, "Mẹ của Cún", n["cun"])
    ok(staff_menu(sign_in(A, BOARD), [meal("Canh chua")]))
    with school_scope(a.pk):
        n["lan"] = make_student(a, "Lan")
        enroll(a, n["lan"], n["7A"])
    guardian_of(a, "0912000009", "Mẹ của Lan", n["lan"])
    mother, of_lan = sign_in(A, MOTHER), sign_in(A, "0912000009")
    assert ok(family_menu(mother))["meals"]
    assert family_menu(of_lan, "lan").status_code == 404  # a secondary child has none
    for client in (of_lan, sign_in(A, AUNT), sign_in(A, OTHER), sign_in(A, CO1)):
        assert family_menu(client).status_code == 404
    with school_scope(a.pk):
        Enrollment.objects.filter(student=n["bong"]).update(
            valid_to=TODAY - DAY, reason_ended=Enrollment.ReasonEnded.TRANSFER_OUT
        )
    assert family_menu(mother).status_code == 404


def test_another_schools_menu_is_never_read(schools, n, staff_menu, family_menu):
    b = schools[1]
    member(b, make_account("board-b@example.com"), "principal_board")
    other, board = sign_in(B, "board-b@example.com"), sign_in(A, BOARD)
    ok(staff_menu(board, [meal("Canh của A")]))
    assert ok(staff_menu(other, host=B))["meals"] == []
    ok(staff_menu(other, [meal("Canh của B")], host=B))
    assert ok(staff_menu(other, host=B))["meals"] == [meal("Canh của B")]
    assert ok(staff_menu(board))["meals"] == [meal("Canh của A")]
    assert ok(family_menu(sign_in(A, MOTHER)))["meals"] == [meal("Canh của A")]


def test_a_menu_says_nothing_of_an_allergy_it_names(schools, n, staff_menu, family_menu):
    """Matched, it would be trusted to have caught them all."""
    board, co1, mother = (sign_in(A, who) for who in (BOARD, CO1, MOTHER))
    ok(staff_menu(board, [meal("Trứng rán")]))
    before = [ok(staff_menu(board)), ok(staff_menu(co1)), ok(family_menu(mother))]
    with school_scope(schools[0].pk):
        HealthCondition.objects.create(
            school=schools[0],
            student=n["bong"],
            kind="allergy",
            what="Trứng",
            from_on=TODAY,
            by=n["co1"],
            accepted_by=n["co1"],
        )
    assert [ok(staff_menu(board)), ok(staff_menu(co1)), ok(family_menu(mother))] == before


def test_the_query_count_does_not_grow_with_the_meals(n, staff_menu, family_menu):
    board, mother = sign_in(A, BOARD), sign_in(A, MOTHER)

    def counts(meals):
        found = []
        for request in (lambda: staff_menu(board, meals), lambda: family_menu(mother)):
            with CaptureQueriesContext(connection) as queries:
                ok(request())
            found.append(len(queries))
        return found

    week = [
        meal("x", MONDAY + day * DAY, kind)
        for day in range(7)
        for kind in ("breakfast", "lunch", "snack")
    ]
    assert counts(week[:1]) == counts(week)
