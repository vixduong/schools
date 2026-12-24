from django.db import migrations

# `transfer_giver_may` (0009) read the member, then the student. A change of a student's record holds
# the student, then the member who signs in as them (schools 0008), so the two could deadlock. The
# student is read first now; the rule itself is the same.
UP = """
CREATE OR REPLACE FUNCTION transfer_giver_may(
  p_school bigint, p_student bigint, p_member bigint, p_as text)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE
  today date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
BEGIN
  IF p_as = 'self' THEN
    PERFORM 1 FROM schools_student s
      WHERE s.school_id = p_school AND s.id = p_student AND s.membership_id = p_member
        AND s.date_of_birth <= today - interval '18 years'
      FOR SHARE;
    IF NOT FOUND THEN RETURN false; END IF;
  END IF;
  PERFORM 1 FROM accounts_membership m
    WHERE m.school_id = p_school AND m.id = p_member AND m.status = 'active'
    FOR SHARE;
  IF FOUND AND p_as <> 'self' THEN
    PERFORM 1 FROM schools_guardianlink g
      WHERE g.school_id = p_school AND g.membership_id = p_member AND g.student_id = p_student
        AND g.valid_from <= today AND (g.valid_to IS NULL OR g.valid_to >= today)
      FOR SHARE;
  END IF;
  RETURN FOUND;
END $$;
"""
DOWN = """
CREATE OR REPLACE FUNCTION transfer_giver_may(
  p_school bigint, p_student bigint, p_member bigint, p_as text)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE
  today date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
BEGIN
  PERFORM 1 FROM accounts_membership m
    WHERE m.school_id = p_school AND m.id = p_member AND m.status = 'active'
    FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_as = 'guardian' THEN
    PERFORM 1 FROM schools_guardianlink g
      WHERE g.school_id = p_school AND g.membership_id = p_member AND g.student_id = p_student
        AND g.valid_from <= today AND (g.valid_to IS NULL OR g.valid_to >= today)
      FOR SHARE;
  ELSE
    PERFORM 1 FROM schools_student s
      WHERE s.school_id = p_school AND s.id = p_student AND s.membership_id = p_member
        AND s.date_of_birth <= today - interval '18 years'
      FOR SHARE;
  END IF;
  RETURN FOUND;
END $$;
"""


class Migration(migrations.Migration):
    dependencies = [("report_cards", "0009_transfer")]

    operations = [migrations.RunSQL(UP, DOWN)]
