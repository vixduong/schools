from datetime import timedelta

from django.contrib.postgres.constraints import ExclusionConstraint
from django.contrib.postgres.fields import RangeOperators
from django.db import models
from django.db.models import F, Q
from django.utils import timezone

from schools.models import TenantModel, _daterange


class DayAttendance(TenantModel):
    """A Preschool child's attendance of one day: one mark per child and day, whatever the class.
    The app role corrects a mark, or moves it to the class the child was in that day after all (a
    backdated class change), and never deletes one. The trigger `dayattendance_rules` holds the
    rest: a Preschool class the child is in that day, a day of its School year that has come, at
    most 7 days ago (the School's day). Every correction is audited (all in the migration)."""

    class Status(models.TextChoices):
        PRESENT = "present"
        ABSENT_EXCUSED = "absent_excused"
        ABSENT_UNEXCUSED = "absent_unexcused"

    student = models.ForeignKey("schools.Student", on_delete=models.PROTECT, db_constraint=False)
    school_class = models.ForeignKey(
        "schools.SchoolClass", on_delete=models.PROTECT, db_constraint=False
    )
    on = models.DateField()
    status = models.CharField(max_length=20, choices=Status)
    arrived_at = models.TimeField(null=True)
    by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    at = models.DateTimeField(default=timezone.now)  # of the last change: what a save expects

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["school", "student", "on"], name="dayattendance_once_per_student_day"
            ),
            models.UniqueConstraint(fields=["school", "id"], name="dayattendance_school_id_key"),
            models.CheckConstraint(
                condition=Q(status__in=["present", "absent_excused", "absent_unexcused"]),
                name="dayattendance_status_is_known",
            ),
            models.CheckConstraint(
                condition=Q(arrived_at__isnull=True) | Q(status="present"),
                name="dayattendance_arrives_when_present",
            ),
        ]
        indexes = [
            models.Index(fields=["school", "school_class", "on"], name="dayattendance_class_day")
        ]

    def __str__(self):
        return f"{self.student_id} {self.on} {self.status}"


class LogValues(TenantModel):
    """What a child's day log says, in the log itself and in each correction of it. Blank: not
    filled in."""

    class Meal(models.TextChoices):
        ALL = "all"
        MOST = "most"
        SOME = "some"
        NONE = "none"

    class Toilet(models.TextChoices):
        NORMAL = "normal"
        UNUSUAL = "unusual"

    class Mood(models.TextChoices):
        HAPPY = "happy"
        CALM = "calm"
        UPSET = "upset"

    VALUES = ("meal", "sleep_minutes", "toilet", "mood", "note")

    meal = models.CharField(max_length=10, choices=Meal, blank=True, default="")
    sleep_minutes = models.PositiveSmallIntegerField(null=True, blank=True)
    toilet = models.CharField(max_length=10, choices=Toilet, blank=True, default="")
    mood = models.CharField(max_length=10, choices=Mood, blank=True, default="")
    note = models.CharField(max_length=500, blank=True, default="")  # to the Guardian
    by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    at = models.DateTimeField(default=timezone.now)  # of the last change: what a save expects

    class Meta:
        abstract = True
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="%(class)s_school_id_key"),
            models.CheckConstraint(
                condition=Q(meal__in=["", "all", "most", "some", "none"]),
                name="%(class)s_meal_is_known",
            ),
            models.CheckConstraint(
                condition=Q(sleep_minutes__isnull=True) | Q(sleep_minutes__lte=300),
                name="%(class)s_sleep_at_most_300_minutes",
            ),
            models.CheckConstraint(
                condition=Q(toilet__in=["", "normal", "unusual"]),
                name="%(class)s_toilet_is_known",
            ),
            models.CheckConstraint(
                condition=Q(mood__in=["", "happy", "calm", "upset"]),
                name="%(class)s_mood_is_known",
            ),
        ]

    def values(self):
        return {name: getattr(self, name) for name in self.VALUES}


class DayLog(LogValues):
    """A Preschool child's day: one per child and day, whatever the class. Its class's teachers
    write it until that class's day is sent (`DayLogRelease`); from then on it stands and what
    changes is a `DayLogCorrection` (trigger `daylog_rules`, with the day and the class, as
    `dayattendance_rules`). A first log of a sent day is still written."""

    student = models.ForeignKey("schools.Student", on_delete=models.PROTECT, db_constraint=False)
    school_class = models.ForeignKey(
        "schools.SchoolClass", on_delete=models.PROTECT, db_constraint=False
    )
    on = models.DateField()

    class Meta(LogValues.Meta):
        constraints = [
            *LogValues.Meta.constraints,
            models.UniqueConstraint(
                fields=["school", "student", "on"], name="daylog_once_per_student_day"
            ),
        ]
        indexes = [models.Index(fields=["school", "school_class", "on"], name="daylog_class_day")]

    def __str__(self):
        return f"{self.student_id} {self.on}"


class DayLogCorrection(LogValues):
    """The new values of a sent log, all of them: the latest one counts. Only ever added."""

    log = models.ForeignKey(DayLog, on_delete=models.PROTECT, db_constraint=False)

    class Meta(LogValues.Meta):
        indexes = [models.Index(fields=["school", "log", "id"], name="daylogcorrection_latest")]

    def __str__(self):
        return f"{self.log_id} {self.at}"


