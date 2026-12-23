from importlib import import_module

import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models

from tenancy.rls import composite_fk, enable_tenant_rls

APP_ROLE = settings.APP_DB_USER
assert APP_ROLE.isidentifier(), "unsafe identifier"

# Gradebooks at Primary (docs/slices/2-slice-1.md): their columns, what each takes, and the comment
# per student. Down puts back the functions of 0001 and 0005 as written there: neither file is ever
# edited. The constraint names stay.
GRADEBOOK = import_module("grades.migrations.0001_gradebook_entry")
CARRIED = import_module("grades.migrations.0005_carried_results")
as_written = import_module("grades.migrations.0008_semester_lock_review_fixes").as_written

COLUMN_KINDS = [
    ("regular", "Regular"),
    ("mid_term", "Mid Term"),
    ("end_term", "End Term"),
    ("mid_level", "Mid Level"),
    ("mid_test", "Mid Test"),
    ("end_level", "End Level"),
    ("end_test", "End Test"),
]
CARRIED_KINDS = [*COLUMN_KINDS, ("previous_semester_average", "Previous Semester Average")]
RESULTS = [
    ("pass", "Pass"),
    ("fail", "Fail"),
    ("well_done", "Well Done"),
    ("done", "Done"),
    ("not_done", "Not Done"),
]

# A gradebook is of a Primary, Lower or Upper Secondary class, under a profile version of its Level;
# so the version alone says which Level's rules a book follows.
#
# A Primary book has the levels, one each, and the tests its version gives the subject's code in the
# class's Grade; the subject is held FOR SHARE, as its code decides them. A secondary book has none
# of the four. An unknown kind there is left to `gradebookcolumn_kind_is_known`.
COLUMNS_UP = """
CREATE OR REPLACE FUNCTION gradebook_secondary_level() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM schools_schoolclass c
    JOIN schools_grade gr ON gr.school_id = c.school_id AND gr.id = c.grade_id
    JOIN schools_level l ON l.school_id = gr.school_id AND l.id = gr.level_id
    JOIN schools_assessmentprofileversion v
      ON v.id = NEW.profile_version_id AND v.level_kind = l.kind
    WHERE c.school_id = NEW.school_id AND c.id = NEW.school_class_id
      AND l.kind IN ('primary', 'lower_secondary', 'upper_secondary')
    FOR SHARE OF c, gr, l;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a gradebook is for a Primary or Secondary class, under its Level''s profile'
      USING ERRCODE = '23514', CONSTRAINT = 'gradebook_secondary_level';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION gradebookcolumn_fits_level() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM grades_gradebook g
    JOIN schools_subject s ON s.school_id = g.school_id AND s.id = g.subject_id
    JOIN schools_schoolclass c ON c.school_id = g.school_id AND c.id = g.school_class_id
    JOIN schools_grade gr ON gr.school_id = c.school_id AND gr.id = c.grade_id
    JOIN schools_assessmentprofileversion v ON v.id = g.profile_version_id
    WHERE g.school_id = NEW.school_id AND g.id = NEW.gradebook_id
      AND CASE WHEN v.level_kind <> 'primary'
          THEN NEW.kind NOT IN ('mid_level', 'mid_test', 'end_level', 'end_test')
          ELSE NEW.index = 1 AND CASE NEW.kind
            WHEN 'mid_level' THEN true
            WHEN 'end_level' THEN true
            WHEN 'mid_test' THEN
              v.rules -> 'tests' -> 'mid_term' -> s.primary_code @> to_jsonb(gr.number)
            WHEN 'end_test' THEN
              v.rules -> 'tests' -> 'end_term' -> s.primary_code @> to_jsonb(gr.number)
            ELSE false END
          END
    FOR SHARE OF s;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a gradebook of this Level has no such column' USING ERRCODE = '23514',
      CONSTRAINT = 'gradebookcolumn_fits_level';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER gradebookcolumn_fits_level BEFORE INSERT ON grades_gradebookcolumn
  FOR EACH ROW EXECUTE FUNCTION gradebookcolumn_fits_level();

CREATE FUNCTION subject_primary_code_frozen_by_gradebooks() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.primary_code IS DISTINCT FROM OLD.primary_code AND EXISTS (
       SELECT 1 FROM grades_gradebook g
         JOIN schools_assessmentprofileversion v
           ON v.id = g.profile_version_id AND v.level_kind = 'primary'
        WHERE g.school_id = NEW.school_id AND g.subject_id = NEW.id) THEN
    RAISE EXCEPTION 'a Primary gradebook already uses this subject' USING ERRCODE = '23514',
      CONSTRAINT = 'subject_primary_code_frozen_by_gradebooks';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER subject_primary_code_frozen_by_gradebooks BEFORE UPDATE OF primary_code
  ON schools_subject
  FOR EACH ROW EXECUTE FUNCTION subject_primary_code_frozen_by_gradebooks();
"""
COLUMNS_DOWN = "\n".join(
    (
        """
DROP TRIGGER subject_primary_code_frozen_by_gradebooks ON schools_subject;
DROP FUNCTION subject_primary_code_frozen_by_gradebooks();
DROP TRIGGER gradebookcolumn_fits_level ON grades_gradebookcolumn;
DROP FUNCTION gradebookcolumn_fits_level();
""",
        as_written(GRADEBOOK.GRADEBOOK_UP, "gradebook_secondary_level"),
    )
)

