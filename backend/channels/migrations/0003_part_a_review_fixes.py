from importlib import import_module

from django.db import migrations

# Review fixes of Part A (docs/slices/5-slice-3.md): a message the provider says it did not take
# (`try_later`) goes from 'sending' back to 'queued', and nothing else does. It was not handed over
# then, so it has no `claimed_at`; as every queued message it holds its cost of the limit. Down puts
# back the function of 0002 as written there: that file is never edited.
RULES = import_module("channels.migrations.0002_channel_rules")
as_written = import_module("grades.migrations.0008_semester_lock_review_fixes").as_written

MESSAGE_UP = """
CREATE OR REPLACE FUNCTION message_lifecycle() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  was text := CASE WHEN OLD.error_code = 'unknown' THEN 'unknown' ELSE OLD.status END;
  becomes text := CASE WHEN NEW.error_code = 'unknown' THEN 'unknown'
    WHEN NEW.status = 'queued' AND NEW.error_code = 'try_later' THEN 'try_later'
    ELSE NEW.status END;
BEGIN
  IF (was, becomes) NOT IN (
       ('queued', 'sending'), ('queued', 'skipped'),
       ('sending', 'sent'), ('sending', 'failed'), ('sending', 'unknown'),
       ('sending', 'try_later'),
       ('sent', 'delivered'), ('sent', 'failed'),
       ('unknown', 'sent'), ('unknown', 'delivered'), ('unknown', 'failed'))
     OR (becomes = 'unknown' AND NEW.status <> 'failed')
     OR NOT (NEW.cost = OLD.cost OR (NEW.cost = 0 AND becomes IN ('failed', 'skipped')))
     OR (NEW.school_id, NEW.send_id, NEW.membership_id, NEW.parts, NEW.reference)
          IS DISTINCT FROM (OLD.school_id, OLD.send_id, OLD.membership_id, OLD.parts, OLD.reference)
  THEN
    RAISE EXCEPTION 'a message is handed over once and keeps its cost' USING ERRCODE = '23514',
      CONSTRAINT = 'message_lifecycle';
  END IF;
  IF becomes = 'sending' THEN
    NEW.claimed_at := now();
  ELSIF becomes = 'try_later' THEN
    NEW.claimed_at := NULL;
  ELSE
    NEW.result_at := now();
  END IF;
  RETURN NEW;
END $$;
"""


class Migration(migrations.Migration):
    dependencies = [
        ("channels", "0002_channel_rules"),
        ("grades", "0008_semester_lock_review_fixes"),
    ]

    operations = [
        migrations.RunSQL(MESSAGE_UP, as_written(RULES.MESSAGE_UP, "message_lifecycle")),
    ]