class DayLogRelease(TenantModel):
    """A class's day, sent: from then on the Guardians see its logs. Only ever added."""

    school_class = models.ForeignKey(
        "schools.SchoolClass", on_delete=models.PROTECT, db_constraint=False
    )
    on = models.DateField()
    by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    at = models.DateTimeField(default=timezone.now)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="daylogrelease_school_id_key"),
            models.UniqueConstraint(
                fields=["school", "school_class", "on"], name="daylogrelease_once_per_class_day"
            ),
        ]

    def __str__(self):
        return f"{self.school_class_id} {self.on}"


class HealthNote(TenantModel):
    """What happened to a child's health, shown to the Guardians at once. Only ever added: a
    correction is a new one naming the one it corrects, once. Its text is never in the audit log,
    a notice, an error or a log line."""

    student = models.ForeignKey("schools.Student", on_delete=models.PROTECT, db_constraint=False)
    on = models.DateField()
    time = models.TimeField()
    text = models.CharField(max_length=1000)
    corrects = models.ForeignKey(
        "self", on_delete=models.PROTECT, db_constraint=False, null=True, related_name="+"
    )
    by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="healthnote_school_id_key"),
            models.UniqueConstraint(
                fields=["school", "corrects"], name="healthnote_corrected_once"
            ),
            models.CheckConstraint(
                condition=~Q(text__regex=r"^\s*$"), name="healthnote_text_not_blank"
            ),
        ]
        indexes = [models.Index(fields=["school", "student", "on"], name="healthnote_student_day")]

    def __str__(self):
        return f"{self.student_id} {self.on}"


class MedicineRequest(TenantModel):
    """A Guardian asks the School to give a child a medicine, on each day of a period. Its words
    never change: a mistake is withdrawn and sent again."""

    class Status(models.TextChoices):
        OPEN = "open"
        WITHDRAWN = "withdrawn"

    student = models.ForeignKey("schools.Student", on_delete=models.PROTECT, db_constraint=False)
    guardian = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    from_on = models.DateField()
    to_on = models.DateField()
    medicine = models.CharField(max_length=150)
    dose = models.CharField(max_length=150)
    when_to_give = models.CharField(max_length=200)
    status = models.CharField(max_length=10, choices=Status, default=Status.OPEN)
    withdrawn_at = models.DateTimeField(null=True, editable=False)  # set by the trigger

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="medicinerequest_school_id_key"),
            # The same words open twice for one day would be given twice.
            ExclusionConstraint(
                name="medicinerequest_not_sent_twice",
                expressions=[
                    ("school", RangeOperators.EQUAL),
                    ("student", RangeOperators.EQUAL),
                    ("medicine", RangeOperators.EQUAL),
                    ("dose", RangeOperators.EQUAL),
                    ("when_to_give", RangeOperators.EQUAL),
                    (_daterange("from_on", "to_on"), RangeOperators.OVERLAPS),
                ],
                condition=Q(status="open"),
            ),
            models.CheckConstraint(
                condition=Q(status__in=["open", "withdrawn"]),
                name="medicinerequest_status_is_known",
            ),
            models.CheckConstraint(
                condition=Q(to_on__gte=F("from_on")), name="medicinerequest_to_on_after_from_on"
            ),
            models.CheckConstraint(
                condition=Q(to_on__lte=F("from_on") + timedelta(days=13)),
                name="medicinerequest_at_most_14_days",
            ),
            models.CheckConstraint(
                condition=~Q(medicine__regex=r"^\s*$")
                & ~Q(dose__regex=r"^\s*$")
                & ~Q(when_to_give__regex=r"^\s*$"),
                name="medicinerequest_words_not_blank",
            ),
        ]

    def __str__(self):
        return f"{self.student_id} {self.from_on}"

    def givings(self, on=None):
        """The givings as they stand: of each, the last row that corrects it. With a day, those
        recorded for it at first or now."""
        rows = sorted(self.medicinegiven_set.all(), key=lambda row: row.pk)
        correction = {row.corrects_id: row for row in rows}
        found = []
        for first in rows:
            if first.corrects_id is None:
                last = first
                while last.pk in correction:
                    last = correction[last.pk]
                if on in (None, first.on, last.on):
                    found.append(last)
        return sorted(found, key=lambda row: (row.on, row.pk))


class MedicineGiven(TenantModel):
    """Who gave the medicine of a request, on which day and when: once a day (one given twice a day
    is two requests). Only ever added: a correction is a new row naming the one it corrects, once,
    and may say that it was not given (trigger `medicinegiven_rules`). The last one counts."""

    request = models.ForeignKey(MedicineRequest, on_delete=models.PROTECT, db_constraint=False)
    on = models.DateField()
    time = models.TimeField()
    was_given = models.BooleanField(default=True)  # false only in a correction
    note = models.CharField(max_length=500, blank=True, default="")
    corrects = models.ForeignKey(
        "self", on_delete=models.PROTECT, db_constraint=False, null=True, related_name="+"
    )
    by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    at = models.DateTimeField(default=timezone.now)  # when it was recorded

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="medicinegiven_school_id_key"),
            models.UniqueConstraint(
                fields=["school", "request", "on"],
                condition=Q(corrects__isnull=True),
                name="medicinegiven_once_per_request_day",
            ),
            models.UniqueConstraint(
                fields=["school", "corrects"], name="medicinegiven_corrected_once"
            ),
        ]

    def __str__(self):
        return f"{self.request_id} {self.on}"

    @property
    def corrected(self):
        return self.corrects_id is not None
