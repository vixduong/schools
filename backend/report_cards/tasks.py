import hashlib
import logging
from contextlib import contextmanager
from datetime import timedelta

from django.core.files.base import ContentFile
from django.utils import timezone
from django_tasks import task

from permissions.actor import Actor
from schools.models import SchoolClass
from tenancy.rls import school_scope, set_actor

from . import pdf, signing, xml
from .models import (
    CardFile,
    CardSignature,
    FileKind,
    ReportCard,
    SigningRequest,
    SigningRequestCard,
)

logger = logging.getLogger(__name__)

POLL_EVERY = timedelta(seconds=5)
Status = SigningRequest.Status


@contextmanager
def _as_signer(request):
    """A School scope in which the audit log's actor is the member who made the request."""
    with school_scope(request.school_id):
        set_actor("member", request.member_id)
        yield


# Below the signing polls in the same queue: a request expires after ten minutes, a file can wait.
@task(priority=-10)
def build_class_files(school_id: int, class_id: int, member_id: int) -> dict:
    """Build the missing files of the class's issued cards, and return how many of those cards have
    all their files now and how many do not. `member_id`, who asked, is the audit log's actor.
    Each file has a School scope of its own, so one that fails takes no other with it. Nothing
    raised leaves this function, and the log says card ids, counts and types of exceptions: the
    worker's table and the log are no places for names."""
    with school_scope(school_id):
        cards = list(
            ReportCard.objects.filter(school_class_id=class_id, status=ReportCard.Status.ISSUED)
            .order_by("id")
            .values_list("id", flat=True)
        )
    if cards and not pdf.available():
        logger.warning("report card PDFs cannot be built: WeasyPrint needs Pango (README.md)")
    built = failed = 0
    for card in cards:
        done = [_build_file(school_id, card, kind, member_id) for kind in FileKind]
        built += all(done)
        failed += not all(done)
    logger.info("report card files of class %s: %s built, %s failed", class_id, built, failed)
    return {"built": built, "failed": failed}


def _build_file(school_id, card_id, kind, member_id) -> bool:
    """Whether the card has its file of this kind, built now if it was missing. The file is written
    before its row, and removed if no row came to name it."""
    saved, writing = None, False
    try:
        with school_scope(school_id):
            set_actor("member", member_id)
            # Locked: two builds of one card take turns, and a revocation waits.
            card = ReportCard.objects.select_for_update(no_key=True).get(pk=card_id)
            if CardFile.objects.filter(card=card, kind=kind).exists():
                return True
            signatures = list(CardSignature.objects.filter(card=card).order_by("id"))
            builder = xml.build if kind == FileKind.XML else pdf.build
            content = builder(card, signatures)
            record = CardFile(
                school_id=school_id,
                card=card,
                kind=kind,
                sha256=hashlib.sha256(content).hexdigest(),
            )
            writing = True
            record.file.save(f"{card.number}.{kind}", ContentFile(content), save=False)
            saved = record.file
            record.save()
    except Exception as error:
        if saved and _discard(school_id, card_id, kind, saved):
            return True
        if writing and not saved:  # the storage gave no name: nothing to remove by
            logger.warning(
                "report card %s: part of a %s file may be left in storage", card_id, kind
            )
        logger.warning("report card %s: no %s file (%s)", card_id, kind, type(error).__name__)
        return False
    return True


def _discard(school_id, card_id, kind, stored) -> bool:
    """Remove a written file whose row did not come, unless it did after all (a commit whose answer
    was lost): True then. If that cannot be read, or the storage refuses, the file stays, is logged
    and the other cards go on."""
    try:
        with school_scope(school_id):
            # The card's lock first, so that a commit still on its way ends before the look.
            ReportCard.objects.select_for_update(no_key=True).get(pk=card_id)
            if CardFile.objects.filter(card=card_id, kind=kind, file=stored.name).exists():
                return True
        stored.delete(save=False)
    except Exception as error:
        name = type(error).__name__
        logger.warning("report card %s: %s file left in storage (%s)", card_id, kind, name)
    return False


