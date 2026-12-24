"""What the database holds of a day's attendance (docs/slices/6-slice-1.md), by direct writes as the
app role."""

from datetime import time

import pytest
from django.core.management import call_command
from django.db import IntegrityError, ProgrammingError, connection

from preschool.models import DayAttendance
from schools.models import SchoolYear
from tenancy.rls import school_scope
from testing import owner_role

from .conftest import DAY, TODAY

Status = DayAttendance.Status


@pytest.fixture
def mark(schools, n):
    """`mark("bong", TODAY)`: inserts it; call it inside a `school_scope`."""

    def make(student, on, klass="Mầm", **fields):
        return DayAttendance.objects.create(
            **{
                "school": schools[0],
                "student": n[student],
                "school_class": n[klass],
                "on": on,
                "status": Status.PRESENT,
                "by": n["co1"],
                **fields,
            }
        )

    return make


@pytest.fixture
def refused(schools):
    def check(constraint, make):
        with pytest.raises(IntegrityError) as raised, school_scope(schools[0].pk):
            make()
        assert raised.value.__cause__.diag.constraint_name == constraint

    return check


def test_a_mark_is_of_a_child_in_that_preschool_class_that_day(schools, mark, refused):
    for student, on, klass in (
        ("dau", TODAY - 4 * DAY, "Mầm"),  # the day before entry
        ("ech", TODAY - 5 * DAY, "Mầm"),  # the day after leaving
        ("gau", TODAY, "Mầm"),  # of another class
    ):
        refused(
            "dayattendance_student_in_class",
            lambda s=student, d=on, k=klass: mark(s, d, k),
        )
    refused("dayattendance_preschool_class", lambda: mark("an", TODAY, "7A"))
    with school_scope(schools[0].pk):
        mark("dau", TODAY - 3 * DAY)
        mark("ech", TODAY - 6 * DAY)


def test_going_back_stops_before_the_marks_are_dropped(schools, mark):
    with school_scope(schools[0].pk):
        kept = mark("bong", TODAY)
    with owner_role():
        try:
            with pytest.raises(IntegrityError, match="grade_number_in_1_to_12"):
                call_command("migrate", "schools", "0017", verbosity=0)
        finally:
            call_command("migrate", verbosity=0)
    with school_scope(schools[0].pk):
        assert DayAttendance.objects.filter(pk=kept.pk).exists()


def test_a_mark_is_of_a_day_that_has_come_at_most_7_days_ago(schools, mark, refused):
    refused("dayattendance_not_in_the_future", lambda: mark("bong", TODAY + DAY))
    refused("dayattendance_open_for_7_days", lambda: mark("bong", TODAY - 8 * DAY))
    with school_scope(schools[0].pk):
        mark("bong", TODAY)
        mark("bong", TODAY - 7 * DAY)


def test_the_day_is_the_schools_not_the_database_sessions(schools, mark, refused):
    """In a session zone a day behind and one a day ahead (at 23:30 UTC the School is a day ahead
    of UTC), the School's today is taken and its tomorrow refused."""

    def in_zone(zone, student, on):
        with connection.cursor() as cursor:
            cursor.execute("SELECT set_config('TimeZone', %s, true)", [zone])
        mark(student, on)

    for zone, student in (("Etc/GMT+12", "bong"), ("Etc/GMT-14", "cun")):
        refused(
            "dayattendance_not_in_the_future",
            lambda z=zone, s=student: in_zone(z, s, TODAY + DAY),
        )
        with school_scope(schools[0].pk):
            in_zone(zone, student, TODAY)
            in_zone(zone, student, TODAY - 7 * DAY)


def test_a_day_outside_the_school_year_takes_no_mark(schools, n, mark, refused):
    """The enrollment is open past the last day of the year: only the year is at fault."""
    with school_scope(schools[0].pk):
        SchoolYear.objects.filter(pk=n["year"].pk).update(ends_on=TODAY - DAY)
        mark("bong", TODAY - DAY)
    refused("dayattendance_inside_school_year", lambda: mark("bong", TODAY))


def test_a_child_has_one_mark_a_day_with_a_known_status_and_arrives_only_when_present(
    schools, mark, refused
):
    seven = time(7, 30)
    refused("dayattendance_status_is_known", lambda: mark("bong", TODAY, status="late"))
    for status in (Status.ABSENT_EXCUSED, Status.ABSENT_UNEXCUSED):
        refused(
            "dayattendance_arrives_when_present",
            lambda s=status: mark("bong", TODAY, status=s, arrived_at=seven),
        )
    with school_scope(schools[0].pk):
        mark("bong", TODAY, arrived_at=seven)
        mark("cun", TODAY)
    refused("dayattendance_once_per_student_day", lambda: mark("bong", TODAY))


def test_a_mark_is_corrected_or_moved_to_the_childs_class_never_deleted(
    schools, n, mark, refused, admin
):
    a = schools[0]
    with school_scope(a.pk):
        found = DayAttendance.objects.filter(pk=mark("bong", TODAY - DAY).pk)
    for change in ({"on": TODAY}, {"student": n["cun"]}):
        with pytest.raises(ProgrammingError, match="permission denied"), school_scope(a.pk):
            found.update(**change)
    with pytest.raises(ProgrammingError, match="permission denied"), school_scope(a.pk):
        found.delete()
    for klass, rule in (
        ("Chồi", "dayattendance_student_in_class"),
        ("7A", "dayattendance_preschool_class"),
    ):
        refused(rule, lambda k=klass: found.update(school_class=n[k]))


def test_a_mark_older_than_7_days_no_longer_changes(schools, n, mark, refused, without_rules):
    with without_rules(), school_scope(schools[0].pk):
        found = DayAttendance.objects.filter(pk=mark("bong", TODAY - 8 * DAY).pk)
    refused("dayattendance_open_for_7_days", lambda: found.update(status=Status.ABSENT_EXCUSED))
