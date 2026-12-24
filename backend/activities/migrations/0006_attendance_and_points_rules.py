from importlib import import_module

from django.db import migrations

STUDENTS_BEFORE = import_module("activities.migrations.0003_part_a_review_fixes").STUDENTS_UP

# The rules of attendance and points (docs/slices/5-slice-2.md), reported like constraints (23514).
# "Today" is the School's day.
#
# Lock order: the activity FOR UPDATE, then the school year, the classes, the students and their
# enrollments (`activity_points_hold`), as the other paths of those rows take them.

# `activity_students` for a day of one's own; without one it is today, as before.
STUDENTS_UP = """
CREATE FUNCTION activity_students(p_school bigint, p_activity bigint, p_day date)
RETURNS TABLE (student_id bigint, class_id bigint) LANGUAGE sql STABLE AS $$
  SELECT e.student_id, e.school_class_id
    FROM activities_activity a
    JOIN schools_enrollment e ON e.school_id = a.school_id AND e.valid_from <= p_day
     AND (e.valid_to IS NULL OR e.valid_to >= p_day
          OR e.reason_ended = 'year_end' AND coalesce((
            SELECT ev.status FROM schools_studentstatusevent ev
             WHERE ev.school_id = e.school_id AND ev.student_id = e.student_id
               AND ev."on" <= p_day
             ORDER BY ev."on" DESC, ev.id DESC LIMIT 1), 'studying') = 'studying')
    JOIN schools_schoolclass c ON c.school_id = e.school_id AND c.id = e.school_class_id
    JOIN schools_grade g ON g.school_id = c.school_id AND g.id = c.grade_id
   WHERE a.school_id = p_school AND a.id = p_activity
     AND (a.school_class_id IS NULL OR c.id = a.school_class_id)
     AND (cardinality(a.grades) = 0 OR g.number = ANY (a.grades))
     AND NOT EXISTS (
       SELECT 1 FROM schools_enrollment later
        WHERE later.school_id = e.school_id AND later.student_id = e.student_id
          AND later.valid_from > e.valid_from AND later.valid_from <= p_day)
$$;

CREATE OR REPLACE FUNCTION activity_students(p_school bigint, p_activity bigint)
RETURNS TABLE (student_id bigint, class_id bigint) LANGUAGE sql STABLE AS $$
  SELECT s.student_id, s.class_id
    FROM activity_students(p_school, p_activity, (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) s
$$;
"""
STUDENTS_DOWN = STUDENTS_BEFORE + "DROP FUNCTION activity_students(bigint, bigint, date);"

