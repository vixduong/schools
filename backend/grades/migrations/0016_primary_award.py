import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models

from tenancy.rls import composite_fk, enable_tenant_rls

APP_ROLE = settings.APP_DB_USER
assert APP_ROLE.isidentifier(), "unsafe identifier"

# An entry is its own history: INSERT and SELECT only.
GRANT_UP = f"REVOKE UPDATE, DELETE ON grades_primaryaward FROM {APP_ROLE}"
GRANT_DOWN = f"GRANT UPDATE, DELETE ON grades_primaryaward TO {APP_ROLE}"

# The rules of an award entry (docs/slices/2-slice-3.md). The class row is taken FOR SHARE first, so
# an entry and a lock step take turns. That the rating earns the award is the view's rule: it is
# worked out on read and never stored.
RULES_UP = """
CREATE FUNCTION primaryaward_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  today date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  final schools_term%ROWTYPE;
BEGIN
  PERFORM 1 FROM schools_schoolclass c
    JOIN schools_grade gr ON gr.school_id = c.school_id AND gr.id = c.grade_id
    JOIN schools_level l ON l.school_id = gr.school_id AND l.id = gr.level_id
    WHERE c.school_id = NEW.school_id AND c.id = NEW.school_class_id AND l.kind = 'primary'
    FOR SHARE OF c, gr, l;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the award is of a Primary class'
      USING ERRCODE = '23514', CONSTRAINT = 'primaryaward_primary_level';
  END IF;
  SELECT * INTO final FROM schools_term t
    WHERE t.school_id = NEW.school_id AND t.school_year_id = NEW.school_year_id
    ORDER BY t.starts_on DESC LIMIT 1 FOR SHARE;
  -- IS NOT TRUE: a year without terms has no lock
  IF semester_is_locked(NEW.school_id, NEW.school_class_id, final.id) IS NOT TRUE THEN
    RAISE EXCEPTION 'the award waits for the lock of the last term'
      USING ERRCODE = '23514', CONSTRAINT = 'primaryaward_after_lock';
  END IF;
  PERFORM 1 FROM schools_enrollment e
    WHERE e.school_id = NEW.school_id AND e.school_class_id = NEW.school_class_id
      AND e.student_id = NEW.student_id AND final.starts_on <= today
      AND e.valid_from <= least(today, final.ends_on)
      AND (e.valid_to IS NULL OR e.valid_to >= least(today, final.ends_on))
    FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the student does not end the year in this class'
      USING ERRCODE = '23514', CONSTRAINT = 'primaryaward_student_in_class';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER primaryaward_rules BEFORE INSERT ON grades_primaryaward
  FOR EACH ROW EXECUTE FUNCTION primaryaward_rules();
"""
RULES_DOWN = """
DROP TRIGGER primaryaward_rules ON grades_primaryaward;
DROP FUNCTION primaryaward_rules();
"""

# Who entered one, for which class and when. Not whose: it says how the student was rated.
AUDIT_UP = """
CREATE TRIGGER audit_row_change AFTER INSERT ON grades_primaryaward
  FOR EACH ROW EXECUTE FUNCTION audit_row_change('student_id');
"""
AUDIT_DOWN = "DROP TRIGGER audit_row_change ON grades_primaryaward;"


class Migration(migrations.Migration):
    dependencies = [
        ("accounts", "0012_sign_in_attempts"),
        ("audit", "0002_harden"),
        ("grades", "0015_trait_rating"),
        ("schools", "0017_primary_profile_ratings"),
        ("tenancy", "0001_initial"),
    ]

    operations = [
        migrations.CreateModel(
            name="PrimaryAward",
            fields=[
                (
                    "id",
                    models.BigAutoField(
                        auto_created=True, primary_key=True, serialize=False, verbose_name="ID"
                    ),
                ),
                ("given", models.BooleanField()),
                (
                    "entered_at",
                    models.DateTimeField(
                        db_default=models.Func(function="now", output_field=models.DateTimeField())
                    ),
                ),
                (
                    "entered_by",
                    models.ForeignKey(
                        db_constraint=False,
                        on_delete=django.db.models.deletion.PROTECT,
                        related_name="+",
                        to="accounts.membership",
                    ),
                ),
                (
                    "school",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.CASCADE, to="tenancy.school"
                    ),
                ),
                *(
                    (
                        name,
                        models.ForeignKey(
                            db_constraint=False,
                            on_delete=django.db.models.deletion.PROTECT,
                            to=f"schools.{name.replace('_', '')}",
                        ),
                    )
                    for name in ("school_class", "school_year", "student")
                ),
            ],
            options={
                "indexes": [
                    models.Index(
                        fields=["school", "student", "school_year", "id"],
                        name="primaryaward_current",
                    )
                ],
                "constraints": [
                    models.UniqueConstraint(
                        fields=("school", "id"), name="primaryaward_school_id_key"
                    ),
                ],
            },
        ),
        enable_tenant_rls("grades_primaryaward"),
        composite_fk("grades_primaryaward", "school_year_id", "schools_schoolyear"),
        composite_fk("grades_primaryaward", "school_class_id", "schools_schoolclass"),
        composite_fk("grades_primaryaward", "student_id", "schools_student"),
        composite_fk("grades_primaryaward", "entered_by_id", "accounts_membership"),
        # the class is of the row's school year
        migrations.RunSQL(
            "ALTER TABLE grades_primaryaward ADD CONSTRAINT primaryaward_class_in_school_year"
            " FOREIGN KEY (school_id, school_year_id, school_class_id)"
            " REFERENCES schools_schoolclass (school_id, school_year_id, id)",
            "ALTER TABLE grades_primaryaward DROP CONSTRAINT primaryaward_class_in_school_year",
        ),
        migrations.RunSQL(GRANT_UP, GRANT_DOWN),
        migrations.RunSQL(RULES_UP, RULES_DOWN),
        migrations.RunSQL(AUDIT_UP, AUDIT_DOWN),
    ]
