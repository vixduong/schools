"""The semester lock (docs/slices/1b-slice-2.md): what a lock waits for, what it closes, who may
take it off. Every rule is tried through the API and by a direct INSERT as the app role. Most
tests use 7B: one student (Binh), MATH taught by t2, PE in the load but taught by nobody."""

import threading
from functools import partial

import pytest
from django.core.management import call_command
from django.db import IntegrityError, OperationalError, ProgrammingError, connection, connections
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from accounts.models import Membership, RoleAssignment
from audit.models import AuditEvent
from grades.models import (
    CarriedResult,
    Gradebook,
    GradebookColumn,
    GradebookStep,
    ScoreEntry,
    SemesterLockStep,
)
from schools.models import Enrollment, SchoolClass, SchoolYear, Student, Subject, SubjectLoad, Term
from schools.tests.factories import (
    make_class,
    make_membership,
    make_student,
    make_subject,
    make_year,
)
from tenancy.rls import school_scope
from testing import B, make_account, member, owner_role, sign_in

from .conftest import DAY, TODAY, behind, teach

BOARD, BOSS, TEACHER = "board@example.com", "boss@example.com", "t2@example.com"
ADMIN = "admin-a@example.com"


@pytest.fixture
def members(reviewers, board_member):
    """`board@` (no duty) and `boss@` (may reopen and unlock), beside the teachers of `w`."""


@pytest.fixture
def open_in(w, call, client_of):
    """`open_in(subject, term=HK I)`: t2 opens that gradebook of 7B (the response)."""

    def post(subject="math", term=None, who=TEACHER):
        return call(
            client_of(who),
            "post",
            "gradebooks/",
            {
                "term": (term or w["hk1"]).pk,
                "subject": w[subject].pk,
                "school_class": w["7B"].pk,
            },
        )

    return post


@pytest.fixture
def step(call, client_of):
    def post(book, action, who, body=None):
        return call(client_of(who), "post", f"gradebooks/{book['id']}/{action}/", body or {})

    return post


@pytest.fixture
def fill(w, call, client_of, columns):
    """Every column of the 7B book gets Binh a score (or a result), or only the first one."""

    def put(book, only_first=False):
        given = {"value": 7} if book["assessment"] == "scored" else {"result": "pass"}
        cells = [
            {"column": column, "student": w["binh"].pk, "expected": None, **given}
            for column in columns(book).values()
        ]
        response = call(
            client_of(TEACHER),
            "put",
            f"gradebooks/{book['id']}/cells/",
            {"cells": cells[:1] if only_first else cells},
        )
        assert response.status_code == 200, response.content

    return put


@pytest.fixture
def approved(members, open_in, fill, step):
    """`approved(term=HK I)`: 7B's MATH gradebook of the term, filled, submitted and approved."""

    def make(subject="math", term=None):
        response = open_in(subject, term)
        assert response.status_code == 201, response.content
        book = response.json()
        fill(book)
        assert step(book, "submit", TEACHER).status_code == 200
        assert step(book, "approve", BOARD).status_code == 200
        return book

    return make


@pytest.fixture
def lock(w, call, client_of):
    def post(term=None, klass=None, who=BOARD):
        body = {"term": (term or w["hk1"]).pk, "school_class": (klass or w["7B"]).pk}
        return call(client_of(who), "post", "semester-locks/lock/", body)

    return post


@pytest.fixture
def unlock(w, call, client_of):
    def post(term=None, klass=None, who=BOSS, reason="A mark was mistyped"):
        body = {"term": (term or w["hk1"]).pk, "school_class": (klass or w["7B"]).pk}
        if reason is not None:
            body["reason"] = reason
        return call(client_of(who), "post", "semester-locks/unlock/", body)

    return post


@pytest.fixture
def entry_of(w, call, client_of):
    """`entry_of(term=HK I)`: 7B's entry of the list."""

    def get(term=None, name="7B", who=BOARD):
        response = call(client_of(who), "get", f"semester-locks/?term={(term or w['hk1']).pk}")
        assert response.status_code == 200, response.content
        return next(e for e in response.json() if e["class_name"] == name)

    return get


def states(entry):
    return {s["subject_name"]: s["state"] for s in entry["subjects"]}


@pytest.fixture
def insert(schools, w):
    """`insert("lock", term=HK I, reason="")`: a step written straight into the database (call
    inside a `school_scope`, as `refused` does)."""

    def make(action, term=None, reason="", klass=None, by="t1"):
        SemesterLockStep.objects.create(
            school=schools[0],
            school_year=w["year"],
            term=term or w["hk1"],
            school_class=klass or w["7B"],
            action=action,
            by=w[by],
            reason=reason,
        )

    return make


# --- every state of the table ----------------------------------------------------------------


def end_teaching(school, subject, klass, on):
    with school_scope(school.pk):
        RoleAssignment.objects.filter(subject=subject, school_class=klass).update(valid_to=on)


