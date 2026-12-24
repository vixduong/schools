"""Fixtures for the report card tests, on top of the class-results world (`r` in grades' conftest:
An and Bao were in 7A in both terms, Eve arrived in HK II, Dung left, Binh is in 7B). Everything
runs as the app role."""

# The gradebook fixtures are imported by name, so this conftest offers them too.
# ruff: noqa: F401, F811

from contextlib import contextmanager
from datetime import time

import pytest
from django.db import connection

from accounts.models import Membership, RoleAssignment
from grades.models import ConductException, ConductRating, SemesterLockStep
from grades.tests.conftest import (
    BOARD,
    DAY,
    HOMEROOM,
    SUBJECTS,
    TODAY,
    _as_app_role,
    board_member,
    call,
    client_of,
    guardian_of_an,
    lock_wait,
    make_book,
    make_books,
    profile_versions,
    r,
    rate,
    refused,
    results,
    reviewers,
    rows,
    second_conn,
    w,
)
from report_cards.models import (
    CardEvent,
    CardSignature,
    ReportCard,
    SignerCredential,
    SigningRequest,
    SigningRequestCard,
)
from report_cards.signing import payload_sha256
from report_cards.tasks import poll_signing_request
from report_cards.tests.fake_provider import FakeProvider, signed
from schools.models import Enrollment, Term
from tenancy.rls import school_scope
from testing import make_account, member, owner_role
from timetable.models import AttendanceMark, BellPeriod, TimetableEntry


@contextmanager
def without_triggers(table):
    """For a row its own rules refuse by now (a book is approved, a term is over)."""

    def switch(state):
        with owner_role(), connection.cursor() as cursor:
            cursor.execute(f"ALTER TABLE {table} {state} TRIGGER USER")

    switch("DISABLE")
    try:
        yield
    finally:
        switch("ENABLE")


@pytest.fixture(autouse=True)
def over(schools, r):
    """A card is made from the last day of the year's last term on: HK II ends today."""
    with school_scope(schools[0].pk):
        Term.objects.filter(pk=r["hk2"].pk).update(ends_on=TODAY)
    r["hk2"].ends_on = TODAY


@pytest.fixture
def periods(schools, r):
    """Morning periods 1 and 2 of MATH in 7A by t1, on today's weekday since four weeks ago."""
    with school_scope(schools[0].pk):
        return [
            TimetableEntry.objects.create(
                school=schools[0],
                school_year=r["year"],
                school_class=r["7A"],
                subject=r["math"],
                teacher=r["t1"],
                weekday=TODAY.isoweekday(),
                valid_from=TODAY - 28 * DAY,
                bell_period=BellPeriod.objects.create(
                    school=schools[0],
                    school_year=r["year"],
                    session="morning",
                    number=number,
                    starts_at=time(6 + number),
                    ends_at=time(6 + number, 45),
                ),
            )
            for number in (1, 2)
        ]


@pytest.fixture
def raw_mark(schools, r, periods):
    """`raw_mark("an", on, "absent_excused")`: a mark in period 1 or 2 of 7A, straight in the
    database (call inside a `school_scope`)."""

    def insert(student, on, status="present", period=1):
        return AttendanceMark.objects.create(
            school=schools[0],
            entry=periods[period - 1],
            on=on,
            student=r[student],
            status=status,
            recorded_by=r["t1"],
        )

    return insert


@pytest.fixture
def lock(schools, r):
    """`lock("hk1", "hk2", klass="7A")`: straight in the database."""

    def make(*terms, klass="7A", action="lock"):
        with school_scope(schools[0].pk):
            for term in terms:
                SemesterLockStep.objects.create(
                    school=schools[0],
                    school_year=r["year"],
                    term=r[term],
                    school_class=r[klass],
                    action=action,
                    by=r["t1"],
                    reason="" if action == "lock" else "x",
                )

    return make


@pytest.fixture
def ready(schools, r, make_books, rate, board_member, lock):
    """7A locked for both terms: An and Bao have a final year, Eve has none. Bao's MATH is 4.9 in
    HK II (his learning is lifted), and his HK I conduct has a comment."""
    make_books("hk1")
    make_books("hk2", math={"bao": "4.9"})
    rate("good", "an", "bao")
    with school_scope(schools[0].pk):
        ConductRating.objects.create(
            school=schools[0],
            school_year=r["year"],
            term=r["hk1"],
            school_class=r["7A"],
            student=r["bao"],
            level="fair",
            comment="Chăm ngoan",
            rated_by=r["t1"],
        )
    lock("hk1", "hk2")
    return r


