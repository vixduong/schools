from django.db import migrations

# What a channel has used of its monthly limit: every message still queued, whenever it was asked
# for (it is paid for in the month it goes out), and those handed to the provider in this month of
# the School. Nothing to pay is a cost of 0. Both functions are VOLATILE and lock and add up in two
# statements: whoever waited for the lock then sees what the one before committed.
LIMIT_UP = """
CREATE FUNCTION channel_used(p_school bigint, p_channel text) RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE
  month_start timestamptz := date_trunc('month', now() AT TIME ZONE 'Asia/Ho_Chi_Minh')
    AT TIME ZONE 'Asia/Ho_Chi_Minh';
BEGIN
  RETURN (
    SELECT COALESCE(SUM(m.cost), 0) FROM channels_message m
      JOIN channels_channelsend s ON s.school_id = m.school_id AND s.id = m.send_id
     WHERE m.school_id = p_school AND s.channel = p_channel
       AND (m.status = 'queued' OR m.claimed_at >= month_start));
END $$;

CREATE FUNCTION channel_reserve(p_school bigint, p_channel text, p_amount bigint)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE
  at_most bigint;
BEGIN
  SELECT monthly_limit INTO at_most FROM channels_channelsetting
   WHERE school_id = p_school AND channel = p_channel
     FOR NO KEY UPDATE;
  RETURN FOUND AND channel_used(p_school, p_channel) + p_amount <= at_most;
END $$;

CREATE FUNCTION message_within_limit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  used RECORD;
BEGIN
  FOR used IN
    SELECT DISTINCT s.school_id, s.channel FROM added a
      JOIN channels_channelsend s ON s.school_id = a.school_id AND s.id = a.send_id
     ORDER BY s.school_id, s.channel
  LOOP
    IF NOT channel_reserve(used.school_id, used.channel, 0) THEN
      RAISE EXCEPTION 'these messages would pass the monthly limit' USING ERRCODE = '23514',
        CONSTRAINT = 'message_within_limit';
    END IF;
  END LOOP;
  RETURN NULL;
END $$;
CREATE TRIGGER message_within_limit AFTER INSERT ON channels_message
  REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION message_within_limit();
"""
LIMIT_DOWN = """
DROP TRIGGER message_within_limit ON channels_message;
DROP FUNCTION message_within_limit();
DROP FUNCTION channel_reserve(bigint, text, bigint);
DROP FUNCTION channel_used(bigint, text);
"""

# A Guardian linked today, of an active Membership (today is the School's day).
CONSENT_UP = """
CREATE FUNCTION is_linked_guardian(p_school bigint, p_member bigint) RETURNS boolean
LANGUAGE plpgsql STABLE AS $$
DECLARE
  today date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM accounts_membership m
      JOIN schools_guardianlink g ON g.school_id = m.school_id AND g.membership_id = m.id
     WHERE m.school_id = p_school AND m.id = p_member AND m.status = 'active'
       AND g.valid_from <= today AND (g.valid_to IS NULL OR g.valid_to >= today));
END $$;

CREATE FUNCTION channelconsent_by_a_guardian() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.given AND NOT is_linked_guardian(NEW.school_id, NEW.membership_id) THEN
    RAISE EXCEPTION 'only a linked Guardian agrees' USING ERRCODE = '23514',
      CONSTRAINT = 'channelconsent_by_a_guardian';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER channelconsent_by_a_guardian BEFORE INSERT ON channels_channelconsent
  FOR EACH ROW EXECUTE FUNCTION channelconsent_by_a_guardian();
"""
CONSENT_DOWN = """
DROP TRIGGER channelconsent_by_a_guardian ON channels_channelconsent;
DROP FUNCTION channelconsent_by_a_guardian();
DROP FUNCTION is_linked_guardian(bigint, bigint);
"""

