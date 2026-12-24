"""Released results go into a column of the gradebook as its teacher's own save
(docs/slices/3-slice-4.md): none wrong, none over another silently, none where the
gradebook takes none. As the app role."""

from decimal import Decimal

import pytest
from django.db import connection

from audit.models import AuditEvent
from grades.models import CarriedResult, GradebookColumn, ScoreEntry, SemesterLockStep
from online_tests.models import ItemMark, ScorePush, ScorePushRow
from schools.models import Enrollment
from schools.tests.factories import make_student
from testing import A, B, enroll, owner_role

from .conftest import DAY, TODAY, as_if, behind, over, pupil_of, reopened, sit

pytestmark = pytest.mark.usefixtures("as_app_role")


SEEN = ("student", "entry", "result")
RESULTS = {"student": 7.5, "mate": 3.3, "absent": None}


def told(response):
    return response.status_code, response.json()


def empty(ready):
    """What the page showed while no cell held anything."""
    return [
        {"student": ready["pupils"][name].pk, "entry": None, "result": result}
        for name, result in RESULTS.items()
    ]


def without_rules(scope, model, **fields):
    """A row its table's triggers would refuse here."""
    triggers = f"ALTER TABLE {model._meta.db_table} {{}} TRIGGER USER"
    with owner_role():
        with scope(), connection.cursor() as cursor:
            cursor.execute(triggers.format("DISABLE"))
        with scope():
            model.objects.create(**fields)
        with scope(), connection.cursor() as cursor:
            cursor.execute(triggers.format("ENABLE"))


@pytest.fixture
def ready(world, mates, scope, opened, mark, release, chem_book):
    """A test of 3 points, released to 7A: `student` 2.25 (7.5), `mate` 1 (3.3), `absent` did not
    sit it; and the columns of 7A's gradebook."""
    test = opened(kinds=("written",))
    with scope():
        absent = make_student(world["school"], "Vang")
        enroll(world["school"], absent, world["7A"])
        attempts = {
            name: sit(test, world["7A"], pupil_of(world, name), {"written": "Bài"})
            for name in ("student", "mate")
        }
        pupils = {"absent": absent, **{n: pupil_of(world, n) for n in ("student", "mate")}}
    over(test)
    mark(attempts["student"], {"written": "2.25"})
    mark(attempts["mate"], {"written": "1"})
    assert release(test).status_code == 200
    return {"test": test, "attempts": attempts, "pupils": pupils, "columns": chem_book()}


@pytest.fixture
def preview(world, call, ready):
    """`preview()`: {who: (result, value, outcome)} for regular column 1."""

    def get(column=("regular", 1), who="chem", klass="7A", raw=False, columns=None, **query):
        pk = (columns or ready["columns"])[column].pk
        path = f"tests/{ready['test'].pk}/classes/{world[klass].pk}/push/"
        response = call(who, "get", path, column=pk, **query)
        if raw:
            return response
        assert response.status_code == 200, response.content
        names = {pupil.pk: name for name, pupil in ready["pupils"].items()}
        return {
            names[row["student"]]: (row["result"], row["value"], row["outcome"])
            for row in response.json()["students"]
        }

    return get


@pytest.fixture
def push(world, call, ready):
    """`push(replace=["mate"])`: with what the preview shows, unless `expected` is given."""

    def post(column=("regular", 1), who="chem", replace=(), expected=None, klass="7A", **fields):
        column = ready["columns"][column] if isinstance(column, tuple) else column
        path = f"tests/{ready['test'].pk}/classes/{world[klass].pk}/push/"
        if expected is None:
            rows = call("chem", "get", path, column=column.pk).json()["students"]
            expected = [{key: row[key] for key in SEEN} for row in rows]
        body = {
            "gradebook": column.gradebook_id,
            "column": column.pk,
            "expected": expected,
            "replace": [ready["pupils"][name].pk for name in replace],
            **fields,
        }
        return call(who, "post", path, body)

    return post


