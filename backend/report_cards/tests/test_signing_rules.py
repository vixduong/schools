"""The database's rules of signing a report card (docs/slices/1b-slice-6.md, Part B), each tried by
a direct write as the app role."""

from datetime import timedelta
from importlib import import_module

import pytest
from django.db import DatabaseError, ProgrammingError, connection, transaction
from django.utils import timezone

from accounts.models import Account, RoleAssignment
from grades.tests.conftest import DAY, TODAY, behind
from permissions.actor import Actor, TeachingPair
from permissions.engine import can
from report_cards.models import (
    CardEvent,
    CardSignature,
    ReportCard,
    SignatureStep,
    SignerCredential,
    SigningRequest,
    SigningRequestCard,
)
from tenancy.rls import school_scope
from testing import owner_role

ACTION_OF = {
    "subject": "report_card.sign_subject",
    "homeroom": "report_card.sign_class",
    "principal": "report_card.sign_principal",
    "school": "report_card.sign_principal",
}
STATUSES = (
    "signing_subjects",
    "signing_homeroom",
    "signing_principal",
    "signing_school",
    "issued",
)
# The chain of a card of two subjects: step, signer, subject.
CHAIN = (
    ("subject", "t1", "math"),
    ("subject", "t1", "pe"),
    ("homeroom", "alice", None),
    ("principal", "principal", None),
    ("school", "principal", None),
)
MATH, PE, CLASS, PRINCIPAL, SCHOOL = CHAIN


@pytest.fixture
def cards(schools, ready, raw_card):
    """The ids of An's and Bao's cards, each of MATH and PE, straight in the database."""
    subjects = [{"subject": ready[key].pk} for key in ("math", "pe")]
    with school_scope(schools[0].pk):
        return [raw_card(name, snapshot={"subjects": subjects}).pk for name in ("an", "bao")]


@pytest.fixture
def sign(schools, raw_request, raw_signature):
    """`sign(card, MATH, PE)`: each step asked for and signed, each in its own transaction."""

    def make(card, *links):
        for step, who, subject in links:
            with school_scope(schools[0].pk):
                request = raw_request(step, who, card, subject=subject)
                raw_signature(request, card)
                SigningRequest.objects.filter(pk=request.pk).update(
                    status="signed", finished_at=timezone.now()
                )

    return make


def status_of(school, card):
    with school_scope(school.pk):
        return ReportCard.objects.get(pk=card).status


def move(card, status):
    return lambda: ReportCard.objects.filter(pk=card).update(status=status)


# --- signatures move the card -----------------------------------------------------------------


def test_the_last_signature_of_each_step_moves_the_card_until_it_is_issued(
    schools, cards, sign, signers
):
    a, card = schools[0], cards[0]
    seen = []
    for link in CHAIN:
        sign(card, link)
        seen.append(status_of(a, card))
    assert seen == ["signing_subjects", *STATUSES[1:]]
    assert status_of(a, cards[1]) == "signing_subjects"
    with school_scope(a.pk):
        events = CardEvent.objects.filter(card=card).order_by("id")
        assert [(e.kind, e.by_id) for e in events] == [
            ("made", signers["t1"].pk),
            ("issued", signers["principal"].pk),
        ]


@pytest.mark.parametrize("signed", range(len(CHAIN) + 1))
def test_no_status_changes_without_its_signature(schools, cards, sign, refused, signed):
    """Neither from an earlier signature nor past the next step."""
    a, card = schools[0], cards[0]
    sign(card, *CHAIN[:signed])
    before = status_of(a, card)
    for status in (*STATUSES, "revoked"):
        refused("reportcard_lifecycle", a, move(card, status))
    assert status_of(a, card) == before


def test_a_card_signed_or_not_is_revoked_at_every_step(schools, cards, sign, raw_event):
    a, card = schools[0], cards[0]
    for signed in range(len(CHAIN) + 1):
        try:
            with school_scope(a.pk):
                raw_event(card, "revoked", reason="x")
                assert ReportCard.objects.get(pk=card).status == "revoked"
                raise InterruptedError
        except InterruptedError:
            sign(card, *CHAIN[signed : signed + 1])


