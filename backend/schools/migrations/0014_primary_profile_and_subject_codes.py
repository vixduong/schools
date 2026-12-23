import datetime

from django.db import migrations, models

# Circular 27/2020/TT-BGDĐT as amended by 89/2026, Primary (docs/slices/2-slice-1.md). Read from
# docs/research/assessment-regulations.md ("Primary"), which was OCR'd: re-check every value
# against the PDF before production. 2024-2025 is the first school year with every Grade under the
# circular; the day is assumed, as schools.0007.
SOURCE = "Circular 27/2020/TT-BGDĐT, amended by 89/2026"
EFFECTIVE_FROM = datetime.date(2024, 9, 5)
RULES = {
    "schema": 1,
    "form": "primary",
    "verified": "ocr",
    "effective_from_assumed": True,
    "achievement_levels": [
        {"code": "well_done", "short": "T", "name": "Hoàn thành tốt"},
        {"code": "done", "short": "H", "name": "Hoàn thành"},
        {"code": "not_done", "short": "C", "name": "Chưa hoàn thành"},
    ],
    "test_scale": {"min": 1, "max": 10, "decimals": 0},
    "tests": {  # checkpoint -> Subject.primary_code -> the Grades with a test
        "mid_term": {"vietnamese": [4, 5], "maths": [4, 5]},
        "end_term": {
            "vietnamese": [1, 2, 3, 4, 5],
            "maths": [1, 2, 3, 4, 5],
            "foreign_language_1": [3, 4, 5],
            "history_geography": [4, 5],
            "science": [4, 5],
            "informatics_technology": [3, 4, 5],
        },
    },
    "not_modelled": ["disability plans (Miễn)", "test difficulty tags", "replacement tests"],
}
CODES = [
    ("vietnamese", "Vietnamese"),
    ("maths", "Maths"),
    ("foreign_language_1", "Foreign Language 1"),
    ("history_geography", "History Geography"),
    ("science", "Science"),
    ("informatics_technology", "Informatics Technology"),
    ("ethics", "Ethics"),
    ("nature_society", "Nature Society"),
    ("physical_education", "Physical Education"),
    ("music", "Music"),
    ("fine_arts", "Fine Arts"),
    ("experiential", "Experiential"),
    ("ethnic_language", "Ethnic Language"),
]


def seed(apps, schema_editor):
    """Global table, so no school_scope."""
    apps.get_model("schools", "AssessmentProfileVersion").objects.get_or_create(
        level_kind="primary",
        effective_from=EFFECTIVE_FROM,
        defaults={"effective_to": None, "source": SOURCE, "rules": RULES},
    )


class Migration(migrations.Migration):
    """The seed's reverse is a no-op, as schools.0004: a gradebook may name the version."""

    dependencies = [("schools", "0013_secondary_profile_ratings")]

    operations = [
        migrations.AddField(
            model_name="subject",
            name="primary_code",
            field=models.CharField(choices=CODES, max_length=30, null=True),
        ),
        migrations.AddConstraint(
            model_name="subject",
            constraint=models.CheckConstraint(
                condition=models.Q(
                    ("primary_code__isnull", True),
                    ("primary_code__in", [code for code, _ in CODES]),
                    _connector="OR",
                ),
                name="subject_primary_code_is_known",
            ),
        ),
        migrations.AddConstraint(
            model_name="subject",
            constraint=models.UniqueConstraint(
                models.F("school"),
                models.F("primary_code"),
                condition=models.Q(("is_active", True)),
                name="subject_active_primary_code_key",
            ),
        ),
        migrations.RunPython(seed, migrations.RunPython.noop),
    ]