@pytest.fixture
def make(r, call, client_of):
    """`make("7A")`: POST make as the board (the response)."""

    def post(klass="7A", who=BOARD):
        return call(client_of(who), "post", "report-cards/make/", {"school_class": r[klass].pk})

    return post


@pytest.fixture
def made(make):
    """`made()`: {student name: card} of 7A's live cards after making them."""

    def cards(klass="7A"):
        response = make(klass)
        assert response.status_code == 200, response.content
        return {c["student_name"]: c for c in response.json()["cards"] if c["status"] != "revoked"}

    return cards


@pytest.fixture
def card(call, client_of):
    """`card(id)`: the card as the board reads it (JSON)."""

    def get(pk, who=BOARD):
        response = call(client_of(who), "get", f"report-cards/{pk}/")
        assert response.status_code == 200, response.content
        return response.json()

    return get


@pytest.fixture
def revoke(call, client_of):
    def post(pk, who=BOARD, reason="Sai ngày sinh"):
        body = {} if reason is None else {"reason": reason}
        return call(client_of(who), "post", f"report-cards/{pk}/revoke/", body)

    return post


@pytest.fixture
def raw_card(schools, r):
    """`raw_card("an")`: a card written straight into the database (call inside a `school_scope`,
    as `refused` does)."""

    def insert(student="an", klass="7A", **fields):
        return ReportCard.objects.create(
            school=schools[0],
            school_year=r["year"],
            school_class=r[klass],
            student=r[student],
            made_by=r["t1"],
            **{"snapshot": {"x": "secret"}, "snapshot_sha256": "0" * 64, **fields},
        )

    return insert


@pytest.fixture
def raw_event(schools, r):
    def insert(card, kind, **fields):
        return CardEvent.objects.create(
            school=schools[0], card_id=card, kind=kind, by=r["t1"], **fields
        )

    return insert


@pytest.fixture
def signers(schools, r, principal, board_member):
    """`r` with the other members who may sign, or may not: alice (homeroom teacher of 7A),
    principal, and board (principal board without the duty)."""
    with school_scope(schools[0].pk):
        for key, email in (("alice", HOMEROOM), ("board", BOARD)):
            r[key] = Membership.objects.get(account__email=email)
    return r


@pytest.fixture
def raw_request(schools, signers):
    """`raw_request("subject", "t1", card, subject="math")`: a request over the cards with these
    ids, sent unless `ref=""`, straight in the database (inside a `school_scope`)."""

    def insert(step, who, *cards, subject=None, klass="7A", ref="ref-1", **fields):
        request = SigningRequest.objects.create(
            school=schools[0],
            school_year=signers["year"],
            school_class=signers[klass],
            step=step,
            subject=signers[subject] if subject else None,
            member=signers[who],
            provider="fake",
            payload_format="snapshot-json-1",
            **fields,
        )
        for card in cards:
            SigningRequestCard.objects.create(
                school=schools[0], request=request, card_id=card, payload_sha256="0" * 64
            )
        if ref:
            SigningRequest.objects.filter(pk=request.pk).update(provider_ref=ref)
        return request

    return insert


@pytest.fixture
def raw_signature(schools):
    """`raw_signature(request, card)`: the signature that request asked for, but as given."""

    def insert(request, card, **fields):
        given = {
            "step": request.step,
            "subject_id": request.subject_id,
            "signer_id": request.member_id,
            "provider": request.provider,
            "payload_sha256": "0" * 64,
            "payload_format": request.payload_format,
        }
        return CardSignature.objects.create(
            school=schools[0],
            request=request,
            card_id=card,
            **{**given, "value": "signature", "certificate": "certificate", **fields},
        )

    return insert


@pytest.fixture
def provider(settings, monkeypatch):
    """The tests' signing provider, configured and as new."""
    settings.SIGNING_PROVIDER = "report_cards.tests.fake_provider.FakeProvider"
    monkeypatch.setattr(FakeProvider, "asked", [])
    monkeypatch.setattr(FakeProvider, "answer", staticmethod(signed))
    return FakeProvider


@pytest.fixture
def credentials(schools, signers, provider):
    """An account name at the provider for t1, t3, alice, the principal and the School."""
    with school_scope(schools[0].pk):
        for key in ("t1", "t3", "alice", "principal", None):
            SignerCredential.objects.create(
                school=schools[0],
                membership=signers[key] if key else None,
                provider="fake",
                credential_id=f"SECRET-{key or 'school'}",
            )
    return signers


