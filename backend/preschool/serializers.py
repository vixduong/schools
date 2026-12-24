from rest_framework import serializers

from timetable.serializers import SheetLeaveSerializer

from .models import DayAttendance, DayLog, HealthNote, MedicineGiven, MedicineRequest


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


class LogValuesSerializer(serializers.ModelSerializer):
    """What a day log says; blank, not filled in."""

    class Meta:
        model = DayLog
        fields = [*DayLog.VALUES]
        extra_kwargs = {
            "meal": {"required": True},
            "sleep_minutes": {"required": True, "max_value": 300, "min_value": 0},
            "toilet": {"required": True},
            "mood": {"required": True},
            "note": {"required": True},
        }


class ShownLogSerializer(LogValuesSerializer):
    """A log as it stands now: who wrote it last, and whether that was after it was sent."""

    by_name = serializers.CharField(source="by.account.display_name")
    corrected = serializers.BooleanField()

    class Meta(LogValuesSerializer.Meta):
        fields = [*DayLog.VALUES, "at", "by_name", "corrected"]


class StaffLogSerializer(ShownLogSerializer):
    """`sent`: the day of the class that holds the log is sent, which for a child whose class
    changed since is another one: the family sees a change at once."""

    sent = serializers.BooleanField()

    class Meta(ShownLogSerializer.Meta):
        fields = [*ShownLogSerializer.Meta.fields, "sent"]


class HealthNoteSerializer(serializers.ModelSerializer):
    corrects = serializers.IntegerField(source="corrects_id", allow_null=True)
    by_name = serializers.CharField(source="by.account.display_name", read_only=True)

    class Meta:
        model = HealthNote
        fields = ["id", "on", "time", "text", "corrects", "by_name"]


class LogSheetStudentSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    name = serializers.CharField()
    # Null: not taken.
    attendance = serializers.ChoiceField(DayAttendance.Status.choices, allow_null=True)
    log = StaffLogSerializer(allow_null=True)
    health_notes = HealthNoteSerializer(many=True)


class DaySentSerializer(serializers.Serializer):
    at = serializers.DateTimeField()
    by_name = serializers.CharField(source="by.account.display_name")


class LogSheetSerializer(serializers.Serializer):
    """A Preschool class's day: what is written of each child, and since when their Guardians see
    it (null: not sent). A health note they see at once."""

    school_class = serializers.IntegerField()
    class_name = serializers.CharField()
    on = serializers.DateField()
    can_write = serializers.BooleanField()  # the member may, and the day is still open
    sent = DaySentSerializer(allow_null=True)
    students = LogSheetStudentSerializer(many=True)


class LogInputSerializer(LogValuesSerializer):
    """A child's log to save. `expected` and `sent` are the `at` and the `sent` of the log as the
    client last saw it (null and false without one)."""

    student = serializers.IntegerField()
    expected = serializers.DateTimeField(allow_null=True)
    sent = serializers.BooleanField()

    class Meta(LogValuesSerializer.Meta):
        fields = ["student", *DayLog.VALUES, "expected", "sent"]


class SaveLogsSerializer(serializers.Serializer):
    """`PUT classes/{id}/days/{on}/log/`: the logs of some children of the class. `sent`: whether
    the client saw the day as sent; the family sees at once what is saved after that."""

    sent = serializers.BooleanField()
    logs = LogInputSerializer(many=True)


class LogRefusedSerializer(serializers.Serializer):
    """Nothing was saved: `school_class` and `on` as of day attendance, `sent` when the day was
    sent meanwhile (`changed_meanwhile`), the children who are `extra`, the `logs` another teacher
    changed, a field error of the body, or `constraint`."""

    school_class = serializers.ListField(child=serializers.CharField(), required=False)
    on = serializers.ListField(child=serializers.CharField(), required=False)
    sent = serializers.ListField(child=serializers.CharField(), required=False)
    students = DayMisfitSerializer(required=False)
    logs = DayMarkErrorSerializer(many=True, required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)


class HealthNoteRefusedSerializer(serializers.Serializer):
    """A field error of the body, or `constraint`: `healthnote_` and `not_in_the_future`,
    `open_for_7_days`, `student_in_class`, `preschool_class`, `inside_school_year`,
    `corrects_the_childs`, `corrected_once`."""

    constraint = serializers.ListField(child=serializers.CharField(), required=False)


class MedicineGivenSerializer(serializers.ModelSerializer):
    by_name = serializers.CharField(source="by.account.display_name", read_only=True)

    class Meta:
        model = MedicineGiven
        fields = ["on", "time", "note", "by_name"]


class MedicineGivenRefusedSerializer(serializers.Serializer):
    """A field error of the body, or `constraint`: `medicinegiven_` and `not_withdrawn`,
    `not_in_the_future`, `open_for_7_days`, `in_the_period`, `student_in_class`,
    `child_is_present`, `guardian_is_linked`, `once_per_request_day`."""

    constraint = serializers.ListField(child=serializers.CharField(), required=False)


REQUEST_FIELDS = ["id", "from_on", "to_on", "medicine", "dose", "when_to_give", "status"]


class DayMedicineSerializer(serializers.ModelSerializer):
    """A request on one day. `in_force`: not withdrawn, and its sender is still a Guardian of the
    child that day; else it is not given. `given`: that day (null: not yet)."""

    student_name = serializers.CharField(source="student.full_name")
    guardian_name = serializers.CharField(source="guardian.account.display_name")
    in_force = serializers.BooleanField()
    given = MedicineGivenSerializer(allow_null=True)

    class Meta:
        model = MedicineRequest
        fields = [
            *REQUEST_FIELDS,
            "student",
            "student_name",
            "guardian_name",
            "in_force",
            "given",
        ]


class ChildDayLogSerializer(serializers.Serializer):
    """A day the School wrote something of: `log` null until the class's day is sent."""

    on = serializers.DateField()
    log = ShownLogSerializer(allow_null=True)
    health_notes = HealthNoteSerializer(many=True)


class ChildMonthSerializer(serializers.Serializer):
    month = serializers.CharField()  # YYYY-MM
    days = ChildDayLogSerializer(many=True)


class ChildMedicineSerializer(serializers.ModelSerializer):
    """A request for the child, without which Guardian sent it, and each time it was given."""

    given = MedicineGivenSerializer(source="medicinegiven_set", many=True, read_only=True)

    class Meta:
        model = MedicineRequest
        fields = [*REQUEST_FIELDS, "given"]
        read_only_fields = ["status"]


class MedicineRefusedSerializer(serializers.Serializer):
    """A field error of the body, or `constraint`: `medicinerequest_` and `from_today`,
    `to_on_after_from_on`, `at_most_14_days`, `student_in_class`, `preschool_class`,
    `inside_school_year`, `guardian_is_linked`, `not_sent_twice`."""

    constraint = serializers.ListField(child=serializers.CharField(), required=False)
