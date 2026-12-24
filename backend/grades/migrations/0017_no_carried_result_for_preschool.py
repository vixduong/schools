from importlib import import_module

from django.db import migrations

# `carriedresult_fits_level` compared "Primary or not" with "a Primary kind or not", so a child in a
# Preschool class took a secondary result (docs/slices/6-slice-1.md). A Preschool class now fits no
# kind. Down puts back the function of 0014 as written there.
FIXES = import_module("grades.migrations.0014_primary_review_fixes")
as_written = import_module("grades.migrations.0008_semester_lock_review_fixes").as_written

DOWN = as_written(
    FIXES.CARRIED_UP.replace("CREATE OR REPLACE", "CREATE"), "carriedresult_fits_level"
)
UP = DOWN.replace("bool_or((l.kind", "bool_or(l.kind <> 'preschool' AND (l.kind")
assert UP != DOWN


class Migration(migrations.Migration):
    dependencies = [
        ("grades", "0016_primary_award"),
        ("schools", "0018_preschool_age_groups"),
    ]

    operations = [migrations.RunSQL(UP, DOWN)]
