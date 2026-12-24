from importlib import import_module

from django.db import migrations

# The rules of notes, stages and their assessments (docs/slices/6-slice-4.md), reported like
# constraints (23514), as 0004_daily_log_rules. The API asks observation_refusal and
# stage_assessment_refusal before it writes a text: the database logs a statement it refuses.
#
# Lock order: year, class, student, enrollment, the School's setting. An assessment holds the class
# FOR SHARE and a release takes it FOR NO KEY UPDATE, so one being written is in the release or is
# refused. Each check is a statement of its own after the lock, so it sees what was committed.
PROFILE_UP = """
-- What the class is observed by; no row for a class that is scored.
CREATE FUNCTION observation_profile(p_school bigint, p_class bigint) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT v.rules FROM schools_schoolclass c
    JOIN schools_schoolyear y ON y.school_id = c.school_id AND y.id = c.school_year_id
    JOIN schools_grade gr ON gr.school_id = c.school_id AND gr.id = c.grade_id
    JOIN schools_level l ON l.school_id = gr.school_id AND l.id = gr.level_id
    JOIN schools_assessmentprofileversion v ON v.level_kind = l.kind
      AND v.effective_from <= y.starts_on
      AND (v.effective_to IS NULL OR v.effective_to >= y.starts_on)
    WHERE c.school_id = p_school AND c.id = p_class AND v.rules ->> 'form' = 'observation'
$$;

-- One or more of the profile's domains, each once.
CREATE FUNCTION observation_domains_fit(p_school bigint, p_class bigint, p_domains text[])
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT cardinality(p_domains) > 0
    AND cardinality(p_domains) = (SELECT count(DISTINCT d) FROM unnest(p_domains) d)
    AND p_domains <@ ARRAY(SELECT d ->> 'code'
      FROM jsonb_array_elements(observation_profile(p_school, p_class) -> 'domains') d)
$$;
"""
PROFILE_DOWN = """
DROP FUNCTION observation_domains_fit(bigint, bigint, text[]);
DROP FUNCTION observation_profile(bigint, bigint);
"""

NOTE_UP = """
CREATE FUNCTION observation_refusal(p_school bigint, p_student bigint, p_on date, p_domains text[])
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  refused text := coalesce(preschool_day_refusal(p_on),
                           preschool_child_refusal(p_school, p_student, NULL, p_on));
BEGIN
  IF refused IS NULL AND NOT EXISTS (SELECT 1 FROM schools_enrollment e
      WHERE e.school_id = p_school AND e.student_id = p_student
        AND e.valid_from <= p_on AND (e.valid_to IS NULL OR e.valid_to >= p_on)
        AND observation_domains_fit(p_school, e.school_class_id, p_domains)) THEN
    refused := 'domains_of_the_profile';
  END IF;
  RETURN 'observation_' || refused;
END $$;

CREATE FUNCTION observation_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.by_id IS DISTINCT FROM
      NULLIF(current_setting('app.membership_id', true), '')::bigint THEN
    PERFORM preschool_refuse('observation_by_its_writer');
  END IF;
  PERFORM preschool_refuse(
    observation_refusal(NEW.school_id, NEW.student_id, NEW."on", NEW.domains::text[]));
  RETURN NEW;
END $$;
CREATE TRIGGER observation_rules BEFORE INSERT OR UPDATE ON preschool_observation
  FOR EACH ROW EXECUTE FUNCTION observation_rules();
"""
NOTE_DOWN = """
DROP TRIGGER observation_rules ON preschool_observation;
DROP FUNCTION observation_rules();
DROP FUNCTION observation_refusal(bigint, bigint, date, text[]);
"""

STAGE_UP = """
CREATE FUNCTION stage_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM preschool_refuse('stage_' || coalesce(
    preschool_class_refusal(NEW.school_id, NEW.school_class_id, NEW.from_on),
    preschool_class_refusal(NEW.school_id, NEW.school_class_id, NEW.to_on),
    CASE WHEN (observation_profile(NEW.school_id, NEW.school_class_id) -> 'stage_kinds')
      ? NEW.kind THEN NULL ELSE 'kind_of_the_profile' END));
  RETURN NEW;
END $$;
CREATE TRIGGER stage_rules BEFORE INSERT ON preschool_stage
  FOR EACH ROW EXECUTE FUNCTION stage_rules();

CREATE FUNCTION stage_is_released(p_school bigint, p_stage bigint) RETURNS boolean
LANGUAGE sql AS $$
  SELECT coalesce((SELECT r.action = 'release' FROM preschool_stagerelease r
    WHERE r.school_id = p_school AND r.stage_id = p_stage ORDER BY r.id DESC LIMIT 1), false)
$$;

-- Turning them off waits for a mark being written.
CREATE FUNCTION preschool_uses_marks(p_school bigint) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM preschool_preschoolsetting s
    WHERE s.school_id = p_school AND s.uses_marks FOR SHARE;
  RETURN FOUND;
END $$;
"""
STAGE_DOWN = """
DROP FUNCTION preschool_uses_marks(bigint);
DROP FUNCTION stage_is_released(bigint, bigint);
DROP TRIGGER stage_rules ON preschool_stage;
DROP FUNCTION stage_rules();
"""

