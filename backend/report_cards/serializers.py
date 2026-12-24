from drf_spectacular.utils import PolymorphicProxySerializer, extend_schema_field
from rest_framework import serializers

from grades.models import ConductLevel, ScoreEntry
from grades.serializers import (
    ACHIEVEMENT_LEVELS,
    LearningRatingSerializer,
    PrimaryYearSerializer,
    ReopenSerializer,
    StudentNameSerializer,
    TraitSerializer,
    YearConductSerializer,
    YearResultSerializer,
)
from schools.models import SchoolClass, Student, Subject

from .models import (
    CardEvent,
    CardSignature,
    FileKind,
    ReportCard,
    SignatureStep,
    SignerCredential,
    SigningRequest,
    TransferConsent,
    TransferPackage,
)

CARD_ACTIONS = ["make", "revoke", "download_xml"]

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


class FrozenPrimarySubjectSerializer(serializers.Serializer):
    """The end of the year. `test` is null for a subject without one. `carried`: the level or the
    score is the previous School's. `teachers` as `FrozenSubjectSerializer`'s."""

    subject = serializers.IntegerField()
    subject_name = serializers.CharField()
    teachers = serializers.ListField(child=serializers.CharField())
    level = serializers.ChoiceField(choices=ACHIEVEMENT_LEVELS)
    test = serializers.IntegerField(allow_null=True)
    comment = serializers.CharField(allow_blank=True)
    carried = serializers.BooleanField()


class FrozenTraitSerializer(TraitSerializer):
    """A quality or competency with its name of that time."""

    level = serializers.CharField()


class FrozenPrimaryYearSerializer(PrimaryYearSerializer):
    """Final, so without what says why not, and without who may still change the award."""

    state = reason = missing = missing_traits = award_id = can_award = None


class PrimarySnapshotSerializer(SnapshotSerializer):
    """What a Primary class's card says, told from a secondary one's by `form`: the end of the year
    only."""

    form = serializers.ChoiceField(choices=["primary"])
    subjects = FrozenPrimarySubjectSerializer(many=True)
    traits = FrozenTraitSerializer(many=True)
    qualities_comment = serializers.CharField(allow_blank=True)
    competencies_comment = serializers.CharField(allow_blank=True)
    year = FrozenPrimaryYearSerializer()
    semester_1 = semester_2 = None


def either(name, secondary, primary):
    """The schema of a part of a stored snapshot, of either form."""
    return PolymorphicProxySerializer(name, [secondary, primary], resource_type_field_name=None)


@extend_schema_field(either("AnySnapshot", SnapshotSerializer, PrimarySnapshotSerializer))
class SnapshotField(serializers.JSONField):
    """The stored snapshot as it is, never through the serializer again."""


# --- the API ----------------------------------------------------------------------------------


class AskedClassSerializer(serializers.Serializer):
    school_class = serializers.PrimaryKeyRelatedField(
        queryset=SchoolClass.objects.select_related("grade__level", "school_year")
    )


class MakeCardsSerializer(AskedClassSerializer):
    """`awards_checked`: the students of `undecided_awards` the board was shown. Their cards are
    made although their award is not entered."""

    awards_checked = serializers.ListField(child=serializers.IntegerField(), required=False)


class RevokeCardSerializer(ReopenSerializer):
    """`POST report-cards/{id}/revoke/`: the reason is kept in the card's log."""


class CardSubjectSerializer(serializers.Serializer):
    subject = serializers.IntegerField()
    subject_name = serializers.CharField()
    signed = serializers.BooleanField()


class CardSerializer(serializers.ModelSerializer):
    """A card in a list. `replaces`: the id of the revoked card it corrects. What it still waits
    for: in `signing_subjects` those of `subjects` not signed, later the step `status` names."""

    student_name = serializers.CharField(source="student.full_name")
    subjects = serializers.SerializerMethodField()

    class Meta:
        model = ReportCard
        fields = [
            "id",
            "number",
            "student",
            "student_name",
            "status",
            "made_at",
            "replaces",
            "subjects",
        ]
        read_only_fields = fields

    @extend_schema_field(CardSubjectSerializer(many=True))
    def get_subjects(self, card):
        return [
            {
                "subject": subject["subject"],
                "subject_name": subject["subject_name"],
                "signed": subject["subject"] in card.signed_subjects,
            }
            for subject in card.snapshot.get("subjects", [])
        ]


