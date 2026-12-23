from importlib import import_module

from django.db import migrations, models

# Review fixes of signing (docs/slices/1b-slice-6.md, Part B).
#
# Rows made before this (nothing could be signed yet: there is no adapter of a real provider):
# - Two signers of a School who entered the same account name: building the unique index fails
#   ("could not create unique index signercredential_one_signer_per_account") and the migration
#   rolls back whole; no row is changed. Find out whose account it is, let the other signer enter
#   their own in the app, then migrate again. To find them, as the database superuser:
#     SELECT school_id, provider, array_agg(membership_id) FROM report_cards_signercredential
#     GROUP BY school_id, provider, credential_id HAVING count(*) > 1;
# - A signing request made before is of the only format there was, `snapshot-json-1`.

# Down puts back the functions of 0003 as written there: that file is never edited.
SIGNING = import_module("report_cards.migrations.0003_signing")
as_written = import_module("grades.migrations.0008_semester_lock_review_fixes").as_written

RULES_UP = """
CREATE OR REPLACE FUNCTION signingrequest_lifecycle() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  refused text;
BEGIN
  IF OLD.status <> 'waiting'
     OR (OLD.provider_ref <> '' AND NEW.provider_ref <> OLD.provider_ref)
     OR (NEW.status IN ('refused', 'expired', 'failed') AND EXISTS (
       SELECT 1 FROM report_cards_cardsignature s
        WHERE s.school_id = NEW.school_id AND s.request_id = NEW.id)) THEN
    refused := 'signingrequest_lifecycle';
  ELSIF NEW.status = 'signed' AND (
      NOT EXISTS (
        SELECT 1 FROM report_cards_signingrequestcard c
         WHERE c.school_id = NEW.school_id AND c.request_id = NEW.id)
      OR EXISTS (
        SELECT 1 FROM report_cards_signingrequestcard c
         WHERE c.school_id = NEW.school_id AND c.request_id = NEW.id AND NOT EXISTS (
           SELECT 1 FROM report_cards_cardsignature s
            WHERE s.school_id = c.school_id AND s.request_id = c.request_id
              AND s.card_id = c.card_id))) THEN
    refused := 'signingrequest_signed_by_signatures';
  END IF;
  IF refused IS NOT NULL THEN
    RAISE EXCEPTION 'a signing request is sent once and finished once' USING ERRCODE = '23514',
      CONSTRAINT = refused;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION cardsignature_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  asked report_cards_signingrequest%ROWTYPE;
  card report_cards_reportcard%ROWTYPE;
  refused text;
BEGIN
  NEW.signed_at := now();
  SELECT * INTO card FROM report_cards_reportcard c
    WHERE c.school_id = NEW.school_id AND c.id = NEW.card_id FOR NO KEY UPDATE;
  SELECT * INTO asked FROM report_cards_signingrequest q
    WHERE q.school_id = NEW.school_id AND q.id = NEW.request_id FOR NO KEY UPDATE;
  IF asked.status IS DISTINCT FROM 'waiting' OR asked.provider_ref = ''
     OR (NEW.step, NEW.subject_id, NEW.signer_id, NEW.provider, NEW.payload_format)
        IS DISTINCT FROM (asked.step, asked.subject_id, asked.member_id, asked.provider,
          asked.payload_format)
     OR NOT EXISTS (
       SELECT 1 FROM report_cards_signingrequestcard c
        WHERE c.school_id = NEW.school_id AND c.request_id = NEW.request_id
          AND c.card_id = NEW.card_id AND c.payload_sha256 = NEW.payload_sha256) THEN
    refused := 'cardsignature_of_its_request';
  ELSIF card.status <> reportcard_step_status(NEW.step) THEN
    refused := 'cardsignature_in_turn';
  ELSIF NOT reportcard_may_sign(
      NEW.school_id, NEW.signer_id, NEW.step, card.school_class_id, NEW.subject_id) THEN
    refused := 'cardsignature_signer_in_force';
  END IF;
  IF refused IS NOT NULL THEN
    RAISE EXCEPTION 'this signature does not belong on the report card'
      USING ERRCODE = '23514', CONSTRAINT = refused;
  END IF;
  RETURN NEW;
END $$;
"""
RULES_DOWN = "\n".join(
    as_written(SIGNING.SIGNING_UP, name)
    for name in ("signingrequest_lifecycle", "cardsignature_rules")
)


class Migration(migrations.Migration):
    dependencies = [("report_cards", "0004_secondary_classes_only")]

    operations = [
        migrations.AddConstraint(
            model_name="signercredential",
            constraint=models.UniqueConstraint(
                fields=("school", "provider", "credential_id"),
                name="signercredential_one_signer_per_account",
            ),
        ),
        migrations.AddField(
            model_name="signingrequest",
            name="payload_format",
            field=models.CharField(default="snapshot-json-1", max_length=30),
            preserve_default=False,
        ),
        migrations.RunSQL(RULES_UP, RULES_DOWN),
    ]
