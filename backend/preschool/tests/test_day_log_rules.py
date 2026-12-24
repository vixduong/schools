"""What the database holds of the daily log, health notes and medicine (docs/slices/6-slice-2.md),
by direct writes as the app role."""

from datetime import time, timedelta

import pytest
from django.core.management import call_command
from django.db import IntegrityError, ProgrammingError, connection
from django.utils import timezone

from preschool.models import (
    DayAttendance,
    DayLog,
    DayLogCorrection,
    DayLogRelease,
    HealthNote,
    MedicineGiven,
    MedicineRequest,
)
from schools.models import GuardianLink, SchoolYear
from tenancy.rls import school_scope
from testing import owner_role

from .conftest import DAY, TODAY, soon

MORNING = time(0, 0)  # of today, always past
MODELS = (DayLog, DayLogCorrection, DayLogRelease, HealthNote, MedicineRequest, MedicineGiven)


@pytest.fixture
def add(schools, family):
    """`add.log("bong", TODAY)` and so on: inserts one; call it inside a `school_scope`."""
    f, by = family, {"school": schools[0], "by": family["co1"]}

    class Add:
        def log(self, student, on, klass="Mầm", **fields):
            return DayLog.objects.create(
                student=f[student], school_class=f[klass], on=on, **by, **fields
            )

        def release(self, on, klass="Mầm"):
            return DayLogRelease.objects.create(school_class=f[klass], on=on, **by)

        def correction(self, log, **fields):
            return DayLogCorrection.objects.create(log=log, **by, **fields)

        def note(self, student, on, at=MORNING, **fields):
            return HealthNote.objects.create(
                student=f[student], on=on, time=at, **by, **{"text": "Sốt nhẹ", **fields}
            )

        def request(self, student="bong", first=TODAY, last=None, who="guardian", **fields):
            words = {"medicine": "Siro", "dose": "5 ml", "when_to_give": "sau bữa trưa"}
            return MedicineRequest.objects.create(
                school=schools[0],
                student=f[student],
                guardian=f[who],
                from_on=first,
                to_on=last or first,
                **{**words, **fields},
            )

        def given(self, request, on=TODAY, at=MORNING, **fields):
            return MedicineGiven.objects.create(request=request, on=on, time=at, **by, **fields)

    return Add()


@pytest.fixture
def in_a(schools):
    """`in_a(lambda: ...)`: in a transaction of School A of its own."""

    def run(make):
        with school_scope(schools[0].pk):
            return make()

    return run


def test_a_log_and_a_health_note_are_of_a_child_in_a_preschool_class_that_day(
    add, in_a, refused, family
):
    for student, on in (("dau", TODAY - 4 * DAY), ("ech", TODAY - 5 * DAY)):
        refused("daylog_student_in_class", lambda s=student, d=on: add.log(s, d))
        refused("healthnote_student_in_class", lambda s=student, d=on: add.note(s, d))
    refused("daylog_student_in_class", lambda: add.log("gau", TODAY))  # of another class
    refused("daylog_preschool_class", lambda: add.log("an", TODAY, "7A"))
    refused("healthnote_preschool_class", lambda: add.note("an", TODAY))
    for on, rule in ((TODAY + DAY, "not_in_the_future"), (TODAY - 8 * DAY, "open_for_7_days")):
        refused(f"daylog_{rule}", lambda d=on: add.log("bong", d))
        refused(f"daylogrelease_{rule}", lambda d=on: add.release(d))
        refused(f"healthnote_{rule}", lambda d=on: add.note("bong", d))
    refused("daylogrelease_preschool_class", lambda: add.release(TODAY, "7A"))
    for on in (TODAY, TODAY - 7 * DAY):
        in_a(lambda d=on: (add.log("bong", d), add.note("bong", d), add.release(d)))
    in_a(lambda: SchoolYear.objects.filter(pk=family["year"].pk).update(ends_on=TODAY - DAY))
    refused("daylog_inside_school_year", lambda: add.log("cun", TODAY))
    refused("healthnote_inside_school_year", lambda: add.note("cun", TODAY))
    refused("daylogrelease_inside_school_year", lambda: add.release(TODAY, "Chồi"))


