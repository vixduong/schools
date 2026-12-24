"""The term's end for a Guardian and a student (docs/slices/1b-slice-10.md, Part A): the results of
a locked semester and the issued report cards. The calculation is tested with the class results, the
cards and their files with the report cards; here only what reaches the family."""

# The report card fixtures (the class-results world, locked and signed) are imported by name.
# ruff: noqa: F401, F811

import json

import pytest
from django.core.management import call_command
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from accounts.models import Account, Membership
from grades.models import RatingScheme
from grades.tests.conftest import teach
from report_cards import pdf
from report_cards.models import CardEvent, CardFile
from report_cards.tests.conftest import (
    BOARD,
    DAY,
    HOMEROOM,
    SUBJECTS,
    TODAY,
    _as_app_role,
    ask,
    board_member,
    call,
    client_of,
    credentials,
    files_root,
    guardian_of_an,
    issued,
    lock,
    made,
    make,
    make_book,
    make_books,
    move,
    over,
    principal,
    profile_versions,
    provider,
    r,
    rate,
    raw_exception,
    ready,
    revoke,
    shown,
    sign_all,
    signers,
    turns,
    w,
)
from schools.models import Enrollment, GuardianLink, SchoolYear, Student, SubjectLoad, Term
from schools.tests.factories import (
    make_class,
    make_membership,
    make_student,
    make_subject,
    make_year,
)
from tenancy.rls import school_scope
from testing import A, B, enroll, make_account, sign_in

AN_MOTHER = "0912000009"  # `guardian_of_an`
NOTHING = {"locked": False, "semester": None, "year": None}


def head(r, term="hk2", locked=()):
    """What the answer says of the terms: the one asked for, and which of the year are locked."""
    return {
        "term": r[term].pk,
        "term_name": r[term].name,
        "terms": [
            {"id": r[key].pk, "name": r[key].name, "locked": key in locked}
            for key in ("hk1", "hk2")
        ],
    }


@pytest.fixture
def get(client_of):
    """`get(who, "children/1/results/")`: a GET under /api/portal/."""
    return lambda who, path: client_of(who).get(f"/api/portal/{path}", HTTP_HOST=A)


@pytest.fixture
def term_results(r, get):
    """`term_results("an", "hk2")`: the JSON, as An's Guardian; `None` asks for no term."""

    def read(student, term="hk2", who=AN_MOTHER):
        asked = f"?term={r[term].pk}" if term else ""
        response = get(who, f"children/{r[student].pk}/results/{asked}")
        assert response.status_code == 200, response.content
        return response.json()

    return read


@pytest.fixture
def guardian(schools, r):
    """`guardian("bao")`: a new Guardian of the student; their sign-in."""

    def linked(student, phone="0912000010", **fields):
        account = make_account(None, phone, "Phụ huynh")
        with school_scope(schools[0].pk):
            membership = make_membership(schools[0], account)
            link(schools[0], membership, r[student], **fields)
        return phone

    return linked


def link(school, membership, student, **fields):
    GuardianLink.objects.create(
        school=school,
        membership=membership,
        student=student,
        relation="mother",
        **{"valid_from": TODAY - 30 * DAY, **fields},
    )


def averages(r, pe="pass", **math):
    """Every subject's average, 8.0 and Đạt but as given."""
    values = {**dict.fromkeys(SUBJECTS[:-1], 8.0), **math}
    scored = [
        {"subject_name": r[name].name, "value": values[name], "result": None}
        for name in SUBJECTS[:-1]
    ]
    # by name: MATH, PE, s2 ...
    return [scored[0], {"subject_name": r["pe"].name, "value": None, "result": pe}, *scored[1:]]


def keys(value):
    """Every key of a JSON body, at any depth."""
    if isinstance(value, dict):
        return set(value) | set().union(set(), *map(keys, value.values()))
    return set().union(set(), *map(keys, value)) if isinstance(value, list) else set()


# --- results/ ------------------------------------------------------------------------------------