@pytest.fixture
def cells(scope, ready):
    """{who: every value entered in regular column 1, in order}."""

    def read(column=("regular", 1)):
        with scope():
            rows = ScoreEntry.objects.filter(column=ready["columns"][column]).order_by("pk")
            rows = list(rows.values_list("student_id", "value"))
        return {
            name: [None if v is None else str(v) for pk, v in rows if pk == pupil.pk]
            for name, pupil in ready["pupils"].items()
            if any(pk == pupil.pk for pk, _ in rows)
        }

    return read


@pytest.fixture
def type_in(world, ready, client_of):
    """A teacher types into regular column 1 of the grid."""

    def put(name, value, who="chem"):
        column = ready["columns"]["regular", 1]
        book = f"/api/setup/gradebooks/{column.gradebook_id}/"
        client = client_of(who)
        pk = ready["pupils"][name].pk
        rows = client.get(book, HTTP_HOST=A).json()["students"]
        (row,) = (row for row in rows if row["id"] == pk)
        entry = next((c["entry"] for c in row["cells"] if c["column"] == column.pk), None)
        cell = {"column": column.pk, "student": pk, "value": value, "expected": entry}
        response = client.put(
            f"{book}cells/", {"cells": [cell]}, content_type="application/json", HTTP_HOST=A
        )
        assert response.status_code == 200, response.content

    return put


# --- the slice's "done when" ----------------------------------------------------------------------


def test_a_pushed_column_holds_the_results_as_the_teachers_own_entries(
    world, scope, ready, preview, push, cells, call
):
    assert preview() == {
        "student": (7.5, None, "write"),
        "mate": (3.3, None, "write"),
        "absent": (None, None, "no_result"),
    }
    response = push()
    assert response.status_code == 200, response.content
    assert cells() == {"student": ["7.5"], "mate": ["3.3"]}
    with scope():
        assert {e.entered_by_id for e in ScoreEntry.objects.all()} == {world["chem"].pk}
        done = ScorePush.objects.get()
        assert (done.by_id, done.column_id) == (world["chem"].pk, ready["columns"]["regular", 1].pk)
        rows = {r.student_id: (r.result, r.entry.value) for r in ScorePushRow.objects.all()}
        assert rows == {
            ready["pupils"]["student"].pk: (Decimal("7.5"), Decimal("7.5")),
            ready["pupils"]["mate"].pk: (Decimal("3.3"), Decimal("3.3")),
        }
        # Showing the column stays the gradebook's own step.
        assert not GradebookColumn.objects.filter(released_at__isnull=False).exists()
        events = AuditEvent.objects.filter(target_table="online_tests_scorepush")
        assert [e.action for e in events] == ["insert"]
    (klass,) = call("chem", "get", f"tests/{ready['test'].pk}/attempts/").json()
    (told_,) = klass["grading"]["pushes"]
    assert told_.pop("at") is not None
    assert told_ == {
        "column": ready["columns"]["regular", 1].pk,
        "kind": "regular",
        "index": 1,
        "by_name": "Chem",
        "changed": [],
    }


def test_a_second_push_writes_nothing_again_and_nothing_over_an_edited_cell(
    ready, preview, push, cells, type_in
):
    push()
    assert push().status_code == 200
    assert cells() == {"student": ["7.5"], "mate": ["3.3"]}
    type_in("mate", 5)
    assert preview()["mate"] == (3.3, 5.0, "differs")
    left = push()
    assert left.status_code == 200
    rows = {row["student"]: row["outcome"] for row in left.json()["students"]}
    assert rows[ready["pupils"]["mate"].pk] == "differs"  # and is told so
    assert cells()["mate"] == ["3.3", "5.0"]
    assert push(replace=["mate"]).status_code == 200
    assert cells() == {"student": ["7.5"], "mate": ["3.3", "5.0", "3.3"]}


# --- nothing wrong, nothing silent ----------------------------------------------------------------


def test_a_cleared_cell_was_edited_too(preview, push, cells, type_in):
    push()
    type_in("mate", None)
    assert preview()["mate"] == (3.3, None, "differs")
    push()
    assert cells()["mate"] == ["3.3", None]
    push(replace=["mate"])
    assert cells()["mate"] == ["3.3", None, "3.3"]


