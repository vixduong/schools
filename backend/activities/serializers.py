import hashlib
import json

from rest_framework import serializers

from content.schema import MAX_ID
from permissions.actor import Actor
from permissions.engine import can

from .models import Activity, ActivityMark, ActivityPointAdjustment, ActivitySession, Registration

# Names only: no serializer here reaches a contact detail.
CONSENTS = ["not_needed", "missing", "given", "withdrawn"]
CONSENT_OF = {None: "missing", True: "given", False: "withdrawn"}


def sha256(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def consent_of(registration):
    """In words; the view annotates `consent_given` (SQL `registration_consent`)."""
    if not registration.activity.needs_consent:
        return "not_needed"
    return CONSENT_OF[registration.consent_given]


class SessionSerializer(serializers.ModelSerializer):
    id = serializers.IntegerField(required=False)  # sent: that session changes; left out: a new one

    class Meta:
        model = ActivitySession
        fields = ["id", "on", "starts_at", "ends_at"]


class ActivitySerializer(serializers.ModelSerializer):
    """An activity as the staff who run it see it. The counts are of the students who are still in
    its class or Grades. `lead` left out of a new one is who makes it. `revision` stands for all
    that an edit may change."""

    # What `revision` says, beside the sessions.
    EDITED = (
        "school_year",
        "school_class",
        "title",
        "description",
        "place",
        "capacity",
        "grades",
        "needs_consent",
        "consent_text",
        "off_grounds",
        "registers_until",
        "points",
        "sessions_needed",
        "lead",
    )

    class_name = serializers.CharField(source="school_class.name", default=None, read_only=True)
    lead_name = serializers.CharField(source="lead.account.display_name", read_only=True)
    sessions = SessionSerializer(many=True, source="activitysession_set", required=False)
    accepted = serializers.IntegerField(read_only=True)
    waiting = serializers.IntegerField(read_only=True)
    awaiting_consent = serializers.IntegerField(read_only=True)
    can_manage = serializers.SerializerMethodField()
    own_class_only = serializers.SerializerMethodField()
    revision = serializers.SerializerMethodField()

    class Meta:
        model = Activity
        fields = [
            "id",
            "school_year",
            "school_class",
            "class_name",
            "title",
            "description",
            "place",
            "capacity",
            "grades",
            "needs_consent",
            "consent_text",
            "off_grounds",
            "registers_until",
            "points",
            "sessions_needed",
            "lead",
            "lead_name",
            "status",
            "cancel_reason",
            "sessions",
            "accepted",
            "waiting",
            "awaiting_consent",
            "can_manage",
            "own_class_only",
            "revision",
        ]
        read_only_fields = ["status", "cancel_reason"]
        extra_kwargs = {"lead": {"required": False}}

    def validate_grades(self, grades: list[int]) -> list[int]:
        return sorted(set(grades))

    def get_can_manage(self, activity) -> bool:
        request = self.context["request"]
        return can(Actor.of(request), "activity.manage", activity.school_class or request.school)

    def get_own_class_only(self, activity) -> bool:
        """Whether the member is shown only the own class's students of it, not all it counts."""
        return not self.context["view"].sees_all(activity)

    def get_revision(self, activity) -> str:
        says = [getattr(activity, Activity._meta.get_field(name).attname) for name in self.EDITED]
        for session in activity.activitysession_set.all():
            says.append([session.pk, session.on, session.starts_at, session.ends_at])
        return sha256(json.dumps(says, default=str))


class EditActivitySerializer(ActivitySerializer):
    """`PATCH`: what is left out stays. `expected` is the `revision` the editor was opened with.
    `sessions` is the whole list: one that is left out goes, from a draft only."""

    expected = serializers.CharField(write_only=True)

    class Meta(ActivitySerializer.Meta):
        fields = [*ActivitySerializer.Meta.fields, "expected"]


class LeadSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    name = serializers.CharField(source="account.display_name")


class ReasonSerializer(serializers.Serializer):
    """The families read it."""

    reason = serializers.CharField(max_length=500)


class ActivityRefusedSerializer(serializers.Serializer):
    """The 400 of the staff API, beside a field's own error: `expected` (`changed_meanwhile`),
    `status` (`wrong_state`), `sessions` (`unknown`), or `constraint`, the database's rule."""

    expected = serializers.ListField(child=serializers.CharField(), required=False)
    status = serializers.ListField(child=serializers.CharField(), required=False)
    sessions = serializers.ListField(child=serializers.CharField(), required=False)
    reason = serializers.ListField(child=serializers.CharField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)


class RegistrationSerializer(serializers.Serializer):
    """A row of the participants. `class_name` is null and `left` true for a student who is no
    longer in the activity's class or Grades."""

    id = serializers.IntegerField()
    student = serializers.IntegerField(source="student_id")
    student_name = serializers.CharField(source="student.full_name")
    class_name = serializers.CharField(allow_null=True)
    left = serializers.SerializerMethodField()
    status = serializers.ChoiceField(choices=Registration.Status.choices)
    consent = serializers.SerializerMethodField()
    asked_at = serializers.DateTimeField()

    def get_left(self, registration) -> bool:
        return registration.class_name is None

    def get_consent(self, registration) -> serializers.ChoiceField(choices=CONSENTS):
        return consent_of(registration)


# --- attendance and points -----------------------------------------------------------------------


class CurrentMarkSerializer(serializers.Serializer):
    id = serializers.IntegerField()  # what a save sends back as `expected`
    status = serializers.ChoiceField(choices=ActivityMark.Status.choices)


class SessionStudentSerializer(serializers.Serializer):
    """`class_name` is null for a student who has left since. `locked`: the semester is, for their
    class; their mark does not change, and a save may leave them out."""

    id = serializers.IntegerField()
    name = serializers.CharField()
    class_name = serializers.CharField(allow_null=True)
    locked = serializers.BooleanField()
    mark = CurrentMarkSerializer(allow_null=True)


class SessionSheetSerializer(serializers.Serializer):
    """A session and those who had a place in it. `can_take`: it is its day, or up to 14 days
    after, and the activity is not cancelled."""

    activity = serializers.IntegerField()
    title = serializers.CharField()
    session = serializers.IntegerField()
    on = serializers.DateField()
    starts_at = serializers.TimeField()
    ends_at = serializers.TimeField()
    can_take = serializers.BooleanField()
    students = SessionStudentSerializer(many=True)


class SessionMarkInputSerializer(serializers.Serializer):
    """`expected` is the `id` of the mark as the client last saw it (null without one)."""

    student = serializers.IntegerField(max_value=MAX_ID)
    status = serializers.ChoiceField(choices=ActivityMark.Status.choices)
    expected = serializers.IntegerField(allow_null=True)


class SaveSessionSerializer(serializers.Serializer):
    """A mark for every student of the session, but those of a locked semester."""

    marks = SessionMarkInputSerializer(many=True)


class SessionMisfitSerializer(serializers.Serializer):
    missing = serializers.ListField(child=serializers.IntegerField())
    extra = serializers.ListField(child=serializers.IntegerField())


class SessionMarkErrorSerializer(serializers.Serializer):
    student = serializers.IntegerField()
    code = serializers.ChoiceField(choices=["changed_meanwhile", "semester_locked"])


class SessionRefusedSerializer(serializers.Serializer):
    """Nothing was saved: the students who are `missing` or `extra`, the `marks` that cannot
    change, or `constraint` (`activitymark_day_has_come`, `activitymark_open_for_14_days`,
    `activitymark_activity_live`, ...)."""

    students = SessionMisfitSerializer(required=False)
    marks = SessionMarkErrorSerializer(many=True, required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)


class AdjustmentSerializer(serializers.ModelSerializer):
    """`expected`: the points the student has as the client last saw them, so a second click adds
    nothing."""

    student = serializers.IntegerField(source="student_id", max_value=MAX_ID)
    expected = serializers.IntegerField(write_only=True)

    class Meta:
        model = ActivityPointAdjustment
        fields = ["student", "points", "reason", "expected"]


class AdjustedSerializer(serializers.Serializer):
    """What the student has of the activity now."""

    student = serializers.IntegerField()
    sessions_present = serializers.IntegerField()
    points = serializers.IntegerField()


class ParticipantPointsSerializer(AdjustedSerializer):
    """`sessions_needed`: how many give the activity's points; null for all of them."""

    sessions_needed = serializers.IntegerField(allow_null=True)


class AdjustmentRefusedSerializer(serializers.Serializer):
    """`expected` (`changed_meanwhile`) or `constraint`
    (`activitypointadjustment_not_below_0`, `..._took_part`, `..._semester_open`), beside a
    field's own error."""

    expected = serializers.ListField(child=serializers.CharField(), required=False)
    points = serializers.ListField(child=serializers.CharField(), required=False)
    reason = serializers.ListField(child=serializers.CharField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)


class ActivityPointsSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    title = serializers.CharField()
    sessions_present = serializers.IntegerField()
    points = serializers.IntegerField()


class StudentPointsSerializer(serializers.Serializer):
    """`points` is the sum over the `activities` the student took part in."""

    id = serializers.IntegerField()
    name = serializers.CharField()
    points = serializers.IntegerField()
    activities = ActivityPointsSerializer(many=True)


class ClassPointsSerializer(serializers.Serializer):
    """The students the class rates for the term, by name, with what they did in the activities
    that end in it. Data for the teacher: no rating follows from it."""

    school_class = serializers.IntegerField()
    term = serializers.IntegerField()
    students = StudentPointsSerializer(many=True)


# --- the family's side ---------------------------------------------------------------------------


class ChildRegistrationSerializer(serializers.Serializer):
    """`queue_place` counts from 1 and is null when not waiting. `reason` is of a removal.
    `sessions_present` and `points`: what the child has of the activity so far."""

    status = serializers.ChoiceField(choices=Registration.Status.choices)
    reason = serializers.CharField()
    queue_place = serializers.IntegerField(allow_null=True)
    consent = serializers.SerializerMethodField()
    left = serializers.SerializerMethodField()
    sessions_present = serializers.IntegerField()
    points = serializers.IntegerField()

    def get_left(self, registration) -> bool:
        return registration.class_name is None

    def get_consent(self, registration) -> serializers.ChoiceField(choices=CONSENTS):
        return consent_of(registration)


class ChildActivitySerializer(serializers.Serializer):
    """An activity as a family sees it: no name of another person. `consent_text_sha256` is sent
    back with an agreement: what was shown is what is agreed to."""

    id = serializers.IntegerField()
    title = serializers.CharField()
    description = serializers.CharField()
    place = serializers.CharField()
    class_name = serializers.CharField(source="school_class.name", default=None, allow_null=True)
    status = serializers.ChoiceField(choices=Activity.Status.choices)
    cancel_reason = serializers.CharField()
    capacity = serializers.IntegerField(allow_null=True)
    places_left = serializers.SerializerMethodField()
    registers_until = serializers.DateField()
    needs_consent = serializers.BooleanField()
    consent_text = serializers.CharField()
    consent_text_sha256 = serializers.SerializerMethodField()
    sessions = SessionSerializer(many=True, source="activitysession_set")
    registration = ChildRegistrationSerializer(allow_null=True)

    def get_places_left(self, activity) -> int | None:
        """For whoever asks now: a freed place is the queue's."""
        if activity.capacity is None:
            return None
        return max(0, activity.capacity - activity.accepted - activity.waiting)

    def get_consent_text_sha256(self, activity) -> str:
        return sha256(activity.consent_text)


class AgreementSerializer(serializers.Serializer):
    text_sha256 = serializers.CharField()


class RegisterSerializer(serializers.Serializer):
    """`consent`: a Guardian agrees in the same request."""

    consent = AgreementSerializer(required=False)


class ConsentInputSerializer(serializers.Serializer):
    """`text_sha256` is needed to agree, not to take an agreement back."""

    given = serializers.BooleanField()
    text_sha256 = serializers.CharField(required=False)


class RegisterRefusedSerializer(serializers.Serializer):
    """The 400 of the family's side: `status` (`wrong_state`), `text_sha256` (`changed_meanwhile`:
    not the text the activity has), or `constraint` (`registration_deadline`,
    `registration_activity_open`, ...)."""

    status = serializers.ListField(child=serializers.CharField(), required=False)
    text_sha256 = serializers.ListField(child=serializers.CharField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)
