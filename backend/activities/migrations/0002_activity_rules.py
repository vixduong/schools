from django.db import migrations

# The rules of activities (docs/slices/5-slice-1.md), reported like constraints (23514). "Today" is
# the School's day, not the database session's (UTC).
#
# Lock order: the activity FOR UPDATE first, then its registrations, then a student's enrollments
# FOR SHARE. Each check is a statement of its own after the lock, so it sees what the other
# transaction committed, and the times are the clock's under the lock (now() is the transaction's
# start, which may be before a wait).

# `activity_students`: whom the activity is for today, each with their class: those in its class or
# Grades, and a continuing student between two school years as in their last class
# (docs/roles.md). `activity_count`: the registrations in a status, without those who left.
# `activity_holds`: is the student one of them, their enrollments held so that a leave waits.
STUDENTS_UP = """
CREATE FUNCTION activity_students(p_school bigint, p_activity bigint)
RETURNS TABLE (student_id bigint, class_id bigint) LANGUAGE sql STABLE AS $$
  SELECT e.student_id, e.school_class_id
    FROM activities_activity a
    CROSS JOIN (SELECT (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS today) t
    JOIN schools_enrollment e ON e.school_id = a.school_id AND e.valid_from <= t.today
     AND (e.valid_to IS NULL OR e.valid_to >= t.today OR e.reason_ended = 'year_end')
    JOIN schools_schoolclass c ON c.school_id = e.school_id AND c.id = e.school_class_id
    JOIN schools_grade g ON g.school_id = c.school_id AND g.id = c.grade_id
   WHERE a.school_id = p_school AND a.id = p_activity
     AND (a.school_class_id IS NULL OR c.id = a.school_class_id)
     AND (cardinality(a.grades) = 0 OR g.number = ANY (a.grades))
     AND NOT EXISTS (
       SELECT 1 FROM schools_enrollment later
        WHERE later.school_id = e.school_id AND later.student_id = e.student_id
          AND later.valid_from > e.valid_from AND later.valid_from <= t.today)
$$;

CREATE FUNCTION activity_count(p_school bigint, p_activity bigint, p_status text)
RETURNS integer LANGUAGE sql STABLE AS $$
  SELECT count(*)::integer FROM activities_registration r
    JOIN activity_students(p_school, p_activity) s ON s.student_id = r.student_id
   WHERE r.school_id = p_school AND r.activity_id = p_activity AND r.status = p_status
$$;

CREATE FUNCTION activity_holds(p_school bigint, p_activity bigint, p_student bigint)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM schools_enrollment e
    WHERE e.school_id = p_school AND e.student_id = p_student ORDER BY e.id FOR SHARE;
  RETURN EXISTS (
    SELECT 1 FROM activity_students(p_school, p_activity) s WHERE s.student_id = p_student);
END $$;
"""
STUDENTS_DOWN = """
DROP FUNCTION activity_holds(bigint, bigint, bigint);
DROP FUNCTION activity_count(bigint, bigint, text);
DROP FUNCTION activity_students(bigint, bigint);
"""

