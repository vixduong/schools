"""What a Guardian sees of a child in Primary (docs/slices/2-slice-5.md, Part A), field by field:
released levels and tests, the results of a locked semester and of the year, and the issued report
card. The calculation is tested with the class results; here only what reaches the family, when,
and that it is the child's own."""

# The Primary report card fixtures (the Primary class-results world, locked and signed) are
# imported by name.
# ruff: noqa: F401, F811

import json

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from accounts.models import Membership
from grades.models import CarriedResult, GradebookColumn, TraitRating
from grades.tests.conftest import primary_profile, teach
from grades.tests.test_primary_results import (
    CODES,
    HEAD,
    edit_rules,
    make_book,
    make_books,
    move,
    p,
    rate,
    raw,
)
from report_cards.tasks import build_class_files
from report_cards.tests.conftest import (
    DAY,
    TODAY,
    _as_app_role,
    ask,
    board_member,
    call,
    client_of,
    credentials,
    files_root,
    lock,
    over,
    principal,
    profile_versions,
    provider,
    r,
    revoke,
    shown,
    signers,
    turns,
    w,
    without_triggers,
)
from report_cards.tests.test_card_files import pdfs
from report_cards.tests.test_primary_report_cards import (
    close,
    comment,
    issue,
    live,
    rated,
    sign,
    signed_cards,
    signer,
)
from schools.models import AssessmentProfileVersion, Enrollment, GuardianLink, Student, SubjectLoad
from schools.tests.factories import make_membership, make_student, make_subject
from tenancy.rls import school_scope
from testing import A, enroll, make_account

CELLS = {  # in every book of `filled`
    "hoa": {"mid_level": "done", "mid_test": 7, "end_level": "well_done", "end_test": 10},
    "khoa": {"mid_level": "not_done", "mid_test": 3, "end_level": "not_done", "end_test": 2},
}
HOAS, KHOAS = "0912000021", "0912000022"  # the Guardians of Hoa and of Khoa, both of 4A
NOTHING = {"locked": False, "semester": None, "year": None}


def link(school, membership, student, **fields):
    GuardianLink.objects.create(
        school=school,
        membership=membership,
        student=student,
        relation="mother",
        **{"valid_from": TODAY - 30 * DAY, **fields},
    )


@pytest.fixture
def guardian(schools, p):
    """`guardian("lan")`: a new Guardian of the student; their sign-in."""

    def linked(student, phone="0912000023", **fields):
        account = make_account(None, phone, "Phụ huynh")
        with school_scope(schools[0].pk):
            link(schools[0], make_membership(schools[0], account), p[student], **fields)
        return phone

    return linked


@pytest.fixture
def families(guardian):
    guardian("hoa", HOAS)
    guardian("khoa", KHOAS)


@pytest.fixture
def get(client_of):
    """`get(who, "children/1/results/")`: a GET under /api/portal/."""
    return lambda who, path: client_of(who).get(f"/api/portal/{path}", HTTP_HOST=A)


@pytest.fixture
def seen(p, get):
    """`seen("hoa", "results", "hk2")`: the JSON, as Hoa's Guardian."""

    def read(student, what="results", term="hk2", who=HOAS):
        response = get(who, f"children/{p[student].pk}/{what}/?term={p[term].pk}")
        assert response.status_code == 200, response.content
        return response.json()

    return read


@pytest.fixture
def rate_with(schools, p):
    """`rate_with("hoa", "mid_term", qualities="Lễ phép", honesty="met")`: as `rate`, with the two
    comments."""

    def make(student, checkpoint, term="hk2", qualities="", competencies="", **changed):
        with school_scope(schools[0].pk):
            TraitRating.objects.create(
                school=schools[0],
                school_year=p["year"],
                term=p[term],
                school_class=p["4A"],
                student=p[student],
                checkpoint=checkpoint,
                levels={k: v for k, v in {**p["all good"], **changed}.items() if v is not None},
                qualities_comment=qualities,
                competencies_comment=competencies,
                rated_by=p["t1"],
            )

    return make


@pytest.fixture
def lock_4a(lock):
    """`lock_4a("hk1", action="unlock")`: `lock` of 4A when no class is given."""
    return lambda *terms, **given: lock(*terms, **{"klass": "4A", **given})


