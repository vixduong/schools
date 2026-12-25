"""What the database itself holds of a menu (docs/slices/6-slice-6.md)."""

import pytest
from django.core.management import call_command
from django.db import IntegrityError, ProgrammingError

from preschool.models import Menu
from tenancy.rls import school_scope
from testing import make_account, member, owner_role

from .conftest import DAY, TODAY


@pytest.fixture
def cook(schools, n):
    def make(**fields):
        given = {"on": TODAY, "meal": "lunch", "text": "Canh chua", "by": n["co1"], **fields}
        return Menu.objects.create(school=schools[0], **given)

    return make


def test_a_day_has_each_meal_once_and_only_known_ones(schools, cook, refused):
    with school_scope(schools[0].pk):
        cook()
        cook(meal="snack")
        cook(on=TODAY + DAY)
    refused("menu_once_per_day_meal", cook)
    refused("menu_meal_is_known", lambda: cook(meal="dinner"))


def test_a_meal_keeps_its_day_and_is_never_removed(schools, cook):
    with school_scope(schools[0].pk):
        row = cook()
        rows = Menu.objects.filter(pk=row.pk)
        assert rows.update(text="") == 1
    for change in (
        lambda: rows.update(on=TODAY + DAY),
        lambda: rows.update(meal="snack"),
        lambda: rows._raw_delete("default"),
    ):
        with (
            pytest.raises(ProgrammingError, match="permission denied"),
            school_scope(schools[0].pk),
        ):
            change()


def test_another_school_sees_no_menu(schools, cook):
    with school_scope(schools[0].pk):
        cook()
        assert Menu.objects.count() == 1
    with school_scope(schools[1].pk):
        assert not Menu.objects.exists()


def test_going_back_stops_before_the_menus_are_dropped(schools, cook):
    with school_scope(schools[0].pk):
        row = cook()
    with owner_role():
        try:
            with pytest.raises(IntegrityError, match="grade_number_in_1_to_12"):
                call_command("migrate", "preschool", "0014", verbosity=0)
        finally:
            call_command("migrate", verbosity=0)
    with school_scope(schools[0].pk):
        assert Menu.objects.filter(pk=row.pk).exists()


def test_going_back_stops_while_a_menu_is_written_without_an_age_group_too(schools):
    a = schools[0]
    board = member(a, make_account("board@example.com"), "principal_board")
    with school_scope(a.pk):
        Menu.objects.create(school=a, on=TODAY, meal="lunch", text="Canh chua", by=board)
    with owner_role():
        try:
            with pytest.raises(IntegrityError, match="menu_is_blank_to_go_back"):
                call_command("migrate", "preschool", "0014", verbosity=0)
            with school_scope(a.pk):
                assert Menu.objects.update(text="") == 1
            call_command("migrate", "preschool", "0014", verbosity=0)  # nothing is lost
        finally:
            call_command("migrate", verbosity=0)
