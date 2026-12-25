from rest_framework import serializers

from notices.serializers import MAX_ID
from online_tests.serializers import ROW_ID

from .models import Growth, HealthCondition
from .serializers import DayMarkErrorSerializer, DayMisfitSerializer


class ChildConditionSerializer(serializers.ModelSerializer):
    """A condition for the child's Guardians, without which of them wrote it. `ended_on` is the
    first day it no longer counts (null: in force)."""

    proposed = serializers.BooleanField(read_only=True)

    class Meta:
        model = HealthCondition
        fields = ["id", "kind", "what", "what_to_do", "from_on", "proposed", "ended_on"]
        read_only_fields = ["ended_on"]
        extra_kwargs = {"what_to_do": {"required": True}}


class HealthConditionSerializer(ChildConditionSerializer):
    """A condition for staff. One written with `corrects` takes the place of one in force."""

    corrects = serializers.IntegerField(source="corrects_id", allow_null=True, max_value=MAX_ID)
    by_name = serializers.CharField(source="by.account.display_name", read_only=True)
    accepted_by_name = serializers.CharField(
        source="accepted_by.account.display_name", allow_null=True, default=None, read_only=True
    )
    ended_by_name = serializers.CharField(
        source="ended_by.account.display_name", allow_null=True, default=None, read_only=True
    )

    class Meta(ChildConditionSerializer.Meta):
        fields = [
            *ChildConditionSerializer.Meta.fields,
            "corrects",
            "by_name",
            "accepted_by_name",
            "ended_by_name",
        ]


class HealthConditionRefusedSerializer(serializers.Serializer):
    """A field error of the body, or `constraint`: `healthcondition_` and `not_in_the_future`,
    `student_in_class`, `preschool_class`, `inside_school_year`; of a correction
    `corrects_one_in_force`; of a Guardian's `guardian_is_linked`; of an acceptance
    `ended_once`."""

    constraint = serializers.ListField(child=serializers.CharField(), required=False)


# --- growth ---------------------------------------------------------------------------------------

FIGURES = {
    "height_cm": {"min_value": 30, "max_value": 150},
    "weight_kg": {"min_value": 2, "max_value": 80},
}


def both_or_neither(values, may_be_empty):
    """A measurement has both figures; one without any takes back what it corrects."""
    empty = [values[name] is None for name in FIGURES]
    if any(empty) and not (all(empty) and may_be_empty):
        raise serializers.ValidationError({"constraint": ["growth_has_both_figures"]})
    return values


class GrowthSerializer(serializers.ModelSerializer):
    """A child's measurement of a day as it stands. `corrected`: it replaces an earlier one; then
    without figures it says that the child was not measured after all."""

    corrected = serializers.BooleanField(read_only=True)
    by_name = serializers.CharField(source="by.account.display_name", read_only=True)

    class Meta:
        model = Growth
        fields = ["id", "on", "height_cm", "weight_kg", "corrected", "by_name"]
        extra_kwargs = {name: {"required": True, **limits} for name, limits in FIGURES.items()}


class GrowthInputSerializer(GrowthSerializer):
    """`POST students/{id}/growth/`: `corrects` is the measurement of the same day it replaces."""

    corrects = serializers.IntegerField(
        source="corrects_id", allow_null=True, write_only=True, max_value=MAX_ID
    )

    class Meta(GrowthSerializer.Meta):
        fields = [*GrowthSerializer.Meta.fields, "corrects"]

    def validate(self, values):
        return both_or_neither(values, may_be_empty=values["corrects_id"] is not None)


class GrowthRefusedSerializer(serializers.Serializer):
    """A field error of the body, or `constraint`: `growth_` and `has_both_figures`,
    `not_in_the_future`, `open_for_7_days`, `student_in_class`, `preschool_class`,
    `inside_school_year`, `once_per_student_day`; of a correction `corrects_the_days`,
    `corrected_once`."""

    constraint = serializers.ListField(child=serializers.CharField(), required=False)


class LastGrowthSerializer(serializers.ModelSerializer):
    """What a child's figures of a day are compared with."""

    class Meta:
        model = Growth
        fields = ["on", *FIGURES]
        extra_kwargs = GrowthSerializer.Meta.extra_kwargs


class GrowthSheetStudentSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    name = serializers.CharField()
    measured = GrowthSerializer(allow_null=True)
    last = LastGrowthSerializer(allow_null=True)  # before that day, as it stands, with figures


class GrowthSheetSerializer(serializers.Serializer):
    """A Preschool class on a day, each child with their measurement or null, and the last one
    before that day or null."""

    school_class = serializers.IntegerField()
    class_name = serializers.CharField()
    on = serializers.DateField()
    can_write = serializers.BooleanField()  # the member may, and the day is still open
    students = GrowthSheetStudentSerializer(many=True)


class MeasurementInputSerializer(serializers.ModelSerializer):
    """A child's measurement to save. `expected` is the `id` of the one the client last saw (null
    without one). Without figures: not measured, which takes back the one there was."""

    student = serializers.IntegerField(**ROW_ID)
    expected = serializers.IntegerField(allow_null=True, **ROW_ID)

    class Meta:
        model = Growth
        fields = ["student", *FIGURES, "expected"]
        extra_kwargs = GrowthSerializer.Meta.extra_kwargs

    def validate(self, values):
        return both_or_neither(values, may_be_empty=True)


class SaveGrowthSerializer(serializers.Serializer):
    """`PUT classes/{id}/growth/?on=`: the measurements of some children of the class."""

    measurements = MeasurementInputSerializer(many=True)


class GrowthSheetRefusedSerializer(serializers.Serializer):
    """Nothing was saved: `school_class` and `on` as of day attendance, the children who are
    `extra`, the `measurements` another teacher changed, a field error of the body (of a child's
    figures under `measurements`, by its place in the list), or `constraint`."""

    school_class = serializers.ListField(child=serializers.CharField(), required=False)
    on = serializers.ListField(child=serializers.CharField(), required=False)
    students = DayMisfitSerializer(required=False)
    measurements = DayMarkErrorSerializer(many=True, required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)


class HealthRecordSerializer(serializers.Serializer):
    """All of a child's conditions, those in force first, and their measurements by day."""

    id = serializers.IntegerField()
    name = serializers.CharField(source="full_name")
    can_write = serializers.BooleanField()
    conditions = HealthConditionSerializer(many=True)
    growth = GrowthSerializer(many=True)


class ChildHealthSerializer(serializers.Serializer):
    conditions = ChildConditionSerializer(many=True)
    growth = GrowthSerializer(many=True)
