from drf_spectacular.utils import extend_schema_field
from rest_framework import serializers

from schools.imports import same_name
from schools.models import Level, SchoolClass, Subject, Term
from schools.serializers import SetupSerializer

from .models import (
    CarriedResult,
    ConductLevel,
    Gradebook,
    GradebookColumn,
    GradebookStep,
    RatingScheme,
    ScoreEntry,
    SemesterLockStep,
    SemesterSubjectState,
    TraitRating,
)

MAX_CELLS_PER_SAVE = 2000
MAX_DOCUMENT_BYTES = 10 * 1024 * 1024
# Choice sets with a name of their own in the API's schema (`ENUM_NAME_OVERRIDES`).
FORMS = ["primary", "secondary"]
ACHIEVEMENT_LEVELS = ["well_done", "done", "not_done"]
RESULT_CAUSES = [
    "not_approved",
    "not_opened",
    "no_load",
    "missing",
    "split",
    "unavailable",
    "one_semester",
]
PROMOTION_RESULTS = ["promoted", "completed", "pending", "unavailable"]
AWARDS = ["excellent", "good", "unavailable"]


class OpenGradebookSerializer(serializers.Serializer):
    """`POST gradebooks/`: which gradebook to open (or find)."""

    term = serializers.PrimaryKeyRelatedField(queryset=Term.objects.all())
    subject = serializers.PrimaryKeyRelatedField(queryset=Subject.objects.all())
    school_class = serializers.PrimaryKeyRelatedField(queryset=SchoolClass.objects.all())


@extend_schema_field({"type": "number", "nullable": True})
class ScoreValueField(serializers.JSONField):
    """Any JSON value is taken as sent: a cell's value is judged cell by cell (`wrong_form`,
    `too_many_decimals`, `out_of_range`), never by a field error that fails the whole save."""


class CellInputSerializer(serializers.Serializer):
    """One cell to save: a scored subject's `value`, a comment-only subject's `result`, at Primary
    a test's `value` or a level's `result`, neither to clear it. `expected` is the id of the cell's
    current entry as the client last saw it (null for an empty cell)."""

    column = serializers.IntegerField()
    student = serializers.IntegerField()
    value = ScoreValueField(required=False, allow_null=True, default=None)
    result = serializers.ChoiceField(
        choices=ScoreEntry.Result.choices, required=False, allow_null=True, default=None
    )
    expected = serializers.IntegerField(allow_null=True)


class SaveCellsSerializer(serializers.Serializer):
    cells = CellInputSerializer(many=True, allow_empty=False, max_length=MAX_CELLS_PER_SAVE)

    def validate(self, attrs):
        keys = [(cell["column"], cell["student"]) for cell in attrs["cells"]]
        if len(set(keys)) != len(keys):
            raise serializers.ValidationError({"request": ["duplicate_cell"]})
        return attrs


class SavedCellSerializer(serializers.Serializer):
    column = serializers.IntegerField()
    student = serializers.IntegerField()
    entry = serializers.IntegerField(allow_null=True)


class SavedCellsSerializer(serializers.Serializer):
    cells = SavedCellSerializer(many=True)


class CurrentEntrySerializer(serializers.Serializer):
    """A cell's current entry, shown beside a conflicting save."""

    entry = serializers.IntegerField()
    value = serializers.DecimalField(
        max_digits=3, decimal_places=1, allow_null=True, coerce_to_string=False
    )
    result = serializers.ChoiceField(choices=ScoreEntry.Result.choices, allow_null=True)
    entered_by_name = serializers.CharField()
    entered_at = serializers.DateTimeField()


class CellErrorSerializer(serializers.Serializer):
    column = serializers.IntegerField()
    student = serializers.IntegerField()
    code = serializers.ChoiceField(
        choices=[
            "conflict",
            "out_of_range",
            "too_many_decimals",
            "wrong_form",
            "not_enrolled",
            "not_a_level",
            "not_a_test_score",
        ]
    )
    current = CurrentEntrySerializer(allow_null=True)


class SaveRefusedSerializer(serializers.Serializer):
    """The 400 of a save, by what refused it: `cells` (each failing cell, nothing saved), `request`
    (`unknown_column`, `duplicate_cell`), `gradebook` (`not_draft`, `semester_locked`) or
    `constraint` (a rule only the database holds). A malformed body is DRF's own field errors under
    `cells`."""

    cells = CellErrorSerializer(many=True, required=False)
    request = serializers.ListField(child=serializers.CharField(), required=False)
    gradebook = serializers.ListField(child=serializers.CharField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)


class GradebookSerializer(serializers.ModelSerializer):
    """A gradebook in a list."""

    term_name = serializers.CharField(source="term.name")
    subject_name = serializers.CharField(source="subject.name")
    assessment = serializers.ChoiceField(
        choices=Subject.Assessment.choices, source="subject.assessment", read_only=True
    )
    class_name = serializers.CharField(source="school_class.name")

    class Meta:
        model = Gradebook
        fields = [
            "id",
            "school_year",
            "term",
            "term_name",
            "subject",
            "subject_name",
            "assessment",
            "school_class",
            "class_name",
            "status",
            "opened_at",
        ]
        read_only_fields = fields


class ReviewItemSerializer(GradebookSerializer):
    """A gradebook in the reviewer's queue (`?to_review=1`) with its latest submit. The plain list
    leaves both fields out."""

    submitted_by_name = serializers.CharField(required=False)
    submitted_at = serializers.DateTimeField(required=False)

    class Meta(GradebookSerializer.Meta):
        fields = [*GradebookSerializer.Meta.fields, "submitted_by_name", "submitted_at"]
        read_only_fields = fields