def test_the_day_is_the_schools_not_the_database_sessions(add, in_a, refused):
    def in_zone(zone, make):
        with connection.cursor() as cursor:
            cursor.execute("SELECT set_config('TimeZone', %s, true)", [zone])
        make()

    for zone, student in (("Etc/GMT+12", "bong"), ("Etc/GMT-14", "dau")):
        refused(
            "daylog_not_in_the_future",
            lambda z=zone, s=student: in_zone(z, lambda: add.log(s, TODAY + DAY)),
        )
        in_a(lambda z=zone, s=student: in_zone(z, lambda: add.log(s, TODAY)))


def test_nothing_happened_at_an_hour_that_has_not_come(add, in_a, refused):
    """A phone's clock may be a little ahead."""
    later = timezone.localtime() + timedelta(minutes=20)
    if later.date() != TODAY:
        pytest.skip("no later hour is left in this day")
    refused("healthnote_not_in_the_future", lambda: add.note("bong", TODAY, later.time()))
    request = in_a(add.request)
    refused("medicinegiven_not_in_the_future", lambda: add.given(request, at=later.time()))
    in_a(lambda: add.note("bong", TODAY, soon()))


def test_a_log_and_its_correction_have_known_values(add, in_a, refused):
    sent = in_a(lambda: add.log("dau", TODAY))
    in_a(lambda: add.release(TODAY))
    for field, value, rule in (
        ("meal", "half", "meal_is_known"),
        ("sleep_minutes", 301, "sleep_at_most_300_minutes"),
        ("toilet", "odd", "toilet_is_known"),
        ("mood", "sad", "mood_is_known"),
    ):
        refused(f"daylog_{rule}", lambda f=field, v=value: add.log("bong", TODAY, **{f: v}))
        refused(f"daylogcorrection_{rule}", lambda f=field, v=value: add.correction(sent, **{f: v}))


def test_a_child_has_one_log_a_day_and_a_class_is_sent_once(add, in_a, refused):
    in_a(lambda: (add.log("bong", TODAY), add.release(TODAY)))
    refused("daylog_once_per_student_day", lambda: add.log("bong", TODAY))
    refused("daylogrelease_once_per_class_day", lambda: add.release(TODAY))


def test_a_sent_log_stands_and_only_a_sent_log_is_corrected(add, in_a, refused):
    log = in_a(lambda: add.log("bong", TODAY, note="Ngoan"))
    mine = DayLog.objects.filter(pk=log.pk)
    refused("daylogcorrection_log_is_sent", lambda: add.correction(log, note="Quấy"))
    in_a(lambda: mine.update(note="Rất ngoan"))
    in_a(lambda: add.release(TODAY))
    refused("daylog_not_after_sending", lambda: mine.update(note="Quấy"))
    in_a(lambda: add.correction(log, note="Quấy"))
    in_a(lambda: add.log("dau", TODAY, note="Quên ghi"))  # the first log of a forgotten child
    assert in_a(lambda: mine.get().note) == "Rất ngoan"


def test_a_log_older_than_7_days_no_longer_changes(add, in_a, refused, without_rules):
    old = TODAY - 8 * DAY
    with without_rules("daylog"), without_rules("daylogrelease"):
        log = in_a(lambda: add.log("bong", old))
        refused("daylogcorrection_log_is_sent", lambda: add.correction(log))
        in_a(lambda: add.release(old))
    refused("daylogcorrection_open_for_7_days", lambda: add.correction(log, note="Quấy"))
    refused("daylog_open_for_7_days", lambda: DayLog.objects.filter(pk=log.pk).update(note="Quấy"))


def test_a_health_note_is_corrected_once_by_a_note_of_the_same_child(add, in_a, refused):
    refused("healthnote_text_not_blank", lambda: add.note("bong", TODAY, text=" "))
    first = in_a(lambda: add.note("bong", TODAY))
    refused("healthnote_corrects_the_childs", lambda: add.note("dau", TODAY, corrects=first))
    second = in_a(lambda: add.note("bong", TODAY, corrects=first))
    refused("healthnote_corrected_once", lambda: add.note("bong", TODAY, corrects=first))
    in_a(lambda: add.note("bong", TODAY, corrects=second))


