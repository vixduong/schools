"""Signing report cards (docs/slices/1b-slice-6.md, Part B): what a member may sign, their requests
and their account at the School's signing provider. No view calls the provider: a request runs in
one transaction, so the polling task does (`tasks.py`)."""

from django.db import transaction
from django.db.models import Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.exceptions import APIException, PermissionDenied, ValidationError
from rest_framework.generics import GenericAPIView
from rest_framework.response import Response

from accounts.models import RoleAssignment
from accounts.permissions import HasMembership
from audit.log import record
from grades.conduct_views import AskedMixin
from permissions.actor import Actor
from permissions.drf import Can
from permissions.engine import capabilities, visible_classes, visible_pairs
from schools.models import SchoolClass
from schools.views import database_rules

from . import serializers, signing
from .models import (
    CardSignature,
    ReportCard,
    SignatureStep,
    SignerCredential,
    SigningRequest,
    SigningRequestCard,
)
from .tasks import poll_signing_request

WAITING = SigningRequest.Status.WAITING
STEP_OF = {card_status: step for step, card_status in signing.STATUS_OF.items()}
REFUSED = serializers.SigningRefusedSerializer


class NoProvider(APIException):
    status_code = status.HTTP_409_CONFLICT


class SignsSomething(HasMembership):
    """A member some signing row of the matrix reaches, whatever the class."""

    def has_permission(self, request, view):
        return super().has_permission(request, view) and any(
            capability["action"] in signing.ACTION_OF.values()
            for capability in capabilities(Actor.of(request))
        )


class SigningMixin:
    """Every signing endpoint, once the member may use it, needs the School's provider."""

    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        self.provider = signing.provider()
        if self.provider is None:
            raise NoProvider({"status": ["no_provider"]})


def to_sign(actor):
    """What `ToSignSerializer` shows, in a fixed number of queries."""
    pairs = set(  # every subject x class with a teacher, as far as this member may sign it
        RoleAssignment.objects.filter(
            visible_pairs(actor, signing.ACTION_OF[SignatureStep.SUBJECT]), subject__isnull=False
        ).values_list("subject_id", "school_class_id")
    )
    reach = Q(
        status=signing.STATUS_OF[SignatureStep.SUBJECT],
        school_class__in={klass for _, klass in pairs},
    )
    for step in (SignatureStep.HOMEROOM, SignatureStep.PRINCIPAL, SignatureStep.SCHOOL):
        reach |= Q(
            status=signing.STATUS_OF[step],
            school_class__in=visible_classes(actor, signing.ACTION_OF[step]),
        )
    cards = list(
        ReportCard.objects.filter(reach)
        .select_related("student", "school_class")
        .order_by("student__full_name", "student_id")
    )
    signed = set(
        CardSignature.objects.filter(card__in=cards, step=SignatureStep.SUBJECT).values_list(
            "card_id", "subject_id"
        )
    )
    held = {
        (card, subject): (pk, member)
        for card, subject, pk, member in SigningRequestCard.objects.filter(
            card__in=cards,
            request__status=WAITING,
            request__created_at__gt=timezone.now() - signing.ANSWER_WITHIN,
        ).values_list("card_id", "request__subject_id", "request_id", "request__member_id")
    }
    found = {}
    for card in cards:
        step = STEP_OF[card.status]
        parts = [None]
        if step == SignatureStep.SUBJECT:
            parts = [
                s
                for s in card.snapshot["subjects"]
                if (s["subject"], card.school_class_id) in pairs
            ]
        for part in parts:
            subject = part and part["subject"]
            request, member = held.get((card.pk, subject), (None, None))
            if (card.pk, subject) in signed or (request and member != actor.membership.pk):
                continue
            name = part and part["subject_name"]
            entry = found.setdefault(
                (card.school_class.name, card.school_class_id, card.status, name or "", subject),
                {
                    "school_class": card.school_class_id,
                    "class_name": card.school_class.name,
                    "step": step,
                    "subject": subject,
                    "subject_name": name,
                    "waiting": None,
                    "cards": [],
                },
            )
            if request:
                entry["waiting"] = request
                continue
            entry["cards"].append(
                {
                    "id": card.pk,
                    "sha256": signing.payload_sha256(card, step, subject),
                    "student": card.student_id,
                    "student_name": card.student.full_name,
                    "number": card.number,
                    "subject_result": part,
                    "year_result": None if part else card.snapshot["year"],
                }
            )
    order = list(STEP_OF)
    return [
        found[key]
        for key in sorted(found, key=lambda key: (*key[:2], order.index(key[2]), *key[3:]))
    ]


class ToSignView(SigningMixin, GenericAPIView):
    """What this member may sign now, by class, step and subject, with the values to check."""

    permission_classes = [SignsSomething]
    serializer_class = serializers.ToSignSerializer

    @extend_schema(
        operation_id="setup_report_cards_to_sign_list",
        responses={200: serializers.ToSignSerializer(many=True), 409: REFUSED},
    )
    def get(self, request):
        data = to_sign(Actor.of(request))
        return Response(serializers.ToSignSerializer(data, many=True).data)


