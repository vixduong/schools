from importlib import import_module

from django.db import migrations

# Who a child is handed to (docs/slices/6-slice-5.md), reported like constraints (23514). "Today" is
# the School's day, not the database session's (UTC).
#
# Each `…_refusal` takes its locks and gives the name of the rule that refuses, or NULL. The API
# asks it before it writes and the trigger asks it again: the database logs a statement it refuses,
# and there it would quote a name and a phone.
#
# Lock order: student, day attendance, the row of the list or the permission, Membership, Guardian
# link. A hand-over reads the child FOR SHARE; who changes the child's list, bars or permissions
# takes the child FOR NO KEY UPDATE, so they take turns with it and with one another. A withdrawal
# and an ending take their own row alone. The enrollment is read without a lock (a class change
# holds it and then takes the student): nothing rests on it, a hand-over asks for the day's mark.
# Each check is a statement of its own after the lock, so it sees what the other one committed.
SHARED_UP = """
CREATE FUNCTION pickup_today() RETURNS date LANGUAGE sql STABLE AS $$
  SELECT (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
$$;

CREATE FUNCTION pickup_refuse(p_rule text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_rule IS NOT NULL THEN
    RAISE EXCEPTION 'this is not allowed: %', p_rule USING ERRCODE = '23514', CONSTRAINT = p_rule;
  END IF;
END $$;

-- The School said that this member does not collect the child: a bar, or the link itself.
CREATE FUNCTION pickup_is_barred(p_school bigint, p_member bigint, p_student bigint)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM preschool_pickupbar b
      WHERE b.school_id = p_school AND b.student_id = p_student AND b.guardian_id = p_member
        AND b.from_on <= pickup_today() AND b.ended_on IS NULL)
    OR EXISTS (SELECT 1 FROM schools_guardianlink g
      WHERE g.school_id = p_school AND g.student_id = p_student AND g.membership_id = p_member
        AND g.valid_from <= pickup_today()
        AND (g.valid_to IS NULL OR g.valid_to >= pickup_today()) AND NOT g.may_collect)
$$;

-- May this member collect the child today as their Guardian, and so say who else does? The member
-- is asked for too: a deactivated one's link still holds on its last day.
CREATE FUNCTION pickup_guardian_may(p_school bigint, p_member bigint, p_student bigint)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM schools_guardianlink g
      JOIN accounts_membership m ON m.school_id = g.school_id AND m.id = g.membership_id
      WHERE g.school_id = p_school AND g.student_id = p_student AND g.membership_id = p_member
        AND g.valid_from <= pickup_today()
        AND (g.valid_to IS NULL OR g.valid_to >= pickup_today()) AND m.status = 'active')
    AND NOT pickup_is_barred(p_school, p_member, p_student)
$$;

CREATE FUNCTION pickup_lock_guardian(p_school bigint, p_member bigint, p_student bigint)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM accounts_membership m
    WHERE m.school_id = p_school AND m.id = p_member FOR SHARE;
  PERFORM 1 FROM schools_guardianlink g
    WHERE g.school_id = p_school AND g.membership_id = p_member AND g.student_id = p_student
    ORDER BY g.id FOR SHARE;
END $$;

-- Takes the child for a change of who may collect them. Is the child in a Preschool class today?
CREATE FUNCTION pickup_take_child(p_school bigint, p_student bigint) RETURNS boolean
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM schools_student s
    WHERE s.school_id = p_school AND s.id = p_student FOR NO KEY UPDATE;
  RETURN EXISTS (SELECT 1 FROM schools_enrollment e
    JOIN schools_schoolclass c ON c.school_id = e.school_id AND c.id = e.school_class_id
    JOIN schools_grade gr ON gr.school_id = c.school_id AND gr.id = c.grade_id
    JOIN schools_level l ON l.school_id = gr.school_id AND l.id = gr.level_id
    WHERE e.school_id = p_school AND e.student_id = p_student AND l.kind = 'preschool'
      AND e.valid_from <= pickup_today()
      AND (e.valid_to IS NULL OR e.valid_to >= pickup_today()));
END $$;

-- What ends, ends today and once.
CREATE FUNCTION pickup_ended_once() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.ended_on IS NOT NULL OR NEW.ended_on IS NULL THEN
    PERFORM pickup_refuse(TG_ARGV[0]);
  END IF;
  NEW.ended_on := pickup_today();
  RETURN NEW;
END $$;
"""
SHARED_DOWN = """
DROP FUNCTION pickup_ended_once();
DROP FUNCTION pickup_take_child(bigint, bigint);
DROP FUNCTION pickup_lock_guardian(bigint, bigint, bigint);
DROP FUNCTION pickup_guardian_may(bigint, bigint, bigint);
DROP FUNCTION pickup_is_barred(bigint, bigint, bigint);
DROP FUNCTION pickup_refuse(text);
DROP FUNCTION pickup_today();
"""

