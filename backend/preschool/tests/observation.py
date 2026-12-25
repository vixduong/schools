"""The profile a Preschool class is observed by, and rows of an observation, for the tests of it
(docs/slices/6-slice-4.md)."""

from importlib import import_module

import pytest
from django.apps import apps

from preschool.models import Observation, Stage, StageAssessment, StageRelease
from schools.models import AssessmentProfileVersion
from testing import owner_role

from .conftest import DAY, TODAY


@pytest.fixture
def observed(family):
    """`family`, with the version the migration seeds: transactional tests flush the table."""
    with owner_role():
        AssessmentProfileVersion.objects.filter(level_kind="preschool").delete()
        import_module("schools.migrations.0020_preschool_profile").seed(apps, None)
    return family


@pytest.fixture
def observe(schools, observed):
    """`observe.note()`, `.stage`, `.assessment`, `.release`, `.withdraw`: inserts one, of Bông, in
    Mầm and by co1@ unless said; call them inside a `school_scope`."""
    f, by = observed, {"school": schools[0], "by": observed["co1"]}

    class Observe:
        def note(self, student="bong", on=TODAY, **fields):
            what = {"domains": ["language"], "text": "Kể lại chuyện", **fields}
            return Observation.objects.create(student=f[student], on=on, **{**by, **what})

        def stage(self, first=TODAY - 5 * DAY, last=TODAY, klass="Mầm", **fields):
            what = {"kind": "theme", "name": "Chủ đề Gia đình", **fields}
            return Stage.objects.create(
                school=schools[0], school_class=f[klass], from_on=first, to_on=last, **what
            )

        def assessment(self, stage, student="bong", **fields):
            what = {"domain": "language", "text": "Nói rõ câu", **fields}
            return StageAssessment.objects.create(stage=stage, student=f[student], **by, **what)

        def release(self, stage):
            return StageRelease.objects.create(stage=stage, action="release", **by)

        def withdraw(self, stage, reason="Viết nhầm"):
            return StageRelease.objects.create(stage=stage, action="withdraw", reason=reason, **by)

    return Observe()
