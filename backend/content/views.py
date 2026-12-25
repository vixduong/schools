import hashlib
from uuid import uuid4

from django.core.files.base import ContentFile as Bytes
from django.http import FileResponse
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.generics import GenericAPIView
from rest_framework.response import Response

from accounts.permissions import HasMembership
from config.uploads import BoundedUploadMixin
from lessons.library import lesson_stored
from online_tests.attempts import taken_stored
from online_tests.bank import readable_stored
from permissions.actor import Actor
from permissions.engine import visible_subjects
from schools.views import database_rules

from . import serializers
from .figures import MAX_FIGURE_BYTES, RefusedFigure, reduce
from .files import MAX_FILE_BYTES, RefusedFile, format_of
from .images import EXTENSIONS, MAX_IMAGE_BYTES, RefusedImage, re_encode
from .models import ContentFigure, ContentFile, ContentImage, Stored


class UploadView(BoundedUploadMixin, GenericAPIView):
    """Upload a file for rich content: whoever writes questions and lessons (`question.author`)
    may. `made` says what of it is stored."""

    permission_classes = [HasMembership]
    serializer_class = serializers.UploadSerializer
    upload_field = "file"

    def made(self, file) -> tuple[Stored, bytes, str]:
        """The row, without what every one has; the bytes; the extension. Or the refusal."""
        raise NotImplementedError

    def store(self, request) -> Stored:
        if not visible_subjects(Actor.of(request), "question.author").exists():
            raise PermissionDenied
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        file = body.validated_data["file"]
        if file.size > self.max_upload_bytes:
            raise ValidationError({"file": ["too_large"]})
        try:
            row, content, extension = self.made(file)
        except (RefusedImage, RefusedFigure, RefusedFile) as error:
            raise ValidationError({"file": [error.code]}) from error
        row.school, row.uploaded_by = request.school, request.membership
        row.sha256 = hashlib.sha256(content).hexdigest()
        name = f"{request.school.pk}/content/{uuid4().hex}.{extension}"
        row.file.save(name, Bytes(content), save=False)
        try:
            with database_rules():
                row.save()
        except ValidationError:
            row.file.delete(save=False)  # no row points at the file
            raise
        return row


class ImagesView(UploadView):
    """Upload a picture for rich content: whoever writes questions and lessons (`question.author`)
    may."""

    serializer_class = serializers.ImageUploadSerializer
    max_upload_bytes = MAX_IMAGE_BYTES

    def made(self, file):
        picture = re_encode(file)
        row = ContentImage(
            content_type=picture.content_type, width=picture.width, height=picture.height
        )
        return row, picture.content, EXTENSIONS[picture.content_type]

    @extend_schema(
        request={"multipart/form-data": serializers.ImageUploadSerializer},
        responses={201: serializers.ImageSerializer, 400: serializers.ImageRefusedSerializer},
    )
    def post(self, request):
        image = self.store(request)
        return Response(serializers.ImageSerializer(image).data, status=status.HTTP_201_CREATED)


class FiguresView(UploadView):
    """Upload the SVG snapshot of a board: what is stored is written anew from an allow-list.
    Whoever writes questions and lessons may."""

    max_upload_bytes = MAX_FIGURE_BYTES

    def made(self, file):
        return ContentFigure(), reduce(file.read()), "svg"

    @extend_schema(
        request={"multipart/form-data": serializers.UploadSerializer},
        responses={201: serializers.FigureSerializer, 400: serializers.FigureRefusedSerializer},
    )
    def post(self, request):
        figure = self.store(request)
        return Response(serializers.FigureSerializer(figure).data, status=status.HTTP_201_CREATED)


class FilesView(UploadView):
    """Upload a molecule, a PDB or SDF file. Whoever writes questions and lessons may."""

    max_upload_bytes = MAX_FILE_BYTES

    def made(self, file):
        content = file.read()
        row = ContentFile(format=format_of(content))
        return row, content, row.format

    @extend_schema(
        request={"multipart/form-data": serializers.UploadSerializer},
        responses={201: serializers.MoleculeSerializer, 400: serializers.MoleculeRefusedSerializer},
    )
    def post(self, request):
        file = self.store(request)
        return Response(serializers.MoleculeSerializer(file).data, status=status.HTTP_201_CREATED)


class StoredView(GenericAPIView):
    """What was uploaded, to its uploader and to whoever may read content that uses it: a student
    while they sit a test that shows it, and in the version of a lesson their class is given. For
    anyone else it does not exist."""

    permission_classes = [HasMembership]
    serializer_class = None
    kind: str  # of `models.STORED`

    def found(self, request, pk):
        actor = Actor.of(request)
        stored = readable_stored(actor, self.kind) | lesson_stored(actor, self.kind)
        row = stored.filter(pk=pk).first() or taken_stored(actor, self.kind, pk)
        if row is None:
            raise NotFound
        return row

    @staticmethod
    def served(row, policy, **options):
        response = FileResponse(row.file.open("rb"), **options)
        response["X-Content-Type-Options"] = "nosniff"
        response["Content-Security-Policy"] = policy
        # It never changes; the session's `Vary: Cookie` keeps the copy to this sign-in.
        response["Cache-Control"] = "private, max-age=3600"
        return response


class ImageView(StoredView):
    """An image, to its uploader and to whoever may read content that uses it: a student while they
    sit a test that shows it, and in the version of a lesson their class is given. For anyone else
    it does not exist."""

    kind = "image"

    @extend_schema(responses={(200, "image/*"): OpenApiTypes.BINARY})
    def get(self, request, pk):
        image = self.found(request, pk)
        name = f"image-{image.pk}.{EXTENSIONS[image.content_type]}"
        return self.served(image, "sandbox", filename=name, content_type=image.content_type)


class FigureView(StoredView):
    """The SVG snapshot of a board, for an `<img>` only; to whom an image is given."""

    kind = "figure"

    @extend_schema(responses={(200, "image/svg+xml"): OpenApiTypes.BINARY})
    def get(self, request, pk):
        figure = self.found(request, pk)
        return self.served(
            figure,
            "default-src 'none'; style-src 'unsafe-inline'; sandbox",
            filename=f"figure-{figure.pk}.svg",
            content_type="image/svg+xml; charset=utf-8",
        )


class FileView(StoredView):
    """The text of a molecule, a PDB or SDF file; to a student only through a lesson."""

    kind = "file"

    @extend_schema(responses={(200, "text/plain"): OpenApiTypes.STR})
    def get(self, request, pk):
        file = self.found(request, pk)
        return self.served(
            file,
            "default-src 'none'; sandbox",
            as_attachment=True,
            filename=f"molecule-{file.pk}.{file.format}",
            content_type="text/plain; charset=us-ascii",
        )
