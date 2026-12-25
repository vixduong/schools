"""Fixtures for the gradebook tests: School A with its terms, subjects, subject loads, teachers and
students, and helpers (as fixtures, so no test file imports another). Everything runs as the app
role (`as_app_role`), like production requests."""

import importlib
import threading
import time
from datetime import timedelta
from decimal import Decimal

import psycopg
import pytest
from django.apps import apps
from django.conf import settings
from django.db import IntegrityError, connection, connections
from django.utils import timezone

from accounts.models import RoleAssignment
from grades.models import (
    ConductRating,
    Gradebook,
    GradebookColumn,
    GradebookStep,
    ScoreEntry,
)
from schools.models import (
    AssessmentProfileVersion,
    Enrollment,
    GuardianLink,
    Subject,
    SubjectLoad,
    Term,
)
from schools.tests.factories import make_group, make_membership, make_student, make_subject
from tenancy.rls import school_scope
from testing import A, enroll, make_account, member, owner_role, sign_in

DAY = timedelta(days=1)
TODAY = timezone.localdate()
BOARD, HOMEROOM = "board@example.com", "alice@example.com"
MORE = ("s2", "s3", "s4", "s5", "s6", "s7")
SUBJECTS = ("math", *MORE, "pe")  # seven scored and one comment-only


@pytest.fixture(autouse=True)
def _as_app_role(as_app_role):
    """Every test here runs as the NOBYPASSRLS app role."""


@pytest.fixture
def refused():
    """`refused("constraint_name", school, lambda: ...)`: the database refuses it by that name."""

    def check(constraint, school, make):
        with pytest.raises(IntegrityError) as raised, school_scope(school.pk):
            make()
        # The name the API reports (`database_rules`), not a word of the message: one trigger
        # function may raise several rules.
        assert raised.value.__cause__.diag.constraint_name == constraint

    return check


@pytest.fixture
def profile_versions(transactional_db):
    """The Circular 22/2021 versions the migrations seed: transactional tests flush the global
    table, so they are rebuilt by running the migrations' own data steps (as the owner)."""
    seed = importlib.import_module("schools.migrations.0004_seed_secondary_assessment_profile")
    start = importlib.import_module("schools.migrations.0007_secondary_profile_from_2024")
    conduct = importlib.import_module("schools.migrations.0012_secondary_profile_conduct")
    ratings = importlib.import_module("schools.migrations.0013_secondary_profile_ratings")
    with owner_role():
        AssessmentProfileVersion.objects.all().delete()
        seed.seed(apps, None)
        start.apply(apps, None)
        conduct.apply(apps, None)
        ratings.apply(apps, None)


@pytest.fixture
def primary_profile(profile_versions):
    """The Primary version beside the secondary ones (`profile_versions`), as in production."""
    seed = importlib.import_module("schools.migrations.0014_primary_profile_and_subject_codes")
    traits = importlib.import_module("schools.migrations.0016_primary_profile_traits")
    ratings = importlib.import_module("schools.migrations.0017_primary_profile_ratings")
    with owner_role():
        seed.seed(apps, None)
        traits.apply(apps, None)
        ratings.apply(apps, None)


def teach(school, membership, subject, klass):
    return RoleAssignment.objects.create(
        school=school,
        membership=membership,
        role=RoleAssignment.Role.SUBJECT_TEACHER,
        school_year=klass.school_year,
        subject=subject,
        school_class=klass,
        valid_from=TODAY - 30 * DAY,
    )


def unteach(school, r, subject, klass="7A", until=None):
    """The subject's teacher of the class from the start (never taught), or up to `until`."""
    with school_scope(school.pk):
        given = RoleAssignment.objects.filter(subject=r[subject], school_class=r[klass])
        if until is None:
            given.delete()
        else:
            given.update(valid_to=until)


def staff(school, email):
    account = make_account(email, display_name=email)
    with school_scope(school.pk):
        return make_membership(school, account)


