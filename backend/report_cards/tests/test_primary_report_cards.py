"""The report cards of a Primary class (docs/slices/2-slice-4.md, Part A): what they say, who gets
one, what a live one holds, the signing chain and the files. The secondary card is pinned in
`test_secondary_card_pinned.py`."""

# ruff: noqa: F401, F811

import json
import re
from pathlib import Path

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext
from lxml import etree

from grades.models import (
    CarriedResult,
    Gradebook,
    GradebookColumn,
    GradebookComment,
    PrimaryAward,
    ScoreEntry,
    TraitRating,
)
from grades.tests import test_primary_results as primary
from grades.tests.conftest import BOARD, DAY, TODAY, behind, primary_profile, teach
from grades.tests.test_primary_results import (
    CODES,
    HEAD,
    HEAD_B,
    edit_rules,
    enter,
    make_book,
    make_books,
    move,
    p,
    rate,
    raw,
    results,
    rows,
)
from report_cards import pdf, xml
from report_cards.models import ReportCard, SignerCredential
from report_cards.snapshot import sha256
from report_cards.tasks import build_class_files
from report_cards.tests.conftest import without_triggers
from report_cards.tests.test_card_files import files, pdfs
from report_cards.tests.test_pdf import poppler, renderer, run
from report_cards.tests.test_xml import with_snapshot
from schools.models import Enrollment, SchoolClass, Subject, SubjectLoad, Term
from schools.tests.factories import make_student
from tenancy.rls import school_scope
from testing import B, enroll, owner_role, sign_in
from timetable.models import AttendanceMark, BellPeriod, TimetableEntry

T1, PRINCIPAL = "t1@example.com", "principal@example.com"
MARKUP = '<script>alert(1)</script> & "file:///etc/passwd"\nHòa đồng'
CASES = json.loads(
    (Path(primary.__file__).parent / "fixtures" / "primary_ratings_cases.json").read_text()
)["cases"]


@pytest.fixture
def close(p, make_book, lock):
    """`close("4A")`: an approved book of every subject in HK I, then both terms locked."""

    def run(klass="4A", subjects=tuple(CODES)):
        for subject in subjects:
            make_book(subject, klass, "hk1")
        lock("hk1", "hk2", klass=klass)

    return run


@pytest.fixture
def comment(schools, p):
    """`comment("maths", "hoa", "...")`: in the HK II book."""

    def write(subject, student, text, klass="4A", term="hk2"):
        with without_triggers("grades_gradebookcomment"), school_scope(schools[0].pk):
            GradebookComment.objects.create(
                school=schools[0],
                gradebook=Gradebook.objects.get(
                    subject=p[subject], school_class=p[klass], term=p[term]
                ),
                student=p[student],
                text=text,
                by=p["t1"],
            )

    return write


@pytest.fixture
def rated(schools, p, make_books, rate, comment, close):
    """4A, both terms locked: Hoa is excellent, Khoa well_done, Lan (who arrived) done."""
    a = schools[0]
    make_books(maths={"khoa": {"end_test": 8}, "lan": {"mid_level": "not_done", "end_test": 5}})
    rate("hoa", checkpoint="mid_term", honesty="met")
    rate("khoa", "lan")
    with school_scope(a.pk):
        TraitRating.objects.create(
            school=a,
            school_year=p["year"],
            term=p["hk2"],
            school_class=p["4A"],
            student=p["hoa"],
            checkpoint="end_term",
            levels=p["all good"],
            qualities_comment="Lễ phép",
            competencies_comment=MARKUP,
            rated_by=p["t1"],
        )
    close()
    comment("maths", "hoa", "Tính nhanh")
    comment("ethics", "hoa", "Đã xóa")
    comment("ethics", "hoa", "")
    comment("vietnamese", "khoa", "Của Khoa")
    comment("vietnamese", "hoa", "Học kỳ I", term="hk1")


@pytest.fixture
def issue(schools, p, call, client_of):
    """`issue("4A")`: POST make as the board, every student's award looked at (the response)."""

    def post(klass="4A", who=BOARD, **body):
        with school_scope(schools[0].pk):
            looked_at = list(Enrollment.objects.values_list("student_id", flat=True))
        body = {"school_class": p[klass].pk, "awards_checked": looked_at, **body}
        return call(client_of(who), "post", "report-cards/make/", body)

    return post


@pytest.fixture
def live(issue):
    """`live()`: {student name: card} of the class's live cards after making them."""

    def cards(klass="4A"):
        response = issue(klass)
        assert response.status_code == 200, response.content
        return {c["student_name"]: c for c in response.json()["cards"] if c["status"] != "revoked"}

    return cards


