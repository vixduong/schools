"""Transfer of a report card (docs/slices/1b-slice-8.md): the principal board reads the consents in
force and hands an issued card's files over as one ZIP. Consenting and withdrawing are the
family's, in the portal. The database holds the same rules (migration 0009)."""

import hashlib
import io
import logging
import zipfile
from datetime import timedelta
from uuid import uuid4

from django.core.files.base import ContentFile
from django.db.models import Count, Exists, F, OuterRef, Q
from django.http import Http404
from django.shortcuts import get_object_or_404
from django.utils import timezone
from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.exceptions import ValidationError
from rest_framework.generics import GenericAPIView
from rest_framework.response import Response

from accounts.models import Membership
from accounts.permissions import HasMembership
from permissions.actor import Actor
from permissions.drf import Can
from permissions.engine import can
from permissions.matrix import Scope
from schools.models import Enrollment, GuardianLink, Student
from schools.views import database_rules

from . import serializers
from .file_views import BINARY, attachment
from .models import CardEvent, CardFile, FileKind, ReportCard, TransferConsent, TransferPackage

logger = logging.getLogger(__name__)

PURPOSE = "chuyển trường"
SCOPES = {TransferConsent.GivenAs.GUARDIAN: Scope.LINKED, TransferConsent.GivenAs.SELF: Scope.SELF}


def in_force(consent) -> bool:
    """Is it not withdrawn, and might its giver still give it today?"""
    return consent.withdrawn_at is None and can(
        Actor(consent.given_by),
        "transfer_consent.give",
        consent.student,
        scope=SCOPES[consent.given_as],
    )


def perhaps_in_force():
    """The consents that `in_force` may accept today, so that one nobody withdrew but nobody may
    give any more (its giver no longer linked or a member, the child gone since an earlier year)
    costs a list nothing. Never fewer than `in_force` accepts."""
    today = timezone.localdate()
    linked = GuardianLink.objects.filter(
        Q(valid_to__isnull=True) | Q(valid_to__gte=today),
        membership=OuterRef("given_by"),
        student=OuterRef("student"),
        valid_from__lte=today,
    )
    this_year = Enrollment.objects.filter(
        student=OuterRef("student"), school_year__ends_on__gte=today
    )
    # The day a leave is dated is the last one at the School (`Actor.student_access`).
    studying = Student.objects.with_status(today - timedelta(days=1)).filter(
        current_status=Student.Status.STUDYING
    )
    return TransferConsent.objects.filter(
        Q(student__membership=F("given_by")) | Q(Exists(linked)),
        Q(Exists(this_year)) | Q(student__in=studying),
        withdrawn_at__isnull=True,
        given_by__status=Membership.Status.ACTIVE,
    )


def discard(package, error):
    """Remove the file of a package that did not come. One that may stay is logged, without the
    names an exception's text can hold."""
    if package.file:
        try:
            package.file.delete(save=False)
            return
        except Exception as failed:
            error = failed
    logger.warning(
        "report card %s: a transfer package may be left in storage (%s)",
        package.card_id,
        type(error).__name__,
    )


def locked_consent(pk):
    """The consent as it stands once a withdrawal on its way is over; the next one waits."""
    consents = TransferConsent.objects.select_related("student", "given_by")
    return consents.select_for_update(no_key=True, of=("self",)).get(pk=pk)


def zipped(card, files) -> bytes:
    content = io.BytesIO()
    with zipfile.ZipFile(content, "w", zipfile.ZIP_DEFLATED) as archive:
        for record in files:
            with record.file.open("rb") as stored:
                archive.writestr(f"{card.number}.{record.kind}", stored.read())
    return content.getvalue()


