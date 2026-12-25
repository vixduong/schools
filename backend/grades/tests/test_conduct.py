"""Conduct rating (docs/slices/1b-slice-3.md): the year's rating by the circular's table, who
rates whom and when, what a semester lock closes and the exception after summer training. Every
database rule is tried through the API and by a direct INSERT as the app role."""

import importlib

import pytest
from django.core.management import call_command
from django.db import IntegrityError, ProgrammingError, connection
from django.test.utils import CaptureQueriesContext

from accounts.models import RoleAssignment
from audit.models import AuditEvent
from grades import conduct
from grades.models import (
    ConductException,
    ConductRating,
    Gradebook,
    GradebookStep,
    SemesterLockStep,
)
from schools.models import (
    AssessmentProfileVersion,
    Enrollment,
    SchoolClass,
    SchoolYear,
    Student,
    Term,
)
from schools.tests.factories import make_membership, make_student
from tenancy.rls import school_scope
from testing import make_account, owner_role

from .conftest import DAY, TODAY, behind

LEVELS = ("good", "fair", "pass", "fail")  # Tốt, Khá, Đạt, Chưa đạt
# Circular 22/2021 Art. 8, row by row, written out apart from the seed: (year, semester 2, the
# semester 1 levels). Every pair not listed is Chưa đạt.
CIRCULAR = (
    ("good", "good", ("good", "fair")),
    ("fair", "fair", ("good", "fair", "pass")),
    ("fair", "pass", ("good",)),
    ("fair", "good", ("pass", "fail")),
    ("pass", "pass", ("fair", "pass", "fail")),
    ("pass", "fair", ("fail",)),
)
LISTED = {(second, first): year for year, second, firsts in CIRCULAR for first in firsts}
PAIRS = [
    (first, second, LISTED.get((second, first), "fail")) for second in LEVELS for first in LEVELS
]


def seeded_rules():
    """The secondary rules as the migrations seed them (schools 0004, 0007, 0012)."""
    seed, start, added = (
        importlib.import_module(f"schools.migrations.{name}")
        for name in (
            "0004_seed_secondary_assessment_profile",
            "0007_secondary_profile_from_2024",
            "0012_secondary_profile_conduct",
        )
    )
    return {**seed.RULES, **start.ADDED, "conduct": added.CONDUCT}


# --- the calculation --------------------------------------------------------------------------


@pytest.mark.parametrize(("first", "second", "expected"), PAIRS)
def test_the_year_follows_the_circulars_table(first, second, expected):
    assert conduct.year(seeded_rules(), 2, first, second, None) == (expected, "final", None, False)


@pytest.mark.parametrize(
    ("first", "second", "reason"),
    [(None, "good", "no_first"), ("good", None, "no_second"), (None, None, "no_first")],
)
def test_a_year_without_both_semesters_is_missing(first, second, reason):
    assert conduct.year(seeded_rules(), 2, first, second, None) == (None, "missing", reason, False)


@pytest.mark.parametrize("terms", [1, 3])
def test_a_year_without_two_terms_is_unavailable(terms):
    result = conduct.year(seeded_rules(), terms, "good", "good", None)
    assert result == (None, "unavailable", "terms", False)


@pytest.mark.parametrize("rules", [{}, {"conduct": {"levels": []}}, None])
def test_a_version_without_the_table_is_unavailable_never_a_guess(rules):
    assert conduct.year(rules, 2, "good", "good", None) == (None, "unavailable", "rules", False)


def test_an_exception_replaces_a_failed_year_and_is_ignored_otherwise():
    rules = seeded_rules()
    assert conduct.year(rules, 2, "good", "fail", "pass") == ("pass", "final", None, True)
    assert conduct.year(rules, 2, "good", "fail", "fail") == ("fail", "final", None, True)
    # re-rated after the exception: the derived year is no longer Chưa đạt
    assert conduct.year(rules, 2, "good", "good", "pass") == ("good", "final", None, False)
    assert conduct.year(rules, 2, None, "fail", "pass") == (None, "missing", "no_first", False)


# --- the database's rules ---------------------------------------------------------------------


@pytest.fixture
def semester_two(schools, w):
    """HK I ended ten days ago and HK II runs. So: HK I's last day had An, Bao and Dung; HK II
    has An, Bao and Eve today (Eve arrived during it; Dung left during it)."""
    with school_scope(schools[0].pk):
        Term.objects.filter(pk=w["hk1"].pk).update(ends_on=TODAY - 10 * DAY)
        Term.objects.filter(pk=w["hk2"].pk).update(starts_on=TODAY - 9 * DAY)
        w["hk1"].refresh_from_db()
        w["hk2"].refresh_from_db()


def move(school, w, student, to="7B", on=TODAY):
    """A class change: the enrollment in force ends the day before `on`, the new one starts."""
    Enrollment.objects.filter(student=w[student], valid_to__isnull=True).update(
        valid_to=on - DAY, reason_ended=Enrollment.ReasonEnded.CLASS_CHANGE
    )
    Enrollment.objects.create(
        school=school,
        student=w[student],
        school_year=w["year"],
        school_class=w[to],
        valid_from=on,
        reason_started=Enrollment.ReasonStarted.CLASS_CHANGE,
    )


