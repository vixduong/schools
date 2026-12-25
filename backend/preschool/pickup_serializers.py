import re
import unicodedata

from django.utils import timezone
from rest_framework import serializers

from accounts.models import PHONE_PATTERN, normalize_phone
from online_tests.serializers import ROW_ID

from .models import DayAttendance, HandOver


class NameField(serializers.CharField):
    """Kept in one spelling: composed letters, single spaces."""

    def to_internal_value(self, data):
        return " ".join(unicodedata.normalize("NFC", super().to_internal_value(data)).split())


class PhoneField(serializers.CharField):
    """A Vietnamese mobile number, as an Account's: separators and +84 are taken away."""

    def to_internal_value(self, data):
        phone = normalize_phone(super().to_internal_value(data))
        if not re.fullmatch(PHONE_PATTERN, phone):
            raise serializers.ValidationError("invalid_phone")
        return phone


# --- children going home, for the teachers ------------------------------------------------------


class HandOverSerializer(serializers.ModelSerializer):
    """To whom the child was handed, when and by whom. One that `corrects` another takes its
    place. With `was_handed_over` false it says that the other was recorded by mistake, and names
    nobody."""

    kind = serializers.SerializerMethodField()
    name = serializers.SerializerMethodField()
    by_name = serializers.CharField(source="by.account.display_name", read_only=True)

    class Meta:
        model = HandOver
        fields = ["id", "on", "time", "kind", "name", "by_name", "was_handed_over", "corrects"]
        read_only_fields = fields

    def get_kind(self, row) -> str | None:
        """`guardian`, `collector` or `permission`."""
        kinds = ("guardian", "collector", "permission")
        return next((k for k in kinds if getattr(row, f"{k}_id")), None)

    def get_name(self, row) -> str | None:
        if row.guardian_id:
            return row.guardian.account.display_name
        return getattr(row.collector or row.permission, "name", None)


class HandOverInputSerializer(serializers.Serializer):
    """`POST classes/{id}/days/{on}/pickup/`: the child and exactly one of who collects them.
    `corrects` is the hand-over in force of that day, when that was wrong. One recorded by mistake
    is taken back with `was_handed_over` false and nobody named; the real one `corrects` that."""

    student = serializers.IntegerField(**ROW_ID)
    guardian = serializers.IntegerField(allow_null=True, default=None, **ROW_ID)
    collector = serializers.IntegerField(allow_null=True, default=None, **ROW_ID)
    permission = serializers.IntegerField(allow_null=True, default=None, **ROW_ID)
    corrects = serializers.IntegerField(allow_null=True, default=None, **ROW_ID)
    was_handed_over = serializers.BooleanField(default=True)


class HandOverRefusedSerializer(serializers.Serializer):
    """Nothing was recorded: `student` (`not_in_class`), or `constraint`, of which
    `handover_may_collect` says that the one named may not collect this child now."""

    school_class = serializers.ListField(child=serializers.CharField(), required=False)
    on = serializers.ListField(child=serializers.CharField(), required=False)
    student = serializers.ListField(child=serializers.CharField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)


class PickupBarSerializer(serializers.Serializer):
    """Whom the School barred. With a `guardian` (a Membership) the server holds to it; without
    one it is shown and no more. `from_on` may be to come."""

    id = serializers.IntegerField(read_only=True)
    who = serializers.CharField(max_length=300)
    guardian = serializers.IntegerField(
        source="guardian_id", required=False, allow_null=True, default=None, **ROW_ID
    )
    from_on = serializers.DateField()
    has_document = serializers.SerializerMethodField()

    def get_has_document(self, row) -> bool:
        return bool(row.document)


class PickupBarInputSerializer(PickupBarSerializer):
    """`POST students/{id}/pickup-bars/` (multipart). The document is a PDF, a JPEG or a PNG."""

    document = serializers.FileField(
        required=False, write_only=True, error_messages={"empty": "unsupported_type"}
    )


class PickupGuardianSerializer(serializers.Serializer):
    """A Guardian of the child, or a `former` one while the School bars them. `same_name_as_barred`
    is of one who may collect: they are called like somebody barred."""

    id = serializers.IntegerField(source="membership_id")
    name = serializers.CharField(source="membership.account.display_name")
    relation = serializers.CharField()
    phone = serializers.CharField(source="membership.account.phone", allow_null=True)
    may_collect = serializers.BooleanField(source="allowed")  # the School and the link let them
    former = serializers.SerializerMethodField()
    same_name_as_barred = serializers.BooleanField()

    def get_former(self, row) -> bool:
        return row.valid_to is not None and row.valid_to < timezone.localdate()


