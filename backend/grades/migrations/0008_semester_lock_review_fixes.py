from importlib import import_module

from django.db import migrations

# Review fixes of the semester lock (docs/slices/1b-slice-2.md). Down puts back the functions of
# 0005 and 0007 as written there: neither file is ever edited.
SEMESTER_LOCK = import_module("grades.migrations.0007_semester_lock")
CARRIED = import_module("grades.migrations.0005_carried_results")

# A cleared cell is no score: the latest entry of each cell counts.
# `semester_hold` is what a write to a book asks: it holds the class FOR SHARE to the end of the
# transaction, so it and a lock take turns, then reads in a statement of its own.
HELPERS_UP = """
CREATE FUNCTION gradebook_has_score(p_school bigint, p_gradebook bigint)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM (
      SELECT DISTINCT ON (e.column_id, e.student_id) e.value, e.result
        FROM grades_gradebookcolumn c
        JOIN grades_scoreentry e ON e.school_id = c.school_id AND e.column_id = c.id
       WHERE c.school_id = p_school AND c.gradebook_id = p_gradebook
       ORDER BY e.column_id, e.student_id, e.entered_at DESC, e.id DESC) latest
     WHERE latest.value IS NOT NULL OR latest.result IS NOT NULL)
$$;

CREATE FUNCTION semester_hold(p_school bigint, p_class bigint, p_term bigint)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM schools_schoolclass c
    WHERE c.school_id = p_school AND c.id = p_class
    FOR SHARE;
  RETURN semester_is_locked(p_school, p_class, p_term);
END $$;
"""
HELPERS_DOWN = """
DROP FUNCTION semester_hold(bigint, bigint, bigint);
DROP FUNCTION gradebook_has_score(bigint, bigint);
"""

