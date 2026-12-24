from importlib import import_module

from django.db import migrations

# The rules of the daily log, health notes and medicine (docs/slices/6-slice-2.md), reported like
# constraints (23514). "Today" is the School's day, not the database session's (UTC).
#
# Each `…_refusal` takes its locks and gives the name of the rule that refuses, or NULL. The API
# asks health_note_refusal, medicine_request_refusal and medicine_given_refusal before it writes:
# the database logs a statement it refuses, and there it would quote a child's health.
#
# Lock order: a medicine request first (a withdrawal takes nothing else), then year, class,
# student, enrollment, day attendance, Membership, Guardian link. Each check is a statement of its
# own after the lock, so it sees what the other transaction committed.
SHARED_UP = """
CREATE FUNCTION preschool_refuse(p_rule text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_rule IS NOT NULL THEN
    RAISE EXCEPTION 'this is not allowed: %', p_rule USING ERRCODE = '23514', CONSTRAINT = p_rule;
  END IF;
END $$;

CREATE FUNCTION preschool_day_refusal(p_on date) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN p_on > t.today THEN 'not_in_the_future'
              WHEN p_on < t.today - 7 THEN 'open_for_7_days' END
    FROM (SELECT (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS today) t
$$;

-- The clock of the phone it is written on may be a few minutes ahead.
CREATE FUNCTION preschool_time_refusal(p_on date, p_time time) RETURNS text LANGUAGE sql STABLE
AS $$
  SELECT coalesce(preschool_day_refusal(p_on), CASE
    WHEN p_on + p_time > now() AT TIME ZONE 'Asia/Ho_Chi_Minh' + interval '5 minutes'
    THEN 'not_in_the_future' END)
$$;

CREATE FUNCTION preschool_class_refusal(p_school bigint, p_class bigint, p_on date) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  in_year boolean;
BEGIN
  PERFORM 1 FROM schools_schoolyear y
    WHERE y.school_id = p_school AND p_on BETWEEN y.starts_on AND y.ends_on AND y.id = (
      SELECT c.school_year_id FROM schools_schoolclass c
       WHERE c.school_id = p_school AND c.id = p_class)
    FOR SHARE;
  in_year := FOUND;
  PERFORM 1 FROM schools_schoolclass c
    JOIN schools_grade gr ON gr.school_id = c.school_id AND gr.id = c.grade_id
    JOIN schools_level l ON l.school_id = gr.school_id AND l.id = gr.level_id
    WHERE c.school_id = p_school AND c.id = p_class AND l.kind = 'preschool'
    FOR SHARE OF c;
  RETURN CASE WHEN NOT FOUND THEN 'preschool_class'
              WHEN NOT in_year THEN 'inside_school_year' END;
END $$;

-- The child is in that class on the day, or in any Preschool class (p_class null).
CREATE FUNCTION preschool_child_refusal(p_school bigint, p_student bigint, p_class bigint,
                                        p_on date)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  klass bigint := p_class;
  refused text;
BEGIN
  IF klass IS NULL THEN
    SELECT e.school_class_id INTO klass FROM schools_enrollment e
      WHERE e.school_id = p_school AND e.student_id = p_student
        AND e.valid_from <= p_on AND (e.valid_to IS NULL OR e.valid_to >= p_on);
    IF NOT FOUND THEN RETURN 'student_in_class'; END IF;
  END IF;
  refused := preschool_class_refusal(p_school, klass, p_on);
  IF refused IS NOT NULL THEN RETURN refused; END IF;
  PERFORM 1 FROM schools_student s
    WHERE s.school_id = p_school AND s.id = p_student FOR SHARE;
  PERFORM 1 FROM schools_enrollment e
    WHERE e.school_id = p_school AND e.student_id = p_student AND e.school_class_id = klass
      AND e.valid_from <= p_on AND (e.valid_to IS NULL OR e.valid_to >= p_on)
    FOR SHARE;
  RETURN CASE WHEN NOT FOUND THEN 'student_in_class' END;
END $$;

CREATE FUNCTION preschool_guardian_is_linked(p_school bigint, p_guardian bigint,
                                             p_student bigint, p_on date)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM accounts_membership m
    WHERE m.school_id = p_school AND m.id = p_guardian FOR KEY SHARE;
  PERFORM 1 FROM schools_guardianlink g
    WHERE g.school_id = p_school AND g.membership_id = p_guardian AND g.student_id = p_student
      AND g.valid_from <= p_on AND (g.valid_to IS NULL OR g.valid_to >= p_on)
    FOR SHARE;
  RETURN FOUND;
END $$;
"""
SHARED_DOWN = """
DROP FUNCTION preschool_guardian_is_linked(bigint, bigint, bigint, date);
DROP FUNCTION preschool_child_refusal(bigint, bigint, bigint, date);
DROP FUNCTION preschool_class_refusal(bigint, bigint, date);
DROP FUNCTION preschool_time_refusal(date, time);
DROP FUNCTION preschool_day_refusal(date);
DROP FUNCTION preschool_refuse(text);
"""

