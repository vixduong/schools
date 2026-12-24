from django.db import models
from django.db.models import Func, Q

from schools.models import TenantModel

NOW = Func(function="now", output_field=models.DateTimeField())


class Question(TenantModel):
    """One item of a subject group's bank (GLOSSARY "Question"); what it asks is in its versions.
    Only `archived_at` changes (grant, and trigger `question_frozen`): a wrong subject or Grade is
    archived and copied. Its subject was active when it was written (trigger
    `question_subject_is_active`). No DELETE. Audited."""

    subject = models.ForeignKey("schools.Subject", on_delete=models.PROTECT, db_constraint=False)
    grade_number = models.PositiveSmallIntegerField()
    author = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    created_at = models.DateTimeField(db_default=NOW)
    archived_at = models.DateTimeField(null=True, blank=True)
    copied_from = models.ForeignKey(
        "online_tests.QuestionVersion",
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        db_constraint=False,
        related_name="+",
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="question_school_id_key"),
            models.CheckConstraint(
                condition=Q(grade_number__gte=6, grade_number__lte=12),
                name="question_grade_6_to_12",
            ),
        ]

    def __str__(self):
        return f"question {self.pk}"


class QuestionVersion(TenantModel):
    """What a question says at one saving; the one with the highest `number` is shown. Append-only:
    INSERT and SELECT only, so a published test may point at one.

    `content`, each option's `content` and `solution` are documents of `content.schema` (the view
    validates them: the allow-list is Python's, no trigger holds it). `options` is a list of
    `{"id", "content"}` with random ids, made anew at each saving. `answer` by `kind`:

        single_choice  {"option": "<id>"}                          2 to 6 options
        true_false     {"statements": {"<id>": true, ...}}         4 options
        short_answer   {"accepted": ["..."], "match_case": false}  no options; 1 to 10 answers
        written        {}                                          no options

    The trigger `questionversion_answer_fits` holds this shape. `answer` and `solution` are given by
    `QuestionSerializer` alone. Audited without what the question says."""

    class Kind(models.TextChoices):
        SINGLE_CHOICE = "single_choice"
        TRUE_FALSE = "true_false"
        SHORT_ANSWER = "short_answer"
        WRITTEN = "written"

    class Difficulty(models.TextChoices):
        KNOW = "know"
        UNDERSTAND = "understand"
        APPLY = "apply"

    question = models.ForeignKey(Question, on_delete=models.PROTECT, db_constraint=False)
    number = models.PositiveIntegerField()
    kind = models.CharField(max_length=20, choices=Kind)
    chapter = models.CharField(max_length=200, blank=True, default="")
    difficulty = models.CharField(max_length=20, choices=Difficulty)
    content = models.JSONField()
    options = models.JSONField(default=list)
    answer = models.JSONField(default=dict)
    solution = models.JSONField(null=True, blank=True)
    # What `content` and `options` say, as `bank.folded` writes it; never the answer or solution.
    search_text = models.TextField(blank=True, default="")
    made_by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    made_at = models.DateTimeField(db_default=NOW)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="questionversion_school_id_key"),
            models.UniqueConstraint(
                fields=["school", "question", "number"], name="questionversion_number_key"
            ),
            models.CheckConstraint(
                condition=Q(number__gte=1), name="questionversion_number_from_1"
            ),
            models.CheckConstraint(
                condition=Q(kind__in=["single_choice", "true_false", "short_answer", "written"]),
                name="questionversion_kind_is_known",
            ),
            models.CheckConstraint(
                condition=Q(difficulty__in=["know", "understand", "apply"]),
                name="questionversion_difficulty_is_known",
            ),
        ]

    def __str__(self):
        return f"{self.question_id} v{self.number}"


class QuestionVersionImage(TenantModel):
    """An image a version uses, in its content, an option or its solution: whoever may read the
    version may read the image. Written with the version, append-only; not audited (it follows
    from the version)."""

    version = models.ForeignKey(QuestionVersion, on_delete=models.PROTECT, db_constraint=False)
    image = models.ForeignKey(
        "content.ContentImage", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["school", "id"], name="questionversionimage_school_id_key"
            ),
            models.UniqueConstraint(
                fields=["school", "version", "image"], name="questionversionimage_key"
            ),
        ]

    def __str__(self):
        return f"{self.version_id}: image {self.image_id}"
