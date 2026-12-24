from django.db import connection, models
from django.db.models import Func, Q
from django.utils import timezone

from schools.models import AssessmentProfileVersion, TenantModel


class Gradebook(TenantModel):
    """One subject's scores for one class in one term: Lower and Upper Secondary (Circular 22/2021)
    and Primary (Circular 27/2020: levels and tests, no average). Opened once per
    (term, subject, class) with its columns, under the assessment profile version in force on the
    school year's first day; nothing but `status` changes afterwards (trigger
    `gradebook_only_status_changes`). The status follows the gradebook's steps (`GradebookStep`,
    triggers `gradebookstep_applies` and `gradebook_lifecycle`): a bare write of it is refused.
    The term and the class belong to `school_year` (composite foreign keys); the class's Level is
    Primary, Lower or Upper Secondary and the version is of that Level (trigger
    `gradebook_secondary_level`, which also refuses a Primary book of a subject without a Primary
    code, `gradebook_primary_code`). Opening is audited."""

    class Status(models.TextChoices):
        DRAFT = "draft"
        SUBMITTED = "submitted"
        APPROVED = "approved"

    school_year = models.ForeignKey(
        "schools.SchoolYear", on_delete=models.PROTECT, db_constraint=False
    )
    term = models.ForeignKey("schools.Term", on_delete=models.PROTECT, db_constraint=False)
    subject = models.ForeignKey("schools.Subject", on_delete=models.PROTECT, db_constraint=False)
    school_class = models.ForeignKey(
        "schools.SchoolClass", on_delete=models.PROTECT, db_constraint=False
    )
    profile_version = models.ForeignKey(AssessmentProfileVersion, on_delete=models.PROTECT)
    status = models.CharField(max_length=20, choices=Status, default=Status.DRAFT)
    opened_by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    # now(), the database's transaction start (Django's `Now` is the statement's time): a column
    # may be added only in the transaction that opened its gradebook
    # (`gradebookcolumn_only_at_opening`).
    opened_at = models.DateTimeField(
        db_default=Func(function="now", output_field=models.DateTimeField())
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="gradebook_school_id_key"),
            models.UniqueConstraint(
                fields=["school", "term", "subject", "school_class"],
                name="gradebook_once_per_term_subject_class",
            ),
            models.CheckConstraint(
                condition=Q(status__in=["draft", "submitted", "approved"]),
                name="gradebook_status_is_known",
            ),
        ]

    def __str__(self):
        return f"{self.subject_id}/{self.school_class_id}/{self.term_id}"


class GradebookColumn(TenantModel):
    """A column of a gradebook: regular assessments 1..n, then the mid-term and end-term tests; at
    Primary a level at the middle and the end of the term, and at either the test the profile gives
    the subject in the Grade (trigger `gradebookcolumn_fits_level`, index 1).
    Created with the gradebook and never added or removed (trigger
    `gradebookcolumn_only_at_opening`, no DELETE grant). The subject teacher releases a column
    once (`released_at`/`released_by`, trigger `gradebookcolumn_release_once`); the release is
    audited."""

    class Kind(models.TextChoices):
        REGULAR = "regular"
        MID_TERM = "mid_term"
        END_TERM = "end_term"
        MID_LEVEL = "mid_level"
        MID_TEST = "mid_test"
        END_LEVEL = "end_level"
        END_TEST = "end_test"

    gradebook = models.ForeignKey(Gradebook, on_delete=models.PROTECT, db_constraint=False)
    kind = models.CharField(max_length=10, choices=Kind)
    index = models.PositiveSmallIntegerField()
    released_at = models.DateTimeField(null=True, blank=True)
    released_by = models.ForeignKey(
        "accounts.Membership",
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        db_constraint=False,
        related_name="+",
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="gradebookcolumn_school_id_key"),
            models.UniqueConstraint(
                fields=["school", "gradebook", "kind", "index"],
                name="gradebookcolumn_once_per_kind_index",
            ),
            models.CheckConstraint(
                condition=Q(
                    kind__in=[
                        "regular",
                        "mid_term",
                        "end_term",
                        "mid_level",
                        "mid_test",
                        "end_level",
                        "end_test",
                    ]
                ),
                name="gradebookcolumn_kind_is_known",
            ),
            models.CheckConstraint(condition=Q(index__gte=1), name="gradebookcolumn_index_from_1"),
            models.CheckConstraint(
                condition=Q(released_at__isnull=True, released_by__isnull=True)
                | Q(released_at__isnull=False, released_by__isnull=False),
                name="gradebookcolumn_release_has_both",
            ),
        ]

    def __str__(self):
        return f"{self.kind} {self.index}"


