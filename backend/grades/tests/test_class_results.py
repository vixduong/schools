"""The class results endpoint (docs/slices/1b-slice-4.md, Part A): what a rating is calculated from,
when there is none, and who reads it. The calculation itself is in `test_ratings.py`."""

import json
from decimal import Decimal
from pathlib import Path

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext

from accounts.models import RoleAssignment
from grades.models import (
    CarriedResult,
    ConductException,
    ConductRating,
    Gradebook,
    GradebookColumn,
    GradebookStep,
    ScoreEntry,
    SemesterLockStep,
)
from grades.results_data import absent_sessions
from schools.models import (
    AssessmentProfileVersion,
    Enrollment,
    SchoolClass,
    Student,
    SubjectLoad,
    Term,
)
from schools.tests.factories import make_membership, make_student, make_subject
from tenancy.rls import school_scope
from testing import B, enroll, make_account, owner_role, sign_in
from timetable.models import AttendanceMark, BellPeriod, TimetableEntry

from .conftest import DAY, TODAY, teach

CASES = json.loads((Path(__file__).parent / "fixtures" / "ratings_cases.json").read_text())
BOARD, HOMEROOM = "board@example.com", "alice@example.com"
MORE = ("s2", "s3", "s4", "s5", "s6", "s7")
SUBJECTS = ("math", *MORE, "pe")  # seven scored and one comment-only


@pytest.fixture
def r(schools, w):
    """`w` with today inside HK II (HK I ended ten days ago) and six more scored subjects, every
    subject taught in 7A by t1 and in 7B by t2. HK I's last day had An, Bao and Dung in 7A; HK II
    has An, Bao and Eve (who arrived three days ago). Binh is in 7B."""
    a = schools[0]
    with school_scope(a.pk):
        Term.objects.filter(pk=w["hk1"].pk).update(ends_on=TODAY - 10 * DAY)
        Term.objects.filter(pk=w["hk2"].pk).update(starts_on=TODAY - 9 * DAY)
        w["hk1"].refresh_from_db()
        w["hk2"].refresh_from_db()
        for name in MORE:
            w[name] = make_subject(a, name)
            SubjectLoad.objects.create(
                school=a,
                school_year=w["year"],
                grade=w["7A"].grade,
                subject=w[name],
                periods_per_year=70,
            )
            teach(a, w["t1"], w[name], w["7A"])
        for name in (*MORE, "pe"):
            teach(a, w["t2"], w[name], w["7B"])
    return w


@pytest.fixture
def make_book(schools, r):
    """`make_book("math", "hk2", {"bao": "4.9"})`: a gradebook of one end-term column (so the
    average is that score) straight in the database, 8.0 or Đạt for everyone in the class but as
    given (None: no score), taken to `status`."""
    a = schools[0]

    def make(subject, term="hk2", scores=None, klass="7A", status="approved"):
        kind = r[subject].assessment
        with school_scope(a.pk):
            book = Gradebook.objects.create(
                school=a,
                school_year=r["year"],
                term=r[term],
                subject=r[subject],
                school_class=r[klass],
                profile_version=AssessmentProfileVersion.objects.get(level_kind="lower_secondary"),
                opened_by=r["t1"],
            )
            column = GradebookColumn.objects.create(
                school=a, gradebook=book, kind="end_term", index=1
            )
            given = {r[who].pk: score for who, score in (scores or {}).items()}
            present = Enrollment.objects.in_force(TODAY).filter(
                school_class=r[klass], valid_from__lte=r[term].ends_on
            )
            for pk in present.values_list("student_id", flat=True):
                score = given.get(pk, "8.0" if kind == "scored" else "pass")
                if score is not None:
                    ScoreEntry.objects.create(
                        school=a,
                        column=column,
                        student_id=pk,
                        entered_by=r["t1"],
                        **({"value": Decimal(score)} if kind == "scored" else {"result": score}),
                    )
            if status != "draft":
                step(a, book, "submit", r["t1"])
            if status == "approved":
                GradebookColumn.objects.filter(pk=column.pk).update(
                    released_at=book.opened_at, released_by=r["t1"]
                )
                step(a, book, "approve", r["t2"])

    return make