# A Guardian lists somebody from today on. A teacher of the child's class does so on a Guardian's
# word, from tomorrow on: at the door only a Guardian's permission for the day helps.
COLLECTOR_UP = """
CREATE FUNCTION collector_refusal(p_school bigint, p_student bigint, p_added_by bigint, p_from date)
RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  IF p_from < pickup_today() THEN RETURN 'collector_from_today'; END IF;
  IF NOT pickup_take_child(p_school, p_student) THEN RETURN 'collector_preschool_child'; END IF;
  PERFORM pickup_lock_guardian(p_school, p_added_by, p_student);
  IF pickup_guardian_may(p_school, p_added_by, p_student) THEN RETURN NULL; END IF;
  IF pickup_is_barred(p_school, p_added_by, p_student) OR NOT EXISTS (
      SELECT 1 FROM accounts_roleassignment r
        JOIN schools_enrollment e ON e.school_id = r.school_id
          AND e.school_class_id = r.school_class_id
       WHERE r.school_id = p_school AND r.membership_id = p_added_by
         AND r.role = 'homeroom_teacher' AND e.student_id = p_student
         AND pickup_today() >= greatest(r.valid_from, e.valid_from)
         AND (r.valid_to IS NULL OR r.valid_to >= pickup_today())
         AND (e.valid_to IS NULL OR e.valid_to >= pickup_today())) THEN
    RETURN 'collector_adder_may';
  END IF;
  RETURN CASE WHEN p_from = pickup_today() THEN 'collector_by_the_school_from_tomorrow' END;
END $$;

CREATE FUNCTION collector_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pickup_refuse(CASE WHEN NEW.ended_on IS NOT NULL THEN 'collector_ended_once'
    ELSE collector_refusal(NEW.school_id, NEW.student_id, NEW.added_by_id, NEW.from_on) END);
  RETURN NEW;
END $$;
CREATE TRIGGER collector_rules BEFORE INSERT ON preschool_collector
  FOR EACH ROW EXECUTE FUNCTION collector_rules();
CREATE TRIGGER collector_ended_once BEFORE UPDATE ON preschool_collector
  FOR EACH ROW EXECUTE FUNCTION pickup_ended_once('collector_ended_once');
"""
COLLECTOR_DOWN = """
DROP TRIGGER collector_ended_once ON preschool_collector;
DROP TRIGGER collector_rules ON preschool_collector;
DROP FUNCTION collector_rules();
DROP FUNCTION collector_refusal(bigint, bigint, bigint, date);
"""