def test_nothing_is_shown_before_the_lock(
    schools, r, guardian_of_an, make_books, rate, lock, term_results
):
    with school_scope(schools[0].pk):  # 7A's homeroom teacher, who may read it unlocked as such
        link(schools[0], Membership.objects.get(account__email=HOMEROOM), r["an"])
    make_books("hk1")
    make_books("hk2")
    rate("good", "an")
    assert term_results("an") == head(r) | NOTHING
    assert term_results("an", who=HOMEROOM) == head(r) | NOTHING
    assert term_results("an", "hk1")["semester"] is None
    lock("hk1")
    assert term_results("an") == head(r, locked=["hk1"]) | NOTHING
    assert term_results("an", "hk1")["semester"] is not None


def test_a_locked_last_term_shows_the_semester_and_the_year(r, ready, guardian, term_results):
    bao = guardian("bao")
    assert term_results("bao", who=bao) == {
        **head(r, locked=["hk1", "hk2"]),
        "locked": True,
        "semester": {
            "learning": "fair",
            "conduct": "good",
            "conduct_comment": "",
            "averages": averages(r, math=4.9),
        },
        "year": {
            "learning": "fair",
            "conduct": "good",
            "absent_sessions": 0,
            "promotion": "promoted",
            "award": None,
            "averages": averages(r, math=5.9),
        },
    }
    first = term_results("bao", "hk1", who=bao)
    assert (first["locked"], first["year"]) == (True, None)
    assert (first["semester"]["conduct"], first["semester"]["conduct_comment"]) == (
        "fair",
        "Chăm ngoan",
    )


def test_an_unlock_hides_the_results_again(r, ready, guardian_of_an, lock, term_results):
    assert term_results("an")["year"]["award"] == "good"
    lock("hk2", action="unlock")
    assert term_results("an") == head(r, locked=["hk1"]) | NOTHING
    assert term_results("an", "hk1")["semester"] is not None
    lock("hk1", action="unlock")
    assert term_results("an", "hk1")["semester"] is None


def test_a_missing_average_names_no_subject(
    schools, r, make_book, make_books, lock, guardian, term_results
):
    make_books("hk1")
    make_book("s2")
    with school_scope(schools[0].pk):  # enrolled after that book was approved: no score in it
        r["giang"] = make_student(schools[0], "Giang")
        enroll(schools[0], r["giang"], r["7A"])
    make_books("hk2", but={"s2"})
    lock("hk1", "hk2")
    found = term_results("giang", who=guardian("giang"))
    assert (found["semester"]["learning"], found["year"]["learning"]) == (None, None)
    assert (found["year"]["promotion"], found["year"]["award"]) == (None, None)
    names = [a["subject_name"] for a in found["semester"]["averages"]]
    assert names == [r[n].name for n in ("math", "pe", "s3", "s4", "s5", "s6", "s7")]
    # no HK I: only the comment-only subject has a year result
    assert [a["subject_name"] for a in found["year"]["averages"]] == [r["pe"].name]


def test_no_lift_exception_scheme_or_rank_is_in_the_answer(
    schools, r, make_books, rate, lock, raw_exception, guardian, term_results
):
    make_books("hk1")
    make_books("hk2", math={"bao": "4.9"})
    rate("good", "bao", terms=("hk1",))
    rate("fail", "bao", terms=("hk2",))
    lock("hk1", "hk2")
    with school_scope(schools[0].pk):
        raw_exception("bao")
        RatingScheme.objects.create(
            school=schools[0],
            name="Bí mật",
            levels=[
                {
                    "name": "Nhất",
                    "every_scored_at_least": 5.0,
                    "scored_at_least": None,
                    "conduct_min": None,
                    "comment_subjects_not_passed_max": None,
                }
            ],
            period="year",
            created_by=r["t1"],
        )
        # 7A's homeroom teacher, who may see the scheme and the reason, is also Bao's Guardian.
        link(schools[0], Membership.objects.get(account__email=HOMEROOM), r["bao"])
    found = term_results("bao", who=HOMEROOM)
    assert found["year"]["conduct"] == "pass"
    assert keys(found) == {
        "term",
        "term_name",
        "terms",
        "id",
        "name",
        "locked",
        "semester",
        "year",
        "learning",
        "conduct",
        "conduct_comment",
        "averages",
        "subject_name",
        "value",
        "result",
        "absent_sessions",
        "promotion",
        "award",
    }
    assert "Bí mật" not in json.dumps(found, ensure_ascii=False)
    assert "rèn luyện hè" not in json.dumps(found, ensure_ascii=False)