@pytest.fixture
def raw(schools, w):
    """`raw("an", "good", term="hk1")`: a rating written straight into the database (call inside a
    `school_scope`, as `refused` does)."""

    def make(student, level="good", term="hk1", klass="7A", carried=False, comment=""):
        return ConductRating.objects.create(
            school=schools[0],
            school_year=w["year"],
            term=w[term],
            school_class=w[klass],
            student=w[student],
            level=level,
            comment=comment,
            carried=carried,
            rated_by=w["t1"],
        )

    return make


@pytest.fixture
def rated(schools, raw):
    def make(*args, **kwargs):
        with school_scope(schools[0].pk):
            return raw(*args, **kwargs)

    return make


@pytest.fixture
def raw_exception(schools, w):
    def make(student, level="pass", klass="7A", reason="Đã rèn luyện hè"):
        return ConductException.objects.create(
            school=schools[0],
            school_year=w["year"],
            school_class=w[klass],
            student=w[student],
            level=level,
            reason=reason,
            entered_by=w["t1"],
        )

    return make


@pytest.fixture
def lock(schools, w):
    """`lock("hk1")`: every subject of the class has an approved (column-less) book of the term,
    then the term is locked for it, all straight in the database."""

    def make(term="hk1", klass="7A"):
        a = schools[0]
        with school_scope(a.pk):
            version = AssessmentProfileVersion.objects.get(level_kind="lower_secondary")
            for subject in ("math", "pe") if klass == "7A" else ("math",):
                book, opened = Gradebook.objects.get_or_create(
                    school=a,
                    term=w[term],
                    subject=w[subject],
                    school_class=w[klass],
                    defaults={
                        "school_year": w["year"],
                        "profile_version": version,
                        "opened_by": w["t1"],
                    },
                )
                if opened:
                    for action, by in (("submit", "t1"), ("approve", "t2")):
                        GradebookStep.objects.create(
                            school=a, gradebook=book, action=action, by=w[by]
                        )
            step(a, w, term, klass, "lock")

    return make


def step(school, w, term, klass, action):
    SemesterLockStep.objects.create(
        school=school,
        school_year=w["year"],
        term=w[term],
        school_class=w[klass],
        action=action,
        by=w["t1"],
        reason="" if action == "lock" else "x",
    )


@pytest.fixture
def unlock(schools, w):
    def make(term="hk1", klass="7A"):
        with school_scope(schools[0].pk):
            step(schools[0], w, term, klass, "unlock")

    return make


NOT_IN_CLASS = "conductrating_student_in_class"


def test_only_a_secondary_class_rates_conduct(schools, w, raw, refused):
    a = schools[0]
    with school_scope(a.pk):
        primary = SchoolClass.objects.get(name="3A")
    w.update({"3A": primary, "chi_": w["chi"]})
    refused("conductrating_secondary_level", a, lambda: raw("chi", klass="3A"))


def test_a_rating_is_for_a_student_in_the_class_on_the_terms_day(schools, w, raw, rated, refused):
    a = schools[0]
    rated("an")
    refused(NOT_IN_CLASS, a, lambda: raw("dung"))  # left three days ago, while HK I runs
    refused(NOT_IN_CLASS, a, lambda: raw("binh"))  # another class
    refused(NOT_IN_CLASS, a, lambda: raw("an", term="hk2"))  # HK II has not started


def test_a_student_who_left_after_the_term_ended_is_still_rated_for_it(
    schools, w, semester_two, raw, rated, refused
):
    rated("dung")
    rated("an", term="hk2")
    refused(NOT_IN_CLASS, schools[0], lambda: raw("dung", term="hk2"))


def test_after_a_class_change_the_class_they_are_in_rates_them(schools, w, raw, rated, refused):
    a = schools[0]
    with school_scope(a.pk):
        move(a, w, "an")
    refused(NOT_IN_CLASS, a, lambda: raw("an"))
    rated("an", klass="7B")


def test_a_carried_rating_is_for_a_later_terms_arrival(
    schools, w, semester_two, raw, rated, refused
):
    a = schools[0]
    rated("eve", carried=True)
    refused(NOT_IN_CLASS, a, lambda: raw("eve"))  # not here in HK I: only a carried one
    refused(NOT_IN_CLASS, a, lambda: raw("an", carried=True))  # no arrival
    refused(NOT_IN_CLASS, a, lambda: raw("dung", carried=True))
    refused(NOT_IN_CLASS, a, lambda: raw("eve", term="hk2", carried=True))  # arrived during it
    refused(NOT_IN_CLASS, a, lambda: raw("eve", klass="7B", carried=True))  # arrived in 7A


def test_an_arrival_between_the_two_terms_takes_a_carried_rating(
    schools, w, semester_two, rated, lock, raw, refused
):
    with school_scope(schools[0].pk):
        Term.objects.filter(pk=w["hk2"].pk).update(starts_on=TODAY - DAY)  # Eve came before it
    rated("eve", carried=True)
    lock("hk2")
    refused("conductrating_semester_open", schools[0], lambda: raw("eve", carried=True))


def test_an_arrival_during_the_term_takes_no_carried_rating(schools, w, raw, refused):
    refused(NOT_IN_CLASS, schools[0], lambda: raw("eve", carried=True))


