from django.db import migrations


class Migration(migrations.Migration):
    """Two slices were built side by side; neither touches what the other does."""

    dependencies = [
        ("online_tests", "0005_grading"),
        ("online_tests", "0006_publish_lock_order"),
    ]

    operations = []
