from rest_framework import serializers

from grades.models import ConductLevel, GradebookColumn, ScoreEntry
from grades.serializers import AWARDS, FORMS, PROMOTION_RESULTS, TraitSerializer
from preschool.models import DayAttendance
from report_cards.models import TransferConsent
from timetable.models import AttendanceMark, BellPeriod

CHILD_FORMS = ["preschool", *FORMS]

# Names only: no serializer here reaches an Account (no RLS on it), so no email or phone can leak.


class ChildSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    name = serializers.CharField()
    form = serializers.ChoiceField(choices=CHILD_FORMS)  # of today's class, or else the last one
    class_name = serializers.CharField(allow_null=True)  # today's class; null when not enrolled
    left = serializers.BooleanField()


class ChildPeriodSerializer(serializers.Serializer):
    """A period of the child's class on the day, with the child's mark (null when not taken or not
    readable). The mark's note is never returned (free text, Least data)."""

    session = serializers.ChoiceField(choices=BellPeriod.Session.choices)
    number = serializers.IntegerField()
    starts_at = serializers.TimeField()
    ends_at = serializers.TimeField()
    subject_name = serializers.CharField()
    teacher_name = serializers.CharField(allow_null=True)
    room_name = serializers.CharField(allow_null=True)
    status = serializers.ChoiceField(choices=AttendanceMark.Status.choices, allow_null=True)


class ChildDayMarkSerializer(serializers.Serializer):
    """A Preschool child's attendance of the day (nulls when not taken or not readable)."""

    status = serializers.ChoiceField(choices=DayAttendance.Status.choices, allow_null=True)
    arrived_at = serializers.TimeField(allow_null=True)


class ChildDaySerializer(serializers.Serializer):
    on = serializers.DateField()  # the School's day the periods are for
    periods = ChildPeriodSerializer(many=True)
    # Of a child in a Preschool class that day, which has no periods; null for any other.
    day_attendance = ChildDayMarkSerializer(allow_null=True)


class ReleasedCellSerializer(serializers.Serializer):
    """A released column with the child's current entry (value and result null when empty or
    cleared)."""

    kind = serializers.ChoiceField(choices=GradebookColumn.Kind.choices)
    index = serializers.IntegerField()
    value = serializers.DecimalField(
        max_digits=3, decimal_places=1, allow_null=True, coerce_to_string=False
    )
    result = serializers.ChoiceField(choices=ScoreEntry.Result.choices, allow_null=True)
    changed_after_release = serializers.BooleanField()


class ChildGradebookSerializer(serializers.Serializer):
    """In a `primary` one a level column carries `result` and a test column `value`."""

    form = serializers.ChoiceField(choices=FORMS)
    subject_name = serializers.CharField()
    class_name = serializers.CharField()
    columns = ReleasedCellSerializer(many=True)


class ChildScoresSerializer(serializers.Serializer):
    term = serializers.IntegerField(allow_null=True)  # null: no term in force today
    term_name = serializers.CharField(allow_null=True)
    gradebooks = ChildGradebookSerializer(many=True)


class ChildAverageSerializer(serializers.Serializer):
    """A final average: `value` for a scored subject, `result` for a comment-only one."""

    subject_name = serializers.CharField()
    value = serializers.DecimalField(
        max_digits=3, decimal_places=1, allow_null=True, coerce_to_string=False
    )
    result = serializers.ChoiceField(choices=ScoreEntry.Result.choices, allow_null=True)


class ChildSemesterResultSerializer(serializers.Serializer):
    """A null level is one the School is still completing; why is not said. `averages` has the
    final ones only."""

    learning = serializers.ChoiceField(choices=ConductLevel.choices, allow_null=True)
    conduct = serializers.ChoiceField(choices=ConductLevel.choices, allow_null=True)
    conduct_comment = serializers.CharField(allow_blank=True)
    averages = ChildAverageSerializer(many=True)