# state of the other subject, how it comes about, whether it blocks a lock
STATES = {
    "not_opened": ("PE", "not_opened", True),
    "draft": ("PE", "draft", True),
    "submitted": ("PE", "submitted", True),
    "approved": ("PE", "approved", False),
    "unused": ("PE", "unused", False),
    "scored_but_not_expected": ("PE", "draft", True),
    "submitted_but_not_expected": ("PE", "submitted", True),
    "not_taught": ("PE", "not_taught", False),
    "no_load": ("LIT", "no_load", False),
}


@pytest.fixture
def situation(schools, w, approved, open_in, fill, step):
    """`situation(name)`: 7B's MATH is approved and the other subject is brought to the state."""

    def make(name):
        a = schools[0]
        approved()
        if name == "not_taught":
            return
        if name == "no_load":
            with school_scope(a.pk):
                teach(a, w["t2"], make_subject(a, "LIT"), w["7B"])
            return
        with school_scope(a.pk):
            teach(a, w["t2"], w["pe"], w["7B"])
        if name == "not_opened":
            return
        if name == "submitted_but_not_expected":  # nobody in the class: an empty book submits
            with school_scope(a.pk):
                Enrollment.objects.filter(school_class=w["7B"]).update(
                    valid_to=TODAY - DAY, reason_ended=Enrollment.ReasonEnded.CLASS_CHANGE
                )
        book = open_in("pe").json()
        if name == "scored_but_not_expected":
            fill(book, only_first=True)
        if name in ("submitted", "approved"):
            fill(book)
        if name in ("submitted", "approved", "submitted_but_not_expected"):
            assert step(book, "submit", TEACHER).status_code == 200
        if name == "approved":
            assert step(book, "approve", BOARD).status_code == 200
        if name in ("unused", "scored_but_not_expected", "submitted_but_not_expected"):
            end_teaching(a, w["pe"], w["7B"], TODAY - DAY)

    return make


@pytest.mark.parametrize("name", STATES)
def test_the_list_shows_every_state_and_the_lock_waits_for_the_blocking_ones(
    w, situation, entry_of, lock, name
):
    subject, state, blocks = STATES[name]
    situation(name)
    entry = entry_of()
    # PE is in the load: without a teacher it is not taught.
    assert states(entry) == {"MATH": "approved", "PE": "not_taught", subject: state}
    response = lock()
    if not blocks:
        assert response.status_code == 200, response.content
        assert response.json()["locked"] is True
    else:
        assert response.status_code == 400
        assert response.json() == {
            "subjects": [s for s in entry["subjects"] if s["subject_name"] == subject]
        }


@pytest.mark.parametrize("name", STATES)
def test_the_database_holds_every_state_of_the_table(schools, situation, insert, refused, name):
    situation(name)
    if STATES[name][2]:
        refused("semesterlockstep_gradebooks_approved", schools[0], lambda: insert("lock"))
    else:
        with school_scope(schools[0].pk):
            insert("lock")


@pytest.mark.parametrize("ended, state", [(5, "not_opened"), (20, "not_taught")])
def test_a_subject_is_expected_by_the_assignment_in_force_on_the_terms_last_day(
    schools, w, approved, entry_of, ended, state
):
    a = schools[0]
    approved()
    with school_scope(a.pk):
        teach(a, w["t2"], w["pe"], w["7B"])
        Term.objects.filter(pk=w["hk1"].pk).update(ends_on=TODAY - 10 * DAY)
    end_teaching(a, w["pe"], w["7B"], TODAY - ended * DAY)
    assert states(entry_of())["PE"] == state


def test_the_teacher_of_an_inactive_membership_does_not_make_a_subject_expected(
    schools, w, approved, entry_of
):
    a = schools[0]
    approved()
    with school_scope(a.pk):
        teach(a, w["t3"], w["pe"], w["7B"])
    assert states(entry_of())["PE"] == "not_opened"
    with school_scope(a.pk):
        Membership.objects.filter(pk=w["t3"].pk).update(status=Membership.Status.INACTIVE)
    assert states(entry_of())["PE"] == "not_taught"


def test_a_teacher_who_left_after_the_term_still_makes_the_subject_expected(
    schools, w, approved, entry_of, lock, insert, refused
):
    a = schools[0]
    approved()
    with school_scope(a.pk):
        teach(a, w["t3"], w["pe"], w["7B"])
        Term.objects.filter(pk=w["hk1"].pk).update(ends_on=TODAY - 10 * DAY)
        Membership.objects.filter(pk=w["t3"].pk).update(status=Membership.Status.INACTIVE)
    entry = entry_of()
    assert states(entry)["PE"] == "not_opened"
    response = lock()
    assert response.status_code == 400, response.content
    assert [s["subject_name"] for s in response.json()["subjects"]] == ["PE"]
    refused("semesterlockstep_gradebooks_approved", a, lambda: insert("lock"))


# --- a cleared cell is no score --------------------------------------------------------------


