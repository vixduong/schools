from django.db import migrations

# Going back to schools/0017 would drop the marks (0001) before the check of schools/0018 refuses an
# age group. This one is undone first, and asks the same: down stops here while an age group exists.
DOWN = """
ALTER TABLE schools_grade ADD CONSTRAINT grade_number_in_1_to_12_to_go_back CHECK (number <= 12);
ALTER TABLE schools_grade DROP CONSTRAINT grade_number_in_1_to_12_to_go_back;
"""


class Migration(migrations.Migration):
    dependencies = [("preschool", "0001_day_attendance")]

    operations = [migrations.RunSQL(migrations.RunSQL.noop, DOWN)]