def step(school, book, action, by):
    GradebookStep.objects.create(school=school, gradebook=book, action=action, by=by)


@pytest.fixture
def make_books(r, make_book):
    """`make_books("hk1", "hk2", but={"s2"}, klass="7A", math={"bao": "4.9"})`: an approved book of
    every subject but those named, with the scores of `make_book`."""

    def make(*terms, but=(), klass="7A", **scores):
        for term in terms:
            for subject in SUBJECTS:
                if subject not in but:
                    make_book(subject, term, scores.get(subject), klass)

    return make


@pytest.fixture
def rate(schools, r):
    """`rate("good", "an", "bao", terms=("hk2",))`: conduct ratings straight in the database."""

    def make(level, *students, terms=("hk1", "hk2"), klass="7A", carried=False):
        with school_scope(schools[0].pk):
            for term in terms:
                for student in students:
                    ConductRating.objects.create(
                        school=schools[0],
                        school_year=r["year"],
                        term=r[term],
                        school_class=r[klass],
                        student=r[student],
                        level=level,
                        carried=carried,
                        rated_by=r["t1"],
                    )

    return make


@pytest.fixture
def results(r, call, client_of):
    """`results("hk2")`: the response, as alice."""

    def get(term="hk2", klass="7A", who=HOMEROOM):
        query = f"term={r[term].pk}&school_class={r[klass].pk}"
        return call(client_of(who), "get", f"class-results/?{query}")

    return get


@pytest.fixture
def rows(results):
    def get(*args, **kwargs):
        response = results(*args, **kwargs)
        assert response.status_code == 200, response.content
        return {row["name"]: row for row in response.json()["students"]}

    return get


@pytest.fixture
def edit_rules(r):
    """`edit_rules(lambda rules: rules.pop("awards"))`: on the Lower Secondary version."""

    def change(edit):
        with owner_role():
            version = AssessmentProfileVersion.objects.get(level_kind="lower_secondary")
            edit(version.rules)
            version.save(update_fields=["rules"])

    return change


def move(school, r, student, on):
    """From 7A to 7B: the first day in 7B is `on`."""
    Enrollment.objects.filter(student=r[student], school_class=r["7A"]).update(
        valid_to=on - DAY, reason_ended=Enrollment.ReasonEnded.CLASS_CHANGE
    )
    Enrollment.objects.create(
        school=school,
        student=r[student],
        school_year=r["year"],
        school_class=r["7B"],
        valid_from=on,
        reason_started=Enrollment.ReasonStarted.CLASS_CHANGE,
    )


def final(level, lifted=False):
    return {"state": "final", "reason": None, "level": level, "lifted": lifted, "missing": []}


def causes(learning):
    assert (learning["state"], learning["level"], learning["lifted"]) == (
        "insufficient",
        None,
        False,
    )
    return {m["subject_name"]: m["cause"] for m in learning["missing"]}


# --- a rated class ----------------------------------------------------------------------------


def test_the_last_term_shows_both_ratings_the_promotion_and_the_award(r, make_books, rate, results):
    make_books("hk1")
    make_books("hk2", math={"bao": "4.9"})
    rate("good", "an", "bao")
    response = results()
    assert response.status_code == 200, response.content
    body = response.json()
    assert (body["locked"], body["is_last_term"]) == (False, True)
    assert {(s["subject_name"], s["state"]) for s in body["subjects"]} == {
        (r[name].name, "approved") for name in SUBJECTS
    }
    found = {row["name"]: row for row in body["students"]}
    assert list(found) == ["An", "Bao", "Dung", "Eve"]
    an, bao = found["An"], found["Bao"]
    assert an["semester"] == {"learning": final("good"), "conduct": "good"}
    assert an["year"]["learning"] == final("good")
    assert (an["year"]["conduct"]["level"], an["year"]["absent_sessions"]) == ("good", 0)
    assert an["year"]["promotion"] == {"result": "promoted", "reasons": []}
    assert an["year"]["award"] == "good"
    assert (an["left_on"], an["arrived_on"]) == (None, None)
    # Case D in the semester. The year average is (8.0 + 2 x 4.9) / 3 = 5.9: Khá as it stands.
    assert bao["semester"]["learning"] == final("fair", lifted=True)
    assert bao["year"]["learning"] == final("fair")
    assert (bao["year"]["promotion"]["result"], bao["year"]["award"]) == ("promoted", None)
    (math,) = [a for a in bao["averages"] if a["subject"] == r["math"].pk]
    assert (math["semester"]["value"], math["year"]["value"]) == (4.9, 5.9)
    (pe,) = [a for a in an["averages"] if a["subject"] == r["pe"].pk]
    assert (pe["semester"]["result"], pe["year"]["result"]) == ("pass", "pass")


