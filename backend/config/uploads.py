from rest_framework import status
from rest_framework.exceptions import ValidationError
from rest_framework.parsers import MultiPartParser

# The multipart envelope adds a little to the file.
ENVELOPE_BYTES = 64 * 1024


class LengthRequired(ValidationError):
    status_code = status.HTTP_411_LENGTH_REQUIRED


class BoundedUploadMixin:
    """A view that takes one file, in the field `upload_field`, of at most `max_upload_bytes`: a
    longer request is refused before anything reads it."""

    parser_classes = [MultiPartParser]
    upload_field: str
    max_upload_bytes: int

    def initial(self, request, *args, **kwargs):
        # Before the sign-in: its CSRF check parses the form, which spools the whole upload to disk.
        length = request.META.get("CONTENT_LENGTH", "")
        if not length.isdecimal():  # no length (chunked): nothing to bound the spool
            raise LengthRequired({self.upload_field: ["required"]})
        if int(length) > self.max_upload_bytes + ENVELOPE_BYTES:
            raise ValidationError({self.upload_field: ["too_large"]})
        super().initial(request, *args, **kwargs)
