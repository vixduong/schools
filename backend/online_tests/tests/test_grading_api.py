"""Teachers mark what students answered and correct a wrong key (docs/slices/3-slice-4.md), through
the API as the app role."""

from decimal import Decimal

import pytest

from online_tests.models import Attempt, ItemMark, KeyCorrection
from schools.tests.factories import make_student
from testing import B, enroll

from .conftest import (
    CHOICE,
    KINDS,
    STATEMENTS,
    begin,
    behind,
    item_of,
    over,
    past_deadline,
    pupil_of,
    reopened,
    sit,
    text_document,
)

pytestmark = pytest.mark.usefixtures("as_app_role")

RIGHT = {
    "single_choice": "bbbbbbbb",
    "true_false": dict(zip(STATEMENTS, (True, False, True, False), strict=True)),
    "short_answer": "bimat 1,5",
    "written": "Bài làm",
}


def told(response):
    return response.status_code, response.json()


@pytest.fixture
def sat(world, mates, scope, opened):
    """A test of 7A and 7B, over: `student` (7A) all right, `mate` (7A) and `binh` (7B) option a."""
    test = opened(classes=("7A", "7B"))
    with scope():
        attempts = {
            name: sit(test, world[klass], pupil_of(world, name), given)
            for name, klass, given in (
                ("student", "7A", RIGHT),
                ("mate", "7A", {"single_choice": "aaaaaaaa"}),
                ("binh", "7B", {"single_choice": "aaaaaaaa"}),
            )
        }
    over(test)
    return test, attempts


@pytest.fixture
def results(call):
    """`results(test)`: {student id: (result, questions without a mark)} as a teacher sees it."""

    def read(test, who="chem"):
        classes = call(who, "get", f"tests/{test.pk}/attempts/").json()
        return {
            row["student"]: (row["grading"]["result"], row["grading"]["unmarked"])
            for klass in classes
            for row in klass["students"]
            if row["grading"]
        }

    return read


# --- the answers beside the key -------------------------------------------------------------------


def test_the_teacher_reads_the_answers_beside_the_key(world, scope, call, sat):
    test, attempts = sat
    page = call("chem", "get", f"tests/{test.pk}/attempts/{attempts['student'].pk}/").json()
    items = page.pop("items")
    with scope():
        ids = {kind: item_of(test, kind).pk for kind in KINDS}
        attempt = Attempt.objects.get(pk=attempts["student"].pk)
        pupil = pupil_of(world)
    assert page.pop("submitted_at") is not None
    assert page == {
        "id": attempt.pk,
        "student": pupil.pk,
        "student_name": pupil.full_name,
        "number": 1,
        "result": None,
        "unmarked": 1,
    }
    assert [(i["id"], i["kind"]) for i in items] == [(ids[kind], kind) for kind in KINDS]
    choice, *_, written = items
    mark = choice.pop("mark")
    assert (mark["points"], mark["by_name"], mark["comment"]) == ("0.0500", None, "")
    assert choice == {
        "id": ids["single_choice"],
        "kind": "single_choice",
        "content": text_document("Câu single_choice"),
        "options": KINDS["single_choice"]["options"],
        "points": "0.05",
        "answer": {"option": "bbbbbbbb"},
        "correction": None,
        "solution": text_document("BIMAT lời giải"),
        "given": "bbbbbbbb",
    }
    assert (written["given"], written["mark"]) == ("Bài làm", None)


def test_an_attempt_that_runs_is_not_read_yet(world, scope, opened, call):
    test = opened()
    with scope():
        attempt = begin(test, world["7A"], pupil_of(world))
    page = f"tests/{test.pk}/attempts/{attempt.pk}/"
    assert call("chem", "get", page).status_code == 404
    assert call("chem", "put", f"{page}marks/", {"marks": []}).status_code == 404


# --- marking --------------------------------------------------------------------------------------