@pytest.fixture
def filled(families, p, make_book, rate_with, comment):
    """4A with every field of Hoa's and of Khoa's filled, each with a value of its own; nothing is
    locked yet."""
    for term in ("hk1", "hk2"):
        for subject in CODES:
            make_book(subject, term=term, **CELLS)
            for student in ("hoa", "khoa"):
                comment(subject, student, f"{subject} {term} {student}", term=term)
        for checkpoint in ("mid_term", "end_term"):
            for student, honesty in (("hoa", "met"), ("khoa", "needs_effort")):
                rate_with(
                    student,
                    checkpoint,
                    term,
                    qualities=f"PC {checkpoint} {term} {student}",
                    competencies=f"NL {checkpoint} {term} {student}",
                    honesty=honesty if checkpoint == "mid_term" or student == "khoa" else "good",
                )


def head(p, term="hk2", locked=()):
    """What the answer says of a Primary child's terms, whatever is locked."""
    return {
        "term": p[term].pk,
        "term_name": p[term].name,
        "terms": [
            {"id": p[key].pk, "name": p[key].name, "locked": key in locked}
            for key in ("hk1", "hk2")
        ],
        "form": "primary",
    }


def semester(rules, term, student="hoa"):
    """Hoa's semester as `filled` made it: all good, but honesty at the mid-term."""

    def checkpoint(name, **changed):
        return {
            "levels": [
                {**trait, "level": changed.get(trait["code"], "good")} for trait in rules["traits"]
            ],
            "qualities_comment": f"PC {name} {term} {student}",
            "competencies_comment": f"NL {name} {term} {student}",
        }

    return {
        "comments": [
            {"subject_name": subject, "comment": f"{subject} {term} {student}"}
            for subject in sorted(CODES)
        ],
        "traits": {
            "mid_term": checkpoint("mid_term", honesty="met"),
            "end_term": checkpoint("end_term"),
        },
    }


HOAS_YEAR = {
    "rating": "excellent",
    "completion": "promoted",
    "award": "excellent",
    "absent_sessions": 0,
}


@pytest.fixture
def rules(p):
    return AssessmentProfileVersion.objects.get(level_kind="primary").rules


def keys(value):
    """Every key of a JSON body, at any depth."""
    if isinstance(value, dict):
        return set(value) | set().union(set(), *map(keys, value.values()))
    return set().union(set(), *map(keys, value)) if isinstance(value, list) else set()


# --- scores/ -------------------------------------------------------------------------------------


def test_a_level_or_a_test_shows_once_its_column_is_released(
    schools, p, families, make_book, comment, seen
):
    make_book(
        "maths",
        status="draft",
        hoa={"mid_level": "done", "mid_test": 7, "end_level": "not_done", "end_test": 4},
        khoa={"mid_level": "not_done", "mid_test": 3},
    )
    comment("maths", "hoa", "Tính nhanh")
    before = {"term": p["hk2"].pk, "term_name": p["hk2"].name, "gradebooks": []}
    assert seen("hoa", "scores") == before
    with school_scope(schools[0].pk):
        GradebookColumn.objects.filter(kind__in=("mid_level", "mid_test")).update(
            released_at=timezone.now(), released_by=p["t1"]
        )
    cell = {"index": 1, "value": None, "result": None, "changed_after_release": False}
    assert seen("hoa", "scores") == {
        **before,
        "gradebooks": [
            {
                "form": "primary",
                "subject_name": "maths",
                "class_name": "4A",
                "columns": [
                    {**cell, "kind": "mid_level", "result": "done"},
                    {**cell, "kind": "mid_test", "value": 7.0},
                ],
            }
        ],
    }


def test_a_released_cell_the_previous_school_gave_is_blank_as_in_a_secondary_book(
    schools, p, guardian, make_book, carried, seen
):
    carried("maths", "mid_test", value=6)
    make_book("maths", lan={"mid_test": None})
    (book,) = seen("lan", "scores", who=guardian("lan"))["gradebooks"]
    found = {c["kind"]: (c["value"], c["result"]) for c in book["columns"]}
    assert (found["mid_test"], found["end_test"]) == ((None, None), (9.0, None))


# --- results/: when ------------------------------------------------------------------------------