# Columns in sheet order: the enum's order, then the index. The one
# source for every DB ordering; `average_data.required` sorts by the same enum.
COLUMN_ORDER = (
    models.Case(*[models.When(kind=kind, then=i) for i, kind in enumerate(GradebookColumn.Kind)]),
    "index",
)


class ScoreEntry(TenantModel):
    """One entry in a cell's history (a student in a column). Append-only: the app role has INSERT
    and SELECT only. The cell's current score is its latest entry (by `entered_at`, then id); an
    entry with neither `value` nor `result` clears the cell. A scored subject's entries carry
    `value`, a comment-only subject's `result`, `pass` or `fail`; at Primary the column decides: a
    level column one of the three Achievement Levels, a test a whole `value` from 1 to 10 (trigger
    `scoreentry_fits_subject`); the student
    is in the class today (`scoreentry_student_in_class`) and the gradebook is a draft
    (`scoreentry_gradebook_open`). Not copied into the audit log: the School admin reads that
    log and sees no scores (docs/roles.md, Least data)."""

    class Result(models.TextChoices):
        PASS = "pass"
        FAIL = "fail"
        WELL_DONE = "well_done"  # Hoàn thành tốt
        DONE = "done"  # Hoàn thành
        NOT_DONE = "not_done"  # Chưa hoàn thành

    column = models.ForeignKey(GradebookColumn, on_delete=models.PROTECT, db_constraint=False)
    student = models.ForeignKey("schools.Student", on_delete=models.PROTECT, db_constraint=False)
    value = models.DecimalField(max_digits=3, decimal_places=1, null=True, blank=True)
    result = models.CharField(max_length=10, choices=Result, null=True, blank=True)  # noqa: DJ001
    entered_by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    entered_at = models.DateTimeField(default=timezone.now)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="scoreentry_school_id_key"),
            models.CheckConstraint(
                condition=Q(value__isnull=True) | Q(value__gte=0, value__lte=10),
                name="scoreentry_value_in_scale",
            ),
            models.CheckConstraint(
                condition=Q(result__isnull=True)
                | Q(result__in=["pass", "fail", "well_done", "done", "not_done"]),
                name="scoreentry_result_is_known",
            ),
        ]
        indexes = [models.Index(fields=["school", "column", "student"], name="scoreentry_cell")]

    def __str__(self):
        return f"{self.column_id}/{self.student_id}: {self.value or self.result}"


class GradebookComment(TenantModel):
    """One comment on a student in a Primary gradebook. Append-only: the app role has INSERT and
    SELECT only. The latest row by id is current and a blank one clears it. Written only in a
    Primary book (`gradebookcomment_primary_level`) that is a draft
    (`gradebookcomment_gradebook_open`), in an open semester (`gradebookcomment_semester_open`), for
    a student in the class today (`gradebookcomment_student_in_class`), as a score entry. Not copied
    into the audit log, as `ScoreEntry`."""

    gradebook = models.ForeignKey(Gradebook, on_delete=models.PROTECT, db_constraint=False)
    student = models.ForeignKey("schools.Student", on_delete=models.PROTECT, db_constraint=False)
    text = models.CharField(max_length=1000, blank=True)
    by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    at = models.DateTimeField(db_default=Func(function="now", output_field=models.DateTimeField()))

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="gradebookcomment_school_id_key"),
        ]
        indexes = [
            models.Index(
                fields=["school", "gradebook", "student", "id"], name="gradebookcomment_current"
            )
        ]

    def __str__(self):
        return f"{self.gradebook_id}/{self.student_id}"