ACTIVITY_UP = """
CREATE FUNCTION activity_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  today date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  refused text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN refused := 'activity_status_moves'; END IF;
  ELSIF NEW.status <> OLD.status AND (OLD.status, NEW.status) NOT IN (
      ('draft', 'open'), ('draft', 'cancelled'), ('open', 'closed'), ('open', 'cancelled'),
      ('closed', 'cancelled')) THEN
    refused := 'activity_status_moves';
  ELSIF OLD.status = 'cancelled' OR (OLD.status <> 'draft' AND
      (NEW.school_year_id, NEW.school_class_id, NEW.grades, NEW.needs_consent, NEW.consent_text)
      IS DISTINCT FROM
      (OLD.school_year_id, OLD.school_class_id, OLD.grades, OLD.needs_consent, OLD.consent_text))
  THEN
    refused := 'activity_frozen';
  ELSIF NEW.status = 'open' AND OLD.status = 'draft' AND NOT EXISTS (
      SELECT 1 FROM activities_activitysession s
       WHERE s.school_id = NEW.school_id AND s.activity_id = NEW.id) THEN
    refused := 'activity_has_session';
  ELSIF NEW.capacity IS DISTINCT FROM OLD.capacity
      AND NEW.capacity < activity_count(NEW.school_id, NEW.id, 'accepted') THEN
    refused := 'activity_capacity_taken';
  END IF;
  IF refused IS NULL AND (TG_OP = 'INSERT' OR NEW.lead_id <> OLD.lead_id) AND NOT EXISTS (
      SELECT 1 FROM accounts_roleassignment ra
        JOIN accounts_membership m ON m.school_id = ra.school_id AND m.id = ra.membership_id
       WHERE ra.school_id = NEW.school_id AND ra.membership_id = NEW.lead_id
         AND ra.status = 'active' AND m.status = 'active'
         AND ra.valid_from <= today AND (ra.valid_to IS NULL OR ra.valid_to >= today)) THEN
    refused := 'activity_lead_is_staff';
  END IF;
  IF refused IS NOT NULL THEN
    RAISE EXCEPTION 'this activity cannot be written so' USING ERRCODE = '23514',
      CONSTRAINT = refused;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER activity_rules BEFORE INSERT OR UPDATE ON activities_activity
  FOR EACH ROW EXECUTE FUNCTION activity_rules();

CREATE FUNCTION activitysession_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  row_ activities_activitysession%ROWTYPE;
  stands text;
BEGIN
  row_ := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  SELECT a.status INTO stands FROM activities_activity a
    WHERE a.school_id = row_.school_id AND a.id = row_.activity_id FOR UPDATE;
  IF stands = 'cancelled' THEN
    RAISE EXCEPTION 'the activity is cancelled' USING ERRCODE = '23514',
      CONSTRAINT = 'activitysession_activity_live';
  ELSIF TG_OP = 'DELETE' AND stands <> 'draft' THEN
    RAISE EXCEPTION 'an opened activity keeps its sessions' USING ERRCODE = '23514',
      CONSTRAINT = 'activitysession_kept';
  END IF;
  RETURN row_;
END $$;
CREATE TRIGGER activitysession_rules BEFORE INSERT OR UPDATE OR DELETE
  ON activities_activitysession FOR EACH ROW EXECUTE FUNCTION activitysession_rules();
"""
ACTIVITY_DOWN = """
DROP TRIGGER activitysession_rules ON activities_activitysession;
DROP FUNCTION activitysession_rules();
DROP TRIGGER activity_rules ON activities_activity;
DROP FUNCTION activity_rules();
"""

