from django.contrib.postgres.fields import ArrayField
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models
from django.db.models import F, Func, Q

from schools.models import TenantModel

NOW = Func(function="now", output_field=models.DateTimeField())
MAX_TEXT = 5000
MAX_CAPACITY = 5000
MAX_POINTS = 10


class Activity(TenantModel):
    """An extracurricular event or club (GLOSSARY "Activity") of one class, or of the whole School
    when `school_class` is null, then for the Grades in `grades` (empty: all). Its `lead` is staff
    (trigger `activity_rules`), and so is whoever runs it, by the engine's `activity.manage`.

    `draft` → `open` (with a session) → `closed`, and any of them → `cancelled`, which is final and
    has a reason that families read. Leaving the School's grounds (`off_grounds`) needs consent.
    Once open, whom it is for and what a Guardian agrees to do not change, and `capacity` (null: no
    limit) does not go below the places taken (all in `activity_rules`). A changed capacity moves
    the queue (`activity_capacity_fills`). No DELETE. Audited without its texts.

    `points` is what taking part is worth, to a student present in at least `sessions_needed` of
    its sessions (null: all of them); both are fixed once open (trigger `activity_points_rules`).
    What a student has is worked out on read (SQL `activity_points`), never stored."""

    class Status(models.TextChoices):
        DRAFT = "draft"
        OPEN = "open"
        CLOSED = "closed"
        CANCELLED = "cancelled"

    school_year = models.ForeignKey(
        "schools.SchoolYear", on_delete=models.PROTECT, db_constraint=False
    )
    school_class = models.ForeignKey(
        "schools.SchoolClass", null=True, blank=True, on_delete=models.PROTECT, db_constraint=False
    )
    title = models.CharField(max_length=150)
    description = models.CharField(max_length=MAX_TEXT, blank=True, default="")
    place = models.CharField(max_length=150, blank=True, default="")
    capacity = models.PositiveSmallIntegerField(
        null=True, blank=True, validators=[MinValueValidator(1), MaxValueValidator(MAX_CAPACITY)]
    )
    grades = ArrayField(
        models.PositiveSmallIntegerField(
            validators=[MinValueValidator(1), MaxValueValidator(12)],
        ),
        default=list,
        blank=True,
    )
    needs_consent = models.BooleanField(default=True)
    off_grounds = models.BooleanField(default=False)  # leaves the School's grounds
    consent_text = models.CharField(max_length=MAX_TEXT, blank=True, default="")
    registers_until = models.DateField()  # inclusive
    lead = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    status = models.CharField(max_length=10, choices=Status, default=Status.DRAFT)
    cancel_reason = models.CharField(max_length=500, blank=True, default="")
    points = models.PositiveSmallIntegerField(default=0, validators=[MaxValueValidator(MAX_POINTS)])
    sessions_needed = models.PositiveSmallIntegerField(
        null=True, blank=True, validators=[MinValueValidator(1)]
    )
    made_by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="activity_school_id_key"),
            models.CheckConstraint(
                condition=Q(status__in=["draft", "open", "closed", "cancelled"]),
                name="activity_status_is_known",
            ),
            models.CheckConstraint(
                condition=~Q(title__regex=r"^\s*$"), name="activity_title_not_blank"
            ),
            models.CheckConstraint(
                condition=Q(capacity__isnull=True) | Q(capacity__gte=1, capacity__lte=MAX_CAPACITY),
                name="activity_capacity_1_to_5000",
            ),
            models.CheckConstraint(
                condition=Q(grades__contained_by=list(range(1, 13))),
                name="activity_grades_1_to_12",
            ),
            models.CheckConstraint(
                condition=Q(school_class__isnull=True) | Q(grades=[]),
                name="activity_class_has_no_grades",
            ),
            models.CheckConstraint(
                condition=Q(needs_consent=False) | ~Q(consent_text__regex=r"^\s*$"),
                name="activity_consent_text_when_needed",
            ),
            models.CheckConstraint(
                condition=Q(off_grounds=False) | Q(needs_consent=True),
                name="activity_off_grounds_needs_consent",
            ),
            models.CheckConstraint(
                condition=(Q(status="cancelled") & ~Q(cancel_reason__regex=r"^\s*$"))
                | (~Q(status="cancelled") & Q(cancel_reason="")),
                name="activity_reason_when_cancelled",
            ),
            models.CheckConstraint(
                condition=Q(points__gte=0, points__lte=MAX_POINTS), name="activity_points_0_to_10"
            ),
            models.CheckConstraint(
                condition=Q(sessions_needed__isnull=True) | Q(sessions_needed__gte=1),
                name="activity_sessions_needed_from_1",
            ),
        ]

    def __str__(self):
        return f"{self.title} ({self.status})"


