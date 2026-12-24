from decimal import Decimal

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


class OnlineTest(TenantModel):
    """A set of question versions with points, given to classes in a time window (GLOSSARY "Online
    test"). It changes only as a draft, its classes also once approved; published, only a window's
    end moves, later (triggers `onlinetest_frozen`, `onlinetestitem_rules`,
    `onlinetestclass_rules`).
    `status` follows its steps (`OnlineTestStep`, trigger `onlinetest_lifecycle`): a bare write of
    it is refused. `version` counts the edits, so that an approval names what was read. No DELETE.
    Audited, without its instructions."""

    class Kind(models.TextChoices):
        REGULAR = "regular"
        MID_TERM = "mid_term"
        END_TERM = "end_term"

    class Status(models.TextChoices):
        DRAFT = "draft"
        SUBMITTED = "submitted"
        APPROVED = "approved"
        PUBLISHED = "published"
        WITHDRAWN = "withdrawn"

    title = models.CharField(max_length=150)
    subject = models.ForeignKey("schools.Subject", on_delete=models.PROTECT, db_constraint=False)
    grade_number = models.PositiveSmallIntegerField()
    term = models.ForeignKey("schools.Term", on_delete=models.PROTECT, db_constraint=False)
    kind = models.CharField(max_length=20, choices=Kind)
    instructions = models.JSONField(null=True, blank=True)  # a document of `content.schema`
    author = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    minutes = models.PositiveSmallIntegerField()
    attempts = models.PositiveSmallIntegerField(default=1)
    shuffle_questions = models.BooleanField(default=False)
    shuffle_options = models.BooleanField(default=False)
    status = models.CharField(max_length=20, choices=Status, default=Status.DRAFT)
    version = models.PositiveIntegerField(default=1)
    created_at = models.DateTimeField(db_default=NOW)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="onlinetest_school_id_key"),
            models.CheckConstraint(
                condition=~Q(title__regex=r"^\s*$"), name="onlinetest_title_not_blank"
            ),
            models.CheckConstraint(
                condition=Q(grade_number__gte=6, grade_number__lte=12),
                name="onlinetest_grade_6_to_12",
            ),
            models.CheckConstraint(
                condition=Q(kind__in=["regular", "mid_term", "end_term"]),
                name="onlinetest_kind_is_known",
            ),
            models.CheckConstraint(
                condition=Q(minutes__gte=1, minutes__lte=180), name="onlinetest_minutes_1_to_180"
            ),
            models.CheckConstraint(
                condition=Q(attempts__gte=1, attempts__lte=5), name="onlinetest_attempts_1_to_5"
            ),
            models.CheckConstraint(
                condition=Q(kind="regular") | Q(attempts=1), name="onlinetest_periodic_once"
            ),
            models.CheckConstraint(
                condition=Q(
                    status__in=["draft", "submitted", "approved", "published", "withdrawn"]
                ),
                name="onlinetest_status_is_known",
            ),
        ]

    def __str__(self):
        return self.title


class OnlineTestItem(TenantModel):
    """A question of a test, in the version that was chosen: a newer one is never taken by itself.
    The list is replaced, never edited: no UPDATE. A question is once in a test, of the test's
    subject (trigger `onlinetestitem_rules`); that its author may read it is checked by the view.
    Audited."""

    test = models.ForeignKey(OnlineTest, on_delete=models.PROTECT, db_constraint=False)
    position = models.PositiveIntegerField()
    question_version = models.ForeignKey(
        QuestionVersion, on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    points = models.DecimalField(max_digits=5, decimal_places=2)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="onlinetestitem_school_id_key"),
            models.UniqueConstraint(
                fields=["school", "test", "position"], name="onlinetestitem_position_key"
            ),
            models.CheckConstraint(
                condition=Q(position__gte=1), name="onlinetestitem_position_from_1"
            ),
            models.CheckConstraint(
                condition=Q(points__gte=Decimal("0.05"), points__lte=100),
                name="onlinetestitem_points",
            ),
        ]

    def __str__(self):
        return f"{self.test_id}: {self.position}"


class OnlineTestClass(TenantModel):
    """A class that sits a test, and when: each class has its own window, at least as long as the
    test, inside the days of its term (trigger `onlinetestclass_rules`). Only `closes_at` is ever
    updated. Audited."""

    test = models.ForeignKey(OnlineTest, on_delete=models.PROTECT, db_constraint=False)
    school_class = models.ForeignKey(
        "schools.SchoolClass", on_delete=models.PROTECT, db_constraint=False
    )
    opens_at = models.DateTimeField()
    closes_at = models.DateTimeField()

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="onlinetestclass_school_id_key"),
            models.UniqueConstraint(
                fields=["school", "test", "school_class"], name="onlinetestclass_once"
            ),
            models.CheckConstraint(
                condition=Q(closes_at__gt=models.F("opens_at")),
                name="onlinetestclass_closes_after_opens",
            ),
        ]

    def __str__(self):
        return f"{self.test_id}: {self.school_class_id}"


class OnlineTestStep(TenantModel):
    """A move of a test's status, append-only: the history. It is written with `to_status`; the
    trigger `onlineteststep_applies` fills `from_status` and moves the test, and
    `onlinetest_lifecycle` says which moves there are and whose. A return and a withdrawal carry
    a `comment` (its reason), the others none. Audited without the comment."""

    test = models.ForeignKey(OnlineTest, on_delete=models.PROTECT, db_constraint=False)
    from_status = models.CharField(max_length=20, choices=OnlineTest.Status)
    to_status = models.CharField(max_length=20, choices=OnlineTest.Status)
    by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    at = models.DateTimeField(db_default=NOW)
    comment = models.CharField(max_length=500, blank=True, default="")

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="onlineteststep_school_id_key"),
        ]

    def __str__(self):
        return f"{self.test_id}: {self.to_status}"
