"""A nursery class with its two teachers, on top of the root fixtures (`setup`: School A with 7A,
whose homeroom teacher is alice). Everything runs as the app role."""

from contextlib import contextmanager
from datetime import timedelta

import pytest
from django.db import IntegrityError, connection
from django.utils import timezone

from accounts.models import RoleAssignment
from preschool.models import DayAttendance
from schools.models import Enrollment, GuardianLink
from schools.tests.factories import make_membership, make_preschool_class, make_student
from tenancy.rls import school_scope
from testing import A, enroll, make_account, member, owner_role

TODAY = timezone.localdate()
DAY = timedelta(days=1)
MOTHER, FATHER, AUNT, OTHER = (f"091200000{number}" for number in (5, 6, 7, 8))


@pytest.fixture(autouse=True)
def _as_app_role(as_app_role):
    """Every test here runs as the NOBYPASSRLS app role."""


def soon():
    """An hour of today just after now, which a phone's clock may show."""
    later = timezone.localtime() + timedelta(minutes=2)
    if later.date() != TODAY:
        pytest.skip("no later hour is left in this day")
    return later.time().replace(microsecond=0)


def lead(school, email, klass):
    """A homeroom teacher of the class, in force since a month."""
    account = make_account(email, display_name=email)
    with school_scope(school.pk):
        membership = make_membership(school, account)
        RoleAssignment.objects.create(
            school=school,
            membership=membership,
            role=RoleAssignment.Role.HOMEROOM_TEACHER,
            school_year=klass.school_year,
            school_class=klass,
            valid_from=TODAY - 30 * DAY,
        )
    return membership


@pytest.fixture
def refused(schools):
    """`refused("constraint_name", lambda: ...)`: the database refuses it by that name."""

    def check(constraint, make):
        with pytest.raises(IntegrityError) as raised, school_scope(schools[0].pk):
            make()
        assert raised.value.__cause__.diag.constraint_name == constraint

    return check


@pytest.fixture
def without_rules():
    """For a row its own rules refuse by now (its days are over)."""

    @contextmanager
    def off(table="dayattendance"):
        def switch(state):
            with owner_role(), connection.cursor() as cursor:
                cursor.execute(f"ALTER TABLE preschool_{table} {state} TRIGGER USER")

        switch("DISABLE")
        try:
            yield
        finally:
            switch("ENABLE")

    return off


@pytest.fixture
def n(schools, setup):
    """School A. Mầm (3-4 years, led by co1@ and co2@): Bông and Cún since the year began, Dâu
    since three days ago, Ếch until six days ago. Chồi (4-5 years, led by co3@): Gấu. The principal
    board is board@, Bông's Guardian 0912000005."""
    a = schools[0]
    with school_scope(a.pk):
        mam = make_preschool_class(a, setup["year"], "Mầm", 104)
        choi = make_preschool_class(a, setup["year"], "Chồi", 105)
        bong, cun, dau, ech, gau = (
            make_student(a, x) for x in ("Bông", "Cún", "Dâu", "Ếch", "Gấu")
        )
        enroll(a, bong, mam)
        enroll(a, cun, mam)
        enroll(a, gau, choi)
        Enrollment.objects.create(
            school=a,
            student=dau,
            school_year=setup["year"],
            school_class=mam,
            valid_from=TODAY - 3 * DAY,
            reason_started=Enrollment.ReasonStarted.TRANSFER_IN,
        )
        Enrollment.objects.create(
            school=a,
            student=ech,
            school_year=setup["year"],
            school_class=mam,
            valid_from=setup["year"].starts_on,
            valid_to=TODAY - 6 * DAY,
            reason_started=Enrollment.ReasonStarted.NEW_YEAR,
            reason_ended=Enrollment.ReasonEnded.TRANSFER_OUT,
        )
    co1, co2 = lead(a, "co1@example.com", mam), lead(a, "co2@example.com", mam)
    co3 = lead(a, "co3@example.com", choi)
    member(a, make_account("board@example.com", display_name="Board"), "principal_board")
    parent = make_account(None, "0912000005", "Mẹ của Bông")
    with school_scope(a.pk):
        guardian = make_membership(a, parent)
        GuardianLink.objects.create(
            school=a,
            membership=guardian,
            student=bong,
            relation="mother",
            valid_from=TODAY - 30 * DAY,
        )
    return {
        **setup,
        "Mầm": mam,
        "Chồi": choi,
        "bong": bong,
        "cun": cun,
        "dau": dau,
        "ech": ech,
        "gau": gau,
        "co1": co1,
        "co2": co2,
        "co3": co3,
        "guardian": guardian,
    }


def guardian_of(school, phone, name, student, **fields):
    account = make_account(None, phone, name)
    with school_scope(school.pk):
        membership = make_membership(school, account)
        GuardianLink.objects.create(
            school=school,
            membership=membership,
            student=student,
            relation="other",
            valid_from=TODAY - 30 * DAY,
            **fields,
        )
    return membership


@pytest.fixture
def family(schools, n):
    """Beside Bông's mother: the father, an aunt whose link to Bông ended yesterday, and the
    Guardian of Cún. Everyone in Mầm but Cún is present today, Bông since a week."""
    a = schools[0]
    father = guardian_of(a, FATHER, "Bố của Bông", n["bong"])
    aunt = guardian_of(a, AUNT, "Cô của Bông", n["bong"], valid_to=TODAY - DAY)
    other = guardian_of(a, OTHER, "Mẹ của Cún", n["cun"])
    with school_scope(a.pk):
        for name, on, status in (
            *(("bong", TODAY - days * DAY, "present") for days in range(8)),
            ("dau", TODAY, "present"),
            ("cun", TODAY, "absent_excused"),
        ):
            DayAttendance.objects.create(
                school=a, student=n[name], school_class=n["Mầm"], on=on, status=status, by=n["co1"]
            )
    return {**n, "father": father, "aunt": aunt, "other": other}


@pytest.fixture
def ask():
    """`ask(client, "preschool/classes/7/days/2026-12-24/log/")`: a GET under /api/, or with a
    `body` a POST (`method="put"`)."""

    def request(client, path, body=None, method="post", host=A):
        if body is None:
            return client.get(f"/api/{path}", HTTP_HOST=host)
        send = getattr(client, method)
        return send(f"/api/{path}", body, content_type="application/json", HTTP_HOST=host)

    return request


from .observation import observe, observed  # noqa: E402, F401
from .pickup import door, lock_wait, rows, second_conn  # noqa: E402, F401