SEND_UP = """
CREATE FUNCTION channelsend_lifecycle() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM notices_notice n
                    WHERE n.school_id = NEW.school_id AND n.id = NEW.notice_id
                      AND n.audience IN ('school', 'homeroom_guardians')) THEN
      RAISE EXCEPTION 'only the notices of the School and of a homeroom teacher'
        USING ERRCODE = '23514', CONSTRAINT = 'channelsend_audience';
    END IF;
    IF NEW.status IN ('queued', 'refused_limit') THEN
      RETURN NEW;
    END IF;
  ELSIF (OLD.status, NEW.status) IN (('queued', 'sending'), ('sending', 'done')) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'a send goes from queued to sending to done' USING ERRCODE = '23514',
    CONSTRAINT = 'channelsend_lifecycle';
END $$;
CREATE TRIGGER channelsend_lifecycle BEFORE INSERT OR UPDATE ON channels_channelsend
  FOR EACH ROW EXECUTE FUNCTION channelsend_lifecycle();
"""
SEND_DOWN = """
DROP TRIGGER channelsend_lifecycle ON channels_channelsend;
DROP FUNCTION channelsend_lifecycle();
"""

# A message is written with its send, at the price of that moment, to a recipient of the notice who
# is a linked Guardian and whose latest word on the channel is yes. It is handed over
# ('sending') once: that is what keeps it from being paid for twice. Only an answer that never came
# may still turn out otherwise. The cost stays, or falls to 0 with a result that says so.
MESSAGE_UP = """
CREATE FUNCTION message_begins() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  asked channels_channelsend%ROWTYPE;
BEGIN
  SELECT * INTO asked FROM channels_channelsend s
   WHERE s.school_id = NEW.school_id AND s.id = NEW.send_id;
  IF asked.status IS DISTINCT FROM 'queued' OR NEW.status <> 'queued'
     OR NEW.claimed_at IS NOT NULL OR NEW.result_at IS NOT NULL THEN
    RAISE EXCEPTION 'a message is queued with its send' USING ERRCODE = '23514',
      CONSTRAINT = 'message_lifecycle';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM channels_channelsetting c
                  WHERE c.school_id = NEW.school_id AND c.channel = asked.channel AND c.enabled
                    AND NEW.cost = c.price * NEW.parts) THEN
    RAISE EXCEPTION 'a message costs the price of a channel that is on' USING ERRCODE = '23514',
      CONSTRAINT = 'message_costs_the_price';
  END IF;
  IF NOT is_linked_guardian(NEW.school_id, NEW.membership_id)
     OR NOT EXISTS (SELECT 1 FROM notices_noticerecipient r
                     WHERE r.school_id = NEW.school_id AND r.notice_id = asked.notice_id
                       AND r.membership_id = NEW.membership_id)
     OR NOT COALESCE((SELECT c.given FROM channels_channelconsent c
                       WHERE c.school_id = NEW.school_id AND c.channel = asked.channel
                         AND c.membership_id = NEW.membership_id
                       ORDER BY c.id DESC LIMIT 1), false) THEN
    RAISE EXCEPTION 'only to a Guardian who got the notice and agreed to the channel'
      USING ERRCODE = '23514', CONSTRAINT = 'message_to_a_guardian_who_agreed';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER message_begins BEFORE INSERT ON channels_message
  FOR EACH ROW EXECUTE FUNCTION message_begins();

CREATE FUNCTION message_lifecycle() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  was text := CASE WHEN OLD.error_code = 'unknown' THEN 'unknown' ELSE OLD.status END;
  becomes text := CASE WHEN NEW.error_code = 'unknown' THEN 'unknown' ELSE NEW.status END;
BEGIN
  IF (was, becomes) NOT IN (
       ('queued', 'sending'), ('queued', 'skipped'),
       ('sending', 'sent'), ('sending', 'failed'), ('sending', 'unknown'),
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
  ELSE
    NEW.result_at := now();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER message_lifecycle BEFORE UPDATE ON channels_message
  FOR EACH ROW EXECUTE FUNCTION message_lifecycle();
"""
MESSAGE_DOWN = """
DROP TRIGGER message_lifecycle ON channels_message;
DROP FUNCTION message_lifecycle();
DROP TRIGGER message_begins ON channels_message;
DROP FUNCTION message_begins();
"""


class Migration(migrations.Migration):

    dependencies = [
        ("channels", "0001_paid_channels"),
        ("schools", "0018_preschool_age_groups"),
    ]

    operations = [
        migrations.RunSQL(LIMIT_UP, LIMIT_DOWN),
        migrations.RunSQL(CONSENT_UP, CONSENT_DOWN),
        migrations.RunSQL(SEND_UP, SEND_DOWN),
        migrations.RunSQL(MESSAGE_UP, MESSAGE_DOWN),
    ]