class ColumnSerializer(serializers.ModelSerializer):
    class Meta:
        model = GradebookColumn
        fields = ["id", "kind", "index", "released_at"]
        read_only_fields = fields


class CellSerializer(serializers.Serializer):
    """A cell with a current entry (an empty cell has none). A cleared cell has an entry with
    neither value nor result."""

    column = serializers.IntegerField()
    entry = serializers.IntegerField()
    value = serializers.DecimalField(
        max_digits=3, decimal_places=1, allow_null=True, coerce_to_string=False
    )
    result = serializers.ChoiceField(choices=ScoreEntry.Result.choices, allow_null=True)
    changed_after_release = serializers.BooleanField()


class CarriedSerializer(serializers.Serializer):
    """The current carried result of one kind and index (a cleared one is left out)."""

    kind = serializers.ChoiceField(choices=CarriedResult.Kind.choices)
    index = serializers.IntegerField()
    value = serializers.DecimalField(
        max_digits=3, decimal_places=1, allow_null=True, coerce_to_string=False
    )
    result = serializers.ChoiceField(choices=ScoreEntry.Result.choices, allow_null=True)


class ArrivalSerializer(serializers.Serializer):
    """A student who arrived during the term: the day, and, once recorded, the source School and
    the transfer document's name (null before)."""

    arrived_on = serializers.DateField()
    source_school = serializers.CharField(allow_null=True)
    document_name = serializers.CharField(allow_null=True)
    recorded_at = serializers.DateTimeField(allow_null=True)


class MissingColumnSerializer(serializers.Serializer):
    kind = serializers.ChoiceField(choices=GradebookColumn.Kind.choices)
    index = serializers.IntegerField()


AVERAGE_STATES = ["final", "provisional", "missing", "left", "split", "unavailable"]


class AverageSerializer(serializers.Serializer):
    """A semester or year average (`grades/averages.py`, never stored): `value` for a scored
    subject, `result` for a comment-only one, each only when `state` is `final` or
    `provisional`; `missing` lists the empty columns; `carried` says a carried result was used;
    `reason` explains `unavailable` (`rules`, `terms`) or a year's `no_previous_average`."""

    value = serializers.DecimalField(
        max_digits=3, decimal_places=1, allow_null=True, coerce_to_string=False
    )
    result = serializers.ChoiceField(choices=ScoreEntry.Result.choices, allow_null=True)
    state = serializers.ChoiceField(choices=AVERAGE_STATES)
    missing = MissingColumnSerializer(many=True)
    carried = serializers.BooleanField()
    reason = serializers.ChoiceField(
        choices=["rules", "terms", "no_previous_average"], allow_null=True
    )


class RowAveragesSerializer(serializers.Serializer):
    """`year` is null outside a semester 2 gradebook; a Primary row has no averages at all."""

    semester = AverageSerializer()
    year = AverageSerializer(allow_null=True)


class StudentCommentSerializer(serializers.Serializer):
    """A student's current comment in a Primary gradebook; a blank `text` is a cleared one."""

    id = serializers.IntegerField()
    text = serializers.CharField(allow_blank=True)
    by_name = serializers.CharField()
    at = serializers.DateTimeField()


class RowSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    name = serializers.CharField()
    in_class = serializers.BooleanField()
    left_on = serializers.DateField(allow_null=True)
    can_carry = serializers.BooleanField()
    arrival = ArrivalSerializer(allow_null=True)
    carried = CarriedSerializer(many=True)
    cells = CellSerializer(many=True)
    averages = RowAveragesSerializer(allow_null=True)
    comment = StudentCommentSerializer(allow_null=True)


class StepSerializer(serializers.Serializer):
    """A step of the workflow, oldest first in the detail. `comment` is a return's comment or a
    reopen's reason (blank for the other steps)."""

    action = serializers.ChoiceField(choices=GradebookStep.Action.choices)
    by_name = serializers.CharField()
    at = serializers.DateTimeField()
    comment = serializers.CharField(allow_blank=True)


class GradebookDetailSerializer(GradebookSerializer):
    """The grid: header, `form` (whose rules it follows), columns, and a row per student enrolled in
    the class during the term; the workflow's `steps`, the `return_comment` of a draft whose latest
    step is a return, `can`, the steps this member may take now, and `semester_locked`, whether a
    semester lock closes this term for the class (no reopen)."""

    form = serializers.ChoiceField(choices=FORMS, source="profile_version.form", read_only=True)
    profile_source = serializers.CharField()
    can_enter = serializers.BooleanField()
    steps = StepSerializer(many=True)
    return_comment = serializers.CharField(allow_null=True)
    can = serializers.ListField(child=serializers.ChoiceField(choices=GradebookStep.Action.choices))
    semester_locked = serializers.BooleanField()
    columns = ColumnSerializer(many=True)
    students = RowSerializer(many=True)

    class Meta(GradebookSerializer.Meta):
        fields = [
            *GradebookSerializer.Meta.fields,
            "form",
            "profile_source",
            "can_enter",
            "steps",
            "return_comment",
            "can",
            "semester_locked",
            "columns",
            "students",
        ]
        read_only_fields = fields


MAX_COMMENTS_PER_SAVE = 200


class CommentInputSerializer(serializers.Serializer):
    """One comment to save; blank clears it. `expected` is the id of the student's current comment
    as the client last saw it (null without one)."""

    student = serializers.IntegerField()
    text = serializers.CharField(max_length=1000, allow_blank=True)
    expected = serializers.IntegerField(allow_null=True)