# --- who, what and in which order -------------------------------------------------------------


@pytest.mark.parametrize(
    "step, who, subject",
    [
        ("subject", "t2", "math"),  # teaches it in 7B
        ("subject", "t3", "pe"),  # teaches 7A another subject
        ("subject", "alice", "math"),
        ("homeroom", "t1", None),
        ("homeroom", "principal", None),
        ("principal", "board", None),  # principal board, neither principal nor delegate
        ("principal", "alice", None),
        ("school", "board", None),
        ("school", "t1", None),
    ],
)
def test_a_request_is_of_someone_who_may_sign_the_step(
    schools, cards, raw_request, refused, step, who, subject
):
    ask = lambda: raw_request(step, who, subject=subject)  # noqa: E731
    refused("signingrequest_signer_in_force", schools[0], ask)


@pytest.mark.parametrize(
    "change",
    [
        {"valid_to": TODAY - DAY},
        {"valid_from": TODAY + DAY},
        {"status": "pending_confirmation"},
        {"membership": "inactive"},
    ],
)
def test_the_signer_is_in_force_on_the_day_of_asking_and_of_signing(
    schools, signers, cards, raw_request, raw_signature, refused, change
):
    a, card = schools[0], cards[0]
    with school_scope(a.pk):
        request = raw_request("subject", "t1", card, subject="math")
        roles = RoleAssignment.objects.filter(membership=signers["t1"], subject=signers["math"])
        if "membership" in change:
            type(signers["t1"]).objects.filter(pk=signers["t1"].pk).update(status="inactive")
        elif "status" in change:
            roles.update(requested_by=signers["board"], **change)
        else:
            roles.update(**change)
    refused("cardsignature_signer_in_force", a, lambda: raw_signature(request, card))
    ask = lambda: raw_request("subject", "t1", subject="math")  # noqa: E731
    refused("signingrequest_signer_in_force", a, ask)


def test_the_database_and_the_engine_agree_on_who_may_sign(schools, signers):
    a = schools[0]
    with school_scope(a.pk), connection.cursor() as cursor:
        found = set()
        for who in ("t1", "t2", "t3", "alice", "board", "principal"):
            for step in SignatureStep.values:
                for klass in ("7A", "7B"):
                    for subject in ("math", "pe") if step == "subject" else (None,):
                        target = signers[klass]
                        if subject:
                            target = TeachingPair(signers[subject], signers[klass])
                        cursor.execute(
                            "SELECT reportcard_may_sign(%s, %s, %s, %s, %s)",
                            [
                                a.pk,
                                signers[who].pk,
                                step,
                                signers[klass].pk,
                                signers[subject].pk if subject else None,
                            ],
                        )
                        answer = can(Actor(signers[who]), ACTION_OF[step], target)
                        assert cursor.fetchone() == (answer,), (who, step, klass, subject)
                        if answer:
                            found.add((who, step))
    assert len(found) == 6  # t1, t2 and t3 a subject, alice her class, the principal both


def test_a_delegate_of_the_principal_signs(schools, signers, cards, sign, raw_request):
    with school_scope(schools[0].pk):
        RoleAssignment.objects.filter(membership=signers["board"]).update(signs_for_principal=True)
        assert raw_request("principal", "board").pk


@pytest.mark.parametrize("position", range(1, len(CHAIN)))
def test_a_step_waits_for_every_earlier_one(schools, cards, sign, raw_request, refused, position):
    card = cards[0]
    sign(card, *CHAIN[: position - 1])
    for step, who, subject in CHAIN[max(position, 2) :]:
        ask = lambda s=step, w=who, j=subject: raw_request(s, w, card, subject=j)  # noqa: E731
        refused("signingrequestcard_in_turn", schools[0], ask)