class GradebookStep(TenantModel):
    """One step of a gradebook's workflow. Append-only: the app role has INSERT and SELECT only.
    The step drives the status (trigger `gradebookstep_applies`); the status follows only a step
    (trigger `gradebook_lifecycle`, which also holds `gradebook_incomplete`,
    `gradebook_unreleased_columns` and `gradebook_own_submission`). `return` and `reopen` carry a
    comment (the reason of a reopen), the others none (`gradebookstep_comment_when_needed`). The
    comment is hidden from the audit log: the School admin reads it and must not read a reason
    about scores."""

    class Action(models.TextChoices):
        SUBMIT = "submit"
        WITHDRAW = "withdraw"
        RETURN = "return"
        APPROVE = "approve"
        REOPEN = "reopen"

    gradebook = models.ForeignKey(Gradebook, on_delete=models.PROTECT, db_constraint=False)
    action = models.CharField(max_length=10, choices=Action)
    by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    # now(), the transaction's start (see `Gradebook.opened_at`): `gradebook_lifecycle` looks for
    # the step of the transaction that changes the status.
    at = models.DateTimeField(db_default=Func(function="now", output_field=models.DateTimeField()))
    comment = models.CharField(max_length=500, blank=True, default="")

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="gradebookstep_school_id_key"),
            models.CheckConstraint(
                condition=Q(action__in=["submit", "withdraw", "return", "approve", "reopen"]),
                name="gradebookstep_action_is_known",
            ),
            models.CheckConstraint(
                condition=(Q(action__in=["return", "reopen"]) & ~Q(comment__regex=r"^\s*$"))
                | (Q(action__in=["submit", "withdraw", "approve"]) & Q(comment="")),
                name="gradebookstep_comment_when_needed",
            ),
        ]
        indexes = [models.Index(fields=["school", "gradebook", "id"], name="gradebookstep_book")]

    def __str__(self):
        return f"{self.gradebook_id}: {self.action}"


class SemesterLockStep(TenantModel):
    """One lock or unlock of a term for a class (GLOSSARY "Semester lock"). Append-only: the app
    role has INSERT and SELECT only. The state is the latest step by id; no status is stored. The
    rules are the trigger `semesterlockstep_rules`: a lock and an unlock take turns
    (`semesterlockstep_in_turn`), a lock waits for every subject of `semester_subjects`
    (`semesterlockstep_gradebooks_approved`) and for the earlier terms
    (`semesterlockstep_earlier_term_open`), an unlock for the later ones
    (`semesterlockstep_later_term_locked`). The term and the class belong to `school_year`. The
    reason of an unlock is hidden from the audit log, as `GradebookStep.comment`."""

    class Action(models.TextChoices):
        LOCK = "lock"
        UNLOCK = "unlock"

    school_year = models.ForeignKey(
        "schools.SchoolYear", on_delete=models.PROTECT, db_constraint=False
    )
    term = models.ForeignKey("schools.Term", on_delete=models.PROTECT, db_constraint=False)
    school_class = models.ForeignKey(
        "schools.SchoolClass", on_delete=models.PROTECT, db_constraint=False
    )
    action = models.CharField(max_length=10, choices=Action)
    by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    at = models.DateTimeField(db_default=Func(function="now", output_field=models.DateTimeField()))
    reason = models.CharField(max_length=500, blank=True, default="")

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="semesterlockstep_school_id_key"),
            models.CheckConstraint(
                condition=Q(action__in=["lock", "unlock"]),
                name="semesterlockstep_action_is_known",
            ),
            models.CheckConstraint(
                condition=(Q(action="unlock") & ~Q(reason__regex=r"^\s*$"))
                | (Q(action="lock") & Q(reason="")),
                name="semesterlockstep_reason_when_needed",
            ),
        ]
        indexes = [
            models.Index(
                fields=["school", "school_class", "term", "id"], name="semesterlockstep_term"
            )
        ]

    def __str__(self):
        return f"{self.school_class_id}/{self.term_id}: {self.action}"