def test_a_mark_is_a_new_row_each_time_and_makes_the_result(world, scope, call, sat, mark, results):
    test, attempts = sat
    with scope():
        pupil = pupil_of(world).pk
    assert results(test)[pupil] == (None, 1)
    response = mark(attempts["student"], {"written": "1.25"}, comment="Thiếu ý hai")
    assert response.status_code == 200, response.content
    assert (response.json()["result"], response.json()["unmarked"]) == (7.3, 0)  # 4.80 / 6.55
    given = response.json()["items"][3]["mark"]
    assert (given["points"], given["comment"], given["by_name"]) == (
        "1.2500",
        "Thiếu ý hai",
        "Chem",
    )
    assert results(test)[pupil] == (7.3, 0)
    mark(attempts["student"], {"written": "3"})
    assert results(test)[pupil] == (10.0, 0)
    with scope():
        rows = ItemMark.objects.filter(attempt=attempts["student"], by__isnull=False)
        assert [str(p) for p in rows.order_by("pk").values_list("points", flat=True)] == [
            "1.2500",
            "3.0000",
        ]


def test_what_did_not_change_is_no_new_row(scope, call, sat, mark):
    _, attempts = sat
    mark(attempts["student"], {"written": "1"}, comment="Tốt")
    # The page sends every question back; the app's marks stay the app's.
    everything = {"written": "1"}
    assert mark(attempts["student"], everything, comment="Tốt").status_code == 200
    assert mark(attempts["student"], {"single_choice": "0.05"}).status_code == 200
    with scope():
        assert ItemMark.objects.filter(by__isnull=False).count() == 1


def test_a_mark_that_does_not_fit_refuses_them_all(scope, call, sat, mark):
    test, attempts = sat
    with scope():
        ids = {kind: item_of(test, kind).pk for kind in KINDS}
    refused = mark(attempts["student"], {"written": "3.01", "short_answer": "1", "true_false": "2"})
    assert told(refused) == (
        400,
        {
            "marks": [
                {"item": ids["written"], "code": "too_many_points", "current": None},
                {
                    "item": ids["short_answer"],
                    "code": "comment_required",
                    "current": refused.json()["marks"][1]["current"],
                },
            ]
        },
    )
    path = f"tests/{test.pk}/attempts/{attempts['student'].pk}/marks/"
    row = {"item": ids["written"], "points": "1", "comment": "", "expected": None}
    for bad in ({"points": "1.005"}, {"points": "-1"}, {"points": "x"}, {"comment": "x" * 1001}):
        assert call("chem", "put", path, {"marks": [{**row, **bad}]}).status_code == 400, bad
    twice = call("chem", "put", path, {"marks": [row, row]})
    assert told(twice) == (400, {"marks": ["duplicate"]})
    other = call("chem", "put", path, {"marks": [{**row, "item": 999_999}]})
    assert told(other) == (400, {"marks": ["item_not_found"]})
    with scope():
        assert not ItemMark.objects.filter(by__isnull=False).exists()


def test_a_mark_over_one_the_teacher_did_not_see_is_refused(scope, sat, mark, call):
    test, attempts = sat
    mark(attempts["student"], {"written": "2"})
    refused = mark(attempts["student"], {"written": "1"}, expected=None)
    ((error,),) = [refused.json()["marks"]]
    assert (error["code"], error["current"]["points"]) == ("changed_meanwhile", "2.0000")


def test_two_teachers_marking_at_once_the_second_is_told(
    world, scope, sat, mark, client_of, call, app_conn, lock_wait
):
    test, attempts = sat
    with scope():
        item = item_of(test, "written").pk
    client_of("chem")
    sql = """WITH held AS MATERIALIZED (
               SELECT id FROM online_tests_onlinetest WHERE id = %s FOR NO KEY UPDATE)
        INSERT INTO online_tests_itemmark (school_id, attempt_id, item_id, points, by_id, comment)
        SELECT %s, %s, %s, 2, %s, '' FROM held"""
    params = [test.pk, world["school"].pk, attempts["student"].pk, item, world["chem"].pk]
    body = {"marks": [{"item": item, "points": "1", "comment": "", "expected": None}]}
    path = f"tests/{test.pk}/attempts/{attempts['student'].pk}/marks/"
    response = behind(
        app_conn, lock_wait, world["school"], sql, params, lambda: call("chem", "put", path, body)
    )
    assert response.status_code == 400
    assert response.json()["marks"][0]["code"] == "changed_meanwhile"