def test_a_request_is_over_cards_of_its_class_and_subject(
    schools, signers, cards, raw_request, refused
):
    a, card = schools[0], cards[0]
    refused(
        "signingrequestcard_of_the_class",
        a,
        lambda: raw_request("subject", "t2", card, subject="math", klass="7B"),
    )
    refused(
        "signingrequestcard_subject_on_card",
        a,
        lambda: raw_request("subject", "t1", card, subject="s2"),
    )


def test_a_signature_is_the_one_its_request_asked_for(
    schools, signers, cards, raw_request, raw_signature, refused
):
    a, (card, other) = schools[0], cards
    with school_scope(a.pk):
        request = raw_request("subject", "t1", card, subject="math")
        unsent = raw_request("subject", "t1", card, subject="pe", ref="")
    for fields in (
        {"payload_sha256": "1" * 64},
        {"subject_id": signers["pe"].pk},
        {"signer_id": signers["t3"].pk},
        {"provider": "another"},
        {"payload_format": "another"},
        {"step": "homeroom", "subject_id": None, "signer_id": signers["alice"].pk},
    ):
        write = lambda f=fields: raw_signature(request, card, **f)  # noqa: E731
        refused("cardsignature_of_its_request", a, write)
    refused("cardsignature_of_its_request", a, lambda: raw_signature(request, other))
    refused("cardsignature_of_its_request", a, lambda: raw_signature(unsent, card))
    for blank in ({"value": " "}, {"certificate": ""}):
        write = lambda f=blank: raw_signature(request, card, **f)  # noqa: E731
        refused("cardsignature_not_blank", a, write)
    with school_scope(a.pk):
        SigningRequest.objects.filter(pk=request.pk).update(
            status="refused", finished_at=timezone.now()
        )
    refused("cardsignature_of_its_request", a, lambda: raw_signature(request, card))


def test_a_signature_comes_too_late_for_a_revoked_card(
    schools, cards, raw_request, raw_signature, raw_event, refused
):
    a, card = schools[0], cards[0]
    with school_scope(a.pk):
        request = raw_request("subject", "t1", card, subject="math")
        raw_event(card, "revoked", reason="x")
    refused("cardsignature_in_turn", a, lambda: raw_signature(request, card))


def test_a_subject_is_signed_once(schools, cards, sign, raw_request, raw_signature, refused):
    sign(cards[0], MATH)

    def again():
        raw_signature(raw_request("subject", "t3", cards[0], subject="math"), cards[0])

    refused("cardsignature_once_per_step", schools[0], again)


def names(school):
    with school_scope(school.pk):
        return list(CardSignature.objects.values_list("signer_name", flat=True))


def test_the_signers_name_is_the_accounts_when_the_signature_is_recorded(
    schools, cards, raw_request, raw_signature
):
    with owner_role():
        Account.objects.filter(email="t1@example.com").update(display_name="Lan")
    with school_scope(schools[0].pk):
        request = raw_request("subject", "t1", cards[0], subject="math")
        raw_signature(request, cards[0], signer_name="Forged")
    with owner_role():
        Account.objects.all().update(display_name="Renamed")
    assert names(schools[0]) == ["Lan"]


def test_the_migration_names_the_signatures_made_before_it(schools, cards, sign):
    """Run as the owner, whom row-level security binds as well."""
    sign(cards[0], MATH)
    with owner_role():
        Account.objects.filter(email="t1@example.com").update(display_name="Lan")
        with school_scope(schools[0].pk):
            CardSignature.objects.update(signer_name="")
        with connection.cursor() as cursor:
            cursor.execute(import_module("report_cards.migrations.0007_signer_name").BACKFILL)
    assert names(schools[0]) == ["Lan"]


def test_the_time_of_a_signature_is_the_databases(schools, cards, raw_request, raw_signature):
    with school_scope(schools[0].pk):
        request = raw_request("subject", "t1", cards[0], subject="math")
        early = timezone.now() - timedelta(days=9)
        pk = raw_signature(request, cards[0], signed_at=early).pk
        assert CardSignature.objects.get(pk=pk).signed_at > early + timedelta(days=8)


# --- a request --------------------------------------------------------------------------------