# The teacher's Membership must be active only while the day is the School's today: one who left
# after the term ended still taught it.
RULES_UP = """
CREATE OR REPLACE FUNCTION semester_subjects(p_school bigint, p_class bigint, p_term bigint)
RETURNS TABLE (subject_id bigint, gradebook_id bigint, state text) LANGUAGE sql STABLE AS $$
  WITH asked AS (
    SELECT t.school_year_id, c.grade_id, least(d.today, t.ends_on) AS day, d.today
      FROM schools_term t
      JOIN schools_schoolclass c
        ON c.school_id = t.school_id AND c.school_year_id = t.school_year_id
     CROSS JOIN (SELECT (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS today) d
     WHERE t.school_id = p_school AND t.id = p_term AND c.id = p_class
  ), loads AS (
    SELECT l.subject_id FROM schools_subjectload l
      JOIN asked a ON a.school_year_id = l.school_year_id AND a.grade_id = l.grade_id
     WHERE l.school_id = p_school
  ), taught AS (
    SELECT DISTINCT r.subject_id FROM accounts_roleassignment r
      JOIN accounts_membership m ON m.school_id = r.school_id AND m.id = r.membership_id
      JOIN asked a ON r.valid_from <= a.day AND (r.valid_to IS NULL OR r.valid_to >= a.day)
       AND (m.status = 'active' OR a.day < a.today)
     WHERE r.school_id = p_school AND r.school_class_id = p_class
       AND r.role = 'subject_teacher' AND r.status = 'active'
  ), books AS (
    SELECT g.id, g.subject_id, g.status FROM grades_gradebook g
     WHERE g.school_id = p_school AND g.school_class_id = p_class AND g.term_id = p_term
  )
  SELECT s.subject_id, b.id,
    CASE
      WHEN b.id IS NULL THEN
        CASE WHEN l.subject_id IS NULL THEN 'no_load'
             WHEN t.subject_id IS NULL THEN 'not_taught'
             ELSE 'not_opened' END
      WHEN b.status = 'draft' AND (l.subject_id IS NULL OR t.subject_id IS NULL)
           AND NOT gradebook_has_score(p_school, b.id) THEN 'unused'
      ELSE b.status
    END
  FROM (SELECT subject_id FROM loads
        UNION SELECT subject_id FROM taught
        UNION SELECT subject_id FROM books) s
  LEFT JOIN loads l ON l.subject_id = s.subject_id
  LEFT JOIN taught t ON t.subject_id = s.subject_id
  LEFT JOIN books b ON b.subject_id = s.subject_id
$$;

CREATE OR REPLACE FUNCTION semesterlockstep_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  locked boolean;
  refused text;
BEGIN
  PERFORM 1 FROM schools_schoolclass c
    WHERE c.school_id = NEW.school_id AND c.id = NEW.school_class_id
    FOR NO KEY UPDATE;
  locked := semester_own_lock(NEW.school_id, NEW.school_class_id, NEW.term_id);
  IF (NEW.action = 'lock' AND locked) OR (NEW.action = 'unlock' AND NOT locked) THEN
    refused := 'semesterlockstep_in_turn';
  ELSIF NEW.action = 'lock' AND (
      EXISTS (SELECT 1 FROM semester_subjects(NEW.school_id, NEW.school_class_id, NEW.term_id) s
               WHERE s.state IN ('draft', 'submitted', 'not_opened'))
      OR NOT EXISTS (
          SELECT 1 FROM semester_subjects(NEW.school_id, NEW.school_class_id, NEW.term_id) s
           WHERE s.state = 'approved')) THEN
    refused := 'semesterlockstep_gradebooks_approved';
  ELSIF NEW.action = 'lock' AND EXISTS (
      SELECT 1 FROM schools_term t
        JOIN schools_term earlier ON earlier.school_id = t.school_id
         AND earlier.school_year_id = t.school_year_id AND earlier.ends_on < t.starts_on
        JOIN grades_gradebook g ON g.school_id = t.school_id AND g.term_id = earlier.id
         AND g.school_class_id = NEW.school_class_id
       WHERE t.school_id = NEW.school_id AND t.id = NEW.term_id
         AND gradebook_has_score(NEW.school_id, g.id)
         AND NOT semester_own_lock(NEW.school_id, NEW.school_class_id, earlier.id)) THEN
    refused := 'semesterlockstep_earlier_term_open';
  ELSIF NEW.action = 'unlock' AND EXISTS (
      SELECT 1 FROM schools_term t
        JOIN schools_term later ON later.school_id = t.school_id
         AND later.school_year_id = t.school_year_id AND later.starts_on > t.ends_on
       WHERE t.school_id = NEW.school_id AND t.id = NEW.term_id
         AND semester_own_lock(NEW.school_id, NEW.school_class_id, later.id)) THEN
    refused := 'semesterlockstep_later_term_locked';
  END IF;
  IF refused IS NOT NULL THEN
    RAISE EXCEPTION 'the semester lock refuses this step' USING ERRCODE = '23514',
      CONSTRAINT = refused;
  END IF;
  RETURN NEW;
END $$;
"""