def test_the_best_attempt_counts_unless_one_that_waits_could_be_better(
    world, scope, opened, results, mark
):
    test = opened(attempts=3, kinds=("true_false", "written"))  # 2 and 3 points
    with scope():
        pupil = pupil_of(world)
        some = {"true_false": {STATEMENTS[0]: True}}  # one of four: 0.2 points
        good = sit(test, world["7A"], pupil, {"true_false": RIGHT["true_false"]})
        poor = sit(test, world["7A"], pupil, some)
    over(test)
    assert results(test)[pupil.pk] == (None, 2)
    mark(good, {"written": "1.1"})  # 3.1, and the other could reach 3.2
    assert results(test)[pupil.pk] == (None, 1)
    mark(good, {"written": "1.2"})  # 3.2: as good at best
    assert results(test)[pupil.pk] == (6.4, 1)
    mark(poor, {"written": "3"})
    assert results(test)[pupil.pk] == (6.4, 0)


# --- one question across a class ------------------------------------------------------------------


def test_one_written_question_across_the_class(world, scope, call, sat, mark):
    test, attempts = sat
    mark(attempts["mate"], {"written": "0.5"}, comment="Để trống")
    with scope():
        item, other = item_of(test, "written"), item_of(test, "short_answer")
        names = {n: pupil_of(world, n) for n in ("student", "mate")}
    query = {"item": item.pk, "school_class": world["7A"].pk}
    page = call("chem", "get", f"tests/{test.pk}/marking/", **query).json()
    assert page["item"]["content"] == text_document("Câu written")
    assert page["item"]["solution"] == text_document("BIMAT lời giải")
    rows = {row["student"]: row for row in page["answers"]}
    assert rows.keys() == {pupil.pk for pupil in names.values()}
    mine = rows[names["student"].pk]
    assert (mine["student_name"], mine["given"], mine["mark"]) == (
        names["student"].full_name,
        "Bài làm",
        None,
    )
    assert rows[names["mate"].pk]["mark"]["points"] == "0.5000"
    hidden = call("chem", "get", f"tests/{test.pk}/marking/", **query, hide_names=1)
    assert {(r["student"], r["student_name"]) for r in hidden.json()["answers"]} == {(None, None)}
    for pupil in names.values():
        assert pupil.full_name not in hidden.content.decode()
    # Nor does the reply to a mark given from that page say whose answer it was.
    marks = f"tests/{test.pk}/attempts/{attempts['student'].pk}/marks/"
    body = {"marks": [{"item": item.pk, "points": "2", "comment": "", "expected": None}]}
    reply = call("chem", "put", f"{marks}?hide_names=1", body)
    assert (reply.json()["student"], reply.json()["student_name"]) == (None, None)
    assert names["student"].full_name not in reply.content.decode()
    named = call("chem", "put", marks, body).json()
    assert named["student_name"] == names["student"].full_name
    for wrong, code in (({"item": other.pk}, 404), ({"school_class": 999_999}, 404)):
        response = call("chem", "get", f"tests/{test.pk}/marking/", **{**query, **wrong})
        assert response.status_code == code
    assert call("chem", "get", f"tests/{test.pk}/marking/").status_code == 400


# --- who ------------------------------------------------------------------------------------------


