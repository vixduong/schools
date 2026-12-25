from rest_framework import serializers

from notices.serializers import MAX_ID

from .models import DayAttendance
from .observation_models import (
    Domain,
    Observation,
    PreschoolSetting,
    Stage,
    StageAssessment,
    StageRelease,
)


class PreschoolSettingSerializer(serializers.ModelSerializer):
    class Meta:
        model = PreschoolSetting
        fields = ["uses_marks"]
        extra_kwargs = {"uses_marks": {"required": True}}


class ObservationWordsSerializer(serializers.ModelSerializer):
    """What the writer may change of a note."""

    domains = serializers.ListField(
        child=serializers.ChoiceField(Domain.choices), min_length=1, max_length=len(Domain)
    )

    class Meta:
        model = Observation
        fields = ["domains", "text", "for_family"]
        extra_kwargs = {"for_family": {"required": True}}


class ObservationSerializer(ObservationWordsSerializer):
    """A note as the staff read it. `can_edit`: the member wrote it and its day is still open."""

    student_name = serializers.CharField(source="student.full_name", read_only=True)
    by_name = serializers.CharField(source="by.account.display_name", read_only=True)
    can_edit = serializers.BooleanField(read_only=True)

    class Meta(ObservationWordsSerializer.Meta):
        fields = [
            "id",
            "student",
            "student_name",
            "on",
            *ObservationWordsSerializer.Meta.fields,
            "by_name",
            "can_edit",
        ]
        read_only_fields = ["student"]


class ObservationRefusedSerializer(serializers.Serializer):
    """A field error of the body, or `constraint`: `observation_` and `not_in_the_future`,
    `open_for_7_days`, `student_in_class`, `preschool_class`, `inside_school_year`,
    `domains_of_the_profile`."""

    constraint = serializers.ListField(child=serializers.CharField(), required=False)


class ObservationQueryRefusedSerializer(serializers.Serializer):
    """`from` and `to`: `required`, or no date; `school_class`: `not_preschool`."""

    school_class = serializers.ListField(child=serializers.CharField(), required=False)

    def get_fields(self):
        days = {
            name: serializers.ListField(child=serializers.CharField(), required=False)
            for name in ("from", "to")  # `from` is no Python name
        }
        return {**super().get_fields(), **days}


class StageReleaseSerializer(serializers.ModelSerializer):
    """The last thing done to the stage: released to the Guardians, or withdrawn, with a reason."""

    by_name = serializers.CharField(source="by.account.display_name")

    class Meta:
        model = StageRelease
        fields = ["id", "action", "reason", "at", "by_name"]


class StageSerializer(serializers.ModelSerializer):
    last_release = StageReleaseSerializer(read_only=True, allow_null=True)

    class Meta:
        model = Stage
        fields = ["id", "kind", "name", "from_on", "to_on", "last_release"]


class ChangeStageSerializer(serializers.ModelSerializer):
    class Meta:
        model = Stage
        fields = ["name", "from_on", "to_on"]


class StageRefusedSerializer(serializers.Serializer):
    """A field error of the body, `school_class` (`not_preschool`), or `constraint`: `stage_` and
    `inside_school_year`, `to_on_after_from_on`, `no_overlap`, `kind_of_the_profile`,
    `not_used_yet` (a change or removal: it has an assessment, or was released)."""

    school_class = serializers.ListField(child=serializers.CharField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)


class ProfileDomainSerializer(serializers.Serializer):
    code = serializers.ChoiceField(Domain.choices)
    name = serializers.CharField()


class StageAssessmentSerializer(serializers.ModelSerializer):
    """`mark`: null also while the School does not use marks. `at`: what a save expects."""

    by_name = serializers.CharField(source="by.account.display_name")

    class Meta:
        model = StageAssessment
        fields = ["domain", "text", "mark", "at", "by_name"]


class StageChildSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    name = serializers.CharField()
    in_class_at_end = serializers.BooleanField()  # on the stage's last day: a release asks for them
    assessments = StageAssessmentSerializer(many=True)


class StageSheetSerializer(StageSerializer):
    """A stage with every child who was in the class in it, each with what is written of them."""

    class_name = serializers.CharField(source="school_class.name")
    can_write = serializers.BooleanField()  # the member may, and it is not released
    uses_marks = serializers.BooleanField()
    texts = serializers.CharField()  # one value for all that is written: a release sends it back
    domains = ProfileDomainSerializer(many=True)
    children = StageChildSerializer(many=True)

    class Meta(StageSerializer.Meta):
        fields = [
            *StageSerializer.Meta.fields,
            "school_class",
            "class_name",
            "can_write",
            "uses_marks",
            "texts",
            "domains",
            "children",
        ]


class AssessmentInputSerializer(serializers.ModelSerializer):
    """`text` or `mark` left out stays as it is; `mark` is, while the School does not use marks.
    `expected` is the `at` of the assessment as the client last saw it (null without one)."""

    expected = serializers.DateTimeField(allow_null=True)

    class Meta:
        model = StageAssessment
        fields = ["domain", "text", "mark", "expected"]
        extra_kwargs = {"text": {"required": False}, "mark": {"required": False}}