def test_an_earlier_term_shows_no_year(r, make_books, rate, results):
    make_books("hk1", s2={"an": "4.9"}, pe={"bao": "fail"})
    rate("fair", "an", terms=("hk1",))
    body = results("hk1").json()
    assert body["is_last_term"] is False
    found = {row["name"]: row for row in body["students"]}
    assert found["An"]["semester"] == {
        "learning": final("fair", lifted=True),
        "conduct": "fair",
    }
    assert found["Bao"]["semester"] == {
        "learning": final("fair", lifted=True),  # good without the comment-only one (case G)
        "conduct": None,
    }
    assert {row["year"] for row in body["students"]} == {None}
    # still here on HK I's last day, so not `left`; no score can be entered for him any more
    assert set(causes(found["Dung"]["semester"]["learning"]).values()) == {"missing"}


def test_a_failed_year_is_pending_and_an_exception_lifts_its_conduct(
    schools, r, make_books, rate, rows, results
):
    a = schools[0]
    make_books("hk1", "hk2")
    rate("good", "an", terms=("hk1",))
    rate("fail", "an", terms=("hk2",))
    assert rows()["An"]["year"]["promotion"] == {"result": "pending", "reasons": ["conduct"]}
    with school_scope(a.pk):
        for term in ("hk1", "hk2"):
            SemesterLockStep.objects.create(
                school=a,
                school_year=r["year"],
                term=r[term],
                school_class=r["7A"],
                action="lock",
                by=r["t1"],
            )
        ConductException.objects.create(
            school=a,
            school_year=r["year"],
            school_class=r["7A"],
            student=r["an"],
            level="pass",
            reason="secret",
            entered_by=r["t1"],
        )
    response = results()
    assert response.json()["locked"] is True
    year = next(s for s in response.json()["students"] if s["name"] == "An")["year"]
    assert (year["conduct"]["level"], year["conduct"]["excepted"]) == ("pass", True)
    assert year["promotion"] == {"result": "promoted", "reasons": []}
    assert year["award"] is None
    assert b"secret" not in response.content  # the reason stays on the conduct page


def test_a_year_with_a_conduct_exception_earns_no_award(schools, r, make_books, rate, rows):
    a = schools[0]
    make_books("hk1", "hk2")
    rate("good", "an", terms=("hk1",))
    rate("fail", "an", terms=("hk2",))
    with school_scope(a.pk):
        for term in ("hk1", "hk2"):
            SemesterLockStep.objects.create(
                school=a,
                school_year=r["year"],
                term=r[term],
                school_class=r["7A"],
                action="lock",
                by=r["t1"],
            )
        ConductException.objects.create(
            school=a,
            school_year=r["year"],
            school_class=r["7A"],
            student=r["an"],
            level="good",
            reason="trained",
            entered_by=r["t1"],
        )
    year = rows()["An"]["year"]
    assert year["learning"] == final("good")
    assert (year["conduct"]["level"], year["conduct"]["excepted"]) == ("good", True)
    assert year["promotion"] == {"result": "promoted", "reasons": []}
    assert year["award"] is None


# --- no rating --------------------------------------------------------------------------------