class SaveCommentsSerializer(serializers.Serializer):
    """`PUT gradebooks/{id}/comments/`."""

    comments = CommentInputSerializer(
        many=True, allow_empty=False, max_length=MAX_COMMENTS_PER_SAVE
    )

    def validate(self, attrs):
        students = [row["student"] for row in attrs["comments"]]
        if len(set(students)) != len(students):
            raise serializers.ValidationError({"comments": ["duplicate"]})
        return attrs


class CommentErrorSerializer(serializers.Serializer):
    student = serializers.IntegerField()
    code = serializers.ChoiceField(choices=["changed_meanwhile", "not_enrolled"])


class CommentsRefusedSerializer(serializers.Serializer):
    """The 400 of a save of comments: `comments` (each failing row, nothing saved; or
    `duplicate`), `gradebook` (`not_primary`, `not_draft`, `semester_locked`), a field error of the
    body, or `constraint`."""

    comments = CommentErrorSerializer(many=True, required=False)
    gradebook = serializers.ListField(child=serializers.CharField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)


class StudentNameSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    name = serializers.CharField()


class ReleaseRefusedSerializer(serializers.Serializer):
    """The 400 of a release: `column` (`incomplete`, with the enrolled `students` the column still
    lacks a score for, or `already_released`), `gradebook` (`not_draft`, `semester_locked`) or
    `constraint`."""

    column = serializers.ListField(child=serializers.CharField(), required=False)
    students = StudentNameSerializer(many=True, required=False)
    gradebook = serializers.ListField(child=serializers.CharField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)


def required_text(max_length=500):
    """A comment or reason: absent, null or blank answers `required`."""
    return serializers.CharField(
        max_length=max_length,
        error_messages={
            "required": "required",
            "null": "required",
            "blank": "required",
            "max_length": "too_long",
        },
    )


class ReturnSerializer(serializers.Serializer):
    """`POST gradebooks/{id}/return/`."""

    comment = required_text()


class ReopenSerializer(serializers.Serializer):
    """`POST gradebooks/{id}/reopen/`: the reason is kept as the step's comment."""

    reason = required_text()


class EmptyCellSerializer(serializers.Serializer):
    column = serializers.IntegerField()
    student = serializers.IntegerField()
    code = serializers.ChoiceField(choices=["incomplete"])


class StepRefusedSerializer(serializers.Serializer):
    """The 400 of a step: `status` (`wrong_state`, `own_submission`, `semester_locked`), `cells`
    (submit or approve: each empty cell of a student still in the class), `comment` / `reason`
    (`required`, `too_long`), `constraint` (a rule only the database holds)."""

    status = serializers.ListField(child=serializers.CharField(), required=False)
    cells = EmptyCellSerializer(many=True, required=False)
    comment = serializers.ListField(child=serializers.CharField(), required=False)
    reason = serializers.ListField(child=serializers.CharField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)


class OpenRefusedSerializer(serializers.Serializer):
    """The 400 of opening a gradebook: `gradebook` (`no_profile_version`, `no_subject_load`,
    `no_primary_code`, `semester_locked`), `term` (`not_in_class_year`), `school_class`
    (`not_secondary`: a Preschool class), `constraint`, or a field error of the body."""

    term = serializers.ListField(child=serializers.CharField(), required=False)
    subject = serializers.ListField(child=serializers.CharField(), required=False)
    school_class = serializers.ListField(child=serializers.CharField(), required=False)
    gradebook = serializers.ListField(child=serializers.CharField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)


class HistoryEntrySerializer(serializers.Serializer):
    id = serializers.IntegerField()
    value = serializers.DecimalField(
        max_digits=3, decimal_places=1, allow_null=True, coerce_to_string=False
    )
    result = serializers.ChoiceField(choices=ScoreEntry.Result.choices, allow_null=True)
    entered_by_name = serializers.CharField()
    entered_at = serializers.DateTimeField()


class MyTermSerializer(serializers.Serializer):
    term = serializers.IntegerField()
    term_name = serializers.CharField()
    gradebook = serializers.IntegerField(allow_null=True)
    status = serializers.ChoiceField(choices=Gradebook.Status.choices, allow_null=True)
    returned = serializers.BooleanField()  # the latest step is a return (a comment to answer)


class MyPairSerializer(serializers.Serializer):
    subject = serializers.IntegerField()
    subject_name = serializers.CharField()
    school_class = serializers.IntegerField()
    class_name = serializers.CharField()
    terms = MyTermSerializer(many=True)


class TransferInputSerializer(serializers.Serializer):
    """`POST gradebooks/{id}/students/{student}/transfer/` (multipart). The file's type is judged by
    its first bytes in the view, its size by the request's length before it is read."""

    source_school = serializers.CharField(
        max_length=200,
        error_messages={
            "required": "required",
            "null": "required",
            "blank": "required",
            "max_length": "too_long",
        },
    )
    document = serializers.FileField(
        error_messages={"required": "required", "null": "required", "empty": "required"}
    )


class CarriedInputSerializer(serializers.Serializer):
    """One carried result to save, with what a cell of its kind takes; neither `value` nor `result`
    clears it."""

    kind = serializers.ChoiceField(choices=CarriedResult.Kind.choices)
    index = serializers.IntegerField(min_value=1)
    value = ScoreValueField(required=False, allow_null=True, default=None)
    result = serializers.ChoiceField(
        choices=ScoreEntry.Result.choices, required=False, allow_null=True, default=None
    )


