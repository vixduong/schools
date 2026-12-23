from django.db import migrations

# The conduct rating of Circular 22/2021 (Art. 8, docs/slices/1b-slice-3.md), added in place to the
# Lower and Upper Secondary versions, as schools.0007. `apply` and `revert` are idempotent.
KINDS = ("lower_secondary", "upper_secondary")
LEVELS = ["good", "fair", "pass", "fail"]  # Tốt, Khá, Đạt, Chưa đạt
CONDUCT = {
    "levels": LEVELS,
    "year": {  # semester 2 -> semester 1 -> year
        "good": {"good": "good", "fair": "good", "pass": "fair", "fail": "fair"},
        "fair": {"good": "fair", "fair": "fair", "pass": "fair", "fail": "pass"},
        "pass": {"good": "fair", "fair": "pass", "pass": "pass", "fail": "pass"},
        "fail": dict.fromkeys(LEVELS, "fail"),
    },
}


def apply(apps, schema_editor):
    """Global table, so no school_scope."""
    version = apps.get_model("schools", "AssessmentProfileVersion")
    for row in version.objects.filter(level_kind__in=KINDS):
        if "conduct" not in row.rules:
            row.rules = {**row.rules, "conduct": CONDUCT}
            row.save(update_fields=["rules"])


def revert(apps, schema_editor):
    version = apps.get_model("schools", "AssessmentProfileVersion")
    for row in version.objects.filter(level_kind__in=KINDS):
        if "conduct" in row.rules:
            row.rules = {k: v for k, v in row.rules.items() if k != "conduct"}
            row.save(update_fields=["rules"])


class Migration(migrations.Migration):
    dependencies = [("schools", "0011_term_no_overlap")]

    operations = [migrations.RunPython(apply, revert)]