@pytest.fixture
def shown(schools, r):
    """`shown("homeroom")`: [{id, sha256}] of 7A's live cards, in the order they were made, as they
    are signed in that step, whoever may see them."""

    def cards(step, subject=None, klass="7A"):
        with school_scope(schools[0].pk):
            live = ReportCard.objects.filter(school_class=r[klass]).exclude(status="revoked")
            return [
                {"id": c.pk, "sha256": payload_sha256(c, step, subject and r[subject].pk)}
                for c in live.order_by("id")
            ]

    return cards


@pytest.fixture
def ask(r, call, client_of, shown):
    """`ask(HOMEROOM, "homeroom")`: POST a signing request over 7A's live cards, or over these
    `cards` (the response)."""

    def post(who, step, subject=None, klass="7A", cards=None):
        body = {"school_class": r[klass].pk, "step": step}
        if subject:
            body["subject"] = r[subject].pk
        if cards is None and (subject or step != "subject"):
            cards = shown(step, subject, klass)
        body["cards"] = cards or [{"id": 0, "sha256": "0" * 64}]
        return call(client_of(who), "post", "signing-requests/", body)

    return post


@pytest.fixture
def turns(schools):
    """`turns(id)`: the worker's first two turns of a request, sending it and reading the answer;
    its status."""

    def run(pk, times=2):
        for _ in range(times):
            poll_signing_request.func(school_id=schools[0].pk, request_id=pk)
        with school_scope(schools[0].pk):
            return SigningRequest.objects.get(pk=pk).status

    return run


@pytest.fixture
def sign_all(credentials, ask, turns):
    """`sign_all("subject", "homeroom")`: those steps of 7A, asked for and signed by who may."""
    who = {"homeroom": HOMEROOM}

    def run(*steps):
        for step in steps:
            for subject in SUBJECTS if step == "subject" else (None,):
                signer = "t1@example.com" if subject else who.get(step, "principal@example.com")
                response = ask(signer, step, subject)
                assert response.status_code == 201, response.content
                assert turns(response.json()["id"]) == "signed"

    return run


@pytest.fixture
def files_root(settings, tmp_path):
    """The files of this test, apart from the developer's own."""
    settings.MEDIA_ROOT = str(tmp_path)
    return tmp_path


@pytest.fixture
def issued(schools, ready, made, sign_all, files_root):
    """{student name: id} of 7A's cards, An's and Bao's, signed by everyone."""
    cards = {name: card["id"] for name, card in made().items()}
    sign_all("subject", "homeroom", "principal", "school")
    return cards


@pytest.fixture
def frozen(schools):
    """`frozen(id)`: (card, its signatures) as the builders are given them."""

    def load(pk):
        with school_scope(schools[0].pk):
            return ReportCard.objects.get(pk=pk), list(
                CardSignature.objects.filter(card=pk).order_by("id")
            )

    return load


@pytest.fixture
def raw_exception(schools, r):
    def insert(student, level="pass"):
        return ConductException.objects.create(
            school=schools[0],
            school_year=r["year"],
            school_class=r["7A"],
            student=r[student],
            level=level,
            reason="Đã rèn luyện hè",
            entered_by=r["t1"],
        )

    return insert


@pytest.fixture
def move(schools, r):
    """`move("an", on)`: from 7A to 7B; the first day in 7B is `on`."""

    def change(student, on):
        with school_scope(schools[0].pk):
            Enrollment.objects.filter(student=r[student], school_class=r["7A"]).update(
                valid_to=on - DAY, reason_ended=Enrollment.ReasonEnded.CLASS_CHANGE
            )
            Enrollment.objects.create(
                school=schools[0],
                student=r[student],
                school_year=r["year"],
                school_class=r["7B"],
                valid_from=on,
                reason_started=Enrollment.ReasonStarted.CLASS_CHANGE,
            )

    return change


@pytest.fixture
def principal(schools, r):
    """The principal, who signs as such and applies the School's signature."""
    account = make_account("principal@example.com", display_name="Principal")
    membership = member(schools[0], account, RoleAssignment.Role.PRINCIPAL_BOARD)
    with school_scope(schools[0].pk):
        RoleAssignment.objects.filter(membership=membership).update(title="principal")
    r["principal"] = membership
    return "principal@example.com"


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
