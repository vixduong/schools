from decimal import Decimal

from drf_spectacular.utils import extend_schema_field
from rest_framework import serializers

from content.schema import MAX_ID, image_ids
from content.serializers import DocumentField
from schools.models import Subject, Term

from .models import Attempt, OnlineTest, QuestionVersion

GRADE = {"min_value": 6, "max_value": 12}
ROW_ID = {"min_value": 1, "max_value": MAX_ID}


class AnswerSerializer(serializers.Serializer):
    """The key, by `kind`: `option` (single_choice), `statements` (true_false: true or false by
    option id), `accepted` and `match_case` (short_answer), nothing (written). Staff only."""

    option = serializers.CharField(required=False)
    statements = serializers.DictField(child=serializers.BooleanField(), required=False)
    accepted = serializers.ListField(child=serializers.CharField(), required=False)
    match_case = serializers.BooleanField(required=False)


@extend_schema_field(AnswerSerializer)
class AnswerField(serializers.JSONField):
    """Taken as sent: `bank.write_version` judges it with the kind and the options."""


class OptionSerializer(serializers.Serializer):
    """An option (single_choice) or a statement (true_false). The ids sent only tie the answer to
    an option; every saving gives new ones."""

    id = serializers.CharField(max_length=40)
    content = DocumentField()


class QuestionItemSerializer(serializers.Serializer):
    """A question as the list shows it: one of its versions, with no answer and no solution."""

    id = serializers.IntegerField(source="question_id")
    version = serializers.IntegerField(source="pk")  # what an online test takes
    number = serializers.IntegerField()  # of the version
    subject = serializers.IntegerField(source="question.subject_id")
    subject_name = serializers.CharField(source="question.subject.name")
    grade_number = serializers.IntegerField(source="question.grade_number")
    author = serializers.IntegerField(source="question.author_id")
    author_name = serializers.CharField(source="question.author.account.display_name")
    kind = serializers.ChoiceField(choices=QuestionVersion.Kind.choices)
    chapter = serializers.CharField()
    difficulty = serializers.ChoiceField(choices=QuestionVersion.Difficulty.choices)
    content = DocumentField()
    options = OptionSerializer(many=True)
    archived = serializers.SerializerMethodField()
    made_at = serializers.DateTimeField()

    def get_archived(self, version) -> bool:
        return version.question.archived_at is not None


class QuestionCanSerializer(serializers.Serializer):
    edit = serializers.BooleanField()  # a new version, archive, restore
    copy = serializers.BooleanField()


class QuestionSerializer(QuestionItemSerializer):
    """The one serializer that gives an answer and a solution: for staff who read the bank, never
    for a student's endpoint."""

    answer = AnswerField()
    solution = DocumentField(allow_null=True)
    latest = serializers.IntegerField()  # the number of the latest version: `expected` of a save
    can = QuestionCanSerializer()


class VersionInputSerializer(serializers.Serializer):
    kind = serializers.ChoiceField(choices=QuestionVersion.Kind.choices)
    chapter = serializers.CharField(max_length=200, allow_blank=True, required=False, default="")
    difficulty = serializers.ChoiceField(choices=QuestionVersion.Difficulty.choices)
    content = DocumentField()
    options = OptionSerializer(many=True, required=False, default=list)
    answer = AnswerField(required=False, default=dict)
    solution = DocumentField(required=False, allow_null=True, default=None)


class CopySerializer(serializers.Serializer):
    """Where a question goes: `POST questions/{id}/copy/`."""

    subject = serializers.PrimaryKeyRelatedField(queryset=Subject.objects.filter(is_active=True))
    grade_number = serializers.IntegerField(**GRADE)


class NewQuestionSerializer(CopySerializer, VersionInputSerializer):
    """`POST questions/`."""


class NewVersionSerializer(VersionInputSerializer):
    """`POST questions/{id}/versions/`. `expected` is the latest number the author saw."""

    expected = serializers.IntegerField()