# What a cell takes, by the kind of its column: a level column one of the three levels, a test a
# whole score from 1 to 10, the secondary kinds what the subject's form says, and never a level. An
# empty one clears the cell. A result nobody knows is left to `scoreentry_result_is_known`.
ENTRIES_UP = """
CREATE FUNCTION scoreentry_fits_kind(
    p_kind text, p_assessment text, p_value numeric, p_result text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_kind IN ('mid_level', 'end_level') THEN
      p_value IS NULL AND coalesce(p_result IN ('well_done', 'done', 'not_done'), true)
    WHEN p_kind IN ('mid_test', 'end_test') THEN
      p_result IS NULL AND coalesce(p_value BETWEEN 1 AND 10 AND p_value = trunc(p_value), true)
    WHEN p_assessment = 'scored' THEN p_result IS NULL
    WHEN p_assessment = 'comment_only' THEN
      p_value IS NULL AND coalesce(p_result NOT IN ('well_done', 'done', 'not_done'), true)
    ELSE false END
$$;

CREATE OR REPLACE FUNCTION scoreentry_fits_subject() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM grades_gradebookcolumn c
    JOIN grades_gradebook g ON g.school_id = c.school_id AND g.id = c.gradebook_id
    JOIN schools_subject s ON s.school_id = g.school_id AND s.id = g.subject_id
    WHERE c.school_id = NEW.school_id AND c.id = NEW.column_id
      AND scoreentry_fits_kind(c.kind, s.assessment, NEW.value, NEW.result)
    FOR SHARE OF c, g, s;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the entry has the wrong form for the column' USING ERRCODE = '23514',
      CONSTRAINT = 'scoreentry_fits_subject';
  END IF;
  RETURN NEW;
END $$;
"""
ENTRIES_DOWN = "\n".join(
    (
        as_written(GRADEBOOK.ENTRY_UP, "scoreentry_fits_subject"),
        "DROP FUNCTION scoreentry_fits_kind(text, text, numeric, text);",
    )
)