# `registration_consent`: what the latest consent since `p_asked_at` says; NULL when there is none.
#
# `registration_rules`: open and until the last day, both for asking and for the agreement that ends
# the wait for one; a withdrawal, a removal and a place from the queue also come later, though never
# in a cancelled activity.
#
# `activity_fill`: first the places of those who left are given up, then the first in the queue who
# are still there are accepted while there is a place. Whoever frees or adds a place calls it.
#
# `registration_applies` runs as its owner, for the step the app role may not write; it writes the
# step before the queue moves, so the steps are in order.
QUEUE_UP = """
CREATE FUNCTION registration_consent(p_school bigint, p_registration bigint,
                                     p_asked_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT c.given FROM activities_activityconsent c
   WHERE c.school_id = p_school AND c.registration_id = p_registration AND c.at >= p_asked_at
   ORDER BY c.at DESC, c.id DESC LIMIT 1
$$;

CREATE FUNCTION registration_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  today date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  act activities_activity%ROWTYPE;
  before text := '';
  asking boolean;
  refused text;
BEGIN
  SELECT * INTO act FROM activities_activity a
    WHERE a.school_id = NEW.school_id AND a.id = NEW.activity_id FOR UPDATE;
  IF TG_OP = 'UPDATE' THEN before := OLD.status; END IF;
  asking := before IN ('', 'withdrawn');
  IF NOT (CASE
      WHEN asking THEN NEW.status IN ('awaiting_consent', 'waiting', 'accepted')
      WHEN before = 'awaiting_consent'
        THEN NEW.status IN ('waiting', 'accepted', 'withdrawn', 'removed')
      WHEN before = 'waiting' THEN NEW.status IN ('accepted', 'withdrawn', 'removed')
      ELSE before = 'accepted' AND NEW.status IN ('withdrawn', 'removed')
    END) THEN
    refused := 'registration_moves';
  ELSIF NOT asking AND (NEW.asked_by_id, NEW.asked_at, NEW.activity_id, NEW.student_id)
      IS DISTINCT FROM (OLD.asked_by_id, OLD.asked_at, OLD.activity_id, OLD.student_id) THEN
    refused := 'registration_moves';
  ELSIF act.status IN ('draft', 'cancelled') THEN
    refused := 'registration_activity_open';
  ELSIF NEW.status IN ('withdrawn', 'removed') THEN
    RETURN NEW;
  ELSIF before <> 'waiting' AND act.status <> 'open' THEN
    refused := 'registration_activity_open';
  ELSIF before <> 'waiting' AND act.registers_until < today THEN
    refused := 'registration_deadline';
  ELSIF NOT activity_holds(NEW.school_id, NEW.activity_id, NEW.student_id) THEN
    refused := 'registration_student_may_join';
  END IF;
  IF refused IS NULL THEN
    IF asking THEN NEW.asked_at := clock_timestamp(); END IF;
    IF NEW.status = 'awaiting_consent' AND NOT act.needs_consent
        OR NEW.status <> 'awaiting_consent' AND act.needs_consent AND NOT coalesce(
          registration_consent(NEW.school_id, NEW.id, NEW.asked_at), false) THEN
      refused := 'registration_consent';
    ELSIF NEW.status = 'accepted' AND act.capacity <= (
        SELECT count(*) FROM activities_registration r
         WHERE r.school_id = NEW.school_id AND r.activity_id = NEW.activity_id
           AND r.status = 'accepted') THEN
      refused := 'registration_place';
    END IF;
  END IF;
  IF refused IS NOT NULL THEN
    RAISE EXCEPTION 'this registration cannot be written so' USING ERRCODE = '23514',
      CONSTRAINT = refused;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER registration_rules BEFORE INSERT OR UPDATE ON activities_registration
  FOR EACH ROW EXECUTE FUNCTION registration_rules();

-- shortcut: each place counts the activity's registrations anew; one pass when queues of
-- thousands move at once
CREATE FUNCTION activity_fill(p_school bigint, p_activity bigint) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  act activities_activity%ROWTYPE;
  places bigint;
  next record;
BEGIN
  SELECT * INTO act FROM activities_activity a
    WHERE a.school_id = p_school AND a.id = p_activity FOR UPDATE;
  IF act.status NOT IN ('open', 'closed') THEN RETURN; END IF;
  UPDATE activities_registration r SET status = 'withdrawn'
    WHERE r.school_id = p_school AND r.activity_id = p_activity AND r.status = 'accepted'
      AND NOT EXISTS (
        SELECT 1 FROM activity_students(p_school, p_activity) s
         WHERE s.student_id = r.student_id);
  SELECT act.capacity - count(*) INTO places FROM activities_registration r
    WHERE r.school_id = p_school AND r.activity_id = p_activity AND r.status = 'accepted';
  FOR next IN
      SELECT r.id, r.student_id FROM activities_registration r
       WHERE r.school_id = p_school AND r.activity_id = p_activity AND r.status = 'waiting'
       ORDER BY r.asked_at, r.id LOOP
    EXIT WHEN places <= 0;  -- never when the capacity is null
    IF activity_holds(p_school, p_activity, next.student_id) THEN
      UPDATE activities_registration SET status = 'accepted'
        WHERE school_id = p_school AND id = next.id;
      places := places - 1;
    END IF;
  END LOOP;
END $$;

CREATE FUNCTION registration_applies() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  before text := '';
BEGIN
  IF TG_OP = 'UPDATE' THEN before := OLD.status; END IF;
  INSERT INTO activities_registrationstep
      (school_id, registration_id, from_status, to_status, by_id, at, reason)
    VALUES (NEW.school_id, NEW.id, before, NEW.status,
            NULLIF(current_setting('app.membership_id', true), '')::bigint, clock_timestamp(),
            NEW.reason);
  IF NEW.status = 'waiting' OR before = 'accepted' THEN
    PERFORM activity_fill(NEW.school_id, NEW.activity_id);
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION registration_applies() FROM PUBLIC;
CREATE TRIGGER registration_applies AFTER INSERT OR UPDATE ON activities_registration
  FOR EACH ROW EXECUTE FUNCTION registration_applies();

CREATE FUNCTION activity_capacity_fills() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM activity_fill(NEW.school_id, NEW.id);
  RETURN NULL;
END $$;
CREATE TRIGGER activity_capacity_fills AFTER UPDATE OF capacity ON activities_activity
  FOR EACH ROW WHEN (NEW.capacity IS DISTINCT FROM OLD.capacity)
  EXECUTE FUNCTION activity_capacity_fills();
"""
QUEUE_DOWN = """
DROP TRIGGER activity_capacity_fills ON activities_activity;
DROP FUNCTION activity_capacity_fills();
DROP TRIGGER registration_applies ON activities_registration;
DROP FUNCTION registration_applies();
DROP FUNCTION activity_fill(bigint, bigint);
DROP TRIGGER registration_rules ON activities_registration;
DROP FUNCTION registration_rules();
DROP FUNCTION registration_consent(bigint, bigint, timestamptz);
"""

