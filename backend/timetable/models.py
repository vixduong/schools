from datetime import timedelta

from django.contrib.postgres.constraints import ExclusionConstraint
from django.contrib.postgres.fields import DateTimeRangeField, RangeOperators
from django.db import models
from django.db.models import F, Func, Q
from django.utils import timezone

from schools.models import TenantModel, _daterange


class BellTimes(Func):
    """tsrange(day + starts_at, day + ends_at): a bell period's times on a fixed day."""

    template = "tsrange('2000-01-01'::date + %(expressions)s)"
    arg_joiner = ", '2000-01-01'::date + "
    output_field = DateTimeRangeField()

    def __init__(self):
        super().__init__(F("starts_at"), F("ends_at"))

    def deconstruct(self):
        return "timetable.models.BellTimes", (), {}


class BellPeriod(TenantModel):
    """One numbered period of a session in a school year, with its clock times. The times are a
    schedule, not a dated fact, so they may be edited; a period that entries use is never deleted
    (the composite foreign key from TimetableEntry refuses it, and the API has no DELETE)."""

    class Session(models.TextChoices):
        MORNING = "morning"
        AFTERNOON = "afternoon"

    school_year = models.ForeignKey(
        "schools.SchoolYear", on_delete=models.PROTECT, db_constraint=False
    )
    session = models.CharField(max_length=10, choices=Session)
    number = models.PositiveSmallIntegerField()
    starts_at = models.TimeField()
    ends_at = models.TimeField()

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["school", "school_year", "session", "number"], name="bellperiod_slot_key"
            ),
            models.UniqueConstraint(fields=["school", "id"], name="bellperiod_school_id_key"),
            # Target of TimetableEntry's (school, school_year, bell_period) foreign key.
            models.UniqueConstraint(
                fields=["school", "school_year", "id"], name="bellperiod_school_year_id_key"
            ),
            models.CheckConstraint(
                condition=Q(starts_at__lt=models.F("ends_at")), name="bellperiod_ends_after_start"
            ),
            models.CheckConstraint(
                condition=Q(number__gte=1, number__lte=5), name="bellperiod_number_in_1_to_5"
            ),
            # Breaks are the gaps between periods, so two periods of a year never overlap
            # (half-open: one may start the minute another ends). Times sit on a fixed day.
            ExclusionConstraint(
                name="bellperiod_no_overlap",
                expressions=[
                    ("school", RangeOperators.EQUAL),
                    ("school_year", RangeOperators.EQUAL),
                    (BellTimes(), RangeOperators.OVERLAPS),
                ],
            ),
            models.CheckConstraint(
                condition=Q(session__in=["morning", "afternoon"]),
                name="bellperiod_session_is_known",
            ),
        ]

    def __str__(self):
        return f"{self.session} {self.number}"


class TimetableEntry(TenantModel):
    """A class's subject, teacher and room in one bell period of a weekday, for a period of dates
    [valid_from, valid_to] (open-ended while valid_to is null, in force only inside its school
    year). A new timetable replaces the old from a day by ending the old rows the day before
    (`classes/{id}/timetable/`). The class, the teacher and the room each have at most one entry
    in a slot at a time (exclusion constraints; a NULL room never clashes). The School year of the
    class and of the bell period is the entry's `school_year` (composite foreign keys); the
    triggers `timetableentry_inside_school_year`, `timetableentry_teacher_teaches` and
    `school_year_keeps_its_timetable` hold the cross-table rules, in the migrations."""

    school_year = models.ForeignKey(
        "schools.SchoolYear", on_delete=models.PROTECT, db_constraint=False
    )
    school_class = models.ForeignKey(
        "schools.SchoolClass", on_delete=models.PROTECT, db_constraint=False
    )
    weekday = models.PositiveSmallIntegerField()  # ISO: 1 = Monday ... 7 = Sunday
    bell_period = models.ForeignKey(BellPeriod, on_delete=models.PROTECT, db_constraint=False)
    subject = models.ForeignKey("schools.Subject", on_delete=models.PROTECT, db_constraint=False)
    teacher = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    room = models.ForeignKey(
        "schools.Room", null=True, blank=True, on_delete=models.PROTECT, db_constraint=False
    )
    valid_from = models.DateField()
    valid_to = models.DateField(null=True, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="timetableentry_school_id_key"),
            models.CheckConstraint(
                condition=Q(weekday__gte=1, weekday__lte=7), name="timetableentry_weekday_in_1_to_7"
            ),
            models.CheckConstraint(
                condition=Q(valid_to__isnull=True) | Q(valid_to__gte=models.F("valid_from")),
                name="timetableentry_valid_to_after_valid_from",
            ),
            *(
                ExclusionConstraint(
                    name=f"timetableentry_{name}_clash",
                    expressions=[
                        ("school", RangeOperators.EQUAL),
                        (column, RangeOperators.EQUAL),
                        ("weekday", RangeOperators.EQUAL),
                        ("bell_period", RangeOperators.EQUAL),
                        (_daterange("valid_from", "valid_to"), RangeOperators.OVERLAPS),
                    ],
                )
                for name, column in (
                    ("class", "school_class"),
                    ("teacher", "teacher"),
                    ("room", "room"),
                )
            ),
            # "Inside its school year" and "the teacher teaches it" are triggers, in the migration.
        ]

    def __str__(self):
        return f"{self.school_class_id} day {self.weekday} period {self.bell_period_id}"