def test_a_cell_changed_since_the_preview_refuses_the_whole_push(
    scope, ready, call, world, push, cells, type_in
):
    pupils = ready["pupils"]
    seen = empty(ready)
    type_in("mate", 9)
    for replace in ([], ["mate"], ["student", "mate"]):
        refused = push(expected=seen, replace=replace)
        assert refused.status_code == 400
        ((error,),) = [refused.json()["cells"]]
        assert (error["student"], error["code"]) == (pupils["mate"].pk, "conflict")
        assert error["current"]["value"] == 9.0
    # Nor is anybody written whom the teacher did not see on the page.
    unseen = push(expected=[row for row in seen if row["student"] == pupils["mate"].pk])
    told_ = {(e["student"], e["code"]) for e in unseen.json()["cells"]}
    assert told_ == {(pupils[name].pk, "conflict") for name in ("mate", "student")}
    assert cells() == {"mate": ["9.0"]}
    with scope():
        assert not ScorePush.objects.exists()


def test_what_is_written_is_the_result_of_now(ready, preview, mark, push, cells, call):
    push()
    mark(ready["attempts"]["mate"], {"written": "2"})  # corrected after the push
    (klass,) = call("chem", "get", f"tests/{ready['test'].pk}/attempts/").json()
    assert klass["grading"]["pushes"][0]["changed"] == [ready["pupils"]["mate"].pk]
    assert cells()["mate"] == ["3.3"]  # the gradebook changes by a push alone
    assert preview()["mate"] == (6.7, 3.3, "differs")
    push(replace=["mate"])
    assert cells()["mate"] == ["3.3", "6.7"]
    (klass,) = call("chem", "get", f"tests/{ready['test'].pk}/attempts/").json()
    assert klass["grading"]["pushes"][0]["changed"] == []


def test_a_push_with_nothing_to_write_is_refused(world, scope, opened, ready, release, call):
    test = opened(kinds=("written",))
    over(test)
    release(test)
    column = ready["columns"]["regular", 2]
    body = {
        "gradebook": column.gradebook_id,
        "column": column.pk,
        "expected": [],
        "replace": [],
    }
    path = f"tests/{test.pk}/classes/{world['7A'].pk}/push/"
    assert told(call("chem", "post", path, body)) == (400, {"column": ["nothing_to_push"]})
    with scope():
        assert not ScorePush.objects.exists()


def test_two_teachers_at_once_the_second_is_told(
    world, scope, ready, client_of, call, push, cells, app_conn, lock_wait
):
    client_of("chem")
    column, pupil = ready["columns"]["regular", 1], ready["pupils"]["mate"]
    seen = empty(ready)
    sql = """INSERT INTO grades_scoreentry
        (school_id, column_id, student_id, value, entered_by_id, entered_at)
        VALUES (%s, %s, %s, 9, %s, clock_timestamp())"""
    params = [world["school"].pk, column.pk, pupil.pk, world["chem"].pk]
    response = behind(
        app_conn, lock_wait, world["school"], sql, params, lambda: push(expected=seen)
    )
    assert response.status_code == 400
    assert [e["code"] for e in response.json()["cells"]] == ["conflict"]
    assert cells() == {"mate": ["9.0"]}


def test_a_result_that_is_not_the_one_on_the_page_refuses_the_whole_push(
    ready, preview, mark, push, cells
):
    page = empty(ready)
    mark(ready["attempts"]["mate"], {"written": "2"})
    refused = push(expected=page)
    assert refused.status_code == 400
    ((error,),) = [refused.json()["cells"]]
    assert (error["student"], error["code"]) == (ready["pupils"]["mate"].pk, "conflict")
    assert cells() == {}
    assert push().status_code == 200
    assert cells() == {"student": ["7.5"], "mate": ["6.7"]}


