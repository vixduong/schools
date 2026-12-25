"""The class results of a Primary class (docs/slices/2-slice-3.md, Part A): what the annual rating
is worked out from, when there is none, and who reads it. The calculation itself is in
`test_primary_ratings.py`."""

from contextlib import contextmanager

import pytest
from django.core.management import call_command
from django.db import ProgrammingError, connection
from django.test.utils import CaptureQueriesContext

from accounts.models import RoleAssignment
from audit.models import AuditEvent
from grades.models import (
    CarriedResult,
    Gradebook,
    GradebookColumn,
    GradebookStep,
    PrimaryAward,
    ScoreEntry,
    SemesterLockStep,
    TraitRating,
)
from schools.models import (
    AssessmentProfileVersion,
    Enrollment,
    Grade,
    Level,
    SchoolClass,
    SchoolYear,
    Subject,
    SubjectLoad,
    Term,
)
from schools.tests.factories import make_student
from tenancy.rls import school_scope
from testing import enroll, owner_role
from timetable.models import AttendanceMark, BellPeriod, TimetableEntry

from .conftest import BOARD, DAY, TODAY, behind, beside, staff, taken, teach

HEAD, HEAD_B = "head4a@example.com", "head4b@example.com"
CODES = {"vietnamese": "vietnamese", "maths": "maths", "ethics": "ethics"}
TESTED = ("vietnamese", "maths")


@pytest.fixture
def p(schools, w, primary_profile, board_member):
    """School A in HK II (HK I ended ten days ago). Classes 4A (head4a@ is its homeroom teacher),
    4B (head4b@) and 5A have Tiếng Việt and Toán, with tests, and Đạo đức, without, all taught by
    t1. In 4A: Hoa and Khoa since the year began, Tam until three days ago, Lan since then, from
    another School. Mai is in 4B, Nam in 5A."""
    a = schools[0]
    heads = {"4A": staff(a, HEAD), "4B": staff(a, HEAD_B)}
    with school_scope(a.pk):
        Term.objects.filter(pk=w["hk1"].pk).update(ends_on=TODAY - 10 * DAY)
        Term.objects.filter(pk=w["hk2"].pk).update(starts_on=TODAY - 9 * DAY)
        w["hk1"].refresh_from_db()
        w["hk2"].refresh_from_db()
        level = Level.objects.get(school=a, kind=Level.Kind.PRIMARY)
        for name, code in CODES.items():
            w[name] = Subject.objects.create(school=a, name=name, code=name, primary_code=code)
        for name in ("4A", "4B", "5A"):
            grade, made = Grade.objects.get_or_create(
                school=a, number=int(name[0]), defaults={"level": level}
            )
            w[name] = SchoolClass.objects.create(
                school=a, school_year=w["year"], grade=grade, name=name
            )
            for subject in CODES:
                if made:
                    SubjectLoad.objects.create(
                        school=a,
                        school_year=w["year"],
                        grade=grade,
                        subject=w[subject],
                        periods_per_year=70,
                    )
                teach(a, w["t1"], w[subject], w[name])
            if name in heads:
                RoleAssignment.objects.create(
                    school=a,
                    membership=heads[name],
                    role=RoleAssignment.Role.HOMEROOM_TEACHER,
                    school_year=w["year"],
                    school_class=w[name],
                    valid_from=TODAY - 30 * DAY,
                )
        for name, klass in (("hoa", "4A"), ("khoa", "4A"), ("mai", "4B"), ("nam", "5A")):
            w[name] = make_student(a, name.title())
            enroll(a, w[name], w[klass])
        for name, start, end, started, ended in (
            ("tam", w["year"].starts_on, TODAY - 3 * DAY, "new_year", "class_change"),
            ("lan", TODAY - 3 * DAY, None, "transfer_in", None),
        ):
            w[name] = make_student(a, name.title())
            Enrollment.objects.create(
                school=a,
                student=w[name],
                school_year=w["year"],
                school_class=w["4A"],
                valid_from=start,
                valid_to=end,
                reason_started=started,
                reason_ended=ended,
            )
        w["all good"] = {
            trait["code"]: "good"
            for trait in AssessmentProfileVersion.objects.get(level_kind="primary").rules["traits"]
        }
    return {**w, "heads": heads}


