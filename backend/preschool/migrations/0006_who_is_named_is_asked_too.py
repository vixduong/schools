from importlib import import_module

from django.db import migrations, models
from django.db.models import Q

# The rules of 0004 asked who listed a person or gave the permission, never who that person is: a
# barred Guardian collected as somebody else's Collector. A hand-over now refuses whoever is named
# with the account phone of a member who was ever linked to the child and may not collect them.
RULES = import_module("preschool.migrations.0004_pick_up_rules")


def before(sql, name):
    """The function `name` as 0004 wrote it."""
    body = sql.split(f"CREATE FUNCTION {name}(")[1].split("END $$;")[0]
    return f"CREATE OR REPLACE FUNCTION {name}({body}END $$;\n"


NAMED_UP = """
CREATE FUNCTION pickup_names_barred(p_school bigint, p_phone text, p_student bigint)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM schools_guardianlink g
      JOIN accounts_membership m ON m.school_id = g.school_id AND m.id = g.membership_id
      JOIN accounts_account a ON a.id = m.account_id
      WHERE g.school_id = p_school AND g.student_id = p_student AND a.phone = p_phone
        AND pickup_is_barred(p_school, g.membership_id, p_student))
$$;

-- Every link of the child, not the member's alone: who is named may be another Guardian.
CREATE OR REPLACE FUNCTION pickup_lock_guardian(p_school bigint, p_member bigint, p_student bigint)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM accounts_membership m
    WHERE m.school_id = p_school AND m.id = p_member FOR SHARE;
  PERFORM 1 FROM schools_guardianlink g
    WHERE g.school_id = p_school AND g.student_id = p_student ORDER BY g.id FOR SHARE;
END $$;

CREATE OR REPLACE FUNCTION handover_refusal(p_school bigint, p_student bigint, p_on date,
                                            p_guardian bigint, p_collector bigint,
                                            p_permission bigint, p_corrects bigint)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  answers_for bigint;
  named_phone text;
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
    SELECT c.added_by_id, c.phone INTO answers_for, named_phone FROM preschool_collector c
      WHERE c.school_id = p_school AND c.id = p_collector AND c.student_id = p_student
        AND c.from_on <= p_on AND c.ended_on IS NULL
      FOR SHARE;
  ELSE
    SELECT p.given_by_id, p.phone INTO answers_for, named_phone FROM preschool_daypermission p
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
  IF pickup_names_barred(p_school, named_phone, p_student) THEN
    RETURN 'handover_may_collect';
  END IF;
  IF p_collector IS NOT NULL THEN
    IF pickup_is_barred(p_school, answers_for, p_student) THEN RETURN 'handover_may_collect'; END IF;
  ELSIF NOT pickup_guardian_may(p_school, answers_for, p_student) THEN
    RETURN 'handover_may_collect';
  END IF;
  RETURN NULL;
END $$;
"""
NAMED_DOWN = (
    before(RULES.HAND_OVER_UP, "handover_refusal")
    + before(RULES.SHARED_UP, "pickup_lock_guardian")
    + "DROP FUNCTION pickup_names_barred(bigint, text, bigint);"
)

# Whose link has ended may be barred too: another Guardian may still name them.
BAR_UP = """
CREATE OR REPLACE FUNCTION pickup_bar_refusal(p_school bigint, p_student bigint, p_guardian bigint)
RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  IF NOT pickup_take_child(p_school, p_student) THEN RETURN 'pickupbar_preschool_child'; END IF;
  RETURN CASE WHEN p_guardian IS NOT NULL AND NOT EXISTS (SELECT 1 FROM schools_guardianlink g
      WHERE g.school_id = p_school AND g.student_id = p_student AND g.membership_id = p_guardian)
    THEN 'pickupbar_guardian_is_linked' END;
END $$;
"""
BAR_DOWN = before(RULES.BAR_UP, "pickup_bar_refusal")

# The School admin reads the audit log and not who collects a child (docs/roles.md, Least data).
AUDIT = """
DROP TRIGGER audit_row_change ON preschool_handover;
CREATE TRIGGER audit_row_change AFTER INSERT OR UPDATE ON preschool_handover
  FOR EACH ROW EXECUTE FUNCTION audit_row_change({});
"""


class Migration(migrations.Migration):
    dependencies = [("preschool", "0005_not_collecting_outlasts_the_link")]

    operations = [
        migrations.RunSQL(NAMED_UP, NAMED_DOWN),
        migrations.RunSQL(BAR_UP, BAR_DOWN),
        migrations.RunSQL(
            AUDIT.format("'guardian_id', 'collector_id', 'permission_id'"), AUDIT.format("")
        ),
        migrations.RemoveConstraint("collector", "collector_once_on_the_list"),
        migrations.AddConstraint(
            "collector",
            models.UniqueConstraint(
                fields=["school", "student", "phone"],
                condition=Q(ended_on__isnull=True),
                name="collector_once_on_the_list",
            ),
        ),
        migrations.RemoveConstraint("daypermission", "daypermission_not_given_twice"),
        migrations.AddConstraint(
            "daypermission",
            models.UniqueConstraint(
                fields=["school", "student", "on", "phone"],
                condition=Q(withdrawn_at__isnull=True),
                name="daypermission_not_given_twice",
            ),
        ),
    ]
