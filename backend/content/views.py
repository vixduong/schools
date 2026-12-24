import hashlib
from uuid import uuid4

from django.core.files.base import ContentFile
from django.http import FileResponse
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.generics import GenericAPIView
from rest_framework.parsers import MultiPartParser
from rest_framework.response import Response

from accounts.permissions import HasMembership
from online_tests.bank import readable_images
from permissions.actor import Actor
from permissions.engine import visible_subjects
from schools.views import database_rules

from . import serializers
from .images import EXTENSIONS, MAX_IMAGE_BYTES, RefusedImage, re_encode
from .models import ContentImage

# The multipart envelope adds a little to the file.
ENVELOPE_BYTES = 64 * 1024


class LengthRequired(ValidationError):
    status_code = status.HTTP_411_LENGTH_REQUIRED


class ImagesView(GenericAPIView):
    """Upload a picture for rich content: whoever writes questions (`question.author`) may."""

    permission_classes = [HasMembership]
    serializer_class = serializers.ImageUploadSerializer
    parser_classes = [MultiPartParser]

    def initial(self, request, *args, **kwargs):
        # Before the sign-in: its CSRF check parses the form, which spools the whole upload to disk.
        length = request.META.get("CONTENT_LENGTH", "")
        if not length.isdigit():  # no length (chunked): nothing to bound the spool
            raise LengthRequired({"file": ["required"]})
        if int(length) > MAX_IMAGE_BYTES + ENVELOPE_BYTES:
            raise ValidationError({"file": ["too_large"]})
        super().initial(request, *args, **kwargs)

    @extend_schema(
        request={"multipart/form-data": serializers.ImageUploadSerializer},
        responses={201: serializers.ImageSerializer, 400: serializers.ImageRefusedSerializer},
    )
    def post(self, request):
        if not visible_subjects(Actor.of(request), "question.author").exists():
            raise PermissionDenied
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        file = body.validated_data["file"]
        if file.size > MAX_IMAGE_BYTES:
            raise ValidationError({"file": ["too_large"]})
        try:
            picture = re_encode(file)
        except RefusedImage as error:
            raise ValidationError({"file": [error.code]}) from error
        image = ContentImage(
            school=request.school,
            content_type=picture.content_type,
            sha256=hashlib.sha256(picture.content).hexdigest(),
            width=picture.width,
            height=picture.height,
            uploaded_by=request.membership,
        )
        name = f"{request.school.pk}/content/{uuid4().hex}.{EXTENSIONS[picture.content_type]}"
        image.file.save(name, ContentFile(picture.content), save=False)
        try:
            with database_rules():
                image.save()
        except ValidationError:
            image.file.delete(save=False)  # no row points at the file
            raise
        return Response(serializers.ImageSerializer(image).data, status=status.HTTP_201_CREATED)


class ImageView(GenericAPIView):
    """An image, to its uploader and to whoever may read content that uses it; for anyone else it
    does not exist."""

    permission_classes = [HasMembership]
    serializer_class = None

    @extend_schema(responses={(200, "image/*"): OpenApiTypes.BINARY})
    def get(self, request, pk):
        image = readable_images(Actor.of(request)).filter(pk=pk).first()
        if image is None:
            raise NotFound
        response = FileResponse(
            image.file.open("rb"),
            filename=f"image-{image.pk}.{EXTENSIONS[image.content_type]}",
            content_type=image.content_type,
        )
        response["X-Content-Type-Options"] = "nosniff"
        response["Content-Security-Policy"] = "sandbox"
        # An image never changes; the session's `Vary: Cookie` keeps the copy to this sign-in.
        response["Cache-Control"] = "private, max-age=3600"
        return response
