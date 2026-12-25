from importlib import import_module

from django.db import migrations

DOWN = import_module(
    "timetable.migrations.0002_year_keeps_timetable_active_teacher_audit"
).teacher_teaches(True)

# `timetableentry_teacher_teaches` (0002) held the teacher's assignment, then their Membership. A
# change of an assignment, and a deactivation, hold the Membership, then the assignment, so the two
# could deadlock. The Membership is read first now, in a statement of its own, so that the rule,
# which is the same, reads what was waited for.
RULE = "  PERFORM 1 FROM accounts_roleassignment ra"
LOCKED = "FOR SHARE OF ra, m;"
assert DOWN.count(RULE) == DOWN.count(LOCKED) == 1
TEACHER_FIRST = """\
  PERFORM 1 FROM accounts_membership m
    WHERE m.school_id = NEW.school_id AND m.id = NEW.teacher_id
    FOR SHARE;
"""
UP = DOWN.replace(RULE, TEACHER_FIRST + RULE).replace(LOCKED, "FOR SHARE OF ra;")


class Migration(migrations.Migration):
    dependencies = [("timetable", "0008_not_for_preschool")]

    operations = [migrations.RunSQL(UP, DOWN)]
