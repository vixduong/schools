from importlib import import_module

from django.db import migrations

RULES = import_module("activities.migrations.0006_attendance_and_points_rules")
as_written = import_module("grades.migrations.0008_semester_lock_review_fixes").as_written

# Who has a mark in the session stays one of its students when a leave or a class move is dated
# back to before it: the mark still earns points, so it has to be correctable.
TAKES_PART_UP = """
CREATE OR REPLACE FUNCTION activity_takes_part(p_school bigint, p_session bigint, p_student bigint)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT activity_had_place(p_school, p_session, p_student) AND (EXISTS (
    SELECT 1 FROM activities_activitymark m
     WHERE m.school_id = p_school AND m.session_id = p_session AND m.student_id = p_student
  ) OR EXISTS (
    SELECT 1 FROM activities_activitysession s
     CROSS JOIN LATERAL activity_students(p_school, s.activity_id,
       least(s."on", (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)) of_day
     WHERE s.school_id = p_school AND s.id = p_session AND of_day.student_id = p_student))
$$;
"""


class Migration(migrations.Migration):
    dependencies = [("activities", "0006_attendance_and_points_rules")]

    operations = [
        migrations.RunSQL(TAKES_PART_UP, as_written(RULES.POINTS_UP, "activity_takes_part")),
    ]