class ActivitySession(TenantModel):
    """One meeting of an activity, on one day. Only a draft loses one, so an opened activity keeps
    at least one, and a cancelled activity's do not change (trigger `activitysession_rules`). One
    with marks keeps its time, and none is added or moved where that would change the points of a
    locked semester (trigger `activitysession_points`)."""

    activity = models.ForeignKey(Activity, on_delete=models.PROTECT, db_constraint=False)
    on = models.DateField()
    starts_at = models.TimeField()
    ends_at = models.TimeField()

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="activitysession_school_id_key"),
            models.CheckConstraint(
                condition=Q(ends_at__gt=F("starts_at")), name="activitysession_ends_after_start"
            ),
        ]
        indexes = [
            models.Index(fields=["school", "activity", "on"], name="activitysession_activity")
        ]

    def __str__(self):
        return f"{self.activity_id} on {self.on}"


class Registration(TenantModel):
    """One student's request to take part (GLOSSARY "Registration"); one row per activity and
    student, asked again on the same row. It is asked `awaiting_consent`, or `waiting` when the
    activity needs no consent; an agreement makes it `waiting` (`activityconsent_applies`), and
    `activity_fill` alone accepts, first asked first. The trigger `registration_rules` takes the
    activity FOR UPDATE and then checks every move, so whoever writes one takes that lock before
    this row; it also sets `asked_at`. Each move is a RegistrationStep, and a freed place goes to
    the next in the queue in the same transaction (`registration_applies`). `removed` is final and
    has a `reason`, which is hidden from the audit log."""

    class Status(models.TextChoices):
        AWAITING_CONSENT = "awaiting_consent"
        WAITING = "waiting"
        ACCEPTED = "accepted"
        WITHDRAWN = "withdrawn"
        REMOVED = "removed"

    activity = models.ForeignKey(Activity, on_delete=models.PROTECT, db_constraint=False)
    student = models.ForeignKey("schools.Student", on_delete=models.PROTECT, db_constraint=False)
    status = models.CharField(max_length=20, choices=Status)
    asked_by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    asked_at = models.DateTimeField(db_default=NOW)
    reason = models.CharField(max_length=500, blank=True, default="")

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="registration_school_id_key"),
            models.UniqueConstraint(
                fields=["school", "activity", "student"], name="registration_once_per_student"
            ),
            models.CheckConstraint(
                condition=Q(
                    status__in=["awaiting_consent", "waiting", "accepted", "withdrawn", "removed"]
                ),
                name="registration_status_is_known",
            ),
            models.CheckConstraint(
                condition=(Q(status="removed") & ~Q(reason__regex=r"^\s*$"))
                | (~Q(status="removed") & Q(reason="")),
                name="registration_reason_when_removed",
            ),
        ]
        indexes = [models.Index(fields=["school", "student"], name="registration_student")]

    def __str__(self):
        return f"{self.student_id} in {self.activity_id} ({self.status})"


class RegistrationStep(TenantModel):
    """A move of a registration, written by the database alone (trigger `registration_applies`; the
    app role only reads). `by` is the member whose act it followed, so for a place from the queue
    the one who freed it; null outside a request. Not audited: the registration is."""

    registration = models.ForeignKey(Registration, on_delete=models.PROTECT, db_constraint=False)
    from_status = models.CharField(max_length=20, blank=True, default="")  # blank: first asked
    to_status = models.CharField(max_length=20)
    by = models.ForeignKey(
        "accounts.Membership",
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        db_constraint=False,
        related_name="+",
    )
    at = models.DateTimeField(db_default=NOW)
    reason = models.CharField(max_length=500, blank=True, default="")

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="registrationstep_school_id_key")
        ]
        indexes = [
            models.Index(
                fields=["school", "registration", "id"], name="registrationstep_registration"
            )
        ]

    def __str__(self):
        return f"{self.registration_id}: {self.from_status} to {self.to_status}"