def test_a_mark_that_changes_while_the_push_runs_is_not_missed(
    world, scope, ready, client_of, push, cells, app_conn, lock_wait
):
    """Its teacher holds the test: the push waits, and reads the results after it."""
    client_of("chem")
    test, attempt = ready["test"], ready["attempts"]["mate"]
    with scope():
        item = test.onlinetestitem_set.get()
    held = "SELECT 1 FROM online_tests_onlinetest WHERE id = %s FOR NO KEY UPDATE"
    then = """INSERT INTO online_tests_itemmark
        (school_id, attempt_id, item_id, points, comment, by_id) VALUES (%s, %s, %s, 2, '', %s)"""
    page = empty(ready)
    response = behind(
        app_conn,
        lock_wait,
        world["school"],
        held,
        [test.pk],
        lambda: push(expected=page),
        then=(then, [world["school"].pk, attempt.pk, item.pk, world["chem"].pk]),
    )
    assert response.status_code == 400
    assert [e["code"] for e in response.json()["cells"]] == ["conflict"]
    assert cells() == {}


def test_a_result_carried_from_another_school_is_not_written_over_silently(
    world, scope, ready, preview, push, cells, type_in
):
    """The student arrived with it: the average counts it while the cell is empty."""
    pupil = ready["pupils"]["mate"]
    without_rules(
        scope,
        CarriedResult,
        school=world["school"],
        student=pupil,
        term=world["term"],
        subject=world["CHEM"],
        kind="regular",
        index=1,
        value=8,
        entered_by=world["chem"],
    )

    def carried():
        rows = preview(raw=True).json()["students"]
        return {row["student"]: row["carried"] for row in rows}[pupil.pk]

    assert (preview()["mate"], carried()) == ((3.3, 8.0, "differs"), True)
    assert preview(("regular", 2))["mate"] == (3.3, None, "write")  # another column's
    assert push().status_code == 200
    assert cells() == {"student": ["7.5"]}
    assert push(replace=["mate"]).status_code == 200
    assert cells()["mate"] == ["3.3"]
    assert (preview()["mate"], carried()) == ((3.3, 3.3, "same"), False)
    type_in("mate", None)  # and the average counts it again
    assert (preview()["mate"], carried()) == ((3.3, 8.0, "differs"), True)


# --- who is in the class --------------------------------------------------------------------------


def test_a_student_who_left_is_shown_and_not_written(world, scope, ready, preview, push, cells):
    with scope():
        rows = Enrollment.objects.filter(student=ready["pupils"]["mate"])
        rows.update(valid_to=TODAY - DAY, reason_ended="dropped_out")
    assert preview()["mate"] == (3.3, None, "not_in_class")
    assert push(replace=["mate"]).status_code == 200
    assert cells() == {"student": ["7.5"]}


def test_a_result_sat_in_another_class_goes_with_the_student(
    world, mates, scope, opened, move, mark, release, chem_book, call
):
    """Sat in 7A, in 7B today: 7B's book takes it once both classes are released."""
    test = opened(classes=("7A", "7B"), kinds=("written",))
    with scope():
        pupil = pupil_of(world)
        attempt = sit(test, world["7A"], pupil, {"written": "Bài"})
    over(test)
    move()
    mark(attempt, {"written": "3"})
    column = chem_book(klass="7B")["regular", 1]

    def outcome():
        path = f"tests/{test.pk}/classes/{world['7B'].pk}/push/"
        rows = call("chem", "get", path, column=column.pk).json()["students"]
        return next((r["result"], r["outcome"]) for r in rows if r["student"] == pupil.pk)

    release(test, klass="7B")
    assert outcome() == (None, "no_result")
    release(test)
    assert outcome() == (10.0, "write")


# --- where the gradebook takes no score -----------------------------------------------------------


def test_a_book_that_is_no_draft_refuses_as_it_does_a_save(world, scope, ready, push, cells):
    book = ready["columns"]["regular", 1].gradebook
    for status in ("submitted", "approved"):
        as_if(book, status=status)
        assert told(push()) == (400, {"gradebook": ["not_draft"]}), status
    as_if(book, status="draft")
    # A lock without its rules, which want every book of the class approved.
    without_rules(
        scope,
        SemesterLockStep,
        school=world["school"],
        school_year=world["7A"].school_year,
        term=world["term"],
        school_class=world["7A"],
        action="lock",
        by=world["board"],
    )
    assert told(push()) == (400, {"gradebook": ["semester_locked"]})
    assert cells() == {}