# A log is written over until its class's day is sent. The sending holds the class so that a log
# being written waits, and then stands. What is new in a sent day overwrites nothing: a first log,
# or one that follows its child from a class whose day is not sent.
LOG_UP = """
CREATE FUNCTION day_log_is_sent(p_school bigint, p_class bigint, p_on date) RETURNS boolean
LANGUAGE sql AS $$
  SELECT EXISTS (SELECT 1 FROM preschool_daylogrelease r
    WHERE r.school_id = p_school AND r.school_class_id = p_class AND r."on" = p_on)
$$;

CREATE FUNCTION daylog_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  refused text := preschool_day_refusal(NEW."on");
BEGIN
  IF refused IS NULL THEN
    IF TG_OP = 'INSERT' OR NEW.school_class_id <> OLD.school_class_id THEN
      refused := preschool_child_refusal(NEW.school_id, NEW.student_id, NEW.school_class_id,
                                         NEW."on");
    ELSE
      PERFORM 1 FROM schools_schoolclass c
        WHERE c.school_id = NEW.school_id AND c.id = NEW.school_class_id FOR SHARE;
    END IF;
  END IF;
  IF refused IS NULL AND TG_OP = 'UPDATE'
      AND day_log_is_sent(OLD.school_id, OLD.school_class_id, OLD."on") THEN
    refused := 'not_after_sending';
  END IF;
  PERFORM preschool_refuse('daylog_' || refused);
  RETURN NEW;
END $$;
CREATE TRIGGER daylog_rules BEFORE INSERT OR UPDATE ON preschool_daylog
  FOR EACH ROW EXECUTE FUNCTION daylog_rules();

CREATE FUNCTION daylogrelease_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM schools_schoolyear y
    JOIN schools_schoolclass c ON c.school_id = y.school_id AND c.school_year_id = y.id
    WHERE c.school_id = NEW.school_id AND c.id = NEW.school_class_id FOR SHARE OF y;
  PERFORM 1 FROM schools_schoolclass c
    WHERE c.school_id = NEW.school_id AND c.id = NEW.school_class_id FOR NO KEY UPDATE;
  PERFORM preschool_refuse('daylogrelease_' || coalesce(preschool_day_refusal(NEW."on"),
    preschool_class_refusal(NEW.school_id, NEW.school_class_id, NEW."on")));
  RETURN NEW;
END $$;
CREATE TRIGGER daylogrelease_rules BEFORE INSERT ON preschool_daylogrelease
  FOR EACH ROW EXECUTE FUNCTION daylogrelease_rules();

CREATE FUNCTION daylogcorrection_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  log preschool_daylog%ROWTYPE;
BEGIN
  SELECT * INTO log FROM preschool_daylog l WHERE l.school_id = NEW.school_id AND l.id = NEW.log_id;
  PERFORM preschool_refuse('daylogcorrection_' || CASE
    WHEN NOT day_log_is_sent(log.school_id, log.school_class_id, log."on") THEN 'log_is_sent'
    ELSE preschool_day_refusal(log."on") END);
  RETURN NEW;
END $$;
CREATE TRIGGER daylogcorrection_rules BEFORE INSERT ON preschool_daylogcorrection
  FOR EACH ROW EXECUTE FUNCTION daylogcorrection_rules();
"""
LOG_DOWN = """
DROP TRIGGER daylogcorrection_rules ON preschool_daylogcorrection;
DROP FUNCTION daylogcorrection_rules();
DROP TRIGGER daylogrelease_rules ON preschool_daylogrelease;
DROP FUNCTION daylogrelease_rules();
DROP TRIGGER daylog_rules ON preschool_daylog;
DROP FUNCTION daylog_rules();
DROP FUNCTION day_log_is_sent(bigint, bigint, date);
"""

HEALTH_UP = """
CREATE FUNCTION health_note_refusal(p_school bigint, p_student bigint, p_on date, p_time time,
                                    p_corrects bigint)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  refused text := coalesce(preschool_time_refusal(p_on, p_time),
                           preschool_child_refusal(p_school, p_student, NULL, p_on));
BEGIN
  IF refused IS NULL AND p_corrects IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM preschool_healthnote h
        WHERE h.school_id = p_school AND h.id = p_corrects AND h.student_id = p_student) THEN
      refused := 'corrects_the_childs';
    ELSIF EXISTS (SELECT 1 FROM preschool_healthnote h
        WHERE h.school_id = p_school AND h.corrects_id = p_corrects) THEN
      refused := 'corrected_once';
    END IF;
  END IF;
  RETURN 'healthnote_' || refused;
END $$;

CREATE FUNCTION healthnote_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM preschool_refuse(health_note_refusal(
    NEW.school_id, NEW.student_id, NEW."on", NEW."time", NEW.corrects_id));
  RETURN NEW;
END $$;
CREATE TRIGGER healthnote_rules BEFORE INSERT ON preschool_healthnote
  FOR EACH ROW EXECUTE FUNCTION healthnote_rules();
"""
HEALTH_DOWN = """
DROP TRIGGER healthnote_rules ON preschool_healthnote;
DROP FUNCTION healthnote_rules();
DROP FUNCTION health_note_refusal(bigint, bigint, date, time, bigint);
"""

