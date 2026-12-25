"""What the database holds of notes, stages and their assessments (docs/slices/6-slice-4.md), by
direct writes as the app role."""

import pytest
from django.core.management import call_command
from django.db import IntegrityError, ProgrammingError, connection

from audit.models import AuditEvent
from preschool.models import (
    Observation,
    PreschoolSetting,
    Stage,
    StageAssessment,
    StageRelease,
)
from schools.models import SchoolYear
from tenancy.rls import school_scope, set_actor
from testing import owner_role

from .conftest import DAY, TODAY

MODELS = (PreschoolSetting, Observation, Stage, StageAssessment, StageRelease)


@pytest.fixture
def in_a(schools):
    """`in_a(lambda: ...)`: in a transaction of School A of its own."""

    def run(work):
        with school_scope(schools[0].pk):
            return work()

    return run


@pytest.fixture
def use_marks(schools, in_a):
    def switch(on):
        in_a(
            lambda: PreschoolSetting.objects.update_or_create(
                school=schools[0], defaults={"uses_marks": on}
            )
        )

    return switch


def update(row, **fields):
    return type(row).objects.filter(pk=row.pk).update(**fields)


def delete(stage):
    """As SQL: Django itself refuses to delete what a row protects."""
    with connection.cursor() as cursor:
        cursor.execute("DELETE FROM preschool_stage WHERE id = %s", [stage.pk])
        return cursor.rowcount


def test_a_note_is_of_a_child_in_a_preschool_class_on_a_day_still_open(
    observe, in_a, refused, observed
):
    for student, on in (("dau", TODAY - 4 * DAY), ("ech", TODAY - 5 * DAY)):
        refused("observation_student_in_class", lambda s=student, d=on: observe.note(s, d))
    refused("observation_preschool_class", lambda: observe.note("an"))
    refused("observation_not_in_the_future", lambda: observe.note(on=TODAY + DAY))
    refused("observation_open_for_7_days", lambda: observe.note(on=TODAY - 8 * DAY))
    refused("observation_text_not_blank", lambda: observe.note(text=" "))
    in_a(lambda: (observe.note(), observe.note(on=TODAY - 7 * DAY)))
    in_a(lambda: SchoolYear.objects.filter(pk=observed["year"].pk).update(ends_on=TODAY - DAY))
    refused("observation_inside_school_year", observe.note)


def test_a_note_names_domains_of_the_profile_each_once(observe, in_a, refused):
    for domains in ([], ["maths"], ["language", "maths"], ["social", "social"]):
        refused("observation_domains_of_the_profile", lambda d=domains: observe.note(domains=d))
    every = ["physical", "cognition", "language", "social", "aesthetic"]
    note = in_a(lambda: observe.note(domains=every))
    assert note.domains == every


def test_only_its_writer_changes_a_note_and_only_for_7_days(
    observe, in_a, refused, observed, without_rules
):
    note = in_a(observe.note)

    def change(row, member, **fields):
        set_actor("member", observed[member].pk)
        return update(row, **fields)

    refused("observation_by_its_writer", lambda: update(note, text="Khác"))
    refused("observation_by_its_writer", lambda: change(note, "co2", text="Khác"))
    assert in_a(lambda: change(note, "co1", text="Khác", for_family=True)) == 1
    refused("observation_domains_of_the_profile", lambda: change(note, "co1", domains=["maths"]))
    with without_rules("observation"):
        old = in_a(lambda: observe.note(on=TODAY - 8 * DAY))
    refused("observation_open_for_7_days", lambda: change(old, "co1", text="Khác"))


def test_a_stage_is_inside_the_year_of_a_preschool_class_and_overlaps_none_of_its_kind(
    observe, in_a, refused, observed
):
    year = observed["year"]
    refused("stage_inside_school_year", lambda: observe.stage(year.starts_on - DAY))
    refused("stage_inside_school_year", lambda: observe.stage(last=year.ends_on + DAY))
    refused("stage_preschool_class", lambda: observe.stage(klass="7A"))
    refused("stage_kind_of_the_profile", lambda: observe.stage(kind="term"))
    refused("stage_to_on_after_from_on", lambda: observe.stage(TODAY, TODAY - DAY))
    refused("stage_name_not_blank", lambda: observe.stage(name=" "))
    in_a(observe.stage)
    refused("stage_no_overlap", lambda: observe.stage(TODAY, TODAY + DAY))
    in_a(lambda: observe.stage(TODAY + DAY, TODAY + DAY))  # adjacent
    in_a(lambda: observe.stage(kind="month"))  # another kind
    in_a(lambda: observe.stage(klass="Chồi"))  # another class