@pytest.fixture
def clear(w, call, client_of):
    """`clear(book, count=None)`: t2 clears Binh's scored cells of the book (the first `count`)."""

    def put(book, count=None):
        detail = call(client_of(TEACHER), "get", f"gradebooks/{book['id']}/").json()
        binh = next(s for s in detail["students"] if s["id"] == w["binh"].pk)
        cells = [
            {
                "column": cell["column"],
                "student": w["binh"].pk,
                "expected": cell["entry"],
                "value": None,
                "result": None,
            }
            for cell in binh["cells"]
        ][:count]
        response = call(
            client_of(TEACHER), "put", f"gradebooks/{book['id']}/cells/", {"cells": cells}
        )
        assert response.status_code == 200, response.content

    return put


@pytest.mark.parametrize("cleared, state", [(None, "unused"), (1, "draft")])
def test_an_unexpected_draft_with_only_cleared_cells_is_unused(
    schools, w, approved, open_in, fill, clear, entry_of, lock, cleared, state
):
    a = schools[0]
    approved()
    with school_scope(a.pk):
        teach(a, w["t2"], w["pe"], w["7B"])
    book = open_in("pe").json()
    fill(book)
    clear(book, cleared)
    end_teaching(a, w["pe"], w["7B"], TODAY - DAY)
    assert states(entry_of())["PE"] == state
    assert lock().status_code == (200 if state == "unused" else 400)


@pytest.mark.parametrize("cleared, status_code", [(None, 200), (1, 400)])
def test_an_earlier_term_with_only_cleared_cells_is_not_waited_for(
    approved, open_in, fill, clear, lock, w, cleared, status_code
):
    first = open_in().json()
    fill(first)
    clear(first, cleared)
    approved(term=w["hk2"])
    response = lock(w["hk2"])
    assert response.status_code == status_code, response.content
    if status_code == 400:
        assert response.json() == {"status": ["earlier_term_open"]}


def test_a_step_is_never_rewritten_and_is_of_its_terms_and_classs_year(schools, w, approved, lock):
    a = schools[0]
    approved()
    with school_scope(a.pk):
        other = SchoolYear.objects.create(
            school=a,
            name="next",
            starts_on=w["year"].ends_on + DAY,
            ends_on=w["year"].ends_on + 300 * DAY,
        )
    # Everything else is lockable, so only the foreign keys on the year are left to refuse it.
    with pytest.raises(IntegrityError) as raised, school_scope(a.pk):
        SemesterLockStep.objects.create(
            school=a,
            school_year=other,
            term=w["hk1"],
            school_class=w["7B"],
            action="lock",
            by=w["t1"],
        )
    assert raised.value.__cause__.diag.constraint_name in (
        "semesterlockstep_term_in_school_year",
        "semesterlockstep_class_in_school_year",
    )
    assert lock().status_code == 200
    for sql in (
        "UPDATE grades_semesterlockstep SET at = now()",
        "DELETE FROM grades_semesterlockstep",
    ):
        with (
            pytest.raises(ProgrammingError, match="permission denied"),
            school_scope(a.pk),
            connection.cursor() as cursor,
        ):
            cursor.execute(sql)


def test_a_lock_needs_an_approved_gradebook(schools, w, members, lock, insert, refused):
    end_teaching(schools[0], w["math"], w["7B"], TODAY - DAY)  # nothing is expected any more
    response = lock()
    assert (response.status_code, response.json()) == (400, {"status": ["no_gradebook"]})
    refused("semesterlockstep_gradebooks_approved", schools[0], lambda: insert("lock"))


# --- the named refusals ----------------------------------------------------------------------


def test_a_lock_and_an_unlock_take_turns(schools, approved, lock, unlock, insert, refused):
    a = schools[0]
    approved()
    wrong = {"status": ["wrong_state"]}
    response = unlock()
    assert (response.status_code, response.json()) == (400, wrong)
    refused("semesterlockstep_in_turn", a, lambda: insert("unlock", reason="x"))
    assert lock().status_code == 200
    response = lock()
    assert (response.status_code, response.json()) == (400, wrong)
    refused("semesterlockstep_in_turn", a, lambda: insert("lock"))
    assert unlock().status_code == 200
    assert lock().status_code == 200


def test_the_database_holds_the_actions_and_the_reason(schools, approved, lock, insert, refused):
    a = schools[0]
    approved()
    refused("semesterlockstep_action_is_known", a, lambda: insert("close"))
    refused("semesterlockstep_reason_when_needed", a, lambda: insert("lock", reason="x"))
    with school_scope(a.pk):
        insert("lock")
    refused("semesterlockstep_reason_when_needed", a, lambda: insert("unlock", reason="  "))


def test_an_unlock_needs_a_reason(approved, lock, unlock):
    approved()
    assert lock().status_code == 200
    for reason, code in ((None, "required"), ("   ", "required"), ("x" * 501, "too_long")):
        response = unlock(reason=reason)
        assert (response.status_code, response.json()) == (400, {"reason": [code]}), reason