def test_a_card_is_in_one_waiting_request_of_a_step_and_subject(
    schools, cards, raw_request, refused
):
    a, card = schools[0], cards[0]
    with school_scope(a.pk):
        first = raw_request("subject", "t1", card, subject="math")
        raw_request("subject", "t1", card, subject="pe")
    again = lambda: raw_request("subject", "t3", card, subject="math")  # noqa: E731
    refused("signingrequestcard_one_waiting", a, again)
    with school_scope(a.pk):
        SigningRequest.objects.filter(pk=first.pk).update(
            status="refused", finished_at=timezone.now()
        )
        again()


def test_a_request_starts_waiting_and_unsent(schools, cards, raw_request, refused):
    done = {"status": "signed", "finished_at": timezone.now()}
    for fields in (done, {"provider_ref": "made-up"}):
        ask = lambda f=fields: raw_request("subject", "t1", subject="math", **f)  # noqa: E731
        refused("signingrequest_starts_waiting", schools[0], ask)


def test_a_request_takes_no_card_once_it_is_sent(schools, cards, raw_request, refused):
    a = schools[0]
    with school_scope(a.pk):
        request = raw_request("subject", "t1", cards[0], subject="math")

    def add():
        SigningRequestCard.objects.create(
            school=a, request=request, card_id=cards[1], payload_sha256="0" * 64
        )

    refused("signingrequestcard_request_open", a, add)


def test_a_request_leaves_waiting_once_and_is_sent_once(schools, cards, raw_request, refused):
    a = schools[0]
    with school_scope(a.pk):
        request = raw_request("subject", "t1", cards[0], subject="math")
    row = SigningRequest.objects.filter(pk=request.pk)
    refused("signingrequest_lifecycle", a, lambda: row.update(provider_ref="ref-2"))
    refused("signingrequest_finished_when_not_waiting", a, lambda: row.update(status="refused"))
    with school_scope(a.pk):
        row.update(status="refused", finished_at=timezone.now())
    for change in (
        {"status": "waiting", "finished_at": None},
        {"status": "signed"},
        {"finished_at": timezone.now()},
    ):
        refused("signingrequest_lifecycle", a, lambda c=change: row.update(**c))


def test_a_request_is_signed_only_with_every_signature(
    schools, cards, raw_request, raw_signature, refused
):
    a = schools[0]
    with school_scope(a.pk):
        request = raw_request("subject", "t1", *cards, subject="math")
        empty = raw_request("subject", "t1", subject="pe")
    done = {"status": "signed", "finished_at": timezone.now()}

    def finish(asked, *signed):
        for card in signed:
            raw_signature(asked, card)
        SigningRequest.objects.filter(pk=asked.pk).update(**done)

    refused("signingrequest_signed_by_signatures", a, lambda: finish(empty))
    refused("signingrequest_signed_by_signatures", a, lambda: finish(request, cards[0]))
    with school_scope(a.pk):
        finish(request, *cards)


def test_a_request_with_a_signature_ends_only_signed(
    schools, cards, raw_request, raw_signature, refused
):
    a = schools[0]
    with school_scope(a.pk):
        request = raw_request("subject", "t1", *cards, subject="math")
        raw_signature(request, cards[0])
    row = SigningRequest.objects.filter(pk=request.pk)
    for status in ("refused", "failed", "expired"):
        end = lambda s=status: row.update(status=s, finished_at=timezone.now())  # noqa: E731
        refused("signingrequest_lifecycle", a, end)
    with school_scope(a.pk):
        raw_signature(request, cards[1])
        row.update(status="signed", finished_at=timezone.now())


# --- grants and Schools -----------------------------------------------------------------------