def test_a_stage_is_changed_or_removed_only_while_nobody_used_it(observe, in_a, refused, observed):
    stage, assessed = in_a(observe.stage), in_a(lambda: observe.stage(kind="month"))
    refused("stage_inside_school_year", lambda: update(stage, to_on=observed["year"].ends_on + DAY))
    assert in_a(lambda: update(stage, name="Khác", from_on=TODAY - DAY)) == 1
    in_a(lambda: observe.release(stage))
    in_a(lambda: observe.withdraw(stage))
    in_a(lambda: observe.assessment(assessed))
    for used in (stage, assessed):
        refused("stage_not_used_yet", lambda s=used: update(s, name="Nữa"))
        refused("stage_not_used_yet", lambda s=used: delete(s))
    assert in_a(lambda: delete(observe.stage(TODAY + DAY, TODAY + DAY))) == 1


def test_a_school_year_keeps_its_stages(observe, in_a, refused, observed):
    in_a(observe.stage)
    year = SchoolYear.objects.filter(pk=observed["year"].pk)
    refused("school_year_keeps_its_stages", lambda: year.update(ends_on=TODAY - DAY))
    assert in_a(lambda: year.update(ends_on=TODAY)) == 1


def test_a_stage_assesses_only_who_was_in_the_class_in_it(observe, in_a, refused, observed):
    stage = in_a(observe.stage)
    for student in ("ech", "gau", "an"):  # left the day before it, another class, another Level
        refused("stageassessment_student_in_class", lambda s=student: observe.assessment(stage, s))
    in_a(lambda: observe.assessment(stage, "dau"))  # joined in it
    before = in_a(lambda: observe.stage(TODAY - 9 * DAY, TODAY - 6 * DAY))
    in_a(lambda: observe.assessment(before, "ech"))  # left in it
    refused("stageassessment_student_in_class", lambda: observe.assessment(before, "dau"))
    ahead = in_a(lambda: observe.stage(TODAY + DAY, TODAY + 9 * DAY))  # nobody was there yet
    refused("stageassessment_student_in_class", lambda: observe.assessment(ahead))
    refused(
        "stageassessment_domain_of_the_profile", lambda: observe.assessment(stage, domain="maths")
    )
    in_a(lambda: observe.assessment(stage))
    refused("stageassessment_once_per_domain", lambda: observe.assessment(stage))


def test_a_released_stage_changes_only_after_a_withdrawal_with_a_reason(observe, in_a, refused):
    stage = in_a(observe.stage)
    written = in_a(lambda: observe.assessment(stage))
    refused("stagerelease_in_turn", lambda: observe.withdraw(stage))
    in_a(lambda: observe.release(stage))
    refused("stagerelease_in_turn", lambda: observe.release(stage))
    refused("stageassessment_not_while_released", lambda: update(written, text="Khác"))
    refused(
        "stageassessment_not_while_released", lambda: observe.assessment(stage, domain="social")
    )
    refused("stagerelease_reason_when_withdrawn", lambda: observe.withdraw(stage, " "))
    in_a(lambda: observe.withdraw(stage))
    assert in_a(lambda: update(written, text="Khác")) == 1
    in_a(lambda: observe.release(stage))
    refused("stageassessment_not_while_released", lambda: update(written, text="Nữa"))


def test_a_stage_is_not_released_before_its_last_day(observe, in_a, refused):
    running = in_a(lambda: observe.stage(last=TODAY + DAY))
    refused("stagerelease_from_its_last_day", lambda: observe.release(running))
    done = in_a(lambda: observe.stage(kind="month"))
    in_a(lambda: observe.release(done))