def reasons(response):
    assert response.status_code == 200, response.content
    return {entry["name"]: entry["reason"] for entry in response.json()["not_made"]}


# --- what it says -----------------------------------------------------------------------------


def test_the_snapshot_says_the_end_of_the_year(schools, p, rated, live, card):
    cards = live()
    assert list(cards) == ["Hoa", "Khoa", "Lan"]
    assert [s["subject_name"] for s in cards["Hoa"]["subjects"]] == [
        "ethics",
        "maths",
        "vietnamese",
    ]
    with school_scope(schools[0].pk):
        version = Gradebook.objects.filter(school_class=p["4A"]).first().profile_version
        rules, version_id = version.rules, version.pk
        stored = ReportCard.objects.get(pk=cards["Hoa"]["id"])
        assert stored.snapshot_sha256 == sha256(stored.snapshot)
    hoa = card(cards["Hoa"]["id"])["snapshot"]
    same = {"teachers": [T1], "level": "well_done", "carried": False}
    subject = lambda name, **said: {"subject": p[name].pk, "subject_name": name, **same, **said}  # noqa: E731
    assert hoa == {
        "form": "primary",
        "school_name": "A",
        "school_year": "current",
        "class_name": "4A",
        "homeroom_teachers": [HEAD],
        "student": {
            "full_name": "Hoa",
            "date_of_birth": "2012-05-01",
            "gender": "male",
            "ministry_student_id": None,
            "national_id": None,
        },
        "subjects": [
            subject("ethics", test=None, comment=""),
            subject("maths", test=9, comment="Tính nhanh"),
            subject("vietnamese", test=9, comment=""),
        ],
        "traits": [{**trait, "level": "good"} for trait in rules["traits"]],
        "qualities_comment": "Lễ phép",
        "competencies_comment": MARKUP,
        "year": {
            "rating": "excellent",
            "completion": "promoted",
            "award": "excellent",
            "absent_sessions": 0,
        },
        "profile_version": {
            "id": version_id,
            "source": "Circular 27/2020/TT-BGDĐT, amended by 89/2026",
        },
    }
    assert len(hoa["traits"]) == 15 and hoa["traits"][0]["name"] == "Yêu nước"


def test_every_card_says_what_the_results_screen_says(p, rated, live, card, rows):
    shown = rows(who=BOARD)
    for name, made in live().items():
        said = card(made["id"])["snapshot"]
        assert [(s["level"], s["test"]) for s in said["subjects"]] == [
            (s["end_level"], s["end_test"]) for s in shown[name]["subjects"]
        ]
        traits = {trait["code"]: trait["level"] for trait in said["traits"]}
        assert traits == shown[name]["traits"]["end_term"]
        assert said["year"] == {key: shown[name]["year"][key] for key in said["year"]}


def test_the_results_screen_answers_as_before(p, rated, results):
    body = results().json()
    assert set(body) == {
        "form",
        "locked",
        "is_last_term",
        "subjects",
        "not_taught",
        "traits",
        "students",
    }
    student = body["students"][0]
    assert set(student["subjects"][0]) == {
        "subject",
        "mid_level",
        "mid_test",
        "end_level",
        "end_test",
    }
    assert set(student["year"]) == {
        "rating",
        "state",
        "reason",
        "missing",
        "missing_traits",
        "completion",
        "award",
        "award_id",
        "can_award",
        "absent_sessions",
    }


def test_what_the_previous_school_gave_is_marked(
    schools, p, make_book, rate, close, live, card, comment
):
    a = schools[0]
    with school_scope(a.pk):
        for subject, kind, given in (
            ("ethics", "end_level", {"result": "done"}),
            ("ethics", "mid_level", {"result": "done"}),
            ("maths", "end_test", {"value": 6}),
            ("vietnamese", "mid_test", {"value": 6}),  # not of the end of the year
        ):
            CarriedResult.objects.create(
                school=a,
                student=p["lan"],
                term=p["hk2"],
                subject=p[subject],
                kind=kind,
                index=1,
                entered_by=p["t1"],
                **given,
            )
    make_book("ethics", lan={"end_level": None})
    make_book("maths", lan={"end_test": None})
    make_book("vietnamese", lan={"mid_test": None})
    rate("lan")
    close()
    said = card(live()["Lan"]["id"])["snapshot"]
    found = {s["subject_name"]: (s["level"], s["test"], s["carried"]) for s in said["subjects"]}
    assert found == {
        "ethics": ("done", None, True),
        "maths": ("well_done", 6, True),
        "vietnamese": ("well_done", 9, False),
    }