class CardSignatureSerializer(serializers.ModelSerializer):
    """Who signed which step, and when it was recorded; never the signature itself."""

    subject_name = serializers.CharField(source="subject.name", allow_null=True)

    class Meta:
        model = CardSignature
        fields = ["step", "subject", "subject_name", "signer_name", "signed_at"]
        read_only_fields = fields


class CardEventSerializer(serializers.ModelSerializer):
    by_name = serializers.CharField(source="by.account.display_name")

    class Meta:
        model = CardEvent
        fields = ["id", "kind", "by_name", "at", "reason", "purpose", "recipient", "file_kind"]
        read_only_fields = fields


class CardDetailSerializer(CardSerializer):
    """`events`, oldest first, are there only for a member who manages report cards."""

    snapshot = SnapshotField()
    signatures = CardSignatureSerializer(many=True)
    events = CardEventSerializer(many=True, required=False)

    class Meta(CardSerializer.Meta):
        fields = [*CardSerializer.Meta.fields, "school_class", "snapshot", "signatures", "events"]
        read_only_fields = fields


class ClassCardsSerializer(serializers.Serializer):
    """A class's cards, revoked ones included, by the student's name. `locked`: the year's last
    term is locked for the class. `can`: what this member may do now; `revoke` is for the cards
    not revoked, `download_xml` for the XML files, which others who see the cards are refused."""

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


class PrimaryNotMadeSerializer(serializers.Serializer):
    """A student of a Primary class without a card. `reason`: the `rating` of the year is not final
    (`year` says why), or as `NotMadeSerializer`'s."""

    id = serializers.IntegerField()
    name = serializers.CharField()
    reason = serializers.ChoiceField(
        choices=["rating", "rules", "first_semester_open", "card_in_other_class"]
    )
    card_class = serializers.CharField(required=False)
    year = PrimaryYearSerializer()


class PrimaryMadeCardsSerializer(ClassCardsSerializer):
    """`undecided_awards`: the students who would get a card and whose rating earns an award that is
    entered, but nobody entered it, given or not. While `awards_checked` does not name them all no
    card is made; a card then takes no new award."""

    not_made = PrimaryNotMadeSerializer(many=True)
    undecided_awards = StudentNameSerializer(many=True)


class AskedFilesSerializer(AskedClassSerializer):
    kind = serializers.ChoiceField(choices=FileKind.choices)


class BuildCountsSerializer(serializers.Serializer):
    """The class's issued cards, `built`: those with both files, `failed`: those the last build
    could not give both, 0 while one is queued or running."""

    issued = serializers.IntegerField()
    built = serializers.IntegerField()
    failed = serializers.IntegerField()


class CardRefusedSerializer(serializers.Serializer):
    """The 400 of making or revoking: `status` (`term_running`: the last day of the year's last term
    has not come; `semester_open`: that term is not locked; `wrong_state`: already revoked),
    `school_class` (`not_secondary`), `reason` (`required`, `too_long`), a field error of the body,
    or `constraint`."""

    status = serializers.ListField(child=serializers.CharField(), required=False)
    school_class = serializers.ListField(child=serializers.CharField(), required=False)
    reason = serializers.ListField(child=serializers.CharField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)


# --- signing ----------------------------------------------------------------------------------


@extend_schema_field(
    either("AnySubjectResult", FrozenSubjectSerializer, FrozenPrimarySubjectSerializer)
)
class SubjectResultField(serializers.JSONField):
    """A subject's part of a stored snapshot, as it is."""


@extend_schema_field(either("AnyYearResult", FrozenYearSerializer, FrozenPrimaryYearSerializer))
class YearResultField(serializers.JSONField):
    """The year's part of a stored snapshot, as it is."""


class ShownCardSerializer(serializers.Serializer):
    """A card as the signer was shown it. `sha256` is the hash of what a signature of it in this
    step and subject covers."""

    id = serializers.IntegerField()
    sha256 = serializers.CharField(max_length=64)


class CardToSignSerializer(ShownCardSerializer):
    """What to check before signing: `subject_result`, all a subject teacher signs, in the
    `subject` step; `year_result` in the others, whose signer opens the card for the rest. `id` and
    `sha256` go back in `POST signing-requests/`."""

    student = serializers.IntegerField()
    student_name = serializers.CharField()
    number = serializers.UUIDField()
    subject_result = SubjectResultField(allow_null=True)
    year_result = YearResultField(allow_null=True)


