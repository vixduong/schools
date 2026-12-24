from importlib import import_module

from django.conf import settings
from django.db import migrations, models

# Review fixes of Part A (docs/slices/5-slice-1.md). Down puts back the functions of 0002 as written
# there: that file is never edited.
RULES = import_module("activities.migrations.0002_activity_rules")
as_written = import_module("grades.migrations.0008_semester_lock_review_fixes").as_written

APP_ROLE = settings.APP_DB_USER
assert APP_ROLE.isidentifier(), "unsafe identifier"

# `activity_students`: a student who leaves between two school years has a status event and nothing
# else, so the year's end counts only while the latest event says that they study here.
#
# `activity_holds`: the school years, then the student, then the enrollments, as whoever closes a
# year or imports students takes them. Every year of the School, since any enrollment of the student
# is held; and here, not in `activity_fill`: who asks holds an enrollment before the queue moves.
STUDENTS_UP = """
CREATE OR REPLACE FUNCTION activity_students(p_school bigint, p_activity bigint)
RETURNS TABLE (student_id bigint, class_id bigint) LANGUAGE sql STABLE AS $$
  SELECT e.student_id, e.school_class_id
    FROM activities_activity a
    CROSS JOIN (SELECT (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS today) t
    JOIN schools_enrollment e ON e.school_id = a.school_id AND e.valid_from <= t.today
     AND (e.valid_to IS NULL OR e.valid_to >= t.today
          OR e.reason_ended = 'year_end' AND coalesce((
            SELECT ev.status FROM schools_studentstatusevent ev
             WHERE ev.school_id = e.school_id AND ev.student_id = e.student_id
               AND ev."on" <= t.today
             ORDER BY ev."on" DESC, ev.id DESC LIMIT 1), 'studying') = 'studying')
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

CREATE OR REPLACE FUNCTION activity_holds(p_school bigint, p_activity bigint, p_student bigint)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM schools_schoolyear y WHERE y.school_id = p_school ORDER BY y.id FOR KEY SHARE;
  PERFORM 1 FROM schools_student s
    WHERE s.school_id = p_school AND s.id = p_student FOR KEY SHARE;
  PERFORM 1 FROM schools_enrollment e
    WHERE e.school_id = p_school AND e.student_id = p_student ORDER BY e.id FOR SHARE;
  RETURN EXISTS (
    SELECT 1 FROM activity_students(p_school, p_activity) s WHERE s.student_id = p_student);
END $$;
"""

# `off_grounds` is frozen with the consent it needs.
ACTIVITY_UP = """
CREATE OR REPLACE FUNCTION activity_rules() RETURNS trigger LANGUAGE plpgsql AS $$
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
      (NEW.school_year_id, NEW.school_class_id, NEW.grades, NEW.needs_consent, NEW.consent_text,
       NEW.off_grounds)
      IS DISTINCT FROM
      (OLD.school_year_id, OLD.school_class_id, OLD.grades, OLD.needs_consent, OLD.consent_text,
       OLD.off_grounds))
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
"""

# The Membership before its Guardian link, as a deactivation takes them.
CONSENT_UP = """
CREATE OR REPLACE FUNCTION activityconsent_rules() RETURNS trigger LANGUAGE plpgsql AS $$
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
  PERFORM 1 FROM accounts_membership m
    WHERE m.school_id = NEW.school_id AND m.id = NEW.guardian_id FOR KEY SHARE;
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
"""

RULES_DOWN = "\n".join(
    (
        as_written(RULES.STUDENTS_UP, "activity_students"),
        as_written(RULES.STUDENTS_UP, "activity_holds"),
        as_written(RULES.ACTIVITY_UP, "activity_rules"),
        as_written(RULES.CONSENT_UP, "activityconsent_rules"),
    )
)


class Migration(migrations.Migration):
    dependencies = [
        ("activities", "0002_activity_rules"),
        ("grades", "0008_semester_lock_review_fixes"),
    ]

    operations = [
        migrations.AddField(
            model_name="activity",
            name="off_grounds",
            field=models.BooleanField(default=False),
        ),
        migrations.AddConstraint(
            model_name="activity",
            constraint=models.CheckConstraint(
                condition=models.Q(("off_grounds", False), ("needs_consent", True), _connector="OR"),
                name="activity_off_grounds_needs_consent",
            ),
        ),
        migrations.RunSQL(
            f"GRANT UPDATE (off_grounds) ON activities_activity TO {APP_ROLE}",
            f"REVOKE UPDATE (off_grounds) ON activities_activity FROM {APP_ROLE}",
        ),
        migrations.RunSQL(STUDENTS_UP + ACTIVITY_UP + CONSENT_UP, RULES_DOWN),
    ]