def test_a_carried_score_of_a_subject_without_a_test_says_nothing(
    schools, p, make_books, rate, close, live, card
):
    a = schools[0]
    with school_scope(a.pk):
        CarriedResult.objects.create(
            school=a,
            student=p["lan"],  # who arrived
            term=p["hk2"],
            subject=p["ethics"],
            kind="end_test",
            index=1,
            value=6,
            entered_by=p["t1"],
        )
    make_books()
    rate("lan")
    close()
    ethics = card(live()["Lan"]["id"])["snapshot"]["subjects"][0]
    assert (ethics["subject_name"], ethics["test"], ethics["carried"]) == ("ethics", None, False)


@pytest.fixture
def case_book(schools, p, make_book, monkeypatch):
    """`case_book("4A", {student: case})`: approved HK II books of the case's four subjects, the
    first three with a test; a missing one is cleared after the approval, which would refuse it."""
    a = schools[0]
    monkeypatch.setattr(primary, "TESTED", (*primary.TESTED, "science"))
    with school_scope(a.pk):
        p["science"] = Subject.objects.create(
            school=a, name="science", code="science", primary_code="science"
        )

    def make(klass, cases):
        with school_scope(a.pk):
            SubjectLoad.objects.create(
                school=a,
                school_year=p["year"],
                grade=p[klass].grade,
                subject=p["science"],
                periods_per_year=70,
            )
            teach(a, p["t1"], p["science"], p[klass])
        codes = {"T": "well_done", "H": "done", "C": "not_done", None: "well_done"}
        for at, subject in enumerate(("vietnamese", "maths", "science", "ethics")):
            given = {}
            for name, case in cases.items():
                given[name] = {"end_level": codes[case["levels"][at]]}
                if at < 3:
                    given[name]["end_test"] = case["tests"][at] or 9
            with without_triggers("grades_gradebookcolumn"):  # science has no mid-term test
                make_book(subject, klass, **given)
            for name, case in cases.items():
                for kind, values in (("end_level", case["levels"]), ("end_test", case["tests"])):
                    if at < len(values) and values[at] is None:
                        clear(a, p, subject, klass, kind, name)

    return make


def clear(school, p, subject, klass, kind, student):
    with without_triggers("grades_scoreentry"), school_scope(school.pk):
        ScoreEntry.objects.create(
            school=school,
            column=GradebookColumn.objects.get(
                gradebook__subject=p[subject],
                gradebook__school_class=p[klass],
                gradebook__term=p["hk2"],
                kind=kind,
            ),
            student=p[student],
            entered_by=p["t1"],
        )


def test_every_final_case_of_the_fixture_makes_a_card_saying_so(
    schools, p, r, case_book, make_book, rate, close, issue, card
):
    a = schools[0]
    cases = {f"case_{case['id']}": case for case in CASES}
    untested = {name for name, case in cases.items() if not case["tests"]}
    grade_5 = {name for name, case in cases.items() if case.get("grade") == 5}
    assert (untested, grade_5, len(cases)) == ({"case_L"}, {"case_P"}, 16)
    with school_scope(a.pk):
        p["4C"] = r["4C"] = SchoolClass.objects.create(
            school=a, school_year=p["year"], grade=p["4A"].grade, name="4C"
        )
        teach(a, p["t1"], p["ethics"], p["4C"])
        classes = {
            name: "4C" if name in untested else "5A" if name in grade_5 else "4A" for name in cases
        }
        for name, klass in classes.items():
            p[name] = make_student(a, name)
            enroll(a, p[name], p[klass])
    for klass in ("4A", "5A"):
        case_book(klass, {name: cases[name] for name in cases if classes[name] == klass})
    make_book("ethics", "4C")
    for name, case in cases.items():
        given = case.get("traits", {})
        levels = dict.fromkeys(p["all good"], given["all"]) if "all" in given else {}
        if "one" in given:
            levels = {"honesty": given["one"]}
        rate(name, klass=classes[name], **levels)
    with without_triggers("grades_gradebookcolumn"):
        close("4A", (*CODES, "science"))
        close("5A", (*CODES, "science"))
    close("4C", ("ethics",))

    said, refused = {}, {}
    for klass in ("4A", "4C", "5A"):
        response = issue(klass)
        refused |= reasons(response)
        for made in response.json()["cards"]:
            said[made["student_name"]] = card(made["id"])["snapshot"]["year"]
    for name, case in cases.items():
        expected = {"award": None, "completion": "promoted", **case["expected"]}
        if expected["rating"] == "insufficient":
            assert (name not in said, refused[name]) == (True, "rating")
        else:
            assert name not in refused
            assert said[name] == {**expected, "absent_sessions": 0}, name


# --- who gets one -----------------------------------------------------------------------------