class QuestionRefusedSerializer(serializers.Serializer):
    """The 400 of a save: a field's own error; for a document its reason (`unknown_node`,
    `misplaced_node`, `unknown_attribute`, `unknown_mark`, `malformed`, `too_deep`,
    `too_many_nodes`, `too_many_images`, `too_large`, `latex_too_long`, `latex_command`,
    `bad_character`, `required`) or `image_not_found`; `options` also `wrong_count` or `duplicate`,
    or each wrong option's errors by its position; `answer` `does_not_fit`; `expected`
    `changed_meanwhile`; or `constraint`."""

    content = serializers.ListField(child=serializers.CharField(), required=False)
    options = serializers.JSONField(required=False)
    answer = serializers.ListField(child=serializers.CharField(), required=False)
    solution = serializers.ListField(child=serializers.CharField(), required=False)
    expected = serializers.ListField(child=serializers.CharField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)


class ChapterQuerySerializer(serializers.Serializer):
    subject = serializers.IntegerField(required=False)
    grade = serializers.IntegerField(required=False)


class QuestionQuerySerializer(ChapterQuerySerializer):
    """Filters on the question and its latest version."""

    kind = serializers.ChoiceField(choices=QuestionVersion.Kind.choices, required=False)
    difficulty = serializers.ChoiceField(choices=QuestionVersion.Difficulty.choices, required=False)
    chapter = serializers.CharField(required=False)
    q = serializers.CharField(
        required=False, help_text="Words of the question or an option, without accents or case"
    )
    mine = serializers.BooleanField(required=False)
    archived = serializers.BooleanField(required=False, help_text="1: the archived ones only")


class VersionQuerySerializer(serializers.Serializer):
    version = serializers.IntegerField(required=False, min_value=1)


class ChaptersSerializer(serializers.Serializer):
    chapters = serializers.ListField(child=serializers.CharField())


class BankSubjectSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    name = serializers.CharField()
    can_author = serializers.BooleanField()  # writes questions and online tests for it


# --- online tests ---------------------------------------------------------------------------------


class OnlineTestClassSerializer(serializers.Serializer):
    school_class = serializers.IntegerField(source="school_class_id")
    school_class_name = serializers.CharField(source="school_class.name")
    opens_at = serializers.DateTimeField()
    closes_at = serializers.DateTimeField()


class OnlineTestSerializer(serializers.Serializer):
    """An online test as the lists show it."""

    id = serializers.IntegerField()
    title = serializers.CharField()
    subject = serializers.IntegerField(source="subject_id")
    subject_name = serializers.CharField(source="subject.name")
    grade_number = serializers.IntegerField()
    term = serializers.IntegerField(source="term_id")
    term_name = serializers.CharField(source="term.name")
    kind = serializers.ChoiceField(choices=OnlineTest.Kind.choices)
    status = serializers.ChoiceField(choices=OnlineTest.Status.choices)
    author = serializers.IntegerField(source="author_id")
    author_name = serializers.CharField(source="author.account.display_name")
    created_at = serializers.DateTimeField()
    classes = OnlineTestClassSerializer(many=True)


class ChosenQuestionSerializer(serializers.Serializer):
    """A question of a test, in the version chosen. `newest_version` is another one once the
    question was edited. Staff only: `answer` and `solution` are null for an author who may no
    longer read the question."""

    question_version = serializers.IntegerField(source="question_version_id")
    newest_version = serializers.IntegerField()
    question = serializers.IntegerField(source="question_version.question_id")
    number = serializers.IntegerField(source="question_version.number")
    points = serializers.DecimalField(max_digits=5, decimal_places=2)
    kind = serializers.ChoiceField(
        source="question_version.kind", choices=QuestionVersion.Kind.choices
    )
    chapter = serializers.CharField(source="question_version.chapter")
    difficulty = serializers.ChoiceField(
        source="question_version.difficulty", choices=QuestionVersion.Difficulty.choices
    )
    content = DocumentField(source="question_version.content")
    options = OptionSerializer(source="question_version.options", many=True)
    answer = AnswerField(source="question_version.answer", allow_null=True)
    solution = DocumentField(source="question_version.solution", allow_null=True)