# A carried result takes what a score entry of its kind does, and its kind is one of the Level of the
# class the student arrived in: no secondary kind and no semester average at Primary, and none of
# the four elsewhere. The arrival is not locked here (the class comes before the enrollment, in
# `carriedresult_gradebook_open`): the class of a period that has begun never changes. A student with
# no arrival is left to `carriedresult_student_arrived_in_term`.
CARRIED_UP = """
CREATE FUNCTION carriedresult_fits_level() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
      SELECT 1 FROM schools_enrollment en
        JOIN schools_term t ON t.school_id = en.school_id AND t.id = NEW.term_id
        JOIN schools_schoolclass c ON c.school_id = en.school_id AND c.id = en.school_class_id
        JOIN schools_grade gr ON gr.school_id = c.school_id AND gr.id = c.grade_id
        JOIN schools_level l ON l.school_id = gr.school_id AND l.id = gr.level_id
       WHERE en.school_id = NEW.school_id AND en.student_id = NEW.student_id
         AND en.reason_started = 'transfer_in'
         AND en.valid_from BETWEEN t.starts_on AND t.ends_on
         AND (l.kind = 'primary')
             <> (NEW.kind IN ('mid_level', 'mid_test', 'end_level', 'end_test'))) THEN
    RAISE EXCEPTION 'the student''s Level has no such result' USING ERRCODE = '23514',
      CONSTRAINT = 'carriedresult_fits_level';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER carriedresult_fits_level BEFORE INSERT ON grades_carriedresult
  FOR EACH ROW EXECUTE FUNCTION carriedresult_fits_level();

CREATE OR REPLACE FUNCTION carriedresult_fits_subject() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM schools_subject s
    WHERE s.school_id = NEW.school_id AND s.id = NEW.subject_id
      AND scoreentry_fits_kind(NEW.kind, s.assessment, NEW.value, NEW.result)
    FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the result has the wrong form for its kind' USING ERRCODE = '23514',
      CONSTRAINT = 'carriedresult_fits_subject';
  END IF;
  RETURN NEW;
END $$;
"""
CARRIED_DOWN = "\n".join(
    (
        as_written(CARRIED.CARRIED_UP, "carriedresult_fits_subject"),
        """
DROP TRIGGER carriedresult_fits_level ON grades_carriedresult;
DROP FUNCTION carriedresult_fits_level();
""",
    )
)

# A comment has the guards of a score entry. The gradebook, then its class, then the enrollment are
# held, in the order a score entry takes them.
COMMENT_UP = """
CREATE FUNCTION gradebookcomment_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  today date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  book grades_gradebook%ROWTYPE;
BEGIN
  SELECT * INTO book FROM grades_gradebook g
    WHERE g.school_id = NEW.school_id AND g.id = NEW.gradebook_id
    FOR SHARE;
  IF NOT EXISTS (SELECT 1 FROM schools_assessmentprofileversion v
                  WHERE v.id = book.profile_version_id AND v.level_kind = 'primary') THEN
    RAISE EXCEPTION 'a comment is for a Primary gradebook' USING ERRCODE = '23514',
      CONSTRAINT = 'gradebookcomment_primary_level';
  END IF;
  IF book.status <> 'draft' THEN
    RAISE EXCEPTION 'the gradebook is not a draft' USING ERRCODE = '23514',
      CONSTRAINT = 'gradebookcomment_gradebook_open';
  END IF;
  IF semester_hold(NEW.school_id, book.school_class_id, book.term_id) THEN
    RAISE EXCEPTION 'the semester is locked' USING ERRCODE = '23514',
      CONSTRAINT = 'gradebookcomment_semester_open';
  END IF;
  PERFORM 1 FROM schools_enrollment en
    JOIN schools_term t ON t.school_id = en.school_id AND t.id = book.term_id
    JOIN schools_schoolyear y ON y.school_id = en.school_id AND y.id = book.school_year_id
    WHERE en.school_id = NEW.school_id AND en.school_class_id = book.school_class_id
      AND en.student_id = NEW.student_id
      AND en.valid_from <= today AND (en.valid_to IS NULL OR en.valid_to >= today)
      AND y.starts_on <= today AND today <= y.ends_on
      AND en.valid_from <= t.ends_on AND (en.valid_to IS NULL OR en.valid_to >= t.starts_on)
    FOR SHARE OF en;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the student is not enrolled in this class today' USING ERRCODE = '23514',
      CONSTRAINT = 'gradebookcomment_student_in_class';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER gradebookcomment_rules BEFORE INSERT ON grades_gradebookcomment
  FOR EACH ROW EXECUTE FUNCTION gradebookcomment_rules();
"""
COMMENT_DOWN = """
DROP TRIGGER gradebookcomment_rules ON grades_gradebookcomment;
DROP FUNCTION gradebookcomment_rules();
"""