def test_a_student_without_a_final_year_is_returned_with_the_year(
    schools, p, make_books, rate, close, issue
):
    make_books()
    rate("hoa")
    rate("lan", honesty=None)
    close()
    response = issue()
    assert [c["student_name"] for c in response.json()["cards"]] == ["Hoa"]  # Tam left
    assert reasons(response) == {"Khoa": "rating", "Lan": "rating"}
    lan = response.json()["not_made"][1]
    assert (lan["id"], lan["year"]["state"]) == (p["lan"].pk, "insufficient")
    assert lan["year"]["missing_traits"] == ["honesty"]
    assert "learning" not in lan and "conduct" not in lan


@pytest.mark.parametrize("key", ["annual_ratings", "completion_min", "awards"])
def test_rules_that_say_too_little_make_no_card(p, rated, edit_rules, issue, key):
    edit_rules(lambda rules: rules.pop(key))
    response = issue()
    assert response.json()["cards"] == []
    assert reasons(response) == dict.fromkeys(("Hoa", "Khoa", "Lan"), "rules")


def test_a_moved_students_first_semester_must_be_locked_in_the_class_they_left(
    schools, p, make_book, make_books, rate, lock, close, issue
):
    make_book("maths", "4A", "hk1")
    with school_scope(schools[0].pk):
        move(schools[0], p, "hoa")
    make_books("4B")
    rate("hoa", "mai", klass="4B")
    close("4B")
    response = issue("4B")
    assert reasons(response) == {"Hoa": "first_semester_open"}
    assert [c["student_name"] for c in response.json()["cards"]] == ["Mai"]
    for subject in ("ethics", "vietnamese"):
        make_book(subject, "4A", "hk1")
    lock("hk1", klass="4A")
    assert [c["student_name"] for c in issue("4B").json()["cards"]] == ["Hoa", "Mai"]


def test_a_card_of_the_class_a_student_was_moved_out_of_is_named(
    schools, p, rated, live, make_books, rate, close, issue
):
    live()
    with school_scope(schools[0].pk):
        move(schools[0], p, "hoa")
    make_books("4B")
    rate("mai", klass="4B")
    close("4B")
    response = issue("4B")
    assert reasons(response) == {"Hoa": "card_in_other_class"}
    assert response.json()["not_made"][0]["card_class"] == "4A"


def test_no_card_before_the_last_term_is_locked_or_over(schools, p, make_books, issue, lock, rated):
    lock("hk2", klass="4A", action="unlock")
    response = issue()
    assert (response.status_code, response.json()) == (400, {"status": ["semester_open"]})
    lock("hk2", klass="4A")
    with school_scope(schools[0].pk):
        Term.objects.filter(pk=p["hk2"].pk).update(ends_on=TODAY + DAY)
    response = issue()
    assert (response.status_code, response.json()) == (400, {"status": ["term_running"]})


# --- the award that is entered ----------------------------------------------------------------


def test_no_card_is_made_while_an_award_is_not_looked_at(schools, p, rated, issue):
    response = issue(awards_checked=[])
    assert response.status_code == 200, response.content
    assert response.json()["undecided_awards"] == [{"id": p["khoa"].pk, "name": "Khoa"}]
    assert (response.json()["cards"], response.json()["not_made"]) == ([], [])
    # The students named, never a yes for whoever is undecided by now.
    for said in (True, None):
        assert issue(awards_checked=said).status_code == 400
    with school_scope(schools[0].pk):
        assert not ReportCard.objects.exists()
    response = issue()
    assert response.json()["undecided_awards"] == []
    assert len(response.json()["cards"]) == 3


def test_an_undecided_student_the_question_did_not_name_is_asked_about(schools, p, rated, issue):
    response = issue(awards_checked=[p["hoa"].pk])
    assert response.status_code == 200, response.content
    assert response.json()["undecided_awards"] == [{"id": p["khoa"].pk, "name": "Khoa"}]
    with school_scope(schools[0].pk):
        assert not ReportCard.objects.exists()
    assert len(issue(awards_checked=[p["khoa"].pk]).json()["cards"]) == 3


def test_the_first_request_need_not_say_anything_of_awards(p, rated, call, client_of):
    body = {"school_class": p["4A"].pk}
    response = call(client_of(BOARD), "post", "report-cards/make/", body)
    assert [entry["name"] for entry in response.json()["undecided_awards"]] == ["Khoa"]


