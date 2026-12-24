from django.db import migrations

# A Preschool class has no timetable (docs/slices/6-slice-1.md), so no attendance by period either.
# Before `timetableentry_teacher_teaches` by name: the Level is what is at fault.
UP = """
CREATE FUNCTION timetableentry_not_for_preschool() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM refuse_preschool(c.school_id, c.grade_id) FROM schools_schoolclass c
    WHERE c.school_id = NEW.school_id AND c.id = NEW.school_class_id;
  RETURN NEW;
END $$;
CREATE TRIGGER timetableentry_not_for_preschool BEFORE INSERT OR UPDATE OF school_class_id
  ON timetable_timetableentry
  FOR EACH ROW EXECUTE FUNCTION timetableentry_not_for_preschool();
"""
DOWN = """
DROP TRIGGER timetableentry_not_for_preschool ON timetable_timetableentry;
DROP FUNCTION timetableentry_not_for_preschool();
"""


class Migration(migrations.Migration):
    dependencies = [
        ("schools", "0018_preschool_age_groups"),
        ("timetable", "0007_attendance_note_hidden_from_audit"),
    ]

    operations = [migrations.RunSQL(UP, DOWN)]
