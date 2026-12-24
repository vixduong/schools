from importlib import import_module

from django.db import migrations

CONSENT_BEFORE = import_module("activities.migrations.0003_part_a_review_fixes").CONSENT_UP

# `activityconsent_rules` (0003) read the Membership, and the queue the student after it. A student's
# invitation holds the student, then the Membership of whoever redeems it, a Guardian too, so the
# two could deadlock. The year, the student and the enrollments are read first now; the rule itself
# is the same.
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
  PERFORM activity_holds(NEW.school_id, act.id, registration.student_id);  -- for its locks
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


class Migration(migrations.Migration):
    dependencies = [("activities", "0003_part_a_review_fixes")]

    operations = [migrations.RunSQL(CONSENT_UP, CONSENT_BEFORE)]