@pytest.mark.parametrize("given, award", [(True, "outstanding"), (False, None)])
def test_an_entry_given_or_not_decides_it(schools, p, rated, raw, issue, card, given, award):
    with school_scope(schools[0].pk):
        raw("khoa", given=given)
    body = issue(awards_checked=[]).json()
    assert body["undecided_awards"] == []
    khoa = next(c for c in body["cards"] if c["student_name"] == "Khoa")
    assert card(khoa["id"])["snapshot"]["year"]["award"] == award


def test_only_who_would_get_a_card_now_is_asked_about(
    schools, p, make_books, rate, close, issue, edit_rules
):
    make_books(maths={"khoa": {"end_test": 8}, "lan": {"end_test": 8}})
    rate("khoa")
    rate("lan", honesty=None)
    close()
    body = issue(awards_checked=[]).json()
    assert [entry["name"] for entry in body["undecided_awards"]] == ["Khoa"]
    assert [entry["name"] for entry in body["not_made"]] == ["Hoa", "Lan"]
    issue()
    assert issue(awards_checked=[]).json()["undecided_awards"] == []  # has a card


def test_a_live_card_takes_no_award(schools, p, rated, live, raw, enter, revoke, card, refused):
    a = schools[0]
    khoa = live()["Khoa"]
    refused("primaryaward_report_card_open", a, lambda: raw("khoa"))
    response = enter("khoa")
    assert (response.status_code, response.json()) == (
        400,
        {"constraint": ["primaryaward_report_card_open"]},
    )
    assert revoke(khoa["id"]).status_code == 200
    assert enter("khoa").status_code == 200
    again = live()["Khoa"]
    assert again["replaces"] == khoa["id"]
    assert card(again["id"])["snapshot"]["year"]["award"] == "outstanding"
    assert card(khoa["id"])["snapshot"]["year"]["award"] is None


INSERT_CARD = """
INSERT INTO report_cards_reportcard (number, school_id, school_year_id, school_class_id,
    student_id, made_by_id, snapshot, snapshot_sha256, status)
VALUES (gen_random_uuid(), %s, %s, %s, %s, %s, '{"form": "primary"}', repeat('0', 64),
    'signing_subjects')
"""


def test_an_award_that_waited_behind_a_card_is_refused(
    schools, p, rated, raw, refused, app_conn, lock_wait
):
    a = schools[0]
    ids = [a.pk, *(p[key].pk for key in ("year", "4A", "khoa", "t1"))]
    award = lambda: refused("primaryaward_report_card_open", a, lambda: raw("khoa"))  # noqa: E731
    behind(app_conn, lock_wait, a, INSERT_CARD, ids, award)
    with school_scope(a.pk):
        assert not PrimaryAward.objects.exists()


# --- what a live card holds -----------------------------------------------------

PRIMARY = {"form": "primary"}


def test_a_live_card_holds_what_it_was_made_from(
    schools, p, rated, raw_card, raw_event, lock, refused
):
    a, day = schools[0], TODAY - 5 * DAY
    with school_scope(a.pk):
        entry = TimetableEntry.objects.create(
            school=a,
            school_year=p["year"],
            school_class=p["4A"],
            weekday=day.isoweekday(),
            bell_period=BellPeriod.objects.create(
                school=a,
                school_year=p["year"],
                session="morning",
                number=1,
                starts_at="7:00",
                ends_at="7:45",
            ),
            subject=p["maths"],
            teacher=p["t1"],
            valid_from=TODAY - 20 * DAY,
        )
        pk = raw_card("hoa", "4A", snapshot=PRIMARY).pk

    def mark():
        AttendanceMark.objects.create(
            school=a,
            entry=entry,
            on=day,
            student=p["hoa"],
            status="absent_unexcused",
            recorded_by=p["t1"],
        )

    def unlock():
        lock("hk2", klass="4A", action="unlock")

    term = Term.objects.filter(pk=p["hk1"].pk)
    held = {
        "reportcard_one_live_per_student_year": lambda: raw_card("hoa", "4A", snapshot=PRIMARY),
        "attendancemark_report_card_open": mark,
        "term_report_cards_live": lambda: term.update(ends_on=TODAY - 11 * DAY),
    }
    for constraint, write in held.items():
        refused(constraint, a, write)
    with pytest.raises(Exception, match="report card") as raised:
        unlock()
    assert raised.value.__cause__.diag.constraint_name == "semesterlockstep_report_cards_open"
    with school_scope(a.pk):
        raw_event(pk, "revoked", reason="x")
        mark()
    refused("reportcard_replaces_revoked", a, lambda: raw_card("hoa", "4A", snapshot=PRIMARY))
    unlock()
    again = lambda: raw_card("hoa", "4A", snapshot=PRIMARY, replaces_id=pk)  # noqa: E731
    refused("reportcard_semesters_locked", a, again)


