from django.db import migrations

# As question_subject_is_active (0001), also when a draft moves to another subject.
UP = """
CREATE FUNCTION onlinetest_subject_is_active() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM schools_subject s
    WHERE s.school_id = NEW.school_id AND s.id = NEW.subject_id AND s.is_active
    FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a test is written for an active subject' USING ERRCODE = '23514',
      CONSTRAINT = 'onlinetest_subject_is_active';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER onlinetest_subject_is_active BEFORE INSERT OR UPDATE OF subject_id
  ON online_tests_onlinetest FOR EACH ROW EXECUTE FUNCTION onlinetest_subject_is_active();
"""
DOWN = """
DROP TRIGGER onlinetest_subject_is_active ON online_tests_onlinetest;
DROP FUNCTION onlinetest_subject_is_active();
"""


class Migration(migrations.Migration):
    dependencies = [("online_tests", "0002_online_tests")]

    operations = [migrations.RunSQL(UP, DOWN)]
