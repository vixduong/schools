from importlib import import_module

from django.db import migrations

# Review fixes of report cards, Part A (docs/slices/1b-slice-6.md). Down puts back the functions of
# 0001 as written there: that file is never edited.
CARDS = import_module("report_cards.migrations.0001_report_cards")
as_written = import_module("grades.migrations.0008_semester_lock_review_fixes").as_written

# `reportcard_rules`: a card waits for the last day of the year's last term; the year is held FOR KEY
# SHARE before anything else, since closing it takes it FOR UPDATE and then ends the enrollments read
# here; every class the student was in that year is held, since the card counts the absences of all of
# them; and every term, so no term moves under the card.
#
# `reportcard_holding`: the live cards that keep a term of a class locked, for the unlock trigger and
# for the API's refusal alike.
#
# `conductexception_report_card_open` (0001) is unchanged: its FOR SHARE is a safety net,
# `conductexception_after_failed_year` fires before it and already holds the class.
CARD_UP = """
CREATE OR REPLACE FUNCTION reportcard_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  today date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  final schools_term%ROWTYPE;
  refused text;
BEGIN
  PERFORM 1 FROM schools_schoolyear y
    WHERE y.school_id = NEW.school_id AND y.id = NEW.school_year_id
    FOR KEY SHARE;
  PERFORM 1 FROM schools_schoolclass c
    WHERE c.school_id = NEW.school_id AND (c.id = NEW.school_class_id OR c.id IN (
      SELECT e.school_class_id FROM schools_enrollment e
       WHERE e.school_id = NEW.school_id AND e.school_year_id = NEW.school_year_id
         AND e.student_id = NEW.student_id))
    ORDER BY c.id
    FOR NO KEY UPDATE;
  PERFORM 1 FROM schools_term t
    WHERE t.school_id = NEW.school_id AND t.school_year_id = NEW.school_year_id
    ORDER BY t.id
    FOR SHARE;
  SELECT * INTO final FROM schools_term t
    WHERE t.school_id = NEW.school_id AND t.school_year_id = NEW.school_year_id
    ORDER BY t.starts_on DESC LIMIT 1;
  PERFORM 1 FROM schools_enrollment e
    WHERE e.school_id = NEW.school_id AND e.school_class_id = NEW.school_class_id
      AND e.student_id = NEW.student_id AND e.valid_from <= final.ends_on
      AND (e.valid_to IS NULL OR e.valid_to >= final.ends_on)
    FOR SHARE;
  IF today < final.ends_on THEN
    refused := 'reportcard_term_over';
  ELSIF NOT FOUND THEN
    refused := 'reportcard_student_in_class';
  ELSIF NEW.status <> 'signing_subjects' THEN
    refused := 'reportcard_starts_signing';
  ELSIF EXISTS (
      SELECT 1 FROM reportcard_sources(NEW.school_id, NEW.school_year_id, NEW.student_id) s
       WHERE NOT semester_is_locked(NEW.school_id, s.class_id, s.term_id)) THEN
    refused := 'reportcard_semesters_locked';
  ELSIF NEW.replaces_id IS DISTINCT FROM (
      SELECT max(c.id) FROM report_cards_reportcard c
       WHERE c.school_id = NEW.school_id AND c.student_id = NEW.student_id
         AND c.school_year_id = NEW.school_year_id AND c.status = 'revoked') THEN
    refused := 'reportcard_replaces_revoked';
  END IF;
  IF refused IS NOT NULL THEN
    RAISE EXCEPTION 'this report card cannot be made' USING ERRCODE = '23514',
      CONSTRAINT = refused;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION reportcard_holding(p_school bigint, p_year bigint, p_class bigint, p_term bigint)
RETURNS SETOF report_cards_reportcard LANGUAGE sql STABLE AS $$
  SELECT c.* FROM report_cards_reportcard c
   WHERE c.school_id = p_school AND c.school_year_id = p_year AND c.status <> 'revoked'
     AND c.student_id IN (
       SELECT e.student_id FROM schools_enrollment e
        WHERE e.school_id = p_school AND e.school_class_id = p_class)
     AND (c.school_class_id = p_class OR EXISTS (
       SELECT 1 FROM reportcard_sources(c.school_id, c.school_year_id, c.student_id) s
        WHERE s.class_id = p_class AND s.term_id = p_term))
$$;

CREATE OR REPLACE FUNCTION reportcard_holds_lock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM schools_schoolclass c
    WHERE c.school_id = NEW.school_id AND c.id = NEW.school_class_id
    FOR NO KEY UPDATE;
  IF EXISTS (SELECT 1 FROM reportcard_holding(
      NEW.school_id, NEW.school_year_id, NEW.school_class_id, NEW.term_id)) THEN
    RAISE EXCEPTION 'a report card made from this semester is not revoked'
      USING ERRCODE = '23514', CONSTRAINT = 'semesterlockstep_report_cards_open';
  END IF;
  RETURN NEW;
END $$;
"""
CARD_DOWN = "\n".join(
    (
        as_written(CARDS.CARD_UP, "reportcard_rules"),
        as_written(CARDS.HOLDS_UP, "reportcard_holds_lock"),
        "DROP FUNCTION reportcard_holding(bigint, bigint, bigint, bigint);",
    )
)

