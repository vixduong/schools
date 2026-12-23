"""Signing report cards through the API and the polling task, against the tests' provider
(docs/slices/1b-slice-6.md, Part B)."""

import hashlib
import json
import logging
from dataclasses import replace

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from django_tasks_db.models import DBTaskResult

from accounts.models import RoleAssignment
from audit.models import AuditEvent
from config.observability import JsonFormatter
from grades.tests.conftest import BOARD, DAY, HOMEROOM, SUBJECTS, TODAY, behind
from report_cards.models import (
    CardEvent,
    CardSignature,
    ReportCard,
    SignerCredential,
    SigningRequest,
)
from report_cards.signing import Expired, Failed, Refused, Signed, Waiting
from report_cards.tests.fake_provider import signed
from schools.tests.factories import make_student
from tenancy.rls import school_scope
from testing import B, enroll, owner_role, sign_in

T1, T3, PRINCIPAL = "t1@example.com", "t3@example.com", "principal@example.com"


def of_an_error(response):
    return response.status_code, response.json()


@pytest.fixture
def cards(ready, made, credentials):
    """7A's cards, An's and Bao's, by name."""
    return made()


@pytest.fixture
def asked(cards, ask):
    """The id of alice's or t1's waiting request, not sent yet."""

    def make(who=T1, step="subject", subject="math"):
        response = ask(who, step, subject)
        assert response.status_code == 201, response.content
        return response.json()["id"]

    return make


@pytest.fixture
def read(call, client_of):
    def get(pk, who=T1):
        return call(client_of(who), "get", f"signing-requests/{pk}/")

    return get


@pytest.fixture
def untouched(schools):
    """No signature is kept and every live card waits for its subject teachers."""

    def check():
        with school_scope(schools[0].pk):
            assert not CardSignature.objects.exists()
            live = ReportCard.objects.exclude(status="revoked")
            assert set(live.values_list("status", flat=True)) == {"signing_subjects"}

    return check


@pytest.fixture
def overdue(schools):
    """The request was made eleven minutes ago."""

    def make(pk):
        with owner_role(), school_scope(schools[0].pk), connection.cursor() as cursor:
            cursor.execute(
                "UPDATE report_cards_signingrequest SET created_at = now() - interval '11 minutes'"
                " WHERE id = %s",
                [pk],
            )

    return make


# --- the chain --------------------------------------------------------------------------------


def test_a_classs_cards_are_signed_step_by_step_until_issued(
    schools, cards, sign_all, card, provider
):
    pk = cards["An"]["id"]
    seen = [card(pk)["status"]]
    for step in ("subject", "homeroom", "principal", "school"):
        sign_all(step)
        seen.append(card(pk)["status"])
    assert seen == [
        "signing_subjects",
        "signing_homeroom",
        "signing_principal",
        "signing_school",
        "issued",
    ]
    detail = card(pk)
    assert [(s["step"], s["subject_name"], s["signer_name"]) for s in detail["signatures"]] == [
        *(("subject", "MATH" if s == "math" else "PE" if s == "pe" else s, T1) for s in SUBJECTS),
        ("homeroom", None, "Alice"),
        ("principal", None, "Principal"),
        ("school", None, "Principal"),
    ]
    assert all(s["signed_at"] for s in detail["signatures"])
    assert "SECRET" not in json.dumps(detail)
    assert ("issued", "Principal") in [(e["kind"], e["by_name"]) for e in detail["events"]]
    with school_scope(schools[0].pk):
        assert set(ReportCard.objects.values_list("status", flat=True)) == {"issued"}
        for row in CardSignature.objects.select_related("card"):
            assert (row.value, row.certificate) == (f"sig-{row.card.number}", "SECRET-cert")
            assert (row.provider, row.payload_format) == ("fake", "snapshot-json-1")


def test_everyone_signs_with_their_own_credential_and_the_school_with_its_own(
    cards, sign_all, provider
):
    sign_all("subject", "homeroom", "principal", "school")
    assert [credential for credential, _ in provider.asked] == [
        *["SECRET-t1"] * len(SUBJECTS),
        "SECRET-alice",
        "SECRET-principal",
        "SECRET-school",
    ]