class ActivityConsent(TenantModel):
    """A Guardian's agreement to one registration, or its withdrawal (GLOSSARY "Consent").
    Append-only; the latest since the registration was last asked counts
    (`registration_consent`). Given by a Guardian linked to the student that day (trigger
    `activityconsent_rules`, which also copies `text` from the activity and sets `at`). It moves
    the registration (`activityconsent_applies`). `text` is hidden from the audit log."""

    registration = models.ForeignKey(Registration, on_delete=models.PROTECT, db_constraint=False)
    guardian = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    given = models.BooleanField()
    text = models.CharField(max_length=MAX_TEXT, blank=True, default="")
    at = models.DateTimeField(db_default=NOW)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="activityconsent_school_id_key")
        ]
        indexes = [
            models.Index(fields=["school", "registration", "at"], name="activityconsent_latest")
        ]

    def __str__(self):
        return f"{self.registration_id}: {'given' if self.given else 'withdrawn'}"


class ActivityMark(TenantModel):
    """Whether a student took part in one session, as the person in charge or whoever runs the
    activity says (a view's check: it is a right, not a fact). Append-only: the latest row by id
    per session and student is current, so a correction never counts twice. The trigger
    `activitymark_rules` holds the rest: a student who had a place in the session, with the consent
    it needs (SQL `activity_takes_part`), on its day or up to 14 days after (the School's day), not
    in a cancelled activity nor under the semester lock of the student's class."""

    class Status(models.TextChoices):
        PRESENT = "present"
        ABSENT = "absent"
        EXCUSED = "excused"

    session = models.ForeignKey(ActivitySession, on_delete=models.PROTECT, db_constraint=False)
    student = models.ForeignKey("schools.Student", on_delete=models.PROTECT, db_constraint=False)
    status = models.CharField(max_length=10, choices=Status)
    by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    at = models.DateTimeField(db_default=NOW)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="activitymark_school_id_key"),
            models.CheckConstraint(
                condition=Q(status__in=["present", "absent", "excused"]),
                name="activitymark_status_is_known",
            ),
        ]
        indexes = [
            models.Index(
                fields=["school", "student", "session", "id"], name="activitymark_of_student"
            ),
            models.Index(fields=["school", "session"], name="activitymark_of_session"),
        ]

    def __str__(self):
        return f"{self.student_id} in session {self.session_id}: {self.status}"


class ActivityPointAdjustment(TenantModel):
    """Points added to or taken from what a student has of one activity, with a reason, by whoever
    runs it. Append-only. Only for a student who took part, never to below 0 in all, and not under
    the semester lock (trigger `activitypointadjustment_rules`). The points and the reason are
    hidden from the audit log: the School admin reads it and sees no student's points."""

    activity = models.ForeignKey(Activity, on_delete=models.PROTECT, db_constraint=False)
    student = models.ForeignKey("schools.Student", on_delete=models.PROTECT, db_constraint=False)
    points = models.SmallIntegerField(
        validators=[MinValueValidator(-MAX_POINTS), MaxValueValidator(MAX_POINTS)]
    )
    reason = models.CharField(max_length=500)
    by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    at = models.DateTimeField(db_default=NOW)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["school", "id"], name="activitypointadjustment_school_id_key"
            ),
            models.CheckConstraint(
                condition=Q(points__gte=-MAX_POINTS, points__lte=MAX_POINTS) & ~Q(points=0),
                name="activitypointadjustment_up_to_10",
            ),
            models.CheckConstraint(
                condition=~Q(reason__regex=r"^\s*$"),
                name="activitypointadjustment_reason_not_blank",
            ),
        ]
        indexes = [
            models.Index(
                fields=["school", "student", "activity"], name="activitypointadjustment_of"
            )
        ]

    def __str__(self):
        return f"{self.student_id} in {self.activity_id}: {self.points:+}"
