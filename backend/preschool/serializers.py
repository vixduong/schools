from rest_framework import serializers

from timetable.serializers import SheetLeaveSerializer

from .models import DayAttendance


class DayMarkSerializer(serializers.Serializer):
    status = serializers.ChoiceField(DayAttendance.Status.choices)
    arrived_at = serializers.TimeField(allow_null=True)
    at = serializers.DateTimeField()  # of the last change: what a save sends back as `expected`


class DaySheetStudentSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    name = serializers.CharField()
    mark = DayMarkSerializer(allow_null=True)
    leave = SheetLeaveSerializer(allow_null=True)


class DaySheetSerializer(serializers.Serializer):
    """A Preschool class's day and its children, each with their mark or null."""

    school_class = serializers.IntegerField()
    class_name = serializers.CharField()
    on = serializers.DateField()
    can_take = serializers.BooleanField()  # the member may, and the day is still open
    students = DaySheetStudentSerializer(many=True)


class DayMarkInputSerializer(serializers.Serializer):
    """A child's mark to save. `arrived_at` only when present. `expected` is the `at` of the mark as
    the client last saw it (null without one)."""

    student = serializers.IntegerField()
    status = serializers.ChoiceField(DayAttendance.Status.choices)
    arrived_at = serializers.TimeField(allow_null=True)
    expected = serializers.DateTimeField(allow_null=True)


class SaveDaySerializer(serializers.Serializer):
    """`PUT classes/{id}/days/{on}/attendance/`: a mark for every child in the class that day."""

    marks = DayMarkInputSerializer(many=True)


class DayMisfitSerializer(serializers.Serializer):
    missing = serializers.ListField(child=serializers.IntegerField())
    extra = serializers.ListField(child=serializers.IntegerField())


class DayMarkErrorSerializer(serializers.Serializer):
    student = serializers.IntegerField()
    code = serializers.ChoiceField(choices=["changed_meanwhile"])


class DayRefusedSerializer(serializers.Serializer):
    """Nothing was saved: `school_class` (`not_preschool`), `on` (`not_after_today`,
    `more_than_7_days_ago`, `outside_school_year`), the children who are `missing` or `extra`, the
    `marks` another teacher changed, a field error of the body, or `constraint`."""

    school_class = serializers.ListField(child=serializers.CharField(), required=False)
    on = serializers.ListField(child=serializers.CharField(), required=False)
    students = DayMisfitSerializer(required=False)
    marks = DayMarkErrorSerializer(many=True, required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)