def test_a_medicine_request_is_from_today_for_14_days_by_a_guardian_of_the_child(
    add, in_a, refused, family
):
    refused("medicinerequest_from_today", lambda: add.request(first=TODAY - DAY))
    refused("medicinerequest_at_most_14_days", lambda: add.request(last=TODAY + 14 * DAY))
    refused("medicinerequest_to_on_after_from_on", lambda: add.request(last=TODAY - DAY))
    for who in ("other", "aunt", "co1"):  # of another child, one whose link ended, a teacher
        refused("medicinerequest_guardian_is_linked", lambda w=who: add.request(who=w))
    refused("medicinerequest_words_not_blank", lambda: add.request(dose="  "))
    refused("medicinerequest_sent_open", lambda: add.request(status="withdrawn"))
    refused("medicinerequest_sent_open", lambda: add.request(withdrawn_at=timezone.now()))
    refused("medicinerequest_student_in_class", lambda: add.request("ech"))
    in_a(
        lambda: GuardianLink.objects.create(
            school=family["an"].school,
            membership=family["guardian"],
            student=family["an"],
            relation="mother",
            valid_from=TODAY - DAY,
        )
    )
    refused("medicinerequest_preschool_class", lambda: add.request("an"))
    in_a(lambda: add.request(last=TODAY + 13 * DAY))
    in_a(lambda: SchoolYear.objects.filter(pk=family["year"].pk).update(ends_on=TODAY - DAY))
    refused("medicinerequest_inside_school_year", lambda: add.request("cun", who="other"))


def test_the_same_medicine_is_open_once_for_a_day(add, in_a, refused):
    asked = in_a(lambda: add.request(last=TODAY + 2 * DAY))
    for first, last in ((TODAY, TODAY + 2 * DAY), (TODAY, TODAY + 4 * DAY), (TODAY + 2 * DAY,) * 2):
        refused(
            "medicinerequest_not_sent_twice",
            lambda f=first, t=last: add.request(first=f, last=t, who="father"),
        )
    in_a(lambda: add.request(dose="10 ml"))
    in_a(lambda: add.request(first=TODAY + 3 * DAY))
    in_a(lambda: MedicineRequest.objects.filter(pk=asked.pk).update(status="withdrawn"))
    in_a(lambda: add.request(last=TODAY + 2 * DAY))


def test_medicine_is_given_once_a_day_in_the_period_to_a_child_who_is_present(
    add, in_a, refused, family, without_rules
):
    with without_rules("medicinerequest"):
        asked = in_a(lambda: add.request(first=TODAY - 2 * DAY, last=TODAY))
        absent = in_a(lambda: add.request("cun", who="other"))
        untaken = in_a(lambda: add.request("cun", first=TODAY - DAY, who="other"))
        old = in_a(lambda: add.request(first=TODAY - 8 * DAY, dose="1"))
        before = in_a(lambda: add.request("dau", first=TODAY - 4 * DAY))
    refused("medicinegiven_open_for_7_days", lambda: add.given(old, TODAY - 8 * DAY))
    refused("medicinegiven_student_in_class", lambda: add.given(before, TODAY - 4 * DAY))
    refused("medicinegiven_in_the_period", lambda: add.given(asked, TODAY - 3 * DAY))
    refused("medicinegiven_not_in_the_future", lambda: add.given(asked, TODAY + DAY))
    refused("medicinegiven_child_is_present", lambda: add.given(absent))
    refused("medicinegiven_child_is_present", lambda: add.given(untaken, TODAY - DAY))
    in_a(lambda: (add.given(asked, TODAY - DAY), add.given(asked)))
    refused("medicinegiven_once_per_request_day", lambda: add.given(asked, at=time(0, 1)))


def test_a_giving_is_corrected_once_by_another_of_the_same_request(
    add, in_a, refused, without_rules
):
    with without_rules("medicinerequest"):
        asked = in_a(lambda: add.request(first=TODAY - DAY, last=TODAY))
    other = in_a(lambda: add.request(dose="1"))
    refused("medicinegiven_first_is_given", lambda: add.given(asked, was_given=False))
    first, elsewhere = in_a(lambda: (add.given(asked), add.given(other)))
    refused("medicinegiven_corrects_the_requests", lambda: add.given(asked, corrects=elsewhere))
    moved = in_a(lambda: add.given(asked, TODAY - DAY, corrects=first))
    refused("medicinegiven_corrected_once", lambda: add.given(asked, corrects=first))
    for on in (TODAY - DAY, TODAY):  # where it went, and where it is corrected instead
        refused("medicinegiven_once_per_request_day", lambda d=on: add.given(asked, d))
    in_a(lambda: add.given(asked, was_given=False, corrects=moved))
    in_a(lambda: add.given(asked, TODAY - DAY))


