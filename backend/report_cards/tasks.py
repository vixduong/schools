import logging
from datetime import timedelta

from django.utils import timezone
from django_tasks import task

from permissions.actor import Actor
from schools.models import SchoolClass
from tenancy.rls import school_scope

from . import signing
from .models import CardSignature, ReportCard, SigningRequest, SigningRequestCard

logger = logging.getLogger(__name__)

POLL_EVERY = timedelta(seconds=5)
Status = SigningRequest.Status


@task()
def poll_signing_request(school_id: int, request_id: int) -> None:
    """One turn of a signing request: the first sends it to the provider, each later one asks for
    the answer, and the task queues its next turn while there is none. The School scopes are short
    and the provider is called between them, outside any transaction.

    Nothing the provider raises or answers leaves this function: the worker stores an exception's
    text in a table without RLS, and a database error quotes the row it refused. The log says which
    request and the type of the exception."""
    with school_scope(school_id):
        signing.expire_overdue(SigningRequest.objects.filter(pk=request_id))
        request = SigningRequest.objects.select_related("subject", "member").get(pk=request_id)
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
        with school_scope(school_id):
            signing.finish(SigningRequest.objects.filter(pk=request_id), status)


def _turn(request, credential, documents) -> Status:
    provider = signing.provider()
    if provider is None or provider.name != request.provider or credential is None:
        return Status.FAILED
    if not request.provider_ref:
        reference = provider.request(credential, documents)
        if not isinstance(reference, str) or not 0 < len(reference) <= 200:  # the column's length
            return Status.FAILED
        with school_scope(request.school_id):
            SigningRequest.objects.filter(pk=request.pk, status=Status.WAITING).update(
                provider_ref=reference
            )
        return Status.WAITING
    match provider.result(request.provider_ref):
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
    is still in the step and the signer may still sign it. The triggers of migration 0003 hold the
    same rules; they are checked here first because the database's own log would quote a refused
    row."""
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
    with school_scope(request.school_id):
        klass = SchoolClass.objects.select_for_update(no_key=True).get(pk=request.school_class_id)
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
                payload_format=signing.PAYLOAD_FORMAT,
                value=signature.value,
                certificate=signature.certificate,
                provider=request.provider,
            )
            for signature in sorted(signatures, key=lambda s: cards[s.key].pk)
        )
        signing.finish(waiting, Status.SIGNED)
    return Status.SIGNED