# What else a live card keeps as it was.
#
# Attendance: the card counted the student's absent sessions of the year up to the day it was made. A
# session counts when every mark of it is absent, so up to that day a write is refused when it turns
# a mark absent or not absent, adds or removes an absent one, or adds or removes any mark on a day
# the student was absent. Excused or unexcused, and lateness, may still change. The class is taken
# FOR SHARE first, so the write and a card being made take turns.
#
# Term dates: which class each term's values come from, and whether the year is over, are read from
# them.
HOLDS_UP = """
CREATE FUNCTION attendancemark_hold(
    p_school bigint, p_entry bigint, p_on date, p_student bigint, p_absent boolean)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM schools_schoolclass c
    JOIN timetable_timetableentry e
      ON e.school_id = c.school_id AND e.school_class_id = c.id
    WHERE e.school_id = p_school AND e.id = p_entry
    FOR SHARE OF c;
  IF EXISTS (
      SELECT 1 FROM report_cards_reportcard r
        JOIN timetable_timetableentry e
          ON e.school_id = r.school_id AND e.school_year_id = r.school_year_id
       WHERE e.school_id = p_school AND e.id = p_entry
         AND r.student_id = p_student AND r.status <> 'revoked'
         AND (r.made_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date >= p_on)
     AND (p_absent OR EXISTS (
      SELECT 1 FROM timetable_attendancemark m
       WHERE m.school_id = p_school AND m.student_id = p_student AND m."on" = p_on
         AND m.status IN ('absent_excused', 'absent_unexcused'))) THEN
    RAISE EXCEPTION 'a report card that counted this day is not revoked'
      USING ERRCODE = '23514', CONSTRAINT = 'attendancemark_report_card_open';
  END IF;
END $$;

CREATE FUNCTION attendancemark_report_card_open() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.entry_id, NEW."on", NEW.student_id) = (OLD.entry_id, OLD."on", OLD.student_id)
       AND (NEW.status IN ('absent_excused', 'absent_unexcused'))
         = (OLD.status IN ('absent_excused', 'absent_unexcused')) THEN
      RETURN NEW;
    END IF;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    PERFORM attendancemark_hold(OLD.school_id, OLD.entry_id, OLD."on", OLD.student_id,
      OLD.status IN ('absent_excused', 'absent_unexcused'));
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  PERFORM attendancemark_hold(NEW.school_id, NEW.entry_id, NEW."on", NEW.student_id,
    NEW.status IN ('absent_excused', 'absent_unexcused'));
  RETURN NEW;
END $$;
CREATE TRIGGER attendancemark_report_card_open
  BEFORE INSERT OR DELETE OR UPDATE OF status, entry_id, "on", student_id
  ON timetable_attendancemark
  FOR EACH ROW EXECUTE FUNCTION attendancemark_report_card_open();

CREATE FUNCTION term_report_cards_live() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
      SELECT 1 FROM report_cards_reportcard c
       WHERE c.school_id = OLD.school_id AND c.school_year_id = OLD.school_year_id
         AND c.status <> 'revoked') THEN
    RAISE EXCEPTION 'the school year has a report card that is not revoked'
      USING ERRCODE = '23514', CONSTRAINT = 'term_report_cards_live';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER term_report_cards_live BEFORE UPDATE OF starts_on, ends_on ON schools_term
  FOR EACH ROW WHEN ((OLD.starts_on, OLD.ends_on) IS DISTINCT FROM (NEW.starts_on, NEW.ends_on))
  EXECUTE FUNCTION term_report_cards_live();
"""
HOLDS_DOWN = """
DROP TRIGGER term_report_cards_live ON schools_term;
DROP FUNCTION term_report_cards_live();
DROP TRIGGER attendancemark_report_card_open ON timetable_attendancemark;
DROP FUNCTION attendancemark_report_card_open();
DROP FUNCTION attendancemark_hold(bigint, bigint, date, bigint, boolean);
"""


class Migration(migrations.Migration):
    dependencies = [
        ("report_cards", "0001_report_cards"),
        ("schools", "0013_secondary_profile_ratings"),
        ("timetable", "0007_attendance_note_hidden_from_audit"),
    ]

    operations = [
        migrations.RunSQL(CARD_UP, CARD_DOWN),
        migrations.RunSQL(HOLDS_UP, HOLDS_DOWN),
    ]