class SaveAssessmentsSerializer(serializers.Serializer):
    """`PUT stages/{id}/assessments/`: some domains of one child."""

    student = serializers.IntegerField(max_value=MAX_ID)
    assessments = AssessmentInputSerializer(many=True)

    def validate_assessments(self, given):
        if len({entry["domain"] for entry in given}) < len(given):
            raise serializers.ValidationError("domain_twice")
        return given


class AssessmentErrorSerializer(serializers.Serializer):
    domain = serializers.ChoiceField(Domain.choices)
    code = serializers.ChoiceField(choices=["changed_meanwhile"])


class AssessmentsRefusedSerializer(serializers.Serializer):
    """Nothing was saved: the `assessments` a colleague changed, a field error of the body (a domain
    sent twice: `domain_twice`), or
    `constraint`: `stageassessment_` and `not_while_released`, `student_in_class`,
    `domain_of_the_profile`, `marks_are_used`."""

    assessments = AssessmentErrorSerializer(many=True, required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)


class StageGapSerializer(serializers.Serializer):
    student = serializers.IntegerField()
    domains = serializers.ListField(child=serializers.ChoiceField(Domain.choices))


class ReleaseStageSerializer(serializers.Serializer):
    """`with_gaps`: the teacher releases though some lack a text. `last_release` (its id, or null),
    `uses_marks`, `texts` and `seen_gaps` (the children in the class on the last day without a text,
    and in which domains; empty for none): as the sheet showed them."""

    with_gaps = serializers.BooleanField()
    last_release = serializers.IntegerField(max_value=MAX_ID, allow_null=True)
    uses_marks = serializers.BooleanField()
    texts = serializers.CharField()
    seen_gaps = StageGapSerializer(many=True)


class StageReleaseRefusedSerializer(serializers.Serializer):
    """`last_release`, `uses_marks`, `texts`, `seen_gaps`: `changed_meanwhile`, not what the teacher
    saw; `gaps`: the children in the class on the last day without a text in these domains, when the
    release did not say `with_gaps`; or `constraint`: `stagerelease_from_its_last_day`."""

    last_release = serializers.ListField(child=serializers.CharField(), required=False)
    uses_marks = serializers.ListField(child=serializers.CharField(), required=False)
    texts = serializers.ListField(child=serializers.CharField(), required=False)
    seen_gaps = serializers.ListField(child=serializers.CharField(), required=False)
    gaps = StageGapSerializer(many=True, required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)


class WithdrawStageSerializer(serializers.ModelSerializer):
    """`last_release`: the id of the release to take back, as the sheet showed it."""

    last_release = serializers.IntegerField(max_value=MAX_ID, allow_null=True)

    class Meta:
        model = StageRelease
        fields = ["reason", "last_release"]
        extra_kwargs = {"reason": {"required": True, "allow_blank": False}}


class WithdrawRefusedSerializer(serializers.Serializer):
    """`last_release`: `changed_meanwhile`, released again since."""

    last_release = serializers.ListField(child=serializers.CharField(), required=False)
    reason = serializers.ListField(child=serializers.CharField(), required=False)


class ChildNoteSerializer(serializers.ModelSerializer):
    by_name = serializers.CharField(source="by.account.display_name")

    class Meta:
        model = Observation
        fields = ["on", "domains", "text", "by_name"]


class ChildAssessmentSerializer(StageAssessmentSerializer):
    class Meta(StageAssessmentSerializer.Meta):
        fields = ["domain", "text", "mark", "by_name"]


class ChildStageSerializer(serializers.ModelSerializer):
    assessments = ChildAssessmentSerializer(many=True)

    class Meta:
        model = Stage
        fields = ["kind", "name", "from_on", "to_on", "assessments"]


class ChildYearSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    name = serializers.CharField()


class ChildYearsSerializer(serializers.Serializer):
    """The School year an answer is of, and those the child was in the Preschool, the latest first:
    none, and null, for a child who never was."""

    year = serializers.IntegerField(allow_null=True)
    years = ChildYearSerializer(many=True)


class ChildYearRefusedSerializer(serializers.Serializer):
    """`year`: `unknown`, none of the child's years in the Preschool."""

    year = serializers.ListField(child=serializers.CharField(), required=False)


class ChildAttendanceDaySerializer(serializers.ModelSerializer):
    class Meta:
        model = DayAttendance
        fields = ["on", "status", "arrived_at"]


class ChildAttendanceSerializer(ChildYearsSerializer):
    days = ChildAttendanceDaySerializer(many=True)


class ChildObservationsSerializer(ChildYearsSerializer):
    """What the School shows a child's Guardians: the notes marked for them and the released
    stages, the latest first. Nothing says that there is anything else."""

    notes = ChildNoteSerializer(many=True)
    stages = ChildStageSerializer(many=True)