class SaveCarriedSerializer(serializers.Serializer):
    results = CarriedInputSerializer(many=True, allow_empty=False, max_length=100)

    def validate(self, attrs):
        keys = [(r["kind"], r["index"]) for r in attrs["results"]]
        if len(set(keys)) != len(keys):
            raise serializers.ValidationError({"results": ["duplicate"]})
        return attrs


class CarriedErrorSerializer(serializers.Serializer):
    kind = serializers.ChoiceField(choices=CarriedResult.Kind.choices)
    index = serializers.IntegerField()
    code = serializers.ChoiceField(
        choices=[
            "out_of_range",
            "too_many_decimals",
            "wrong_form",
            "not_a_level",
            "not_a_test_score",
            "unknown_column",
        ]
    )


class TransferRefusedSerializer(serializers.Serializer):
    """The 400 of `transfer/` and `carried/`: `student` (`not_arrived`), `source_school`,
    `document` (`required`, `too_long`, `too_large`, `unsupported_type`), `results` (each failing
    result, nothing saved; or `duplicate`), `gradebook` (`not_draft`, `semester_locked`) or
    `constraint`."""

    student = serializers.ListField(child=serializers.CharField(), required=False)
    source_school = serializers.ListField(child=serializers.CharField(), required=False)
    document = serializers.ListField(child=serializers.CharField(), required=False)
    results = CarriedErrorSerializer(many=True, required=False)
    gradebook = serializers.ListField(child=serializers.CharField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)


class SemesterTermSerializer(serializers.Serializer):
    """`GET semester-locks/?term=`."""

    term = serializers.PrimaryKeyRelatedField(queryset=Term.objects.all())


class LockSemesterSerializer(SemesterTermSerializer):
    """`POST semester-locks/lock/`: the term and the class."""

    school_class = serializers.PrimaryKeyRelatedField(
        queryset=SchoolClass.objects.select_related("grade__level")
    )


class UnlockSemesterSerializer(LockSemesterSerializer, ReopenSerializer):
    """`POST semester-locks/unlock/`: the reason is kept on the step."""


class SemesterLockStepSerializer(serializers.Serializer):
    """A lock or an unlock, oldest first. `reason` is an unlock's (blank for a lock)."""

    action = serializers.ChoiceField(choices=SemesterLockStep.Action.choices)
    by_name = serializers.CharField()
    at = serializers.DateTimeField()
    reason = serializers.CharField(allow_blank=True)


class SemesterSubjectSerializer(serializers.Serializer):
    """A subject of the class in the term; `draft`, `submitted` and `not_opened` block a lock."""

    subject = serializers.IntegerField()
    subject_name = serializers.CharField()
    gradebook = serializers.IntegerField(allow_null=True)
    state = serializers.ChoiceField(choices=SemesterSubjectState.choices)


class SemesterLockSerializer(serializers.Serializer):
    """A class in a term: `locked` by its own latest step, `closed` by that or a later term's,
    and `can`, the step this member may take from there (no lock of a closed term; not whether
    the gradebooks are ready). `unrated`: how many students of the
    class who can be rated have no conduct rating in the term, or at Primary lack a trait in the
    end-term rating (it does not block a lock)."""

    school_class = serializers.IntegerField()
    class_name = serializers.CharField()
    level_kind = serializers.ChoiceField(choices=Level.Kind.choices)
    locked = serializers.BooleanField()
    closed = serializers.BooleanField()
    steps = SemesterLockStepSerializer(many=True)
    subjects = SemesterSubjectSerializer(many=True)
    can = serializers.ListField(
        child=serializers.ChoiceField(choices=SemesterLockStep.Action.choices)
    )
    unrated = serializers.IntegerField()


class CardElsewhereSerializer(serializers.Serializer):
    """A student whose report card, of the class `card_class`, keeps a term of this class locked."""

    id = serializers.IntegerField()
    name = serializers.CharField()
    card_class = serializers.CharField()


class SemesterRefusedSerializer(serializers.Serializer):
    """The 400 of a lock or an unlock: `subjects` (the blocking ones), `status` (`wrong_state`,
    `no_gradebook`, `earlier_term_open`, `later_term_locked`, `report_cards_live`: a report card
    made from the term is not revoked; `card_in_other_class`: only cards of other classes are, of
    `students`), `reason` (`required`, `too_long`), `term`
    (`not_in_class_year`), `school_class` (`not_secondary`), a field error of the body, or
    `constraint`."""

    subjects = SemesterSubjectSerializer(many=True, required=False)
    students = CardElsewhereSerializer(many=True, required=False)
    status = serializers.ListField(child=serializers.CharField(), required=False)
    reason = serializers.ListField(child=serializers.CharField(), required=False)
    term = serializers.ListField(child=serializers.CharField(), required=False)
    school_class = serializers.ListField(child=serializers.CharField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)


MAX_RATINGS_PER_SAVE = 200
CONDUCT_STATES = ["final", "missing", "unavailable"]
CONDUCT_REASONS = ["no_first", "no_second", "terms", "rules"]
TRAIT_ACTIONS = ["rate"]


class ConductRatingInputSerializer(serializers.Serializer):
    """One rating to save. `expected` is the id of the student's current rating of the term as the
    client last saw it (null without one). With `carried_term` the rating is the previous School's
    for that earlier term, of a student who arrived after it."""

    student = serializers.IntegerField()
    level = serializers.ChoiceField(choices=ConductLevel.choices)
    comment = serializers.CharField(max_length=500, allow_blank=True, default="")
    expected = serializers.IntegerField(allow_null=True)
    carried_term = serializers.IntegerField(required=False)