# --- a year spent in both Levels --------------------------------------------------------------


def test_from_a_secondary_to_a_primary_class_inside_the_year(
    schools, p, make_book, make_books, rate, close, issue, card, lock
):
    a = schools[0]
    with school_scope(a.pk):
        Enrollment.objects.filter(student=p["bao"]).update(
            valid_to=TODAY - 10 * DAY, reason_ended=Enrollment.ReasonEnded.CLASS_CHANGE
        )
        Enrollment.objects.create(
            school=a,
            student=p["bao"],
            school_year=p["year"],
            school_class=p["4A"],
            valid_from=TODAY - 9 * DAY,
            reason_started=Enrollment.ReasonStarted.CLASS_CHANGE,
        )
    make_books()
    rate("bao", "hoa")
    close()
    response = issue()
    assert reasons(response)["Bao"] == "first_semester_open"
    assert [c["student_name"] for c in response.json()["cards"]] == ["Hoa"]
    with without_triggers("grades_semesterlockstep"):  # 7A's own books are not built
        lock("hk1", klass="7A")
    made = next(c for c in issue().json()["cards"] if c["student_name"] == "Bao")
    said = card(made["id"])["snapshot"]
    assert (said["form"], said["year"]["rating"]) == ("primary", "excellent")


# --- signing ----------------------------------------------------------------------------------


@pytest.fixture
def signer(schools, p, credentials):
    with school_scope(schools[0].pk):
        SignerCredential.objects.create(
            school=schools[0],
            membership=p["heads"]["4A"],
            provider="fake",
            credential_id="SECRET-head",
        )


@pytest.fixture
def sign(signer, ask, turns):
    """`sign("subject", "homeroom")`: those steps of 4A, one request a subject."""
    who = {"subject": T1, "homeroom": HEAD}

    def run(*steps):
        for step in steps:
            for subject in CODES if step == "subject" else (None,):
                response = ask(who.get(step, PRINCIPAL), step, subject, "4A")
                assert response.status_code == 201, response.content
                assert turns(response.json()["id"]) == "signed"

    return run


@pytest.fixture
def signed_cards(rated, live, sign, files_root):
    """{student name: id} of 4A's cards, signed by everyone."""
    cards = {name: card["id"] for name, card in live().items()}
    sign("subject", "homeroom", "principal", "school")
    return cards


def test_the_chain_runs_through_a_primary_class(
    schools, p, rated, live, signer, sign, call, client_of, card
):
    pk = live()["Hoa"]["id"]
    said = card(pk)["snapshot"]
    to_sign = lambda who: call(client_of(who), "get", "report-cards/to-sign/").json()  # noqa: E731
    offered = {entry["subject_name"]: entry for entry in to_sign(T1)}
    assert set(offered) == set(CODES)  # one request is one subject
    shown = offered["maths"]["cards"][0]
    assert (shown["id"], shown["year_result"]) == (pk, None)
    assert shown["subject_result"] == next(
        s for s in said["subjects"] if s["subject_name"] == "maths"
    )
    assert (shown["subject_result"]["level"], shown["subject_result"]["test"]) == ("well_done", 9)
    assert shown["subject_result"]["comment"] == "Tính nhanh"
    assert to_sign(HEAD) == []
    seen = []
    for step in ("subject", "homeroom", "principal", "school"):
        sign(step)
        seen.append(card(pk)["status"])
        if step == "subject":
            (entry,) = to_sign(HEAD)
            assert (entry["step"], entry["cards"][0]["year_result"]) == ("homeroom", said["year"])
    assert seen == ["signing_homeroom", "signing_principal", "signing_school", "issued"]
    assert card(pk)["snapshot"] == said


# --- the files --------------------------------------------------------------------------------


@pytest.fixture
def hoa(signed_cards, frozen):
    return frozen(signed_cards["Hoa"])


def full(snapshot):
    """What Hoa's card does not have, written over it."""
    snapshot["subjects"][0].update(carried=True, level="done")
    snapshot["subjects"][1].update(level="not_done", comment=MARKUP + "\x0b")
    snapshot["traits"][0]["level"] = "met"
    snapshot["traits"][14]["level"] = "needs_effort"
    snapshot["year"] = {
        "rating": "not_done",
        "completion": "pending",
        "award": None,
        "absent_sessions": 3,
    }