def test_a_student_the_school_had_during_the_term_takes_no_carried_rating(
    schools, w, semester_two, raw, refused
):
    a = schools[0]
    with school_scope(a.pk):
        # Fay was in 7B during HK I, and came back to 7A as a transfer in during HK II
        w["fay"] = make_student(a, "Fay")
        for klass, start, end, started, ended in (
            ("7B", w["year"].starts_on, TODAY - 12 * DAY, "new_year", "transfer_out"),
            ("7A", TODAY - 3 * DAY, None, "transfer_in", None),
        ):
            Enrollment.objects.create(
                school=a,
                student=w["fay"],
                school_year=w["year"],
                school_class=w[klass],
                valid_from=start,
                valid_to=end,
                reason_started=started,
                reason_ended=ended,
            )
    refused(NOT_IN_CLASS, a, lambda: raw("fay", carried=True))


def test_a_locked_semester_takes_no_rating(
    schools, w, semester_two, raw, rated, lock, unlock, refused
):
    a = schools[0]
    locked = "conductrating_semester_open"
    lock("hk1")
    refused(locked, a, lambda: raw("an"))
    rated("an", term="hk2")
    rated("eve", carried=True)  # HK I is closed by then: the arrival's term decides
    lock("hk2")
    refused(locked, a, lambda: raw("an", term="hk2"))
    refused(locked, a, lambda: raw("eve", carried=True))
    unlock("hk2")
    rated("an", term="hk2")
    refused(locked, a, lambda: raw("an"))


EARLY = "conductexception_after_failed_year"


def test_an_exception_waits_for_the_lock_and_a_failed_year(
    schools, w, semester_two, rated, raw_exception, lock, refused
):
    a = schools[0]
    rated("an", "fail", term="hk2")
    rated("bao", "good", term="hk2")
    lock("hk1")
    refused(EARLY, a, lambda: raw_exception("an"))  # semester 2 is still open
    lock("hk2")
    refused(EARLY, a, lambda: raw_exception("bao"))  # not Chưa đạt
    refused(EARLY, a, lambda: raw_exception("eve"))  # not rated
    with school_scope(a.pk):
        raw_exception("an")
        raw_exception("an", level="fail")  # undoes it


def test_an_exception_is_of_the_class_the_student_is_in(
    schools, w, semester_two, rated, raw_exception, lock, refused
):
    rated("an", "fail", term="hk2")
    lock("hk2", "7B")
    refused(EARLY, schools[0], lambda: raw_exception("an", klass="7B"))


def test_levels_are_known_and_an_exception_has_a_reason(
    schools, w, semester_two, raw, rated, raw_exception, lock, refused
):
    a = schools[0]
    refused("conductrating_level_is_known", a, lambda: raw("an", "excellent"))
    rated("an", "fail", term="hk2")
    lock("hk2")
    refused("conductexception_level_is_known", a, lambda: raw_exception("an", level="x"))
    refused("conductexception_reason_not_blank", a, lambda: raw_exception("an", reason="  "))


def test_ratings_and_exceptions_are_append_only(
    schools, w, semester_two, rated, raw_exception, lock
):
    a = schools[0]
    rated("an", "fail", term="hk2")
    lock("hk2")
    with school_scope(a.pk):
        raw_exception("an")
    for model in (ConductRating, ConductException):
        for write in (lambda rows: rows.update(level="good"), lambda rows: rows.delete()):
            with pytest.raises(ProgrammingError, match="permission denied"), school_scope(a.pk):
                write(model.objects.all())


def test_the_audit_log_holds_no_level_comment_or_reason(
    schools, w, semester_two, rated, raw_exception, lock
):
    a = schools[0]
    rated("an", "fail", term="hk2", comment="secret comment")
    lock("hk2")
    with school_scope(a.pk):
        raw_exception("an", reason="secret reason")
        for table in ("grades_conductrating", "grades_conductexception"):
            (event,) = AuditEvent.objects.filter(target_table=table)
            assert event.action == "insert"
            assert not {"level", "comment", "reason"} & set(event.details), table
        (rating,) = AuditEvent.objects.filter(target_table="grades_conductrating")
        assert rating.details["student_id"] == w["an"].pk
        # that an exception exists says who failed: the log names the row, not the student
        (event,) = AuditEvent.objects.filter(target_table="grades_conductexception")
        assert "student_id" not in event.details
        assert event.target_id == ConductException.objects.get().pk


def test_another_school_sees_no_conduct(schools, w, rated):
    rated("an")
    with school_scope(schools[1].pk):
        assert not ConductRating.objects.exists()


def test_the_migrations_reverse(schools):
    def exists():
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT to_regclass('grades_conductrating') IS NOT NULL,"
                " to_regclass('grades_conductexception') IS NOT NULL,"
                " (SELECT count(*) FROM pg_proc WHERE proname LIKE 'conduct%%')"
            )
            return cursor.fetchone()

    with owner_role():
        try:
            latest = exists()
            call_command("migrate", "grades", "0008", verbosity=0)
            assert exists() == (False, False, 0)
            call_command("migrate", "schools", "0011", verbosity=0)
            call_command("migrate", verbosity=0)
            assert exists() == latest == (True, True, 2)
        finally:
            call_command("migrate", verbosity=0)


# --- the API ----------------------------------------------------------------------------------

BOARD, HOMEROOM = "board@example.com", "alice@example.com"


@pytest.fixture
def sheet(w, call, client_of):
    """`sheet(term="hk1")`: the class's sheet as alice (the response)."""

    def get(term="hk1", klass="7A", who=HOMEROOM):
        query = f"term={w[term].pk}&school_class={w[klass].pk}"
        return call(client_of(who), "get", f"conduct/?{query}")

    return get


