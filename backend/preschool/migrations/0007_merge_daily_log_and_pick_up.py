from django.db import migrations


class Migration(migrations.Migration):
    """The daily log and pick-up were built side by side from 0002."""

    dependencies = [
        ("preschool", "0005_review_fixes"),
        ("preschool", "0006_who_is_named_is_asked_too"),
    ]

    operations = []