def test_the_xml_says_what_the_card_says(hoa):
    card, signatures = hoa
    root = etree.fromstring(xml.build(card, signatures))
    form = root.find("DU_LIEU_HOC_BA/KET_QUA_TIEU_HOC")
    assert root.findtext("DU_LIEU_HOC_BA/THONG_TIN_CHUNG/HO_TEN") == "Hoa"
    subjects = {s.findtext("TEN_MON"): s for s in form.findall("KET_QUA_MON_HOC/MON_HOC")}
    assert list(subjects) == ["ethics", "maths", "vietnamese"]
    maths, ethics = subjects["maths"], subjects["ethics"]
    assert [child.tag for child in maths] == [
        "MA_MON",
        "TEN_MON",
        "GIAO_VIEN",
        "MUC_DAT_DUOC",
        "DIEM_KIEM_TRA",
        "NHAN_XET",
    ]
    assert (maths.findtext("MUC_DAT_DUOC"), maths.findtext("DIEM_KIEM_TRA")) == (
        "Hoàn thành tốt",
        "9",
    )
    assert ethics.find("DIEM_KIEM_TRA") is None and ethics.find("NHAN_XET") is None
    traits = form.findall("PHAM_CHAT_NANG_LUC/TIEU_CHI")
    assert len(traits) == 15
    assert [child.text for child in traits[0]] == ["Phẩm chất", "Yêu nước", "Tốt"]
    assert form.findtext("PHAM_CHAT_NANG_LUC/NHAN_XET_PHAM_CHAT") == "Lễ phép"
    assert form.findtext("PHAM_CHAT_NANG_LUC/NHAN_XET_NANG_LUC") == MARKUP
    assert [(child.tag, child.text) for child in form.find("TONG_KET")] == [
        ("DANH_GIA", "Hoàn thành xuất sắc"),
        ("LEN_LOP", "Được lên lớp"),
        ("DANH_HIEU", "Học sinh Xuất sắc"),
        ("SO_BUOI_NGHI", "0"),
    ]
    assert len(root.findall("DANH_SACH_CHU_KY/GVBM")) == 3
    assert len(root.findall("PHAT_HANH/KY_PHAT_HANH")) == 1


def test_the_other_values_of_a_card_validate_and_are_worded(hoa):
    card, signatures = hoa
    other = with_snapshot(card, full)
    form = etree.fromstring(xml.build(other, signatures)).find("DU_LIEU_HOC_BA/KET_QUA_TIEU_HOC")
    ethics, maths = form.findall("KET_QUA_MON_HOC/MON_HOC")[:2]
    assert ethics.findtext("TU_TRUONG_CU") == "true"
    assert maths.findtext("NHAN_XET") == MARKUP
    assert form.find("TONG_KET/DANH_HIEU") is None
    html = pdf.html(other, signatures)
    for said in (
        "từ trường cũ",
        "Chưa hoàn thành",
        "Chờ xét lại",
        "Cần cố gắng",
        "Không có",
        "<td>3</td>",
    ):
        assert said in html, said
    # In the subject's cell: the level or the score may be the previous School's.
    cell = r"<td>ethics<small>[^<]*</small><small>từ trường cũ</small></td>\s*<td>Hoàn thành</td>"
    assert re.search(cell, html)
    outstanding = with_snapshot(card, lambda s: s["year"].update(award="outstanding"))
    said = "Học sinh Tiêu biểu hoàn thành tốt trong học tập và rèn luyện"
    assert said in pdf.html(outstanding, signatures)
    assert said in xml.build(outstanding, signatures).decode()
    assert "Tiêu biểu" not in html + pdf.html(card, signatures)


def test_a_comment_of_control_characters_alone_is_left_out(hoa):
    card, signatures = hoa

    def controls(snapshot):
        snapshot["subjects"][1]["comment"] = "\x01"
        snapshot["qualities_comment"] = "\x01\x0b"

    data = xml.build(with_snapshot(card, controls), signatures)
    form = etree.fromstring(data).find("DU_LIEU_HOC_BA/KET_QUA_TIEU_HOC")
    assert form.findall("KET_QUA_MON_HOC/MON_HOC")[1].find("NHAN_XET") is None
    assert form.find("PHAM_CHAT_NANG_LUC/NHAN_XET_PHAM_CHAT") is None


@pytest.mark.parametrize(
    "change",
    [
        lambda s: s["subjects"][0].update(level="pass"),
        lambda s: s["traits"][0].update(level="fair"),
        lambda s: s["traits"][0].update(group="another"),
        lambda s: s["year"].update(rating="good"),
        lambda s: s["year"].update(completion="unavailable"),
        lambda s: s["year"].update(award="good"),
    ],
)
def test_a_code_without_words_gives_no_file(hoa, change):
    card, signatures = hoa
    other = with_snapshot(card, change)
    for build in (xml.build, pdf.html):
        with pytest.raises(KeyError):
            build(other, signatures)