@pytest.fixture
def make_book(schools, p):
    """`make_book("maths", khoa={"end_test": 8})`: a book straight in the database, T and 9 for
    everyone in the class but as given (None: no cell), taken to `status`."""
    a = schools[0]

    def make(subject, klass="4A", term="hk2", status="approved", **given):
        with school_scope(a.pk):
            book = Gradebook.objects.create(
                school=a,
                school_year=p["year"],
                term=p[term],
                subject=p[subject],
                school_class=p[klass],
                profile_version=AssessmentProfileVersion.objects.get(level_kind="primary"),
                opened_by=p["t1"],
            )
            kinds = ("mid_level", "end_level") + (
                ("mid_test", "end_test") if subject in TESTED else ()
            )
            columns = {
                kind: GradebookColumn.objects.create(school=a, gradebook=book, kind=kind, index=1)
                for kind in kinds
            }
            names = {p[name].pk: name for name in given}
            present = Enrollment.objects.in_force(TODAY).filter(
                school_class=p[klass], valid_from__lte=p[term].ends_on
            )
            for pk in present.values_list("student_id", flat=True):
                for kind, column in columns.items():
                    score = given.get(names.get(pk), {}).get(
                        kind, 9 if kind.endswith("_test") else "well_done"
                    )
                    if score is not None:
                        ScoreEntry.objects.create(
                            school=a,
                            column=column,
                            student_id=pk,
                            entered_by=p["t1"],
                            **{"value" if kind.endswith("_test") else "result": score},
                        )
            if status != "draft":
                GradebookStep.objects.create(school=a, gradebook=book, action="submit", by=p["t1"])
            if status == "approved":
                GradebookColumn.objects.filter(gradebook=book).update(
                    released_at=book.opened_at, released_by=p["t1"]
                )
                GradebookStep.objects.create(school=a, gradebook=book, action="approve", by=p["t2"])

    return make


@pytest.fixture
def make_books(make_book):
    """`make_books(maths={"khoa": {"end_test": 8}})`: an approved book of the three subjects."""

    def make(klass="4A", **given):
        for subject in CODES:
            make_book(subject, klass, **given.get(subject, {}))

    return make


@pytest.fixture
def rate(schools, p):
    """`rate("hoa", "khoa", honesty="met")`: the end of HK II, all good but as given (None: that
    trait is left out)."""

    def make(*students, klass="4A", term="hk2", checkpoint="end_term", **changed):
        levels = {k: v for k, v in {**p["all good"], **changed}.items() if v is not None}
        with school_scope(schools[0].pk):
            for student in students:
                TraitRating.objects.create(
                    school=schools[0],
                    school_year=p["year"],
                    term=p[term],
                    school_class=p[klass],
                    student=p[student],
                    checkpoint=checkpoint,
                    levels=levels,
                    rated_by=p["t1"],
                )

    return make


@pytest.fixture
def edit_rules(p):
    """`edit_rules(lambda rules: rules.pop("awards"))`: on the Primary version."""

    def change(edit):
        with owner_role():
            version = AssessmentProfileVersion.objects.get(level_kind="primary")
            edit(version.rules)
            version.save(update_fields=["rules"])

    return change


@pytest.fixture
def results(p, call, client_of):
    """`results("4A")`: the response, as the class's homeroom teacher."""

    def get(klass="4A", term="hk2", who=None):
        who = who or {"4A": HEAD, "4B": HEAD_B}.get(klass, BOARD)
        query = f"term={p[term].pk}&school_class={p[klass].pk}"
        return call(client_of(who), "get", f"class-results/?{query}")

    return get


