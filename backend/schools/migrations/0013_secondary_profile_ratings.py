from django.db import migrations

# The learning rating's lift, promotion and official awards of Circular 22/2021 (Art. 9.2, 9.3, 12
# and 15, docs/slices/1b-slice-4.md), added in place to the Lower and Upper Secondary versions, as
# schools.0012. `apply` and `revert` are idempotent.
KINDS = ("lower_secondary", "upper_secondary")
CODES = {"Tốt": "good", "Khá": "fair", "Đạt": "pass", "Chưa đạt": "fail"}
ADDED = {
    "learning_lift": {"references": ["good", "fair"], "min_drop": 2, "raise": 1},
    "promotion": {
        "learning_min": "pass",
        "conduct_min": "pass",
        "absent_sessions_max": 45,
        "absence_session": "half_day",  # or "day": to confirm with the pilot School (O6)
    },
    "awards": [  # best first, year only
        {
            "code": "excellent",
            "name": "Học sinh Xuất sắc",
            "learning": "good",
            "conduct": "good",
            "scored_at_least": {"subjects": 6, "score": 9.0},
        },
        {
            "code": "good",
            "name": "Học sinh Giỏi",
            "learning": "good",
            "conduct": "good",
            "scored_at_least": None,
        },
    ],
}


def with_ratings(rules):
    levels = [{**level, "code": CODES[level["name"]]} for level in rules["learning_ratings"]]
    return {**rules, **ADDED, "schema": 2, "learning_ratings": levels}


def without_ratings(rules):
    levels = [
        {k: v for k, v in level.items() if k != "code"} for level in rules["learning_ratings"]
    ]
    kept = {k: v for k, v in rules.items() if k not in ADDED}
    return {**kept, "schema": 1, "learning_ratings": levels}


def apply(apps, schema_editor):
    """Global table, so no school_scope."""
    version = apps.get_model("schools", "AssessmentProfileVersion")
    for row in version.objects.filter(level_kind__in=KINDS):
        if "learning_lift" not in row.rules:
            row.rules = with_ratings(row.rules)
            row.save(update_fields=["rules"])


def revert(apps, schema_editor):
    version = apps.get_model("schools", "AssessmentProfileVersion")
    for row in version.objects.filter(level_kind__in=KINDS):
        if "learning_lift" in row.rules:
            row.rules = without_ratings(row.rules)
            row.save(update_fields=["rules"])


class Migration(migrations.Migration):
    dependencies = [("schools", "0012_secondary_profile_conduct")]

    operations = [migrations.RunPython(apply, revert)]