class PickupCollectorSerializer(serializers.Serializer):
    """Somebody on the child's list. `may_collect` is false before `from_on`, and with
    `ask_the_school`: while the School bars them, by their phone, or who added them.
    `same_name_as_barred` refuses nothing: look twice, a barred person may give another phone."""

    id = serializers.IntegerField()
    name = serializers.CharField()
    relation = serializers.CharField()
    phone = serializers.CharField()
    has_photo = serializers.SerializerMethodField()
    from_on = serializers.DateField()
    may_collect = serializers.SerializerMethodField()
    ask_the_school = serializers.BooleanField()
    same_name_as_barred = serializers.BooleanField()

    def get_has_photo(self, row) -> bool:
        return bool(row.photo)

    def get_may_collect(self, row) -> bool:
        return not row.ask_the_school and row.from_on <= timezone.localdate()


class PickupPermissionSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    name = serializers.CharField()
    phone = serializers.CharField()
    given_by_name = serializers.CharField(source="given_by.account.display_name")
    same_name_as_barred = serializers.BooleanField()


class PickupChildSerializer(serializers.Serializer):
    """A child and, today only, everyone who may collect them; `bars` go above the list. Without a
    `hand_over` the child is still to be collected; `taken_back` is then the row that took back one
    recorded by mistake, which the next hand-over `corrects`."""

    id = serializers.IntegerField()
    name = serializers.CharField()
    status = serializers.ChoiceField(DayAttendance.Status.choices, allow_null=True)
    hand_over = HandOverSerializer(allow_null=True)
    taken_back = HandOverSerializer(allow_null=True)
    bars = PickupBarSerializer(many=True)
    guardians = PickupGuardianSerializer(many=True)
    collectors = PickupCollectorSerializer(many=True)
    permissions = PickupPermissionSerializer(many=True)


class PickupSheetSerializer(serializers.Serializer):
    school_class = serializers.IntegerField()
    class_name = serializers.CharField()
    on = serializers.DateField()
    is_today = serializers.BooleanField()  # on another day nobody's list is sent
    can_record = serializers.BooleanField()  # the member may, and it is today
    children = PickupChildSerializer(many=True)


# --- the child's list, for the family ------------------------------------------------------------


class CollectorSerializer(serializers.Serializer):
    """Somebody on the child's list. `added_by`: `guardian`, `former_guardian` (whose link has
    ended: the person may still collect the child) or `school`. With `ask_the_school` the person
    may not collect the child now, and only the School says why."""

    id = serializers.IntegerField(read_only=True)
    name = NameField(max_length=150)
    relation = serializers.CharField(max_length=50)
    phone = PhoneField()
    has_photo = serializers.SerializerMethodField()
    from_on = serializers.DateField()
    added_by_name = serializers.CharField(source="added_by.account.display_name", read_only=True)
    added_by = serializers.SerializerMethodField()
    ask_the_school = serializers.BooleanField(read_only=True)

    def get_has_photo(self, row) -> bool:
        return bool(row.photo)

    def get_added_by(self, row) -> str:
        if row.by_a_guardian:
            return "guardian"
        return "former_guardian" if row.was_linked else "school"


class CollectorInputSerializer(CollectorSerializer):
    """A new row on the list (multipart). The photo is a PNG, a JPEG or a WebP, judged by its first
    bytes; what is stored is its pixels."""

    photo = serializers.FileField(
        required=False, write_only=True, error_messages={"empty": "unsupported_type"}
    )


class DayPermissionSerializer(serializers.Serializer):
    """Somebody who may collect the child on one day, once. With `ask_the_school` it does not
    count: who gave it may no longer do so, or the School bars who is named."""

    id = serializers.IntegerField(read_only=True)
    on = serializers.DateField()
    name = NameField(max_length=150)
    phone = PhoneField()
    given_by_name = serializers.CharField(source="given_by.account.display_name", read_only=True)
    used = serializers.BooleanField(read_only=True)
    ask_the_school = serializers.BooleanField(read_only=True)


class PickupRefusedSerializer(serializers.Serializer):
    """Nothing was saved: a field's error (`invalid_phone`; of a file `too_large`,
    `too_many_pixels` or `unsupported_type`), or `constraint`."""

    name = serializers.ListField(child=serializers.CharField(), required=False)
    relation = serializers.ListField(child=serializers.CharField(), required=False)
    phone = serializers.ListField(child=serializers.CharField(), required=False)
    on = serializers.ListField(child=serializers.CharField(), required=False)
    from_on = serializers.ListField(child=serializers.CharField(), required=False)
    who = serializers.ListField(child=serializers.CharField(), required=False)
    photo = serializers.ListField(child=serializers.CharField(), required=False)
    document = serializers.ListField(child=serializers.CharField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)