@pytest.fixture
def rows(results):
    def get(*args, **kwargs):
        response = results(*args, **kwargs)
        assert response.status_code == 200, response.content
        return {row["name"]: row for row in response.json()["students"]}

    return get


def causes(year):
    """{subject name: its causes} of a year with too little data, which has no verdict."""
    assert (year["rating"], year["state"]) == (None, "insufficient")
    assert (year["completion"], year["award"]) == (None, None)
    found = {}
    for entry in year["missing"]:
        found.setdefault(entry["subject_name"], []).append(entry["cause"])
    return found


def move(school, p, student, to="4B", on=TODAY):
    Enrollment.objects.filter(student=p[student], valid_to__isnull=True).update(
        valid_to=on - DAY, reason_ended=Enrollment.ReasonEnded.CLASS_CHANGE
    )
    Enrollment.objects.create(
        school=school,
        student=p[student],
        school_year=p["year"],
        school_class=p[to],
        valid_from=on,
        reason_started=Enrollment.ReasonStarted.CLASS_CHANGE,
    )


# --- a rated class ----------------------------------------------------------------------------


def test_the_last_term_shows_the_rating_the_completion_and_the_award(
    p, make_books, rate, results, rows
):
    make_books(maths={"khoa": {"end_test": 8}, "lan": {"mid_level": "done", "end_test": 4}})
    rate("hoa", "khoa", "lan")
    rate("hoa", checkpoint="mid_term", honesty="met")
    body = results().json()
    assert (body["form"], body["locked"], body["is_last_term"]) == ("primary", False, True)
    assert [(s["subject_name"], s["state"]) for s in body["subjects"]] == [
        ("ethics", "approved"),
        ("maths", "approved"),
        ("vietnamese", "approved"),
    ]
    assert body["not_taught"] == []
    assert [t["code"] for t in body["traits"]] == list(p["all good"])
    assert body["traits"][0]["name"] == "Yêu nước"
    found = rows()
    assert list(found) == ["Hoa", "Khoa", "Lan", "Tam"]
    tested = {"mid_level": "well_done", "mid_test": 9, "end_level": "well_done", "end_test": 9}
    assert found["Hoa"] == {
        "id": p["hoa"].pk,
        "name": "Hoa",
        "left_on": None,
        "subjects": [
            {"subject": p["ethics"].pk, **tested, "mid_test": None, "end_test": None},
            {"subject": p["maths"].pk, **tested},
            {"subject": p["vietnamese"].pk, **tested},
        ],
        "traits": {"mid_term": {**p["all good"], "honesty": "met"}, "end_term": p["all good"]},
        "year": {
            "rating": "excellent",
            "state": "final",
            "reason": None,
            "missing": [],
            "missing_traits": [],
            "completion": "promoted",
            "award": "excellent",
            "award_id": None,
            "can_award": False,
            "absent_sessions": 0,
        },
    }
    khoa, lan = found["Khoa"]["year"], found["Lan"]["year"]
    assert (khoa["rating"], khoa["completion"], khoa["award"]) == ("well_done", "promoted", None)
    assert (lan["rating"], lan["completion"], lan["award"]) == ("not_done", "pending", None)


def test_an_earlier_term_shows_no_year(make_book, rate, results, rows):
    make_book("maths", term="hk1", hoa={"mid_test": 6})
    body = results(term="hk1").json()
    assert body["is_last_term"] is False
    found = {row["name"]: row for row in body["students"]}
    assert list(found) == ["Hoa", "Khoa", "Tam"]
    assert {row["year"] for row in found.values()} == {None}
    (maths,) = [s for s in found["Hoa"]["subjects"] if s["mid_level"]]
    assert (maths["mid_test"], maths["end_test"]) == (6, 9)