def cards_to_ask(klass, step, subject, shown):
    """The {card: hash} a new request is over: those the signer was `shown`, all still to be signed
    in this step with the content they saw, or none. The caller holds the class's lock."""
    unsigned = ReportCard.objects.filter(
        school_class=klass, status=signing.STATUS_OF[step]
    ).order_by("id")
    if subject:
        unsigned = unsigned.filter(snapshot__subjects__contains=[{"subject": subject.pk}]).exclude(
            pk__in=CardSignature.objects.filter(step=step, subject=subject).values("card_id")
        )
    now = {c.pk: signing.payload_sha256(c, step, subject and subject.pk) for c in unsigned}
    if any(now.get(card["id"]) != card["sha256"] for card in shown):
        raise ValidationError({"cards": ["changed"]})
    asked = {card["id"]: card["sha256"] for card in shown}
    if SigningRequestCard.objects.filter(
        card__in=asked, request__status=WAITING, request__step=step, request__subject=subject
    ).exists():
        raise ValidationError({"status": ["already_waiting"]})
    return asked


class SigningRequestsView(SigningMixin, AskedMixin, GenericAPIView):
    """Ask to sign one step of a class's cards, as `report-cards/to-sign/` showed them; the signer
    then confirms once, on their phone. The provider hears of it after the commit, from the polling
    task."""

    permission_classes = [SignsSomething]
    serializer_class = serializers.SigningRequestSerializer
    body = serializers.AskToSignSerializer

    @extend_schema(
        request=serializers.AskToSignSerializer,
        responses={201: serializers.SigningRequestSerializer, 400: REFUSED, 409: REFUSED},
    )
    def post(self, request):
        given = self.asked(request)
        klass, step, subject = given["school_class"], given["step"], given["subject"]
        if not signing.may_sign(Actor.of(request), step, klass, subject):
            raise PermissionDenied
        if signing.credential_of(step, request.membership, self.provider.name) is None:
            raise ValidationError({"status": ["no_credential"]})
        with database_rules():
            SchoolClass.objects.select_for_update(no_key=True).get(pk=klass.pk)
            signing.expire_overdue(SigningRequest.objects.filter(school_class=klass))
            cards = cards_to_ask(klass, step, subject, given["cards"])
            made = SigningRequest.objects.create(
                school=request.school,
                school_year_id=klass.school_year_id,
                school_class=klass,
                step=step,
                subject=subject,
                member=request.membership,
                provider=self.provider.name,
                payload_format=signing.PAYLOAD_FORMAT,
            )
            SigningRequestCard.objects.bulk_create(
                SigningRequestCard(
                    school=request.school,
                    request=made,
                    card_id=card,
                    payload_sha256=sha256,
                )
                for card, sha256 in sorted(cards.items())
            )
        # After the commit and robust, as a notice's email: a request the queue never got expires.
        ids = {"school_id": request.school.pk, "request_id": made.pk}
        transaction.on_commit(lambda: poll_signing_request.enqueue(**ids), robust=True)
        made.refresh_from_db()
        return Response(
            serializers.SigningRequestSerializer(made).data, status=status.HTTP_201_CREATED
        )


class SigningRequestView(SigningMixin, GenericAPIView):
    """The state of this member's own request."""

    permission_classes = [HasMembership]
    serializer_class = serializers.SigningRequestSerializer

    @extend_schema(responses={200: serializers.SigningRequestSerializer, 409: REFUSED})
    def get(self, request, pk):
        own = SigningRequest.objects.filter(pk=pk, member=request.membership)
        signing.expire_overdue(own)
        return Response(serializers.SigningRequestSerializer(get_object_or_404(own)).data)


class SignerCredentialView(SigningMixin, GenericAPIView):
    """This member's own account name at the provider."""

    permission_classes = [SignsSomething]
    serializer_class = serializers.SignerCredentialSerializer
    of_school = False

    @property
    def owner(self):
        return None if self.of_school else self.request.membership

    @extend_schema(responses={200: serializers.CurrentCredentialSerializer, 409: REFUSED})
    def get(self, request):
        name = self.provider.name
        step = SignatureStep.SCHOOL if self.of_school else SignatureStep.SUBJECT
        current = {
            "provider": name,
            "credential_id": signing.credential_of(step, self.owner, name),
        }
        return Response(serializers.CurrentCredentialSerializer(current).data)

    @extend_schema(
        request=serializers.SignerCredentialSerializer,
        responses={200: serializers.SignerCredentialSerializer, 400: REFUSED, 409: REFUSED},
    )
    def put(self, request):
        body = serializers.SignerCredentialSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        # Asked first, in the constraint's own words, which do not say whose account it is: the
        # database's log would quote the refused statement, account name and all.
        same = SignerCredential.objects.filter(provider=self.provider.name, **body.validated_data)
        if same.exclude(membership=self.owner).exists():
            raise ValidationError({"constraint": ["signercredential_one_signer_per_account"]})
        with database_rules():
            credential, created = SignerCredential.objects.update_or_create(
                school=request.school,
                membership=self.owner,
                defaults={**body.validated_data, "provider": self.provider.name},
            )
        if not created:  # the row's own audit entry hides what changed, so it would not be there
            record("signer_credential.changed", credential)
        return Response(serializers.SignerCredentialSerializer(credential).data)


class SchoolSignerCredentialView(SignerCredentialView):
    """The School's organisational account, used for the last step only."""

    permission_classes = [HasMembership, Can("report_card.sign_principal")]
    of_school = True
