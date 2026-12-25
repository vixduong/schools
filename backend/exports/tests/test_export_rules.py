"""What the database holds of an export, whatever a view or a worker does (migration 0001)."""

from datetime import timedelta

import pytest
from django.db import IntegrityError, ProgrammingError
from django.utils import timezone

from audit.models import AuditEvent
from exports.models import Export
from lessons.models import LessonVersion
from tenancy.rls import school_scope

Status = Export.Status


@pytest.fixture
def raw_export(world, scope, written):
    """An export as a bare row, past the views. In a scope."""
    lesson = written()["id"]
    with scope():
        version = LessonVersion.objects.get(lesson=lesson)

    def make(**fields):
        return Export.objects.create(
            school=world["school"],
            **{
                "kind": "lesson",
                "format": "pdf",
                "lesson_version": version,
                "asked_by": world["chem"],
                **fields,
            },
        )

    return make


@pytest.fixture
def refused(scope):
    def check(constraint, make):
        with pytest.raises(IntegrityError) as raised, scope():
            make()
        assert raised.value.__cause__.diag.constraint_name == constraint

    return check


@pytest.fixture
def building(scope, raw_export):
    with scope():
        rows = Export.objects.filter(pk=raw_export().pk)
        rows.update(status="building", started_at=timezone.now(), file="1/exports/a.pdf")
    return rows


def test_the_source_is_of_its_kind(refused, raw_export):
    refused("export_source_fits_kind", lambda: raw_export(kind="test"))
    refused("export_source_fits_kind", lambda: raw_export(kind="other"))
    refused("export_source_fits_kind", lambda: raw_export(lesson_version=None))


def test_the_format_is_known(refused, raw_export):
    refused("export_format_is_known", lambda: raw_export(format="odt"))


def test_every_export_expires_in_seven_days_at_most(scope, refused, raw_export):
    with scope():
        export = raw_export()
        export.refresh_from_db()
        assert export.expires_at - export.asked_at == timedelta(days=7)
    late = timezone.now() + timedelta(days=8)
    refused("export_expires_in_7_days", lambda: raw_export(format="docx", expires_at=late))


def test_one_is_in_progress_per_member_source_and_format(world, scope, refused, raw_export):
    with scope():
        first = raw_export()
        raw_export(format="docx")
        raw_export(asked_by=world["chem2"])
    refused("export_one_in_progress", raw_export)
    with scope():
        Export.objects.filter(pk=first.pk).update(status="failed", error="failed")
        raw_export()


def test_it_starts_queued(refused, raw_export):
    refused("export_moves", lambda: raw_export(status="ready"))
    refused("export_moves", lambda: raw_export(file="1/exports/theirs.pdf"))


@pytest.mark.parametrize("ended", ["ready", "failed"])
def test_what_ended_stays_ended(scope, refused, building, ended):
    with scope():
        building.update(status=ended, error="failed" if ended == "failed" else "")
    for status in {"queued", "building", "ready", "failed"} - {ended}:
        error = "failed" if status == "failed" else ""
        refused("export_moves", lambda s=status, e=error: building.update(status=s, error=e))


def test_a_build_names_its_file_first_and_keeps_the_name(scope, refused, raw_export):
    with scope():
        rows = Export.objects.filter(pk=raw_export().pk)
    now = timezone.now()
    refused("export_moves", lambda: rows.update(status="building", started_at=now))
    refused("export_moves", lambda: rows.update(status="ready"))
    with scope():
        rows.update(status="building", started_at=now, file="1/exports/a.pdf")
    refused("export_moves", lambda: rows.update(file="1/exports/b.pdf"))
    refused("export_moves", lambda: rows.update(status="ready", file="1/exports/b.pdf"))
    with scope():
        rows.update(status="ready")
        rows.update(file="")


def test_a_failure_says_why(refused, building):
    refused("export_error_if_failed", lambda: building.update(status="failed"))
    refused("export_error_if_failed", lambda: building.update(status="ready", error="failed"))


def test_letters_are_named_for_that_failure_alone(refused, building):
    for error, letters in (("letters_not_printed", ""), ("failed", "水")):
        refused(
            "export_names_letters",
            lambda e=error, n=letters: building.update(status="failed", error=e, letters=n),
        )


def test_the_app_changes_only_how_far_it_is(scope, raw_export, as_app_role):
    with scope():
        rows = Export.objects.filter(pk=raw_export().pk)
    for change in (
        lambda: rows.update(expires_at=timezone.now() + timedelta(days=1)),
        lambda: rows.update(asked_by=1),
        lambda: rows.update(kind="test"),
        lambda: rows._raw_delete("default"),
    ):
        with pytest.raises(ProgrammingError, match="permission denied"), scope():
            change()


def test_it_points_only_at_its_own_school(world, refused, raw_export):
    theirs = world["other"]["chem"]
    refused("exports_export_asked_by_id_same_school", lambda: raw_export(asked_by=theirs))


def test_another_school_sees_none(world, scope, raw_export, as_app_role):
    with scope():
        raw_export()
        assert Export.objects.count() == 1
    with school_scope(world["other"]["school"].pk):
        assert Export.objects.count() == 0


def test_the_audit_log_has_the_export_without_its_file(scope, building):
    with scope():
        building.update(status="ready")
        events = AuditEvent.objects.filter(target_table="exports_export").order_by("pk")
        assert [event.action for event in events] == ["insert", "update", "update"]
        assert "1/exports" not in str([event.details for event in events])
        assert events[0].details["kind"] == "lesson"