def test_a_correction_keeps_the_day_and_the_time_and_asks_nothing_else(
    add, in_a, refused, family, without_rules
):
    with without_rules("medicinerequest"):
        asked = in_a(lambda: add.request(first=TODAY - 8 * DAY, last=TODAY))
    todays = in_a(lambda: add.request(dose="1"))
    first, second = in_a(lambda: (add.given(asked), add.given(todays)))
    for on, rule in ((TODAY + DAY, "not_in_the_future"), (TODAY - 8 * DAY, "open_for_7_days")):
        refused(f"medicinegiven_{rule}", lambda d=on: add.given(asked, d, corrects=first))
    refused("medicinegiven_in_the_period", lambda: add.given(todays, TODAY - DAY, corrects=second))
    in_a(
        lambda: (
            DayAttendance.objects.filter(student=family["bong"]).update(status="absent_excused"),
            GuardianLink.objects.filter(student=family["bong"]).update(valid_to=TODAY - 9 * DAY),
            MedicineRequest.objects.filter(pk=asked.pk).update(status="withdrawn"),
        )
    )
    in_a(lambda: add.given(asked, at=soon(), corrects=first))


def test_no_medicine_after_a_withdrawal_or_once_the_senders_link_has_ended(
    add, in_a, refused, family
):
    asked = in_a(add.request)
    fathers = in_a(lambda: add.request(who="father", when_to_give="sau giấc ngủ"))
    in_a(lambda: MedicineRequest.objects.filter(pk=asked.pk).update(status="withdrawn"))
    assert in_a(lambda: MedicineRequest.objects.get(pk=asked.pk).withdrawn_at)
    refused("medicinegiven_not_withdrawn", lambda: add.given(asked, at=soon()))
    in_a(lambda: add.given(asked))  # before it
    refused(
        "medicinerequest_withdrawn_for_good",
        lambda: MedicineRequest.objects.filter(pk=asked.pk).update(status="open"),
    )
    links = GuardianLink.objects.filter(membership=family["father"])
    in_a(lambda: links.update(valid_to=TODAY - DAY))
    refused("medicinegiven_guardian_is_linked", lambda: add.given(fathers))


def test_what_a_family_relies_on_is_only_added(add, in_a, schools):
    log = in_a(lambda: add.log("bong", TODAY))
    release = in_a(lambda: add.release(TODAY))
    correction = in_a(lambda: add.correction(log))
    note, request = in_a(lambda: add.note("bong", TODAY)), in_a(add.request)
    given = in_a(lambda: add.given(request))
    changes = [(row, {"on": TODAY}) for row in (log, release, note, given)]
    changes += [
        (correction, {"note": "x"}),
        (note, {"text": "x"}),
        (given, {"note": "x"}),
        (given, {"was_given": False}),
        (request, {"medicine": "x"}),
        (request, {"dose": "x"}),
        (request, {"when_to_give": "x"}),
        (request, {"to_on": TODAY}),
        (request, {"withdrawn_at": timezone.now()}),
    ]
    for row, change in changes:
        found = type(row).objects.filter(pk=row.pk)
        with pytest.raises(ProgrammingError, match="permission denied"):
            in_a(lambda f=found, c=change: f.update(**c))
    for row in (log, release, correction, note, request, given):
        found = type(row).objects.filter(pk=row.pk)
        with pytest.raises(ProgrammingError, match="permission denied"):
            in_a(lambda f=found: f._raw_delete("default"))


def test_another_school_sees_none_of_it(schools, add, in_a):
    def everything():
        log = add.log("bong", TODAY)
        add.release(TODAY)
        add.correction(log)
        add.note("bong", TODAY)
        add.given(add.request())

    in_a(everything)
    for model in MODELS:
        assert in_a(lambda m=model: m.objects.count()) == 1
        with school_scope(schools[1].pk):
            assert not model.objects.exists()


def test_going_back_stops_before_the_logs_are_dropped(add, in_a):
    note, given = in_a(lambda: (add.note("bong", TODAY), add.given(add.request())))
    in_a(lambda: add.given(given.request, corrects=given))
    with owner_role():
        try:
            with pytest.raises(IntegrityError, match="grade_number_in_1_to_12"):
                call_command("migrate", "schools", "0017", verbosity=0)
        finally:
            call_command("migrate", verbosity=0)
    assert in_a(lambda: HealthNote.objects.filter(pk=note.pk).exists())
    assert in_a(lambda: MedicineGiven.objects.filter(corrects=given).exists())
