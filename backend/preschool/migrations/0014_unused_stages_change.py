from importlib import import_module

from django.conf import settings
from django.db import migrations

APP_ROLE = settings.APP_DB_USER
assert APP_ROLE.isidentifier(), "unsafe identifier"

# A stage made by mistake: its name and days change, or it goes, until an assessment is written in
# it or it is released, once and for all: a family may have read it. An assessment holds the class
# FOR SHARE, so one being written is seen here. Whoever reads a stage's days to write by them holds
# the class first, as the API does.
CHANGE_UP = f"""
CREATE FUNCTION stage_change_refusal(p_school bigint, p_stage bigint) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM schools_schoolclass c
    WHERE c.school_id = p_school AND c.id = (SELECT s.school_class_id FROM preschool_stage s
      WHERE s.school_id = p_school AND s.id = p_stage) FOR NO KEY UPDATE;
  IF EXISTS (SELECT 1 FROM preschool_stageassessment a
        WHERE a.school_id = p_school AND a.stage_id = p_stage)
     OR EXISTS (SELECT 1 FROM preschool_stagerelease r
        WHERE r.school_id = p_school AND r.stage_id = p_stage) THEN
    RETURN 'stage_not_used_yet';
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION stage_change_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM preschool_refuse(stage_change_refusal(OLD.school_id, OLD.id));
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER stage_change_rules BEFORE UPDATE OR DELETE ON preschool_stage
  FOR EACH ROW EXECUTE FUNCTION stage_change_rules();
DROP TRIGGER stage_rules ON preschool_stage;
CREATE TRIGGER stage_rules BEFORE INSERT OR UPDATE ON preschool_stage
  FOR EACH ROW EXECUTE FUNCTION stage_rules();

DROP TRIGGER audit_row_change ON preschool_stage;
CREATE TRIGGER audit_row_change AFTER INSERT OR UPDATE OR DELETE ON preschool_stage
  FOR EACH ROW EXECUTE FUNCTION audit_row_change('name');
GRANT UPDATE (name, from_on, to_on), DELETE ON preschool_stage TO {APP_ROLE};
"""
CHANGE_DOWN = f"""
REVOKE UPDATE (name, from_on, to_on), DELETE ON preschool_stage FROM {APP_ROLE};
DROP TRIGGER audit_row_change ON preschool_stage;
CREATE TRIGGER audit_row_change AFTER INSERT ON preschool_stage
  FOR EACH ROW EXECUTE FUNCTION audit_row_change('name');

DROP TRIGGER stage_rules ON preschool_stage;
CREATE TRIGGER stage_rules BEFORE INSERT ON preschool_stage
  FOR EACH ROW EXECUTE FUNCTION stage_rules();
DROP TRIGGER stage_change_rules ON preschool_stage;
DROP FUNCTION stage_change_rules();
DROP FUNCTION stage_change_refusal(bigint, bigint);
"""

# A School year cannot shrink past its stages (as with enrollments, schools.0003).
YEAR_UP = """
CREATE FUNCTION school_year_keeps_its_stages() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM preschool_stage s
              JOIN schools_schoolclass c ON c.school_id = s.school_id AND c.id = s.school_class_id
              WHERE c.school_year_id = NEW.id AND c.school_id = NEW.school_id
                AND (s.from_on < NEW.starts_on OR s.to_on > NEW.ends_on)) THEN
    RAISE EXCEPTION 'school year would leave a stage outside it' USING ERRCODE = '23514',
      CONSTRAINT = 'school_year_keeps_its_stages';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER school_year_keeps_its_stages BEFORE UPDATE OF starts_on, ends_on
  ON schools_schoolyear
  FOR EACH ROW EXECUTE FUNCTION school_year_keeps_its_stages();
"""
YEAR_DOWN = """
DROP TRIGGER school_year_keeps_its_stages ON schools_schoolyear;
DROP FUNCTION school_year_keeps_its_stages();
"""

# Undone first: down stops here while an age group exists.
BEFORE_GOING_BACK = import_module("preschool.migrations.0002_going_back_keeps_the_marks").DOWN


class Migration(migrations.Migration):
    dependencies = [("preschool", "0013_observation_rules")]

    operations = [
        migrations.RunSQL(CHANGE_UP, CHANGE_DOWN),
        migrations.RunSQL(YEAR_UP, YEAR_DOWN),
        migrations.RunSQL(migrations.RunSQL.noop, BEFORE_GOING_BACK),
    ]