@pytest.fixture
def rows(sheet):
    """`rows(term="hk1")`: {student name: its row}."""

    def get(*args, **kwargs):
        response = sheet(*args, **kwargs)
        assert response.status_code == 200, response.content
        return {row["name"]: row for row in response.json()["students"]}

    return get


@pytest.fixture
def row(w):
    """`row("an", "good")`: one rating of a PUT."""

    def make(student, level="good", comment="", expected=None, carried_term=None):
        given = {"student": w[student].pk, "level": level, "comment": comment}
        if carried_term:
            given["carried_term"] = w[carried_term].pk
        return {**given, "expected": expected}

    return make


@pytest.fixture
def put(w, call, client_of):
    def send(*ratings, term="hk1", klass="7A", who=HOMEROOM):
        body = {"term": w[term].pk, "school_class": w[klass].pk, "ratings": list(ratings)}
        return call(client_of(who), "put", "conduct/", body)

    return send


@pytest.fixture
def history(w, call, client_of):
    def get(student, term="hk1", klass="7A", who=HOMEROOM):
        query = f"term={w[term].pk}&school_class={w[klass].pk}&student={w[student].pk}"
        return call(client_of(who), "get", f"conduct/history/?{query}")

    return get


@pytest.fixture
def except_(w, call, client_of):
    def post(student="an", level="pass", klass="7A", reason="Đã rèn luyện hè", who=BOARD):
        body = {"school_class": w[klass].pk, "student": w[student].pk, "level": level}
        if reason is not None:
            body["reason"] = reason
        return call(client_of(who), "post", "conduct/exceptions/", body)

    return post


@pytest.fixture
def homeroom_7b(schools, w):
    """t3 is 7B's homeroom teacher."""
    with school_scope(schools[0].pk):
        RoleAssignment.objects.create(
            school=schools[0],
            membership=w["t3"],
            role=RoleAssignment.Role.HOMEROOM_TEACHER,
            school_year=w["year"],
            school_class=w["7B"],
            valid_from=TODAY - 30 * DAY,
        )
    return "t3@example.com"


def stored(school):
    """Every rating of the School as (student, level, carried), oldest first."""
    with school_scope(school.pk):
        return list(ConductRating.objects.order_by("id").values_list("student", "level", "carried"))


def test_the_sheet_lists_the_terms_students(w, sheet, rows):
    body = sheet().json()
    assert {k: body[k] for k in body if k not in ("students", "terms")} == {
        "class_name": "7A",
        "term": w["hk1"].pk,
        "locked": False,
        "can_rate": True,
        "can_except": False,
        "last_term": False,
    }
    assert [s["name"] for s in body["students"]] == ["An", "Bao", "Dung", "Eve"]
    assert body["students"][0] == {
        "id": w["an"].pk,
        "name": "An",
        "left_on": None,
        "rateable": True,
        "rating": None,
        "first_semester": None,
        "year": None,
    }
    dung = rows()["Dung"]
    assert (dung["rateable"], dung["left_on"]) == (False, str(TODAY - 3 * DAY))
    # HK II has not started: nobody is rated for it yet
    assert not any(s["rateable"] for s in rows("hk2").values())


def test_the_homeroom_teacher_saves_and_only_changes_are_written(schools, w, put, row, rows):
    response = put(row("an", "good", "Chăm ngoan"), row("bao", "pass"))
    assert response.status_code == 200, response.content
    an = rows()["An"]["rating"]
    assert (an["level"], an["comment"], an["rated_by_name"]) == ("good", "Chăm ngoan", "Alice")
    assert [s["name"] for s in response.json()["students"] if s["rating"]] == ["An", "Bao"]
    response = put(
        row("an", "good", "Chăm ngoan", expected=an["id"]),
        row("bao", "fair", expected=rows()["Bao"]["rating"]["id"]),
    )
    assert response.status_code == 200, response.content
    assert stored(schools[0]) == [
        (w["an"].pk, "good", False),
        (w["bao"].pk, "pass", False),
        (w["bao"].pk, "fair", False),
    ]


def test_a_save_is_refused_whole_and_names_each_row(schools, w, put, row):
    assert put(row("an")).status_code == 200
    response = put(
        row("an", "fail"),  # `expected` is stale
        row("bao"),
        row("dung"),
        row("binh"),
        row("eve", carried_term="hk1"),  # HK I is not an earlier term of HK I
    )
    assert (response.status_code, response.json()) == (
        400,
        {
            "ratings": [
                {"student": w["an"].pk, "code": "conflict"},
                {"student": w["dung"].pk, "code": "not_in_class"},
                {"student": w["binh"].pk, "code": "not_in_class"},
                {"student": w["eve"].pk, "code": "not_arrived"},
            ]
        },
    )
    assert stored(schools[0]) == [(w["an"].pk, "good", False)]
    response = put(row("bao"), row("bao", "fair"))
    assert (response.status_code, response.json()) == (400, {"ratings": ["duplicate"]})


def test_semester_2_shows_semester_1_and_the_year(schools, w, semester_two, rated, put, row, rows):
    rated("an", "good")
    assert put(row("an", "fair"), row("bao", "good"), term="hk2").status_code == 200
    found = rows("hk2")
    an = found["An"]
    assert (an["first_semester"]["level"], an["first_semester"]["carried"]) == ("good", False)
    assert an["first_semester"]["can_carry"] is False
    assert an["year"] == {"level": "fair", "state": "final", "reason": None, "exception": None}
    assert (found["Bao"]["year"]["state"], found["Bao"]["year"]["reason"]) == (
        "missing",
        "no_first",
    )
    assert found["Eve"]["first_semester"] == {
        "id": None,
        "level": None,
        "carried": False,
        "can_carry": True,
    }
    assert (found["Dung"]["rateable"], found["Dung"]["left_on"]) == (False, str(TODAY - 3 * DAY))