# Nothing of a book changes under a lock: every step, a score, a release, a carried result. A score
# takes the class before `scoreentry_student_in_class` takes the enrollment (triggers fire by
# name): the other way round it would deadlock with a lock and the closing of a school year.
GUARDS_UP = """
DROP TRIGGER gradebookstep_semester_open ON grades_gradebookstep;
CREATE TRIGGER gradebookstep_semester_open BEFORE INSERT ON grades_gradebookstep
  FOR EACH ROW EXECUTE FUNCTION gradebookstep_semester_open();

CREATE FUNCTION scoreentry_semester_open() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  book grades_gradebook%ROWTYPE;
BEGIN
  SELECT g.* INTO book FROM grades_gradebookcolumn c
      JOIN grades_gradebook g ON g.school_id = c.school_id AND g.id = c.gradebook_id
    WHERE c.school_id = NEW.school_id AND c.id = NEW.column_id;
  IF semester_hold(NEW.school_id, book.school_class_id, book.term_id) THEN
    RAISE EXCEPTION 'the semester is locked' USING ERRCODE = '23514',
      CONSTRAINT = 'scoreentry_semester_open';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER scoreentry_semester_open BEFORE INSERT ON grades_scoreentry
  FOR EACH ROW EXECUTE FUNCTION scoreentry_semester_open();

CREATE FUNCTION gradebookcolumn_semester_open() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  book grades_gradebook%ROWTYPE;
BEGIN
  SELECT * INTO book FROM grades_gradebook g
    WHERE g.school_id = NEW.school_id AND g.id = NEW.gradebook_id;
  IF semester_hold(NEW.school_id, book.school_class_id, book.term_id) THEN
    RAISE EXCEPTION 'the semester is locked' USING ERRCODE = '23514',
      CONSTRAINT = 'gradebookcolumn_semester_open';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER gradebookcolumn_semester_open BEFORE UPDATE ON grades_gradebookcolumn
  FOR EACH ROW EXECUTE FUNCTION gradebookcolumn_semester_open();

CREATE OR REPLACE FUNCTION carriedresult_gradebook_open() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  book grades_gradebook%ROWTYPE;
BEGIN
  FOR book IN
    SELECT g.* FROM grades_gradebook g
      JOIN schools_term t ON t.school_id = g.school_id AND t.id = g.term_id
     WHERE g.school_id = NEW.school_id AND g.term_id = NEW.term_id
       AND g.subject_id = NEW.subject_id
       AND EXISTS (
         SELECT 1 FROM schools_enrollment en
          WHERE en.school_id = g.school_id AND en.student_id = NEW.student_id
            AND en.school_class_id = g.school_class_id
            AND en.valid_from <= t.ends_on
            AND (en.valid_to IS NULL OR en.valid_to >= t.starts_on))
       FOR SHARE OF g
  LOOP
    IF book.status <> 'draft' THEN
      RAISE EXCEPTION 'the gradebook is not a draft' USING ERRCODE = '23514',
        CONSTRAINT = 'carriedresult_gradebook_open';
    END IF;
    IF semester_hold(NEW.school_id, book.school_class_id, book.term_id) THEN
      RAISE EXCEPTION 'the semester is locked' USING ERRCODE = '23514',
        CONSTRAINT = 'carriedresult_gradebook_open';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
"""


def as_written(sql, name):
    """The statement of an earlier migration that created the function, to put it back."""
    body = sql[sql.index(f"CREATE FUNCTION {name}(") :]
    return body[: body.index("$$;") + 3].replace("CREATE", "CREATE OR REPLACE", 1)


RULES_DOWN = "\n".join(
    (
        as_written(SEMESTER_LOCK.FUNCTIONS_UP, "semester_subjects"),
        as_written(SEMESTER_LOCK.RULES_UP, "semesterlockstep_rules"),
    )
)
GUARDS_DOWN = "\n".join(
    (
        as_written(CARRIED.CARRIED_UP, "carriedresult_gradebook_open"),
        """
DROP TRIGGER gradebookcolumn_semester_open ON grades_gradebookcolumn;
DROP FUNCTION gradebookcolumn_semester_open();
DROP TRIGGER scoreentry_semester_open ON grades_scoreentry;
DROP FUNCTION scoreentry_semester_open();
DROP TRIGGER gradebookstep_semester_open ON grades_gradebookstep;
CREATE TRIGGER gradebookstep_semester_open BEFORE INSERT ON grades_gradebookstep
  FOR EACH ROW WHEN (NEW.action = 'reopen') EXECUTE FUNCTION gradebookstep_semester_open();
""",
    )
)


class Migration(migrations.Migration):
    dependencies = [("grades", "0007_semester_lock")]

    operations = [
        migrations.RunSQL(HELPERS_UP, HELPERS_DOWN),
        migrations.RunSQL(RULES_UP, RULES_DOWN),
        migrations.RunSQL(GUARDS_UP, GUARDS_DOWN),
    ]
