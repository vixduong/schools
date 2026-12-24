"""Who may collect a child and who may not, for the tests of pick-up (docs/slices/6-slice-5.md)."""

from contextlib import contextmanager
from datetime import time

import pytest
from django.db import connection

from grades.tests.conftest import lock_wait, second_conn  # noqa: F401
from preschool.models import Collector, DayAttendance, DayPermission, HandOver, PickupBar
from schools.models import GuardianLink
from schools.tests.factories import make_membership
from tenancy.rls import school_scope
from testing import make_account, owner_role

from .conftest import DAY, TODAY

MOTHER, FATHER, AUNT, NEIGHBOUR = (f"091200000{number}" for number in (5, 6, 7, 8))
PHONE = "0987654321"


def guardian_of(school, phone, name, student, **fields):
    account = make_account(None, phone, name)
    with school_scope(school.pk):
        membership = make_membership(school, account)
        GuardianLink.objects.create(
            school=school,
            membership=membership,
            student=student,
            valid_from=TODAY - 30 * DAY,
            **{"relation": "other", **fields},
        )
    return membership


def present(school, n, name, klass="Mầm", on=TODAY, status="present"):
    return DayAttendance.objects.create(
        school=school, student=n[name], school_class=n[klass], on=on, status=status, by=n["co1"]
    )


@contextmanager
def without_rules_of(table):
    """For a row its own rules refuse by now (its day is over)."""

    def switch(state):
        with owner_role(), connection.cursor() as cursor:
            cursor.execute(f"ALTER TABLE preschool_{table} {state} TRIGGER USER")

    switch("DISABLE")
    try:
        yield
    finally:
        switch("ENABLE")


@pytest.fixture
def door(schools, n):
    """The nursery class when the children go home. Bông: the mother (`n`), the father, an aunt
    whose link ended yesterday. Cún: the neighbour. Bông and Dâu (Mầm) and Gấu (Chồi) are present,
    Cún is not."""
    a = schools[0]
    father = guardian_of(a, FATHER, "Bố của Bông", n["bong"], relation="father")
    aunt = guardian_of(a, AUNT, "Cô của Bông", n["bong"], valid_to=TODAY - DAY)
    neighbour = guardian_of(a, NEIGHBOUR, "Mẹ của Cún", n["cun"], relation="mother")
    with school_scope(a.pk):
        present(a, n, "bong")
        present(a, n, "dau")
        present(a, n, "gau", "Chồi")
        present(a, n, "cun", status="absent_excused")
    return {**n, "mother": n["guardian"], "father": father, "aunt": aunt, "neighbour": neighbour}


@pytest.fixture
def rows(schools, door):
    """`rows.collector(...)`, `.permission`, `.bar`, `.hand_over`: inserts one, of Bông and by the
    mother unless said (a hand-over by co1@); call them inside a `school_scope`. Each name has a
    phone of its own, the first one `PHONE`."""
    phones = {}

    def phone_of(name):
        return phones.setdefault(name, f"0{int(PHONE) + len(phones)}")

    class Rows:
        def made(self, model, fields):
            student = door[fields.pop("student", "bong")]
            return model.objects.create(school=schools[0], student=student, **fields)

        def collector(self, **fields):
            who = {"name": "Bà Sáu", "relation": "Bà ngoại", "added_by": door["mother"], **fields}
            return self.made(Collector, {"phone": phone_of(who["name"]), "from_on": TODAY, **who})

        def permission(self, **fields):
            who = {"name": "Chú Tư", "given_by": door["mother"], "on": TODAY, **fields}
            return self.made(DayPermission, {"phone": phone_of(who["name"]), **who})

        def bar(self, **fields):
            return self.made(PickupBar, {"who": "Bố của bé", "from_on": TODAY, **fields})

        def hand_over(self, **fields):
            return self.made(
                HandOver, {"by": door["co1"], "on": TODAY, "time": time(0, 0), **fields}
            )

    return Rows()