def test_each_class_is_marked_by_who_teaches_the_subject_there_today(
    world, scope, call, sat, mark, results
):
    """`chem` wrote the test and teaches both classes; `chem2` teaches 7B."""
    test, attempts = sat
    with scope():
        item, binh = item_of(test, "written").pk, pupil_of(world, "binh").pk
    assert results(test, "chem2").keys() == {binh}
    assert mark(attempts["binh"], {"written": "1"}, who="chem2").status_code == 200
    theirs = f"tests/{test.pk}/attempts/{attempts['student'].pk}/"
    in_7a = {"item": item, "school_class": world["7A"].pk}
    for who, code in (
        ("chem2", 403),
        ("board", 403),
        ("gl_science", 403),
        ("homeroom", 404),
        ("maths", 404),
        ("admin", 404),
        ("student", 404),
    ):
        assert call(who, "get", theirs).status_code == code, who
        assert call(who, "put", f"{theirs}marks/", {"marks": []}).status_code == code, who
        assert call(who, "get", f"tests/{test.pk}/marking/", **in_7a).status_code == code, who
    assert call("chem", "get", theirs, host=B).status_code == 404
    for who in ("board", "gl_science"):  # they see who sat it, as before, and no result
        assert results(test, who) == {}


def test_an_attempt_of_another_test_is_not_found(world, scope, opened, call, sat):
    _, attempts = sat
    other = opened()
    path = f"tests/{other.pk}/attempts/{attempts['student'].pk}/"
    assert call("chem", "get", path).status_code == 404


# --- a wrong key ----------------------------------------------------------------------------------


@pytest.fixture
def correct(scope, call):
    def post(test, kind, answer, who="chem", expected=None, reason="Đáp án sai", **query):
        with scope():
            pk = item_of(test, kind).pk
        body = {"answer": answer, "reason": reason, "expected": expected}
        return call(who, "post", f"items/{pk}/correct-key/", body, **query)

    return post


def choice_marks(attempts):
    """{who: (points, by a person?)} of the latest mark of the choice."""
    found = {}
    for name, attempt in attempts.items():
        rows = ItemMark.objects.filter(
            attempt=attempt, item__question_version__kind="single_choice"
        )
        row = rows.latest("pk")
        found[name] = (row.points, row.by_id is not None)
    return found


def test_a_corrected_key_marks_every_attempt_again_but_not_over_a_person(
    world, scope, call, sat, mark, correct
):
    test, attempts = sat
    mark(attempts["binh"], {"single_choice": "0.02"}, comment="Cho một phần")
    response = correct(test, "single_choice", {"option": "aaaaaaaa"})
    assert response.status_code == 200, response.content
    assert (response.json()["changed"], response.json()["person_differs"]) == (2, 1)
    with scope():
        point = Decimal("0.05")
        assert choice_marks(attempts) == {
            "student": (0, False),
            "mate": (point, False),
            "binh": (Decimal("0.02"), True),
        }
        correction = KeyCorrection.objects.get()
        assert (correction.by_id, correction.reason) == (world["chem"].pk, "Đáp án sai")
        kept = {i.kind: i.answer for i in [item_of(test, "single_choice").question_version]}
        assert kept == {"single_choice": {"option": "bbbbbbbb"}}  # the question's own stays
    # Where staff read a key, it is the one in force.
    page = call("chem", "get", f"tests/{test.pk}/attempts/{attempts['mate'].pk}/").json()
    assert page["items"][0]["answer"] == {"option": "aaaaaaaa"}
    assert page["items"][0]["correction"] == response.json()["correction"]
    detail = call("chem", "get", f"tests/{test.pk}/").json()
    assert detail["items"][0]["answer"] == {"option": "aaaaaaaa"}
    # Back again: only from the correction that was seen.
    stale = correct(test, "single_choice", {"option": "bbbbbbbb"})
    assert told(stale) == (400, {"expected": ["changed_meanwhile"]})
    seen = response.json()["correction"]
    back = correct(test, "single_choice", {"option": "bbbbbbbb"}, expected=seen)
    assert back.json()["changed"] == 2
    with scope():
        assert choice_marks(attempts)["student"] == (point, False)