@task()
def poll_signing_request(school_id: int, request_id: int) -> None:
    """One turn of a signing request: the first sends it to the provider, each later one asks for
    the answer, and the task queues its next turn while there is none. The School scopes are short
    and the provider is called between them, outside any transaction.

    Nothing the provider raises or answers leaves this function: the worker stores an exception's
    text in a table without RLS, and a database error quotes the row it refused. The log says which
    request and the type of the exception."""
    with school_scope(school_id):
        request = SigningRequest.objects.select_related("subject", "member").get(pk=request_id)
        set_actor("member", request.member_id)
        signing.expire_overdue(SigningRequest.objects.filter(pk=request_id))
        request.refresh_from_db(fields=["status"])
        if request.status != Status.WAITING:
            return
        credential = signing.credential_of(request.step, request.member, request.provider)
        documents = [
            signing.Document(str(number), sha256)
            for number, sha256 in SigningRequestCard.objects.filter(request=request)
            .order_by("card_id")
            .values_list("card__number", "payload_sha256")
        ]
    try:
        status = _turn(request, credential, documents)
    except Exception as error:
        logger.warning("signing request %s failed (%s)", request_id, type(error).__name__)
        status = Status.FAILED
    if status == Status.WAITING:
        # Each turn is a row that is never pruned (notices migration 0003): at most 120 a request.
        poll_signing_request.using(run_after=timezone.now() + POLL_EVERY).enqueue(
            school_id=school_id, request_id=request_id
        )
    elif status != Status.SIGNED:
        with _as_signer(request):
            signing.finish(SigningRequest.objects.filter(pk=request_id), status)


def _turn(request, credential, documents) -> Status:
    provider = signing.provider()
    if provider is None or provider.name != request.provider or credential is None:
        return Status.FAILED
    if not request.provider_ref:
        reference = provider.request(credential, documents)
        if not isinstance(reference, str) or not 0 < len(reference) <= 200:  # the column's length
            return Status.FAILED
        with _as_signer(request):
            SigningRequest.objects.filter(pk=request.pk, status=Status.WAITING).update(
                provider_ref=reference
            )
        return Status.WAITING
    match provider.result(credential, request.provider_ref):
        case signing.Waiting():
            return Status.WAITING
        case signing.Signed(signatures):
            return _record(request, documents, signatures)
        case signing.Refused():
            return Status.REFUSED
        case signing.Expired():
            return Status.EXPIRED
    return Status.FAILED


def _record(request, documents, signatures) -> Status:
    """Keep the signatures, all or none: exactly one for each document asked for, while every card
    is still in the step, the signer may still sign it and the ten minutes are not over. But for the
    last, the triggers of migrations 0003 and 0005 hold the same rules; they are checked here first
    because the database's own log would quote a refused row."""
    if sorted((s.key, s.sha256) for s in signatures) != [
        (d.key, d.sha256) for d in sorted(documents, key=lambda d: d.key)
    ]:
        return Status.FAILED
    if not all(
        isinstance(text, str) and text.strip()
        for s in signatures
        for text in (s.value, s.certificate)
    ):
        return Status.FAILED
    with _as_signer(request):
        klass = SchoolClass.objects.select_for_update(no_key=True).get(pk=request.school_class_id)
        # Again: the provider may have taken its time. An expired request stays so below.
        signing.expire_overdue(SigningRequest.objects.filter(pk=request.pk))
        waiting = SigningRequest.objects.select_for_update(no_key=True).filter(
            pk=request.pk, status=Status.WAITING
        )
        cards = {
            str(card.number): card
            for card in ReportCard.objects.select_for_update(no_key=True, of=("self",))
            .filter(signingrequestcard__request=request, status=signing.STATUS_OF[request.step])
            .defer("snapshot")
            .order_by("id")
        }
        if (
            not waiting
            or len(cards) != len(documents)
            or not signing.may_sign(Actor(request.member), request.step, klass, request.subject)
        ):
            return Status.FAILED
        CardSignature.objects.bulk_create(
            CardSignature(
                school_id=request.school_id,
                card=cards[signature.key],
                step=request.step,
                subject=request.subject,
                signer=request.member,
                request=request,
                payload_sha256=signature.sha256,
                payload_format=request.payload_format,
                value=signature.value,
                certificate=signature.certificate,
                provider=request.provider,
            )
            for signature in sorted(signatures, key=lambda s: cards[s.key].pk)
        )
        signing.finish(waiting, Status.SIGNED)
    return Status.SIGNED