def test_the_hash_sent_covers_the_subjects_part_or_the_whole_snapshot(
    schools, r, cards, sign_all, card, provider
):
    sign_all("subject", "homeroom")
    an = card(cards["An"]["id"])
    math = next(s for s in an["snapshot"]["subjects"] if s["subject"] == r["math"].pk)

    def sha(content):
        text = json.dumps(content, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        return hashlib.sha256(text.encode()).hexdigest()

    sent = [{d.key: d.sha256 for d in documents}[an["number"]] for _, documents in provider.asked]
    assert sent[0] == sha({"number": an["number"], "subject": math})
    assert sent[-1] == sha({"number": an["number"], "snapshot": an["snapshot"]})
    assert len(set(sent)) == len(sent)


def test_the_worker_sends_and_polls_a_request_carrying_ids_only(
    schools, cards, asked, turns, provider
):
    provider.answer = staticmethod(lambda documents: Waiting())
    pk = asked()
    ids = {"args": [], "kwargs": {"school_id": schools[0].pk, "request_id": pk}}
    (first,) = DBTaskResult.objects.all()
    assert (first.task_path, first.args_kwargs) == (
        "report_cards.tasks.poll_signing_request",
        ids,
    )
    assert provider.asked == []  # the request itself calls no provider
    before = timezone.now()
    assert turns(pk, 1) == "waiting"
    assert turns(pk, 1) == "waiting"
    later = list(DBTaskResult.objects.exclude(pk=first.pk))
    assert [row.args_kwargs for row in later] == [ids, ids]
    assert all(row.run_after > before for row in later)
    assert len(provider.asked) == 1
    provider.answer = staticmethod(signed)
    assert turns(pk, 1) == "signed"
    assert turns(pk, 1) == "signed"  # a turn too many does nothing
    assert DBTaskResult.objects.count() == 3


# --- who and when -----------------------------------------------------------------------------


@pytest.mark.parametrize(
    "who, step, subject, klass",
    [
        ("t2@example.com", "subject", "math", "7A"),  # teaches it in 7B
        (T3, "subject", "pe", "7A"),
        (HOMEROOM, "subject", "math", "7A"),
        (PRINCIPAL, "subject", "math", "7A"),
        (T1, "homeroom", None, "7A"),
        (HOMEROOM, "homeroom", None, "7B"),
        (PRINCIPAL, "homeroom", None, "7A"),
        (BOARD, "principal", None, "7A"),
        (HOMEROOM, "principal", None, "7A"),
        (BOARD, "school", None, "7A"),
        (T1, "school", None, "7A"),
    ],
)
def test_only_the_steps_own_signer_may_ask(cards, ask, who, step, subject, klass):
    assert ask(who, step, subject, klass).status_code == 403


def test_whoever_signs_no_step_reaches_nothing_of_signing(
    ready, credentials, guardian_of_an, admin_a, ask, call, client_of
):
    for who in ("admin-a@example.com", guardian_of_an, BOARD):
        assert ask(who, "homeroom").status_code == 403
        for path in ("report-cards/to-sign/", "signer-credential/", "signer-credential/school/"):
            assert call(client_of(who), "get", path).status_code == 403, (who, path)


def test_what_cannot_be_asked_for_now_is_refused_with_the_reason(
    schools, cards, ask, sign_all, asked, turns
):
    refusal = lambda code: (400, {"status": [code]})  # noqa: E731
    assert of_an_error(ask(HOMEROOM, "homeroom")) == refusal("wrong_step")
    assert of_an_error(ask(PRINCIPAL, "school")) == refusal("wrong_step")
    pk = asked()
    assert of_an_error(ask(T1, "subject", "math")) == refusal("already_waiting")
    assert of_an_error(ask(T3, "subject", "math")) == refusal("already_waiting")
    assert turns(pk) == "signed"
    assert of_an_error(ask(T1, "subject", "math")) == refusal("nothing_to_sign")
    assert of_an_error(ask(T1, "subject")) == (400, {"subject": ["required"]})
    assert of_an_error(ask(HOMEROOM, "homeroom", "math")) == (400, {"subject": ["not_for_step"]})
    with school_scope(schools[0].pk):
        SignerCredential.objects.filter(membership__isnull=False).update(provider="another")
    assert of_an_error(ask(T1, "subject", "pe")) == refusal("no_credential")


def test_a_member_without_a_credential_is_told_so(ready, made, principal, provider, ask):
    made()
    assert of_an_error(ask(T1, "subject", "math")) == (400, {"status": ["no_credential"]})


def test_two_requests_at_once_leave_one(schools, cards, ask, r, app_conn, lock_wait):
    a = schools[0]
    # one request over both cards, as the API makes it, in a transaction that is still open
    insert = f"""
        SELECT 1 FROM schools_schoolclass WHERE id = {r["7A"].pk} FOR NO KEY UPDATE;
        INSERT INTO report_cards_signingrequest (school_id, school_year_id, school_class_id, step,
            subject_id, member_id, provider, provider_ref, status)
        VALUES ({a.pk}, {r["year"].pk}, {r["7A"].pk}, 'subject', {r["math"].pk}, {r["t3"].pk},
            'fake', '', 'waiting');
        INSERT INTO report_cards_signingrequestcard (school_id, request_id, card_id, payload_sha256)
        SELECT school_id, (SELECT max(id) FROM report_cards_signingrequest), id, repeat('0', 64)
          FROM report_cards_reportcard
    """
    response = behind(app_conn, lock_wait, a, insert, None, lambda: ask(T1, "subject", "math"))
    assert of_an_error(response) == (400, {"status": ["already_waiting"]})


# --- the provider's answer --------------------------------------------------------------------


def changed(**fields):
    """The right answer with these fields of its first signature changed."""

    def answer(documents):
        first, *rest = signed(documents).signatures
        return Signed([replace(first, **fields), *rest])

    return answer


WRONG = {
    "missing": lambda documents: signed(documents[1:]),
    "none": lambda documents: Signed([]),
    "extra": lambda documents: signed([*documents, replace(documents[0], key="another")]),
    "twice": lambda documents: signed([*documents, documents[0]]),
    "one_twice": lambda documents: signed([documents[0], documents[0]]),
    "another_key": changed(key="another"),
    "another_hash": changed(sha256="1" * 64),
    "no_value": changed(value=""),
    "no_certificate": changed(certificate=" "),
    "value_not_text": changed(value=None),
    "not_an_answer": lambda documents: "SECRET",
    "nothing": lambda documents: None,
    "malformed": lambda documents: Signed(["SECRET"]),
}


@pytest.mark.parametrize("answer", WRONG.values(), ids=WRONG)
def test_an_answer_that_is_not_the_one_asked_for_fails_the_request(
    cards, asked, turns, read, untouched, provider, answer
):
    provider.answer = staticmethod(answer)
    pk = asked()
    with CaptureQueriesContext(connection) as queries:
        assert turns(pk) == "failed"
    # nor does it reach the database, whose own log would quote a refused row
    assert not [q for q in queries if q["sql"].startswith('INSERT INTO "report_cards_')]
    assert read(pk).json()["status"] == "failed"
    untouched()


def test_a_value_the_database_cannot_store_fails_the_request(
    cards, asked, turns, untouched, provider, caplog
):
    caplog.set_level(logging.INFO)
    provider.answer = staticmethod(changed(value="SECRET\x00"))
    assert turns(asked()) == "failed"
    untouched()
    assert "SECRET" not in caplog.text


@pytest.mark.parametrize(
    "answer, status", [(Refused(), "refused"), (Expired(), "expired"), (Failed(), "failed")]
)
def test_a_request_the_provider_ends_changes_no_card_and_may_be_asked_again(
    cards, asked, turns, untouched, provider, answer, status
):
    provider.answer = staticmethod(lambda documents: answer)
    assert turns(asked()) == status
    untouched()
    provider.answer = staticmethod(signed)
    assert turns(asked()) == "signed"


@pytest.mark.parametrize("method", ["request", "result"])
def test_a_providers_exception_fails_the_request_and_is_kept_nowhere(
    schools, cards, asked, turns, read, untouched, provider, monkeypatch, caplog, method
):
    class ProviderDown(Exception):
        pass

    def fail(*args):
        raise ProviderDown("SECRET of alice@example.com")

    caplog.set_level(logging.DEBUG)
    monkeypatch.setattr(provider, method, fail)
    pk = asked()
    assert turns(pk) == "failed"
    untouched()
    assert "SECRET" not in read(pk).content.decode()
    lines = [JsonFormatter().format(record) for record in caplog.records]
    ours = [line for line in lines if "report_cards" in json.loads(line)["logger"]]
    assert len(ours) == 1 and "ProviderDown" in ours[0]
    assert not [line for line in lines if "SECRET" in line and "django.db" not in line]


@pytest.mark.parametrize("ref", [None, "", "x" * 201, 7])
def test_a_reference_that_is_none_fails_the_request(
    cards, asked, turns, provider, monkeypatch, ref
):
    monkeypatch.setattr(provider, "request", lambda self, *args: ref)
    assert turns(asked(), 1) == "failed"


def test_a_provider_taken_away_or_changed_while_a_request_waits_fails_it(
    cards, asked, turns, provider, monkeypatch, settings
):
    first, second = asked(), asked(subject="pe")
    monkeypatch.setattr(provider, "name", "another")
    assert turns(first, 1) == "failed"
    settings.SIGNING_PROVIDER = ""
    assert turns(second, 1) == "failed"
    assert provider.asked == []


def test_a_card_revoked_while_a_request_waits_fails_the_whole_request(
    cards, asked, turns, revoke, untouched
):
    pk = asked()
    assert turns(pk, 1) == "waiting"
    assert revoke(cards["An"]["id"]).status_code == 200
    assert turns(pk, 1) == "failed"
    untouched()


def test_a_teacher_who_stopped_teaching_the_class_while_a_request_waits_does_not_sign(
    schools, r, cards, asked, turns, untouched
):
    pk = asked()
    with school_scope(schools[0].pk):
        RoleAssignment.objects.filter(membership=r["t1"], subject=r["math"]).update(
            valid_to=TODAY - DAY
        )
    with CaptureQueriesContext(connection) as queries:
        assert turns(pk) == "failed"
    assert not [q for q in queries if q["sql"].startswith('INSERT INTO "report_cards_')]
    untouched()


def test_what_the_task_would_let_through_the_database_refuses(
    schools, r, cards, asked, turns, untouched, provider, monkeypatch, caplog
):
    caplog.set_level(logging.INFO)
    monkeypatch.setattr("report_cards.signing.may_sign", lambda *args: True)
    provider.answer = staticmethod(changed(value="SECRET"))
    pk = asked()
    with school_scope(schools[0].pk):
        RoleAssignment.objects.filter(membership=r["t1"]).update(valid_to=TODAY - DAY)
    assert turns(pk) == "failed"
    untouched()
    assert "IntegrityError" in caplog.text and "SECRET" not in caplog.text


# --- ten minutes ------------------------------------------------------------------------------


def test_a_request_without_an_answer_expires_after_ten_minutes(
    cards, asked, turns, overdue, read, untouched, provider
):
    pk = asked()
    assert turns(pk, 1) == "waiting"
    overdue(pk)
    assert turns(pk, 1) == "expired"  # the answer that is there by now comes too late
    untouched()


def test_a_request_the_worker_lost_expires_when_read_and_when_asked_again(
    cards, asked, ask, overdue, read, schools
):
    first, second = asked(), asked(subject="pe")
    overdue(first)
    overdue(second)
    assert read(first).json()["status"] == "expired"
    assert ask(T1, "subject", "pe").status_code == 201
    with school_scope(schools[0].pk):
        assert SigningRequest.objects.get(pk=second).status == "expired"


# --- reading ----------------------------------------------------------------------------------


def test_only_the_one_who_asked_reads_a_request(schools, r, cards, asked, read, admin_b, provider):
    pk = asked()
    body = read(pk).json()
    created = body.pop("created_at")
    assert created and body == {
        "id": pk,
        "school_class": r["7A"].pk,
        "step": "subject",
        "subject": r["math"].pk,
        "status": "waiting",
        "finished_at": None,
    }
    for who in (T3, HOMEROOM, PRINCIPAL):
        assert read(pk, who).status_code == 404
    client = sign_in(B, "admin-b@example.com")
    assert client.get(f"/api/setup/signing-requests/{pk}/", HTTP_HOST=B).status_code == 404


@pytest.fixture
def to_sign(call, client_of):
    def get(who):
        response = call(client_of(who), "get", "report-cards/to-sign/")
        assert response.status_code == 200, response.content
        return response.json()

    return get


def test_a_subject_teacher_is_shown_only_the_part_they_sign(
    schools, r, cards, asked, turns, to_sign, card
):
    found = to_sign(T1)
    assert [(e["class_name"], e["step"], e["subject_name"]) for e in found] == [
        ("7A", "subject", name) for name in ("MATH", "PE", *(s for s in SUBJECTS if s[0] == "s"))
    ]
    math = found[0]
    assert (math["school_class"], math["subject"], math["waiting"]) == (
        r["7A"].pk,
        r["math"].pk,
        None,
    )
    assert [c["student_name"] for c in math["cards"]] == ["An", "Bao"]
    snapshot = card(cards["Bao"]["id"])["snapshot"]
    part = next(s for s in snapshot["subjects"] if s["subject"] == r["math"].pk)
    assert math["cards"][1] == {
        "id": cards["Bao"]["id"],
        "student": r["bao"].pk,
        "student_name": "Bao",
        "subject_result": part,
        "year_result": None,
    }
    assert [(e["step"], e["subject_name"]) for e in to_sign(T3)] == [("subject", "MATH")]
    assert to_sign(HOMEROOM) == to_sign(PRINCIPAL) == []

    pk = asked()
    assert (to_sign(T1)[0]["waiting"], to_sign(T1)[0]["cards"]) == (pk, [])
    assert to_sign(T3) == []  # another teacher's request holds them
    assert turns(pk) == "signed"
    assert [e["subject_name"] for e in to_sign(T1)][0] == "PE"
    with school_scope(schools[0].pk):
        assert not CardEvent.objects.filter(kind="viewed", by=r["t1"]).exists()


def test_the_later_steps_are_shown_the_year_and_only_to_their_signer(
    r, cards, sign_all, to_sign, card
):
    sign_all("subject")
    (entry,) = to_sign(HOMEROOM)
    assert (entry["class_name"], entry["step"], entry["subject"]) == ("7A", "homeroom", None)
    year = card(cards["An"]["id"])["snapshot"]["year"]
    an = entry["cards"][0]
    assert (an["student_name"], an["subject_result"], an["year_result"]) == ("An", None, year)
    assert "national_id" not in json.dumps(entry)
    assert to_sign(T1) == to_sign(PRINCIPAL) == []
    sign_all("homeroom")
    assert [e["step"] for e in to_sign(PRINCIPAL)] == ["principal"]
    sign_all("principal")
    assert [e["step"] for e in to_sign(PRINCIPAL)] == ["school"]
    assert to_sign(HOMEROOM) == []


def test_the_class_list_says_which_subjects_are_signed(r, cards, asked, turns, call, client_of):
    turns(asked())
    path = f"report-cards/?school_class={r['7A'].pk}"
    for row in call(client_of(BOARD), "get", path).json()["cards"]:
        assert len(row["subjects"]) == len(SUBJECTS)
        assert [s["subject_name"] for s in row["subjects"] if s["signed"]] == ["MATH"]


# --- credentials ------------------------------------------------------------------------------


def test_a_signer_enters_their_own_credential_and_sees_only_that(
    schools, signers, provider, call, client_of
):
    own = lambda who, method="get", body=None: call(  # noqa: E731
        client_of(who), method, "signer-credential/", body
    )
    assert own(T1).json() == {"provider": "fake", "credential_id": None}
    response = own(T1, "put", {"credential_id": " t1-account "})
    assert (response.status_code, response.json()) == (
        200,
        {"provider": "fake", "credential_id": "t1-account"},
    )
    assert own(T1, "put", {"credential_id": "t1-new"}).json()["credential_id"] == "t1-new"
    assert own(T1).json()["credential_id"] == "t1-new"
    assert own(HOMEROOM).json()["credential_id"] is None
    assert own(T1, "put", {"credential_id": " "}).status_code == 400
    with school_scope(schools[0].pk):
        (row,) = SignerCredential.objects.all()
        assert (row.membership_id, row.provider) == (signers["t1"].pk, "fake")


def test_the_schools_credential_is_the_principals_or_delegates_to_enter(
    schools, signers, provider, call, client_of
):
    path, body = "signer-credential/school/", {"credential_id": "school-account"}
    for who in (T1, HOMEROOM, BOARD):
        assert call(client_of(who), "get", path).status_code == 403
        assert call(client_of(who), "put", path, body).status_code == 403
    assert call(client_of(PRINCIPAL), "put", path, body).status_code == 200
    assert call(client_of(PRINCIPAL), "get", path).json()["credential_id"] == "school-account"
    assert call(client_of(PRINCIPAL), "get", "signer-credential/").json()["credential_id"] is None
    with school_scope(schools[0].pk):
        assert [row.membership_id for row in SignerCredential.objects.all()] == [None]


# --- the logs ---------------------------------------------------------------------------------


def test_no_log_holds_what_the_provider_was_told_or_answered(
    schools, cards, sign_all, call, client_of, caplog
):
    caplog.set_level(logging.INFO)
    sign_all("subject", "homeroom", "principal", "school")
    call(client_of(T1), "put", "signer-credential/", {"credential_id": "SECRET-new"})
    with school_scope(schools[0].pk):
        rows = list(AuditEvent.objects.filter(target_table__startswith="report_cards_"))
        t1 = SignerCredential.objects.get(credential_id="SECRET-new")
    (change,) = [row for row in rows if row.action == "signer_credential.changed"]
    assert (change.target_id, change.actor_membership_id) == (t1.pk, t1.membership_id)
    tables = {row.target_table.removeprefix("report_cards_") for row in rows}
    assert {"cardsignature", "signingrequest", "signercredential"} <= tables
    keys = {key for row in rows for key in row.details}
    hidden = {"value", "certificate", "payload_sha256", "provider_ref", "credential_id"}
    assert not keys & {*hidden, "snapshot", "snapshot_sha256"}
    assert {"signer_id", "step", "request_id", "member_id"} <= keys
    assert "SECRET" not in json.dumps([row.details for row in rows])
    assert "SECRET" not in caplog.text
    # the task table has no School: ids only
    assert "SECRET" not in str(list(DBTaskResult.objects.values()))


# --- cost -------------------------------------------------------------------------------------


def test_the_query_counts_of_signing_do_not_grow_with_the_students(
    schools, r, make_books, rate, lock, board_member, make, revoke, credentials, call, client_of
):
    a, names = schools[0], ["an", "bao"]
    with school_scope(a.pk):
        for n in range(6):
            r[f"n{n}"] = make_student(a, f"New {n}")
            enroll(a, r[f"n{n}"], r["7A"])
            names.append(f"n{n}")
    make_books("hk1", "hk2")
    rate("good", *names)
    lock("hk1", "hk2")
    body = {"school_class": r["7A"].pk, "step": "subject"}
    paths = {
        "to-sign": (T1, "get", "report-cards/to-sign/", None),
        "list": (BOARD, "get", f"report-cards/?school_class={r['7A'].pk}", None),
    }

    def counts(subject):
        found = {}
        ask = (T1, "post", "signing-requests/", {**body, "subject": r[subject].pk})
        for name, (who, method, path, data) in {**paths, "ask": ask}.items():
            client = client_of(who)
            with CaptureQueriesContext(connection) as queries:
                response = call(client, method, path, data)
            assert response.status_code in (200, 201), response.content
            found[name] = len(queries)
        return found

    cards = make().json()["cards"]
    many = counts("math")
    for card in cards[2:]:
        assert revoke(card["id"]).status_code == 200
    few = counts("pe")
    # one insert per card of the request
    assert many["to-sign"] == few["to-sign"] and many["list"] == few["list"]
    assert many["ask"] == few["ask"]
