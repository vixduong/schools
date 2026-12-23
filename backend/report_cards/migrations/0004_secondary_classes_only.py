from django.db import migrations

# A report card is of a Lower or Upper Secondary class (docs/slices/2-slice-1.md). A trigger of its
# own, named to fire before `reportcard_rules`. No lock: a Level's kind, a Grade's Level and a
# class's Grade never change.
UP = """
CREATE FUNCTION reportcard_class_is_secondary() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM schools_schoolclass c
    JOIN schools_grade gr ON gr.school_id = c.school_id AND gr.id = c.grade_id
    JOIN schools_level l ON l.school_id = gr.school_id AND l.id = gr.level_id
   WHERE c.school_id = NEW.school_id AND c.id = NEW.school_class_id
     AND l.kind IN ('lower_secondary', 'upper_secondary');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a report card is for a Secondary class' USING ERRCODE = '23514',
      CONSTRAINT = 'reportcard_class_is_secondary';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER reportcard_class_is_secondary BEFORE INSERT ON report_cards_reportcard
  FOR EACH ROW EXECUTE FUNCTION reportcard_class_is_secondary();
"""
DOWN = """
DROP TRIGGER reportcard_class_is_secondary ON report_cards_reportcard;
DROP FUNCTION reportcard_class_is_secondary();
"""


class Migration(migrations.Migration):
    dependencies = [("report_cards", "0003_signing")]

    operations = [migrations.RunSQL(UP, DOWN)]