def test_an_arrivals_first_semester_is_carried_even_while_it_is_locked(
    schools, w, semester_two, lock, put, row, rows
):
    lock("hk1")
    response = put(row("eve", "good", carried_term="hk1"), row("eve", "pass"), term="hk2")
    assert response.status_code == 200, response.content
    eve = rows("hk2")["Eve"]
    assert (eve["first_semester"]["level"], eve["first_semester"]["carried"]) == ("good", True)
    assert eve["year"]["level"] == "fair"
    assert (
        put(
            row("eve", "fair", carried_term="hk1", expected=eve["first_semester"]["id"]), term="hk2"
        ).status_code
        == 200
    )
    response = put(row("an", carried_term="hk1"), term="hk2")
    assert response.json() == {"ratings": [{"student": w["an"].pk, "code": "not_arrived"}]}
    lock("hk2")
    response = put(row("eve", carried_term="hk1"), term="hk2")
    assert (response.status_code, response.json()) == (400, {"status": ["semester_locked"]})


def test_a_locked_semester_is_read_only(w, lock, put, row, sheet):
    lock("hk1")
    response = put(row("an"))
    assert (response.status_code, response.json()) == (400, {"status": ["semester_locked"]})
    assert sheet().json()["locked"] is True


def test_a_class_change_keeps_semester_1_and_hides_the_new_classs_rating(
    schools, w, semester_two, rated, homeroom_7b, put, row, rows, history
):
    a = schools[0]
    rated("an", "good", comment="of 7A")
    rated("an", "good", term="hk2")
    with school_scope(a.pk):
        move(a, w, "an")
    an = rows("hk2", "7B", who=homeroom_7b)["An"]
    assert an["first_semester"]["level"] == "good"
    # the same level and comment saved by the new class is its own row
    response = put(
        row("an", "good", expected=an["rating"]["id"]), term="hk2", klass="7B", who=homeroom_7b
    )
    assert response.status_code == 200, response.content
    assert len(stored(a)) == 3
    old = rows("hk2")["An"]
    assert (old["rateable"], old["rating"]) == (False, None)
    assert [r["comment"] for r in history("an").json()] == ["of 7A"]
    assert len(history("an", "hk2").json()) == 1
    assert len(history("an", "hk2", "7B", who=homeroom_7b).json()) == 2


def test_the_history_is_every_row_of_the_classs_student(schools, w, put, row, rows, rated, history):
    assert put(row("an", "pass", "một")).status_code == 200
    first = rows()["An"]["rating"]["id"]
    assert put(row("an", "good", "hai", expected=first)).status_code == 200
    found = history("an").json()
    assert [(r["level"], r["comment"], r["carried"], r["rated_by_name"]) for r in found] == [
        ("pass", "một", False, "Alice"),
        ("good", "hai", False, "Alice"),
    ]
    rated("binh", klass="7B")
    assert history("binh").json() == []  # not alice's student


def test_the_board_enters_an_exception_after_a_failed_year(
    schools, w, semester_two, rated, lock, unlock, board_member, except_, rows, put, row
):
    rated("an", "good")
    rated("an", "fail", term="hk2")
    rated("bao", "good", term="hk2")
    response = except_()
    assert (response.status_code, response.json()) == (400, {"status": ["semester_open"]})
    lock("hk2")
    response = except_("bao")
    assert (response.status_code, response.json()) == (400, {"student": ["year_not_failed"]})
    for reason in (None, "  "):
        response = except_(reason=reason)
        assert (response.status_code, response.json()) == (400, {"reason": ["required"]})
    response = except_()
    assert response.status_code == 201, response.content
    assert (response.json()["level"], response.json()["by_name"]) == ("pass", "Board")
    year = rows("hk2", who=BOARD)["An"]["year"]
    assert (year["level"], year["state"]) == ("pass", "final")
    assert year["exception"]["reason"] == "Đã rèn luyện hè"
    assert except_(level="fail").status_code == 201  # undone
    assert rows("hk2")["An"]["year"]["level"] == "fail"
    assert except_().status_code == 201
    unlock("hk2")  # re-rated: the year is no longer Chưa đạt, the exception is ignored
    current = rows("hk2")["An"]["rating"]["id"]
    assert put(row("an", "good", expected=current), term="hk2").status_code == 200
    year = rows("hk2")["An"]["year"]
    assert (year["level"], year["exception"]) == ("good", None)


def test_the_sheet_names_the_class_and_its_years_terms_for_whoever_reads_it(w, board_member, sheet):
    listed = [{"id": w[term].pk, "name": w[term].name} for term in ("hk1", "hk2")]
    assert sheet("hk2").json()["terms"] == listed
    read = sheet(who=BOARD).json()
    assert (read["class_name"], read["terms"]) == ("7A", listed)