class OnlineTestStepSerializer(serializers.Serializer):
    from_status = serializers.ChoiceField(choices=OnlineTest.Status.choices)
    to_status = serializers.ChoiceField(choices=OnlineTest.Status.choices)
    by = serializers.IntegerField(source="by_id")
    by_name = serializers.CharField(source="by.account.display_name")
    at = serializers.DateTimeField()
    comment = serializers.CharField()  # of a return, or the reason of a withdrawal


class OnlineTestCanSerializer(serializers.Serializer):
    edit = serializers.BooleanField()  # its fields and questions; an approval is lost by it
    edit_classes = serializers.BooleanField()  # published: only a later end of a window
    submit = serializers.BooleanField()
    take_back = serializers.BooleanField()
    review = serializers.BooleanField()  # approve or return
    publish = serializers.BooleanField()
    withdraw = serializers.BooleanField()  # until a student has started
    close = serializers.BooleanField()  # the open window of a class, now
    copy = serializers.BooleanField()


class OnlineTestDetailSerializer(OnlineTestSerializer):
    """The whole test, for staff: its questions carry their answers."""

    instructions = DocumentField(allow_null=True)
    minutes = serializers.IntegerField()
    attempts = serializers.IntegerField()
    shuffle_questions = serializers.BooleanField()
    shuffle_options = serializers.BooleanField()
    version = serializers.IntegerField()  # `expected` of an edit, an approval and publishing
    items = ChosenQuestionSerializer(many=True)
    steps = OnlineTestStepSerializer(many=True)
    can = OnlineTestCanSerializer()


class NewOnlineTestSerializer(serializers.Serializer):
    """`POST tests/`."""

    title = serializers.CharField(max_length=150)
    subject = serializers.PrimaryKeyRelatedField(queryset=Subject.objects.filter(is_active=True))
    grade_number = serializers.IntegerField(**GRADE)
    term = serializers.PrimaryKeyRelatedField(queryset=Term.objects.all())
    kind = serializers.ChoiceField(choices=OnlineTest.Kind.choices)
    instructions = DocumentField(required=False, allow_null=True, default=None)
    minutes = serializers.IntegerField(min_value=1, max_value=180)
    attempts = serializers.IntegerField(min_value=1, max_value=5, required=False, default=1)
    shuffle_questions = serializers.BooleanField(required=False, default=False)
    shuffle_options = serializers.BooleanField(required=False, default=False)

    def validate_instructions(self, document):
        # An image is read through the question that uses it; instructions are no question.
        if document and image_ids(document):
            raise serializers.ValidationError("image_not_allowed")
        return document


class ExpectedSerializer(serializers.Serializer):
    """`POST tests/{id}/approve/` and `publish/`, and part of every edit: the `version` that was
    read."""

    expected = serializers.IntegerField()


class EditOnlineTestSerializer(ExpectedSerializer, NewOnlineTestSerializer):
    """`PATCH tests/{id}/`: any of the fields; `expected` is always needed."""


class ChoiceOfQuestionSerializer(serializers.Serializer):
    question_version = serializers.IntegerField(**ROW_ID)
    points = serializers.DecimalField(
        max_digits=5, decimal_places=2, min_value=Decimal("0.05"), max_value=100
    )


class ChooseQuestionsSerializer(ExpectedSerializer):
    """`PUT tests/{id}/items/`: the whole list, in order."""

    items = ChoiceOfQuestionSerializer(many=True)


class ChoiceOfClassSerializer(serializers.Serializer):
    school_class = serializers.IntegerField(**ROW_ID)
    opens_at = serializers.DateTimeField()
    closes_at = serializers.DateTimeField()