# A request is sent open, from today, by who is a Guardian of the child today. It holds for a day
# while its sender is one on that day.
MEDICINE_UP = """
CREATE FUNCTION medicine_request_refusal(p_school bigint, p_student bigint, p_guardian bigint,
                                         p_from date, p_to date)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  today date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  refused text;
BEGIN
  IF p_from < today THEN
    refused := 'from_today';
  ELSIF p_to < p_from THEN
    refused := 'to_on_after_from_on';
  ELSIF p_to > p_from + 13 THEN
    refused := 'at_most_14_days';
  ELSE
    refused := preschool_child_refusal(p_school, p_student, NULL, p_from);
    IF refused IS NULL
        AND NOT preschool_guardian_is_linked(p_school, p_guardian, p_student, today) THEN
      refused := 'guardian_is_linked';
    END IF;
  END IF;
  RETURN 'medicinerequest_' || refused;
END $$;

CREATE FUNCTION medicinerequest_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM preschool_refuse(CASE WHEN NEW.status <> 'open' THEN 'medicinerequest_sent_open'
      ELSE medicine_request_refusal(
        NEW.school_id, NEW.student_id, NEW.guardian_id, NEW.from_on, NEW.to_on) END);
  ELSIF OLD.status = 'withdrawn' AND NEW.status <> 'withdrawn' THEN
    PERFORM preschool_refuse('medicinerequest_withdrawn_for_good');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER medicinerequest_rules BEFORE INSERT OR UPDATE ON preschool_medicinerequest
  FOR EACH ROW EXECUTE FUNCTION medicinerequest_rules();

CREATE FUNCTION medicine_given_refusal(p_school bigint, p_request bigint, p_on date, p_time time)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  asked preschool_medicinerequest%ROWTYPE;
  refused text;
BEGIN
  SELECT * INTO asked FROM preschool_medicinerequest r
    WHERE r.school_id = p_school AND r.id = p_request FOR SHARE;
  IF asked.status <> 'open' THEN
    refused := 'not_withdrawn';
  ELSIF preschool_time_refusal(p_on, p_time) IS NOT NULL THEN
    refused := preschool_time_refusal(p_on, p_time);
  ELSIF p_on NOT BETWEEN asked.from_on AND asked.to_on THEN
    refused := 'in_the_period';
  ELSE
    refused := preschool_child_refusal(p_school, asked.student_id, NULL, p_on);
  END IF;
  IF refused IS NULL THEN
    PERFORM 1 FROM preschool_dayattendance a
      WHERE a.school_id = p_school AND a.student_id = asked.student_id AND a."on" = p_on
        AND a.status = 'present'
      FOR SHARE;
    IF NOT FOUND THEN
      refused := 'child_is_present';
    ELSIF NOT preschool_guardian_is_linked(p_school, asked.guardian_id, asked.student_id, p_on)
    THEN
      refused := 'guardian_is_linked';
    ELSIF EXISTS (SELECT 1 FROM preschool_medicinegiven g
        WHERE g.school_id = p_school AND g.request_id = p_request AND g."on" = p_on) THEN
      refused := 'once_per_request_day';
    END IF;
  END IF;
  RETURN 'medicinegiven_' || refused;
END $$;

CREATE FUNCTION medicinegiven_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM preschool_refuse(
    medicine_given_refusal(NEW.school_id, NEW.request_id, NEW."on", NEW."time"));
  RETURN NEW;
END $$;
CREATE TRIGGER medicinegiven_rules BEFORE INSERT ON preschool_medicinegiven
  FOR EACH ROW EXECUTE FUNCTION medicinegiven_rules();
"""
MEDICINE_DOWN = """
DROP TRIGGER medicinegiven_rules ON preschool_medicinegiven;
DROP FUNCTION medicinegiven_rules();
DROP FUNCTION medicine_given_refusal(bigint, bigint, date, time);
DROP TRIGGER medicinerequest_rules ON preschool_medicinerequest;
DROP FUNCTION medicinerequest_rules();
DROP FUNCTION medicine_request_refusal(bigint, bigint, bigint, date, date);
"""

# Undone before 0002, which asks it for the marks: down stops here while an age group exists.
BEFORE_GOING_BACK = import_module("preschool.migrations.0002_going_back_keeps_the_marks").DOWN


class Migration(migrations.Migration):
    dependencies = [("preschool", "0003_daily_log")]

    operations = [
        migrations.RunSQL(SHARED_UP, SHARED_DOWN),
        migrations.RunSQL(LOG_UP, LOG_DOWN),
        migrations.RunSQL(HEALTH_UP, HEALTH_DOWN),
        migrations.RunSQL(MEDICINE_UP, MEDICINE_DOWN),
        migrations.RunSQL(migrations.RunSQL.noop, BEFORE_GOING_BACK),
    ]