# `activity_had_place`: at the start of the session or at its end (now, while that is to come) the
# registration was accepted and the consent it needs was in force. Read from the steps and the
# consents, which never change, so what it says of a past session stays; but a student taken off the
# activity had a place in none.
# `activity_takes_part`: that, and they were in the activity's class or Grades that day: whom a
# session's marks are of.
# `activity_points`: of each activity the students were present in at a session, latest marks only,
# how many sessions and the points with the adjustments. Never below 0: a correction may take away
# what an adjustment was taken from.
POINTS_UP = """
CREATE FUNCTION activity_had_place(p_school bigint, p_session bigint, p_student bigint)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM activities_activitysession s
      JOIN activities_activity a ON a.school_id = s.school_id AND a.id = s.activity_id
      JOIN activities_registration r ON r.school_id = s.school_id AND r.activity_id = s.activity_id
     CROSS JOIN LATERAL (VALUES (s.starts_at), (s.ends_at)) edge (clock)
     CROSS JOIN LATERAL (
       SELECT least(clock_timestamp(),
                    (s."on" + edge.clock) AT TIME ZONE 'Asia/Ho_Chi_Minh') AS at) moment
     WHERE s.school_id = p_school AND s.id = p_session AND r.student_id = p_student
       AND r.status <> 'removed'
       AND (SELECT st.to_status FROM activities_registrationstep st
             WHERE st.school_id = r.school_id AND st.registration_id = r.id AND st.at <= moment.at
             ORDER BY st.id DESC LIMIT 1) = 'accepted'
       AND (NOT a.needs_consent OR (
            SELECT c.given FROM activities_activityconsent c
             WHERE c.school_id = r.school_id AND c.registration_id = r.id AND c.at <= moment.at
             ORDER BY c.at DESC, c.id DESC LIMIT 1)))
$$;

CREATE FUNCTION activity_takes_part(p_school bigint, p_session bigint, p_student bigint)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT activity_had_place(p_school, p_session, p_student) AND EXISTS (
    SELECT 1 FROM activities_activitysession s
     CROSS JOIN LATERAL activity_students(p_school, s.activity_id,
       least(s."on", (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)) of_day
     WHERE s.school_id = p_school AND s.id = p_session AND of_day.student_id = p_student)
$$;

CREATE FUNCTION activity_points(p_school bigint, p_students bigint[])
RETURNS TABLE (student_id bigint, activity_id bigint, present integer, points integer)
LANGUAGE sql STABLE AS $$
  WITH current_mark AS (
    SELECT DISTINCT ON (m.student_id, m.session_id) m.student_id, m.session_id, m.status
      FROM activities_activitymark m
     WHERE m.school_id = p_school AND m.student_id = ANY (p_students)
     ORDER BY m.student_id, m.session_id, m.id DESC
  ), took_part AS (
    SELECT m.student_id, s.activity_id, count(*)::integer AS present
      FROM current_mark m
      JOIN activities_activitysession s ON s.school_id = p_school AND s.id = m.session_id
     WHERE m.status = 'present' AND activity_had_place(p_school, m.session_id, m.student_id)
     GROUP BY m.student_id, s.activity_id
  )
  SELECT t.student_id, t.activity_id, t.present, greatest(0,
      CASE WHEN t.present >= coalesce(a.sessions_needed, (
             SELECT count(*) FROM activities_activitysession s
              WHERE s.school_id = p_school AND s.activity_id = a.id)) THEN a.points ELSE 0 END
      + coalesce((
          SELECT sum(j.points) FROM activities_activitypointadjustment j
           WHERE j.school_id = p_school AND j.activity_id = a.id
             AND j.student_id = t.student_id), 0))::integer
    FROM took_part t
    JOIN activities_activity a ON a.school_id = p_school AND a.id = t.activity_id
$$;
"""
POINTS_DOWN = """
DROP FUNCTION activity_points(bigint, bigint[]);
DROP FUNCTION activity_takes_part(bigint, bigint, bigint);
DROP FUNCTION activity_had_place(bigint, bigint, bigint);
"""

# `activity_term`: the term the activity's points are of, the one its last session is in; NULL when
# it is in none.
# `activity_points_locked`: which of the students have that term locked for the class that rates
# their conduct: theirs on its last day, or today while it runs; for one who left, their last class.
# `activity_points_hold`: the same for a write, with all it reads held to the end of the
# transaction, so it and a lock take turns on the class.
LOCK_UP = """
CREATE FUNCTION activity_term(p_school bigint, p_activity bigint) RETURNS bigint
LANGUAGE sql STABLE AS $$
  SELECT t.id FROM activities_activity a
    JOIN schools_term t ON t.school_id = a.school_id AND t.school_year_id = a.school_year_id
   WHERE a.school_id = p_school AND a.id = p_activity AND (
     SELECT max(s."on") FROM activities_activitysession s
      WHERE s.school_id = p_school AND s.activity_id = a.id) BETWEEN t.starts_on AND t.ends_on
$$;

CREATE FUNCTION activity_points_locked(p_school bigint, p_activity bigint, p_students bigint[])
RETURNS TABLE (student_id bigint) LANGUAGE sql STABLE AS $$
  SELECT asked.id
    FROM schools_term t
   CROSS JOIN unnest(p_students) asked (id)
   CROSS JOIN LATERAL (
     SELECT e.school_class_id FROM schools_enrollment e
      WHERE e.school_id = p_school AND e.student_id = asked.id
        AND e.school_year_id = t.school_year_id
        AND e.valid_from <= least((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, t.ends_on)
      ORDER BY e.valid_from DESC, e.id DESC LIMIT 1) rated
   WHERE t.school_id = p_school AND t.id = activity_term(p_school, p_activity)
     AND semester_is_locked(p_school, rated.school_class_id, t.id)
$$;

CREATE FUNCTION activity_points_hold(p_school bigint, p_activity bigint, p_students bigint[])
RETURNS TABLE (student_id bigint) LANGUAGE plpgsql AS $$
DECLARE
  of_year bigint;
BEGIN
  SELECT a.school_year_id INTO of_year FROM activities_activity a
    WHERE a.school_id = p_school AND a.id = p_activity FOR UPDATE;
  PERFORM 1 FROM schools_schoolyear y
    WHERE y.school_id = p_school AND y.id = of_year FOR KEY SHARE;
  PERFORM 1 FROM schools_schoolclass c
    WHERE c.school_id = p_school AND c.id IN (
      SELECT e.school_class_id FROM schools_enrollment e
       WHERE e.school_id = p_school AND e.school_year_id = of_year
         AND e.student_id = ANY (p_students))
    ORDER BY c.id FOR SHARE;
  PERFORM 1 FROM schools_student s
    WHERE s.school_id = p_school AND s.id = ANY (p_students) ORDER BY s.id FOR KEY SHARE;
  PERFORM 1 FROM schools_enrollment e
    WHERE e.school_id = p_school AND e.school_year_id = of_year AND e.student_id = ANY (p_students)
    ORDER BY e.student_id, e.id FOR SHARE;
  RETURN QUERY SELECT l.student_id FROM activity_points_locked(p_school, p_activity, p_students) l;
END $$;
"""
LOCK_DOWN = """
DROP FUNCTION activity_points_hold(bigint, bigint, bigint[]);
DROP FUNCTION activity_points_locked(bigint, bigint, bigint[]);
DROP FUNCTION activity_term(bigint, bigint);
"""