def test_each_cause_of_insufficient_names_its_subject(
    schools, r, make_book, make_books, rate, rows
):
    make_books("hk1")
    make_books("hk2", but={"math", "s2", "s3", "s4"})
    make_book("math", status="submitted")
    make_book("s2", status="draft")
    make_book("s3", scores={"bao": None}, status="draft")
    rate("good", "an", "bao")
    found = rows()
    open_books = {"MATH": "not_approved", "s2": "not_approved", "s4": "not_opened"}
    for part in ("semester", "year"):
        assert causes(found["An"][part]["learning"]) == {**open_books, "s3": "not_approved"}
        assert causes(found["Bao"][part]["learning"]) == {**open_books, "s3": "missing"}
    # no verdict without a learning rating: never "pending"
    assert found["An"]["year"]["conduct"]["level"] == "good"
    assert found["An"]["year"]["promotion"] == {"result": None, "reasons": []}
    assert found["An"]["year"]["award"] is None
    (s4,) = [a for a in found["An"]["averages"] if a["subject"] == r["s4"].pk]
    assert (s4["semester"], s4["year"]) == (None, None)


def test_a_year_without_conduct_has_no_verdict(r, make_books, rate, rows):
    make_books("hk1", "hk2")
    rate("good", "an", terms=("hk2",))
    year = rows()["An"]["year"]
    assert year["learning"] == final("good")
    assert (year["conduct"]["state"], year["conduct"]["reason"]) == ("missing", "no_first")
    assert (year["promotion"], year["award"]) == ({"result": None, "reasons": []}, None)


def test_the_year_waits_for_a_first_semester_book_that_is_not_approved(
    r, make_book, make_books, rows
):
    make_books("hk1", but={"math"})
    make_book("math", "hk1", status="submitted")
    make_books("hk2")
    an = rows()["An"]
    assert an["semester"]["learning"] == final("good")
    assert causes(an["year"]["learning"]) == {"MATH": "not_approved"}


def test_an_average_the_rules_cannot_give_is_a_cause(r, make_books, edit_rules, rows):
    make_books("hk1", "hk2")
    edit_rules(lambda rules: rules.pop("weights"))
    found = causes(rows()["An"]["semester"]["learning"])
    assert found == dict.fromkeys(("MATH", *MORE), "unavailable")


def unteach(school, r, subject, klass="7A", until=None):
    """The subject's teacher of the class from the start (never taught), or up to `until`."""
    with school_scope(school.pk):
        given = RoleAssignment.objects.filter(subject=r[subject], school_class=r[klass])
        if until is None:
            given.delete()
        else:
            given.update(valid_to=until)


def test_too_few_scored_subjects_give_no_rating(schools, r, make_books, rate, rows, results):
    for subject in ("s6", "s7"):
        unteach(schools[0], r, subject)
    make_books("hk1", "hk2", but={"s6", "s7"})
    rate("good", "an")
    an = rows()["An"]
    few = {**final(None), "state": "insufficient", "reason": "few_scored"}
    assert an["semester"]["learning"] == an["year"]["learning"] == few
    assert an["year"]["promotion"] == {"result": None, "reasons": []}
    assert an["year"]["award"] is None
    assert [s["subject_name"] for s in results().json()["not_taught"]] == ["s6", "s7"]


def test_subjects_not_taught_are_listed_once_for_the_class(schools, r, make_books, results):
    unteach(schools[0], r, "s7")
    make_books("hk1", "hk2", but={"s7"})
    for term in ("hk1", "hk2"):
        body = results(term).json()
        assert body["not_taught"] == [
            {
                "subject": r["s7"].pk,
                "subject_name": "s7",
                "gradebook": None,
                "state": "not_taught",
            }
        ]
        assert "s7" not in {s["subject_name"] for s in body["subjects"]}
    assert body["students"][0]["semester"]["learning"] == final("good")


def test_a_taught_subject_without_a_subject_load_blocks_the_verdict(
    schools, r, make_books, rate, rows, results
):
    a = schools[0]
    make_books("hk1", "hk2")
    rate("good", "an")
    with school_scope(a.pk):
        r["s8"] = make_subject(a, "s8")
        teach(a, r["t1"], r["s8"], r["7A"])
    an = rows()["An"]
    for part in ("semester", "year"):
        assert causes(an[part]["learning"]) == {"s8": "no_load"}
        assert len(an[part]["learning"]["missing"]) == 1
    assert an["year"]["promotion"] == {"result": None, "reasons": []}
    assert an["year"]["award"] is None
    assert results().json()["not_taught"] == []
    unteach(a, r, "s8", until=TODAY - 10 * DAY)  # in semester 1 only
    an = rows()["An"]
    assert an["semester"]["learning"] == final("good")
    assert causes(an["year"]["learning"]) == {"s8": "one_semester"}