class SaveConductSerializer(LockSemesterSerializer):
    """`PUT conduct/`."""

    ratings = ConductRatingInputSerializer(
        many=True, allow_empty=False, max_length=MAX_RATINGS_PER_SAVE
    )

    def validate(self, attrs):
        keys = [(r["student"], r.get("carried_term")) for r in attrs["ratings"]]
        if len(set(keys)) != len(keys):
            raise serializers.ValidationError({"ratings": ["duplicate"]})
        return attrs


class ConductSheetQuerySerializer(LockSemesterSerializer):
    """`GET conduct/?school_class=&term=`; without `term`, the current one."""

    term = serializers.PrimaryKeyRelatedField(queryset=Term.objects.all(), required=False)


class ConductHistoryQuerySerializer(LockSemesterSerializer):
    """`GET conduct/history/?term=&school_class=&student=`."""

    student = serializers.IntegerField()


class CurrentRatingSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    level = serializers.ChoiceField(choices=ConductLevel.choices)
    comment = serializers.CharField(allow_blank=True)
    rated_by_name = serializers.CharField()
    rated_at = serializers.DateTimeField()


class ConductHistorySerializer(CurrentRatingSerializer):
    carried = serializers.BooleanField()


class FirstSemesterSerializer(serializers.Serializer):
    """The semester 1 rating (`id` and `level` null without one). `can_carry`: this member may
    enter the previous School's, the student having arrived after that term."""

    id = serializers.IntegerField(allow_null=True)
    level = serializers.ChoiceField(choices=ConductLevel.choices, allow_null=True)
    carried = serializers.BooleanField()
    can_carry = serializers.BooleanField()


class ConductExceptionSerializer(serializers.Serializer):
    level = serializers.ChoiceField(choices=ConductLevel.choices)
    reason = serializers.CharField()
    by_name = serializers.CharField()
    at = serializers.DateTimeField()


class ConductYearSerializer(serializers.Serializer):
    """The year's rating (`grades/conduct.py`, never stored). `reason` explains `missing`
    (`no_first`, `no_second`) and `unavailable` (`terms`, `rules`); `exception` is the one
    that replaced a Chưa đạt year."""

    level = serializers.ChoiceField(choices=ConductLevel.choices, allow_null=True)
    state = serializers.ChoiceField(choices=CONDUCT_STATES)
    reason = serializers.ChoiceField(choices=CONDUCT_REASONS, allow_null=True)
    exception = ConductExceptionSerializer(allow_null=True)


class ConductStudentSerializer(serializers.Serializer):
    """`first_semester` and `year` are null outside the year's last term."""

    id = serializers.IntegerField()
    name = serializers.CharField()
    left_on = serializers.DateField(allow_null=True)
    rateable = serializers.BooleanField()
    rating = CurrentRatingSerializer(allow_null=True)
    first_semester = FirstSemesterSerializer(allow_null=True)
    year = ConductYearSerializer(allow_null=True)


class ConductTermSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    name = serializers.CharField()


class ConductSheetSerializer(serializers.Serializer):
    """A class's conduct in a term: the students enrolled in it during the term, by name.
    `can_rate` and `can_except` are the member's matrix actions, whatever the lock. `terms` are
    those of the class's school year in date order; `term`, the one shown, is null when the year
    has none."""

    class_name = serializers.CharField()
    term = serializers.IntegerField(allow_null=True)
    terms = ConductTermSerializer(many=True)
    locked = serializers.BooleanField()
    can_rate = serializers.BooleanField()
    can_except = serializers.BooleanField()
    last_term = serializers.BooleanField()
    students = ConductStudentSerializer(many=True)


class ConductErrorSerializer(serializers.Serializer):
    student = serializers.IntegerField()
    code = serializers.ChoiceField(choices=["conflict", "not_in_class", "not_arrived"])


class ConductRefusedSerializer(serializers.Serializer):
    """The 400 of a save: `ratings` (each failing row, nothing saved; or `duplicate`), `status`
    (`semester_locked`), `term` (`not_in_class_year`), `school_class` (`not_secondary`), a
    field error of the body, or `constraint`."""

    ratings = ConductErrorSerializer(many=True, required=False)
    status = serializers.ListField(child=serializers.CharField(), required=False)
    term = serializers.ListField(child=serializers.CharField(), required=False)
    school_class = serializers.ListField(child=serializers.CharField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)


class ConductExceptionInputSerializer(serializers.Serializer):
    """`POST conduct/exceptions/`: `fail` undoes a wrong one."""

    school_class = serializers.PrimaryKeyRelatedField(
        queryset=SchoolClass.objects.select_related("grade__level")
    )
    student = serializers.IntegerField()
    level = serializers.ChoiceField(choices=ConductLevel.choices)
    reason = required_text()


class ConductExceptionRefusedSerializer(serializers.Serializer):
    """`student` (`year_not_failed`), `status` (`semester_open`), `reason` (`required`,
    `too_long`), `school_class` (`not_secondary`), a field error of the body, or
    `constraint`."""

    student = serializers.ListField(child=serializers.CharField(), required=False)
    status = serializers.ListField(child=serializers.CharField(), required=False)
    reason = serializers.ListField(child=serializers.CharField(), required=False)
    school_class = serializers.ListField(child=serializers.CharField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)