def test_nothing_is_shown_before_the_lock_and_all_of_it_goes_with_an_unlock(
    schools, p, filled, rules, lock_4a, seen
):
    with school_scope(schools[0].pk):  # 4A's homeroom teacher, who reads it unlocked as such
        link(schools[0], Membership.objects.get(account__email=HEAD), p["hoa"])
    everyone = (HOAS, HEAD)
    for who in everyone:
        for term in ("hk1", "hk2"):
            assert seen("hoa", term=term, who=who) == head(p, term) | NOTHING, (who, term)
    lock_4a("hk1")
    first = {
        **head(p, "hk1", locked=["hk1"]),
        "locked": True,
        "semester": semester(rules, "hk1"),
        "year": None,
    }
    for who in everyone:
        assert seen("hoa", term="hk1", who=who) == first
        assert seen("hoa", who=who) == head(p, locked=["hk1"]) | NOTHING
    lock_4a("hk2")
    for who in everyone:
        assert seen("hoa", who=who) == {
            **head(p, locked=["hk1", "hk2"]),
            "locked": True,
            "semester": semester(rules, "hk2"),
            "year": HOAS_YEAR,
        }
        assert seen("hoa", term="hk1", who=who)["year"] is None
    lock_4a("hk2", action="unlock")
    for who in everyone:
        assert seen("hoa", who=who) == head(p, locked=["hk1"]) | NOTHING
        assert seen("hoa", term="hk1", who=who) == first
    lock_4a("hk1", action="unlock")
    assert seen("hoa", term="hk1") == head(p, "hk1") | NOTHING


def test_the_year_waits_for_the_lock_of_the_class_the_child_left(
    schools, p, filled, make_books, make_book, rate, comment, lock_4a, seen
):
    a = schools[0]
    with school_scope(a.pk):
        move(a, p, "hoa", on=TODAY - 5 * DAY)
    for subject in CODES:
        make_book(subject, "4B", "hk1")
    make_books("4B")
    rate("hoa", klass="4B")
    comment("maths", "hoa", "Của 4B", klass="4B")
    lock_4a("hk1", "hk2", klass="4B")
    found = seen("hoa")
    # of the class the term ended in: nothing 4A wrote in its own books, not locked there
    assert found["semester"]["comments"] == [{"subject_name": "maths", "comment": "Của 4B"}]
    assert (found["locked"], found["year"]) == (True, None)
    assert seen("hoa", term="hk1") == head(p, "hk1", locked=["hk2"]) | NOTHING
    lock_4a("hk1")
    assert seen("hoa")["year"] == HOAS_YEAR
    assert seen("hoa", term="hk1")["semester"]["comments"][0]["comment"] == "ethics hk1 hoa"


def test_a_draft_books_comment_is_not_shown_when_only_a_later_term_is_locked(
    p, families, make_book, make_books, comment, lock_4a, seen
):
    """The lock of HK II closes HK I too, over a book of HK I that has a comment and no score."""
    empty = dict.fromkeys(("mid_level", "mid_test", "end_level", "end_test"))
    make_book("maths", term="hk1", status="draft", hoa=empty, khoa=empty)
    comment("maths", "hoa", "Bản nháp", term="hk1")
    make_books()
    lock_4a("hk2")
    first = seen("hoa", term="hk1")
    assert first["locked"] is True
    assert first["semester"]["comments"] == []


def test_a_cleared_rating_reads_as_a_checkpoint_not_rated(
    schools, p, filled, rate_with, lock_4a, seen
):
    unrated = dict.fromkeys(p["all good"])
    rate_with("hoa", "mid_term", **unrated)
    rate_with("hoa", "end_term", qualities="Lễ phép", **unrated)  # only a comment is left
    lock_4a("hk1", "hk2")
    assert seen("hoa")["semester"]["traits"] == {
        "mid_term": None,
        "end_term": {"levels": [], "qualities_comment": "Lễ phép", "competencies_comment": ""},
    }


def test_a_child_who_left_keeps_the_terms_they_ended(schools, p, filled, rules, lock_4a, seen):
    lock_4a("hk1", "hk2")
    with school_scope(schools[0].pk):
        Enrollment.objects.filter(student=p["hoa"]).update(
            valid_to=TODAY - 5 * DAY, reason_ended=Enrollment.ReasonEnded.TRANSFER_OUT
        )
    assert seen("hoa", term="hk1")["semester"] == semester(rules, "hk1")
    left = {k: v for k, v in head(p, locked=["hk1"]).items() if k != "form"}
    assert seen("hoa") == left | NOTHING  # in no class at its end: no form to say


# --- results/: whose -----------------------------------------------------------------------------