def test_nothing_of_the_first_term_enters_and_an_arrival_is_rated_like_the_others(
    make_book, make_books, rate, rows
):
    make_book("maths", term="hk1", status="draft", hoa={"end_level": "not_done", "end_test": 1})
    # nor does the middle of the last term
    make_books(maths={"hoa": {"mid_level": "done", "mid_test": 5}})
    rate("hoa", term="hk1", honesty="needs_effort")
    rate("hoa", "lan")
    rate("hoa", checkpoint="mid_term", honesty="needs_effort")
    found = rows()
    assert found["Hoa"]["year"]["rating"] == found["Lan"]["year"]["rating"] == "excellent"


def test_a_student_of_grade_5_completes_primary(make_books, rate, rows):
    make_books("5A", ethics={"nam": {"end_level": "done"}})
    rate("nam", klass="5A")
    year = rows("5A")["Nam"]["year"]
    assert (year["rating"], year["completion"]) == ("done", "completed")


def test_a_result_the_previous_school_gave_counts(schools, p, make_book, rate, rows):
    a = schools[0]
    with school_scope(a.pk):
        for kind in ("mid_level", "end_level"):
            CarriedResult.objects.create(
                school=a,
                student=p["lan"],
                term=p["hk2"],
                subject=p["ethics"],
                kind=kind,
                index=1,
                result="done",
                entered_by=p["t1"],
            )
    make_book("ethics", lan={"end_level": None})  # the middle was assessed again here
    make_book("maths")
    make_book("vietnamese")
    rate("lan")
    lan = rows()["Lan"]
    assert [s["end_level"] for s in lan["subjects"]] == ["done", "well_done", "well_done"]
    assert lan["subjects"][0]["mid_level"] == "well_done"  # this School's own wins
    assert lan["year"]["rating"] == "done"


# --- no rating --------------------------------------------------------------------------------


def test_a_book_that_is_not_approved_or_not_opened_is_named(schools, p, make_book, rate, rows):
    a = schools[0]
    make_book("maths", status="submitted")  # every cell is filled
    make_book("ethics", status="draft")
    with school_scope(a.pk):
        p["local"] = Subject.objects.create(
            school=a, name="local", code="local", primary_code="other"
        )
        teach(a, p["t1"], p["local"], p["4A"])  # no subject load
    rate("hoa")
    hoa = rows()["Hoa"]
    assert causes(hoa["year"]) == {
        "ethics": ["not_approved"],
        "local": ["no_load"],
        "maths": ["not_approved"],
        "vietnamese": ["not_opened"],
    }
    assert hoa["year"]["missing_traits"] == []
    assert [s["end_level"] for s in hoa["subjects"]] == ["well_done", None, "well_done", None]


def test_a_missing_level_and_a_missing_test_are_named(schools, p, make_books, rate, rows):
    a = schools[0]
    make_books()
    with school_scope(a.pk):  # after the books were approved
        p["nga"] = make_student(a, "Nga")
        enroll(a, p["nga"], p["4A"])
    rate("hoa", "nga")
    found = rows()
    assert causes(found["Nga"]["year"]) == {
        "ethics": ["no_level"],
        "maths": ["no_level", "no_test"],
        "vietnamese": ["no_level", "no_test"],
    }
    assert found["Hoa"]["year"]["rating"] == "excellent"


def test_the_missing_traits_are_named(p, make_books, rate, rows):
    make_books()
    rate("hoa", honesty=None)
    rate("khoa", checkpoint="mid_term")
    found = rows()
    hoa, khoa = found["Hoa"]["year"], found["Khoa"]["year"]
    assert (causes(hoa), hoa["missing_traits"]) == ({}, ["honesty"])
    assert (causes(khoa), khoa["missing_traits"]) == ({}, list(p["all good"]))


@pytest.mark.parametrize(
    ("kept", "reason"), [(["ethics"], "no_tested_subject"), ([], "no_subject")]
)
def test_a_class_not_fully_set_up_has_no_rating(
    schools, p, make_book, rate, results, rows, kept, reason
):
    with school_scope(schools[0].pk):
        RoleAssignment.objects.filter(school_class=p["4A"], role="subject_teacher").exclude(
            subject__name__in=kept
        ).delete()
    for subject in kept:
        make_book(subject)
    rate("hoa")
    year = rows()["Hoa"]["year"]
    assert (causes(year), year["reason"]) == ({}, reason)
    assert [s["subject_name"] for s in results().json()["not_taught"]] == sorted(
        set(CODES) - set(kept)
    )