def test_a_class_change_inside_a_term_reads_the_class_the_term_ended_in(
    r, ready, guardian_of_an, move, make_books, rate, lock, term_results
):
    move("an", TODAY - 5 * DAY)
    assert term_results("an") == head(r, locked=["hk1"]) | NOTHING
    assert term_results("an", "hk1")["locked"] is True  # ended HK I in 7A
    make_books("hk1", klass="7B")
    make_books("hk2", klass="7B", math={"an": "6.0"})
    lock("hk1", "hk2", klass="7B")
    found = term_results("an")
    assert found["semester"]["averages"][0]["value"] == 6.0
    assert found["year"]["averages"] != []
    # the year is made of HK I in 7A too: open there, it is not shown
    lock("hk2", "hk1", action="unlock")
    assert term_results("an") == {
        **head(r, locked=["hk2"]),
        "locked": True,
        "semester": found["semester"],
        "year": None,
    }


def test_an_arrival_has_nothing_of_the_term_before(r, ready, guardian, term_results):
    eve = guardian("eve")
    assert term_results("eve", "hk1", who=eve) == head(r, "hk1", locked=["hk2"]) | NOTHING
    second = term_results("eve", who=eve)
    assert second["locked"] is True
    assert (second["year"]["learning"], second["year"]["promotion"]) == (None, None)


def test_a_student_who_left_keeps_the_terms_they_ended(
    schools, r, ready, guardian_of_an, term_results
):
    with school_scope(schools[0].pk):
        Enrollment.objects.filter(student=r["an"]).update(
            valid_to=TODAY - 5 * DAY, reason_ended=Enrollment.ReasonEnded.TRANSFER_OUT
        )
    assert term_results("an", "hk1")["semester"]["learning"] == "good"
    assert term_results("an") == head(r, locked=["hk1"]) | NOTHING
    assert term_results("an", None)["term"] == r["hk1"].pk


def test_without_a_term_it_answers_for_the_latest_locked_one(
    r, make_books, guardian_of_an, lock, term_results
):
    make_books("hk1", "hk2")
    assert term_results("an", None) == head(r) | NOTHING  # none is: today's
    lock("hk1")
    assert term_results("an", None)["term"] == r["hk1"].pk
    lock("hk2")
    assert term_results("an", None)["term"] == r["hk2"].pk


def test_a_term_of_another_year_or_school_is_refused(schools, r, ready, guardian_of_an, get):
    def term(school, year):
        return Term.objects.create(
            school=school,
            school_year=year,
            name="x",
            starts_on=year.starts_on,
            ends_on=year.ends_on,
        ).pk

    with school_scope(schools[0].pk):
        old = SchoolYear.objects.create(
            school=schools[0], name="old", starts_on=TODAY - 400 * DAY, ends_on=TODAY - 31 * DAY
        )
        old = term(schools[0], old)
    with school_scope(schools[1].pk):
        elsewhere = term(schools[1], make_year(schools[1]))
    for raw in (old, elsewhere, 999999, "x", 2**63):
        response = get(AN_MOTHER, f"children/{r['an'].pk}/results/?term={raw}")
        assert (response.status_code, response.json()) == (400, {"term": ["unknown"]}), raw


@pytest.fixture
def on(monkeypatch):
    """`on(day)`: the School's day is `day` from now on."""
    localdate = timezone.localdate

    def travel(day):
        monkeypatch.setattr(timezone, "localdate", lambda *args: localdate(*args) if args else day)

    return travel