def test_a_later_term_waits_for_an_earlier_one_with_scores(
    schools, w, approved, open_in, fill, step, lock, unlock, insert, refused
):
    a = schools[0]
    first = open_in().json()  # a gradebook with no score yet is not waited for
    approved(term=w["hk2"])
    assert lock(w["hk2"]).status_code == 200
    assert unlock(w["hk2"]).status_code == 200
    fill(first)
    response = lock(w["hk2"])
    assert (response.status_code, response.json()) == (400, {"status": ["earlier_term_open"]})
    refused("semesterlockstep_earlier_term_open", a, lambda: insert("lock", w["hk2"]))
    assert step(first, "submit", TEACHER).status_code == 200
    assert step(first, "approve", BOARD).status_code == 200
    assert lock().status_code == 200
    assert lock(w["hk2"]).status_code == 200


def test_an_earlier_term_is_unlocked_only_after_the_later_ones(
    schools, w, approved, lock, unlock, insert, refused
):
    a = schools[0]
    approved()
    approved(term=w["hk2"])
    assert lock().status_code == 200
    assert lock(w["hk2"]).status_code == 200
    response = unlock()
    assert (response.status_code, response.json()) == (400, {"status": ["later_term_locked"]})
    refused("semesterlockstep_later_term_locked", a, lambda: insert("unlock", reason="x"))
    assert unlock(w["hk2"]).status_code == 200
    assert unlock().status_code == 200


# --- what a lock closes ----------------------------------------------------------------------


def test_a_locked_semester_refuses_reopening(
    schools, w, approved, lock, unlock, step, call, client_of, open_in, refused
):
    a = schools[0]
    book = approved()
    assert lock().status_code == 200

    def detail():
        return call(client_of(BOSS), "get", f"gradebooks/{book['id']}/").json()

    assert (detail()["semester_locked"], detail()["can"]) == (True, [])
    response = step(book, "reopen", BOSS, {"reason": "x"})
    assert (response.status_code, response.json()) == (400, {"status": ["semester_locked"]})
    refused(
        "gradebookstep_semester_open",
        a,
        lambda: GradebookStep.objects.create(
            school=a, gradebook_id=book["id"], action="reopen", by=w["t1"], comment="x"
        ),
    )
    # The gradebook that is already there is still found.
    assert open_in().status_code == 200
    assert unlock().status_code == 200
    assert (detail()["semester_locked"], detail()["can"]) == (False, ["reopen"])
    assert step(book, "reopen", BOSS, {"reason": "x"}).status_code == 200


def test_a_locked_semester_refuses_opening_also_in_the_semesters_before_it(
    schools, w, approved, lock, unlock, open_in, make_raw_book, refused
):
    a = schools[0]
    approved(term=w["hk2"])
    assert lock(w["hk2"]).status_code == 200  # HK I has no score: it is not waited for
    for term in (w["hk1"], w["hk2"]):
        with school_scope(a.pk):
            w["new"] = make_subject(a, f"S{term.pk}")
            teach(a, w["t2"], w["new"], w["7B"])
            SubjectLoad.objects.create(
                school=a,
                school_year=w["year"],
                grade=w["7B"].grade,
                subject=w["new"],
                periods_per_year=35,
            )
        response = open_in("new", term)
        assert (response.status_code, response.json()) == (400, {"gradebook": ["semester_locked"]})
        with school_scope(a.pk):
            opened = Gradebook.objects.filter(school_class=w["7B"]).first()
        refused(
            "gradebook_semester_open",
            a,
            partial(
                Gradebook.objects.create,
                school=a,
                school_year=w["year"],
                term=term,
                subject=w["new"],
                school_class=w["7B"],
                profile_version=opened.profile_version,
                opened_by=w["t1"],
            ),
        )
    assert unlock(w["hk2"]).status_code == 200
    assert open_in("new", w["hk1"]).status_code == 201


# --- a book of a closed term takes no change -------------------------------------------------


@pytest.fixture
def empty_first(w, approved, open_in):
    """7B's MATH: an empty HK I draft, HK II approved and not yet locked. Returns the draft."""
    book = open_in().json()
    approved(term=w["hk2"])
    return book


@pytest.fixture
def closed(w, empty_first, lock):
    """The empty HK I draft, closed by the lock of HK II."""
    assert lock(w["hk2"]).status_code == 200
    return empty_first


def refused_as(response, field):
    assert (response.status_code, response.json()) == (400, {field: ["semester_locked"]})


STEPS = {"submit": TEACHER, "withdraw": TEACHER, "return": BOARD, "approve": BOARD, "reopen": BOSS}


@pytest.mark.parametrize("action", STEPS)
def test_a_locked_semester_refuses_every_step(schools, w, closed, step, refused, action):
    a = schools[0]
    body = {"return": {"comment": "x"}, "reopen": {"reason": "x"}}.get(action)
    refused_as(step(closed, action, STEPS[action], body), "status")
    refused(
        "gradebookstep_semester_open",
        a,
        lambda: GradebookStep.objects.create(
            school=a,
            gradebook_id=closed["id"],
            action=action,
            by=w["t1"],
            comment="x" if body else "",
        ),
    )


