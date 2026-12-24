"""A nursery class with its two teachers, on top of the root fixtures (`setup`: School A with 7A,
whose homeroom teacher is alice). Everything runs as the app role."""

from contextlib import contextmanager
from datetime import timedelta

import pytest
from django.db import connection
from django.utils import timezone

from accounts.models import RoleAssignment
from schools.models import Enrollment, GuardianLink
from schools.tests.factories import make_membership, make_preschool_class, make_student
from tenancy.rls import school_scope
from testing import enroll, make_account, member, owner_role

TODAY = timezone.localdate()
DAY = timedelta(days=1)


@pytest.fixture(autouse=True)
def _as_app_role(as_app_role):
    """Every test here runs as the NOBYPASSRLS app role."""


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
def without_rules():
    """For a mark its own rules refuse by now (its days are over)."""

    @contextmanager
    def off():
        def switch(state):
            with owner_role(), connection.cursor() as cursor:
                cursor.execute(f"ALTER TABLE preschool_dayattendance {state} TRIGGER USER")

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