def test_a_subject_taught_only_in_semester_1_is_listed_and_leaves_the_year_rated(
    schools, p, make_book, rate, results, rows
):
    with school_scope(schools[0].pk):
        RoleAssignment.objects.filter(subject=p["ethics"], school_class=p["4A"]).update(
            valid_to=TODAY - 10 * DAY
        )
    make_book("ethics", term="hk1", hoa={"end_level": "not_done"})
    make_book("maths")
    make_book("vietnamese")
    rate("hoa", "lan")
    assert [s["subject_name"] for s in results().json()["not_taught"]] == ["ethics"]
    found = rows()
    for name in ("Hoa", "Lan"):
        year = found[name]["year"]
        assert (year["rating"], year["missing"]) == ("excellent", []), name


def test_a_year_without_two_terms_is_unavailable(schools, p, make_books, rate, rows):
    with school_scope(schools[0].pk):
        Term.objects.filter(pk=p["hk2"].pk).update(ends_on=TODAY - DAY)
        p["hk3"] = Term.objects.create(
            school=schools[0],
            school_year=p["year"],
            name="HK III",
            starts_on=TODAY,
            ends_on=p["year"].ends_on,
        )
    assert rows()["Hoa"]["year"] is None
    year = rows(term="hk3")["Hoa"]["year"]
    assert (year["state"], year["reason"], year["rating"]) == ("unavailable", "terms", None)
    assert (year["completion"], year["award"]) == (None, None)


@pytest.mark.parametrize(
    ("key", "expected"),
    [
        ("annual_ratings", ("unavailable", "rules", None, None, None)),
        ("completion_min", ("final", None, "excellent", "unavailable", "excellent")),
        ("awards", ("final", None, "excellent", "promoted", "unavailable")),
    ],
)
def test_a_version_lacking_the_rules_is_unavailable(
    make_books, rate, edit_rules, rows, key, expected
):
    make_books()
    rate("hoa")
    edit_rules(lambda rules: rules.pop(key))
    year = rows()["Hoa"]["year"]
    fields = ("state", "reason", "rating", "completion", "award")
    assert tuple(year[field] for field in fields) == expected


# --- leaving, changing class, absences --------------------------------------------------------


def test_a_student_who_left_has_no_year(make_books, rows):
    make_books()
    tam = rows()["Tam"]
    assert (tam["left_on"], tam["year"]) == (str(TODAY - 3 * DAY), None)


def test_the_old_class_does_not_see_the_traits_the_new_class_rated(schools, p, rate, rows):
    with school_scope(schools[0].pk):
        move(schools[0], p, "hoa")
    rate("hoa", klass="4B")
    assert rows("4B")["Hoa"]["traits"]["end_term"] == p["all good"]
    assert rows()["Hoa"]["traits"] == {"mid_term": None, "end_term": None}


def test_after_a_class_change_the_class_they_are_in_rates_them(schools, p, make_books, rate, rows):
    make_books(maths={"hoa": {"end_test": 5}})
    rate("hoa")
    with school_scope(schools[0].pk):
        move(schools[0], p, "hoa")
    make_books("4B")
    # 4B's levels and tests, and the traits 4A rated: they are the student's
    assert rows("4B")["Hoa"]["year"]["rating"] == "excellent"
    old = rows()["Hoa"]
    assert (old["left_on"], old["year"]) == (str(TODAY - DAY), None)


