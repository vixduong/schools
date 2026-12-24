"""The files of report cards (docs/slices/1b-slice-7.md): starting a class's build, how far it
is, and the downloads, each of which is an event in the card's log."""

import io
import zipfile

from django.db.models import Count
from django.http import FileResponse, Http404
from django.shortcuts import get_object_or_404
from django_tasks import TaskResultStatus
from django_tasks_db.models import DBTaskResult
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import status
from rest_framework.exceptions import PermissionDenied
from rest_framework.generics import GenericAPIView
from rest_framework.response import Response

from accounts.permissions import HasMembership
from grades.conduct_views import AskedMixin, asked_class, check_class
from permissions.actor import Actor
from permissions.drf import Can
from permissions.engine import can

from . import serializers
from .models import CardEvent, CardFile, FileKind, ReportCard
from .tasks import build_class_files
from .views import CardMixin, card_class

CONTENT_TYPES = {FileKind.XML: "application/xml", FileKind.PDF: "application/pdf"}
BINARY = {(200, "application/octet-stream"): OpenApiTypes.BINARY}


def build_counts(school_id, klass):
    """The class's issued cards, those with both files, and those the last build could not build:
    none while it is queued or runs. The task's own row is where its result is kept."""
    issued = ReportCard.objects.filter(school_class=klass, status=ReportCard.Status.ISSUED)
    total = issued.count()
    built = issued.annotate(files=Count("cardfile")).filter(files=len(FileKind)).count()
    run = (
        DBTaskResult.objects.filter(
            task_path=build_class_files.module_path,
            args_kwargs__kwargs__school_id=school_id,
            args_kwargs__kwargs__class_id=klass.pk,
        )
        .order_by("-enqueued_at")
        .first()
    )
    failed = 0
    if run and run.status == TaskResultStatus.SUCCESSFUL:
        failed = min(run.return_value["failed"], total - built)
    elif run and run.status == TaskResultStatus.FAILED:  # it stopped before it could count
        failed = total - built
    return {"issued": total, "built": built, "failed": failed}


def check_kind(request, klass, kind):
    """The XML carries the signers' certificates, and a personal one may hold an identity number:
    only who manages report cards takes it."""
    if kind == FileKind.XML and not can(Actor.of(request), "report_card.manage", klass):
        raise PermissionDenied


def attachment(content, filename, content_type):
    """The headers of a transfer document (phase 1a slice 6)."""
    response = FileResponse(
        content, as_attachment=True, filename=filename, content_type=content_type
    )
    response["X-Content-Type-Options"] = "nosniff"
    response["Content-Security-Policy"] = "sandbox"
    response["Cache-Control"] = "no-store"
    return response


def downloaded(request, record):
    CardEvent.objects.create(
        school=request.school,
        card_id=record.card_id,
        kind=CardEvent.Kind.DOWNLOADED,
        file_kind=record.kind,
        by=request.membership,
    )


class BuildFilesView(AskedMixin, GenericAPIView):
    """Counts only, no card, name or file: the School admin, who sees no results, may ask."""

    permission_classes = [HasMembership, Can("report_card.build", asked_class)]
    serializer_class = serializers.BuildCountsSerializer
    query = body = serializers.AskedClassSerializer

    def answer(self, request, klass, status_code=status.HTTP_200_OK):
        data = build_counts(request.school.pk, klass)
        return Response(serializers.BuildCountsSerializer(data).data, status=status_code)

    @extend_schema(
        operation_id="setup_report_cards_build_files_retrieve",
        parameters=[OpenApiParameter("school_class", int, required=True)],
        responses=serializers.BuildCountsSerializer,
    )
    def get(self, request):
        klass = self.asked(request)["school_class"]
        check_class(klass)
        return self.answer(request, klass)

    @extend_schema(
        request=serializers.AskedClassSerializer,
        responses={
            202: serializers.BuildCountsSerializer,
            400: serializers.CardRefusedSerializer,
        },
    )
    def post(self, request):
        klass = self.asked(request)["school_class"]
        check_class(klass)
        # Queued with the request's transaction, so the worker cannot run it before that commits.
        build_class_files.enqueue(
            school_id=request.school.pk, class_id=klass.pk, member_id=request.membership.pk
        )
        return self.answer(request, klass, status.HTTP_202_ACCEPTED)


class CardFileView(CardMixin, GenericAPIView):
    """A card's file, also after the card is revoked. The XML: `report_card.manage` only."""

    permission_classes = [HasMembership, Can("report_card.view", card_class)]
    serializer_class = None

    @extend_schema(responses=BINARY)
    def get(self, request, pk, kind):
        check_kind(request, self.card().school_class, kind)
        record = get_object_or_404(CardFile, card=self.card(), kind=kind)
        content = record.file.open("rb")
        downloaded(request, record)
        return attachment(content, f"{self.card().number}.{kind}", CONTENT_TYPES[record.kind])


class ClassFilesView(AskedMixin, GenericAPIView):
    """A ZIP of the files of the class's issued cards; a revoked card's are downloaded one by
    one, so that no old card goes out with the class's. The XML: `report_card.manage` only."""

    permission_classes = [HasMembership, Can("report_card.view", asked_class)]
    serializer_class = None
    query = serializers.AskedFilesSerializer

    @extend_schema(
        operation_id="setup_report_cards_files_zip",
        parameters=[
            OpenApiParameter("school_class", int, required=True),
            OpenApiParameter("kind", str, required=True, enum=FileKind.values),
        ],
        responses=BINARY,
    )
    def get(self, request):
        asked = self.asked(request)
        klass, kind = asked["school_class"], asked["kind"]
        check_class(klass)
        check_kind(request, klass, kind)
        records = list(
            CardFile.objects.select_related("card")
            .filter(card__school_class=klass, card__status=ReportCard.Status.ISSUED, kind=kind)
            .order_by("card_id")
        )
        if not records:
            raise Http404
        content = io.BytesIO()
        with zipfile.ZipFile(content, "w", zipfile.ZIP_DEFLATED) as archive:
            for record in records:
                with record.file.open("rb") as stored:
                    archive.writestr(f"{record.card.number}.{kind}", stored.read())
                downloaded(request, record)
        content.seek(0)
        return attachment(content, f"report-cards-{klass.pk}-{kind}.zip", "application/zip")