class ChooseClassesSerializer(ExpectedSerializer):
    """`PUT tests/{id}/classes/`: the whole list."""

    classes = ChoiceOfClassSerializer(many=True)


class ReturnTestSerializer(serializers.Serializer):
    """`POST tests/{id}/return/`."""

    comment = serializers.CharField(max_length=500)


class WithdrawTestSerializer(serializers.Serializer):
    """`POST tests/{id}/withdraw/`: the reason is kept as the step's comment."""

    reason = serializers.CharField(max_length=500)


class CloseTestSerializer(ExpectedSerializer):
    """`POST tests/{id}/close/`: the class whose open window ends now."""

    school_class = serializers.IntegerField(**ROW_ID)


class OnlineTestRefusedSerializer(serializers.Serializer):
    """The 400 of an edit or a step: a field's own error; `instructions` as a question's content, or
    `image_not_allowed`; `items` `question_not_found`; `classes` `duplicate`; `school_class`
    `not_open`; `status` `wrong_state`; `expected` `changed_meanwhile`; or `constraint`:
    `onlinetest_frozen`, `onlinetest_has_attempts` (a student has started: it is closed instead),
    `onlinetest_periodic_once`, `onlinetest_without_items`, `onlinetest_without_classes`,
    `onlinetest_window_over`, `onlinetestitem_fits`, `onlinetestitem_question_once`,
    `onlinetestclass_fits`, `onlinetestclass_taught`, `onlinetestclass_outside_term`,
    `onlinetestclass_too_short`, `onlinetestclass_closes_after_opens`,
    `onlinetest_subject_is_active`."""

    instructions = serializers.ListField(child=serializers.CharField(), required=False)
    items = serializers.JSONField(required=False)
    classes = serializers.JSONField(required=False)
    school_class = serializers.ListField(child=serializers.CharField(), required=False)
    status = serializers.ListField(child=serializers.CharField(), required=False)
    expected = serializers.ListField(child=serializers.CharField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)


class OnlineTestQuerySerializer(serializers.Serializer):
    status = serializers.ChoiceField(choices=OnlineTest.Status.choices, required=False)
    subject = serializers.IntegerField(required=False)
    term = serializers.IntegerField(required=False)

    def get_fields(self):  # `class` is no name for an attribute
        return {**super().get_fields(), "class": serializers.IntegerField(required=False)}


STUDENT_ATTEMPT_STATES = ["not_started", *Attempt.Status.values]


class StudentAttemptsSerializer(serializers.Serializer):
    """How far a student is, for the teacher; `submitted_at` is of the last attempt."""

    student = serializers.IntegerField()
    student_name = serializers.CharField()
    state = serializers.ChoiceField(choices=STUDENT_ATTEMPT_STATES)
    attempts_used = serializers.IntegerField()
    submitted_at = serializers.DateTimeField(allow_null=True)


class ClassAttemptsSerializer(OnlineTestClassSerializer):
    students = StudentAttemptsSerializer(many=True)


# --- what a student is given ----------------------------------------------------------------------
# Every field by name, and none of the key, the solution, a mark, the question's id, its author, its
# difficulty or chapter, nor how others did.

STUDENT_TEST_STATES = ["upcoming", "open", "done"]


class MyTestSerializer(serializers.Serializer):
    """A test as its student sees it before starting: nothing of its questions."""

    id = serializers.IntegerField(source="test_id")
    title = serializers.CharField(source="test.title")
    subject_name = serializers.CharField(source="test.subject.name")
    kind = serializers.ChoiceField(source="test.kind", choices=OnlineTest.Kind.choices)
    instructions = DocumentField(source="test.instructions", allow_null=True)
    minutes = serializers.IntegerField(source="test.minutes")
    attempts = serializers.IntegerField(source="test.attempts")
    attempts_used = serializers.IntegerField()
    opens_at = serializers.DateTimeField()
    closes_at = serializers.DateTimeField()
    state = serializers.ChoiceField(choices=STUDENT_TEST_STATES)
    running = serializers.IntegerField(allow_null=True)  # the attempt to go on with


