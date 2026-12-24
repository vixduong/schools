from drf_spectacular.utils import extend_schema_field
from rest_framework import serializers

from .checks import InvalidDocument
from .files import FORMATS
from .schema import plain_text, uses, validate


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
        if not plain_text(document) and not any(uses(document).values()):
            raise serializers.ValidationError("required")
        return document


class UploadSerializer(serializers.Serializer):
    """`POST figures/` and `files/` (multipart). The type is judged by what the file holds, the size
    by the request's length before it is read."""

    file = serializers.FileField(
        error_messages={
            "required": "required",
            "null": "required",
            "invalid": "required",
            "empty": "unsupported_type",
        }
    )


class ImageUploadSerializer(UploadSerializer):
    """`POST images/` (multipart). The type is judged by the first bytes, the size by the request's
    length before it is read."""


class ImageSerializer(serializers.Serializer):
    """An uploaded image: `id` goes into an `image` node; the size is the upright picture's."""

    id = serializers.IntegerField()
    width = serializers.IntegerField()
    height = serializers.IntegerField()


class ImageRefusedSerializer(serializers.Serializer):
    """The 400 of an upload: `required`, `too_large` (5 MB), `too_many_pixels` (20 megapixels) or
    `unsupported_type` (not a whole PNG, JPEG or WebP)."""

    file = serializers.ListField(child=serializers.CharField())


class FigureSerializer(serializers.Serializer):
    """An uploaded SVG, reduced: `id` is the `snapshot` of a `board` node."""

    id = serializers.IntegerField()


class FigureRefusedSerializer(serializers.Serializer):
    """The 400 of an upload: `required`, `too_large` (500 kB, as sent or as reduced),
    `too_complex` (32 levels, 5,000 elements, 50 in a clip), `empty` (nothing listed is drawn) or
    `unsupported_type` (not a whole SVG in UTF-8, or one with a document type)."""

    file = serializers.ListField(child=serializers.CharField())


class MoleculeSerializer(serializers.Serializer):
    """An uploaded molecule: `file` and `format` of a `molecule3d` node."""

    id = serializers.IntegerField()
    format = serializers.ChoiceField(choices=FORMATS)


class MoleculeRefusedSerializer(serializers.Serializer):
    """The 400 of an upload: `required`, `too_large` (1 MB) or `unsupported_type` (not a PDB or
    SDF file in ASCII)."""

    file = serializers.ListField(child=serializers.CharField())