class ChildYearResultSerializer(serializers.Serializer):
    """As the semester's. `promotion` is null until both ratings are known; `award` is null for
    none too. `absent_sessions` counts this School's marks only."""

    learning = serializers.ChoiceField(choices=ConductLevel.choices, allow_null=True)
    conduct = serializers.ChoiceField(choices=ConductLevel.choices, allow_null=True)
    absent_sessions = serializers.IntegerField(allow_null=True)
    promotion = serializers.ChoiceField(choices=PROMOTION_RESULTS, allow_null=True)
    award = serializers.ChoiceField(choices=AWARDS, allow_null=True)
    averages = ChildAverageSerializer(many=True)


class ChildTermSerializer(serializers.Serializer):
    """`locked`: in the class the child ended the term in."""

    id = serializers.IntegerField()
    name = serializers.CharField()
    locked = serializers.BooleanField()


class ChildResultsSerializer(serializers.Serializer):
    """`semester` and `year` are null while not locked; `year` also outside the last term, and while
    a term of it is open in the class the child was in then. `terms`: those of the child's latest
    school year here, in order."""

    term = serializers.IntegerField(allow_null=True)  # null: that year has no terms yet
    term_name = serializers.CharField(allow_null=True)
    terms = ChildTermSerializer(many=True)
    locked = serializers.BooleanField()
    semester = ChildSemesterResultSerializer(allow_null=True)
    year = ChildYearResultSerializer(allow_null=True)


class ChildSubjectCommentSerializer(serializers.Serializer):
    subject_name = serializers.CharField()
    comment = serializers.CharField()


class ChildTraitSerializer(TraitSerializer):
    level = serializers.CharField()


class ChildCheckpointSerializer(serializers.Serializer):
    """The qualities and competencies rated at a Checkpoint, in the profile's order. One that is
    not rated is left out."""

    levels = ChildTraitSerializer(many=True)
    qualities_comment = serializers.CharField(allow_blank=True)
    competencies_comment = serializers.CharField(allow_blank=True)


class ChildTraitsSerializer(serializers.Serializer):
    """By Checkpoint of the term; null when nothing was rated."""

    mid_term = ChildCheckpointSerializer(allow_null=True)
    end_term = ChildCheckpointSerializer(allow_null=True)


class PrimaryChildSemesterSerializer(serializers.Serializer):
    """`comments`: the subjects that have one."""

    comments = ChildSubjectCommentSerializer(many=True)
    traits = ChildTraitsSerializer()


class PrimaryChildYearSerializer(serializers.Serializer):
    """`rating` and `completion` are null while the School is still completing them; why is not
    said. `award` is null for none too. `absent_sessions` counts this School's marks only."""

    rating = serializers.ChoiceField(
        choices=["excellent", "well_done", "done", "not_done"], allow_null=True
    )
    completion = serializers.ChoiceField(choices=PROMOTION_RESULTS, allow_null=True)
    award = serializers.ChoiceField(
        choices=["excellent", "outstanding", "unavailable"], allow_null=True
    )
    absent_sessions = serializers.IntegerField()


class PrimaryChildResultsSerializer(ChildResultsSerializer):
    """The results of a term the child ended in a Primary class, told from a secondary one's by
    `form`. The rest is as `ChildResultsSerializer` says."""

    form = serializers.ChoiceField(choices=["primary"])
    semester = PrimaryChildSemesterSerializer(allow_null=True)
    year = PrimaryChildYearSerializer(allow_null=True)


class ChildReportCardSerializer(serializers.Serializer):
    """An issued card; `has_file`: its PDF is built."""

    id = serializers.IntegerField()
    school_year = serializers.CharField()
    class_name = serializers.CharField()
    issued_on = serializers.DateField()
    has_file = serializers.BooleanField()


class ChildTransferConsentSerializer(serializers.ModelSerializer):
    """A consent for the child, without who gave it. `in_force`: not withdrawn, and its giver might
    still give it today. Until it is withdrawn no other is given for the same School."""

    in_force = serializers.BooleanField(read_only=True)

    class Meta:
        model = TransferConsent
        fields = ["id", "to_school", "given_as", "given_at", "withdrawn_at", "in_force"]
        read_only_fields = ["given_as", "given_at", "withdrawn_at"]


class ConsentRefusedSerializer(serializers.Serializer):
    """The 400 of consenting: `to_school`, or `constraint` (`transferconsent_one_in_force`: one
    for this School is not withdrawn)."""

    to_school = serializers.ListField(child=serializers.CharField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)
