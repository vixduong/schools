from datetime import timedelta

from django.contrib.postgres.constraints import ExclusionConstraint
from django.contrib.postgres.fields import RangeOperators
from django.db import models
from django.db.models import F, Q
from django.utils import timezone

from accounts.models import PHONE_PATTERN
from schools.models import TenantModel, _daterange

from .observation_models import (  # noqa: F401  (Django finds an app's models here)
    Domain,
    Observation,
    PreschoolSetting,
    Stage,
    StageAssessment,
    StageRelease,
)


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


class HealthCondition(TenantModel):
    """An allergy, a condition or a diet of a Preschool child, in force until it is ended, which
    counts at once and is written once. Its words never change: a correction is a new row naming the
    one it takes the place of. One a Guardian wrote is `proposed` until staff accept it, and shown
    all the same: an allergy is never held back (trigger `healthcondition_rules`). Its words and the
    child are never in the audit log, a notice, an error or a log line."""

    class Kind(models.TextChoices):
        ALLERGY = "allergy"
        CONDITION = "condition"
        DIET = "diet"

    student = models.ForeignKey("schools.Student", on_delete=models.PROTECT, db_constraint=False)
    kind = models.CharField(max_length=10, choices=Kind)
    what = models.CharField(max_length=200)
    what_to_do = models.CharField(max_length=1000, blank=True, default="")
    from_on = models.DateField()
    by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    accepted_by = models.ForeignKey(  # staff's own row: its writer
        "accounts.Membership",
        on_delete=models.PROTECT,
        db_constraint=False,
        null=True,
        related_name="+",
    )
    ended_on = models.DateField(null=True)  # the first day it no longer counts
    ended_by = models.ForeignKey(
        "accounts.Membership",
        on_delete=models.PROTECT,
        db_constraint=False,
        null=True,
        related_name="+",
    )
    corrects = models.ForeignKey(
        "self", on_delete=models.PROTECT, db_constraint=False, null=True, related_name="+"
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="healthcondition_school_id_key"),
            models.UniqueConstraint(
                fields=["school", "corrects"], name="healthcondition_corrected_once"
            ),
            models.CheckConstraint(
                condition=Q(kind__in=["allergy", "condition", "diet"]),
                name="healthcondition_kind_is_known",
            ),
            models.CheckConstraint(
                condition=~Q(what__regex=r"^\s*$"), name="healthcondition_what_not_blank"
            ),
            models.CheckConstraint(
                condition=Q(ended_on__isnull=True, ended_by__isnull=True)
                | Q(ended_on__isnull=False, ended_by__isnull=False),
                name="healthcondition_ended_by_whom",
            ),
        ]
        indexes = [models.Index(fields=["school", "student"], name="healthcondition_student")]

    def __str__(self):
        return f"{self.student_id} {self.pk}"

    @property
    def proposed(self):
        return self.accepted_by_id is None


class Growth(TenantModel):
    """A child's height and weight on a day, as measured: no index and no judgement. Only ever
    added: a correction is a new row of the same child and day naming the one it corrects, once, and
    the one nothing corrects counts. A correction without figures takes a measurement back, one of
    another child or day (trigger `growth_rules`). The figures and the child are never in the audit
    log, a notice or a log line."""

    student = models.ForeignKey("schools.Student", on_delete=models.PROTECT, db_constraint=False)
    on = models.DateField()
    height_cm = models.DecimalField(max_digits=4, decimal_places=1, null=True)
    weight_kg = models.DecimalField(max_digits=4, decimal_places=1, null=True)
    corrects = models.ForeignKey(
        "self", on_delete=models.PROTECT, db_constraint=False, null=True, related_name="+"
    )
    by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="growth_school_id_key"),
            models.UniqueConstraint(
                fields=["school", "student", "on"],
                condition=Q(corrects__isnull=True),
                name="growth_once_per_student_day",
            ),
            models.UniqueConstraint(fields=["school", "corrects"], name="growth_corrected_once"),
            models.CheckConstraint(
                condition=Q(height_cm__isnull=True) | Q(height_cm__gte=30, height_cm__lte=150),
                name="growth_height_30_to_150_cm",
            ),
            models.CheckConstraint(
                condition=Q(weight_kg__isnull=True) | Q(weight_kg__gte=2, weight_kg__lte=80),
                name="growth_weight_2_to_80_kg",
            ),
            models.CheckConstraint(
                condition=Q(height_cm__isnull=False, weight_kg__isnull=False)
                | Q(height_cm__isnull=True, weight_kg__isnull=True, corrects__isnull=False),
                name="growth_has_both_figures",
            ),
        ]
        indexes = [models.Index(fields=["school", "student", "on"], name="growth_student_day")]

    def __str__(self):
        return f"{self.student_id} {self.on}"

    @property
    def corrected(self):
        return self.corrects_id is not None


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


