"""Signing report cards at the School's remote signing service (docs/slices/1b-slice-6.md, Part B).
Such a service signs hashes and is asynchronous: ask, the signer confirms on their phone, poll."""

import hashlib
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Protocol

from django.conf import settings
from django.core.exceptions import ImproperlyConfigured
from django.utils import timezone
from django.utils.module_loading import import_string

from permissions.actor import TeachingPair
from permissions.engine import can

from .models import ReportCard, SignatureStep, SignerCredential, SigningRequest
from .snapshot import canonical

# Unverified: not yet the XML signatures of the Ministry's Decision 3016 (docs/research/
# digital-report-card.md). `signed_payload` changes with it.
PAYLOAD_FORMAT = "snapshot-json-1"

# A request without an answer after this long is `expired`.
ANSWER_WITHIN = timedelta(minutes=10)

# Of each step, in order: the status its cards are in, and who may sign it (`reportcard_may_sign`).
STATUS_OF = {
    SignatureStep.SUBJECT: ReportCard.Status.SIGNING_SUBJECTS,
    SignatureStep.HOMEROOM: ReportCard.Status.SIGNING_HOMEROOM,
    SignatureStep.PRINCIPAL: ReportCard.Status.SIGNING_PRINCIPAL,
    SignatureStep.SCHOOL: ReportCard.Status.SIGNING_SCHOOL,
}
ACTION_OF = {
    SignatureStep.SUBJECT: "report_card.sign_subject",
    SignatureStep.HOMEROOM: "report_card.sign_class",
    SignatureStep.PRINCIPAL: "report_card.sign_principal",
    SignatureStep.SCHOOL: "report_card.sign_principal",
}


@dataclass(frozen=True)
class Document:
    key: str
    sha256: str


@dataclass(frozen=True)
class Signature:
    """`value` and `certificate` as the provider returned them, kept out of any printed form."""

    key: str
    sha256: str
    value: str = field(repr=False)
    certificate: str = field(repr=False)


@dataclass(frozen=True)
class Waiting:
    """The signer has not answered yet."""


@dataclass(frozen=True)
class Signed:
    signatures: list[Signature]


@dataclass(frozen=True)
class Refused:
    """The signer said no."""


@dataclass(frozen=True)
class Expired:
    """The provider gave up waiting for the signer."""


@dataclass(frozen=True)
class Failed:
    """The provider could not sign."""


class SigningProvider(Protocol):
    """An adapter of a real service lives in `report_cards.providers` and checks the certificate
    chain itself. Both methods are called outside any database transaction, by the polling task,
    which waits for them: an adapter sets its own timeouts.

    `credential_id` is the signer's account, or the School's in its own step, as entered now. Only
    the adapter can tell whose certificate made a signature: it answers `Failed` when that is not
    this account's (also when the signer has entered another one since the request was sent)."""

    name: str

    def request(self, credential_id: str, documents: list[Document]) -> str:
        """Ask the holder of `credential_id` to sign; the provider's reference of the request."""

    def result(
        self, credential_id: str, provider_ref: str
    ) -> Waiting | Signed | Refused | Expired | Failed:
        """The answer so far; `Signed` only with signatures `credential_id`'s certificate made."""


def provider() -> SigningProvider | None:
    """The configured provider, or None: then nothing can be signed. Only from the packages the
    settings module itself names, so the tests' fake is not loaded in development or production."""
    path = settings.SIGNING_PROVIDER
    if not path:
        return None
    if not path.startswith(settings.SIGNING_PROVIDER_PACKAGES):
        raise ImproperlyConfigured("SIGNING_PROVIDER is not a class of report_cards.providers")
    return import_string(path)()


def signed_payload(card, step, subject) -> bytes:
    """What a signature covers: the subject's part for a subject teacher, the whole snapshot for
    the others, each with the card's number and the step, so that no signature is good for another
    step."""
    content = {"number": str(card.number), "step": step}
    if step == SignatureStep.SUBJECT:
        content["subject"] = next(s for s in card.snapshot["subjects"] if s["subject"] == subject)
    else:
        content["snapshot"] = card.snapshot
    return canonical(content)


def payload_sha256(card, step, subject) -> str:
    return hashlib.sha256(signed_payload(card, step, subject)).hexdigest()


def may_sign(actor, step, klass, subject) -> bool:
    target = TeachingPair(subject, klass) if step == SignatureStep.SUBJECT else klass
    return can(actor, ACTION_OF[step], target)


def credential_of(step, membership, provider_name) -> str | None:
    """The account the step is signed with: the signer's own, the School's for its own step."""
    owner = None if step == SignatureStep.SCHOOL else membership
    found = SignerCredential.objects.filter(membership=owner, provider=provider_name)
    return found.values_list("credential_id", flat=True).first()


def finish(requests, status) -> None:
    """End those of `requests` that still wait."""
    requests.filter(status=SigningRequest.Status.WAITING).update(
        status=status, finished_at=timezone.now()
    )


def expire_overdue(requests) -> None:
    """The task does it, and whoever reads a request or asks again: a worker that stopped leaves
    no request waiting for good."""
    finish(
        requests.filter(created_at__lte=timezone.now() - ANSWER_WITHIN),
        SigningRequest.Status.EXPIRED,
    )
