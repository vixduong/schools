from django.db import migrations

# A copy starts with the title and chapter of its original: in the log they would tell the School
# admin who copied (0003 hides `copied_from_id` for the same reason).
AUDIT = """
DROP TRIGGER audit_row_change ON lessons_lessonversion;
CREATE TRIGGER audit_row_change AFTER INSERT ON lessons_lessonversion
  FOR EACH ROW EXECUTE FUNCTION audit_row_change({hidden});
"""
UP = AUDIT.format(hidden="'title', 'chapter', 'content', 'search_text'")
DOWN = AUDIT.format(hidden="'content', 'search_text'")


class Migration(migrations.Migration):
    dependencies = [("lessons", "0003_group_library")]

    operations = [migrations.RunSQL(UP, DOWN)]