@pytest.fixture
def w(schools, setup, admin, profile_versions):
    """School A. Terms HK I (year start to today + 100 days) and HK II (the rest of the year).
    MATH (scored, 70 periods in Grade 7: three regular columns) and PE (comment only). Class 7A
    (alice is its homeroom teacher): An and Bao since the year began, Dung since the year began
    until three days ago, Eve since three days ago. t1 teaches MATH and PE in 7A, t3 MATH in 7A too,
    t2 MATH in 7B."""
    a, _ = schools
    year, k7a, k7b = setup["year"], setup["7A"], setup["7B"]
    t1, t2, t3 = (staff(a, f"t{n}@example.com") for n in (1, 2, 3))
    with school_scope(a.pk):
        first = Term.objects.create(
            school=a,
            school_year=year,
            name="HK I",
            starts_on=year.starts_on,
            ends_on=TODAY + 100 * DAY,
        )
        second = Term.objects.create(
            school=a,
            school_year=year,
            name="HK II",
            starts_on=TODAY + 101 * DAY,
            ends_on=year.ends_on,
        )
        math, pe = make_subject(a, "MATH"), make_subject(a, "PE")
        pe.assessment = "comment_only"
        pe.save()
        for subject, periods in ((math, 70), (pe, 35)):
            SubjectLoad.objects.create(
                school=a,
                school_year=year,
                grade=k7a.grade,
                subject=subject,
                periods_per_year=periods,
            )
        teach(a, t1, math, k7a)
        teach(a, t1, pe, k7a)
        teach(a, t2, math, k7b)
        teach(a, t3, math, k7a)
        bao, dung, eve = (make_student(a, name) for name in ("Bao", "Dung", "Eve"))
        enroll(a, bao, k7a)
        Enrollment.objects.create(
            school=a,
            student=dung,
            school_year=year,
            school_class=k7a,
            valid_from=year.starts_on,
            valid_to=TODAY - 3 * DAY,
            reason_started=Enrollment.ReasonStarted.NEW_YEAR,
            reason_ended=Enrollment.ReasonEnded.CLASS_CHANGE,
        )
        Enrollment.objects.create(
            school=a,
            student=eve,
            school_year=year,
            school_class=k7a,
            valid_from=TODAY - 3 * DAY,
            reason_started=Enrollment.ReasonStarted.TRANSFER_IN,
        )
    return {
        **setup,
        "a": a,
        "t1": t1,
        "t2": t2,
        "t3": t3,
        "math": math,
        "pe": pe,
        "hk1": first,
        "hk2": second,
        "bao": bao,
        "dung": dung,
        "eve": eve,
    }


@pytest.fixture
def client_of():
    """`client_of("t1@example.com")`: a client signed in to School A."""
    return lambda email: sign_in(A, email)


@pytest.fixture
def board_member(schools):
    member(schools[0], make_account("board@example.com", display_name="Board"), "principal_board")
    return "board@example.com"


def lead(school, membership, group):
    return RoleAssignment.objects.create(
        school=school,
        membership=membership,
        role=RoleAssignment.Role.GROUP_LEADER,
        subject_group=group,
        valid_from=TODAY - 30 * DAY,
    )


@pytest.fixture
def reviewers(schools, w):
    """The workflow's other roles: `gl@example.com` leads MATH's subject group (reviews MATH),
    `gl2@example.com` leads another group (reviews nothing here), `boss@example.com` is principal
    board with `can_reopen_gradebooks`. `board_member` (no duty) reviews too but cannot reopen."""
    a = schools[0]
    gl, gl2, boss = (staff(a, f"{name}@example.com") for name in ("gl", "gl2", "boss"))
    with school_scope(a.pk):
        group = make_group(a, "Toán")
        Subject.objects.filter(pk=w["math"].pk).update(subject_group=group)
        lead(a, gl, group)
        lead(a, gl2, make_group(a, "Văn"))
        RoleAssignment.objects.create(
            school=a,
            membership=boss,
            role=RoleAssignment.Role.PRINCIPAL_BOARD,
            can_reopen_gradebooks=True,
            valid_from=TODAY - 30 * DAY,
        )
    return {"group": group, "gl": gl, "boss": boss}


@pytest.fixture
def lead_math(schools, reviewers):
    """`lead_math(membership)`: that member also leads MATH's subject group."""

    def make(membership):
        with school_scope(schools[0].pk):
            lead(schools[0], membership, reviewers["group"])

    return make


@pytest.fixture
def guardian_of_an(schools, w):
    account = make_account(None, "0912000009", "Mẹ của An")
    with school_scope(schools[0].pk):
        membership = make_membership(schools[0], account)
        GuardianLink.objects.create(
            school=schools[0],
            membership=membership,
            student=w["an"],
            relation="mother",
            valid_from=TODAY - 30 * DAY,
        )
    return "0912000009"


def api(client, method, path, body=None):
    return getattr(client, method)(
        f"/api/setup/{path}", body, content_type="application/json", HTTP_HOST=A
    )


@pytest.fixture
def call():
    """`call(client, "put", "gradebooks/1/cells/", body)`."""
    return api


@pytest.fixture
def open_book(call, w, client_of):
    """`open_book(term=..., subject=..., klass=...)`: t1 opens it through the API; the JSON."""

    def open_(term=None, subject=None, klass=None, client=None):
        response = call(
            client or client_of("t1@example.com"),
            "post",
            "gradebooks/",
            {
                "term": (term or w["hk1"]).pk,
                "subject": (subject or w["math"]).pk,
                "school_class": (klass or w["7A"]).pk,
            },
        )
        assert response.status_code in (200, 201), response.content
        return response.json()

    return open_


@pytest.fixture
def book(open_book):
    """MATH, 7A, HK I, opened by t1: its JSON."""
    return open_book()


def column_ids(book):
    """{("regular", 1): id, ...} of a gradebook's JSON."""
    return {(c["kind"], c["index"]): c["id"] for c in book["columns"]}


@pytest.fixture
def columns():
    return column_ids


@pytest.fixture
def save(call, client_of):
    """`save(book_id, cells, client=None)`: PUT the cells as t1 (a response)."""

    def put(book_id, cells, client=None):
        return call(
            client or client_of("t1@example.com"),
            "put",
            f"gradebooks/{book_id}/cells/",
            {"cells": cells},
        )

    return put