def test_an_unused_draft_of_the_locked_term_takes_no_change(
    schools, w, situation, lock, entry_of, step, refused
):
    a = schools[0]
    situation("unused")
    assert lock().status_code == 200
    book = next(s for s in entry_of()["subjects"] if s["subject_name"] == "PE")["gradebook"]
    with school_scope(a.pk):
        column = GradebookColumn.objects.filter(gradebook_id=book).first().pk
    refused_as(step({"id": book}, "approve", BOARD), "status")
    refused(
        "gradebookstep_semester_open",
        a,
        lambda: GradebookStep.objects.create(
            school=a, gradebook_id=book, action="submit", by=w["t2"]
        ),
    )
    refused(
        "scoreentry_semester_open",
        a,
        lambda: ScoreEntry.objects.create(
            school=a,
            column_id=column,
            student=w["binh"],
            result="pass",
            entered_by=w["t2"],
            entered_at=timezone.now(),
        ),
    )


def cells_of(w, book):
    return [
        {
            "column": book["columns"][0]["id"],
            "student": w["binh"].pk,
            "expected": None,
            "value": 7,
        }
    ]


def test_a_locked_semester_refuses_saves_and_releases(
    schools, w, closed, unlock, call, client_of, refused
):
    a = schools[0]
    url = f"gradebooks/{closed['id']}"
    column = closed["columns"][0]["id"]

    def save():
        return call(client_of(TEACHER), "put", f"{url}/cells/", {"cells": cells_of(w, closed)})

    detail = call(client_of(TEACHER), "get", f"{url}/").json()
    assert (detail["semester_locked"], detail["can"]) == (True, [])
    refused_as(save(), "gradebook")
    refused_as(call(client_of(TEACHER), "post", f"{url}/columns/{column}/release/"), "gradebook")
    refused(
        "scoreentry_semester_open",
        a,
        lambda: ScoreEntry.objects.create(
            school=a,
            column_id=column,
            student=w["binh"],
            value=7,
            entered_by=w["t2"],
            entered_at=timezone.now(),
        ),
    )
    refused(
        "gradebookcolumn_semester_open",
        a,
        lambda: GradebookColumn.objects.filter(pk=column).update(
            released_at=timezone.now(), released_by=w["t2"]
        ),
    )
    assert unlock(w["hk2"]).status_code == 200
    assert save().status_code == 200


def test_a_save_on_the_approved_book_of_a_locked_semester_says_it_is_locked(
    w, approved, lock, call, client_of
):
    book = approved()
    assert lock().status_code == 200
    body = {"cells": cells_of(w, book)}
    refused_as(
        call(client_of(TEACHER), "put", f"gradebooks/{book['id']}/cells/", body), "gradebook"
    )


@pytest.fixture
def arrival(schools, w):
    """`arrival()`: Gia arrives in 7B during HK I; t3 is made 7B's homeroom teacher."""

    def make():
        a = schools[0]
        with school_scope(a.pk):
            gia = make_student(a, "Gia")
            Enrollment.objects.create(
                school=a,
                student=gia,
                school_year=w["year"],
                school_class=w["7B"],
                valid_from=TODAY - 3 * DAY,
                reason_started=Enrollment.ReasonStarted.TRANSFER_IN,
            )
            RoleAssignment.objects.create(
                school=a,
                membership=w["t3"],
                role=RoleAssignment.Role.HOMEROOM_TEACHER,
                school_year=w["year"],
                school_class=w["7B"],
                valid_from=TODAY - 30 * DAY,
            )
        return gia

    return make


def carried_row(school, w, student):
    return CarriedResult.objects.create(
        school=school,
        student=student,
        term=w["hk1"],
        subject=w["math"],
        kind="regular",
        index=1,
        value=8,
        entered_by=w["t3"],
    )


def test_a_locked_semester_refuses_carried_results(
    schools, w, closed, arrival, unlock, call, client_of, refused
):
    a = schools[0]
    gia = arrival()  # after the lock: HK II was approved without Gia

    def carry():
        return call(
            client_of("t3@example.com"),
            "put",
            f"gradebooks/{closed['id']}/students/{gia.pk}/carried/",
            {"results": [{"kind": "regular", "index": 1, "value": 8}]},
        )

    refused_as(carry(), "gradebook")
    refused("carriedresult_gradebook_open", a, lambda: carried_row(a, w, gia))
    assert unlock(w["hk2"]).status_code == 200
    assert carry().status_code == 200


# --- two at once ------------------------------------------------------------------------------


def test_a_reopen_that_waited_behind_a_lock_is_refused(
    schools, w, approved, step, app_conn, lock_wait
):
    a = schools[0]
    book = approved()
    response = behind(
        app_conn,
        lock_wait,
        a,
        "INSERT INTO grades_semesterlockstep"
        " (school_id, school_year_id, term_id, school_class_id, action, by_id, reason)"
        " VALUES (%s, %s, %s, %s, 'lock', %s, '')",
        [a.pk, w["year"].pk, w["hk1"].pk, w["7B"].pk, w["t1"].pk],
        lambda: step(book, "reopen", BOSS, {"reason": "x"}),
    )
    refused_as(response, "status")
    with school_scope(a.pk):
        assert Gradebook.objects.get(pk=book["id"]).status == "approved"