def test_a_comment_alone_holds_the_mark_and_the_correction_says_so(scope, sat, mark, correct):
    """A mark with a comment is a person's, though its points are the app's: it stays, and the
    author hears how many stay with other points than the corrected key gives."""
    test, attempts = sat
    mark(attempts["mate"], {"single_choice": "0"}, comment="Xem lại bài 3")
    done = correct(test, "single_choice", {"option": "aaaaaaaa"}).json()
    assert (done["changed"], done["person_differs"]) == (2, 1)
    with scope():
        assert choice_marks(attempts)["mate"] == (0, True)
    back = correct(
        test, "single_choice", {"option": "bbbbbbbb"}, expected=done["correction"]
    ).json()
    assert back["person_differs"] == 0


def test_other_kinds_of_key_mark_again_too(scope, sat, correct):
    test, attempts = sat
    truth = dict(zip(STATEMENTS, (True, False, True, True), strict=True))
    assert correct(test, "true_false", {"statements": truth}).status_code == 200
    body = {"accepted": [" 2 "], "match_case": False}
    assert correct(test, "short_answer", body).status_code == 200
    with scope():
        marks = ItemMark.objects.filter(attempt=attempts["student"]).order_by("pk")
        latest = {m.item.question_version.kind: m.points for m in marks}
        assert (latest["true_false"], latest["short_answer"]) == (1, 0)


def test_an_attempt_that_ends_later_is_marked_by_the_corrected_key(
    world, scope, opened, call, start, put, submit, correct
):
    test = opened()
    attempt = start(test)
    put(attempt, {"single_choice": "aaaaaaaa"})
    assert correct(test, "single_choice", {"option": "aaaaaaaa"}).json()["changed"] == 0
    submit(attempt, unanswered_ok=True)
    with scope():
        rows = ItemMark.objects.filter(attempt=attempt["id"], item=attempt["items"][0]["id"])
        assert rows.get().points == Decimal("0.05")


def test_a_key_is_corrected_by_the_author_with_a_reason_that_fits(
    world, scope, opened, sat, correct
):
    test, _ = sat
    right = {"option": "aaaaaaaa"}
    for who, code in (("chem2", 403), ("board", 403), ("maths", 404), ("student", 404)):
        assert correct(test, "single_choice", right, who=who).status_code == code, who
    assert correct(test, "single_choice", right, host=B).status_code == 404
    for kind, answer in (
        ("single_choice", {"option": "eeeeeeee"}),
        ("single_choice", {}),
        ("true_false", {"statements": {STATEMENTS[0]: True}}),
        ("short_answer", {"accepted": [], "match_case": False}),
        ("written", {}),
    ):
        assert told(correct(test, kind, answer)) == (400, {"answer": ["does_not_fit"]}), kind
    assert correct(test, "single_choice", right, reason=" ").json().keys() == {"reason"}
    draft = opened(status="draft")
    assert told(correct(draft, "single_choice", right)) == (400, {"status": ["wrong_state"]})
    with scope():
        assert not KeyCorrection.objects.exists()


def test_a_correction_behind_an_ending_marks_that_attempt_too(
    world, scope, opened, client_of, call, start, put, app_conn, lock_wait
):
    """The attempt is being ended by the old key: the correction waits and marks it again."""
    test = opened()
    attempt = start(test)
    put(attempt, {"single_choice": "aaaaaaaa"})
    item = attempt["items"][0]["id"]
    client_of("chem")
    sql = """WITH ended AS MATERIALIZED (SELECT attempt_end(ARRAY[%s]::bigint[], 'student') AS id)
        SELECT id FROM ended"""
    then = """INSERT INTO online_tests_itemmark (school_id, attempt_id, item_id, points, comment)
        VALUES (%s, %s, %s, 0, '')"""
    body = {"answer": {"option": "aaaaaaaa"}, "reason": "Sai", "expected": None}
    response = behind(
        app_conn,
        lock_wait,
        world["school"],
        sql,
        [attempt["id"]],
        lambda: call("chem", "post", f"items/{item}/correct-key/", body),
        then=(then, [world["school"].pk, attempt["id"], item]),
    )
    assert response.json()["changed"] == 1
    with scope():
        rows = ItemMark.objects.filter(attempt=attempt["id"], item=item).order_by("pk")
        assert [row.points for row in rows] == [0, Decimal("0.05")]