def test_without_a_term_the_sheet_is_of_the_latest_started_one(
    schools, w, semester_two, call, client_of
):
    def asked():
        response = call(client_of(HOMEROOM), "get", f"conduct/?school_class={w['7A'].pk}")
        assert response.status_code == 200, response.content
        return response.json()["term"]

    assert asked() == w["hk2"].pk
    with school_scope(schools[0].pk):  # neither has started: the first
        Term.objects.filter(pk=w["hk2"].pk).update(starts_on=TODAY + 3 * DAY)
        Term.objects.filter(pk=w["hk1"].pk).update(starts_on=TODAY + DAY, ends_on=TODAY + 2 * DAY)
    assert asked() == w["hk1"].pk


def test_a_year_without_terms_has_an_empty_sheet(schools, w, board_member, call, client_of):
    a = schools[0]
    with school_scope(a.pk):
        later = SchoolYear.objects.create(
            school=a,
            name="next",
            starts_on=w["year"].ends_on + DAY,
            ends_on=w["year"].ends_on + 300 * DAY,
        )
        klass = SchoolClass.objects.create(
            school=a, school_year=later, grade=w["7A"].grade, name="8A"
        )
    response = call(client_of(BOARD), "get", f"conduct/?school_class={klass.pk}")
    assert response.status_code == 200, response.content
    body = response.json()
    assert (body["class_name"], body["term"], body["terms"], body["students"]) == (
        "8A",
        None,
        [],
        [],
    )


def test_only_the_classs_homeroom_teacher_rates_and_only_the_board_excepts(
    schools, w, homeroom_7b, board_member, guardian_of_an, sheet, put, row, history, except_
):
    a = schools[0]
    account = make_account("an@example.com", display_name="An")
    with school_scope(a.pk):
        membership = make_membership(a, account)
        Student.objects.filter(pk=w["an"].pk).update(membership=membership)
    outsiders = (homeroom_7b, "t1@example.com", "admin-a@example.com", "an@example.com")
    for who in (*outsiders, guardian_of_an):
        assert sheet(who=who).status_code == 403, who
        assert history("an", who=who).status_code == 403, who
        assert put(row("an"), who=who).status_code == 403, who
        assert except_(who=who).status_code == 403, who
    read = sheet(who=BOARD)
    assert (read.status_code, read.json()["can_rate"], read.json()["can_except"]) == (
        200,
        False,
        True,
    )
    assert history("an", who=BOARD).status_code == 200
    assert put(row("an"), who=BOARD).status_code == 403
    assert except_(who=HOMEROOM).status_code == 403
    assert stored(a) == []


def test_a_method_a_view_lacks_is_not_allowed(board_member, call, client_of):
    client = client_of(BOARD)
    assert call(client, "get", "conduct/exceptions/").status_code == 405
    assert call(client, "post", "conduct/history/", {}).status_code == 405


def test_conduct_is_of_a_secondary_class_and_a_term_of_its_year(
    schools, w, board_member, sheet, call, client_of
):
    a = schools[0]
    with school_scope(a.pk):
        w["3A"] = SchoolClass.objects.get(name="3A")
        later = SchoolYear.objects.create(
            school=a,
            name="next",
            starts_on=w["year"].ends_on + DAY,
            ends_on=w["year"].ends_on + 300 * DAY,
        )
        w["other"] = Term.objects.create(
            school=a,
            school_year=later,
            name="HK I",
            starts_on=later.starts_on,
            ends_on=later.ends_on,
        )
    response = sheet(klass="3A", who=BOARD)
    assert (response.status_code, response.json()) == (400, {"school_class": ["not_secondary"]})
    response = sheet("other", who=BOARD)
    assert (response.status_code, response.json()) == (400, {"term": ["not_in_class_year"]})


RATE_SQL = (
    "INSERT INTO grades_conductrating"
    " (school_id, school_year_id, term_id, school_class_id, student_id, level, comment, carried,"
    " rated_by_id) VALUES (%s, %s, %s, %s, %s, 'pass', '', false, %s)"
)
LOCK_SQL = (
    "INSERT INTO grades_semesterlockstep"
    " (school_id, school_year_id, term_id, school_class_id, action, by_id, reason)"
    " VALUES (%s, %s, %s, %s, 'lock', %s, '')"
)


def test_a_save_that_waited_behind_another_is_a_conflict(schools, w, put, row, app_conn, lock_wait):
    a = schools[0]
    # the other write holds the class (the trigger): the save waits, then reads its row
    ids = [a.pk, w["year"].pk, w["hk1"].pk, w["7A"].pk, w["an"].pk, w["t1"].pk]
    response = behind(app_conn, lock_wait, a, RATE_SQL, ids, lambda: put(row("an")))
    assert response.json() == {"ratings": [{"student": w["an"].pk, "code": "conflict"}]}
    assert stored(a) == [(w["an"].pk, "pass", False)]


def test_a_save_that_waited_behind_a_lock_is_refused(
    schools, w, lock, unlock, put, row, app_conn, lock_wait
):
    a = schools[0]
    lock("hk1")  # the books the lock waits for
    unlock("hk1")
    response = behind(
        app_conn,
        lock_wait,
        a,
        LOCK_SQL,
        [a.pk, w["year"].pk, w["hk1"].pk, w["7A"].pk, w["t1"].pk],
        lambda: put(row("an")),
    )
    assert (response.status_code, response.json()) == (400, {"status": ["semester_locked"]})
    assert stored(a) == []