class RatingScheme(TenantModel):
    """A School's own named set of levels, for awards or scholarships (GLOSSARY "Internal rating
    scheme"), shown beside the official rating and never instead of it. Its content never changes:
    the app role has UPDATE of `is_active` only and no DELETE. `levels`: 1 to 10, best first,
    each `{name, every_scored_at_least, scored_at_least: {subjects, score}, conduct_min,
    comment_subjects_not_passed_max}`, null for no condition (trigger `ratingscheme_levels_valid`).
    Writes are audited whole: a scheme is configuration, no student data."""

    class Period(models.TextChoices):
        SEMESTER = "semester"
        YEAR = "year"

    name = models.CharField(max_length=100)
    period = models.CharField(max_length=10, choices=Period)
    levels = models.JSONField()
    is_active = models.BooleanField(default=True)
    created_by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    created_at = models.DateTimeField(
        db_default=Func(function="now", output_field=models.DateTimeField())
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="ratingscheme_school_id_key"),
            models.UniqueConstraint(
                "school",
                Func("name", function="ratingscheme_name_key"),  # names as they look (0012)
                condition=Q(is_active=True),
                name="ratingscheme_active_name_key",
            ),
            models.CheckConstraint(
                condition=~Q(name__regex=r"^\s*$"), name="ratingscheme_name_not_blank"
            ),
            models.CheckConstraint(
                condition=Q(period__in=["semester", "year"]), name="ratingscheme_period_is_known"
            ),
        ]

    def __str__(self):
        return f"{self.name} ({self.period})"


class SemesterSubjectState(models.TextChoices):
    """A subject of a class in a term, as a semester lock sees it (SQL `semester_subjects`)."""

    APPROVED = "approved"
    DRAFT = "draft"
    SUBMITTED = "submitted"
    NOT_OPENED = "not_opened"
    UNUSED = "unused"
    NOT_TAUGHT = "not_taught"
    NO_LOAD = "no_load"


def semester_is_locked(school_id, class_id, term_id) -> bool:
    """The term, or a later term of its year, is locked for the class (SQL, migration 0007)."""
    with connection.cursor() as cursor:
        cursor.execute("SELECT semester_is_locked(%s, %s, %s)", [school_id, class_id, term_id])
        return cursor.fetchone()[0]


def semester_hold(school_id, class_id, term_id) -> bool:
    """`semester_is_locked` for a write to a book: holds the class FOR SHARE to the end of the
    transaction first, so the write and a lock take turns (SQL, migration 0008)."""
    with connection.cursor() as cursor:
        cursor.execute("SELECT semester_hold(%s, %s, %s)", [school_id, class_id, term_id])
        return cursor.fetchone()[0]


class ConductLevel(models.TextChoices):
    """A conduct rating's level (Circular 22/2021 Art. 8), best first."""

    GOOD = "good"  # Tốt
    FAIR = "fair"  # Khá
    PASS = "pass"  # Đạt
    FAIL = "fail"  # Chưa đạt