BAR_UP = """
CREATE FUNCTION pickup_bar_refusal(p_school bigint, p_student bigint, p_guardian bigint)
RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  IF NOT pickup_take_child(p_school, p_student) THEN RETURN 'pickupbar_preschool_child'; END IF;
  RETURN CASE WHEN p_guardian IS NOT NULL AND NOT EXISTS (SELECT 1 FROM schools_guardianlink g
      WHERE g.school_id = p_school AND g.student_id = p_student AND g.membership_id = p_guardian
        AND (g.valid_to IS NULL OR g.valid_to >= pickup_today()))
    THEN 'pickupbar_guardian_is_linked' END;
END $$;

CREATE FUNCTION pickupbar_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pickup_refuse(CASE WHEN NEW.ended_on IS NOT NULL THEN 'pickupbar_ended_once'
    ELSE pickup_bar_refusal(NEW.school_id, NEW.student_id, NEW.guardian_id) END);
  RETURN NEW;
END $$;
CREATE TRIGGER pickupbar_rules BEFORE INSERT ON preschool_pickupbar
  FOR EACH ROW EXECUTE FUNCTION pickupbar_rules();
CREATE TRIGGER pickupbar_ended_once BEFORE UPDATE ON preschool_pickupbar
  FOR EACH ROW EXECUTE FUNCTION pickup_ended_once('pickupbar_ended_once');
"""
BAR_DOWN = """
DROP TRIGGER pickupbar_ended_once ON preschool_pickupbar;
DROP TRIGGER pickupbar_rules ON preschool_pickupbar;
DROP FUNCTION pickupbar_rules();
DROP FUNCTION pickup_bar_refusal(bigint, bigint, bigint);
"""

# A hand-over holds the permission it uses FOR SHARE until it commits: the withdrawal of it waits,
# and then finds it used.
PERMISSION_UP = """
CREATE FUNCTION day_permission_refusal(p_school bigint, p_student bigint, p_given_by bigint,
                                       p_on date)
RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  IF p_on NOT BETWEEN pickup_today() AND pickup_today() + 14 THEN
    RETURN 'daypermission_within_14_days';
  END IF;
  IF NOT pickup_take_child(p_school, p_student) THEN RETURN 'daypermission_preschool_child'; END IF;
  PERFORM pickup_lock_guardian(p_school, p_given_by, p_student);
  RETURN CASE WHEN NOT pickup_guardian_may(p_school, p_given_by, p_student)
    THEN 'daypermission_giver_may' END;
END $$;

CREATE FUNCTION daypermission_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM pickup_refuse(CASE WHEN NEW.withdrawn_at IS NOT NULL THEN 'daypermission_withdrawn_once'
      ELSE day_permission_refusal(NEW.school_id, NEW.student_id, NEW.given_by_id, NEW."on") END);
  ELSE
    PERFORM pickup_refuse(CASE
      WHEN OLD.withdrawn_at IS NOT NULL OR NEW.withdrawn_at IS NULL
        THEN 'daypermission_withdrawn_once'
      WHEN EXISTS (SELECT 1 FROM preschool_handover h
          WHERE h.school_id = NEW.school_id AND h.permission_id = NEW.id)
        THEN 'daypermission_not_used' END);
    NEW.withdrawn_at := now();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER daypermission_rules BEFORE INSERT OR UPDATE ON preschool_daypermission
  FOR EACH ROW EXECUTE FUNCTION daypermission_rules();
"""
PERMISSION_DOWN = """
DROP TRIGGER daypermission_rules ON preschool_daypermission;
DROP FUNCTION daypermission_rules();
DROP FUNCTION day_permission_refusal(bigint, bigint, bigint, date);
"""

