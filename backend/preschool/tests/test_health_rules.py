"""What the database holds of health conditions and growth (docs/slices/6-slice-3.md), by direct
writes as the app role."""

import pytest
from django.core.management import call_command
from django.db import IntegrityError, ProgrammingError
from django.utils import timezone

from audit.models import AuditEvent
from preschool.models import Growth, HealthCondition
from schools.models import GuardianLink, SchoolYear
from tenancy.rls import school_scope
from testing import owner_role

from .conftest import DAY, TODAY
from .test_day_log_rules import in_a  # noqa: F401


@pytest.fixture
def add(schools, family):
    """`add.condition("bong")`, by co1@; `add.condition(proposed_by="guardian")`, by a Guardian;
    `add.growth("bong")`: inserts one; call it inside a `school_scope`."""
    f = family

    class Add:
        def condition(self, student="bong", proposed_by=None, **fields):
            by = f[proposed_by or "co1"]
            who = {"by": by, "accepted_by": None if proposed_by else by}
            words = {"kind": "allergy", "what": "Trứng", "from_on": TODAY - 400 * DAY}
            return HealthCondition.objects.create(
                school=schools[0], student=f[student], **{**who, **words, **fields}
            )

        def growth(self, student="bong", on=TODAY, **fields):
            figures = {"height_cm": 101.5, "weight_kg": 15.2}
            return Growth.objects.create(
                school=schools[0], student=f[student], on=on, by=f["co1"], **{**figures, **fields}
            )

    return Add()


def update(row, **fields):
    return type(row).objects.filter(pk=row.pk).update(**fields)


def test_a_condition_is_of_a_child_in_a_preschool_class_and_never_from_a_day_to_come(
    add,
    in_a,  # noqa: F811
    refused,
    family,
):
    refused("healthcondition_student_in_class", lambda: add.condition("ech"))
    refused("healthcondition_preschool_class", lambda: add.condition("an"))
    # It would not be shown until then.
    refused("healthcondition_not_in_the_future", lambda: add.condition(from_on=TODAY + DAY))
    refused("healthcondition_what_not_blank", lambda: add.condition(what=" "))
    refused("healthcondition_kind_is_known", lambda: add.condition(kind="other"))
    in_a(lambda: add.condition(from_on=TODAY))
    in_a(lambda: SchoolYear.objects.filter(pk=family["year"].pk).update(ends_on=TODAY - DAY))
    refused("healthcondition_inside_school_year", lambda: add.condition())


def test_a_proposal_is_of_a_guardian_linked_today(add, in_a, refused, family):  # noqa: F811
    for who in ("other", "aunt", "co1"):  # of another child, one whose link ended, a teacher
        refused("healthcondition_guardian_is_linked", lambda w=who: add.condition(proposed_by=w))
    mine = in_a(lambda: add.condition(proposed_by="guardian"))
    refused(
        "healthcondition_proposal_corrects_none",
        lambda: add.condition(proposed_by="father", corrects=mine),
    )
    refused(
        "healthcondition_accepted_by_its_writer",
        lambda: add.condition(proposed_by="guardian", accepted_by=family["co1"]),
    )


def test_a_condition_is_accepted_once_and_ended_once_today(add, in_a, refused, family):  # noqa: F811
    co1, co2 = family["co1"], family["co2"]
    refused("healthcondition_written_in_force", lambda: add.condition(ended_on=TODAY, ended_by=co1))
    row = in_a(lambda: add.condition(proposed_by="guardian"))
    in_a(lambda: update(row, accepted_by=co1))
    for other in (co2, None):
        refused("healthcondition_accepted_once", lambda o=other: update(row, accepted_by=o))
    refused("healthcondition_ended_by_whom", lambda: update(row, ended_on=TODAY))
    in_a(lambda: update(row, ended_on=TODAY + 30 * DAY, ended_by=co1))
    assert in_a(lambda: HealthCondition.objects.get(pk=row.pk).ended_on) == TODAY
    refused("healthcondition_ended_once", lambda: update(row, ended_on=None, ended_by=None))
    refused("healthcondition_ended_once", lambda: update(row, ended_by=co2))
    proposed = in_a(lambda: add.condition(proposed_by="guardian"))
    in_a(lambda: update(proposed, ended_on=TODAY, ended_by=co1))
    refused("healthcondition_ended_once", lambda: update(proposed, accepted_by=co1))


def test_a_correction_names_one_in_force_of_the_same_child(add, in_a, refused, family):  # noqa: F811
    first, ended = in_a(lambda: (add.condition(), add.condition()))
    in_a(lambda: update(ended, ended_on=TODAY, ended_by=family["co1"]))
    rule = "healthcondition_corrects_one_in_force"
    refused(rule, lambda: add.condition("dau", corrects=first))
    refused(rule, lambda: add.condition(corrects=ended))
    in_a(lambda: add.condition(corrects=first))
    refused("healthcondition_corrected_once", lambda: add.condition(corrects=first))