class ConductRating(TenantModel):
    """A student's conduct rating for a term, set by the homeroom teacher (GLOSSARY "Conduct
    rating"). Append-only: INSERT and SELECT only; the latest row by id per student x term is
    current, whatever its class. The class is Lower or Upper Secondary
    (`conductrating_secondary_level`). A row is either of a student in the class on the term's last
    day, or today while it runs, or `carried`: the previous School's rating of a term the student
    had no class here during, written by the class they are in on the last day of the term of their
    latest arrival, or today while it runs, whatever class they arrived in (both
    `conductrating_student_in_class`, grades/0010). Neither is written under the semester lock
    (`conductrating_semester_open`; for a carried row, the lock of the term of arrival). The term
    and the class belong to `school_year`. The level and the comment are hidden from the audit log:
    the School admin reads it and sees no student results."""

    school_year = models.ForeignKey(
        "schools.SchoolYear", on_delete=models.PROTECT, db_constraint=False
    )
    term = models.ForeignKey("schools.Term", on_delete=models.PROTECT, db_constraint=False)
    school_class = models.ForeignKey(
        "schools.SchoolClass", on_delete=models.PROTECT, db_constraint=False
    )
    student = models.ForeignKey("schools.Student", on_delete=models.PROTECT, db_constraint=False)
    level = models.CharField(max_length=10, choices=ConductLevel)
    comment = models.CharField(max_length=500, blank=True, default="")
    carried = models.BooleanField(default=False)
    rated_by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    rated_at = models.DateTimeField(
        db_default=Func(function="now", output_field=models.DateTimeField())
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="conductrating_school_id_key"),
            models.CheckConstraint(
                condition=Q(level__in=["good", "fair", "pass", "fail"]),
                name="conductrating_level_is_known",
            ),
        ]
        indexes = [
            models.Index(fields=["school", "student", "term", "id"], name="conductrating_current")
        ]

    def __str__(self):
        return f"{self.student_id}/{self.term_id}: {self.level}"


class ConductException(TenantModel):
    """The principal board's re-rating of a student's year after summer training (Art. 13), with a
    reason. Append-only: INSERT and SELECT only; the latest row by id per student x year is
    current, and `fail` undoes a wrong one. Entered once the year's last term is locked for the
    class and the student's current rating of it, from whatever class, is `fail`
    (`conductexception_after_failed_year`). The level, the reason and `student_id` are hidden from
    the audit log."""

    school_year = models.ForeignKey(
        "schools.SchoolYear", on_delete=models.PROTECT, db_constraint=False
    )
    school_class = models.ForeignKey(
        "schools.SchoolClass", on_delete=models.PROTECT, db_constraint=False
    )
    student = models.ForeignKey("schools.Student", on_delete=models.PROTECT, db_constraint=False)
    level = models.CharField(max_length=10, choices=ConductLevel)
    reason = models.CharField(max_length=500)
    entered_by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    entered_at = models.DateTimeField(
        db_default=Func(function="now", output_field=models.DateTimeField())
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="conductexception_school_id_key"),
            models.CheckConstraint(
                condition=Q(level__in=["good", "fair", "pass", "fail"]),
                name="conductexception_level_is_known",
            ),
            models.CheckConstraint(
                condition=~Q(reason__regex=r"^\s*$"), name="conductexception_reason_not_blank"
            ),
        ]
        indexes = [
            models.Index(
                fields=["school", "student", "school_year", "id"], name="conductexception_current"
            )
        ]

    def __str__(self):
        return f"{self.student_id}/{self.school_year_id}: {self.level}"


def transfer_path(instance, filename):
    """The view names the file (`<school_id>/transfers/<uuid>.<ext>`); the client's name is never
    a storage key."""
    return filename