@extend_schema_field(
    {
        "oneOf": [
            {"type": "string"},
            {"type": "object", "additionalProperties": {"type": "boolean"}},
        ],
        "nullable": True,
    }
)
class GivenField(serializers.JSONField):
    """A student's answer by the question's kind: an option's id; true or false by statement id; a
    text. Null: none, or taken back."""


class TakeItemSerializer(serializers.Serializer):
    id = serializers.IntegerField()  # of the question in this test: what an answer names
    kind = serializers.ChoiceField(
        source="question_version.kind", choices=QuestionVersion.Kind.choices
    )
    content = DocumentField(source="question_version.content")
    options = OptionSerializer(many=True)  # in this student's order
    points = serializers.DecimalField(max_digits=5, decimal_places=2)
    given = GivenField(allow_null=True)  # what the student answered so far
    seq = serializers.IntegerField()  # of that answer; the next one's is higher


class TakeSerializer(serializers.Serializer):
    """An attempt, for its student. `now` is the server's clock, which `deadline` goes by. Its
    questions are given while it runs; once it has ended `items` is empty."""

    id = serializers.IntegerField()
    title = serializers.CharField(source="test.title")
    subject_name = serializers.CharField(source="test.subject.name")
    instructions = DocumentField(source="test.instructions", allow_null=True)
    number = serializers.IntegerField()
    status = serializers.ChoiceField(choices=Attempt.Status.choices)
    started_at = serializers.DateTimeField()
    deadline = serializers.DateTimeField()
    submitted_at = serializers.DateTimeField(allow_null=True)
    submitted_by = serializers.ChoiceField(choices=Attempt.SubmittedBy.choices, allow_blank=True)
    now = serializers.DateTimeField()
    items = TakeItemSerializer(many=True)


class SaveAnswerSerializer(serializers.Serializer):
    item = serializers.IntegerField(**ROW_ID)
    answer = GivenField(allow_null=True)
    # Raised by the browser with each change to the question; as far as it counts exactly.
    seq = serializers.IntegerField(min_value=1, max_value=2**53 - 1)
    # The `seq` of that question's answer the device last had from the server; 0 for none.
    base = serializers.IntegerField(min_value=0, max_value=2**53 - 1)


class SaveAnswersSerializer(serializers.Serializer):
    """`PUT my-attempts/{id}/answers/`."""

    answers = SaveAnswerSerializer(many=True)


class SavedAnswerSerializer(serializers.Serializer):
    item = serializers.IntegerField()
    seq = serializers.IntegerField()  # of the answer that counts now, 0 for none
    taken = serializers.BooleanField()  # that is the one that was sent
    newer_elsewhere = serializers.BooleanField()  # another came first, after the one sent began
    given = GivenField(allow_null=True)  # that newer one, only then


class SavedSerializer(serializers.Serializer):
    status = serializers.ChoiceField(choices=Attempt.Status.choices)
    deadline = serializers.DateTimeField()
    now = serializers.DateTimeField()
    answers = SavedAnswerSerializer(many=True)


class HandInSerializer(serializers.Serializer):
    """`POST my-attempts/{id}/submit/`."""

    unanswered_ok = serializers.BooleanField(required=False, default=False)


class TakeRefusedSerializer(serializers.Serializer):
    """The 400 of a start, a saving or a handing in: `answers` `item_not_found` or `does_not_fit`;
    `unanswered`, the questions without an answer; or `constraint`: `attempt_in_window`,
    `attempt_limit`, `attempt_student_in_class`, `attempt_test_published`."""

    answers = serializers.JSONField(required=False)
    unanswered = serializers.ListField(child=serializers.IntegerField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)