MARKS_UP = """
CREATE FUNCTION activitymark_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  today date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  of_activity bigint := (
    SELECT s.activity_id FROM activities_activitysession s
     WHERE s.school_id = NEW.school_id AND s.id = NEW.session_id);
  locked boolean;
  held date;
  stands text;
  refused text;
BEGIN
  locked := EXISTS (
    SELECT 1 FROM activity_points_hold(NEW.school_id, of_activity, ARRAY[NEW.student_id]));
  SELECT s."on", a.status INTO held, stands FROM activities_activitysession s
    JOIN activities_activity a ON a.school_id = s.school_id AND a.id = s.activity_id
   WHERE s.school_id = NEW.school_id AND s.id = NEW.session_id;
  IF stands = 'cancelled' THEN refused := 'activitymark_activity_live';
  ELSIF held > today THEN refused := 'activitymark_day_has_come';
  ELSIF held < today - 14 THEN refused := 'activitymark_open_for_14_days';
  ELSIF locked THEN refused := 'activitymark_semester_open';
  ELSIF NOT activity_takes_part(NEW.school_id, NEW.session_id, NEW.student_id) THEN
    refused := 'activitymark_takes_part';
  END IF;
  IF refused IS NOT NULL THEN
    RAISE EXCEPTION 'this student cannot be marked in this session' USING ERRCODE = '23514',
      CONSTRAINT = refused;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER activitymark_rules BEFORE INSERT ON activities_activitymark
  FOR EACH ROW EXECUTE FUNCTION activitymark_rules();

CREATE FUNCTION activitypointadjustment_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  locked boolean;
  has integer;
  refused text;
BEGIN
  locked := EXISTS (
    SELECT 1 FROM activity_points_hold(NEW.school_id, NEW.activity_id, ARRAY[NEW.student_id]));
  SELECT p.points INTO has FROM activity_points(NEW.school_id, ARRAY[NEW.student_id]) p
    WHERE p.activity_id = NEW.activity_id;
  IF locked THEN refused := 'activitypointadjustment_semester_open';
  ELSIF has IS NULL THEN refused := 'activitypointadjustment_took_part';
  ELSIF has + NEW.points < 0 THEN refused := 'activitypointadjustment_not_below_0';
  END IF;
  IF refused IS NOT NULL THEN
    RAISE EXCEPTION 'these points cannot be adjusted so' USING ERRCODE = '23514',
      CONSTRAINT = refused;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER activitypointadjustment_rules BEFORE INSERT ON activities_activitypointadjustment
  FOR EACH ROW EXECUTE FUNCTION activitypointadjustment_rules();
"""
MARKS_DOWN = """
DROP TRIGGER activitypointadjustment_rules ON activities_activitypointadjustment;
DROP FUNCTION activitypointadjustment_rules();
DROP TRIGGER activitymark_rules ON activities_activitymark;
DROP FUNCTION activitymark_rules();
"""

