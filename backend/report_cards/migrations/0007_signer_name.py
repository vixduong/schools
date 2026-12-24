from django.db import migrations, models

# A signature keeps the signer's name as it was when it was recorded (docs/slices/1b-slice-7.md):
# the database reads it from the account, whatever the insert says.

# Row-level security is forced, on the owner too, so the signatures made before are named School by
# School.
BACKFILL = """
DO $$
DECLARE
  school bigint;
BEGIN
  FOR school IN SELECT id FROM tenancy_school LOOP
    PERFORM set_config('app.school_id', school::text, true);
    UPDATE report_cards_cardsignature s SET signer_name = a.display_name
      FROM accounts_membership m JOIN accounts_account a ON a.id = m.account_id
     WHERE m.school_id = s.school_id AND m.id = s.signer_id;
  END LOOP;
  PERFORM set_config('app.school_id', '', true);
END $$;
"""

NAME_UP = """
CREATE FUNCTION cardsignature_signer_name() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.signer_name := coalesce((
    SELECT a.display_name FROM accounts_membership m JOIN accounts_account a ON a.id = m.account_id
     WHERE m.school_id = NEW.school_id AND m.id = NEW.signer_id), '');
  RETURN NEW;
END $$;
CREATE TRIGGER cardsignature_signer_name BEFORE INSERT ON report_cards_cardsignature
  FOR EACH ROW EXECUTE FUNCTION cardsignature_signer_name();
"""
NAME_DOWN = """
DROP TRIGGER cardsignature_signer_name ON report_cards_cardsignature;
DROP FUNCTION cardsignature_signer_name();
"""


class Migration(migrations.Migration):

    dependencies = [
        ('report_cards', '0006_card_files'),
    ]

    operations = [
        migrations.AddField(
            model_name='cardsignature',
            name='signer_name',
            field=models.CharField(blank=True, db_default='', default='', max_length=200),
        ),
        migrations.RunSQL(BACKFILL, migrations.RunSQL.noop),
        migrations.RunSQL(NAME_UP, NAME_DOWN),
    ]
