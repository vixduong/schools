from importlib import import_module

from django.db import migrations

# Undone before 0015 drops the menus: down stops here while an age group exists, as 0002, or a meal
# that is not blank.
AGE_GROUPS = import_module("preschool.migrations.0002_going_back_keeps_the_marks").DOWN
DOWN = f"""{AGE_GROUPS}
ALTER TABLE preschool_menu ADD CONSTRAINT menu_is_blank_to_go_back CHECK (text = '');
ALTER TABLE preschool_menu DROP CONSTRAINT menu_is_blank_to_go_back;
"""


class Migration(migrations.Migration):
    dependencies = [("preschool", "0015_menu")]

    operations = [migrations.RunSQL(migrations.RunSQL.noop, DOWN)]