def test_the_sheet_takes_a_fixed_number_of_queries(
    schools, w, semester_two, rated, raw_exception, lock, unlock, board_member, sheet
):
    a = schools[0]

    def count():
        with CaptureQueriesContext(connection) as queries:
            response = sheet("hk2", who=BOARD)
        assert response.status_code == 200, response.content
        students = response.json()["students"]
        excepted = [s for s in students if s["year"] and s["year"]["exception"]]
        return len(queries), len(students), len(excepted)

    def except_for(*names):
        with school_scope(a.pk):
            for name in names:
                raw_exception(name)

    rated("an", "good")
    rated("an", "fail", term="hk2")
    lock("hk2")
    except_for("an")
    few, four, one = count()
    unlock("hk2")
    names = [f"new {n:02}" for n in range(20)]
    for name in names:
        with school_scope(a.pk):
            w[name] = make_student(a, name)
            Enrollment.objects.create(
                school=a,
                student=w[name],
                school_year=w["year"],
                school_class=w["7A"],
                valid_from=TODAY - 3 * DAY,
                reason_started=Enrollment.ReasonStarted.TRANSFER_IN,
            )
        rated(name, "good", carried=True)
        rated(name, "fail", term="hk2")
    lock("hk2")
    except_for(*names)
    many, all_of_them, excepted = count()
    assert (four, one, all_of_them, excepted) == (4, 1, 24, 21)
    assert many == few


def test_the_lock_list_counts_the_unrated(
    schools, w, semester_two, rated, board_member, call, client_of
):
    def unrated(term):
        response = call(client_of(BOARD), "get", f"semester-locks/?term={w[term].pk}")
        assert response.status_code == 200, response.content
        return {e["class_name"]: e["unrated"] for e in response.json()}

    assert unrated("hk1") == {"7A": 3, "7B": 1}  # An, Bao, Dung
    rated("an")
    rated("eve", carried=True)
    assert unrated("hk1") == {"7A": 2, "7B": 1}
    assert unrated("hk2") == {"7A": 3, "7B": 1}  # An, Bao, Eve
    with school_scope(schools[0].pk):
        Term.objects.filter(pk=w["hk2"].pk).update(starts_on=TODAY + DAY)
    assert unrated("hk2") == {"7A": 0, "7B": 0}  # not started


# --- the exception and the carried rating follow the student's class -----------------------------

UNLOCK_SQL = (
    "INSERT INTO grades_semesterlockstep"
    " (school_id, school_year_id, term_id, school_class_id, action, by_id, reason)"
    " VALUES (%s, %s, %s, %s, 'unlock', %s, 'x')"
)
END_SQL = (
    "UPDATE schools_enrollment SET valid_to = %s, reason_ended = 'class_change'"
    " WHERE student_id = %s AND valid_to IS NULL"
)


# What each takes first, and then: the import its students in the order of their ids, and their
# enrollments; closing the year the year, and its enrollments.
beside = pytest.mark.parametrize(
    ("first", "then"),
    [
        (
            "SELECT 1 FROM schools_student WHERE id = %(an)s FOR UPDATE",
            "SELECT 1 FROM schools_student s JOIN schools_enrollment e ON e.student_id = s.id"
            " WHERE s.id IN (%(an)s, %(bao)s) FOR UPDATE",
        ),
        (
            "SELECT 1 FROM schools_schoolyear WHERE id = %(year)s FOR UPDATE",
            "SELECT 1 FROM schools_enrollment WHERE school_year_id = %(year)s FOR UPDATE",
        ),
    ],
    ids=["a student import", "closing the year"],
)


@beside
def test_a_save_never_deadlocks_with(schools, w, put, row, app_conn, lock_wait, first, then):
    ids = {key: w[key].pk for key in ("an", "bao", "year")}
    assert ids["an"] < ids["bao"]
    save = lambda: put(row("bao"), row("an"))  # noqa: E731
    response = behind(app_conn, lock_wait, schools[0], first, ids, save, then=(then, ids))
    assert response.status_code == 200, response.json()


def refusal(school, make):
    """The constraint that refuses `make()`, for a thread; None when it is written."""
    try:
        with school_scope(school.pk):
            make()
    except IntegrityError as error:
        return error.__cause__.diag.constraint_name
    return None


@pytest.fixture
def failed_year(semester_two, rated, lock):
    """An: semester 1 Tốt, semester 2 Chưa đạt, both rated by 7A; semester 2 locked for 7A."""
    rated("an", "good")
    rated("an", "fail", term="hk2")
    lock("hk2")


def test_an_exception_that_waited_behind_an_unlock_is_refused(
    schools, w, failed_year, board_member, except_, app_conn, lock_wait
):
    a = schools[0]
    ids = [a.pk, w["year"].pk, w["hk2"].pk, w["7A"].pk, w["t1"].pk]
    response = behind(app_conn, lock_wait, a, UNLOCK_SQL, ids, except_)
    assert (response.status_code, response.json()) == (400, {"status": ["semester_open"]})


@beside
def test_an_exception_never_deadlocks_with(
    schools, w, failed_year, board_member, except_, app_conn, lock_wait, first, then
):
    ids = {key: w[key].pk for key in ("an", "bao", "year")}
    response = behind(app_conn, lock_wait, schools[0], first, ids, except_, then=(then, ids))
    assert response.status_code == 201, response.json()