@pytest.fixture
def stored(schools):
    """Every score entry of School A as (column, student, value, result), oldest first."""
    from grades.models import ScoreEntry

    def read():
        with school_scope(schools[0].pk):
            return [
                (e.column_id, e.student_id, e.value, e.result)
                for e in ScoreEntry.objects.order_by("id")
            ]

    return read


@pytest.fixture
def make_raw_book(schools, w):
    """`make_raw_book(subject=MATH, term=HK I)`: a gradebook made straight in the database (3
    regular columns, a mid-term and an end-term) for the rules no API call can reach; the
    columns are made in the transaction that opens it, as the rule demands."""

    def make(subject=None, term=None):
        a = schools[0]
        with school_scope(a.pk):
            book = Gradebook.objects.create(
                school=a,
                school_year=w["year"],
                term=term or w["hk1"],
                subject=subject or w["math"],
                school_class=w["7A"],
                profile_version=AssessmentProfileVersion.objects.filter(
                    level_kind="lower_secondary"
                ).first(),
                opened_by=w["t1"],
            )
            cols = {
                (kind, index): GradebookColumn.objects.create(
                    school=a, gradebook=book, kind=kind, index=index
                )
                for kind, index in (
                    ("regular", 1),
                    ("regular", 2),
                    ("regular", 3),
                    ("mid_term", 1),
                    ("end_term", 1),
                )
            }
        return {"book": book, "columns": cols}

    return make


@pytest.fixture
def raw_book(make_raw_book):
    return make_raw_book()


@pytest.fixture
def second_conn(schools):
    """A second raw autocommit connection as the app role (see `app_conn` in the root conftest),
    for two transactions that overlap."""
    d = connection.settings_dict
    conn = psycopg.connect(
        dbname=d["NAME"],
        host=d["HOST"],
        port=d["PORT"],
        user=settings.APP_DB_USER,
        password=settings.APP_DB_PASSWORD,
        autocommit=True,
    )
    yield conn
    conn.close()


@pytest.fixture
def lock_wait(second_conn):
    """`lock_wait()`: returns once some session is waiting for a lock (polled, never a sleep that
    hopes a thread got there); fails after `timeout` seconds."""

    def wait(timeout=10):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            (waiting,) = second_conn.execute(
                "SELECT count(*) FROM pg_stat_activity"
                " WHERE datname = current_database() AND wait_event_type = 'Lock'"
            ).fetchone()
            if waiting:
                return
            time.sleep(0.02)
        raise AssertionError("no session is waiting for a lock")

    return wait


def behind(app_conn, lock_wait, school, sql, params, request, then=None):
    """Runs `sql` in an open transaction, then `request()` which must wait for it; commits and
    returns the response. `then` is a second (sql, params) of that transaction, run while the
    request waits: a deadlock if the request holds what it needs."""
    app_conn.execute("BEGIN")
    app_conn.execute("SELECT set_config('app.school_id', %s, true)", [str(school.pk)])
    app_conn.execute(sql, params)
    results = {}

    def run():
        try:
            results["response"] = request()
        finally:
            connections.close_all()

    thread = threading.Thread(target=run)
    thread.start()
    lock_wait()
    assert thread.is_alive()
    if then:
        app_conn.execute(*then)
    app_conn.execute("COMMIT")
    thread.join(10)
    return results["response"]


# What another write takes first, and then: the import its students in the order of their ids, and
# their enrollments; closing the year the year, and its enrollments. For `behind`, with `taken`.
STUDENT_IMPORT = (
    "SELECT 1 FROM schools_student WHERE id = %(first)s FOR UPDATE",
    "SELECT 1 FROM schools_student s JOIN schools_enrollment e ON e.student_id = s.id"
    " WHERE s.id IN (%(first)s, %(last)s) FOR UPDATE",
)
CLOSING = (
    "SELECT 1 FROM schools_schoolyear WHERE id = %(year)s FOR UPDATE",
    "SELECT 1 FROM schools_enrollment WHERE school_year_id = %(year)s FOR UPDATE",
)
# The closing has the first student's enrollment already, and comes to the last one's.
CLOSING_MIDWAY = (
    "SELECT 1 FROM schools_schoolyear y JOIN schools_enrollment e ON e.school_year_id = y.id"
    " WHERE y.id = %(year)s AND e.student_id = %(first)s FOR UPDATE",
    CLOSING[1],
)
NAMES = ["a student import", "closing the year"]
beside = pytest.mark.parametrize(("first", "then"), [STUDENT_IMPORT, CLOSING], ids=NAMES)
beside_several = pytest.mark.parametrize(
    ("first", "then"), [STUDENT_IMPORT, CLOSING_MIDWAY], ids=NAMES
)


def taken(world, first, last):
    """The rows those take, of two students in the order of their ids (or one, twice)."""
    ids = {"first": world[first].pk, "last": world[last].pk, "year": world["year"].pk}
    assert ids["first"] <= ids["last"]
    return ids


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
