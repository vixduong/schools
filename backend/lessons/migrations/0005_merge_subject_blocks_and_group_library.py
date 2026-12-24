from django.db import migrations


class Migration(migrations.Migration):
    """Two slices were built side by side; neither touches what the other does."""

    dependencies = [
        ("lessons", "0003_subject_blocks"),
        ("lessons", "0004_version_audit_hides_title"),
    ]

    operations = []