def test_the_absences_are_counted_and_change_nothing(schools, p, make_books, rate, rows):
    a, day = schools[0], TODAY - 5 * DAY
    make_books()
    rate("hoa")
    with school_scope(a.pk):
        for session, hour in (("morning", 7), ("afternoon", 13)):
            bell = BellPeriod.objects.create(
                school=a,
                school_year=p["year"],
                session=session,
                number=1,
                starts_at=f"{hour}:00",
                ends_at=f"{hour}:45",
            )
            entry = TimetableEntry.objects.create(
                school=a,
                school_year=p["year"],
                school_class=p["4A"],
                weekday=day.isoweekday(),
                bell_period=bell,
                subject=p["maths"],
                teacher=p["t1"],
                valid_from=TODAY - 20 * DAY,
            )
            AttendanceMark.objects.create(
                school=a,
                entry=entry,
                on=day,
                student=p["hoa"],
                status="absent_unexcused",
                recorded_by=p["t1"],
            )
    year = rows()["Hoa"]["year"]
    assert (year["absent_sessions"], year["completion"]) == (2, "promoted")


# --- the award that is entered ----------------------------------------------------------------


@pytest.fixture
def lock(schools, p):
    """`lock()`, `lock("unlock")`: HK II for the class, straight in the database."""

    def make(action="lock", klass="4A"):
        with school_scope(schools[0].pk):
            SemesterLockStep.objects.create(
                school=schools[0],
                school_year=p["year"],
                term=p["hk2"],
                school_class=p[klass],
                action=action,
                by=p["t1"],
                reason="" if action == "lock" else "x",
            )

    return make


@pytest.fixture
def rated(make_books, rate, lock):
    """4A rated and HK II locked: Hoa is excellent, Khoa well_done, Lan done."""
    make_books(maths={"khoa": {"end_test": 8}, "lan": {"end_test": 5}})
    rate("hoa", "khoa", "lan")
    lock()


@pytest.fixture
def raw(schools, p):
    """`raw("khoa")`: an entry straight in the database (inside a `school_scope`)."""

    def make(student, klass="4A", given=True, year="year"):
        return PrimaryAward.objects.create(
            school=schools[0],
            school_year=p[year],
            school_class=p[klass],
            student=p[student],
            given=given,
            entered_by=p["heads"]["4A"],
        )

    return make


@pytest.fixture
def enter(p, call, client_of):
    def put(student, given=True, expected=None, klass="4A", who=HEAD):
        body = {
            "school_class": p[klass].pk,
            "student": p[student].pk,
            "given": given,
            "expected": expected,
        }
        return call(client_of(who), "put", "class-results/award/", body)

    return put


@contextmanager
def without_award_rules():
    """For a row the trigger refuses first: what stands behind it is under test."""

    def trigger(state):
        with owner_role(), connection.cursor() as cursor:
            cursor.execute(f"ALTER TABLE grades_primaryaward {state} TRIGGER primaryaward_rules")

    trigger("DISABLE")
    try:
        yield
    finally:
        trigger("ENABLE")


def entries(school):
    with school_scope(school.pk):
        return list(PrimaryAward.objects.order_by("id").values_list("student", "given"))


def test_the_homeroom_teacher_gives_the_award_and_takes_it_back(schools, p, rated, enter, rows):
    khoa = rows()["Khoa"]["year"]
    assert (khoa["rating"], khoa["award"], khoa["award_id"]) == ("well_done", None, None)
    assert khoa["can_award"] is True
    given = enter("khoa")
    assert given.status_code == 200, given.content
    khoa = rows()["Khoa"]["year"]
    assert given.json() == khoa
    assert (khoa["award"], khoa["completion"]) == ("outstanding", "promoted")
    stale = enter("khoa", given=False)  # without the entry it follows
    assert (stale.status_code, stale.json()) == (400, {"student": ["changed_meanwhile"]})
    again = enter("khoa", expected=khoa["award_id"])  # nothing new to write
    assert again.json()["award_id"] == khoa["award_id"]
    back = enter("khoa", given=False, expected=khoa["award_id"]).json()
    assert back["award"] is None
    assert back["award_id"] > khoa["award_id"]
    assert entries(schools[0]) == [(p["khoa"].pk, True), (p["khoa"].pk, False)]