class ResultCauseSerializer(serializers.Serializer):
    """A subject that keeps a rating open: its gradebook is not approved or not opened, it has a
    teacher but no subject load (`no_load`), the student's average is `missing`, `split` or
    `unavailable`, or it was taught in semester 1 only."""

    subject = serializers.IntegerField()
    subject_name = serializers.CharField()
    cause = serializers.ChoiceField(choices=RESULT_CAUSES)


# A learning rating's states, which a School's own scheme takes over.
LEARNING_STATES = ["final", "insufficient", "left", "unavailable"]
LEARNING_REASONS = ["rules", "terms", "few_scored"]


class LearningRatingSerializer(serializers.Serializer):
    """`level` only when `state` is `final`; `lifted`: raised one step (Art. 9.3). `insufficient`
    has either the subjects at fault in `missing` or `reason` `few_scored` (fewer scored subjects
    than the rules count). `reason` also says why `unavailable`; `left`: not in the class at the
    term's end."""

    state = serializers.ChoiceField(choices=LEARNING_STATES)
    reason = serializers.ChoiceField(choices=LEARNING_REASONS, allow_null=True)
    level = serializers.ChoiceField(choices=ConductLevel.choices, allow_null=True)
    lifted = serializers.BooleanField()
    missing = ResultCauseSerializer(many=True)


class SemesterResultSerializer(serializers.Serializer):
    learning = LearningRatingSerializer()
    conduct = serializers.ChoiceField(choices=ConductLevel.choices, allow_null=True)


class YearConductSerializer(serializers.Serializer):
    """As `ConductYearSerializer`; `excepted`: an exception after summer training gave it (its
    reason stays on the conduct sheet)."""

    level = serializers.ChoiceField(choices=ConductLevel.choices, allow_null=True)
    state = serializers.ChoiceField(choices=CONDUCT_STATES)
    reason = serializers.ChoiceField(choices=CONDUCT_REASONS, allow_null=True)
    excepted = serializers.BooleanField()


class PromotionSerializer(serializers.Serializer):
    """`result` is null until the year's learning and conduct are both final. `pending` ("chờ xét
    lại", never "held back") has every failing reason."""

    result = serializers.ChoiceField(choices=PROMOTION_RESULTS, allow_null=True)
    reasons = serializers.ListField(
        child=serializers.ChoiceField(choices=["learning", "conduct", "absence"])
    )


class YearResultSerializer(serializers.Serializer):
    """`absent_sessions` counts this School's marks only (null when the rules do not say what a
    session is); `award` is null for none, for a year not final and for one with a conduct
    exception."""

    learning = LearningRatingSerializer()
    conduct = YearConductSerializer()
    absent_sessions = serializers.IntegerField(allow_null=True)
    promotion = PromotionSerializer()
    award = serializers.ChoiceField(choices=AWARDS, allow_null=True)


class SubjectAveragesSerializer(serializers.Serializer):
    """Both null without a gradebook; `year` also outside the second of two terms."""

    subject = serializers.IntegerField()
    semester = AverageSerializer(allow_null=True)
    year = AverageSerializer(allow_null=True)


class ResultSchemeSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    name = serializers.CharField()
    period = serializers.ChoiceField(choices=RatingScheme.Period.choices)


class InternalRatingSerializer(serializers.Serializer):
    """One student under one of the School's own schemes: `level` is the name of the level they
    meet, null for none and unless `state` is `final`."""

    scheme = serializers.IntegerField()
    level = serializers.CharField(allow_null=True)
    state = serializers.ChoiceField(choices=LEARNING_STATES)


class StudentResultsSerializer(serializers.Serializer):
    """`year` is null outside the year's last term and for a student not in the class then.
    `arrived_on`: the day of a transfer in; absences before it are not known here. `internal`:
    as `ClassResultsSerializer.schemes`; a year scheme has none when `year` is null."""

    id = serializers.IntegerField()
    name = serializers.CharField()
    left_on = serializers.DateField(allow_null=True)
    arrived_on = serializers.DateField(allow_null=True)
    averages = SubjectAveragesSerializer(many=True)
    semester = SemesterResultSerializer()
    year = YearResultSerializer(allow_null=True)
    internal = InternalRatingSerializer(many=True, required=False)


class ClassResultsSerializer(serializers.Serializer):
    """A class's results in a term: the subjects a rating waits for (those that count, and
    `no_load`), those left out as `not_taught`, and the students enrolled in it during the term,
    by name. Calculated on read (`grades/results_data.py`), never stored. `schemes`: the School's
    active rating schemes of this term (year schemes in the last term only), there only for a
    member with `internal_ratings.view` on the class."""

    locked = serializers.BooleanField()
    is_last_term = serializers.BooleanField()
    subjects = SemesterSubjectSerializer(many=True)
    not_taught = SemesterSubjectSerializer(many=True)
    students = StudentResultsSerializer(many=True)
    schemes = ResultSchemeSerializer(many=True, required=False)


class ThresholdField(serializers.DecimalField):
    """A score a scheme's level asks for: 0 to 10 with one decimal, stored as a JSON number."""

    def __init__(self, **kwargs):
        super().__init__(
            max_digits=3,
            decimal_places=1,
            min_value=0,
            max_value=10,
            coerce_to_string=False,
            **kwargs,
        )

    def to_internal_value(self, data):
        return float(super().to_internal_value(data))

    def to_representation(self, value):
        """A number, as sent: an unchanged `levels` then compares equal (`SetupSerializer`)."""
        return float(super().to_representation(value))


class ScoredAtLeastSerializer(serializers.Serializer):
    subjects = serializers.IntegerField(min_value=1, max_value=30)
    score = ThresholdField()


