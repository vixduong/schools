import datetime

from django.db import migrations

# The preschool curriculum, part G (docs/slices/6-slice-4.md), read from a mirror of the consolidated
# text 01/VBHN-BGDĐT (docs/research/assessment-regulations.md, "Preschool"): five domains, daily and
# stage assessment, and no scores, levels or averages. Circular 51/2020, its last amendment, is in
# force from 31 March 2021. `form` keeps it from whatever reads scores.
SOURCE = "Circular 17/2009/TT-BGDĐT, amended by 28/2016 and 51/2020"
EFFECTIVE_FROM = datetime.date(2021, 3, 31)
RULES = {
    "schema": 1,
    "form": "observation",
    "verified": "mirror",
    "domains": [
        {"code": "physical", "name": "Thể chất"},
        {"code": "cognition", "name": "Nhận thức"},
        {"code": "language", "name": "Ngôn ngữ"},
        {"code": "social", "name": "Tình cảm và kỹ năng xã hội"},
        {"code": "aesthetic", "name": "Thẩm mĩ"},
    ],
    "stage_kinds": ["theme", "month", "year_end"],
    "not_modelled": ["expected outcomes per age", "the pilot curriculum of 2026"],
}


def seed(apps, schema_editor):
    """Global table, so no school_scope."""
    apps.get_model("schools", "AssessmentProfileVersion").objects.get_or_create(
        level_kind="preschool",
        effective_from=EFFECTIVE_FROM,
        defaults={"effective_to": None, "source": SOURCE, "rules": RULES},
    )


class Migration(migrations.Migration):
    """The seed's reverse is a no-op, as schools.0014."""

    dependencies = [("schools", "0019_guardian_may_collect")]

    operations = [migrations.RunPython(seed, migrations.RunPython.noop)]