def test_the_years_results_stay_after_its_last_term_until_the_access_closes(
    schools, r, ready, guardian_of_an, term_results, get, on
):
    year = r["year"]
    results = term_results("an")
    assert results["year"]["award"] == "good"
    for day in (r["hk2"].ends_on + DAY, year.ends_on, year.ends_on + 10 * DAY):
        on(day)
        assert term_results("an", None) == results, day
        assert term_results("an") == results, day
    on(year.ends_on + 121 * DAY)
    assert get(AN_MOTHER, f"children/{r['an'].pk}/results/").status_code == 404


def test_the_terms_are_of_the_latest_year_that_has_started(
    schools, r, ready, guardian_of_an, term_results, get, on
):
    year = r["year"]
    with school_scope(schools[0].pk):
        Enrollment.objects.filter(student=r["an"]).update(
            valid_to=year.ends_on, reason_ended=Enrollment.ReasonEnded.YEAR_END
        )
        following = SchoolYear.objects.create(
            school=schools[0],
            name="following",
            starts_on=year.ends_on + 30 * DAY,
            ends_on=year.ends_on + 300 * DAY,
        )
        enroll(schools[0], r["an"], make_class(schools[0], following, "8A"))
    on(following.starts_on - DAY)
    assert term_results("an", None)["terms"] == head(r, locked=["hk1", "hk2"])["terms"]
    on(following.starts_on)  # no term is set up in it yet
    assert term_results("an", None) == {"term": None, "term_name": None, "terms": []} | NOTHING
    asked = f"children/{r['an'].pk}/results/?term={r['hk2'].pk}"
    assert get(AN_MOTHER, asked).status_code == 400


def test_a_primary_child_without_a_primary_profile_has_nothing_to_show_even_when_locked(
    schools, r, guardian, get, monkeypatch
):
    who = guardian("chi")
    path = f"children/{r['chi'].pk}/results/?term={r['hk2'].pk}"
    assert get(who, path).json() == head(r) | NOTHING
    monkeypatch.setattr("portal.views.semester_is_locked", lambda *args: True)
    locked = head(r, locked=["hk1", "hk2"])
    assert get(who, path).json() == locked | NOTHING | {"locked": True}


def test_the_queries_do_not_grow_with_the_classmates(schools, r, ready, guardian_of_an, client_of):
    client = client_of(AN_MOTHER)
    path = f"/api/portal/children/{r['an'].pk}/results/?term={r['hk2'].pk}"

    def queries():
        with CaptureQueriesContext(connection) as found:
            assert client.get(path, HTTP_HOST=A).status_code == 200
        return len(found)

    few = queries()
    with school_scope(schools[0].pk):
        for i in range(5):
            enroll(schools[0], make_student(schools[0], f"Extra {i}"), r["7A"])
    assert queries() == few


def test_a_request_for_a_class_of_thirteen_subjects_takes_a_known_number_of_queries(
    schools, r, make_book, make_books, rate, lock, guardian_of_an, client_of
):
    make_books("hk1", "hk2")
    for number in range(5):  # beside `SUBJECTS`
        name = f"more{number}"
        with school_scope(schools[0].pk):
            r[name] = make_subject(schools[0], name)
            SubjectLoad.objects.create(
                school=schools[0],
                school_year=r["year"],
                grade=r["7A"].grade,
                subject=r[name],
                periods_per_year=70,
            )
            teach(schools[0], r["t1"], r[name], r["7A"])
        make_book(name, "hk1")
        make_book(name, "hk2")
    rate("good", "an")
    lock("hk1", "hk2")
    client = client_of(AN_MOTHER)
    with CaptureQueriesContext(connection) as found:
        response = client.get(f"/api/portal/children/{r['an'].pk}/results/", HTTP_HOST=A)
    assert len(response.json()["year"]["averages"]) == 13
    assert len(found) == 153


# --- who reaches them ----------------------------------------------------------------------------


def paths(r, student):
    child = f"children/{r[student].pk}"
    return (f"{child}/results/", f"{child}/report-cards/", f"{child}/report-cards/1/pdf/")


