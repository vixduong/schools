from drf_spectacular.utils import extend_schema_field
from rest_framework import serializers

from grades.models import ConductLevel, ScoreEntry
from grades.serializers import (
    LearningRatingSerializer,
    ReopenSerializer,
    YearConductSerializer,
    YearResultSerializer,
)
from schools.models import SchoolClass, Student, Subject

from .models import CardEvent, ReportCard

CARD_ACTIONS = ["make", "revoke"]

# --- the snapshot: the shape it is frozen in --------------------------------------------------


class FrozenStudentSerializer(serializers.ModelSerializer):
    class Meta:
        model = Student
        fields = ["full_name", "date_of_birth", "gender", "ministry_student_id", "national_id"]
        read_only_fields = fields


class FrozenAverageSerializer(serializers.Serializer):
    """A final average: `value`, a string with one decimal, of a scored subject, `result` of a
    comment-only one. `carried`: a result of the previous School was used."""

    value = serializers.DecimalField(max_digits=3, decimal_places=1, allow_null=True)
    result = serializers.ChoiceField(choices=ScoreEntry.Result.choices, allow_null=True)
    carried = serializers.BooleanField()


class FrozenSubjectSerializer(serializers.Serializer):
    """`semester_1` is null when nothing of it is known here. `teachers`: those who taught the
    class the subject when the card was made."""

    subject = serializers.IntegerField()
    subject_name = serializers.CharField()
    assessment = serializers.ChoiceField(choices=Subject.Assessment.choices)
    teachers = serializers.ListField(child=serializers.CharField())
    semester_1 = FrozenAverageSerializer(allow_null=True)
    semester_2 = FrozenAverageSerializer()
    year = FrozenAverageSerializer()


class FrozenLearningSerializer(LearningRatingSerializer):
    """As `LearningRatingSerializer`, without the subjects at fault."""

    missing = None


class FrozenConductSerializer(serializers.Serializer):
    level = serializers.ChoiceField(choices=ConductLevel.choices)
    comment = serializers.CharField(allow_blank=True)
    carried = serializers.BooleanField()


class FrozenSemesterSerializer(serializers.Serializer):
    """`learning` is null in a semester 1 the student spent in no class here."""

    learning = FrozenLearningSerializer(allow_null=True)
    conduct = FrozenConductSerializer(allow_null=True)


class FrozenYearSerializer(YearResultSerializer):
    learning = FrozenLearningSerializer()


class FrozenProfileVersionSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    source = serializers.CharField()


class SnapshotSerializer(serializers.Serializer):
    """What a card says. Written through this serializer once and shown as stored: a later change
    of the shape is for new cards only, so it only adds."""

    school_name = serializers.CharField()
    school_year = serializers.CharField()
    class_name = serializers.CharField()
    homeroom_teachers = serializers.ListField(child=serializers.CharField())
    student = FrozenStudentSerializer()
    subjects = FrozenSubjectSerializer(many=True)
    semester_1 = FrozenSemesterSerializer()
    semester_2 = FrozenSemesterSerializer()
    year = FrozenYearSerializer()
    profile_version = FrozenProfileVersionSerializer()


@extend_schema_field(SnapshotSerializer)
class SnapshotField(serializers.JSONField):
    """The stored snapshot as it is, never through the serializer again."""


# --- the API ----------------------------------------------------------------------------------


class AskedClassSerializer(serializers.Serializer):
    school_class = serializers.PrimaryKeyRelatedField(
        queryset=SchoolClass.objects.select_related("grade__level", "school_year")
    )


class RevokeCardSerializer(ReopenSerializer):
    """`POST report-cards/{id}/revoke/`: the reason is kept in the card's log."""


class CardSerializer(serializers.ModelSerializer):
    """A card in a list. `replaces`: the id of the revoked card it corrects."""

    student_name = serializers.CharField(source="student.full_name")

    class Meta:
        model = ReportCard
        fields = ["id", "number", "student", "student_name", "status", "made_at", "replaces"]
        read_only_fields = fields


class CardEventSerializer(serializers.ModelSerializer):
    by_name = serializers.CharField(source="by.account.display_name")

    class Meta:
        model = CardEvent
        fields = ["id", "kind", "by_name", "at", "reason", "purpose", "recipient"]
        read_only_fields = fields


class CardDetailSerializer(CardSerializer):
    """`events`, oldest first, are there only for a member who manages report cards."""

    snapshot = SnapshotField()
    events = CardEventSerializer(many=True, required=False)

    class Meta(CardSerializer.Meta):
        fields = [*CardSerializer.Meta.fields, "school_class", "snapshot", "events"]
        read_only_fields = fields


class ClassCardsSerializer(serializers.Serializer):
    """A class's cards, revoked ones included, by the student's name. `locked`: the year's last
    term is locked for the class. `can`: what this member may do now; `revoke` is for the cards
    not revoked."""

    class_name = serializers.CharField()
    locked = serializers.BooleanField()
    can = serializers.ListField(child=serializers.ChoiceField(choices=CARD_ACTIONS))
    cards = CardSerializer(many=True)


class NotMadeSerializer(serializers.Serializer):
    """A student without a card. `reason`: the year's `learning` or `conduct` is not final (each
    says why), the `rules` in force give no promotion or award, `first_semester_open`, semester 1
    is not locked in the class they were in then, or `card_in_other_class`, a card of another class
    (`card_class`) is not revoked."""

    id = serializers.IntegerField()
    name = serializers.CharField()
    reason = serializers.ChoiceField(
        choices=["learning", "conduct", "rules", "first_semester_open", "card_in_other_class"]
    )
    card_class = serializers.CharField(required=False)
    learning = LearningRatingSerializer()
    conduct = YearConductSerializer()


class MadeCardsSerializer(ClassCardsSerializer):
    not_made = NotMadeSerializer(many=True)


class CardRefusedSerializer(serializers.Serializer):
    """The 400 of making or revoking: `status` (`term_running`: the last day of the year's last term
    has not come; `semester_open`: that term is not locked; `wrong_state`: already revoked),
    `school_class` (`not_secondary`), `reason` (`required`, `too_long`), a field error of the body,
    or `constraint`."""

    status = serializers.ListField(child=serializers.CharField(), required=False)
    school_class = serializers.ListField(child=serializers.CharField(), required=False)
    reason = serializers.ListField(child=serializers.CharField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)