# A consent moves its registration. Taken back, it ends one, but for a participant once the first
# session has begun: they took part, and the person in charge sees that the consent is gone.
CONSENT_UP = """
CREATE FUNCTION activityconsent_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  today date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  act activities_activity%ROWTYPE;
  registration activities_registration%ROWTYPE;
BEGIN
  SELECT a.* INTO act FROM activities_activity a
    WHERE a.school_id = NEW.school_id AND a.id = (
      SELECT r.activity_id FROM activities_registration r
       WHERE r.school_id = NEW.school_id AND r.id = NEW.registration_id)
    FOR UPDATE;
  SELECT * INTO registration FROM activities_registration r
    WHERE r.school_id = NEW.school_id AND r.id = NEW.registration_id;
  PERFORM 1 FROM schools_guardianlink g
    WHERE g.school_id = NEW.school_id AND g.membership_id = NEW.guardian_id
      AND g.student_id = registration.student_id
      AND g.valid_from <= today AND (g.valid_to IS NULL OR g.valid_to >= today)
    FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'only a guardian of the student consents' USING ERRCODE = '23514',
      CONSTRAINT = 'activityconsent_giver_may';
  ELSIF NOT act.needs_consent OR act.status NOT IN ('open', 'closed')
      OR registration.status NOT IN ('awaiting_consent', 'waiting', 'accepted') THEN
    RAISE EXCEPTION 'no consent is asked for' USING ERRCODE = '23514',
      CONSTRAINT = 'activityconsent_asked_for';
  END IF;
  NEW.text := act.consent_text;
  NEW.at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER activityconsent_rules BEFORE INSERT ON activities_activityconsent
  FOR EACH ROW EXECUTE FUNCTION activityconsent_rules();

CREATE FUNCTION activityconsent_applies() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  begins timestamp := (
    SELECT min(s."on" + s.starts_at) FROM activities_activitysession s
      JOIN activities_registration r ON r.school_id = s.school_id AND r.activity_id = s.activity_id
     WHERE r.school_id = NEW.school_id AND r.id = NEW.registration_id);
BEGIN
  IF NEW.given THEN
    UPDATE activities_registration SET status = 'waiting'
      WHERE school_id = NEW.school_id AND id = NEW.registration_id
        AND status = 'awaiting_consent';
  ELSE
    UPDATE activities_registration SET status = 'withdrawn'
      WHERE school_id = NEW.school_id AND id = NEW.registration_id
        AND (status <> 'accepted'
             OR clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh' < begins);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER activityconsent_applies AFTER INSERT ON activities_activityconsent
  FOR EACH ROW EXECUTE FUNCTION activityconsent_applies();
"""
CONSENT_DOWN = """
DROP TRIGGER activityconsent_applies ON activities_activityconsent;
DROP FUNCTION activityconsent_applies();
DROP TRIGGER activityconsent_rules ON activities_activityconsent;
DROP FUNCTION activityconsent_rules();
"""


class Migration(migrations.Migration):
    dependencies = [("activities", "0001_activities")]

    operations = [
        migrations.RunSQL(STUDENTS_UP, STUDENTS_DOWN),
        migrations.RunSQL(ACTIVITY_UP, ACTIVITY_DOWN),
        migrations.RunSQL(QUEUE_UP, QUEUE_DOWN),
        migrations.RunSQL(CONSENT_UP, CONSENT_DOWN),
    ]
