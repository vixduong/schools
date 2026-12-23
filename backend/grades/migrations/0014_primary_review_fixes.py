from importlib import import_module

from django.db import migrations

# Review fixes of the Primary gradebook (docs/slices/2-slice-1.md). Down puts back the functions of
# 0002 and 0013 as written there: neither file is ever edited.
#
# `gradebook_secondary_level` is unchanged but for one refusal after it: a Primary book is of a
# subject with a Primary code, held FOR SHARE so an opening and an edit of the code take turns.
# `gradebookcolumn_fits_level` (0013) is unchanged: its FOR SHARE of the subject is a safety net,
# the gradebook of the column already holds it here or froze the code.
#
# `subject_assessment_frozen_by_gradebooks`: a Primary book does not read the form.
#
# `carriedresult_fits_level`: a student moved between Levels inside a term has books of both, so a
# kind of any class they were in during the term is taken. A student with no arrival is still left to
# `carriedresult_student_arrived_in_term`.
FREEZE = import_module("grades.migrations.0002_freeze_subject_form_and_order_entries")
PRIMARY = import_module("grades.migrations.0013_primary_gradebooks")
as_written = import_module("grades.migrations.0008_semester_lock_review_fixes").as_written

OPENING_UP = """
CREATE OR REPLACE FUNCTION gradebook_secondary_level() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM schools_schoolclass c
    JOIN schools_grade gr ON gr.school_id = c.school_id AND gr.id = c.grade_id
    JOIN schools_level l ON l.school_id = gr.school_id AND l.id = gr.level_id
    JOIN schools_assessmentprofileversion v
      ON v.id = NEW.profile_version_id AND v.level_kind = l.kind
    WHERE c.school_id = NEW.school_id AND c.id = NEW.school_class_id
      AND l.kind IN ('primary', 'lower_secondary', 'upper_secondary')
    FOR SHARE OF c, gr, l;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a gradebook is for a Primary or Secondary class, under its Level''s profile'
      USING ERRCODE = '23514', CONSTRAINT = 'gradebook_secondary_level';
  END IF;
  IF EXISTS (SELECT 1 FROM schools_assessmentprofileversion v
              WHERE v.id = NEW.profile_version_id AND v.level_kind = 'primary') THEN
    PERFORM 1 FROM schools_subject s
      WHERE s.school_id = NEW.school_id AND s.id = NEW.subject_id AND s.primary_code IS NOT NULL
      FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'a Primary gradebook is of a subject with a Primary code'
        USING ERRCODE = '23514', CONSTRAINT = 'gradebook_primary_code';
    END IF;
  END IF;
  RETURN NEW;
END $$;
"""
# 0013 replaced the function, so it has no "CREATE FUNCTION" for `as_written` to find.
OPENING_DOWN = as_written(
    PRIMARY.COLUMNS_UP.replace("CREATE OR REPLACE", "CREATE"), "gradebook_secondary_level"
)

FREEZE_UP = """
CREATE OR REPLACE FUNCTION subject_assessment_frozen_by_gradebooks()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.assessment IS DISTINCT FROM OLD.assessment AND EXISTS (
       SELECT 1 FROM grades_gradebook g
         JOIN schools_assessmentprofileversion v
           ON v.id = g.profile_version_id AND v.level_kind <> 'primary'
        WHERE g.school_id = NEW.school_id AND g.subject_id = NEW.id) THEN
    RAISE EXCEPTION 'a gradebook already uses this subject' USING ERRCODE = '23514',
      CONSTRAINT = 'subject_assessment_frozen_by_gradebooks';
  END IF;
  RETURN NEW;
END $$;
"""
FREEZE_DOWN = as_written(FREEZE.FREEZE_UP, "subject_assessment_frozen_by_gradebooks")

CARRIED_UP = """
CREATE OR REPLACE FUNCTION carriedresult_fits_level() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  fits boolean;
BEGIN
  SELECT bool_or((l.kind = 'primary')
             = (NEW.kind IN ('mid_level', 'mid_test', 'end_level', 'end_test')))
    INTO fits
    FROM schools_enrollment en
    JOIN schools_term t ON t.school_id = en.school_id AND t.id = NEW.term_id
    JOIN schools_schoolclass c ON c.school_id = en.school_id AND c.id = en.school_class_id
    JOIN schools_grade gr ON gr.school_id = c.school_id AND gr.id = c.grade_id
    JOIN schools_level l ON l.school_id = gr.school_id AND l.id = gr.level_id
   WHERE en.school_id = NEW.school_id AND en.student_id = NEW.student_id
     AND en.valid_from <= t.ends_on AND (en.valid_to IS NULL OR en.valid_to >= t.starts_on);
  IF NOT fits AND EXISTS (
      SELECT 1 FROM schools_enrollment en
        JOIN schools_term t ON t.school_id = en.school_id AND t.id = NEW.term_id
       WHERE en.school_id = NEW.school_id AND en.student_id = NEW.student_id
         AND en.reason_started = 'transfer_in'
         AND en.valid_from BETWEEN t.starts_on AND t.ends_on) THEN
    RAISE EXCEPTION 'the student''s Level has no such result' USING ERRCODE = '23514',
      CONSTRAINT = 'carriedresult_fits_level';
  END IF;
  RETURN NEW;
END $$;
"""
CARRIED_DOWN = as_written(PRIMARY.CARRIED_UP, "carriedresult_fits_level")


class Migration(migrations.Migration):
    dependencies = [
        ("grades", "0013_primary_gradebooks"),
        ("schools", "0015_primary_code_other"),
    ]

    operations = [
        migrations.RunSQL(OPENING_UP, OPENING_DOWN),
        migrations.RunSQL(FREEZE_UP, FREEZE_DOWN),
        migrations.RunSQL(CARRIED_UP, CARRIED_DOWN),
    ]