class RatingLevelSerializer(serializers.Serializer):
    """One level of a scheme; every condition is sent, null for none (the database holds the
    same shape: trigger `ratingscheme_levels_valid`)."""

    name = serializers.CharField(max_length=100)
    every_scored_at_least = ThresholdField(allow_null=True)
    scored_at_least = ScoredAtLeastSerializer(allow_null=True)
    comment_subjects_not_passed_max = serializers.IntegerField(
        min_value=0, max_value=30, allow_null=True
    )
    conduct_min = serializers.ChoiceField(choices=ConductLevel.choices, allow_null=True)

    def validate(self, attrs):
        if all(value is None for key, value in attrs.items() if key != "name"):
            raise serializers.ValidationError("no_condition")
        return attrs


class RatingSchemeSerializer(SetupSerializer):
    """A School's own scheme. Only `is_active` changes: `name`, `period` or `levels` sent with
    another value answers 400 `immutable`."""

    IMMUTABLE = ("name", "period", "levels")

    levels = RatingLevelSerializer(many=True, allow_empty=False, max_length=10)

    class Meta:
        model = RatingScheme
        fields = ["school", "id", "name", "period", "levels", "is_active"]
        validators = []  # the database names a duplicate active name, as every setup rule

    def validate_levels(self, levels):
        names = [same_name(level["name"]) for level in levels]
        repeated = {  # keyed by the level's position, as a level's own errors are
            i: {"name": ["duplicate"]} for i, name in enumerate(names) if name in names[:i]
        }
        if repeated:
            raise serializers.ValidationError(repeated)
        return levels

    def update(self, instance, validated_data):
        """UPDATE of the one column the app role may change (no other is granted)."""
        instance.is_active = validated_data.get("is_active", instance.is_active)
        instance.save(update_fields=["is_active"])
        return instance


class TraitRatingInputSerializer(serializers.Serializer):
    """One rating to save: a student's whole checkpoint. `levels` is {trait code: level}, both of
    the class's profile version, and may be partial. `expected` is the id of the current rating as
    the client last saw it (null without one)."""

    student = serializers.IntegerField()
    expected = serializers.IntegerField(allow_null=True)
    levels = serializers.DictField(child=serializers.CharField())
    qualities_comment = serializers.CharField(max_length=1000, allow_blank=True, default="")
    competencies_comment = serializers.CharField(max_length=1000, allow_blank=True, default="")

    def validate_levels(self, levels):
        """PostgreSQL stores no NUL in a JSON key: only an identifier goes on to the trigger, which
        knows the codes."""
        if not all(code.isidentifier() for code in levels):
            raise serializers.ValidationError("not_a_code")
        return levels


class SaveTraitsSerializer(LockSemesterSerializer):
    """`PUT traits/`."""

    checkpoint = serializers.ChoiceField(choices=TraitRating.Checkpoint.choices)
    ratings = TraitRatingInputSerializer(
        many=True, allow_empty=False, max_length=MAX_RATINGS_PER_SAVE
    )

    def validate_ratings(self, ratings):
        if len({r["student"] for r in ratings}) != len(ratings):
            raise serializers.ValidationError("duplicate")
        return ratings


class TraitSheetQuerySerializer(ConductSheetQuerySerializer):
    """`GET traits/?school_class=&term=&checkpoint=`; without `term`, the current one."""

    checkpoint = serializers.ChoiceField(choices=TraitRating.Checkpoint.choices)


class TraitHistoryQuerySerializer(ConductHistoryQuerySerializer):
    """`GET traits/history/?term=&school_class=&student=&checkpoint=`."""

    checkpoint = serializers.ChoiceField(choices=TraitRating.Checkpoint.choices)


class TraitSerializer(serializers.Serializer):
    code = serializers.CharField()
    group = serializers.CharField()  # `quality`, `general_competency`, `specific_competency`
    name = serializers.CharField()


class TraitLevelSerializer(serializers.Serializer):
    code = serializers.CharField()
    name = serializers.CharField()


class TraitRatingSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    levels = serializers.DictField(child=serializers.CharField())
    qualities_comment = serializers.CharField(allow_blank=True)
    competencies_comment = serializers.CharField(allow_blank=True)
    by_name = serializers.CharField()
    at = serializers.DateTimeField()


class TraitStudentSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    name = serializers.CharField()
    left_on = serializers.DateField(allow_null=True)
    rateable = serializers.BooleanField()
    rating = TraitRatingSerializer(allow_null=True)


class TraitSheetSerializer(serializers.Serializer):
    """A class's qualities and competencies at a checkpoint of a term: the students enrolled in it
    during the term, by name. `traits` and `levels` are what the class's profile version asks.
    `can` is the member's matrix action, whatever the lock. `terms` and `term` are as
    `ConductSheetSerializer`'s."""

    class_name = serializers.CharField()
    term = serializers.IntegerField(allow_null=True)
    terms = ConductTermSerializer(many=True)
    checkpoint = serializers.ChoiceField(choices=TraitRating.Checkpoint.choices)
    traits = TraitSerializer(many=True)
    levels = TraitLevelSerializer(many=True)
    locked = serializers.BooleanField()
    can = serializers.ListField(child=serializers.ChoiceField(choices=TRAIT_ACTIONS))
    students = TraitStudentSerializer(many=True)


class TraitErrorSerializer(serializers.Serializer):
    student = serializers.IntegerField()
    code = serializers.ChoiceField(choices=["changed_meanwhile", "not_in_class"])