def test_a_class_with_no_counted_subject_has_no_rating(schools, r, board_member, rows):
    with school_scope(schools[0].pk):
        r["7C"] = SchoolClass.objects.create(
            school=schools[0], school_year=r["year"], grade=r["7A"].grade, name="7C"
        )
        enroll(schools[0], make_student(schools[0], "Cuc"), r["7C"])
    cuc = rows(klass="7C", who=BOARD)["Cuc"]
    assert causes(cuc["semester"]["learning"]) == {}
    assert causes(cuc["year"]["learning"]) == {}


def test_a_subject_taught_only_in_semester_1_leaves_the_year_open(
    schools, r, make_books, rate, rows
):
    make_books("hk1")
    make_books("hk2", but={"s7"})
    rate("good", "an")
    with school_scope(schools[0].pk):
        RoleAssignment.objects.filter(subject=r["s7"], school_class=r["7A"]).update(
            valid_to=TODAY - 10 * DAY
        )
    an = rows()["An"]
    assert an["semester"]["learning"] == final("good")
    assert causes(an["year"]["learning"]) == {"s7": "one_semester"}
    assert an["year"]["promotion"]["result"] is None
    # Eve arrived after semester 1: the class she is in now says what it had
    assert causes(rows()["Eve"]["year"]["learning"])["s7"] == "one_semester"


@pytest.mark.parametrize(
    ("key", "part"),
    [("learning_lift", "learning"), ("promotion", "promotion"), ("awards", "award")],
)
def test_a_version_lacking_the_rules_is_unavailable(
    r, make_books, rate, edit_rules, rows, key, part
):
    make_books("hk1", "hk2")
    rate("good", "an")
    edit_rules(lambda rules: rules.pop(key))
    an = rows()["An"]
    if part == "learning":
        unavailable = {**final(None), "state": "unavailable", "reason": "rules"}
        assert an["semester"]["learning"] == an["year"]["learning"] == unavailable
        assert (an["year"]["promotion"]["result"], an["year"]["award"]) == (None, None)
    elif part == "promotion":
        assert an["year"]["promotion"] == {"result": "unavailable", "reasons": []}
        assert an["year"]["absent_sessions"] is None
    else:
        assert an["year"]["award"] == "unavailable"


def test_a_year_without_two_terms_is_unavailable(schools, r, make_books, rate, rows):
    make_books("hk1", "hk2")
    rate("good", "an")
    with school_scope(schools[0].pk):
        Term.objects.filter(pk=r["hk2"].pk).update(ends_on=TODAY - DAY)
        r["hk3"] = Term.objects.create(
            school=schools[0],
            school_year=r["year"],
            name="HK III",
            starts_on=TODAY,
            ends_on=r["year"].ends_on,
        )
    an = rows("hk2")["An"]
    assert (an["semester"]["learning"], an["year"]) == (final("good"), None)
    year = rows("hk3")["An"]["year"]
    assert (year["learning"]["state"], year["learning"]["reason"]) == ("unavailable", "terms")
    assert (year["conduct"]["state"], year["conduct"]["reason"]) == ("unavailable", "terms")
    assert (year["promotion"]["result"], year["award"]) == (None, None)


# --- leaving, arriving, changing class --------------------------------------------------------


def test_a_student_who_left_has_no_rating(r, make_books, rate, rows):
    make_books("hk1", "hk2")
    dung = rows()["Dung"]
    assert dung["left_on"] == str(TODAY - 3 * DAY)
    assert dung["semester"]["learning"] == {**final(None), "state": "left"}
    assert (dung["semester"]["conduct"], dung["year"]) == (None, None)