def test_only_a_student_of_the_class_rated_well_done_may_have_it(schools, rated, enter, rows):
    found = rows()
    for name in ("Hoa", "Lan"):
        assert found[name]["year"]["can_award"] is False
        response = enter(name.lower())
        assert (response.status_code, response.json()) == (400, {"student": ["not_well_done"]})
    for name in ("tam", "mai"):
        response = enter(name)
        assert (response.status_code, response.json()) == (400, {"student": ["not_in_class"]})
    assert entries(schools[0]) == []


def test_it_waits_for_the_lock_of_the_last_term(
    schools, p, make_books, rate, lock, raw, enter, rows, refused
):
    make_books(maths={"khoa": {"end_test": 8}})
    rate("khoa")
    for state in ("never locked", "unlocked"):
        year = rows()["Khoa"]["year"]
        assert (year["rating"], year["can_award"]) == ("well_done", False), state
        response = enter("khoa")
        assert (response.status_code, response.json()) == (400, {"status": ["semester_open"]})
        refused("primaryaward_after_lock", schools[0], lambda: raw("khoa"))
        if state == "never locked":
            lock()
            lock("unlock")


def test_an_award_the_rating_no_longer_earns_is_not_shown(p, rated, enter, rate, lock, rows):
    award_id = enter("khoa").json()["award_id"]
    lock("unlock")
    rate("khoa", honesty="met")
    lock()
    khoa = rows()["Khoa"]["year"]
    assert (khoa["rating"], khoa["award"], khoa["can_award"]) == ("done", None, False)
    assert khoa["award_id"] == award_id


def test_an_award_of_an_earlier_school_year_does_not_show(schools, p, rated, raw, rows):
    a = schools[0]
    with school_scope(a.pk):
        p["past"] = SchoolYear.objects.create(
            school=a,
            name="past",
            starts_on=p["year"].starts_on - 300 * DAY,
            ends_on=p["year"].starts_on - DAY,
        )
        p["3A"] = SchoolClass.objects.create(
            school=a, school_year=p["past"], grade=p["4A"].grade, name="3A"
        )
    with without_award_rules(), school_scope(a.pk):  # that year's terms and locks are not built
        raw("khoa", klass="3A", year="past")
    khoa = rows()["Khoa"]["year"]
    assert (khoa["rating"], khoa["award"], khoa["award_id"]) == ("well_done", None, None)


def test_after_a_class_change_the_new_class_shows_and_enters_it(
    schools, p, rated, raw, make_books, lock, enter, rows, refused
):
    a = schools[0]
    with school_scope(a.pk):
        raw("khoa")
        move(a, p, "khoa")
    make_books("4B", maths={"khoa": {"end_test": 7}})
    lock(klass="4B")
    khoa = rows("4B")["Khoa"]["year"]
    assert (khoa["rating"], khoa["award"], khoa["can_award"]) == ("well_done", "outstanding", True)
    refused("primaryaward_student_in_class", a, lambda: raw("khoa"))
    back = enter("khoa", given=False, expected=khoa["award_id"], klass="4B", who=HEAD_B)
    assert (back.status_code, back.json()["award"]) == (200, None), back.content


def test_only_the_classs_homeroom_teacher_enters_it(schools, rated, enter, rows):
    for who in (HEAD_B, "t1@example.com", "admin-a@example.com", BOARD):
        assert enter("khoa", who=who).status_code == 403, who
    assert rows(who=BOARD)["Khoa"]["year"]["can_award"] is False
    assert entries(schools[0]) == []


def test_it_is_of_a_primary_class(schools, p, raw, enter, refused):
    response = enter("an", klass="7A", who="alice@example.com")
    assert (response.status_code, response.json()) == (400, {"school_class": ["not_primary"]})
    refused("primaryaward_primary_level", schools[0], lambda: raw("an", klass="7A"))