class TraitRating(TenantModel):
    """A Primary student's qualities and competencies at a checkpoint of a term (GLOSSARY "Quality",
    "Competency"), set by the homeroom teacher. One row holds the whole checkpoint: `levels` is
    {trait code: level}, both of the class's profile version (`traitrating_levels_known`), and may
    be partial. Append-only: the app role has INSERT and SELECT only; the latest row by id per
    student x term x checkpoint is current, whatever class wrote it. Written only in a Primary class
    (`traitrating_primary_level`), for a student in it on the term's last day, or today while it
    runs (`traitrating_student_in_class`), and not under the semester lock
    (`traitrating_semester_open`). The term and the class belong to `school_year` (composite
    foreign keys). The levels and the comments are hidden from the audit log."""

    class Checkpoint(models.TextChoices):
        MID_TERM = "mid_term"
        END_TERM = "end_term"

    school_year = models.ForeignKey(
        "schools.SchoolYear", on_delete=models.PROTECT, db_constraint=False
    )
    term = models.ForeignKey("schools.Term", on_delete=models.PROTECT, db_constraint=False)
    school_class = models.ForeignKey(
        "schools.SchoolClass", on_delete=models.PROTECT, db_constraint=False
    )
    student = models.ForeignKey("schools.Student", on_delete=models.PROTECT, db_constraint=False)
    checkpoint = models.CharField(max_length=10, choices=Checkpoint)
    levels = models.JSONField()
    qualities_comment = models.CharField(max_length=1000, blank=True, default="")
    competencies_comment = models.CharField(max_length=1000, blank=True, default="")
    rated_by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    rated_at = models.DateTimeField(
        db_default=Func(function="now", output_field=models.DateTimeField())
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="traitrating_school_id_key"),
            models.CheckConstraint(
                condition=Q(checkpoint__in=["mid_term", "end_term"]),
                name="traitrating_checkpoint_is_known",
            ),
        ]
        indexes = [
            models.Index(
                fields=["school", "student", "term", "checkpoint", "id"], name="traitrating_current"
            )
        ]

    def __str__(self):
        return f"{self.student_id}/{self.term_id}/{self.checkpoint}"


class PrimaryAward(TenantModel):
    """One entry of the award "Học sinh Tiêu biểu" (Circular 27/2020 Art. 13), which needs the
    class's recognition: the homeroom teacher gives it or takes it back (`given`). Append-only: the
    app role has INSERT and SELECT only; the latest row by id per student x year is current,
    whatever class wrote it. Written in a Primary class (`primaryaward_primary_level`) once the
    year's last term is locked for it (`primaryaward_after_lock`), for a student in it on that
    term's last day, or today while it runs (`primaryaward_student_in_class`). That the annual
    rating earns it is the view's rule: the rating is never stored. The class belongs to
    `school_year`. None is written while the student has a report card of the year that is not
    revoked (`primaryaward_report_card_open`). `student_id` is hidden from the audit log: it says
    how the student was rated."""

    school_year = models.ForeignKey(
        "schools.SchoolYear", on_delete=models.PROTECT, db_constraint=False
    )
    school_class = models.ForeignKey(
        "schools.SchoolClass", on_delete=models.PROTECT, db_constraint=False
    )
    student = models.ForeignKey("schools.Student", on_delete=models.PROTECT, db_constraint=False)
    given = models.BooleanField()
    entered_by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    entered_at = models.DateTimeField(
        db_default=Func(function="now", output_field=models.DateTimeField())
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="primaryaward_school_id_key"),
        ]
        indexes = [
            models.Index(
                fields=["school", "student", "school_year", "id"], name="primaryaward_current"
            )
        ]

    def __str__(self):
        return f"{self.student_id}/{self.school_year_id}: {self.given}"


class TransferIn(TenantModel):
    """A student's arrival from another School, as recorded by the homeroom teacher: the source
    School and the transfer document (a file in the storage backend, never served by URL).
    Append-only: INSERT and SELECT only; the latest row of an Enrollment is the current one, so a
    wrong file is corrected by a new row. The enrollment is the student's `transfer_in` one
    (trigger `transferin_is_an_arrival`). Audited with the file's name hidden (it often carries
    the student's name)."""

    student = models.ForeignKey("schools.Student", on_delete=models.PROTECT, db_constraint=False)
    enrollment = models.ForeignKey(
        "schools.Enrollment", on_delete=models.PROTECT, db_constraint=False
    )
    source_school = models.CharField(max_length=200)
    document = models.FileField(upload_to=transfer_path, max_length=255)
    document_name = models.CharField(max_length=200)
    recorded_by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    recorded_at = models.DateTimeField(
        db_default=Func(function="now", output_field=models.DateTimeField())
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="transferin_school_id_key"),
            models.CheckConstraint(
                condition=~Q(source_school__regex=r"^\s*$"), name="transferin_source_not_blank"
            ),
        ]
        indexes = [models.Index(fields=["school", "enrollment", "id"], name="transferin_enrol")]

    def __str__(self):
        return f"{self.student_id}: from {self.source_school}"