def test_signatures_and_requests_are_not_changed_or_deleted(schools, signers, cards, sign):
    a = schools[0]
    sign(cards[0], MATH)
    with school_scope(a.pk):
        SignerCredential.objects.create(
            school=a, membership=signers["t1"], provider="fake", credential_id="t1"
        )
    for write in (
        lambda: CardSignature.objects.update(value="x"),
        lambda: CardSignature.objects.update(signed_at=timezone.now()),
        lambda: CardSignature.objects.all().delete(),
        lambda: SigningRequestCard.objects.update(payload_sha256="1" * 64),
        lambda: SigningRequestCard.objects.all().delete(),
        lambda: SigningRequest.objects.update(member=signers["t3"]),
        lambda: SigningRequest.objects.update(created_at=timezone.now()),
        lambda: SigningRequest.objects.filter(status="none")._raw_delete("default"),
        lambda: SignerCredential.objects.update(membership=signers["t3"]),
        lambda: SignerCredential.objects.all().delete(),
    ):
        with pytest.raises(ProgrammingError, match="permission denied"):
            with school_scope(a.pk):
                write()


def test_a_signer_and_the_school_have_one_credential_each(schools, signers, refused):
    a = schools[0]

    def add(membership, account):
        return SignerCredential.objects.create(
            school=a, membership=membership, provider="fake", credential_id=account
        )

    for membership in (signers["t1"], None):
        with school_scope(a.pk):
            add(membership, f"first-{membership}")
        refused(
            "signercredential_one_per_signer",
            a,
            lambda m=membership: add(m, f"second-{m}"),
        )


def test_an_account_at_the_provider_belongs_to_one_signer(schools, signers, refused):
    a, b = schools

    def add(school, membership, provider="fake"):
        return SignerCredential.objects.create(
            school=school, membership=membership, provider=provider, credential_id="x"
        )

    with school_scope(a.pk):
        add(a, signers["t1"])
    for membership in (signers["t3"], None):
        refused("signercredential_one_signer_per_account", a, lambda m=membership: add(a, m))
    with school_scope(a.pk):
        add(a, None, provider="another")
    with school_scope(b.pk):
        add(b, None)


def test_another_school_sees_no_signing_and_signs_nothing_here(
    schools, cards, sign, raw_request, raw_signature
):
    a, b = schools
    sign(cards[0], MATH)
    with school_scope(a.pk):
        request = raw_request("subject", "t1", cards[0], subject="pe")
    with school_scope(b.pk):
        for model in (CardSignature, SigningRequest, SigningRequestCard, SignerCredential):
            assert not model.objects.exists()
        with pytest.raises(DatabaseError), transaction.atomic():
            raw_signature(request, cards[0])


# --- two writers ------------------------------------------------------------------------------


def test_the_last_two_subjects_signed_at_once_move_the_card(
    schools, signers, cards, raw_request, raw_signature, app_conn, lock_wait
):
    """Each writer alone would see the other's subject missing."""
    a, card = schools[0], cards[0]
    with school_scope(a.pk):
        math = raw_request("subject", "t1", card, subject="math")
        pe = raw_request("subject", "t1", card, subject="pe")
    insert = """
        INSERT INTO report_cards_cardsignature (school_id, card_id, step, subject_id, signer_id,
            request_id, payload_sha256, payload_format, value, certificate, provider)
        VALUES (%s, %s, 'subject', %s, %s, %s, repeat('0', 64), 'snapshot-json-1', 'x', 'x', 'fake')
    """
    params = [a.pk, card, signers["math"].pk, signers["t1"].pk, math.pk]

    def other():
        with school_scope(a.pk):
            return raw_signature(pe, card)

    behind(app_conn, lock_wait, a, insert, params, other)
    assert status_of(a, card) == "signing_homeroom"


def test_two_requests_at_once_for_one_card_leave_one(
    schools, signers, cards, raw_request, app_conn, lock_wait, refused
):
    a, card = schools[0], cards[0]
    with school_scope(a.pk):
        first = raw_request("subject", "t1", subject="math", ref="")
    insert = """
        INSERT INTO report_cards_signingrequestcard (school_id, request_id, card_id, payload_sha256)
        VALUES (%s, %s, %s, repeat('0', 64))
    """
    second = lambda: refused(  # noqa: E731
        "signingrequestcard_one_waiting",
        a,
        lambda: raw_request("subject", "t3", card, subject="math"),
    )
    behind(app_conn, lock_wait, a, insert, [a.pk, first.pk, card], second)