def test_an_ending_behind_a_correction_marks_by_the_new_key(
    world, scope, opened, client_of, call, start, put, app_conn, lock_wait
):
    test = opened()
    attempt = start(test)
    put(attempt, {"single_choice": "aaaaaaaa"})
    item = attempt["items"][0]["id"]
    held = """SELECT 1 FROM online_tests_onlinetest t
        JOIN online_tests_attempt a ON a.test_id = t.id WHERE a.id = %s FOR NO KEY UPDATE"""
    then = """INSERT INTO online_tests_keycorrection (school_id, item_id, answer, reason, by_id)
        VALUES (%s, %s, '{"option": "aaaaaaaa"}', 'Sai', %s)"""
    response = behind(
        app_conn,
        lock_wait,
        world["school"],
        held,
        [attempt["id"]],
        lambda: call(
            "student", "post", f"my-attempts/{attempt['id']}/submit/", {"unanswered_ok": True}
        ),
        then=(then, [world["school"].pk, item, world["chem"].pk]),
    )
    assert response.json()["status"] == "submitted"
    with scope():
        rows = ItemMark.objects.filter(attempt=attempt["id"], item=item)
        assert rows.get().points == Decimal("0.05")


def test_a_start_that_ends_an_older_attempt_never_deadlocks_with_a_correction(
    world, scope, opened, client_of, call, start, app_conn, lock_wait
):
    """Both take the test first and then its attempts."""
    test = opened(attempts=2)
    attempt = start(test)
    with scope():
        row = Attempt.objects.get(pk=attempt["id"])
    past_deadline(row, 11)
    held = "SELECT 1 FROM online_tests_onlinetest WHERE id = %s FOR NO KEY UPDATE"
    then = "SELECT 1 FROM online_tests_attempt WHERE test_id = %s FOR NO KEY UPDATE"
    response = behind(
        app_conn,
        lock_wait,
        world["school"],
        held,
        [test.pk],
        lambda: call("student", "post", f"my-tests/{test.pk}/attempts/"),
        then=(then, [test.pk]),
    )
    assert (response.status_code, response.json()["number"]) == (201, 2)


# --- the load -------------------------------------------------------------------------------------


def test_a_class_of_45_takes_no_more_queries_than_one_of_three(
    world, scope, opened, call, queries_of, mark
):
    """The class page, one question across the class, an attempt, and a corrected key."""
    test = opened()
    with scope():
        first = sit(test, world["7A"], pupil_of(world), RIGHT)
        items = {kind: item_of(test, kind).pk for kind in KINDS}
    over(test)
    query = {"item": items["written"], "school_class": world["7A"].pk}
    option = iter(CHOICE * 3)

    def requests():
        with scope():
            seen = KeyCorrection.objects.order_by("pk").values_list("pk", flat=True).last()
        body = {"answer": {"option": next(option)}, "reason": "Sai", "expected": seen}
        return [
            queries_of("chem", "get", f"tests/{test.pk}/attempts/"),
            queries_of("chem", "get", f"tests/{test.pk}/marking/", **query),
            queries_of("chem", "get", f"tests/{test.pk}/attempts/{first.pk}/"),
            queries_of("chem", "post", f"items/{items['single_choice']}/correct-key/", body),
        ]

    def more(many, name):
        reopened(test)
        with scope():
            for number in range(many):
                pupil = make_student(world["school"], f"{name} {number}")
                enroll(world["school"], pupil, world["7A"])
                sit(test, world["7A"], pupil, {**RIGHT, "single_choice": CHOICE[number % 4]})
        over(test)

    more(4, "Ít")  # one of each option: every correction marks some again
    requests()
    few = requests()
    more(40, "Nhiều")
    assert requests() == few