class CarriedResult(TenantModel):
    """One row in the history of a carried result: a score a student who arrived during a term
    brings from the previous School (a student x term x subject x kind x index; the term is the
    one of the arrival). Append-only: INSERT and SELECT only; the latest row of a cell, by id, is
    its current score, and a row with neither `value` nor `result` clears it. Kept apart from
    `ScoreEntry`: no score of this School is replaced by one. A row carries what a score entry of
    its kind does (trigger `carriedresult_fits_subject`), and its kind is one of the Level of a
    class the student was in during the term (`carriedresult_fits_level`); the student
    arrived in the term (`carriedresult_student_arrived_in_term`) and no gradebook of the term and
    subject for the student's class is submitted or approved (`carriedresult_gradebook_open`).
    `previous_semester_average` (index 1, `value`) is the first-semester average of a student who
    arrived in a later term; it fills no column, and only a scored subject in a term with an earlier
    term of its school year takes one (`carriedresult_previous_average_fits`), never at Primary.
    Not copied into the audit log, as `ScoreEntry`."""

    class Kind(models.TextChoices):
        REGULAR = "regular"
        MID_TERM = "mid_term"
        END_TERM = "end_term"
        MID_LEVEL = "mid_level"
        MID_TEST = "mid_test"
        END_LEVEL = "end_level"
        END_TEST = "end_test"
        PREVIOUS_SEMESTER_AVERAGE = "previous_semester_average"

    student = models.ForeignKey("schools.Student", on_delete=models.PROTECT, db_constraint=False)
    term = models.ForeignKey("schools.Term", on_delete=models.PROTECT, db_constraint=False)
    subject = models.ForeignKey("schools.Subject", on_delete=models.PROTECT, db_constraint=False)
    kind = models.CharField(max_length=30, choices=Kind)
    index = models.PositiveSmallIntegerField()
    value = models.DecimalField(max_digits=3, decimal_places=1, null=True, blank=True)
    result = models.CharField(max_length=10, choices=ScoreEntry.Result, null=True, blank=True)  # noqa: DJ001
    entered_by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    entered_at = models.DateTimeField(
        db_default=Func(function="now", output_field=models.DateTimeField())
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="carriedresult_school_id_key"),
            models.CheckConstraint(
                condition=Q(value__isnull=True) | Q(value__gte=0, value__lte=10),
                name="carriedresult_value_in_scale",
            ),
            models.CheckConstraint(
                condition=Q(result__isnull=True)
                | Q(result__in=["pass", "fail", "well_done", "done", "not_done"]),
                name="carriedresult_result_is_known",
            ),
            models.CheckConstraint(
                condition=Q(
                    kind__in=[
                        "regular",
                        "mid_term",
                        "end_term",
                        "mid_level",
                        "mid_test",
                        "end_level",
                        "end_test",
                        "previous_semester_average",
                    ]
                ),
                name="carriedresult_kind_is_known",
            ),
            models.CheckConstraint(condition=Q(index__gte=1), name="carriedresult_index_from_1"),
            models.CheckConstraint(
                condition=Q(kind="regular") | Q(index=1), name="carriedresult_periodic_is_single"
            ),
        ]
        indexes = [
            models.Index(fields=["school", "student", "term", "subject"], name="carriedresult_cell")
        ]

    def __str__(self):
        return f"{self.student_id}/{self.term_id}/{self.subject_id}: {self.kind} {self.index}"