def upload_path(instance, filename):
    """The view names the file (`<school_id>/<kind>/<uuid>.<ext>`); the client's name is never a
    storage key."""
    return filename


class Collector(TenantModel):
    """An adult beside the Guardians who may collect a Preschool child, until taken off the list,
    which counts at once. Its words never change: a new phone is a new row. Added by a Guardian who
    may collect the child, or on a Guardian's word by a homeroom teacher of the child's class, then
    from tomorrow on: nobody gets on the list at the door (trigger `collector_rules`). It stands
    when the link of who added it ends. A linked Guardian needs no row (`GuardianLink.may_collect`).
    Name, relation, phone and photo are never in the audit log, a notice or a log line."""

    student = models.ForeignKey("schools.Student", on_delete=models.PROTECT, db_constraint=False)
    name = models.CharField(max_length=150)
    relation = models.CharField(max_length=50)
    phone = models.CharField(max_length=20)
    photo = models.FileField(upload_to=upload_path, max_length=255, blank=True)
    added_by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    from_on = models.DateField()
    ended_on = models.DateField(null=True)
    ended_by = models.ForeignKey(
        "accounts.Membership",
        on_delete=models.PROTECT,
        db_constraint=False,
        null=True,
        related_name="+",
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="collector_school_id_key"),
            # Twice on the list, one taken off would still collect.
            models.UniqueConstraint(
                fields=["school", "student", "phone"],
                condition=Q(ended_on__isnull=True),
                name="collector_once_on_the_list",
            ),
            models.CheckConstraint(
                condition=~Q(name__regex=r"^\s*$") & ~Q(relation__regex=r"^\s*$"),
                name="collector_words_not_blank",
            ),
            models.CheckConstraint(
                condition=Q(phone__regex=PHONE_PATTERN), name="collector_phone_is_normalized"
            ),
            models.CheckConstraint(
                condition=Q(ended_on__isnull=True, ended_by__isnull=True)
                | Q(ended_on__isnull=False, ended_by__isnull=False),
                name="collector_ended_by_whom",
            ),
        ]

    def __str__(self):
        return f"{self.student_id} {self.pk}"


class PickupBar(TenantModel):
    """The School decided that somebody does not collect a child: `who`, in words, is shown to the
    child's teachers. With a `guardian` the database holds it too: while the bar is in force that
    Guardian neither collects the child nor names who does (`pickup_is_barred`). By the principal
    board. The words, the document and the Guardian are never in the audit log or a notice."""

    student = models.ForeignKey("schools.Student", on_delete=models.PROTECT, db_constraint=False)
    who = models.CharField(max_length=300)
    guardian = models.ForeignKey(
        "accounts.Membership",
        on_delete=models.PROTECT,
        db_constraint=False,
        null=True,
        related_name="+",
    )
    document = models.FileField(upload_to=upload_path, max_length=255, blank=True)
    from_on = models.DateField()
    ended_on = models.DateField(null=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="pickupbar_school_id_key"),
            models.CheckConstraint(
                condition=~Q(who__regex=r"^\s*$"), name="pickupbar_who_not_blank"
            ),
        ]
        indexes = [models.Index(fields=["school", "student"], name="pickupbar_student")]

    def __str__(self):
        return f"{self.student_id} {self.pk}"