class TraitsRefusedSerializer(serializers.Serializer):
    """The 400 of `PUT traits/`: `ratings` (per row, or `duplicate`), `status`
    (`semester_locked`), `school_class` (`not_primary`), `term` (`not_in_class_year`), a field
    error of the body, or `constraint` (`traitrating_levels_known`: a code or level the profile
    does not have)."""

    ratings = TraitErrorSerializer(many=True, required=False)
    status = serializers.ListField(child=serializers.CharField(), required=False)
    school_class = serializers.ListField(child=serializers.CharField(), required=False)
    term = serializers.ListField(child=serializers.CharField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)


class PrimaryCauseSerializer(serializers.Serializer):
    """A subject that keeps a Primary student's annual rating open: its gradebook is not approved
    or not opened, it has a teacher but no subject load (`no_load`), or the student has no
    end-of-year level or test score in it."""

    subject = serializers.IntegerField()
    subject_name = serializers.CharField()
    cause = serializers.ChoiceField(
        choices=["not_approved", "not_opened", "no_load", "no_level", "no_test"]
    )


class PrimaryYearSerializer(serializers.Serializer):
    """The annual rating (Circular 27/2020 Art. 9.2.a), only when `state` is `final`.
    `insufficient` has the subjects at fault in `missing` and the codes of the traits not rated in
    `missing_traits`, or `reason`: no subject counts, or none that does has a test. `reason` also
    says why `unavailable`. `completion` and `award` are null until the rating is final. `award_id`
    is the current entry of the award that is entered, whether it is shown or not; `can_award`: this
    member may enter it now. `absent_sessions` counts this School's marks and decides nothing."""

    rating = serializers.ChoiceField(
        choices=["excellent", "well_done", "done", "not_done"], allow_null=True
    )
    state = serializers.ChoiceField(choices=["final", "insufficient", "unavailable"])
    reason = serializers.ChoiceField(
        choices=["rules", "terms", "no_subject", "no_tested_subject"], allow_null=True
    )
    missing = PrimaryCauseSerializer(many=True)
    missing_traits = serializers.ListField(child=serializers.CharField())
    completion = serializers.ChoiceField(choices=PROMOTION_RESULTS, allow_null=True)
    award = serializers.ChoiceField(
        choices=["excellent", "outstanding", "unavailable"], allow_null=True
    )
    award_id = serializers.IntegerField(allow_null=True)
    can_award = serializers.BooleanField()
    absent_sessions = serializers.IntegerField()


class PrimarySubjectSerializer(serializers.Serializer):
    """A student's Achievement Levels and test scores in a subject at the term's two Checkpoints:
    null for an empty one, and for a test the subject does not have."""

    subject = serializers.IntegerField()
    mid_level = serializers.ChoiceField(choices=ACHIEVEMENT_LEVELS, allow_null=True)
    mid_test = serializers.IntegerField(allow_null=True)
    end_level = serializers.ChoiceField(choices=ACHIEVEMENT_LEVELS, allow_null=True)
    end_test = serializers.IntegerField(allow_null=True)


class TraitLevelsSerializer(serializers.Serializer):
    """{trait code: level} at each Checkpoint of the term, null when nothing was rated."""

    mid_term = serializers.DictField(child=serializers.CharField(), allow_null=True)
    end_term = serializers.DictField(child=serializers.CharField(), allow_null=True)


class PrimaryStudentResultsSerializer(serializers.Serializer):
    """`year` is null outside the year's last term and for a student not in the class then."""

    id = serializers.IntegerField()
    name = serializers.CharField()
    left_on = serializers.DateField(allow_null=True)
    subjects = PrimarySubjectSerializer(many=True)
    traits = TraitLevelsSerializer()
    year = PrimaryYearSerializer(allow_null=True)


class PrimaryAwardInputSerializer(serializers.Serializer):
    """`PUT class-results/award/`: give the award that is entered, or take it back. `expected` is
    the student's `award_id` as the client last saw it (null without one)."""

    school_class = serializers.PrimaryKeyRelatedField(
        queryset=SchoolClass.objects.select_related("grade__level")
    )
    student = serializers.IntegerField()
    given = serializers.BooleanField()
    expected = serializers.IntegerField(allow_null=True)


class PrimaryAwardRefusedSerializer(serializers.Serializer):
    """The 400 of `PUT class-results/award/`: `student` (`not_in_class`, `not_well_done`: the
    annual rating does not earn it now; `changed_meanwhile`), `status` (`semester_open`: the last
    term is not locked), `school_class` (`not_primary`), a field error of the body, or `constraint`
    (`primaryaward_report_card_open`: the student has a report card that is not revoked)."""

    student = serializers.ListField(child=serializers.CharField(), required=False)
    status = serializers.ListField(child=serializers.CharField(), required=False)
    school_class = serializers.ListField(child=serializers.CharField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)


class PrimaryClassResultsSerializer(serializers.Serializer):
    """A Primary class's results in a term, told from a secondary class's by `form`: the subjects a
    rating waits for, those left out as `not_taught`, the qualities and competencies asked, and the
    students enrolled in it during the term, by name. Calculated on read
    (`grades/primary_results.py`), never stored."""

    form = serializers.ChoiceField(choices=["primary"])
    locked = serializers.BooleanField()
    is_last_term = serializers.BooleanField()
    subjects = SemesterSubjectSerializer(many=True)
    not_taught = SemesterSubjectSerializer(many=True)
    traits = TraitSerializer(many=True)
    students = PrimaryStudentResultsSerializer(many=True)