class ToSignSerializer(serializers.Serializer):
    """A class, step and subject this member may sign now. `cards` are those to ask for;
    `waiting` is the id of this member's own signing request that has no answer yet (one of them, if
    they asked for some of the cards at a time), whose cards are not among them."""

    school_class = serializers.IntegerField()
    class_name = serializers.CharField()
    step = serializers.ChoiceField(choices=SignatureStep.choices)
    subject = serializers.IntegerField(allow_null=True)
    subject_name = serializers.CharField(allow_null=True)
    waiting = serializers.IntegerField(allow_null=True)
    cards = CardToSignSerializer(many=True)


class AskToSignSerializer(AskedClassSerializer):
    """`POST signing-requests/`: `cards` as `report-cards/to-sign/` showed them. A card left out is
    not signed and stays to sign. `subject` goes with the `subject` step, and only with it."""

    step = serializers.ChoiceField(choices=SignatureStep.choices)
    subject = serializers.PrimaryKeyRelatedField(
        queryset=Subject.objects.all(), required=False, allow_null=True
    )
    cards = ShownCardSerializer(many=True, allow_empty=False)

    def validate(self, attrs):
        attrs.setdefault("subject", None)
        if (attrs["step"] == SignatureStep.SUBJECT) != (attrs["subject"] is not None):
            code = "not_for_step" if attrs["subject"] else "required"
            raise serializers.ValidationError({"subject": [code]})
        return attrs


class SigningRequestSerializer(serializers.ModelSerializer):
    class Meta:
        model = SigningRequest
        fields = [
            "id",
            "school_class",
            "step",
            "subject",
            "status",
            "created_at",
            "finished_at",
        ]
        read_only_fields = fields


class SignerCredentialSerializer(serializers.ModelSerializer):
    """The account name at the School's signing provider, never a password, PIN or key; null when
    none is entered for `provider`."""

    class Meta:
        model = SignerCredential
        fields = ["provider", "credential_id"]
        read_only_fields = ["provider"]


class CurrentCredentialSerializer(SignerCredentialSerializer):
    credential_id = serializers.CharField(allow_null=True)


class SigningRefusedSerializer(serializers.Serializer):
    """The 400 and 409 of signing: `status` (409 `no_provider`: the School has no signing service;
    `no_credential`: the signer has entered no account name; `already_waiting`: a request over one
    of the cards has no answer yet), `cards` (`changed`: one of them is gone, revoked, already
    signed, in another step or not as it was shown; nothing is asked for), a field error of the
    body, or `constraint` (`signercredential_one_signer_per_account`: another signer, or the School,
    has this account)."""

    status = serializers.ListField(child=serializers.CharField(), required=False)
    school_class = serializers.ListField(child=serializers.CharField(), required=False)
    step = serializers.ListField(child=serializers.CharField(), required=False)
    subject = serializers.ListField(child=serializers.CharField(), required=False)
    cards = serializers.ListField(child=serializers.CharField(), required=False)
    credential_id = serializers.ListField(child=serializers.CharField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)


# --- transfer ---------------------------------------------------------------------------------


class TransferCardSerializer(serializers.Serializer):
    """An issued card of the student. `has_files`: both are built, so it can be packed; `package`:
    the latest one made of it under this consent."""

    id = serializers.IntegerField()
    school_year = serializers.CharField()
    class_name = serializers.CharField()
    has_files = serializers.BooleanField()
    package = serializers.IntegerField(allow_null=True)


class TransferConsentSerializer(serializers.Serializer):
    """A consent in force, for the principal board."""

    id = serializers.IntegerField()
    student = serializers.IntegerField()
    student_name = serializers.CharField()
    to_school = serializers.CharField()
    given_as = serializers.ChoiceField(choices=TransferConsent.GivenAs.choices)
    given_by_name = serializers.CharField()
    given_at = serializers.DateTimeField()
    cards = TransferCardSerializer(many=True)


class TransferPackageSerializer(serializers.ModelSerializer):
    card = serializers.PrimaryKeyRelatedField(queryset=ReportCard.objects.all())
    consent = serializers.PrimaryKeyRelatedField(queryset=TransferConsent.objects.all())

    class Meta:
        model = TransferPackage
        fields = ["id", "card", "consent", "issued_at"]
        read_only_fields = ["issued_at"]


class PackageRefusedSerializer(serializers.Serializer):
    """The 400 of `POST transfer-packages/`: `consent` (`not_in_force`: withdrawn, or its giver may
    no longer give it), `card` (`other_student`, `not_issued`, `no_files`: build them first), a
    field error of the body, or `constraint`."""

    card = serializers.ListField(child=serializers.CharField(), required=False)
    consent = serializers.ListField(child=serializers.CharField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)