def test_an_arrival_is_rated_on_carried_averages_and_conduct(schools, r, make_books, rate, rows):
    a = schools[0]
    with school_scope(a.pk):  # all but s7
        for subject in ("math", *MORE[:-1]):
            CarriedResult.objects.create(
                school=a,
                student=r["eve"],
                term=r["hk2"],
                subject=r[subject],
                kind="previous_semester_average",
                index=1,
                value=Decimal("8.0"),
                entered_by=r["t1"],
            )
    make_books("hk2", but={"s7"})
    make_books("hk1")
    rate("good", "eve", terms=("hk1",), carried=True)
    rate("good", "eve", terms=("hk2",))
    with school_scope(a.pk):  # s7 has no book yet: the carried average is still taken
        CarriedResult.objects.create(
            school=a,
            student=r["eve"],
            term=r["hk2"],
            subject=r["s7"],
            kind="previous_semester_average",
            index=1,
            value=Decimal("5.0"),
            entered_by=r["t1"],
        )
    make_books("hk2", but=set(SUBJECTS) - {"s7"})
    eve = rows()["Eve"]
    assert eve["arrived_on"] == str(TODAY - 3 * DAY)
    assert eve["year"]["learning"] == final("good")  # s7: (5.0 + 2 x 8.0) / 3 = 7.0
    assert eve["year"]["promotion"]["result"] == "promoted"


def test_an_arrival_without_a_previous_average_has_no_year(r, make_books, rows):
    make_books("hk1", "hk2")
    eve = rows()["Eve"]
    assert eve["semester"]["learning"] == final("good")
    assert causes(eve["year"]["learning"]) == dict.fromkeys(("MATH", *MORE), "missing")


@pytest.fixture
def homeroom_7b(schools, r):
    with school_scope(schools[0].pk):
        RoleAssignment.objects.create(
            school=schools[0],
            membership=r["t3"],
            role=RoleAssignment.Role.HOMEROOM_TEACHER,
            school_year=r["year"],
            school_class=r["7B"],
            valid_from=TODAY - 30 * DAY,
        )
    return "t3@example.com"


def test_a_class_change_in_semester_2_is_rated_in_the_class_they_are_in(
    schools, r, make_books, rate, homeroom_7b, rows
):
    make_books("hk1", "hk2")
    rate("good", "an", terms=("hk1",))
    with school_scope(schools[0].pk):
        move(schools[0], r, "an", TODAY)
    make_books("hk1", "hk2", klass="7B", math={"an": "7.0"})
    rate("good", "an", terms=("hk2",), klass="7B")
    an = rows(klass="7B", who=homeroom_7b)["An"]
    assert an["semester"] == {"learning": final("good"), "conduct": "good"}
    assert an["year"]["learning"] == final("good")
    assert an["year"]["promotion"]["result"] == "promoted"
    (math,) = [a for a in an["averages"] if a["subject"] == r["math"].pk]
    # semester 1 is 7A's 8.0: (8.0 + 2 x 7.0) / 3
    assert (math["semester"]["value"], math["year"]["value"]) == (7.0, 7.3)
    old = rows()["An"]
    assert (old["left_on"], old["semester"]["learning"]["state"]) == (str(TODAY - DAY), "left")
    assert {a["semester"]["state"] for a in old["averages"]} == {"split"}


def test_a_class_change_in_semester_1_is_rated_in_the_class_they_ended_it_in(
    schools, r, make_books, rate, homeroom_7b, rows
):
    make_books("hk1", math={"an": "2.0"})
    with school_scope(schools[0].pk):
        move(schools[0], r, "an", TODAY - 15 * DAY)
    make_books("hk1", "hk2", klass="7B")
    rate("good", "an", klass="7B")
    first = rows("hk1", klass="7B", who=homeroom_7b)["An"]
    assert first["semester"] == {"learning": final("good"), "conduct": "good"}
    assert rows("hk1")["An"]["semester"]["learning"]["state"] == "left"
    year = rows(klass="7B", who=homeroom_7b)["An"]["year"]
    assert (year["learning"], year["award"]) == (final("good"), "good")


def test_a_subject_of_the_previous_class_in_semester_1_only_leaves_the_year_open(
    schools, r, make_books, rate, homeroom_7b, rows
):
    a = schools[0]
    unteach(a, r, "s7", klass="7B")
    make_books("hk1")
    with school_scope(a.pk):
        move(a, r, "an", TODAY - 2 * DAY)
    make_books("hk1", "hk2", but={"s7"}, klass="7B")
    rate("good", "an", terms=("hk1",))
    rate("good", "an", terms=("hk2",), klass="7B")
    found = rows(klass="7B", who=homeroom_7b)
    assert causes(found["An"]["year"]["learning"]) == {"s7": "one_semester"}
    assert found["Binh"]["year"]["learning"] == final("good")  # 7B never had it