# The comments are their own history: INSERT and SELECT only, as `ScoreEntry`.
COMMENT_GRANT_UP = f"REVOKE UPDATE, DELETE ON grades_gradebookcomment FROM {APP_ROLE}"
COMMENT_GRANT_DOWN = f"GRANT UPDATE, DELETE ON grades_gradebookcomment TO {APP_ROLE}"


def known(model, field, choices, null):
    """The check that `field` is one of the choices, and its choices, replaced."""
    name = f"{model}_{field}_is_known"
    known = (f"{field}__in", [value for value, _ in choices])
    values = models.Q(known)
    if null:
        values = models.Q((f"{field}__isnull", True), known, _connector="OR")
    return [
        migrations.RemoveConstraint(model_name=model, name=name),
        migrations.AddConstraint(
            model_name=model, constraint=models.CheckConstraint(condition=values, name=name)
        ),
    ]


class Migration(migrations.Migration):
    dependencies = [
        ("grades", "0012_rating_scheme_names"),
        ("schools", "0014_primary_profile_and_subject_codes"),
    ]

    operations = [
        migrations.AlterField(
            model_name="gradebookcolumn",
            name="kind",
            field=models.CharField(choices=COLUMN_KINDS, max_length=10),
        ),
        migrations.AlterField(
            model_name="scoreentry",
            name="result",
            field=models.CharField(blank=True, choices=RESULTS, max_length=10, null=True),
        ),
        migrations.AlterField(
            model_name="carriedresult",
            name="result",
            field=models.CharField(blank=True, choices=RESULTS, max_length=10, null=True),
        ),
        migrations.AlterField(
            model_name="carriedresult",
            name="kind",
            field=models.CharField(choices=CARRIED_KINDS, max_length=30),
        ),
        *known("gradebookcolumn", "kind", COLUMN_KINDS, null=False),
        *known("scoreentry", "result", RESULTS, null=True),
        *known("carriedresult", "kind", CARRIED_KINDS, null=False),
        *known("carriedresult", "result", RESULTS, null=True),
        migrations.RunSQL(COLUMNS_UP, COLUMNS_DOWN),
        migrations.RunSQL(ENTRIES_UP, ENTRIES_DOWN),
        migrations.RunSQL(CARRIED_UP, CARRIED_DOWN),
        migrations.CreateModel(
            name="GradebookComment",
            fields=[
                (
                    "id",
                    models.BigAutoField(
                        auto_created=True, primary_key=True, serialize=False, verbose_name="ID"
                    ),
                ),
                ("text", models.CharField(blank=True, max_length=1000)),
                (
                    "at",
                    models.DateTimeField(
                        db_default=models.Func(function="now", output_field=models.DateTimeField())
                    ),
                ),
                (
                    "by",
                    models.ForeignKey(
                        db_constraint=False,
                        on_delete=django.db.models.deletion.PROTECT,
                        related_name="+",
                        to="accounts.membership",
                    ),
                ),
                (
                    "gradebook",
                    models.ForeignKey(
                        db_constraint=False,
                        on_delete=django.db.models.deletion.PROTECT,
                        to="grades.gradebook",
                    ),
                ),
                (
                    "school",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.CASCADE, to="tenancy.school"
                    ),
                ),
                (
                    "student",
                    models.ForeignKey(
                        db_constraint=False,
                        on_delete=django.db.models.deletion.PROTECT,
                        to="schools.student",
                    ),
                ),
            ],
            options={
                "indexes": [
                    models.Index(
                        fields=["school", "gradebook", "student", "id"],
                        name="gradebookcomment_current",
                    )
                ],
                "constraints": [
                    models.UniqueConstraint(
                        fields=("school", "id"), name="gradebookcomment_school_id_key"
                    )
                ],
            },
        ),
        enable_tenant_rls("grades_gradebookcomment"),
        migrations.RunSQL(COMMENT_GRANT_UP, COMMENT_GRANT_DOWN),
        composite_fk("grades_gradebookcomment", "gradebook_id", "grades_gradebook"),
        composite_fk("grades_gradebookcomment", "student_id", "schools_student"),
        composite_fk("grades_gradebookcomment", "by_id", "accounts_membership"),
        migrations.RunSQL(COMMENT_UP, COMMENT_DOWN),
    ]