# What else would change points: what the activity is worth, its sessions, and taking a student off.
# `activitysession_points` runs before the row is written and after it, since a session may take the
# activity's points out of a locked term or into one.
AROUND_UP = """
CREATE FUNCTION activity_points_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  refused text;
BEGIN
  IF OLD.status <> 'draft' THEN
    IF (NEW.points, NEW.sessions_needed) IS DISTINCT FROM (OLD.points, OLD.sessions_needed) THEN
      refused := 'activity_frozen';
    END IF;
  ELSIF NEW.status = 'open' AND NEW.sessions_needed > (
      SELECT count(*) FROM activities_activitysession s
       WHERE s.school_id = NEW.school_id AND s.activity_id = NEW.id) THEN
    refused := 'activity_sessions_needed_held';
  END IF;
  IF refused IS NOT NULL THEN
    RAISE EXCEPTION 'this activity cannot be worth that' USING ERRCODE = '23514',
      CONSTRAINT = refused;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER activity_points_rules BEFORE UPDATE ON activities_activity
  FOR EACH ROW EXECUTE FUNCTION activity_points_rules();

CREATE FUNCTION activitysession_points() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  marked bigint[];
BEGIN
  PERFORM 1 FROM activities_activity a
    WHERE a.school_id = NEW.school_id AND a.id = NEW.activity_id FOR UPDATE;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW."on", NEW.starts_at, NEW.ends_at) = (OLD."on", OLD.starts_at, OLD.ends_at) THEN
      RETURN NEW;
    ELSIF EXISTS (SELECT 1 FROM activities_activitymark m
                   WHERE m.school_id = NEW.school_id AND m.session_id = NEW.id) THEN
      RAISE EXCEPTION 'a session with marks keeps its time' USING ERRCODE = '23514',
        CONSTRAINT = 'activitysession_marked';
    END IF;
  END IF;
  marked := ARRAY(
    SELECT DISTINCT m.student_id FROM activities_activitymark m
      JOIN activities_activitysession s ON s.school_id = m.school_id AND s.id = m.session_id
     WHERE s.school_id = NEW.school_id AND s.activity_id = NEW.activity_id);
  IF marked <> '{}' AND EXISTS (
      SELECT 1 FROM activity_points_hold(NEW.school_id, NEW.activity_id, marked)) THEN
    RAISE EXCEPTION 'the semester is locked' USING ERRCODE = '23514',
      CONSTRAINT = 'activitysession_semester_open';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER activitysession_points_before BEFORE INSERT OR UPDATE ON activities_activitysession
  FOR EACH ROW EXECUTE FUNCTION activitysession_points();
CREATE TRIGGER activitysession_points_after AFTER INSERT OR UPDATE ON activities_activitysession
  FOR EACH ROW EXECUTE FUNCTION activitysession_points();

CREATE FUNCTION registration_points() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM activities_activity a
    WHERE a.school_id = NEW.school_id AND a.id = NEW.activity_id FOR UPDATE;
  IF EXISTS (
      SELECT 1 FROM activities_activitymark m
        JOIN activities_activitysession s ON s.school_id = m.school_id AND s.id = m.session_id
       WHERE m.school_id = NEW.school_id AND m.student_id = NEW.student_id
         AND s.activity_id = NEW.activity_id)
     AND EXISTS (SELECT 1 FROM activity_points_hold(
       NEW.school_id, NEW.activity_id, ARRAY[NEW.student_id])) THEN
    RAISE EXCEPTION 'the semester is locked' USING ERRCODE = '23514',
      CONSTRAINT = 'registration_semester_open';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER registration_points BEFORE UPDATE ON activities_registration
  FOR EACH ROW WHEN (NEW.status = 'removed' AND OLD.status <> 'removed')
  EXECUTE FUNCTION registration_points();
"""
AROUND_DOWN = """
DROP TRIGGER registration_points ON activities_registration;
DROP FUNCTION registration_points();
DROP TRIGGER activitysession_points_after ON activities_activitysession;
DROP TRIGGER activitysession_points_before ON activities_activitysession;
DROP FUNCTION activitysession_points();
DROP TRIGGER activity_points_rules ON activities_activity;
DROP FUNCTION activity_points_rules();
"""


class Migration(migrations.Migration):
    dependencies = [
        ("activities", "0005_attendance_and_points"),
        ("grades", "0008_semester_lock_review_fixes"),
    ]

    operations = [
        migrations.RunSQL(STUDENTS_UP, STUDENTS_DOWN),
        migrations.RunSQL(POINTS_UP, POINTS_DOWN),
        migrations.RunSQL(LOCK_UP, LOCK_DOWN),
        migrations.RunSQL(MARKS_UP, MARKS_DOWN),
        migrations.RunSQL(AROUND_UP, AROUND_DOWN),
    ]
