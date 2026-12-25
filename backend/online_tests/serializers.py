import datetime
from decimal import Decimal

from django.utils import timezone
from drf_spectacular.utils import extend_schema_field
from rest_framework import serializers

from content.blocks import ATTRIBUTES as BLOCK_ATTRIBUTES
from content.checks import MAX_ID
from content.schema import uses
from content.serializers import DocumentField
from grades.models import GradebookColumn
from grades.serializers import SaveRefusedSerializer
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
    `bad_character`, `required`; of a subject block also `bad_text`, `bad_expression`,
    `too_many_elements`) or `image_not_found`, `figure_not_found`, `file_not_found`; `options` also
    `wrong_count` or `duplicate`, or each wrong option's errors by its position; `answer`
    `does_not_fit`; `expected` `changed_meanwhile`; or `constraint`."""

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
        # An image, or what a subject block shows, is read through the question that uses it;
        # instructions are no question.
        if document and any(uses(document).values()):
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


# --- marking, release and the gradebook -----------------------------------------------------------
# For who marks the class. A result has one decimal; points come as they are kept, with four.

RESULT = {"max_digits": 3, "decimal_places": 1, "coerce_to_string": False}
PUSH_OUTCOMES = ["write", "same", "differs", "no_result", "not_in_class"]


class ItemMarkSerializer(serializers.Serializer):
    id = serializers.IntegerField()  # `expected` of the next one
    points = serializers.DecimalField(max_digits=7, decimal_places=4)
    comment = serializers.CharField()
    by_name = serializers.SerializerMethodField(help_text="Null: the app")
    at = serializers.DateTimeField()

    def get_by_name(self, mark) -> str | None:
        return mark.by and mark.by.account.display_name


class KeyedItemSerializer(serializers.Serializer):
    """A question of a test beside its key: `answer` is the one in force, `correction` the id of the
    correction that gave it (`expected` of the next one; null: the question's own key)."""

    id = serializers.IntegerField()
    kind = serializers.ChoiceField(
        source="question_version.kind", choices=QuestionVersion.Kind.choices
    )
    content = DocumentField(source="question_version.content")
    options = OptionSerializer(source="question_version.options", many=True)
    points = serializers.DecimalField(max_digits=5, decimal_places=2)
    answer = AnswerField()
    correction = serializers.IntegerField(allow_null=True)
    solution = DocumentField(source="question_version.solution", allow_null=True)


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


class PaperItemSerializer(KeyedItemSerializer):
    given = GivenField(allow_null=True)
    mark = ItemMarkSerializer(allow_null=True)  # null: a written answer waits for one


class PaperSerializer(serializers.Serializer):
    """A finished attempt for its teacher. The student is null in the reply to a mark given with
    `hide_names`."""

    id = serializers.IntegerField()
    student = serializers.IntegerField(source="student_id", allow_null=True)
    student_name = serializers.CharField(source="student.full_name", allow_null=True)
    number = serializers.IntegerField()
    submitted_at = serializers.DateTimeField()
    result = serializers.DecimalField(**RESULT, allow_null=True)  # null: a question has no mark
    unmarked = serializers.IntegerField()  # how many have none
    items = PaperItemSerializer(many=True)


class GiveMarkSerializer(serializers.Serializer):
    item = serializers.IntegerField(**ROW_ID)
    points = serializers.DecimalField(max_digits=5, decimal_places=2, min_value=Decimal(0))
    comment = serializers.CharField(max_length=1000, allow_blank=True)  # the student reads it
    expected = serializers.IntegerField(allow_null=True)  # the mark that was seen


class GiveMarksSerializer(serializers.Serializer):
    """`PUT tests/{id}/attempts/{attempt}/marks/`."""

    marks = GiveMarkSerializer(many=True)


class MarkRefusedSerializer(serializers.Serializer):
    """`comment_required`: a mark of the app is changed with the reason."""

    item = serializers.IntegerField()
    code = serializers.ChoiceField(
        choices=["changed_meanwhile", "too_many_points", "comment_required"]
    )
    current = ItemMarkSerializer(allow_null=True)


class MarksRefusedSerializer(serializers.Serializer):
    """The 400 of a marking: each mark that is refused (none is saved); or `item_not_found`,
    `duplicate`, or a field's own errors, as DRF gives them."""

    marks = MarkRefusedSerializer(many=True)


class HideNamesSerializer(serializers.Serializer):
    hide_names = serializers.BooleanField(required=False, default=False)


class MarkingQuerySerializer(HideNamesSerializer):
    item = serializers.IntegerField(**ROW_ID)
    school_class = serializers.IntegerField(**ROW_ID)


class MarkingAnswerSerializer(serializers.Serializer):
    attempt = serializers.IntegerField()
    student = serializers.IntegerField(allow_null=True)  # null with the name, when hidden
    student_name = serializers.CharField(allow_null=True)
    number = serializers.IntegerField()  # of the attempt
    given = GivenField(allow_null=True)
    mark = ItemMarkSerializer(allow_null=True)


class MarkingSerializer(serializers.Serializer):
    """`GET tests/{id}/marking/`: a written question and what each attempt of the class answered."""

    item = KeyedItemSerializer()
    answers = MarkingAnswerSerializer(many=True)


class CorrectKeySerializer(serializers.Serializer):
    """`POST items/{id}/correct-key/`: the key in the shape of the question's kind, by the options'
    own ids."""

    answer = AnswerField()
    reason = serializers.CharField(max_length=500)
    expected = serializers.IntegerField(allow_null=True)  # the correction that was seen


class KeyCorrectedSerializer(serializers.Serializer):
    item = serializers.IntegerField()
    correction = serializers.IntegerField()
    answer = AnswerField()
    changed = serializers.IntegerField()  # how many attempts have other points for it now
    # How many keep a person's mark, were it only a comment, that is not what this key gives.
    person_differs = serializers.IntegerField()


class KeyRefusedSerializer(serializers.Serializer):
    """`answer` `does_not_fit`, `status` `wrong_state` (not published), `expected`
    `changed_meanwhile`, or `reason`'s own error."""

    answer = serializers.ListField(child=serializers.CharField(), required=False)
    status = serializers.ListField(child=serializers.CharField(), required=False)
    expected = serializers.ListField(child=serializers.CharField(), required=False)
    reason = serializers.ListField(child=serializers.CharField(), required=False)


class ReleaseSerializer(serializers.Serializer):
    """`POST tests/{id}/classes/{class}/release/`: also the questions, the key and the solutions?"""

    show_answers = serializers.BooleanField(required=False, default=False)


class ReleaseTestRefusedSerializer(serializers.Serializer):
    """`onlinetestrelease_window_open`, `onlinetestrelease_attempt_running`,
    `onlinetestrelease_unmarked`, or `onlinetestrelease_not_released` (nothing to withdraw)."""

    constraint = serializers.ListField(child=serializers.CharField())


class PushQuerySerializer(serializers.Serializer):
    column = serializers.IntegerField(**ROW_ID)


class PushLineSerializer(serializers.Serializer):
    """A student's result and cell, and what a push does: `write` it; nothing, for it holds the
    `same`; nothing unless the student is in `replace`, for it `differs` (a cell that was cleared
    too, and one that a result `carried` from the previous School fills); nothing, for there is
    `no_result` to write or the student is `not_in_class`."""

    student = serializers.IntegerField()
    student_name = serializers.CharField()
    result = serializers.DecimalField(**RESULT, allow_null=True)
    entry = serializers.IntegerField(allow_null=True)  # `expected` of the push
    value = serializers.DecimalField(**RESULT, allow_null=True)
    carried = serializers.BooleanField()  # `value` is the previous School's, not an entry
    outcome = serializers.ChoiceField(choices=PUSH_OUTCOMES)


class PushPreviewSerializer(serializers.Serializer):
    """`GET tests/{id}/classes/{class}/push/`, and what is left after a push."""

    gradebook = serializers.IntegerField()
    column = serializers.IntegerField()
    kind = serializers.ChoiceField(choices=GradebookColumn.Kind.choices)
    index = serializers.IntegerField()
    students = PushLineSerializer(many=True)


class SeenCellSerializer(serializers.Serializer):
    """A line of the preview as the page showed it."""

    student = serializers.IntegerField()
    entry = serializers.IntegerField(allow_null=True)
    result = serializers.DecimalField(**RESULT, allow_null=True)


class PushSerializer(serializers.Serializer):
    gradebook = serializers.IntegerField(**ROW_ID)
    column = serializers.IntegerField(**ROW_ID)
    expected = SeenCellSerializer(many=True)
    replace = serializers.ListField(child=serializers.IntegerField(), required=False, default=list)


class PushRefusedSerializer(SaveRefusedSerializer):
    """The 400 of a save of the gradebook, nothing written; or `column` `does_not_fit` or
    `nothing_to_push`; or `status` `not_released`."""

    column = serializers.ListField(child=serializers.CharField(), required=False)
    status = serializers.ListField(child=serializers.CharField(), required=False)


class SatSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    number = serializers.IntegerField()
    submitted_at = serializers.DateTimeField()
    result = serializers.DecimalField(**RESULT, allow_null=True)
    unmarked = serializers.IntegerField()


class StudentGradingSerializer(serializers.Serializer):
    """`result` of the attempt that counts; null while there is none, or one that waits for a mark
    could still be better. `unmarked` counts the questions of all their attempts."""

    result = serializers.DecimalField(**RESULT, allow_null=True)
    unmarked = serializers.IntegerField()
    attempts = SatSerializer(many=True)


class ReleasedSerializer(serializers.Serializer):
    at = serializers.DateTimeField()
    by_name = serializers.CharField()
    show_answers = serializers.BooleanField()
    changed_after = serializers.BooleanField()  # a mark or a key, since


class PushedSerializer(serializers.Serializer):
    """The latest push into a column; `changed`: the students whose result is another one now."""

    column = serializers.IntegerField()
    kind = serializers.ChoiceField(choices=GradebookColumn.Kind.choices)
    index = serializers.IntegerField()
    at = serializers.DateTimeField()
    by_name = serializers.CharField()
    changed = serializers.ListField(child=serializers.IntegerField())


class ClassGradingSerializer(serializers.Serializer):
    release = ReleasedSerializer(allow_null=True)
    pushes = PushedSerializer(many=True)


STUDENT_ATTEMPT_STATES = ["not_started", *Attempt.Status.values]


class StudentAttemptsSerializer(serializers.Serializer):
    """How far a student is, for the teacher; `submitted_at` is of the last attempt."""

    student = serializers.IntegerField()
    student_name = serializers.CharField()
    state = serializers.ChoiceField(choices=STUDENT_ATTEMPT_STATES)
    attempts_used = serializers.IntegerField()
    submitted_at = serializers.DateTimeField(allow_null=True)
    grading = StudentGradingSerializer(allow_null=True)


class ClassAttemptsSerializer(OnlineTestClassSerializer):
    """`grading`, here and of each student, is null for who does not mark the class."""

    students = StudentAttemptsSerializer(many=True)
    grading = ClassGradingSerializer(allow_null=True)


# --- what a student is given ----------------------------------------------------------------------
# Every field by name, and none of the key, the solution, a mark, the question's id, its author, its
# difficulty or chapter, nor how others did.

STUDENT_TEST_STATES = ["upcoming", "open", "done"]
# Of a subject block its picture and its words. The rest is its source (the function of a graph, the
# name in a molecule), which can hold the answer; it is not even shown, for a question opens none.
SHOWN_OF_BLOCK = {"v", "snapshot", "image", "labels", "alt"}


def without_sources(node: dict) -> dict:
    if node["type"] in BLOCK_ATTRIBUTES:
        shown = {name: node["attrs"][name] for name in SHOWN_OF_BLOCK & node["attrs"].keys()}
        return {**node, "attrs": shown}
    if "content" in node:
        return {**node, "content": [without_sources(child) for child in node["content"]]}
    return node


class AskedDocumentField(DocumentField):
    """Every document of a question that a student is given."""

    def to_representation(self, value):
        return without_sources(super().to_representation(value))


class AskedOptionSerializer(OptionSerializer):
    """An option or a statement, as a student is given it."""

    content = AskedDocumentField()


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
    released = serializers.BooleanField()  # there is a result to see


class TakeItemSerializer(serializers.Serializer):
    id = serializers.IntegerField()  # of the question in this test: what an answer names
    kind = serializers.ChoiceField(
        source="question_version.kind", choices=QuestionVersion.Kind.choices
    )
    content = AskedDocumentField(source="question_version.content")
    options = AskedOptionSerializer(many=True)  # in this student's order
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


# --- a released result ----------------------------------------------------------------------------


class MyResultItemSerializer(serializers.Serializer):
    """The last five are null unless the teacher shows the answers. `key` as `AnswerSerializer`."""

    kind = serializers.ChoiceField(choices=QuestionVersion.Kind.choices)
    points = serializers.DecimalField(max_digits=5, decimal_places=2)
    earned = serializers.DecimalField(max_digits=7, decimal_places=4)
    comment = serializers.CharField()
    content = AskedDocumentField(allow_null=True)
    options = AskedOptionSerializer(many=True, allow_null=True)
    given = GivenField(allow_null=True)
    key = AnswerField(allow_null=True)
    solution = AskedDocumentField(allow_null=True)


class MyResultSerializer(serializers.Serializer):
    """`GET my-tests/{id}/result/`: the student's attempt that counts, its questions in the order
    they saw."""

    id = serializers.IntegerField()  # of the test
    title = serializers.CharField()
    subject_name = serializers.CharField()
    number = serializers.IntegerField()  # of the attempt
    submitted_at = serializers.DateTimeField()
    result = serializers.DecimalField(**RESULT)
    show_answers = serializers.BooleanField()
    items = MyResultItemSerializer(many=True)


class ChildTestResultSerializer(serializers.Serializer):
    """All a Guardian sees of a test. `date`: the day the attempt that counts was handed in."""

    title = serializers.CharField(source="test.title")
    date = serializers.SerializerMethodField()
    result = serializers.DecimalField(source="sitting.result", **RESULT)

    def get_date(self, row) -> datetime.date:
        return timezone.localdate(row.sitting.attempt.submitted_at)
