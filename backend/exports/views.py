"""Exports (docs/slices/4-slice-4.md): asking for one, how far it is, and its file. Another's, an
expired one and one whose source the member may no longer read are each a 404."""

from django.http import Http404
from django.shortcuts import get_object_or_404
from drf_spectacular.utils import OpenApiResponse, extend_schema
from rest_framework import status
from rest_framework.exceptions import APIException
from rest_framework.response import Response

from accounts.models import Membership
from online_tests.models import KeyCorrection
from online_tests.views import ActorView
from report_cards.file_views import BINARY, attachment

from . import serializers, sources, word
from .models import Export
from .tasks import build_export, end_interrupted

CONTENT_TYPES = {
    Export.Format.PDF: "application/pdf",
    Export.Format.DOCX: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
}
MAX_IN_PROGRESS = 3  # of one member: nobody else waits behind a whole term's lessons


class NoWordExport(APIException):
    """Pandoc is not installed here (README.md)."""

    status_code = status.HTTP_409_CONFLICT
    default_detail = {"status": ["no_word_export"]}


class TooManyExports(APIException):
    """`MAX_IN_PROGRESS` of theirs are not done yet."""

    status_code = status.HTTP_409_CONFLICT
    default_detail = {"status": ["too_many_exports"]}


class KeyCorrected(APIException):
    """The answers in the file may be those from before a correction: a new one can be asked for."""

    status_code = status.HTTP_409_CONFLICT
    default_detail = {"status": ["key_corrected"]}


class ExportsView(ActorView):
    serializer_class = serializers.ExportInputSerializer

    def source(self, asked):
        if asked["kind"] == Export.Kind.LESSON:
            version = sources.lesson_version(self.actor, asked["id"], asked.get("version"))
            found = {"lesson_version": version, "test": None}
        else:
            test = sources.exportable_tests(self.actor).filter(pk=asked["id"]).first()
            found = {"lesson_version": None, "test": test}
        if not any(found.values()):
            raise Http404
        return found

    @extend_schema(
        operation_id="exports_create",
        responses={
            200: OpenApiResponse(serializers.ExportSerializer, "The one already in progress."),
            201: serializers.ExportSerializer,
            409: OpenApiResponse(
                description="`no_word_export`: this server makes no Word files."
                f" `too_many_exports`: {MAX_IN_PROGRESS} of theirs are in progress."
            ),
        },
    )
    def post(self, request):
        asked = self.given(serializers.ExportInputSerializer, request.data)
        same = {
            "asked_by": self.actor.membership,
            "kind": asked["kind"],
            "format": asked["format"],
            **self.source(asked),
        }
        if asked["format"] == Export.Format.DOCX and not word.available():
            raise NoWordExport
        # Two of a member's requests at once: the second sees what the first asked for.
        Membership.objects.select_for_update(no_key=True).get(pk=self.actor.membership.pk)
        mine = Export.objects.filter(asked_by=self.actor.membership)
        end_interrupted(mine)
        waiting = mine.filter(status__in=[Export.Status.QUEUED, Export.Status.BUILDING])
        # A null matches only what is null.
        export = waiting.filter(
            **{k: v for k, v in same.items() if v is not None},
            **{f"{k}__isnull": True for k, v in same.items() if v is None},
        ).first()
        if export is not None:
            return Response(serializers.ExportSerializer(export).data)
        if waiting.count() >= MAX_IN_PROGRESS:
            raise TooManyExports
        export = Export.objects.create(school=request.school, **same)
        export.refresh_from_db()  # the times are the database's
        # Queued with the request's transaction, so no worker is there before the row is.
        build_export.enqueue(school_id=request.school.pk, export_id=export.pk)
        return Response(serializers.ExportSerializer(export).data, status=status.HTTP_201_CREATED)


class ExportView(ActorView):
    serializer_class = serializers.ExportSerializer

    @extend_schema(operation_id="exports_retrieve", responses=serializers.ExportSerializer)
    def get(self, request, pk):
        export = get_object_or_404(sources.exports_of(self.actor), pk=pk)
        return Response(serializers.ExportSerializer(export).data)


class ExportFileView(ActorView):
    serializer_class = None

    @extend_schema(
        operation_id="exports_file",
        responses={
            **BINARY,
            409: OpenApiResponse(
                description="`key_corrected`: a key of the test was corrected since it was built."
            ),
        },
    )
    def get(self, request, pk):
        export = get_object_or_404(
            sources.exports_of(self.actor).select_related("lesson_version"),
            pk=pk,
            status=Export.Status.READY,
        )
        # shortcut: a correction still being saved as the build began has an earlier time than the
        # build and is missed; keep the correction's id on the export if that ever happens.
        corrected = KeyCorrection.objects.filter(item__test=export.test, at__gte=export.started_at)
        if export.kind == Export.Kind.TEST_WITH_ANSWERS and corrected.exists():
            raise KeyCorrected
        try:
            content = export.file.open("rb")
        except (FileNotFoundError, ValueError):  # deleted: it expired as this was asked
            raise Http404 from None
        return attachment(content, export.filename, CONTENT_TYPES[export.format])