LOCK_SQL = (
    "INSERT INTO grades_semesterlockstep"
    " (school_id, school_year_id, term_id, school_class_id, action, by_id, reason)"
    " VALUES (%s, %s, %s, %s, 'lock', %s, '')"
)


@pytest.mark.parametrize("change", ["save", "submit", "release", "carried"])
def test_a_change_that_waited_behind_a_lock_is_refused(
    schools, w, empty_first, arrival, step, call, client_of, app_conn, lock_wait, change
):
    a = schools[0]
    gia = arrival() if change == "carried" else None
    url = f"gradebooks/{empty_first['id']}"
    column = empty_first["columns"][0]["id"]
    requests = {
        "save": lambda: call(
            client_of(TEACHER), "put", f"{url}/cells/", {"cells": cells_of(w, empty_first)}
        ),
        "submit": lambda: step(empty_first, "submit", TEACHER),
        "release": lambda: call(client_of(TEACHER), "post", f"{url}/columns/{column}/release/"),
        "carried": lambda: call(
            client_of("t3@example.com"),
            "put",
            f"{url}/students/{gia.pk}/carried/",
            {"results": [{"kind": "regular", "index": 1, "value": 8}]},
        ),
    }
    response = behind(
        app_conn,
        lock_wait,
        a,
        LOCK_SQL,
        [a.pk, w["year"].pk, w["hk2"].pk, w["7B"].pk, w["t1"].pk],
        requests[change],
    )
    refused_as(response, "status" if change == "submit" else "gradebook")


def test_a_lock_that_waited_behind_a_save_reads_its_score(
    schools, w, empty_first, lock, app_conn, lock_wait
):
    a = schools[0]
    response = behind(
        app_conn,
        lock_wait,
        a,
        "INSERT INTO grades_scoreentry"
        " (school_id, column_id, student_id, value, entered_by_id, entered_at)"
        " VALUES (%s, %s, %s, 7, %s, now())",
        [a.pk, empty_first["columns"][0]["id"], w["binh"].pk, w["t2"].pk],
        lambda: lock(w["hk2"]),
    )
    assert (response.status_code, response.json()) == (400, {"status": ["earlier_term_open"]})


@pytest.mark.parametrize("change", ["carried", "release"])
def test_a_lock_waits_for_a_change_that_it_does_not_count(
    schools, w, empty_first, arrival, lock, app_conn, lock_wait, change
):
    a = schools[0]
    column = empty_first["columns"][0]["id"]
    if change == "release":
        sql = (
            "UPDATE grades_gradebookcolumn SET released_at = now(), released_by_id = %s"
            " WHERE id = %s"
        )
        params, request = [w["t2"].pk, column], lambda: lock(w["hk2"])
    else:
        gia = arrival()
        sql = (
            "INSERT INTO grades_carriedresult"
            " (school_id, student_id, term_id, subject_id, kind, index, value, entered_by_id)"
            " VALUES (%s, %s, %s, %s, 'regular', 1, 8, %s)"
        )
        params = [a.pk, gia.pk, w["hk1"].pk, w["math"].pk, w["t3"].pk]
        request = lambda: lock(w["hk2"])  # noqa: E731
    response = behind(app_conn, lock_wait, a, sql, params, request)
    assert response.status_code == 200, response.content


def test_a_score_waits_for_the_class_before_it_holds_the_enrollment(
    schools, w, empty_first, app_conn, lock_wait
):
    """Closing a school year updates enrollments while a lock waits for the year: a score entry
    that held the enrollment while waiting for the class would close that circle."""
    a = schools[0]

    def insert_score():
        with school_scope(a.pk):
            ScoreEntry.objects.create(
                school=a,
                column_id=empty_first["columns"][0]["id"],
                student=w["binh"],
                value=7,
                entered_by=w["t2"],
                entered_at=timezone.now(),
            )

    app_conn.execute("BEGIN")
    app_conn.execute("SELECT set_config('app.school_id', %s, true)", [str(a.pk)])
    app_conn.execute(
        "SELECT 1 FROM schools_schoolclass WHERE id = %s FOR NO KEY UPDATE", [w["7B"].pk]
    )

    def run():
        try:
            insert_score()
        except (IntegrityError, OperationalError) as error:
            failed.append(error)
        finally:
            connections.close_all()

    failed = []
    thread = threading.Thread(target=run)
    thread.start()
    lock_wait()
    app_conn.execute(
        "SELECT 1 FROM schools_enrollment WHERE student_id = %s FOR UPDATE NOWAIT",
        [w["binh"].pk],
    )
    app_conn.execute("COMMIT")
    thread.join(10)
    assert not failed


