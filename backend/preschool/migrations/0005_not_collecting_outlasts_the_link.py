from django.db import migrations

# `pickup_is_barred` (0004) read `may_collect` of a link in force alone: once the link of a Guardian
# who may not collect had ended, those they had listed could collect again. The member's latest link
# to the child says it now, after its end too.
UP = """
CREATE OR REPLACE FUNCTION pickup_is_barred(p_school bigint, p_member bigint, p_student bigint)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM preschool_pickupbar b
      WHERE b.school_id = p_school AND b.student_id = p_student AND b.guardian_id = p_member
        AND b.from_on <= pickup_today() AND b.ended_on IS NULL)
    OR NOT coalesce((SELECT g.may_collect FROM schools_guardianlink g
      WHERE g.school_id = p_school AND g.student_id = p_student AND g.membership_id = p_member
        AND g.valid_from <= pickup_today()
      ORDER BY g.valid_from DESC LIMIT 1), true)
$$;
"""
DOWN = """
CREATE OR REPLACE FUNCTION pickup_is_barred(p_school bigint, p_member bigint, p_student bigint)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM preschool_pickupbar b
      WHERE b.school_id = p_school AND b.student_id = p_student AND b.guardian_id = p_member
        AND b.from_on <= pickup_today() AND b.ended_on IS NULL)
    OR EXISTS (SELECT 1 FROM schools_guardianlink g
      WHERE g.school_id = p_school AND g.student_id = p_student AND g.membership_id = p_member
        AND g.valid_from <= pickup_today()
        AND (g.valid_to IS NULL OR g.valid_to >= pickup_today()) AND NOT g.may_collect)
$$;
"""


class Migration(migrations.Migration):
    dependencies = [("preschool", "0004_pick_up_rules")]

    operations = [migrations.RunSQL(UP, DOWN)]