def test_only_the_childs_own_and_linked_members_reach_them(
    schools, r, ready, guardian_of_an, guardian, get
):
    ended = guardian("bao", "0912000011", valid_to=TODAY - DAY)
    with school_scope(schools[0].pk):
        # alice, 7A's homeroom teacher, is also Bao's Guardian: An stays out of her reach
        link(schools[0], Membership.objects.get(account__email=HOMEROOM), r["bao"])
    for path in paths(r, "an")[:2]:
        assert get(AN_MOTHER, path).status_code == 200
        assert get(HOMEROOM, path).status_code == 404  # her class, not her child
    for path in paths(r, "bao"):
        assert get(AN_MOTHER, path).status_code == 404
        assert get(ended, path).status_code == 404
        assert get(BOARD, path).status_code == 404
    for path in paths(r, "bao")[:2]:
        assert get(HOMEROOM, path).status_code == 200


def test_the_student_reads_their_own(schools, r, ready, get):
    account = make_account("s_an@example.com", display_name="An")
    with school_scope(schools[0].pk):
        membership = make_membership(schools[0], account)
        Student.objects.filter(pk=r["an"].pk).update(membership=membership)
    found = get("s_an@example.com", paths(r, "an")[0])
    assert found.json()["semester"]["learning"] == "good"
    assert get("s_an@example.com", paths(r, "an")[1]).status_code == 200
    assert get("s_an@example.com", paths(r, "bao")[0]).status_code == 404


# --- report-cards/ -------------------------------------------------------------------------------


@pytest.fixture
def build(r, call, client_of, monkeypatch):
    """`build()`: 7A's files, asked for by the board and built by the worker, with a PDF builder
    that needs no Pango."""
    monkeypatch.setattr(pdf, "available", lambda: True)
    monkeypatch.setattr(pdf, "build", lambda card, signatures: b"%PDF-stub " + card.number.bytes)

    def run():
        body = {"school_class": r["7A"].pk}
        response = call(client_of(BOARD), "post", "report-cards/build-files/", body)
        assert response.status_code == 202, response.content
        call_command("db_worker", batch=True, reload=False, startup_delay=False, interval=0)

    return run


@pytest.fixture
def cards(r, get):
    """`cards("an")`: the list, as An's Guardian."""

    def read(student="an", who=AN_MOTHER):
        response = get(who, f"children/{r[student].pk}/report-cards/")
        assert response.status_code == 200, response.content
        return response.json()

    return read


@pytest.fixture
def download(r, get):
    """`download(card, "an")`: the response, as An's Guardian."""

    def read(card, student="an", who=AN_MOTHER):
        return get(who, f"children/{r[student].pk}/report-cards/{card}/pdf/")

    return read


@pytest.fixture
def downloads(schools):
    """`downloads()`: (card, file kind, who) of every `downloaded` event."""

    def read():
        with school_scope(schools[0].pk):
            rows = CardEvent.objects.filter(kind=CardEvent.Kind.DOWNLOADED).order_by("id")
            return list(rows.values_list("card_id", "file_kind", "by__account__phone"))

    return read


def listed(r, card, has_file=True):
    return {
        "id": card,
        "school_year": r["year"].name,
        "class_name": "7A",
        "issued_on": TODAY.isoformat(),
        "has_file": has_file,
    }


def test_a_card_that_is_not_issued_is_not_there(
    ready, made, guardian_of_an, cards, download, downloads
):
    card = made()["An"]["id"]
    assert cards() == []
    assert download(card).status_code == 404
    assert downloads() == []


def test_an_issued_card_is_listed_and_its_pdf_downloaded_with_one_event(
    schools, r, issued, guardian_of_an, cards, download, downloads, build
):
    assert cards() == [listed(r, issued["An"], has_file=False)]
    assert download(issued["An"]).status_code == 404
    assert downloads() == []
    build()
    assert cards() == [listed(r, issued["An"])]
    with school_scope(schools[0].pk):
        record = CardFile.objects.select_related("card").get(card=issued["An"], kind="pdf")
    response = download(issued["An"])
    assert response.status_code == 200
    assert b"".join(response.streaming_content) == b"%PDF-stub " + record.card.number.bytes
    assert response["Content-Type"] == "application/pdf"
    assert response["Content-Disposition"] == f'attachment; filename="{record.card.number}.pdf"'
    assert response["X-Content-Type-Options"] == "nosniff"
    assert response["Content-Security-Policy"] == "sandbox"
    assert response["Cache-Control"] == "no-store"
    assert downloads() == [(issued["An"], "pdf", AN_MOTHER)]