def test_a_lock_that_waited_behind_a_reopen_is_refused(
    schools, w, approved, lock, app_conn, lock_wait
):
    a = schools[0]
    book = approved()
    response = behind(
        app_conn,
        lock_wait,
        a,
        "INSERT INTO grades_gradebookstep (school_id, gradebook_id, action, by_id, comment)"
        " VALUES (%s, %s, 'reopen', %s, 'x')",
        [a.pk, book["id"], w["t1"].pk],
        lock,
    )
    assert response.status_code == 400
    assert [s["state"] for s in response.json()["subjects"]] == ["draft"]


# --- the list, the audit log, who may --------------------------------------------------------


def test_the_list_names_the_steps_and_what_this_member_may_do(w, approved, lock, unlock, entry_of):
    book = approved()
    before = entry_of()
    assert before == {
        "school_class": w["7B"].pk,
        "class_name": "7B",
        "level_kind": "lower_secondary",
        "locked": False,
        "closed": False,
        "steps": [],
        "subjects": [
            {
                "subject": w["math"].pk,
                "subject_name": "MATH",
                "gradebook": book["id"],
                "state": "approved",
            }
        ]
        + [s for s in before["subjects"] if s["subject_name"] == "PE"],
        "can": ["lock"],
        "unrated": 1,
    }
    locked = lock().json()
    assert (locked["locked"], locked["can"]) == (True, [])  # the board has no duty
    assert entry_of(who=BOSS)["can"] == ["unlock"]
    unlocked = unlock().json()
    assert [(s["action"], s["by_name"], s["reason"]) for s in unlocked["steps"]] == [
        ("lock", "Board", ""),
        ("unlock", "boss@example.com", "A mark was mistyped"),
    ]
    assert unlocked["locked"] is False


def test_a_term_closed_by_a_later_lock_says_so_and_offers_no_lock(w, approved, lock, entry_of):
    approved(term=w["hk2"])  # HK I has no score: HK II locks without it
    assert lock(w["hk2"]).status_code == 200
    first, second = entry_of(), entry_of(w["hk2"])
    assert (first["locked"], first["closed"], first["can"]) == (False, True, [])
    assert (second["locked"], second["closed"]) == (True, True)


def test_the_list_takes_a_fixed_number_of_queries(
    schools, w, approved, lock, insert, call, client_of
):
    a = schools[0]
    book = approved()
    assert lock().status_code == 200
    client = client_of(BOSS)  # may unlock: both steps are asked about

    def locked_class(name, unlocked):
        """A class with an approved (column-less) MATH book, locked and perhaps unlocked."""
        klass = make_class(a, w["year"], name)
        approved_book = Gradebook.objects.create(
            school=a,
            school_year=w["year"],
            term=w["hk1"],
            subject=w["math"],
            school_class=klass,
            profile_version=Gradebook.objects.get(pk=book["id"]).profile_version,
            opened_by=w["t1"],
        )
        for action, by in (("submit", w["t1"]), ("approve", w["t2"])):
            GradebookStep.objects.create(school=a, gradebook=approved_book, action=action, by=by)
        insert("lock", klass=klass)
        if unlocked:
            insert("unlock", reason="x", klass=klass, by="t2")

    def count():
        with CaptureQueriesContext(connection) as queries:
            response = call(client, "get", f"semester-locks/?term={w['hk1'].pk}")
        assert response.status_code == 200
        return len(queries), len(response.json())

    few, two = count()
    with school_scope(a.pk):
        for n in range(6):
            locked_class(f"7C{n:02}", unlocked=n % 2 == 0)
        for n in range(6, 28):
            make_class(a, w["year"], f"7C{n:02}")
    many, thirty = count()
    assert (two, thirty) == (2, 30)
    assert many == few


def test_the_list_needs_a_term(w, members, call, client_of):
    for query in ("", "?term=", "?term=999999", "?term=x"):
        response = call(client_of(BOARD), "get", f"semester-locks/{query}")
        assert response.status_code == 400, query
        assert list(response.json()) == ["term"], query


def test_an_unlock_leaves_an_audit_row_without_the_reason(schools, approved, lock, unlock):
    approved()
    assert lock().status_code == 200
    assert unlock(reason="secret reason about a score").status_code == 200
    with school_scope(schools[0].pk):
        events = AuditEvent.objects.filter(target_table="grades_semesterlockstep").order_by("id")
        assert [e.details["action"] for e in events] == ["lock", "unlock"]
        assert [e.actor for e in events] == ["member", "member"]
        assert "secret" not in str(list(AuditEvent.objects.values_list("details", flat=True)))


