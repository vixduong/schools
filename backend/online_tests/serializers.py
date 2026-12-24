from drf_spectacular.utils import extend_schema_field
from rest_framework import serializers

from content.serializers import DocumentField
from schools.models import Subject

from .models import QuestionVersion

GRADE = {"min_value": 6, "max_value": 12}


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
