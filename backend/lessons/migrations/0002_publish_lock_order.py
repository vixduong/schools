from django.db import migrations

# `lessonpublication_rules` (0001) held the author's assignment, then their Membership. A deactivation
# holds the Membership, then the assignment, so the two could deadlock. The Membership is held first
# now, by a statement of its own; the rule itself is the same.
UP = """
CREATE OR REPLACE FUNCTION lessonpublication_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  ending constant text[] := ARRAY['withdrawn_at', 'withdrawn_by_id'];
  given lessons_lesson%ROWTYPE;
  today date;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.withdrawn_at IS NOT NULL
       OR to_jsonb(NEW) - ending IS DISTINCT FROM to_jsonb(OLD) - ending THEN
      RAISE EXCEPTION 'a publication is only withdrawn, once' USING ERRCODE = '23514',
        CONSTRAINT = 'lessonpublication_frozen';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.withdrawn_at IS NOT NULL THEN
    RAISE EXCEPTION 'a publication starts in force' USING ERRCODE = '23514',
      CONSTRAINT = 'lessonpublication_frozen';
  END IF;

  SELECT l.* INTO given FROM lessons_lesson l
    WHERE l.school_id = NEW.school_id AND l.id = NEW.lesson_id
    FOR NO KEY UPDATE;
  today := (clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  PERFORM 1 FROM schools_schoolyear y
    JOIN schools_schoolclass c ON c.school_id = y.school_id AND c.school_year_id = y.id
    WHERE c.school_id = NEW.school_id AND c.id = NEW.school_class_id
      AND today BETWEEN y.starts_on AND y.ends_on
    FOR SHARE OF y;
  IF FOUND THEN
    PERFORM 1 FROM schools_schoolclass c
      JOIN schools_grade g ON g.school_id = c.school_id AND g.id = c.grade_id
      WHERE c.school_id = NEW.school_id AND c.id = NEW.school_class_id
        AND g.number = given.grade_number
      FOR SHARE OF c, g;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the class is not of the Grade of the lesson or not of this year'
      USING ERRCODE = '23514', CONSTRAINT = 'lessonpublication_fits';
  END IF;
  PERFORM 1 FROM accounts_membership m
    WHERE m.school_id = NEW.school_id AND m.id = NEW.by_id
    FOR SHARE;
  PERFORM 1 FROM accounts_roleassignment ra
    JOIN accounts_membership m ON m.school_id = ra.school_id AND m.id = ra.membership_id
    WHERE ra.school_id = NEW.school_id AND ra.membership_id = NEW.by_id
      AND NEW.by_id = given.author_id
      AND m.status = 'active' AND ra.role = 'subject_teacher' AND ra.status = 'active'
      AND ra.subject_id = given.subject_id AND ra.school_class_id = NEW.school_class_id
      AND ra.valid_from <= today AND (ra.valid_to IS NULL OR ra.valid_to >= today)
    FOR SHARE OF ra;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the author does not teach the subject in the class' USING ERRCODE = '23514',
      CONSTRAINT = 'lessonpublication_taught';
  END IF;
  RETURN NEW;
END $$;
"""
AUTHOR_FIRST = """\
  PERFORM 1 FROM accounts_membership m
    WHERE m.school_id = NEW.school_id AND m.id = NEW.by_id
    FOR SHARE;
"""
DOWN = UP.replace(AUTHOR_FIRST, "").replace("FOR SHARE OF ra;", "FOR SHARE OF ra, m;")


class Migration(migrations.Migration):
    dependencies = [("lessons", "0001_lessons")]

    operations = [migrations.RunSQL(UP, DOWN)]