def test_a_form_the_files_do_not_know_gives_none(hoa):
    card, signatures = hoa
    other = with_snapshot(card, lambda s: s.update(form="another"))
    for build in (xml.build, pdf.html):
        with pytest.raises(KeyError):
            build(other, signatures)


def test_the_pdf_says_the_primary_content_and_markup_stays_text(hoa):
    html = pdf.html(*hoa)
    heads = re.findall(r"<h2>(.*?)</h2>", html)
    assert heads == ["Kết quả các môn học", "Phẩm chất", "Năng lực", "Kết quả", "Chữ ký số"]
    first = html.split('<table class="marks">')[1].split("</thead>")[0]
    assert re.findall(r"<th(?: [^>]*)?>(.*?)</th>", first) == [
        "Môn học, giáo viên",
        "Mức đạt được",
        "Điểm kiểm tra",
        "Nhận xét",
    ]
    for said in (
        "Hoàn thành tốt",
        "Tính nhanh",
        "Yêu nước",
        "Năng lực chung",
        "Năng lực đặc thù",
        "Lễ phép",
        "Hoàn thành xuất sắc",
        "Được lên lớp",
        "Học sinh Xuất sắc",
        "Thông tư 27/2020/TT-BGDĐT, sửa đổi bởi 89/2026",
        "&lt;script&gt;alert(1)",
        "Bản thể hiện của học bạ số, không thay thế bản số đã ký",
    ):
        assert said in html, said
    assert "<script" not in html and "Rèn luyện" not in html


def test_the_pdf_is_built_and_says_the_text(hoa, poppler, tmp_path):
    path = tmp_path / "card.pdf"
    path.write_bytes(pdf.build(*hoa))
    text = " ".join(run("pdftotext", str(path), "-").split())
    for said in (
        "Tính nhanh",
        "Năng lực đặc thù",
        "Hoàn thành xuất sắc",
        "<script>alert(1)</script>",
        str(hoa[0].number),
    ):
        assert said in text, said
    assert "root:" not in text


def test_the_task_builds_the_files_once(
    schools, p, signed_cards, pdfs, files, frozen, call, client_of
):
    build = lambda: build_class_files.func(  # noqa: E731
        school_id=schools[0].pk, class_id=p["4A"].pk, member_id=p["t1"].pk
    )
    assert build() == {"built": 3, "failed": 0}
    first = {key: record.pk for key, record in files().items()}
    assert set(first) == {(pk, kind) for pk in signed_cards.values() for kind in ("xml", "pdf")}
    assert build() == {"built": 3, "failed": 0}
    assert {key: record.pk for key, record in files().items()} == first
    where = f"school_class={p['4A'].pk}"
    counts = call(client_of(BOARD), "get", f"report-cards/build-files/?{where}")
    assert counts.json() == {"issued": 3, "built": 3, "failed": 0}
    assert call(client_of(BOARD), "get", f"report-cards/files/?{where}&kind=xml").status_code == 200


# --- access and cost --------------------------------------------------------------------------


def test_the_board_manages_and_the_classs_homeroom_teacher_reads(
    schools, p, rated, issue, live, revoke, call, client_of, admin_b
):
    pk = live()["Hoa"]["id"]
    listed, one = f"report-cards/?school_class={p['4A'].pk}", f"report-cards/{pk}/"
    for path in (listed, one):
        for who, code in ((BOARD, 200), (HEAD, 200), (HEAD_B, 403), (T1, 403)):
            assert call(client_of(who), "get", path).status_code == code, (who, path)
    for who in (HEAD, HEAD_B, T1, "admin-a@example.com"):
        assert issue(who=who).status_code == 403, who
        assert revoke(pk, who=who).status_code == 403, who
    client = sign_in(B, "admin-b@example.com")
    assert client.get(f"/api/setup/{one}", HTTP_HOST=B).status_code == 404
    with school_scope(schools[1].pk):
        assert not ReportCard.objects.exists()


def test_the_query_counts_do_not_grow_with_the_students(
    schools, p, make_books, rate, close, issue, revoke
):
    a = schools[0]
    with school_scope(a.pk):
        for n in range(8):
            p[f"n{n}"] = make_student(a, f"New {n}")
            enroll(a, p[f"n{n}"], p["4A"])
    make_books()
    rate("hoa", "khoa", "lan", *(f"n{n}" for n in range(8)))
    close()

    def count():
        with CaptureQueriesContext(connection) as queries:
            response = issue()
        assert response.status_code == 200, response.content
        return len(queries), response.json()

    many, body = count()
    assert len(body["cards"]) == 11
    assert revoke(body["cards"][0]["id"]).status_code == 200
    one, body = count()
    assert len(body["cards"]) == 12
    assert one == many