class AttendanceMark(TenantModel):
    """One student's attendance in one held period (a TimetableEntry on a date). A period is taken
    when it has marks; the sheet is saved whole, so a taken period has a mark for every student
    enrolled in the class when it was taken (one who left the class since keeps the mark, and the
    sheet still lists it). The app role may correct a mark's status and note (never its entry,
    date or student) and never delete one. Triggers `attendancemark_fits_entry` (the entry is in
    force on `on`, on its weekday), `attendancemark_student_enrolled` and
    `attendancemark_not_in_the_future` hold the cross-table rules, and
    `timetableentry_keeps_its_attendance` stops an entry losing its marks;
    `attendancemark_report_card_open` keeps the absences a live report card counted; an update of a
    mark dated before the day it is made is audited (all in the migrations)."""

    class Status(models.TextChoices):
        PRESENT = "present"
        LATE = "late"
        ABSENT_EXCUSED = "absent_excused"
        ABSENT_UNEXCUSED = "absent_unexcused"

    entry = models.ForeignKey(TimetableEntry, on_delete=models.PROTECT, db_constraint=False)
    on = models.DateField()
    student = models.ForeignKey("schools.Student", on_delete=models.PROTECT, db_constraint=False)
    status = models.CharField(max_length=20, choices=Status)
    note = models.CharField(max_length=200, blank=True)
    recorded_by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    recorded_at = models.DateTimeField(default=timezone.now)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["school", "entry", "on", "student"],
                name="attendancemark_once_per_student_period_day",
            ),
            models.UniqueConstraint(fields=["school", "id"], name="attendancemark_school_id_key"),
            models.CheckConstraint(
                condition=Q(status__in=["present", "late", "absent_excused", "absent_unexcused"]),
                name="attendancemark_status_is_known",
            ),
        ]

    def __str__(self):
        return f"{self.student_id} {self.on} {self.status}"


class LeaveRequest(TenantModel):
    """A Guardian's request that a student be away from `from_on` to `to_on` (whole days,
    inclusive, at most 30). A ticket with a lifecycle: it is `waiting` until the homeroom teacher
    or the principal board approves or declines it (declining needs a comment) or its sender
    cancels it; then it never changes again (trigger `leaverequest_lifecycle`, which also freezes
    every other column). A waiting or approved request holds its days: another for the same
    student over them is refused (`leaverequest_no_overlap`). The app role never deletes one."""

    class Status(models.TextChoices):
        WAITING = "waiting"
        APPROVED = "approved"
        DECLINED = "declined"
        CANCELLED = "cancelled"

    student = models.ForeignKey("schools.Student", on_delete=models.PROTECT, db_constraint=False)
    sent_by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    from_on = models.DateField()
    to_on = models.DateField()
    reason = models.CharField(max_length=500)
    status = models.CharField(max_length=10, choices=Status, default=Status.WAITING)
    sent_at = models.DateTimeField(default=timezone.now)
    decided_by = models.ForeignKey(
        "accounts.Membership",
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        db_constraint=False,
        related_name="+",
    )
    decided_at = models.DateTimeField(null=True, blank=True)
    decision_comment = models.CharField(max_length=500, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="leaverequest_school_id_key"),
            models.CheckConstraint(
                condition=Q(to_on__gte=F("from_on")), name="leaverequest_to_on_after_from_on"
            ),
            models.CheckConstraint(
                condition=Q(to_on__lte=F("from_on") + timedelta(days=29)),
                name="leaverequest_at_most_30_days",
            ),
            models.CheckConstraint(condition=~Q(reason=""), name="leaverequest_reason_not_empty"),
            # A decision is recorded exactly when the request was approved or declined (which also
            # keeps the status to the four known ones).
            models.CheckConstraint(
                condition=(
                    Q(status__in=["approved", "declined"])
                    & Q(decided_by__isnull=False, decided_at__isnull=False)
                )
                | (
                    Q(status__in=["waiting", "cancelled"])
                    & Q(decided_by__isnull=True, decided_at__isnull=True)
                ),
                name="leaverequest_decision_matches_status",
            ),
            models.CheckConstraint(
                condition=~Q(status="declined", decision_comment=""),
                name="leaverequest_declined_has_comment",
            ),
            # One live request per student and day; a declined or cancelled one frees its days.
            ExclusionConstraint(
                name="leaverequest_no_overlap",
                expressions=[
                    ("school", RangeOperators.EQUAL),
                    ("student", RangeOperators.EQUAL),
                    (_daterange("from_on", "to_on"), RangeOperators.OVERLAPS),
                ],
                condition=Q(status__in=["waiting", "approved"]),
            ),
        ]

    def __str__(self):
        return f"{self.student_id} {self.from_on}..{self.to_on} {self.status}"