def test_nothing_of_a_classmate_is_in_the_answers(p, filled, lock_4a, seen):
    lock_4a("hk1", "hk2")
    for student, other, who in (("hoa", "khoa", HOAS), ("khoa", "hoa", KHOAS)):
        for term in ("hk1", "hk2"):
            body = json.dumps(seen(student, term=term, who=who), ensure_ascii=False)
            assert f"{term} {student}" in body and f"{term} {other}" not in body
            books = seen(student, "scores", term, who)["gradebooks"]
            assert [book["subject_name"] for book in books] == sorted(CODES)
            for book in books:
                for cell in book["columns"]:
                    shown = cell["result"] if cell["value"] is None else cell["value"]
                    assert shown == CELLS[student][cell["kind"]], (book, cell)
    khoa = seen("khoa", who=KHOAS)
    assert (khoa["year"]["rating"], khoa["year"]["completion"]) == ("not_done", "pending")
    levels = {t["code"]: t["level"] for t in khoa["semester"]["traits"]["end_term"]["levels"]}
    assert (levels["honesty"], levels["kindness"]) == ("needs_effort", "good")


def test_only_the_childs_linked_members_reach_them(schools, p, filled, guardian, lock_4a, get):
    lock_4a("hk1", "hk2")
    ended = guardian("hoa", valid_to=TODAY - DAY)
    with school_scope(schools[0].pk):
        # 4A's homeroom teacher is also Khoa's Guardian: Hoa stays out of their reach
        link(schools[0], Membership.objects.get(account__email=HEAD), p["khoa"])
    for path in ("results/", "scores/", "report-cards/"):
        for who, status in ((HOAS, 200), (KHOAS, 404), (HEAD, 404), (ended, 404)):
            assert get(who, f"children/{p['hoa'].pk}/{path}").status_code == status, (who, path)
        assert get(HEAD, f"children/{p['khoa'].pk}/{path}").status_code == 200


# --- results/: what ------------------------------------------------------------------------------


def test_no_cause_name_or_teachers_view_is_in_the_answer(
    schools, p, filled, guardian, comment, rate_with, lock_4a, seen
):
    """Khoa's homeroom teacher, who may see and award it all, is his Guardian too; Lan's year is
    not final."""
    lan = guardian("lan")
    comment("maths", "lan", "Đã xóa")
    comment("maths", "lan", "")
    rate_with("lan", "end_term", honesty=None)
    lock_4a("hk1", "hk2")
    with school_scope(schools[0].pk):
        link(schools[0], Membership.objects.get(account__email=HEAD), p["khoa"])
    answers = [seen("khoa", who=HEAD), seen("lan", who=lan)]
    expected = (
        "term term_name terms id name locked form semester year"
        " comments subject_name comment traits mid_term end_term"
        " levels code group level qualities_comment competencies_comment"
        " rating completion award absent_sessions"
    )
    assert keys(answers) == set(expected.split())
    unfinished = answers[1]
    # a cleared comment, a checkpoint and a trait not rated: left out, without saying why
    assert unfinished["semester"]["comments"] == []
    assert unfinished["semester"]["traits"]["mid_term"] is None
    rated = {t["code"] for t in unfinished["semester"]["traits"]["end_term"]["levels"]}
    assert rated == set(p["all good"]) - {"honesty"}
    assert unfinished["year"] == {
        "rating": None,
        "completion": None,
        "award": None,
        "absent_sessions": 0,
    }


@pytest.fixture
def carried(schools, p):
    """`carried("maths", "end_test", value=6)`: what Lan's previous School gave in HK II."""

    def make(subject, kind, **given):
        with school_scope(schools[0].pk):
            CarriedResult.objects.create(
                school=schools[0],
                student=p["lan"],
                term=p["hk2"],
                subject=p[subject],
                kind=kind,
                index=1,
                entered_by=p["t1"],
                **given,
            )

    return make


def test_an_arrivals_year_counts_what_the_previous_school_gave(
    p, guardian, carried, make_book, rate, lock_4a, seen
):
    carried("maths", "end_test", value=6)
    for subject in CODES:
        make_book(subject, term="hk1")
        make_book(subject, lan={"end_test": None} if subject == "maths" else {})
    rate("lan")
    lock_4a("hk1", "hk2")
    lan = guardian("lan")
    assert seen("lan", who=lan)["year"]["rating"] == "done"
    without_form = {k: v for k, v in head(p, "hk1", locked=["hk2"]).items() if k != "form"}
    assert seen("lan", term="hk1", who=lan) == without_form | NOTHING


def test_the_award_shows_while_it_is_given(schools, p, families, rated, raw, seen):
    assert seen("khoa", who=KHOAS)["year"] == {
        **HOAS_YEAR,
        "rating": "well_done",
        "award": None,
    }
    with school_scope(schools[0].pk):
        raw("khoa")
    assert seen("khoa", who=KHOAS)["year"]["award"] == "outstanding"


# --- a year spent in both Levels -----------------------------------------------------------------