def test_a_mark_is_written_only_while_the_school_uses_marks(observe, in_a, refused, use_marks):
    stage = in_a(observe.stage)
    refused("stageassessment_marks_are_used", lambda: observe.assessment(stage, mark="reached"))
    use_marks(True)
    refused("stageassessment_mark_is_known", lambda: observe.assessment(stage, mark="good"))
    row = in_a(lambda: observe.assessment(stage, mark="reached"))
    use_marks(False)
    for mark in (None, "developing"):  # it is kept as it was
        refused("stageassessment_marks_are_used", lambda m=mark: update(row, mark=m))
    assert in_a(lambda: update(row, text="Khác")) == 1
    assert in_a(lambda: StageAssessment.objects.get().mark) == "reached"


def test_a_release_says_itself_whether_the_school_used_marks(observe, in_a, use_marks):
    stage = in_a(observe.stage)
    assert in_a(lambda: StageRelease.objects.get(pk=observe.release(stage).pk).with_marks) is False
    in_a(lambda: observe.withdraw(stage))
    use_marks(True)
    assert in_a(lambda: StageRelease.objects.get(pk=observe.release(stage).pk).with_marks) is True


def test_what_does_not_change_is_not_changed_by_the_app_role(observe, in_a, schools, observed):
    stage = in_a(observe.stage)
    rows = {
        "observation": (in_a(observe.note), ("on", "student_id", "by_id")),
        "stage": (stage, ("kind", "school_class_id")),
        "stageassessment": (
            in_a(lambda: observe.assessment(stage)),
            ("stage_id", "student_id", "domain"),
        ),
        "stagerelease": (in_a(lambda: observe.release(stage)), ("action", "reason", "with_marks")),
    }
    for table, (row, columns) in rows.items():
        statements = [f'UPDATE preschool_{table} SET "{c}" = "{c}"' for c in columns]
        if table != "stage":  # test_a_stage_is_changed_or_removed_only_while_nobody_used_it
            statements.append(f"DELETE FROM preschool_{table}")
        for statement in statements:
            with (
                pytest.raises(ProgrammingError, match="permission denied"),
                school_scope(schools[0].pk),
                connection.cursor() as cursor,
            ):
                cursor.execute(f"{statement} WHERE id = {row.pk}")


def test_the_audit_log_says_who_changed_what_row_and_none_of_its_words(
    observe, in_a, observed, use_marks
):
    use_marks(True)
    note, stage = in_a(observe.note), in_a(observe.stage)
    row = in_a(lambda: observe.assessment(stage))

    def edit():
        set_actor("member", observed["co1"].pk)
        # As the API writes: `at` is the change the log sees.
        update(note, text="Bí mật", domains=["social"], at=note.at + DAY)
        update(row, text="Bí mật", mark="reached", at=row.at + DAY)

    in_a(edit)
    in_a(lambda: observe.release(stage))
    in_a(lambda: observe.withdraw(stage, "Bí mật"))
    unused = in_a(lambda: observe.stage(kind="month", name="Bí mật"))
    in_a(lambda: update(unused, name="Bí mật 2", to_on=TODAY + DAY))
    in_a(lambda: delete(unused))
    events = in_a(
        lambda: list(
            AuditEvent.objects.filter(target_table__startswith="preschool_").order_by("id")
        )
    )
    assert [(e.target_table, e.action) for e in events] == [
        ("preschool_preschoolsetting", "insert"),
        ("preschool_stage", "insert"),
        ("preschool_observation", "update"),
        ("preschool_stageassessment", "update"),
        ("preschool_stagerelease", "insert"),
        ("preschool_stagerelease", "insert"),
        ("preschool_stage", "insert"),
        ("preschool_stage", "update"),
        ("preschool_stage", "delete"),
    ]
    for event in events:
        assert not {"text", "domains", "mark", "name", "reason"} & set(event.details)


def test_another_school_sees_none_of_it(schools, observe, in_a, use_marks):
    use_marks(True)

    def all_of_it():
        stage = observe.stage()
        observe.note(), observe.assessment(stage), observe.release(stage)

    in_a(all_of_it)
    with school_scope(schools[1].pk):
        assert not any(model.objects.exists() for model in MODELS)
    in_a(lambda: [model.objects.get() for model in MODELS])


def test_going_back_stops_before_the_notes_are_dropped(observe, in_a):
    in_a(observe.note)
    with owner_role():
        try:
            with pytest.raises(IntegrityError, match="grade_number_in_1_to_12"):
                call_command("migrate", "preschool", "0011", verbosity=0)
        finally:
            call_command("migrate", verbosity=0)
    assert in_a(Observation.objects.count) == 1
