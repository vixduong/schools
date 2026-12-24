from django.db import migrations

# `onlinetest_lifecycle` (0002) held the author's assignment, then their Membership; a deactivation
# holds them the other way round. Only the foreign key of the step, which waits for the Membership
# before the trigger runs, kept the two from a deadlock. The Membership is held first now, by a
# statement of its own; the rule itself is the same.
UP = r"""
CREATE OR REPLACE FUNCTION onlinetest_lifecycle() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  today date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  step online_tests_onlineteststep%ROWTYPE;
  own boolean;
  said boolean;
  allowed boolean;
  given online_tests_onlinetestclass%ROWTYPE;
  problem text;
BEGIN
  SELECT s.* INTO step FROM online_tests_onlineteststep s
    WHERE s.school_id = NEW.school_id AND s.test_id = NEW.id
    ORDER BY s.id DESC LIMIT 1;
  own := step.by_id = NEW.author_id;
  said := step.comment ~ '\S';
  allowed := CASE OLD.status || '>' || NEW.status
    WHEN 'draft>published' THEN NEW.kind = 'regular' AND own AND NOT said
    WHEN 'draft>submitted' THEN NEW.kind <> 'regular' AND own AND NOT said
    WHEN 'submitted>draft' THEN own <> said  -- taken back, or returned with a comment
    WHEN 'submitted>approved' THEN NOT said
    WHEN 'approved>draft' THEN own AND NOT said
    WHEN 'approved>published' THEN own AND NOT said
    WHEN 'published>withdrawn' THEN said
  END;
  IF (step.at = now() AND step.from_status = OLD.status AND step.to_status = NEW.status
      AND allowed) IS NOT TRUE THEN
    RAISE EXCEPTION 'the status follows a step of the test' USING ERRCODE = '23514',
      CONSTRAINT = 'onlinetest_lifecycle';
  END IF;
  IF NEW.status = 'approved' AND own THEN
    RAISE EXCEPTION 'nobody approves their own test' USING ERRCODE = '23514',
      CONSTRAINT = 'onlinetest_own_approval';
  END IF;
  IF NEW.status <> 'published' THEN
    RETURN NEW;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM online_tests_onlinetestitem i
                  WHERE i.school_id = NEW.school_id AND i.test_id = NEW.id) THEN
    problem := 'onlinetest_without_items';
  ELSIF NOT EXISTS (SELECT 1 FROM online_tests_onlinetestclass c
                     WHERE c.school_id = NEW.school_id AND c.test_id = NEW.id) THEN
    problem := 'onlinetest_without_classes';
  END IF;
  FOR given IN SELECT c.* FROM online_tests_onlinetestclass c
                WHERE c.school_id = NEW.school_id AND c.test_id = NEW.id ORDER BY c.id LOOP
    EXIT WHEN problem IS NOT NULL;
    problem := onlinetestclass_problem(
      NEW, given.school_class_id, given.opens_at, given.closes_at);
    IF problem IS NULL AND given.closes_at <= now() THEN
      problem := 'onlinetest_window_over';
    END IF;
    IF problem IS NULL THEN
      PERFORM 1 FROM accounts_membership m
        WHERE m.school_id = NEW.school_id AND m.id = NEW.author_id
        FOR SHARE;
      PERFORM 1 FROM accounts_roleassignment ra
        JOIN accounts_membership m ON m.school_id = ra.school_id AND m.id = ra.membership_id
        WHERE ra.school_id = NEW.school_id AND ra.membership_id = NEW.author_id
          AND m.status = 'active' AND ra.role = 'subject_teacher' AND ra.status = 'active'
          AND ra.subject_id = NEW.subject_id AND ra.school_class_id = given.school_class_id
          AND ra.valid_from <= today AND (ra.valid_to IS NULL OR ra.valid_to >= today)
        FOR SHARE OF ra;
      IF NOT FOUND THEN
        problem := 'onlinetestclass_taught';
      END IF;
    END IF;
  END LOOP;
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION 'the test cannot be published' USING ERRCODE = '23514', CONSTRAINT = problem;
  END IF;
  RETURN NEW;
END $$;
"""
AUTHOR_FIRST = """\
      PERFORM 1 FROM accounts_membership m
        WHERE m.school_id = NEW.school_id AND m.id = NEW.author_id
        FOR SHARE;
"""
DOWN = UP.replace(AUTHOR_FIRST, "").replace("FOR SHARE OF ra;", "FOR SHARE OF ra, m;")


class Migration(migrations.Migration):
    dependencies = [("online_tests", "0004_attempts")]

    operations = [migrations.RunSQL(UP, DOWN)]
