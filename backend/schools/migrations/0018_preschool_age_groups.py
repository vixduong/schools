from importlib import import_module

from django.db import migrations, models
from django.db.models import Q

# The age groups of a Preschool Level are its Grades, numbered 101 to 106
# (docs/slices/6-slice-1.md). The check keeps its name: the API answers it. Down puts back the
# function of 0002 as written there; it goes back only while no age group exists (the check).
SHARE = import_module("schools.migrations.0002_school_class_year_key_and_share_locks")
as_written = import_module("grades.migrations.0008_semester_lock_review_fixes").as_written

LEVEL_DOWN = as_written(
    SHARE.SHARE_UP.replace("CREATE OR REPLACE", "CREATE"), "grade_number_fits_level"
)
LEVEL_UP = LEVEL_DOWN.replace(
    "ELSE false END", "WHEN 'preschool' THEN NEW.number BETWEEN 101 AND 106 END"
)
assert LEVEL_UP != LEVEL_DOWN

# What a Preschool class never has. `refuse_preschool` is shared: timetable/0008 asks it too.
LOAD_UP = """
CREATE FUNCTION refuse_preschool(p_school bigint, p_grade bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  kind text;
BEGIN
  SELECT l.kind INTO kind FROM schools_grade gr
    JOIN schools_level l ON l.school_id = gr.school_id AND l.id = gr.level_id
    WHERE gr.school_id = p_school AND gr.id = p_grade
    FOR SHARE;
  IF kind = 'preschool' THEN
    RAISE EXCEPTION 'a Preschool class has none of these' USING ERRCODE = '23514',
      CONSTRAINT = 'not_for_preschool';
  END IF;
END $$;

CREATE FUNCTION subjectload_not_for_preschool() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM refuse_preschool(NEW.school_id, NEW.grade_id);
  RETURN NEW;
END $$;
CREATE TRIGGER subjectload_not_for_preschool BEFORE INSERT OR UPDATE OF grade_id
  ON schools_subjectload
  FOR EACH ROW EXECUTE FUNCTION subjectload_not_for_preschool();
"""
LOAD_DOWN = """
DROP TRIGGER subjectload_not_for_preschool ON schools_subjectload;
DROP FUNCTION subjectload_not_for_preschool();
DROP FUNCTION refuse_preschool(bigint, bigint);
"""


class Migration(migrations.Migration):
    dependencies = [("schools", "0017_primary_profile_ratings")]

    operations = [
        migrations.RemoveConstraint(model_name="grade", name="grade_number_in_1_to_12"),
        migrations.AddConstraint(
            model_name="grade",
            constraint=models.CheckConstraint(
                condition=Q(number__gte=1, number__lte=12) | Q(number__gte=101, number__lte=106),
                name="grade_number_in_1_to_12",
            ),
        ),
        migrations.RunSQL(LEVEL_UP, LEVEL_DOWN),
        migrations.RunSQL(LOAD_UP, LOAD_DOWN),
    ]