def test_another_students_card_is_not_reached(
    r, issued, guardian_of_an, download, downloads, build
):
    build()
    assert download(issued["Bao"]).status_code == 404  # through the own child
    assert download(issued["Bao"], "bao").status_code == 404
    assert downloads() == []


def test_a_real_card_is_out_of_reach_of_all_but_its_childs_members(
    schools, r, issued, guardian_of_an, guardian, get, download, downloads, build
):
    build()
    ended = guardian("an", "0912000011", valid_to=TODAY - DAY)
    with school_scope(schools[0].pk):
        # alice, 7A's homeroom teacher, is also Bao's Guardian
        link(schools[0], Membership.objects.get(account__email=HOMEROOM), r["bao"])
    for who in (ended, HOMEROOM):
        assert get(who, f"children/{r['an'].pk}/report-cards/").status_code == 404, who
        assert download(issued["An"], who=who).status_code == 404, who
    assert download(issued["An"], "bao", who=HOMEROOM).status_code == 404
    assert downloads() == []
    assert download(issued["Bao"], "bao", who=HOMEROOM).status_code == 200
    assert downloads() == [(issued["Bao"], "pdf", "0912345678")]


def test_a_guardian_in_another_school_reaches_nothing_from_there(
    schools, r, issued, guardian_of_an, downloads, build
):
    build()
    school = schools[1]
    with school_scope(school.pk):
        membership = make_membership(school, Account.objects.get(phone=AN_MOTHER))
        sibling = make_student(school, "Em của An")
        enroll(school, sibling, make_class(school))
        link(school, membership, sibling)
    client = sign_in(B, AN_MOTHER)

    def status(path):
        return client.get(f"/api/portal/{path}", HTTP_HOST=B).status_code

    own, other = f"children/{sibling.pk}", f"children/{r['an'].pk}"
    pdf_path = f"report-cards/{issued['An']}/pdf/"
    assert [status(f"{own}/{path}") for path in ("results/", "report-cards/")] == [200, 200]
    for path in ("results/", "report-cards/", pdf_path):
        assert status(f"{other}/{path}") == 404, path
    assert status(f"{own}/{pdf_path}") == 404
    assert downloads() == []


def test_a_revoked_card_disappears_and_its_successor_shows_when_issued(
    r, issued, guardian_of_an, cards, download, downloads, build, revoke, made, sign_all
):
    build()
    for card in issued.values():  # both: `sign_all` signs every live card of the class
        revoke(card)
    assert cards() == []
    assert download(issued["An"]).status_code == 404
    successor = made()["An"]["id"]
    assert cards() == []
    sign_all("subject", "homeroom", "principal", "school")
    build()
    assert cards() == [listed(r, successor)]
    assert download(issued["An"]).status_code == 404
    assert download(successor).status_code == 200
    assert downloads() == [(successor, "pdf", AN_MOTHER)]


def test_a_student_who_left_keeps_the_card(
    schools, r, issued, guardian_of_an, cards, download, build
):
    build()
    with school_scope(schools[0].pk):
        Enrollment.objects.filter(student=r["an"]).update(
            valid_to=TODAY - DAY, reason_ended=Enrollment.ReasonEnded.TRANSFER_OUT
        )
    assert cards() == [listed(r, issued["An"])]
    assert download(issued["An"]).status_code == 200


def test_the_list_takes_the_same_queries_with_or_without_a_card(
    r, issued, guardian_of_an, guardian, client_of
):
    def queries(who, student):
        client = client_of(who)
        path = f"/api/portal/children/{r[student].pk}/report-cards/"
        with CaptureQueriesContext(connection) as found:
            assert client.get(path, HTTP_HOST=A).status_code == 200
        return len(found)

    assert queries(AN_MOTHER, "an") == queries(guardian("eve"), "eve")