# Whoever is named must be somebody who may collect this child now. Who is on the list stands
# without the one who added them, unless the School bars that one; a permission falls with its giver.
HAND_OVER_UP = """
CREATE FUNCTION handover_refusal(p_school bigint, p_student bigint, p_on date, p_guardian bigint,
                                 p_collector bigint, p_permission bigint, p_corrects bigint)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  answers_for bigint;
BEGIN
  IF p_on <> pickup_today() THEN RETURN 'handover_is_today'; END IF;
  IF num_nonnulls(p_guardian, p_collector, p_permission) <> 1 THEN
    RETURN 'handover_names_one';
  END IF;
  PERFORM 1 FROM schools_student s
    WHERE s.school_id = p_school AND s.id = p_student FOR SHARE;
  PERFORM 1 FROM preschool_dayattendance a
    WHERE a.school_id = p_school AND a.student_id = p_student AND a."on" = p_on
      AND a.status = 'present'
    FOR SHARE;
  IF NOT FOUND THEN RETURN 'handover_child_is_present'; END IF;

  IF p_corrects IS NULL THEN
    IF EXISTS (SELECT 1 FROM preschool_handover h
        WHERE h.school_id = p_school AND h.student_id = p_student AND h."on" = p_on) THEN
      RETURN 'handover_once_per_child_day';
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM preschool_handover h
      WHERE h.school_id = p_school AND h.id = p_corrects AND h.student_id = p_student
        AND h."on" = p_on) THEN
    RETURN 'handover_corrects_the_days';
  ELSIF EXISTS (SELECT 1 FROM preschool_handover h
      WHERE h.school_id = p_school AND h.corrects_id = p_corrects) THEN
    RETURN 'handover_corrected_once';
  END IF;

  IF p_guardian IS NOT NULL THEN
    answers_for := p_guardian;
  ELSIF p_collector IS NOT NULL THEN
    SELECT c.added_by_id INTO answers_for FROM preschool_collector c
      WHERE c.school_id = p_school AND c.id = p_collector AND c.student_id = p_student
        AND c.from_on <= p_on AND c.ended_on IS NULL
      FOR SHARE;
  ELSE
    SELECT p.given_by_id INTO answers_for FROM preschool_daypermission p
      WHERE p.school_id = p_school AND p.id = p_permission AND p.student_id = p_student
        AND p."on" = p_on AND p.withdrawn_at IS NULL
      FOR SHARE;
    IF EXISTS (SELECT 1 FROM preschool_handover h
        WHERE h.school_id = p_school AND h.permission_id = p_permission) THEN
      RETURN 'handover_permission_once';
    END IF;
  END IF;
  IF answers_for IS NULL THEN RETURN 'handover_may_collect'; END IF;
  PERFORM pickup_lock_guardian(p_school, answers_for, p_student);
  IF p_collector IS NOT NULL THEN
    IF pickup_is_barred(p_school, answers_for, p_student) THEN RETURN 'handover_may_collect'; END IF;
  ELSIF NOT pickup_guardian_may(p_school, answers_for, p_student) THEN
    RETURN 'handover_may_collect';
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION handover_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pickup_refuse(handover_refusal(NEW.school_id, NEW.student_id, NEW."on", NEW.guardian_id,
                                         NEW.collector_id, NEW.permission_id, NEW.corrects_id));
  NEW."time" := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::time(0);
  RETURN NEW;
END $$;
CREATE TRIGGER handover_rules BEFORE INSERT ON preschool_handover
  FOR EACH ROW EXECUTE FUNCTION handover_rules();
"""
HAND_OVER_DOWN = """
DROP TRIGGER handover_rules ON preschool_handover;
DROP FUNCTION handover_rules();
DROP FUNCTION handover_refusal(bigint, bigint, date, bigint, bigint, bigint, bigint);
"""

# Undone first, before the hand-overs go: down stops here while an age group exists, as 0002.
BEFORE_GOING_BACK = import_module("preschool.migrations.0002_going_back_keeps_the_marks").DOWN


class Migration(migrations.Migration):
    dependencies = [("preschool", "0003_pick_up")]

    operations = [
        migrations.RunSQL(SHARED_UP, SHARED_DOWN),
        migrations.RunSQL(COLLECTOR_UP, COLLECTOR_DOWN),
        migrations.RunSQL(BAR_UP, BAR_DOWN),
        migrations.RunSQL(PERMISSION_UP, PERMISSION_DOWN),
        migrations.RunSQL(HAND_OVER_UP, HAND_OVER_DOWN),
        migrations.RunSQL(migrations.RunSQL.noop, BEFORE_GOING_BACK),
    ]