class DayPermission(TenantModel):
    """A Guardian lets somebody collect a child on one day, once. Withdrawn until it is used, never
    changed otherwise (trigger `daypermission_rules`). It counts while its giver may collect the
    child. Name and phone are never in the audit log, a notice or a log line."""

    student = models.ForeignKey("schools.Student", on_delete=models.PROTECT, db_constraint=False)
    on = models.DateField()
    name = models.CharField(max_length=150)
    phone = models.CharField(max_length=20)
    given_by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    withdrawn_at = models.DateTimeField(null=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="daypermission_school_id_key"),
            # Given twice, one withdrawn would still count.
            models.UniqueConstraint(
                fields=["school", "student", "on", "phone"],
                condition=Q(withdrawn_at__isnull=True),
                name="daypermission_not_given_twice",
            ),
            models.CheckConstraint(
                condition=~Q(name__regex=r"^\s*$"), name="daypermission_name_not_blank"
            ),
            models.CheckConstraint(
                condition=Q(phone__regex=PHONE_PATTERN), name="daypermission_phone_is_normalized"
            ),
        ]

    def __str__(self):
        return f"{self.student_id} {self.on}"


class HandOver(TenantModel):
    """A child was handed to a Guardian, to somebody on the list or to who has a Guardian's
    permission for the day: today, to who may collect the child now, and only a child marked present
    (trigger `handover_rules`, by the School's clock). Only ever added: a correction names the row
    it corrects, so one is in force per child and day, the one nothing corrects. When that one says
    `was_handed_over` false, what it names was recorded by mistake: the child is still to be
    collected, and the next hand-over names it in `corrects`."""

    student = models.ForeignKey("schools.Student", on_delete=models.PROTECT, db_constraint=False)
    on = models.DateField()
    time = models.TimeField()
    was_handed_over = models.BooleanField(default=True)  # false only in a correction, of nobody
    guardian = models.ForeignKey(
        "accounts.Membership",
        on_delete=models.PROTECT,
        db_constraint=False,
        null=True,
        related_name="+",
    )
    collector = models.ForeignKey(
        Collector, on_delete=models.PROTECT, db_constraint=False, null=True
    )
    permission = models.ForeignKey(
        DayPermission, on_delete=models.PROTECT, db_constraint=False, null=True
    )
    by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    corrects = models.ForeignKey(
        "self", on_delete=models.PROTECT, db_constraint=False, null=True, related_name="+"
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="handover_school_id_key"),
            models.UniqueConstraint(
                fields=["school", "student", "on"],
                condition=Q(corrects__isnull=True),
                name="handover_once_per_child_day",
            ),
            models.UniqueConstraint(fields=["school", "corrects"], name="handover_corrected_once"),
            models.CheckConstraint(
                condition=Q(was_handed_over=True)
                & (
                    Q(guardian__isnull=False, collector__isnull=True, permission__isnull=True)
                    | Q(guardian__isnull=True, collector__isnull=False, permission__isnull=True)
                    | Q(guardian__isnull=True, collector__isnull=True, permission__isnull=False)
                )
                | Q(
                    was_handed_over=False,
                    guardian__isnull=True,
                    collector__isnull=True,
                    permission__isnull=True,
                    corrects__isnull=False,
                ),
                name="handover_names_one",
            ),
        ]
        indexes = [models.Index(fields=["school", "student", "on"], name="handover_student_day")]

    def __str__(self):
        return f"{self.student_id} {self.on}"


class Menu(TenantModel):
    """What the School cooks for one meal of a day, in the principal board's words (M6). Blank: none
    said. Nothing matches it with a child's allergies: it would be trusted to catch them all."""

    class Meal(models.TextChoices):  # in the order of the day, which is that of the letters
        BREAKFAST = "breakfast"
        LUNCH = "lunch"
        SNACK = "snack"

    on = models.DateField()
    meal = models.CharField(max_length=10, choices=Meal)
    text = models.CharField(max_length=500, blank=True, default="")
    by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    at = models.DateTimeField(default=timezone.now)  # of the last change

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="menu_school_id_key"),
            models.UniqueConstraint(fields=["school", "on", "meal"], name="menu_once_per_day_meal"),
            models.CheckConstraint(
                condition=Q(meal__in=["breakfast", "lunch", "snack"]), name="menu_meal_is_known"
            ),
        ]

    def __str__(self):
        return f"{self.on} {self.meal}"
