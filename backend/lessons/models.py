from django.db import models
from django.db.models import Func, Q

from schools.models import TenantModel

NOW = Func(function="now", output_field=models.DateTimeField())


class Lesson(TenantModel):
    """Written teaching content of one subject and Grade, by one teacher (GLOSSARY "Lesson"); what
    it says is in its versions. Only `archived_at` changes (grant, and trigger `lesson_frozen`). Its
    subject was active when it was written (trigger `lesson_subject_is_active`), and what it was
    copied from was shared then (trigger `lesson_copied_from_shared`). No DELETE. Audited without
    `copied_from`: who copied is the copier's own business."""

    subject = models.ForeignKey("schools.Subject", on_delete=models.PROTECT, db_constraint=False)
    grade_number = models.PositiveSmallIntegerField()
    author = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    created_at = models.DateTimeField(db_default=NOW)
    archived_at = models.DateTimeField(null=True, blank=True)
    copied_from = models.ForeignKey(
        "lessons.LessonVersion",
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        db_constraint=False,
        related_name="+",
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="lesson_school_id_key"),
            models.CheckConstraint(
                condition=Q(grade_number__gte=6, grade_number__lte=12),
                name="lesson_grade_6_to_12",
            ),
        ]

    def __str__(self):
        return f"lesson {self.pk}"


class LessonVersion(TenantModel):
    """What a lesson says at one saving; the one with the highest `number` is the author's draft, a
    class reads the one published to it. Append-only: INSERT and SELECT only. `content` is a
    document of `content.schema`, profile "lesson" (the view validates it: the allow-list is
    Python's, no trigger holds it). Audited without what the lesson says."""

    lesson = models.ForeignKey(Lesson, on_delete=models.PROTECT, db_constraint=False)
    number = models.PositiveIntegerField()
    title = models.CharField(max_length=200)
    chapter = models.CharField(max_length=200, blank=True, default="")
    content = models.JSONField()
    # What the title and `content` say, as `online_tests.bank.folded` writes it.
    search_text = models.TextField(blank=True, default="")
    made_by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    made_at = models.DateTimeField(db_default=NOW)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="lessonversion_school_id_key"),
            models.UniqueConstraint(
                fields=["school", "lesson", "number"], name="lessonversion_number_key"
            ),
            # What a publication points at: a version with its lesson.
            models.UniqueConstraint(
                fields=["school", "lesson", "id"], name="lessonversion_lesson_id_key"
            ),
            models.CheckConstraint(condition=Q(number__gte=1), name="lessonversion_number_from_1"),
            models.CheckConstraint(
                condition=~Q(title__regex=r"^\s*$"), name="lessonversion_title_not_blank"
            ),
        ]

    def __str__(self):
        return f"{self.lesson_id} v{self.number}"


class LessonVersionImage(TenantModel):
    """An image a version uses: whoever may read the version may read the image. Written with the
    version, append-only; not audited (it follows from the version)."""

    version = models.ForeignKey(LessonVersion, on_delete=models.PROTECT, db_constraint=False)
    image = models.ForeignKey(
        "content.ContentImage", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["school", "id"], name="lessonversionimage_school_id_key"
            ),
            models.UniqueConstraint(
                fields=["school", "version", "image"], name="lessonversionimage_key"
            ),
        ]

    def __str__(self):
        return f"{self.version_id}: image {self.image_id}"


class LessonVersionFigure(TenantModel):
    """A `ContentFigure` that a version's subject blocks use, as `LessonVersionImage`."""

    version = models.ForeignKey(LessonVersion, on_delete=models.PROTECT, db_constraint=False)
    figure = models.ForeignKey(
        "content.ContentFigure", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["school", "id"], name="lessonversionfigure_school_id_key"
            ),
            models.UniqueConstraint(
                fields=["school", "version", "figure"], name="lessonversionfigure_key"
            ),
        ]

    def __str__(self):
        return f"{self.version_id}: figure {self.figure_id}"


class LessonVersionFile(TenantModel):
    """A `ContentFile` that a version's subject blocks use, as `LessonVersionImage`."""

    version = models.ForeignKey(LessonVersion, on_delete=models.PROTECT, db_constraint=False)
    file = models.ForeignKey(
        "content.ContentFile", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["school", "id"], name="lessonversionfile_school_id_key"
            ),
            models.UniqueConstraint(
                fields=["school", "version", "file"], name="lessonversionfile_key"
            ),
        ]

    def __str__(self):
        return f"{self.version_id}: file {self.file_id}"


# The tables of what a version uses, by `content.schema.uses`'s name for it.
USED = {"image": LessonVersionImage, "figure": LessonVersionFigure, "file": LessonVersionFile}


class LessonPublication(TenantModel):
    """One version given to one class from a day on (GLOSSARY "Publication"). The newest per lesson
    and class counts, alone: withdrawn, or before its day, the class sees nothing of the lesson.
    Its class is of the lesson's Grade and a School year that runs today, and its author teaches the
    subject there that day (trigger `lessonpublication_rules`); the version is the lesson's (foreign
    key). Append-only but for its withdrawal, once. Audited."""

    lesson = models.ForeignKey(Lesson, on_delete=models.PROTECT, db_constraint=False)
    version = models.ForeignKey(
        LessonVersion, on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    school_class = models.ForeignKey(
        "schools.SchoolClass", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    visible_from = models.DateField()
    by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    at = models.DateTimeField(db_default=NOW)
    withdrawn_at = models.DateTimeField(null=True, blank=True)
    withdrawn_by = models.ForeignKey(
        "accounts.Membership",
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        db_constraint=False,
        related_name="+",
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["school", "id"], name="lessonpublication_school_id_key"
            ),
            models.CheckConstraint(
                condition=Q(withdrawn_at__isnull=True, withdrawn_by__isnull=True)
                | Q(withdrawn_at__isnull=False, withdrawn_by__isnull=False),
                name="lessonpublication_withdrawn_when_and_by",
            ),
        ]

    def __str__(self):
        return f"{self.version_id}: class {self.school_class_id}"


class LessonShare(TenantModel):
    """One version of a lesson shown to the readers of its subject's bank (GLOSSARY "Sharing"). At
    most one per lesson is in force, that is not ended. Its author's (trigger `lessonshare_rules`);
    the version is the lesson's (foreign key). Append-only but for its end, once. Audited."""

    lesson = models.ForeignKey(Lesson, on_delete=models.PROTECT, db_constraint=False)
    version = models.ForeignKey(
        LessonVersion, on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    at = models.DateTimeField(db_default=NOW)
    ended_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="lessonshare_school_id_key"),
            models.UniqueConstraint(
                fields=["school", "lesson"],
                condition=Q(ended_at__isnull=True),
                name="lessonshare_one_in_force",
            ),
        ]

    def __str__(self):
        return f"{self.version_id}: shared"
