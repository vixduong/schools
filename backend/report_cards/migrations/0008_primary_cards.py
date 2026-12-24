from importlib import import_module

from django.db import migrations

# Report cards of a Primary class (docs/slices/2-slice-4.md). Down puts back the function of 0004 as
# written there: that file is never edited.
SECONDARY = import_module("report_cards.migrations.0004_secondary_classes_only")
as_written = import_module("grades.migrations.0008_semester_lock_review_fixes").as_written

# The rule keeps its name: `primary` is the form of a Primary class's card and of no other, a
# Secondary one has none, and a Preschool class has no card.
FORM_UP = """
CREATE OR REPLACE FUNCTION reportcard_class_is_secondary() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  kind text;
BEGIN
  SELECT l.kind INTO kind FROM schools_schoolclass c
    JOIN schools_grade gr ON gr.school_id = c.school_id AND gr.id = c.grade_id
    JOIN schools_level l ON l.school_id = gr.school_id AND l.id = gr.level_id
   WHERE c.school_id = NEW.school_id AND c.id = NEW.school_class_id
     AND l.kind IN ('primary', 'lower_secondary', 'upper_secondary');
  -- IS DISTINCT FROM: a Secondary snapshot has no form
  IF kind IS NULL OR (NEW.snapshot ->> 'form')
      IS DISTINCT FROM (CASE WHEN kind = 'primary' THEN 'primary' END) THEN
    RAISE EXCEPTION 'the report card is not of the form of its class' USING ERRCODE = '23514',
      CONSTRAINT = 'reportcard_class_is_secondary';
  END IF;
  RETURN NEW;
END $$;
"""
FORM_DOWN = as_written(SECONDARY.UP, "reportcard_class_is_secondary")

# As `reportcard_holds_conduct` (0001): the award on a card that is not revoked stays as it is.
AWARD_UP = """
CREATE FUNCTION reportcard_holds_award() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM schools_schoolclass c
    WHERE c.school_id = NEW.school_id AND c.id = NEW.school_class_id
    FOR SHARE;
  IF EXISTS (
      SELECT 1 FROM report_cards_reportcard c
       WHERE c.school_id = NEW.school_id AND c.student_id = NEW.student_id
         AND c.school_year_id = NEW.school_year_id AND c.status <> 'revoked') THEN
    RAISE EXCEPTION 'the student has a report card of the year that is not revoked'
      USING ERRCODE = '23514', CONSTRAINT = 'primaryaward_report_card_open';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER primaryaward_report_card_open BEFORE INSERT ON grades_primaryaward
  FOR EACH ROW EXECUTE FUNCTION reportcard_holds_award();
"""
AWARD_DOWN = """
DROP TRIGGER primaryaward_report_card_open ON grades_primaryaward;
DROP FUNCTION reportcard_holds_award();
"""


class Migration(migrations.Migration):
    dependencies = [
        ("grades", "0016_primary_award"),
        ("report_cards", "0007_signer_name"),
    ]

    operations = [
        migrations.RunSQL(FORM_UP, FORM_DOWN),
        migrations.RunSQL(AWARD_UP, AWARD_DOWN),
    ]