def test_each_term_is_shown_in_the_form_of_the_class_it_ended_in(
    schools, p, filled, guardian, rate, lock_4a, seen
):
    """Hoa goes from 4A to 7A between the terms, Bao from 7A to 4A."""
    a = schools[0]
    account = make_account("s_hoa@example.com", display_name="Hoa")
    with school_scope(a.pk):
        move(a, p, "bao", "4A", on=p["hk2"].starts_on)
        move(a, p, "hoa", "7A", on=p["hk2"].starts_on)
        # an account only from Lower Secondary on: the database refuses it to a child in Primary
        Student.objects.filter(pk=p["hoa"].pk).update(membership=make_membership(a, account))
    rate("bao")
    lock_4a("hk1", "hk2")
    with without_triggers("grades_semesterlockstep"):  # 7A's own books are not built
        lock_4a("hk1", "hk2", klass="7A")
    primary, secondary = {"comments", "traits"}, {"learning", "conduct"}
    first, second = seen("hoa", term="hk1"), seen("hoa")
    assert first["form"] == "primary" and set(first["semester"]) == primary
    assert "form" not in second and secondary < set(second["semester"])
    assert secondary < set(second["year"])
    bao = guardian("bao")
    first, second = seen("bao", term="hk1", who=bao), seen("bao", who=bao)
    assert "form" not in first and secondary < set(first["semester"])
    assert second["form"] == "primary" and set(second["semester"]) == primary
    assert set(second["year"]) == set(HOAS_YEAR)
    # Hoa's own account: the Primary results have no Student cell
    own = seen("hoa", term="hk1", who="s_hoa@example.com")
    assert own == head(p, "hk1", locked=["hk1", "hk2"]) | NOTHING | {"locked": True}


# --- report-cards/ -------------------------------------------------------------------------------


def test_an_issued_primary_card_reaches_the_childs_guardian_only(
    schools, p, families, rated, live, sign, files_root, pdfs, revoke, get
):
    card = live()["Hoa"]["id"]
    listed, one = f"children/{p['hoa'].pk}/report-cards/", f"report-cards/{card}/pdf/"
    pdf = f"children/{p['hoa'].pk}/{one}"
    build = lambda: build_class_files.func(  # noqa: E731
        school_id=schools[0].pk, class_id=p["4A"].pk, member_id=p["t1"].pk
    )
    sign("subject", "homeroom", "principal")
    assert get(HOAS, listed).json() == []
    assert get(HOAS, pdf).status_code == 404
    sign("school")
    assert build() == {"built": 3, "failed": 0}
    (entry,) = get(HOAS, listed).json()
    assert (entry["id"], entry["class_name"], entry["has_file"]) == (card, "4A", True)
    response = get(HOAS, pdf)
    assert response.status_code == 200
    assert b"".join(response.streaming_content).startswith(b"%PDF-stub ")
    for path in (pdf, f"children/{p['khoa'].pk}/{one}"):
        assert get(KHOAS, path).status_code == 404, path
    assert revoke(card).status_code == 200
    assert get(HOAS, listed).json() == []
    assert get(HOAS, pdf).status_code == 404


# --- cost ----------------------------------------------------------------------------------------


def test_a_class_of_thirteen_subjects_takes_a_known_number_of_queries_whatever_its_size(
    schools, p, filled, make_book, comment, lock_4a, client_of
):
    a = schools[0]
    for number in range(10):  # beside `CODES`
        name = f"more{number}"
        with school_scope(a.pk):
            p[name] = make_subject(a, name)
            p[name].primary_code = "other"
            p[name].save()
            SubjectLoad.objects.create(
                school=a,
                school_year=p["year"],
                grade=p["4A"].grade,
                subject=p[name],
                periods_per_year=70,
            )
            teach(a, p["t1"], p[name], p["4A"])
        for term in ("hk1", "hk2"):
            make_book(name, term=term)
        comment(name, "hoa", name)
    lock_4a("hk1", "hk2")
    client = client_of(HOAS)

    def count():
        with CaptureQueriesContext(connection) as found:
            response = client.get(f"/api/portal/children/{p['hoa'].pk}/results/", HTTP_HOST=A)
        return len(found), response.json()

    few, body = count()
    assert (len(body["semester"]["comments"]), body["year"]) == (13, HOAS_YEAR)
    with school_scope(a.pk):
        for number in range(5):
            enroll(a, make_student(a, f"Extra {number}"), p["4A"])
    many, _ = count()
    assert many == few == 52  # 153 in the secondary form
