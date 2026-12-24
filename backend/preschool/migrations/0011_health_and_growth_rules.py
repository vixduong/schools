from importlib import import_module

from django.db import migrations

# The rules of health conditions and growth (docs/slices/6-slice-3.md), reported like constraints
# (23514), on the functions of 0004. As there, the API asks each `…_refusal` before it writes: the
# database logs a statement it refuses, and there it would quote a child's health.
#
# Lock order: year, class, student, enrollment, the condition a new one corrects, Membership,
# Guardian link. An ending and an acceptance take their own row, then the Membership they name.
CONDITION_UP = """
CREATE FUNCTION health_condition_refusal(p_school bigint, p_student bigint, p_by bigint,
                                         p_proposed boolean, p_from date, p_corrects bigint)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  today date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  refused text;
BEGIN
  IF p_from > today THEN
    refused := 'not_in_the_future';
  ELSE
    refused := preschool_child_refusal(p_school, p_student, NULL, today);
  END IF;
  IF refused IS NULL AND p_corrects IS NOT NULL THEN
    IF p_proposed THEN
      refused := 'proposal_corrects_none';
    ELSE
      PERFORM 1 FROM preschool_healthcondition c
        WHERE c.school_id = p_school AND c.id = p_corrects AND c.student_id = p_student
          AND c.ended_on IS NULL
        FOR NO KEY UPDATE;
      IF NOT FOUND THEN refused := 'corrects_one_in_force'; END IF;
    END IF;
  END IF;
  IF refused IS NULL AND p_proposed
      AND NOT preschool_guardian_is_linked(p_school, p_by, p_student, today) THEN
    refused := 'guardian_is_linked';
  END IF;
  RETURN 'healthcondition_' || refused;
END $$;

CREATE FUNCTION healthcondition_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM preschool_refuse(CASE
      WHEN NEW.ended_on IS NOT NULL OR NEW.ended_by_id IS NOT NULL
        THEN 'healthcondition_written_in_force'
      WHEN NEW.accepted_by_id <> NEW.by_id THEN 'healthcondition_accepted_by_its_writer'
      ELSE health_condition_refusal(NEW.school_id, NEW.student_id, NEW.by_id,
                                    NEW.accepted_by_id IS NULL, NEW.from_on, NEW.corrects_id) END);
    RETURN NEW;
  END IF;
  PERFORM preschool_refuse(CASE
    WHEN OLD.ended_on IS NOT NULL THEN 'healthcondition_ended_once'
    WHEN OLD.accepted_by_id IS NOT NULL AND NEW.accepted_by_id IS DISTINCT FROM OLD.accepted_by_id
      THEN 'healthcondition_accepted_once' END);
  IF NEW.ended_on IS NOT NULL THEN
    NEW.ended_on := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER healthcondition_rules BEFORE INSERT OR UPDATE ON preschool_healthcondition
  FOR EACH ROW EXECUTE FUNCTION healthcondition_rules();
"""
CONDITION_DOWN = """
DROP TRIGGER healthcondition_rules ON preschool_healthcondition;
DROP FUNCTION healthcondition_rules();
DROP FUNCTION health_condition_refusal(bigint, bigint, bigint, boolean, date, bigint);
"""

# A first measurement is written within 7 days; a wrong one is often found at the next measuring,
# so a correction asks only that the child was in class that day.
GROWTH_UP = """
CREATE FUNCTION growth_refusal(p_school bigint, p_student bigint, p_on date, p_corrects bigint)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  refused text := preschool_day_refusal(p_on);
BEGIN
  IF p_corrects IS NOT NULL AND refused = 'open_for_7_days' THEN refused := NULL; END IF;
  refused := coalesce(refused, preschool_child_refusal(p_school, p_student, NULL, p_on));
  IF refused IS NULL AND p_corrects IS NULL THEN
    IF EXISTS (SELECT 1 FROM preschool_growth g
        WHERE g.school_id = p_school AND g.student_id = p_student AND g."on" = p_on) THEN
      refused := 'once_per_student_day';
    END IF;
  ELSIF refused IS NULL THEN
    IF NOT EXISTS (SELECT 1 FROM preschool_growth g
        WHERE g.school_id = p_school AND g.id = p_corrects AND g.student_id = p_student
          AND g."on" = p_on) THEN
      refused := 'corrects_the_days';
    ELSIF EXISTS (SELECT 1 FROM preschool_growth g
        WHERE g.school_id = p_school AND g.corrects_id = p_corrects) THEN
      refused := 'corrected_once';
    END IF;
  END IF;
  RETURN 'growth_' || refused;
END $$;

CREATE FUNCTION growth_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM preschool_refuse(
    growth_refusal(NEW.school_id, NEW.student_id, NEW."on", NEW.corrects_id));
  RETURN NEW;
END $$;
CREATE TRIGGER growth_rules BEFORE INSERT ON preschool_growth
  FOR EACH ROW EXECUTE FUNCTION growth_rules();
"""
GROWTH_DOWN = """
DROP TRIGGER growth_rules ON preschool_growth;
DROP FUNCTION growth_rules();
DROP FUNCTION growth_refusal(bigint, bigint, date, bigint);
"""

# Undone first: down stops here while an age group exists, before a table is dropped.
BEFORE_GOING_BACK = import_module("preschool.migrations.0002_going_back_keeps_the_marks").DOWN


class Migration(migrations.Migration):
    dependencies = [("preschool", "0010_health_and_growth")]

    operations = [
        migrations.RunSQL(CONDITION_UP, CONDITION_DOWN),
        migrations.RunSQL(GROWTH_UP, GROWTH_DOWN),
        migrations.RunSQL(migrations.RunSQL.noop, BEFORE_GOING_BACK),
    ]
