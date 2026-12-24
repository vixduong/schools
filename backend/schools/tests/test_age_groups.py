"""Age groups (docs/slices/6-slice-1.md): the Grades of a Preschool Level, by number and name, and
the migration that lets them in."""

import pytest
from django.core.management import call_command
from django.db import IntegrityError, connection

from schools.models import Grade, Level
from schools.tests.factories import make_class, make_primary_class
from tenancy.rls import school_scope
from testing import A, owner_role

pytestmark = pytest.mark.usefixtures("as_app_role")

NAMES = {
    101: "Nhà trẻ 3-12 tháng",
    102: "Nhà trẻ 12-24 tháng",
    103: "Nhà trẻ 24-36 tháng",
    104: "Mẫu giáo 3-4 tuổi",
    105: "Mẫu giáo 4-5 tuổi",
    106: "Mẫu giáo 5-6 tuổi",
}


def send(client, name, body):
    return client.post(f"/api/setup/{name}/", body, content_type="application/json", HTTP_HOST=A)


def test_a_school_admin_makes_the_age_groups_and_reads_their_names(admin):
    levels = {
        kind: send(admin, "levels", {"kind": kind}).json()["id"]
        for kind in ("preschool", "primary")
    }
    for level, number in (("preschool", 107), ("preschool", 4), ("primary", 101)):
        refused = send(admin, "grades", {"level": levels[level], "number": number})
        assert (refused.status_code, refused.json()) == (
            400,
            {"constraint": ["grade_number_fits_level"]},
        )
    for number in NAMES:
        made = send(admin, "grades", {"level": levels["preschool"], "number": number})
        assert (made.status_code, made.json().get("grade_name")) == (201, NAMES[number])
    assert send(admin, "grades", {"level": levels["primary"], "number": 3}).status_code == 201
    listed = admin.get("/api/setup/grades/", HTTP_HOST=A).json()
    assert {g["number"]: g["grade_name"] for g in listed} == {3: "Khối 3", **NAMES}


def rules():
    """Which of this slice's rules are there: the check, the two functions that were replaced, and
    the triggers that refuse a Preschool class."""
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT (SELECT pg_get_constraintdef(oid) LIKE '%106%' FROM pg_constraint"
            " WHERE conname = 'grade_number_in_1_to_12'),"
            " (SELECT prosrc LIKE '%106%' FROM pg_proc WHERE proname = 'grade_number_fits_level'),"
            " (SELECT prosrc LIKE '%preschool%' FROM pg_proc"
            " WHERE proname = 'carriedresult_fits_level'),"
            " (SELECT count(*) FROM pg_trigger WHERE tgname LIKE '%not_for_preschool')"
        )
        return cursor.fetchone()


AFTER, BEFORE = (True, True, True, 2), (False, False, False, 0)


def test_the_migration_goes_both_ways_over_the_other_levels(schools):
    a, _ = schools
    with school_scope(a.pk):
        make_class(a)
        make_primary_class(a)
    with owner_role():
        try:
            call_command("migrate", "schools", "0017", verbosity=0)
            assert rules() == BEFORE
        finally:
            call_command("migrate", verbosity=0)
        assert rules() == AFTER
    with school_scope(a.pk):
        assert set(Grade.objects.values_list("number", flat=True)) == {3, 7}


def test_the_migration_does_not_go_back_over_an_age_group(schools):
    a, _ = schools
    with school_scope(a.pk):
        level = Level.objects.create(school=a, kind=Level.Kind.PRESCHOOL)
        Grade.objects.create(school=a, level=level, number=101)
    with owner_role():
        try:
            with pytest.raises(IntegrityError, match="grade_number_in_1_to_12"):
                call_command("migrate", "schools", "0017", verbosity=0)
        finally:
            call_command("migrate", verbosity=0)
        assert rules() == AFTER
