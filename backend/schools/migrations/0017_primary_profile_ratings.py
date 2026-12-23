from django.db import migrations

# The annual rating, completion and official awards of Circular 27/2020 (Art. 9.2.a, 11 and 13,
# docs/slices/2-slice-3.md), added in place to the Primary versions, as schools.0016. `apply` and
# `revert` are idempotent.
RATINGS = {
    "annual_ratings": [  # best first
        {
            "code": "excellent",
            "name": "Hoàn thành xuất sắc",
            "subjects": ["well_done"],
            "traits": ["good"],
            "tests_at_least": 9,
        },
        {
            "code": "well_done",
            "name": "Hoàn thành tốt",
            "subjects": ["well_done"],
            "traits": ["good"],
            "tests_at_least": 7,
        },
        {
            "code": "done",
            "name": "Hoàn thành",
            "subjects": ["well_done", "done"],
            "traits": ["good", "met"],
            "tests_at_least": 5,
        },
        {"code": "not_done", "name": "Chưa hoàn thành", "otherwise": True},
    ],
    "completion_min": "done",
    "awards": [
        {"code": "excellent", "name": "Học sinh Xuất sắc", "rating": "excellent"},
        {
            "code": "outstanding",
            "name": "Học sinh Tiêu biểu hoàn thành tốt trong học tập và rèn luyện",
            "rating": "well_done",
            "entered": True,  # recognised by the class, entered by the homeroom teacher (P5)
        },
    ],
}


def apply(apps, schema_editor):
    """Global table, so no school_scope."""
    version = apps.get_model("schools", "AssessmentProfileVersion")
    for row in version.objects.filter(level_kind="primary"):
        if "annual_ratings" not in row.rules:
            row.rules = {**row.rules, **RATINGS}
            row.save(update_fields=["rules"])


def revert(apps, schema_editor):
    version = apps.get_model("schools", "AssessmentProfileVersion")
    for row in version.objects.filter(level_kind="primary"):
        if "annual_ratings" in row.rules:
            row.rules = {k: v for k, v in row.rules.items() if k not in RATINGS}
            row.save(update_fields=["rules"])


class Migration(migrations.Migration):
    dependencies = [("schools", "0016_primary_profile_traits")]

    operations = [migrations.RunPython(apply, revert)]
