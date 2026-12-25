from rest_framework import serializers

from online_tests.serializers import ROW_ID

from .models import Export


class ExportInputSerializer(serializers.Serializer):
    kind = serializers.ChoiceField(choices=Export.Kind.choices)
    format = serializers.ChoiceField(choices=Export.Format.choices)
    id = serializers.IntegerField(**ROW_ID, help_text="of the lesson, or of the online test")
    version = serializers.IntegerField(
        required=False,
        min_value=1,
        max_value=2**31 - 1,
        help_text="The number of the lesson's version; without it the latest one they may read.",
    )


class ExportSerializer(serializers.ModelSerializer):
    """`error`, when failed: `source_not_found`, `too_long`, `too_large`, `unavailable`,
    `interrupted` or `failed`."""

    kind = serializers.ChoiceField(choices=Export.Kind.choices)
    format = serializers.ChoiceField(choices=Export.Format.choices)
    status = serializers.ChoiceField(choices=Export.Status.choices)

    class Meta:
        model = Export
        fields = ["id", "kind", "format", "status", "error", "asked_at", "expires_at"]
        read_only_fields = fields