def test_an_exception_insert_waits_for_an_unlock_in_progress(
    schools, w, failed_year, raw_exception, app_conn, lock_wait
):
    a = schools[0]
    ids = [a.pk, w["year"].pk, w["hk2"].pk, w["7A"].pk, w["t1"].pk]
    insert = lambda: refusal(a, lambda: raw_exception("an"))  # noqa: E731
    assert behind(app_conn, lock_wait, a, UNLOCK_SQL, ids, insert) == EARLY


def test_an_exception_insert_waits_for_a_class_change_in_progress(
    schools, w, failed_year, raw_exception, app_conn, lock_wait
):
    a = schools[0]
    insert = lambda: refusal(a, lambda: raw_exception("an"))  # noqa: E731
    ids = [TODAY - DAY, w["an"].pk]
    assert behind(app_conn, lock_wait, a, END_SQL, ids, insert) == EARLY


def test_after_a_move_inside_the_term_the_new_class_excepts_the_year(
    schools, w, failed_year, lock, board_member, except_, raw_exception, rows, refused,
    call, client_of,
):  # fmt: skip
    a = schools[0]
    with school_scope(a.pk):
        move(a, w, "an")
    lock("hk2", "7B")
    response = except_()  # 7A, which wrote the rating
    assert (response.status_code, response.json()) == (400, {"student": ["year_not_failed"]})
    refused(EARLY, a, lambda: raw_exception("an"))
    assert except_(klass="7B").status_code == 201
    assert rows("hk2", who=BOARD)["An"]["year"] is None
    year = rows("hk2", "7B", who=BOARD)["An"]["year"]
    assert (year["level"], year["exception"]["level"]) == ("pass", "pass")
    # 7A's rating is the one that counts for 7B's list of the unrated too (Binh is left)
    response = call(client_of(BOARD), "get", f"semester-locks/?term={w['hk2'].pk}")
    assert {e["class_name"]: e["unrated"] for e in response.json()}["7B"] == 1


def test_a_student_who_left_before_the_term_ended_takes_no_exception(
    schools, w, failed_year, board_member, except_, raw_exception, rows, refused
):
    a = schools[0]
    with school_scope(a.pk):
        Enrollment.objects.filter(student=w["an"]).update(
            valid_to=TODAY - DAY, reason_ended=Enrollment.ReasonEnded.TRANSFER_OUT
        )
    response = except_()
    assert (response.status_code, response.json()) == (400, {"student": ["year_not_failed"]})
    refused(EARLY, a, lambda: raw_exception("an"))
    assert rows("hk2")["An"]["year"] is None
    with school_scope(a.pk):  # the term was over before they left: the summer case
        Term.objects.filter(pk=w["hk2"].pk).update(ends_on=TODAY - 2 * DAY)
    assert except_().status_code == 201


def test_an_exception_needs_a_year_the_table_fails(
    schools, w, semester_two, rated, lock, board_member, except_
):
    rated("an", "fail", term="hk2")  # no semester 1: the year is missing, not Chưa đạt
    lock("hk2")
    response = except_()
    assert (response.status_code, response.json()) == (400, {"student": ["year_not_failed"]})


def test_a_year_without_two_terms_takes_no_exception(
    schools, w, semester_two, rated, lock, board_member, except_
):
    a = schools[0]
    with school_scope(a.pk):
        Term.objects.filter(pk=w["hk2"].pk).update(ends_on=TODAY - DAY)
        w["hk3"] = Term.objects.create(
            school=a,
            school_year=w["year"],
            name="HK III",
            starts_on=TODAY,
            ends_on=w["year"].ends_on,
        )
    rated("an", "fail")
    rated("an", "fail", term="hk3")
    lock("hk3")
    response = except_()
    assert (response.status_code, response.json()) == (400, {"student": ["year_not_failed"]})


def test_an_exception_older_than_the_rating_no_longer_applies(
    schools, w, failed_year, rated, lock, unlock, board_member, except_, rows
):
    assert except_().status_code == 201
    unlock("hk2")
    rated("an", "good", term="hk2")
    rated("an", "fail", term="hk2")
    lock("hk2")
    year = rows("hk2")["An"]["year"]
    assert (year["level"], year["exception"]) == ("fail", None)
    assert except_().status_code == 201  # entered again, after that rating
    assert rows("hk2")["An"]["year"]["level"] == "pass"


def test_after_a_class_change_the_new_class_carries_an_arrivals_semester_1(
    schools, w, semester_two, homeroom_7b, lock, raw, rated, refused, put, row, rows
):
    a = schools[0]
    lock("hk1")
    with school_scope(a.pk):
        move(a, w, "eve")  # arrived in 7A, now in 7B
    refused(NOT_IN_CLASS, a, lambda: raw("eve", carried=True))
    response = put(row("eve", carried_term="hk1"), term="hk2")
    assert response.json() == {"ratings": [{"student": w["eve"].pk, "code": "not_arrived"}]}
    assert rows("hk2")["Eve"]["first_semester"]["can_carry"] is False
    new = {"klass": "7B", "who": homeroom_7b}
    assert rows("hk2", **new)["Eve"]["first_semester"]["can_carry"] is True
    response = put(row("eve", carried_term="hk1"), term="hk2", **new)
    assert response.status_code == 200, response.content
    lock("hk2", "7A")  # the old class's lock does not decide
    rated("eve", "fair", klass="7B", carried=True)
    lock("hk2", "7B")
    refused("conductrating_semester_open", a, lambda: raw("eve", klass="7B", carried=True))
    refused(NOT_IN_CLASS, a, lambda: raw("eve", carried=True))
