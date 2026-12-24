from drf_spectacular.utils import extend_schema_field
from rest_framework import serializers

from .schema import InvalidDocument, image_ids, plain_text, validate


@extend_schema_field({"type": "object", "additionalProperties": True})
class DocumentField(serializers.JSONField):
    """A document of `content.schema` in one of its profiles, refused with the reason's code; an
    empty one is `required`."""

    def __init__(self, profile="question", **kwargs):
        self.profile = profile
        super().__init__(**kwargs)

    def to_internal_value(self, data):
        try:
            document = validate(data, self.profile)
        except InvalidDocument as error:
            raise serializers.ValidationError(error.code) from error
        if not plain_text(document) and not image_ids(document):
            raise serializers.ValidationError("required")
        return document


class ImageUploadSerializer(serializers.Serializer):
    """`POST images/` (multipart). The type is judged by the first bytes, the size by the request's
    length before it is read."""

    file = serializers.FileField(
        error_messages={
            "required": "required",
            "null": "required",
            "invalid": "required",
            "empty": "unsupported_type",
        }
    )


class ImageSerializer(serializers.Serializer):
    """An uploaded image: `id` goes into an `image` node; the size is the upright picture's."""

    id = serializers.IntegerField()
    width = serializers.IntegerField()
    height = serializers.IntegerField()


class ImageRefusedSerializer(serializers.Serializer):
    """The 400 of an upload: `required`, `too_large` (5 MB), `too_many_pixels` (20 megapixels) or
    `unsupported_type` (not a whole PNG, JPEG or WebP)."""

    file = serializers.ListField(child=serializers.CharField())