# The child was in the class on some day of the stage that has come. A mark changes only while the
# School uses them: turned off, it stays as it was whatever becomes of the text.
ASSESSMENT_UP = """
CREATE FUNCTION stage_assessment_refusal(p_school bigint, p_stage bigint, p_student bigint,
                                         p_domain text, p_mark_changes boolean)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  stage preschool_stage%ROWTYPE;
  refused text;
BEGIN
  SELECT * INTO stage FROM preschool_stage s WHERE s.school_id = p_school AND s.id = p_stage;
  PERFORM 1 FROM schools_schoolclass c
    WHERE c.school_id = p_school AND c.id = stage.school_class_id FOR SHARE;
  IF stage_is_released(p_school, p_stage) THEN RETURN 'stageassessment_not_while_released'; END IF;
  PERFORM 1 FROM schools_student s
    WHERE s.school_id = p_school AND s.id = p_student FOR SHARE;
  PERFORM 1 FROM schools_enrollment e
    WHERE e.school_id = p_school AND e.student_id = p_student
      AND e.school_class_id = stage.school_class_id
      AND e.valid_from <= least(stage.to_on, pickup_today())
      AND (e.valid_to IS NULL OR e.valid_to >= stage.from_on)
      AND stage.from_on <= pickup_today()
    ORDER BY e.id FOR SHARE;
  IF NOT FOUND THEN
    refused := 'student_in_class';
  ELSIF NOT observation_domains_fit(p_school, stage.school_class_id, ARRAY[p_domain]) THEN
    refused := 'domain_of_the_profile';
  ELSIF p_mark_changes AND NOT preschool_uses_marks(p_school) THEN
    refused := 'marks_are_used';
  END IF;
  RETURN 'stageassessment_' || refused;
END $$;

CREATE FUNCTION stageassessment_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM preschool_refuse(stage_assessment_refusal(
    NEW.school_id, NEW.stage_id, NEW.student_id, NEW.domain,
    NEW.mark IS DISTINCT FROM CASE WHEN TG_OP = 'UPDATE' THEN OLD.mark END));
  RETURN NEW;
END $$;
CREATE TRIGGER stageassessment_rules BEFORE INSERT OR UPDATE ON preschool_stageassessment
  FOR EACH ROW EXECUTE FUNCTION stageassessment_rules();

CREATE FUNCTION stagerelease_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  stage preschool_stage%ROWTYPE;
BEGIN
  SELECT * INTO stage FROM preschool_stage s
    WHERE s.school_id = NEW.school_id AND s.id = NEW.stage_id;
  PERFORM 1 FROM schools_schoolclass c
    WHERE c.school_id = NEW.school_id AND c.id = stage.school_class_id FOR NO KEY UPDATE;
  PERFORM preschool_refuse('stagerelease_' || CASE
    WHEN (NEW.action = 'release') = stage_is_released(NEW.school_id, NEW.stage_id) THEN 'in_turn'
    WHEN NEW.action = 'release' AND stage.to_on > pickup_today() THEN 'from_its_last_day' END);
  NEW.with_marks := NEW.action = 'release' AND preschool_uses_marks(NEW.school_id);
  RETURN NEW;
END $$;
CREATE TRIGGER stagerelease_rules BEFORE INSERT ON preschool_stagerelease
  FOR EACH ROW EXECUTE FUNCTION stagerelease_rules();
"""
ASSESSMENT_DOWN = """
DROP TRIGGER stagerelease_rules ON preschool_stagerelease;
DROP FUNCTION stagerelease_rules();
DROP TRIGGER stageassessment_rules ON preschool_stageassessment;
DROP FUNCTION stageassessment_rules();
DROP FUNCTION stage_assessment_refusal(bigint, bigint, bigint, text, boolean);
"""

# Undone first: down stops here while an age group exists, before a note is dropped.
BEFORE_GOING_BACK = import_module("preschool.migrations.0002_going_back_keeps_the_marks").DOWN


class Migration(migrations.Migration):
    dependencies = [("preschool", "0012_observation")]

    operations = [
        migrations.RunSQL(PROFILE_UP, PROFILE_DOWN),
        migrations.RunSQL(NOTE_UP, NOTE_DOWN),
        migrations.RunSQL(STAGE_UP, STAGE_DOWN),
        migrations.RunSQL(ASSESSMENT_UP, ASSESSMENT_DOWN),
        migrations.RunSQL(migrations.RunSQL.noop, BEFORE_GOING_BACK),
    ]
