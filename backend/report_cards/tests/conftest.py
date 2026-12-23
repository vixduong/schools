"""Fixtures for the report card tests, on top of the class-results world (`r` in grades' conftest:
An and Bao were in 7A in both terms, Eve arrived in HK II, Dung left, Binh is in 7B). Everything
runs as the app role."""

# The gradebook fixtures are imported by name, so this conftest offers them too.
# ruff: noqa: F401, F811

from datetime import time

import pytest

from accounts.models import RoleAssignment
from grades.models import ConductException, ConductRating, SemesterLockStep
from grades.tests.conftest import (
    BOARD,
    DAY,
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
from report_cards.models import CardEvent, ReportCard
from schools.models import Enrollment, Term
from tenancy.rls import school_scope
from timetable.models import AttendanceMark, BellPeriod, TimetableEntry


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
