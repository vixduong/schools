"""What the teachers observe of a Preschool child (docs/slices/6-slice-4.md): notes by day, and a
text in each domain at the end of a stage. Words, never a score, a level or an average."""

from django.contrib.postgres.constraints import ExclusionConstraint
from django.contrib.postgres.fields import ArrayField, RangeOperators
from django.db import models
from django.db.models import F, Q
from django.utils import timezone

from schools.models import TenantModel, _daterange


class PreschoolSetting(TenantModel):
    """What the principal board chose for the School's Preschool; no row, the defaults."""

    # Whether a stage assessment may have a mark. Turned off, the marks stay and are not shown.
    uses_marks = models.BooleanField(default=False)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school"], name="preschoolsetting_once_per_school")
        ]

    def __str__(self):
        return f"{self.school_id}"


class Domain(models.TextChoices):
    """The domains of the curriculum; which of them a class is observed in is its Assessment
    Profile Version's (`observation_for`)."""

    PHYSICAL = "physical"
    COGNITION = "cognition"
    LANGUAGE = "language"
    SOCIAL = "social"
    AESTHETIC = "aesthetic"


class Observation(TenantModel):
    """What a teacher saw of a child on a day, in one or more domains. The Guardians read it only
    `for_family`. Its writer alone changes it, as long as the day is open (7 days); then it stands.
    The trigger `observation_rules` holds this, with the day, the class and the domains."""

    student = models.ForeignKey("schools.Student", on_delete=models.PROTECT, db_constraint=False)
    on = models.DateField()
    domains = ArrayField(models.CharField(max_length=20, choices=Domain))
    text = models.CharField(max_length=1000)
    for_family = models.BooleanField(default=False)
    by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    at = models.DateTimeField(default=timezone.now)  # of the last change, which the audit log needs

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="observation_school_id_key"),
            models.CheckConstraint(
                condition=~Q(text__regex=r"^\s*$"), name="observation_text_not_blank"
            ),
        ]
        indexes = [models.Index(fields=["school", "student", "on"], name="observation_student_day")]

    def __str__(self):
        return f"{self.student_id} {self.on}"


class Stage(TenantModel):
    """A theme, a month or the year of a class, at whose end each child is assessed. Its name and
    days are changed, or it is removed, only until somebody writes in it or releases it (trigger
    `stage_change_rules`): the assessments were written for its days."""

    class Kind(models.TextChoices):
        THEME = "theme"
        MONTH = "month"
        YEAR_END = "year_end"

    school_class = models.ForeignKey(
        "schools.SchoolClass", on_delete=models.PROTECT, db_constraint=False
    )
    kind = models.CharField(max_length=10, choices=Kind)
    name = models.CharField(max_length=150)
    from_on = models.DateField()
    to_on = models.DateField()

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="stage_school_id_key"),
            models.CheckConstraint(
                condition=Q(to_on__gte=F("from_on")), name="stage_to_on_after_from_on"
            ),
            models.CheckConstraint(condition=~Q(name__regex=r"^\s*$"), name="stage_name_not_blank"),
            ExclusionConstraint(
                name="stage_no_overlap",
                expressions=[
                    ("school", RangeOperators.EQUAL),
                    ("school_class", RangeOperators.EQUAL),
                    ("kind", RangeOperators.EQUAL),
                    (_daterange("from_on", "to_on"), RangeOperators.OVERLAPS),
                ],
            ),
        ]

    def __str__(self):
        return self.name


class StageAssessment(TenantModel):
    """What the class's teachers say of a child in one domain at the end of a stage. Whoever saves
    last is `by`. Written over until the stage is released, and again once it is withdrawn (trigger
    `stageassessment_rules`, which also holds that the child was in the class in the stage)."""

    class Mark(models.TextChoices):
        """Not levels: nothing is counted, ordered or worked out from them (phase 6, M2)."""

        REACHED = "reached"
        DEVELOPING = "developing"
        NEEDS_SUPPORT = "needs_support"

    stage = models.ForeignKey(Stage, on_delete=models.PROTECT, db_constraint=False)
    student = models.ForeignKey("schools.Student", on_delete=models.PROTECT, db_constraint=False)
    domain = models.CharField(max_length=20, choices=Domain)
    text = models.CharField(max_length=1000, blank=True, default="")
    mark = models.CharField(max_length=20, choices=Mark, null=True)  # noqa: DJ001  (none given)
    by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    at = models.DateTimeField(default=timezone.now)  # of the last change: what a save expects

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="stageassessment_school_id_key"),
            models.UniqueConstraint(
                fields=["school", "stage", "student", "domain"],
                name="stageassessment_once_per_domain",
            ),
            models.CheckConstraint(
                condition=Q(mark__isnull=True)
                | Q(mark__in=["reached", "developing", "needs_support"]),
                name="stageassessment_mark_is_known",
            ),
        ]
        indexes = [models.Index(fields=["school", "student"], name="stageassessment_student")]

    def __str__(self):
        return f"{self.stage_id} {self.student_id} {self.domain}"


class StageRelease(TenantModel):
    """One release of a stage to the Guardians, or its withdrawal, with a reason. Only ever added:
    the latest one counts, and the two take turns (trigger `stagerelease_rules`)."""

    class Action(models.TextChoices):
        RELEASE = "release"
        WITHDRAW = "withdraw"

    stage = models.ForeignKey(Stage, on_delete=models.PROTECT, db_constraint=False)
    action = models.CharField(max_length=10, choices=Action)
    reason = models.CharField(max_length=500, blank=True, default="")
    # The School used marks when this was released (set by the trigger): marks nobody saw then are
    # not shown to the family because the School turns them on later.
    with_marks = models.BooleanField(default=False, editable=False)
    by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    at = models.DateTimeField(default=timezone.now)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="stagerelease_school_id_key"),
            models.CheckConstraint(
                condition=(Q(action="withdraw") & ~Q(reason__regex=r"^\s*$"))
                | (Q(action="release") & Q(reason="")),
                name="stagerelease_reason_when_withdrawn",
            ),
        ]
        indexes = [models.Index(fields=["school", "stage", "id"], name="stagerelease_latest")]

    def __str__(self):
        return f"{self.stage_id} {self.action}"