def test_a_subject_only_the_new_class_taught_in_semester_1_holds_nobody_who_came_later(
    schools, r, make_books, rate, homeroom_7b, rows
):
    a = schools[0]
    unteach(a, r, "s7")
    unteach(a, r, "s7", klass="7B", until=TODAY - 10 * DAY)
    make_books("hk1", but={"s7"})
    with school_scope(a.pk):
        move(a, r, "an", TODAY - 2 * DAY)
    make_books("hk1", klass="7B")
    make_books("hk2", but={"s7"}, klass="7B")
    rate("good", "an", terms=("hk1",))
    rate("good", "an", terms=("hk2",), klass="7B")
    found = rows(klass="7B", who=homeroom_7b)
    assert found["An"]["year"]["learning"] == final("good")
    assert causes(found["Binh"]["year"]["learning"]) == {"s7": "one_semester"}


def test_a_first_semester_ended_in_neither_class_with_a_book_is_split(
    schools, r, make_books, make_book, rows
):
    a = schools[0]
    make_books("hk1", "hk2")
    make_book("math", "hk1", klass="7B")
    with school_scope(a.pk):  # Bao: 7A, 7B, 7C on HK I's last day, and back in 7A for HK II
        r["7C"] = SchoolClass.objects.create(
            school=a, school_year=r["year"], grade=r["7A"].grade, name="7C"
        )
        Enrollment.objects.filter(student=r["bao"]).update(
            valid_to=TODAY - 20 * DAY, reason_ended=Enrollment.ReasonEnded.CLASS_CHANGE
        )
        for klass, start, end in (("7B", 19, 14), ("7C", 13, 10), ("7A", 9, None)):
            Enrollment.objects.create(
                school=a,
                student=r["bao"],
                school_year=r["year"],
                school_class=r[klass],
                valid_from=TODAY - start * DAY,
                valid_to=end and TODAY - end * DAY,
                reason_started=Enrollment.ReasonStarted.CLASS_CHANGE,
                reason_ended=end and Enrollment.ReasonEnded.CLASS_CHANGE,
            )
    bao = rows()["Bao"]
    assert bao["semester"]["learning"] == final("good")
    assert causes(bao["year"]["learning"]) == {"MATH": "split"}


# --- absences ---------------------------------------------------------------------------------


@pytest.fixture
def held(schools, r):
    """`held(day, "7A")`: {"morning": [five entries], "afternoon": [two]} of the class that day."""
    a, bells = schools[0], {}

    def make(day, klass="7A"):
        with school_scope(a.pk):
            out = {}
            for session, count, hour in (("morning", 5, 7), ("afternoon", 2, 13)):
                for n in range(1, count + 1):
                    bells.setdefault(
                        (session, n),
                        BellPeriod.objects.get_or_create(
                            school=a,
                            school_year=r["year"],
                            session=session,
                            number=n,
                            defaults={
                                "starts_at": f"{hour + n - 1}:00",
                                "ends_at": f"{hour + n - 1}:45",
                            },
                        )[0],
                    )
                    out.setdefault(session, []).append(
                        TimetableEntry.objects.create(
                            school=a,
                            school_year=r["year"],
                            school_class=r[klass],
                            weekday=day.isoweekday(),
                            bell_period=bells[session, n],
                            subject=r["math"],
                            teacher=r["t1" if klass == "7A" else "t2"],
                            valid_from=TODAY - 20 * DAY,
                        )
                    )
        return out

    return make


@pytest.fixture
def mark(schools, r):
    def make(entries, day, student, statuses):
        with school_scope(schools[0].pk):
            for entry, status in zip(entries, statuses, strict=False):
                AttendanceMark.objects.create(
                    school=schools[0],
                    entry=entry,
                    on=day,
                    student=student,
                    status=status,
                    recorded_by=r["t1"],
                )

    return make