class TransferConsentsView(GenericAPIView):
    """The consents in force, oldest first, each with the student's issued cards."""

    permission_classes = [HasMembership, Can("transfer_package.issue")]
    serializer_class = serializers.TransferConsentSerializer

    @extend_schema(responses=serializers.TransferConsentSerializer(many=True))
    def get(self, request):
        # shortcut: some queries per consent (its giver's Actor); a queryset form of `in_force`
        # when a School has hundreds open
        consents = [
            consent
            for consent in perhaps_in_force()
            .select_related("student", "given_by__account")
            .order_by("given_at", "id")
            if in_force(consent)
        ]
        cards = (
            ReportCard.objects.filter(
                student__in=[consent.student_id for consent in consents],
                status=ReportCard.Status.ISSUED,
            )
            .annotate(files=Count("cardfile"))
            .order_by("-school_year__starts_on", "-id")
            .values("id", "student_id", "school_year__name", "school_class__name", "files")
        )
        packages = {  # the latest wins
            (consent, card): pk
            for pk, consent, card in TransferPackage.objects.filter(consent__in=consents)
            .order_by("id")
            .values_list("id", "consent_id", "card_id")
        }
        body = [
            {
                "id": consent.pk,
                "student": consent.student_id,
                "student_name": consent.student.full_name,
                "to_school": consent.to_school,
                "given_as": consent.given_as,
                "given_by_name": consent.given_by.account.display_name,
                "given_at": consent.given_at,
                "cards": [
                    {
                        "id": card["id"],
                        "school_year": card["school_year__name"],
                        "class_name": card["school_class__name"],
                        "has_files": card["files"] == len(FileKind),
                        "package": packages.get((consent.pk, card["id"])),
                    }
                    for card in cards
                    if card["student_id"] == consent.student_id
                ],
            }
            for consent in consents
        ]
        return Response(serializers.TransferConsentSerializer(body, many=True).data)


class TransferPackagesView(GenericAPIView):
    """Pack an issued card for the School the consent names; one `copy_issued` event."""

    permission_classes = [HasMembership, Can("transfer_package.issue")]
    serializer_class = serializers.TransferPackageSerializer

    @extend_schema(
        responses={
            201: serializers.TransferPackageSerializer,
            400: serializers.PackageRefusedSerializer,
        }
    )
    def post(self, request):
        body = self.get_serializer(data=request.data)
        body.is_valid(raise_exception=True)
        consent = locked_consent(body.validated_data["consent"].pk)
        if not in_force(consent):
            raise ValidationError({"consent": ["not_in_force"]})
        # Read again under its lock: a revocation waits, or is seen.
        card = ReportCard.objects.select_for_update(no_key=True).get(
            pk=body.validated_data["card"].pk
        )
        if card.student_id != consent.student_id:
            raise ValidationError({"card": ["other_student"]})
        if card.status != ReportCard.Status.ISSUED:
            raise ValidationError({"card": ["not_issued"]})
        files = list(CardFile.objects.filter(card=card).order_by("kind"))
        if len(files) < len(FileKind):
            raise ValidationError({"card": ["no_files"]})
        content = zipped(card, files)
        package = TransferPackage(
            school=request.school,
            card=card,
            consent=consent,
            sha256=hashlib.sha256(content).hexdigest(),
            issued_by=request.membership,
        )
        try:
            package.file.save(f"{uuid4().hex}.zip", ContentFile(content), save=False)
            with database_rules():
                package.save()
                CardEvent.objects.create(
                    school=request.school,
                    card=card,
                    kind=CardEvent.Kind.COPY_ISSUED,
                    purpose=PURPOSE,
                    recipient=consent.to_school,
                    by=request.membership,
                )
        except Exception as error:
            discard(package, error)
            raise
        return Response(self.get_serializer(package).data, status=status.HTTP_201_CREATED)


class TransferPackageFileView(GenericAPIView):
    """The ZIP, while its consent is in force and its card is not revoked; each download is an
    event in the card's log."""

    permission_classes = [HasMembership, Can("transfer_package.issue")]
    serializer_class = None

    @extend_schema(responses=BINARY)
    def get(self, request, pk):
        package = get_object_or_404(TransferPackage, pk=pk)
        if (
            not in_force(locked_consent(package.consent_id))
            or package.card.status != ReportCard.Status.ISSUED
        ):
            raise Http404
        content = package.file.open("rb")
        CardEvent.objects.create(
            school=request.school,
            card=package.card,
            kind=CardEvent.Kind.DOWNLOADED,
            file_kind="zip",
            by=request.membership,
        )
        return attachment(content, f"{package.card.number}.zip", "application/zip")
