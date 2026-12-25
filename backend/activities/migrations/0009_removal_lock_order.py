from importlib import import_module

from django.db import migrations

POINTS_BEFORE = import_module("activities.migrations.0006_attendance_and_points_rules").AROUND_UP
as_written = import_module("grades.migrations.0008_semester_lock_review_fixes").as_written

# `registration_points` (0006) held the marked student who is taken off, and then the queue moved and
# `activity_holds` (0008) those who wait: two sets, each by id, so an import could still deadlock with
# them. Both are held at once now; the rule is the same.
#
# shortcut: `activity_fill` locks the queue again for each place; once when queues of thousands move
POINTS_UP = """
CREATE OR REPLACE FUNCTION registration_points() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM activities_activity a
    WHERE a.school_id = NEW.school_id AND a.id = NEW.activity_id FOR UPDATE;
  IF EXISTS (
      SELECT 1 FROM activities_activitymark m
        JOIN activities_activitysession s ON s.school_id = m.school_id AND s.id = m.session_id
       WHERE m.school_id = NEW.school_id AND m.student_id = NEW.student_id
         AND s.activity_id = NEW.activity_id)
     AND EXISTS (SELECT 1 FROM activity_points_hold(
       NEW.school_id, NEW.activity_id, NEW.student_id || ARRAY(
         SELECT r.student_id FROM activities_registration r
          WHERE r.school_id = NEW.school_id AND r.activity_id = NEW.activity_id
            AND r.status = 'waiting')) held
      WHERE held.student_id = NEW.student_id) THEN
    RAISE EXCEPTION 'the semester is locked' USING ERRCODE = '23514',
      CONSTRAINT = 'registration_semester_open';
  END IF;
  RETURN NEW;
END $$;
"""


class Migration(migrations.Migration):
    dependencies = [("activities", "0008_queue_lock_order")]

    operations = [
        migrations.RunSQL(POINTS_UP, as_written(POINTS_BEFORE, "registration_points")),
    ]
