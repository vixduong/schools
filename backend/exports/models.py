from datetime import timedelta

from django.db import models
from django.db.models import F, Func, Q, Value

from schools.models import TenantModel

NOW = Func(function="now", output_field=models.DateTimeField())
KEPT = timedelta(days=7)


class Export(TenantModel):
    """A PDF or a Word file of a lesson version or an online test (GLOSSARY "Export"), built by a
    task for the member who asked and downloaded by them alone, while they may still read the source
    (`sources.exports_of`). The status moves forward only (trigger `export_moves`), and one is in
    progress per member, source and format. `file` is named before it is written, so that whatever
    a dead worker left is known here and deleted at `expires_at` (`manage.py tend_exports`); the row
    stays. `error` is a code of ours; `letters` are those of the source that no font of ours has.
    `correction_read` is the test's latest `KeyCorrection` that a build with answers read, 0 when
    there was none; null for a file from before this was kept, or one without answers. No DELETE.
    Audited without the file's name and the letters."""

    class Kind(models.TextChoices):
        LESSON = "lesson"
        TEST = "test"
        TEST_WITH_ANSWERS = "test_with_answers"

    class Format(models.TextChoices):
        PDF = "pdf"
        DOCX = "docx"

    class Status(models.TextChoices):
        QUEUED = "queued"
        BUILDING = "building"
        READY = "ready"
        FAILED = "failed"

    kind = models.CharField(max_length=20, choices=Kind)
    format = models.CharField(max_length=4, choices=Format)
    lesson_version = models.ForeignKey(
        "lessons.LessonVersion",
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        db_constraint=False,
        related_name="+",
    )
    test = models.ForeignKey(
        "online_tests.OnlineTest",
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        db_constraint=False,
        related_name="+",
    )
    asked_by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    asked_at = models.DateTimeField(db_default=NOW)
    started_at = models.DateTimeField(null=True, blank=True)
    status = models.CharField(max_length=10, choices=Status, default=Status.QUEUED)
    error = models.CharField(max_length=20, blank=True, default="")
    # The database's default: a web process of before still inserts while this is deployed.
    letters = models.CharField(max_length=10, blank=True, default="", db_default="")
    file = models.FileField(max_length=255, blank=True, default="")
    correction_read = models.BigIntegerField(null=True, blank=True)
    expires_at = models.DateTimeField(db_default=NOW + Value(KEPT))

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="export_school_id_key"),
            models.UniqueConstraint(
                fields=["school", "asked_by", "kind", "format", "lesson_version", "test"],
                condition=Q(status__in=["queued", "building"]),
                nulls_distinct=False,
                name="export_one_in_progress",
            ),
            models.CheckConstraint(
                condition=Q(kind="lesson", lesson_version__isnull=False, test__isnull=True)
                | Q(
                    kind__in=["test", "test_with_answers"],
                    lesson_version__isnull=True,
                    test__isnull=False,
                ),
                name="export_source_fits_kind",
            ),
            models.CheckConstraint(
                condition=Q(format__in=["pdf", "docx"]), name="export_format_is_known"
            ),
            models.CheckConstraint(
                condition=Q(status="failed") & ~Q(error="")
                | Q(status__in=["queued", "building", "ready"], error=""),
                name="export_error_if_failed",
            ),
            models.CheckConstraint(
                condition=Q(error="letters_not_printed") & ~Q(letters="")
                | ~Q(error="letters_not_printed") & Q(letters=""),
                name="export_names_letters",
            ),
            models.CheckConstraint(
                condition=Q(expires_at__lte=F("asked_at") + Value(KEPT)),
                name="export_expires_in_7_days",
            ),
        ]

    @property
    def filename(self) -> str:
        """Of ids alone: a title is somebody's text."""
        if self.kind == self.Kind.LESSON:
            version = self.lesson_version
            return f"lesson-{version.lesson_id}-v{version.number}.{self.format}"
        answers = "-answers" if self.kind == self.Kind.TEST_WITH_ANSWERS else ""
        return f"test-{self.test_id}{answers}.{self.format}"

    def __str__(self):
        return f"export {self.pk}: {self.kind} {self.format}"
