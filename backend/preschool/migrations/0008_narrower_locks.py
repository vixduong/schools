from importlib import import_module

from django.db import migrations

# 0006 made a hand-over hold every link of the child. A teacher's own may be one of them, and the
# deactivation of that teacher holds their Membership, which the hand-over names as `by`, and waits
# for the link: a deadlock. Now it holds the Membership and the links of who answers for the person
# and of who has the phone named, and no other; the Memberships first, as every path.
RULES = import_module("preschool.migrations.0004_pick_up_rules")
NAMED = import_module("preschool.migrations.0006_who_is_named_is_asked_too").NAMED_UP
as_written = import_module("grades.migrations.0008_semester_lock_review_fixes").as_written


def of_0006(name):
    body = NAMED[NAMED.index(f"CREATE OR REPLACE FUNCTION {name}(") :]
    return body[: body.index("$$;") + 3]


ONE_LINK = "PERFORM pickup_lock_guardian(p_school, answers_for, p_student);"
assert ONE_LINK in of_0006("handover_refusal")

UP = f"""
CREATE FUNCTION pickup_lock_named(p_school bigint, p_member bigint, p_phone text, p_student bigint)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  members bigint[] := ARRAY(SELECT m.id FROM accounts_membership m
    JOIN accounts_account a ON a.id = m.account_id
    WHERE m.school_id = p_school AND (m.id = p_member OR a.phone = p_phone));
BEGIN
  PERFORM 1 FROM accounts_membership m
    WHERE m.school_id = p_school AND m.id = ANY (members) ORDER BY m.id FOR SHARE;
  PERFORM 1 FROM schools_guardianlink g
    WHERE g.school_id = p_school AND g.student_id = p_student AND g.membership_id = ANY (members)
    ORDER BY g.id FOR SHARE;
END $$;
{
    of_0006("handover_refusal").replace(
        ONE_LINK, "PERFORM pickup_lock_named(p_school, answers_for, named_phone, p_student);"
    )
}
{as_written(RULES.SHARED_UP, "pickup_lock_guardian")}
"""
DOWN = f"""
{of_0006("pickup_lock_guardian")}
{of_0006("handover_refusal")}
DROP FUNCTION pickup_lock_named(bigint, bigint, text, bigint);
"""


class Migration(migrations.Migration):
    dependencies = [("preschool", "0007_merge_daily_log_and_pick_up")]

    operations = [migrations.RunSQL(UP, DOWN)]