@pytest.mark.parametrize("mapping", ["half_day", "day"])
def test_the_absence_cases_match(schools, r, held, mark, mapping):
    a, day = schools[0], TODAY - 5 * DAY
    entries, students = held(day), {}
    for case in CASES["absences"]:
        with school_scope(a.pk):
            students[case["id"]] = student = make_student(a, case["id"])
            enroll(a, student, r["7A"])
        for session in ("morning", "afternoon"):
            mark(entries[session], day, student, case[session])
    rules = {"promotion": {"absence_session": mapping}}
    with school_scope(a.pk):
        found = absent_sessions(rules, r["year"].pk, [s.pk for s in students.values()])
    expected = {
        case["id"]: case["expected"][mapping]
        for case in CASES["absences"]
        if mapping in case["expected"]
    }
    assert {name: found[students[name].pk] for name in expected} == expected


@pytest.mark.parametrize(
    "rules", [None, {}, {"promotion": {}}, {"promotion": {"absence_session": "x"}}]
)
def test_a_version_that_does_not_say_what_a_session_is_gives_no_count(schools, r, rules):
    with school_scope(schools[0].pk):
        assert absent_sessions(rules, r["year"].pk, [r["an"].pk]) is None


def test_absences_add_up_across_two_classes_of_the_year(schools, r, held, mark, homeroom_7b, rows):
    before, after = TODAY - 6 * DAY, TODAY - DAY
    with school_scope(schools[0].pk):
        move(schools[0], r, "an", TODAY - 2 * DAY)
    for day, klass, sessions in (
        (before, "7A", ("morning", "afternoon")),
        (after, "7B", ("morning",)),
    ):
        entries = held(day, klass)
        for session in sessions:
            mark(entries[session], day, r["an"], ["absent_unexcused"] * 5)
    assert rows(klass="7B", who=homeroom_7b)["An"]["year"]["absent_sessions"] == 3


# --- access and cost --------------------------------------------------------------------------


def test_the_board_and_the_classs_homeroom_teacher_read_it_and_nobody_else(
    schools, r, board_member, homeroom_7b, guardian_of_an, results
):
    a = schools[0]
    account = make_account("an@example.com", display_name="An")
    with school_scope(a.pk):
        membership = make_membership(a, account)
        Student.objects.filter(pk=r["an"].pk).update(membership=membership)
    for who in (homeroom_7b, "t1@example.com", "admin-a@example.com", "an@example.com"):
        assert results(who=who).status_code == 403, who
    assert results(who=guardian_of_an).status_code == 403
    assert results(who=BOARD).status_code == 200
    assert results().status_code == 200


def test_it_is_of_a_secondary_class_of_this_school(
    schools, r, board_member, admin_b, results, call
):
    with school_scope(schools[0].pk):
        r["3A"] = SchoolClass.objects.get(name="3A")
    response = results(klass="3A", who=BOARD)
    assert (response.status_code, response.json()) == (400, {"school_class": ["not_secondary"]})
    response = sign_in(B, "admin-b@example.com").get(
        f"/api/setup/class-results/?term={r['hk2'].pk}&school_class={r['7A'].pk}", HTTP_HOST=B
    )
    assert response.status_code == 400
    assert set(response.json()) == {"term", "school_class"}


def test_the_query_count_does_not_grow_with_the_students(schools, r, make_books, rate, results):
    a = schools[0]
    make_books("hk1", "hk2")
    rate("good", "an")

    def count():
        with CaptureQueriesContext(connection) as queries:
            response = results()
        assert response.status_code == 200, response.content
        return len(queries), len(response.json()["students"])

    few, four = count()
    with school_scope(a.pk):
        for n in range(20):
            r["new"] = make_student(a, f"New {n:02}")
            enroll(a, r["new"], r["7B"])
            Enrollment.objects.filter(student=r["new"]).update(
                valid_to=TODAY - 3 * DAY, reason_ended=Enrollment.ReasonEnded.CLASS_CHANGE
            )
            Enrollment.objects.create(
                school=a,
                student=r["new"],
                school_year=r["year"],
                school_class=r["7A"],
                valid_from=TODAY - 2 * DAY,
                reason_started=Enrollment.ReasonStarted.CLASS_CHANGE,
            )
    many, all_of_them = count()
    assert (four, all_of_them) == (4, 24)
    assert many == few