def test_the_class_is_of_the_entrys_school_year(schools, p, rated, raw, refused):
    a = schools[0]
    with school_scope(a.pk):
        p["next"] = SchoolYear.objects.create(
            school=a,
            name="next",
            starts_on=p["year"].ends_on + DAY,
            ends_on=p["year"].ends_on + 300 * DAY,
        )

    with without_award_rules():  # it refuses a year without a locked term first
        refused("primaryaward_class_in_school_year", a, lambda: raw("khoa", year="next"))


def test_entries_are_append_only_and_the_log_does_not_say_whose(schools, p, rated, raw):
    a, b = schools
    with school_scope(a.pk):
        raw("khoa")
    for write in (lambda rows: rows.update(given=False), lambda rows: rows.delete()):
        with pytest.raises(ProgrammingError, match="permission denied"), school_scope(a.pk):
            write(PrimaryAward.objects.all())
    with school_scope(a.pk):
        (event,) = AuditEvent.objects.filter(target_table="grades_primaryaward")
        assert event.action == "insert"
        assert "student_id" not in event.details
        assert event.details["school_class_id"] == p["4A"].pk
    with school_scope(b.pk):
        assert not PrimaryAward.objects.exists()


def test_an_award_that_waited_behind_an_unlock_is_refused(
    schools, p, rated, enter, app_conn, lock_wait
):
    a = schools[0]
    unlock = (
        "INSERT INTO grades_semesterlockstep"
        " (school_id, school_year_id, term_id, school_class_id, action, by_id, reason)"
        " VALUES (%s, %s, %s, %s, 'unlock', %s, 'x')"
    )
    ids = [a.pk, p["year"].pk, p["hk2"].pk, p["4A"].pk, p["t1"].pk]
    response = behind(app_conn, lock_wait, a, unlock, ids, lambda: enter("khoa"))
    assert (response.status_code, response.json()) == (400, {"status": ["semester_open"]})
    assert entries(a) == []


@beside
def test_an_award_never_deadlocks_with(schools, p, rated, enter, app_conn, lock_wait, first, then):
    ids = taken(p, "khoa", "khoa")
    send = lambda: enter("khoa")  # noqa: E731
    response = behind(app_conn, lock_wait, schools[0], first, ids, send, then=(then, ids))
    assert response.status_code == 200, response.json()


def test_the_migration_reverses(schools):
    def exists():
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT to_regclass('grades_primaryaward') IS NOT NULL,"
                " (SELECT count(*) FROM pg_proc WHERE proname = 'primaryaward_rules')"
            )
            return cursor.fetchone()

    with owner_role():
        try:
            call_command("migrate", "grades", "0015", verbosity=0)
            assert exists() == (False, 0)
        finally:
            call_command("migrate", verbosity=0)
        assert exists() == (True, 1)


# --- access and cost --------------------------------------------------------------------------


def test_the_board_and_the_classs_homeroom_teacher_read_it_and_nobody_else(p, results):
    for who in (HEAD_B, "t1@example.com", "admin-a@example.com"):
        assert results(who=who).status_code == 403, who
    assert results(who=BOARD).status_code == 200
    assert results(who=HEAD).status_code == 200


def test_the_answer_of_a_secondary_class_names_no_form(results):
    body = results("7A").json()
    assert set(body) == {
        "locked",
        "is_last_term",
        "subjects",
        "not_taught",
        "students",
        "schemes",
    }


def test_the_query_count_does_not_grow_with_the_students(schools, p, make_books, rate, results):
    a = schools[0]
    make_books()
    rate("hoa")

    def count():
        with CaptureQueriesContext(connection) as queries:
            response = results()
        assert response.status_code == 200, response.content
        return len(queries), len(response.json()["students"])

    few, four = count()
    for n in range(20):
        name = f"new {n:02}"
        with school_scope(a.pk):
            p[name] = make_student(a, name)
            enroll(a, p[name], p["4A"])
        rate(name)
    many, all_of_them = count()
    assert (four, all_of_them) == (4, 24)
    assert many == few