def test_a_column_that_does_not_fit_is_refused(
    world, scope, ready, preview, push, cells, chem_book
):
    others = [
        ready["columns"]["mid_term", 1],  # a regular test goes into a regular column
        ready["columns"]["end_term", 1],
        chem_book(subject="PHYS")["regular", 1],
        chem_book(klass="7B")["regular", 1],
        chem_book(term="HK II")["regular", 1],
    ]
    refused = (400, {"column": ["does_not_fit"]})
    for column in others:
        assert told(push(column, expected=[])) == refused
        shown = preview(("x", 1), columns={("x", 1): column}, raw=True)
        assert told(shown) == refused
    wrong_book = push(expected=[], gradebook=others[2].gradebook_id)
    assert told(wrong_book) == refused
    assert push(expected=[], column=ready["columns"]["regular", 1]).status_code == 400  # a conflict
    assert cells() == {}


@pytest.mark.parametrize("kind", ["mid_term", "end_term"])
def test_a_periodic_test_goes_into_its_own_column(world, scope, raw_test, call, kind, chem_book):
    with scope():
        test = raw_test(kind=kind, status="published")
    over(test)
    columns = chem_book()
    path = f"tests/{test.pk}/classes/{world['7A'].pk}/"
    assert call("chem", "post", f"{path}release/", {}).status_code == 200
    for column, code in (((kind, 1), 200), (("regular", 1), 400)):
        assert call("chem", "get", f"{path}push/", column=columns[column].pk).status_code == code


def test_a_comment_only_book_takes_no_result(world, ready, preview):
    as_if(world["CHEM"], assessment="comment_only")
    assert told(preview(raw=True)) == (400, {"column": ["does_not_fit"]})


def test_results_that_are_not_released_go_nowhere(ready, release, preview, push, cells):
    release(ready["test"], undo=True)
    assert told(preview(raw=True)) == (400, {"status": ["not_released"]})
    assert told(push(expected=[])) == (400, {"status": ["not_released"]})
    assert cells() == {}


# --- who ------------------------------------------------------------------------------------------


def test_only_the_teacher_of_the_class_pushes(world, ready, preview, push, cells, call):
    for who, code in (("chem2", 404), ("maths", 404), ("board", 403), ("gl_science", 403)):
        assert preview(who=who, raw=True).status_code == code, who
        assert push(who=who).status_code == code, who
    for who in ("student", "homeroom", "admin"):
        assert push(who=who).status_code == 404, who
    path = f"tests/{ready['test'].pk}/classes/{world['7A'].pk}/push/"
    assert call("chem", "get", path, host=B, column=1).status_code == 404
    assert preview(klass="7B", raw=True).status_code == 404  # the test is not given to it
    assert cells() == {}


# --- the load -------------------------------------------------------------------------------------


def test_a_class_of_45_takes_no_more_queries_than_one_of_three(
    world, scope, ready, queries_of, mark, release, call
):
    test, column = ready["test"], ready["columns"]["regular", 1]
    path = f"tests/{test.pk}/classes/{world['7A'].pk}/push/"

    def requests():
        rows = call("chem", "get", path, column=column.pk).json()["students"]
        body = {
            "gradebook": column.gradebook_id,
            "column": column.pk,
            "expected": [{key: row[key] for key in SEEN} for row in rows],
            "replace": [],
        }
        return [
            queries_of("chem", "get", path, column=column.pk),
            queries_of("chem", "post", path, body),
            queries_of("chem", "get", f"tests/{test.pk}/attempts/"),
        ]

    few = requests()
    release(test, undo=True)
    reopened(test)
    late = []
    with scope():
        for number in range(42):
            pupil = make_student(world["school"], f"HS {number}")
            enroll(world["school"], pupil, world["7A"])
            late.append(sit(test, world["7A"], pupil, {"written": "Bài"}))
    over(test)
    with scope():
        item = test.onlinetestitem_set.get()
        fields = {"school": world["school"], "item": item, "points": 1, "by": world["chem"]}
        ItemMark.objects.bulk_create(ItemMark(attempt=attempt, **fields) for attempt in late)
    assert release(test).status_code == 200
    assert requests() == few
