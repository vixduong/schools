from importlib import import_module

from django.db import migrations

# Review fixes of conduct rating (docs/slices/1b-slice-3.md). Down puts back the functions and the
# audit trigger of 0009 as written there: that file is never edited.
CONDUCT = import_module("grades.migrations.0009_conduct_rating")
as_written = import_module("grades.migrations.0008_semester_lock_review_fixes").as_written

# One rule for both: the class that decides is the student's on `day`, the last day of the term
# that decides, or today while it runs. That term is the rated one; for a carried row, the one of
# the latest arrival, whatever class the student arrived in. The class row is taken first.
RULES_UP = """
CREATE OR REPLACE FUNCTION conductrating_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  today date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  asked schools_term%ROWTYPE;
  decides bigint;
  day date;
BEGIN
  PERFORM 1 FROM schools_schoolclass c
    JOIN schools_grade gr ON gr.school_id = c.school_id AND gr.id = c.grade_id
    JOIN schools_level l ON l.school_id = gr.school_id AND l.id = gr.level_id
    WHERE c.school_id = NEW.school_id AND c.id = NEW.school_class_id
      AND l.kind IN ('lower_secondary', 'upper_secondary')
    FOR SHARE OF c, gr, l;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'conduct is rated in a Lower or Upper Secondary class'
      USING ERRCODE = '23514', CONSTRAINT = 'conductrating_secondary_level';
  END IF;
  SELECT * INTO asked FROM schools_term t
    WHERE t.school_id = NEW.school_id AND t.id = NEW.term_id FOR SHARE;
  IF NOT NEW.carried THEN
    IF asked.starts_on <= today THEN
      decides := asked.id;
      day := least(today, asked.ends_on);
    END IF;
  ELSIF NOT EXISTS (
      SELECT 1 FROM schools_enrollment e
       WHERE e.school_id = NEW.school_id AND e.student_id = NEW.student_id
         AND e.valid_from <= asked.ends_on
         AND (e.valid_to IS NULL OR e.valid_to >= asked.starts_on)) THEN
    -- the term of the arrival: the one it falls in, or the next one for an arrival between two
    SELECT u.id, least(today, u.ends_on) INTO decides, day FROM schools_enrollment e
      JOIN schools_term u ON u.school_id = e.school_id
       AND u.school_year_id = asked.school_year_id AND u.starts_on > asked.ends_on
       AND u.ends_on >= e.valid_from
     WHERE e.school_id = NEW.school_id AND e.student_id = NEW.student_id
       AND e.reason_started = 'transfer_in' AND e.valid_from > asked.ends_on
     ORDER BY e.valid_from DESC, e.id DESC, u.starts_on LIMIT 1
     FOR SHARE OF e, u;
  END IF;
  -- no deciding term leaves `day` NULL: nothing is found
  PERFORM 1 FROM schools_enrollment e
    WHERE e.school_id = NEW.school_id AND e.school_class_id = NEW.school_class_id
      AND e.student_id = NEW.student_id AND e.valid_from <= day
      AND (e.valid_to IS NULL OR e.valid_to >= day)
    FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the student is not rated in this class for this term'
      USING ERRCODE = '23514', CONSTRAINT = 'conductrating_student_in_class';
  END IF;
  IF semester_hold(NEW.school_id, NEW.school_class_id, decides) THEN
    RAISE EXCEPTION 'the semester is locked' USING ERRCODE = '23514',
      CONSTRAINT = 'conductrating_semester_open';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION conductexception_after_failed_year() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  today date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  final schools_term%ROWTYPE;
BEGIN
  PERFORM 1 FROM schools_schoolclass c
    WHERE c.school_id = NEW.school_id AND c.id = NEW.school_class_id
    FOR SHARE;
  SELECT * INTO final FROM schools_term t
    WHERE t.school_id = NEW.school_id AND t.school_year_id = NEW.school_year_id
    ORDER BY t.starts_on DESC LIMIT 1 FOR SHARE;
  PERFORM 1 FROM schools_enrollment e
    WHERE e.school_id = NEW.school_id AND e.school_class_id = NEW.school_class_id
      AND e.student_id = NEW.student_id AND final.starts_on <= today
      AND e.valid_from <= least(today, final.ends_on)
      AND (e.valid_to IS NULL OR e.valid_to >= least(today, final.ends_on))
    FOR SHARE;
  IF NOT FOUND
     OR NOT semester_is_locked(NEW.school_id, NEW.school_class_id, final.id)
     OR NOT coalesce((
          SELECT r.level = 'fail' FROM grades_conductrating r
           WHERE r.school_id = NEW.school_id AND r.student_id = NEW.student_id
             AND r.term_id = final.id
           ORDER BY r.id DESC LIMIT 1), false) THEN
    RAISE EXCEPTION 'an exception follows a failed year, once its last term is locked'
      USING ERRCODE = '23514', CONSTRAINT = 'conductexception_after_failed_year';
  END IF;
  RETURN NEW;
END $$;
"""
RULES_DOWN = "\n".join(
    as_written(CONDUCT.RULES_UP, name)
    for name in ("conductrating_rules", "conductexception_after_failed_year")
)

# That a student has an exception says they failed the year: not even who is logged, only the row.
AUDIT = """
DROP TRIGGER audit_row_change ON grades_conductexception;
CREATE TRIGGER audit_row_change AFTER INSERT ON grades_conductexception
  FOR EACH ROW EXECUTE FUNCTION audit_row_change({});
"""


class Migration(migrations.Migration):
    dependencies = [("grades", "0009_conduct_rating")]

    operations = [
        migrations.RunSQL(RULES_UP, RULES_DOWN),
        migrations.RunSQL(
            AUDIT.format("'level', 'reason', 'student_id'"), AUDIT.format("'level', 'reason'")
        ),
    ]
