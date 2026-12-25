from importlib import import_module

from django.db import migrations

BEFORE = import_module("activities.migrations.0003_part_a_review_fixes").STUDENTS_UP
HOLDS_DOWN = BEFORE[BEFORE.index("CREATE OR REPLACE FUNCTION activity_holds(") :]

# `activity_holds` (0003) read one student at a time, so a queue was read in the order they asked. An
# import holds its students in the order of their ids, so the two could deadlock. The student and all
# who wait are read first now, by id: who asks, or consents, moves the queue in the same transaction.
# The caller holds the activity, so nobody joins the queue meanwhile. The answer is the same.
HOLDS_UP = """
CREATE OR REPLACE FUNCTION activity_holds(p_school bigint, p_activity bigint, p_student bigint)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM schools_schoolyear y WHERE y.school_id = p_school ORDER BY y.id FOR KEY SHARE;
  PERFORM 1 FROM schools_student s
    WHERE s.school_id = p_school AND (s.id = p_student OR s.id IN (
      SELECT r.student_id FROM activities_registration r
       WHERE r.school_id = p_school AND r.activity_id = p_activity AND r.status = 'waiting'))
    ORDER BY s.id FOR KEY SHARE;
  PERFORM 1 FROM schools_enrollment e
    WHERE e.school_id = p_school AND e.student_id = p_student ORDER BY e.id FOR SHARE;
  RETURN EXISTS (
    SELECT 1 FROM activity_students(p_school, p_activity) s WHERE s.student_id = p_student);
END $$;
"""


class Migration(migrations.Migration):
    dependencies = [("activities", "0007_marked_students_stay")]

    operations = [migrations.RunSQL(HOLDS_UP, HOLDS_DOWN)]