def test_only_the_principal_board_locks_and_only_the_named_member_unlocks(
    schools, w, approved, lock, unlock, guardian_of_an, call, client_of
):
    a = schools[0]
    approved()
    account = make_account("an@example.com", display_name="An")
    with school_scope(a.pk):
        membership = make_membership(a, account)
        Student.objects.filter(pk=w["an"].pk).update(membership=membership)
    outsiders = (ADMIN, "alice@example.com", TEACHER, "gl@example.com", "an@example.com")
    for who in (*outsiders, guardian_of_an):
        client = client_of(who)
        listed = call(client, "get", f"semester-locks/?term={w['hk1'].pk}")
        assert listed.status_code == 403, who
        assert lock(who=who).status_code == 403, who
        assert unlock(who=who, reason=None).status_code == 403, who
    assert lock(who=BOARD).status_code == 200
    assert unlock(who=BOARD).status_code == 403
    assert unlock(who=BOARD, reason=None).status_code == 403
    assert unlock(who=BOSS).status_code == 200


def test_a_lock_is_for_a_class_of_the_terms_year_in_this_school(
    schools, w, primary_profile, members, step, lock, save, call, client_of
):
    a, b = schools
    with school_scope(a.pk):
        primary = SchoolClass.objects.get(name="3A")
        Subject.objects.filter(pk=w["math"].pk).update(primary_code="maths")
        SubjectLoad.objects.create(
            school=a,
            school_year=w["year"],
            grade=primary.grade,
            subject=w["math"],
            periods_per_year=70,
        )
        teach(a, w["t2"], w["math"], primary)
        later = SchoolYear.objects.create(
            school=a,
            name="next",
            starts_on=w["year"].ends_on + DAY,
            ends_on=w["year"].ends_on + 300 * DAY,
        )
        other_term = Term.objects.create(
            school=a,
            school_year=later,
            name="HK I",
            starts_on=later.starts_on,
            ends_on=later.ends_on,
        )
    member(b, make_account("board-b@example.com"), "principal_board")
    with school_scope(b.pk):
        their_year = make_year(b)
        theirs = make_class(b, their_year, "7B")
        their_term = Term.objects.create(
            school=b,
            school_year=their_year,
            name="HK I",
            starts_on=their_year.starts_on,
            ends_on=their_year.ends_on,
        )
    # A Primary class is listed and locked like the others.
    listed = call(client_of(BOARD), "get", f"semester-locks/?term={w['hk1'].pk}")
    assert "3A" in [row["class_name"] for row in listed.json()]
    body = {"term": w["hk1"].pk, "subject": w["math"].pk, "school_class": primary.pk}
    book = call(client_of(TEACHER), "post", "gradebooks/", body).json()
    cells = [
        {
            "column": column["id"],
            "student": w["chi"].pk,
            "expected": None,
            **({"value": 8} if column["kind"] == "end_test" else {"result": "done"}),
        }
        for column in book["columns"]
    ]
    assert save(book["id"], cells, client=client_of(TEACHER)).status_code == 200
    assert step(book, "submit", TEACHER).status_code == 200
    assert step(book, "approve", BOARD).status_code == 200
    locked = lock(klass=primary)
    assert (locked.status_code, locked.json()["locked"]) == (200, True), locked.content
    conduct = f"conduct/?term={w['hk1'].pk}&school_class={primary.pk}"
    response = call(client_of(BOARD), "get", conduct)  # conduct stays secondary
    assert (response.status_code, response.json()) == (400, {"school_class": ["not_secondary"]})
    response = lock(term=other_term)
    assert (response.status_code, response.json()) == (400, {"term": ["not_in_class_year"]})
    response = lock(klass=theirs)
    assert response.status_code == 400 and list(response.json()) == ["school_class"]
    # and School B's board never sees School A's term
    board_b = sign_in(B, "board-b@example.com")
    own = board_b.get(f"/api/setup/semester-locks/?term={their_term.pk}", HTTP_HOST=B)
    assert own.status_code == 200, own.content
    other = board_b.get(f"/api/setup/semester-locks/?term={w['hk1'].pk}", HTTP_HOST=B)
    assert other.status_code == 400
    assert list(other.json()) == ["term"]


def test_the_migration_reverses(schools):
    def table():
        with connection.cursor() as cursor:
            cursor.execute("SELECT to_regclass('grades_semesterlockstep') IS NOT NULL")
            return cursor.fetchone()[0]

    def objects():
        """Every function and trigger of the gradebook, as the database holds it."""
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT pg_get_functiondef(oid) FROM pg_proc"
                " WHERE proname ~ '^(semester|gradebook|carriedresult|scoreentry|transferin)'"
                " UNION ALL SELECT pg_get_triggerdef(oid) FROM pg_trigger"
                " WHERE NOT tgisinternal AND tgrelid::regclass::text LIKE 'grades%'"
                " ORDER BY 1"
            )
            return [row[0] for row in cursor.fetchall()]

    with owner_role():
        try:
            latest = objects()
            call_command("migrate", "grades", "0007", verbosity=0)
            reversed_to = objects()
            assert reversed_to != latest
            # 0007 as it builds from below the migrations whose functions were replaced.
            call_command("migrate", "grades", "0004", verbosity=0)
            assert not table()
            call_command("migrate", "grades", "0007", verbosity=0)
            assert objects() == reversed_to
        finally:
            call_command("migrate", verbosity=0)
        assert table() and objects() == latest