def test_a_measurement_is_of_a_child_in_class_that_day_within_7_days(
    add,
    in_a,  # noqa: F811
    refused,
    family,
):
    for on, rule in ((TODAY + DAY, "not_in_the_future"), (TODAY - 8 * DAY, "open_for_7_days")):
        refused(f"growth_{rule}", lambda d=on: add.growth(on=d))
    refused("growth_student_in_class", lambda: add.growth("dau", TODAY - 4 * DAY))
    refused("growth_preschool_class", lambda: add.growth("an"))
    in_a(lambda: (add.growth(), add.growth(on=TODAY - 7 * DAY)))
    refused("growth_once_per_student_day", lambda: add.growth())
    in_a(lambda: SchoolYear.objects.filter(pk=family["year"].pk).update(ends_on=TODAY - DAY))
    refused("growth_inside_school_year", lambda: add.growth("dau"))


def test_a_measurement_in_metres_or_grams_or_half_of_one_is_refused(add, in_a, refused):  # noqa: F811
    for height in (1.0, 29.9, 150.1, 999):
        refused("growth_height_30_to_150_cm", lambda h=height: add.growth(height_cm=h))
    for weight in (1.9, 80.1, 999):
        refused("growth_weight_2_to_80_kg", lambda w=weight: add.growth(weight_kg=w))
    for figures in (
        {"height_cm": None},
        {"weight_kg": None},
        {"height_cm": None, "weight_kg": None},
    ):
        refused("growth_has_both_figures", lambda f=figures: add.growth(**f))
    in_a(
        lambda: (
            add.growth(height_cm=30, weight_kg=2),
            add.growth("dau", height_cm=150, weight_kg=80),
        )
    )


def test_a_measurement_is_corrected_once_by_one_of_the_same_child_and_day(
    add,
    in_a,  # noqa: F811
    refused,
    without_rules,
):
    with without_rules("growth"):
        old = in_a(lambda: add.growth(on=TODAY - 30 * DAY))
    first = in_a(lambda: add.growth())
    refused("growth_corrects_the_days", lambda: add.growth("dau", corrects=first))
    refused("growth_corrects_the_days", lambda: add.growth(on=TODAY - DAY, corrects=first))
    refused("growth_has_both_figures", lambda: add.growth(height_cm=None, corrects=first))
    second = in_a(lambda: add.growth(height_cm=100, corrects=first))
    refused("growth_corrected_once", lambda: add.growth(corrects=first))
    in_a(lambda: add.growth(height_cm=None, weight_kg=None, corrects=second))  # taken back
    in_a(lambda: add.growth(on=old.on, corrects=old))  # found out at the next measuring


def test_nothing_else_of_them_changes_and_nothing_is_deleted(add, in_a):  # noqa: F811
    condition, growth = in_a(lambda: (add.condition(), add.growth()))
    changes = [
        (condition, {"kind": "diet"}),
        (condition, {"what": "x"}),
        (condition, {"what_to_do": "x"}),
        (condition, {"from_on": TODAY}),
        (growth, {"on": TODAY - DAY}),
        (growth, {"height_cm": 100}),
        (growth, {"weight_kg": 20}),
    ]
    for row, change in changes:
        with pytest.raises(ProgrammingError, match="permission denied"):
            in_a(lambda r=row, c=change: update(r, **c))
    for row in (condition, growth):
        found = type(row).objects.filter(pk=row.pk)
        with pytest.raises(ProgrammingError, match="permission denied"):
            in_a(lambda f=found: f._raw_delete("default"))


def test_the_audit_log_says_who_and_when_and_not_of_whom_or_what(add, in_a, family):  # noqa: F811
    def write():
        row = add.condition(what_to_do="Gọi 115")
        update(row, ended_on=TODAY, ended_by=family["co1"])
        add.growth()

    in_a(write)
    events = in_a(lambda: list(AuditEvent.objects.filter(target_table__startswith="preschool_")))
    found = {(e.target_table, e.action): set(e.details) for e in events}
    condition = {"id", "from_on", "by_id", "accepted_by_id", "ended_on", "ended_by_id"}
    assert found == {
        ("preschool_healthcondition", "insert"): condition | {"corrects_id"},
        ("preschool_healthcondition", "update"): {"ended_on", "ended_by_id"},
        ("preschool_growth", "insert"): {"id", "on", "by_id", "corrects_id"},
    }


def test_another_school_sees_none_of_it(schools, add, in_a):  # noqa: F811
    in_a(lambda: (add.condition(), add.growth()))
    for model in (HealthCondition, Growth):
        assert in_a(lambda m=model: m.objects.count()) == 1
        with school_scope(schools[1].pk):
            assert not model.objects.exists()


def test_a_link_that_ends_leaves_what_the_guardian_said_in_force(add, in_a, family):  # noqa: F811
    row = in_a(lambda: add.condition(proposed_by="father"))
    links = GuardianLink.objects.filter(membership=family["father"])
    in_a(lambda: links.update(valid_to=timezone.localdate() - DAY))
    assert in_a(lambda: HealthCondition.objects.get(pk=row.pk).ended_on) is None


def test_going_back_stops_before_they_are_dropped(add, in_a):  # noqa: F811
    condition, growth = in_a(lambda: (add.condition(), add.growth()))
    with owner_role():
        try:
            with pytest.raises(IntegrityError, match="grade_number_in_1_to_12"):
                call_command("migrate", "preschool", "0009", verbosity=0)
        finally:
            call_command("migrate", verbosity=0)
    assert in_a(lambda: HealthCondition.objects.filter(pk=condition.pk).exists())
    assert in_a(lambda: Growth.objects.filter(pk=growth.pk).exists())
