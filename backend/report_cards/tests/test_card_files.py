"""Building report card files and downloading them (docs/slices/1b-slice-7.md, Part A): the
task, the counts, who may do what, the events, and the database's own rules."""

import hashlib
import io
import logging
import threading
import zipfile
from contextlib import contextmanager

import pytest
from django.core.files.storage import FileSystemStorage
from django.core.management import call_command
from django.db import OperationalError, connections, transaction
from django.db.models.fields.files import FieldFile
from django_tasks_db.models import DBTaskResult

from accounts.models import Membership
from audit.models import AuditEvent
from report_cards import pdf, tasks, xml
from report_cards.models import CardEvent, CardFile
from report_cards.tasks import build_class_files, poll_signing_request
from report_cards.tests.conftest import BOARD, HOMEROOM
from tenancy.rls import school_scope
from testing import B, make_account, member, sign_in

ADMIN = "admin-a@example.com"


@pytest.fixture
def pdfs(monkeypatch):
    """A PDF builder that needs no Pango; `test_pdf.py` has the real one."""
    monkeypatch.setattr(pdf, "available", lambda: True)
    monkeypatch.setattr(pdf, "build", lambda card, signatures: b"%PDF-stub " + card.number.bytes)


@pytest.fixture
def build(schools, r):
    """`build()`: one run of the task over 7A; what it returns."""
    return lambda: build_class_files.func(
        school_id=schools[0].pk, class_id=r["7A"].pk, member_id=r["t1"].pk
    )


@pytest.fixture
def files(schools):
    """`files()`: {(card id, kind): CardFile}."""

    def all_():
        with school_scope(schools[0].pk):
            return {(f.card_id, f.kind): f for f in CardFile.objects.all()}

    return all_


def stored(root):
    return sorted(p.relative_to(root).as_posix() for p in root.rglob("*") if p.is_file())


@pytest.fixture
def get(call, client_of):
    """`get(who, "files/?school_class=1")` under `report-cards/`."""
    return lambda who, path: call(client_of(who), "get", f"report-cards/{path}")


@pytest.fixture
def counts(r, get, admin_a):
    """`counts()`: what the School admin is told of 7A's files."""

    def read(who=ADMIN):
        response = get(who, f"build-files/?school_class={r['7A'].pk}")
        assert response.status_code == 200, response.content
        return response.json()

    return read


def work():
    """The real worker, over everything queued."""
    call_command("db_worker", batch=True, reload=False, startup_delay=False, interval=0)


# --- building ---------------------------------------------------------------------------------


def test_the_task_builds_an_xml_and_a_pdf_of_each_issued_card(
    schools, issued, pdfs, build, files, files_root, frozen
):
    assert build() == {"built": 2, "failed": 0}
    made = files()
    assert set(made) == {(pk, kind) for pk in issued.values() for kind in ("xml", "pdf")}
    card, signatures = frozen(issued["An"])
    for kind in ("xml", "pdf"):
        record = made[card.pk, kind]
        assert record.file.name == f"{schools[0].pk}/report-cards/{card.number}.{kind}"
        content = (files_root / record.file.name).read_bytes()
        assert hashlib.sha256(content).hexdigest() == record.sha256
    assert (files_root / made[card.pk, "xml"].file.name).read_bytes() == xml.build(card, signatures)


def test_running_it_again_builds_only_what_is_missing(issued, pdfs, build, files, files_root):
    build()
    first = {key: f.pk for key, f in files().items()}
    names = stored(files_root)
    assert build() == {"built": 2, "failed": 0}
    assert {key: f.pk for key, f in files().items()} == first and stored(files_root) == names


def test_a_card_that_is_not_issued_gets_no_file(ready, made, files_root, pdfs, build, files):
    made()
    assert build() == {"built": 0, "failed": 0}
    assert files() == {} and stored(files_root) == []


def test_one_failing_card_does_not_stop_the_others_and_the_log_names_nobody(
    issued, pdfs, build, files, monkeypatch, caplog
):
    real = xml.build

    def fail_for_an(card, signatures):
        if card.pk == issued["An"]:
            raise ValueError("SECRET An 01/05/2012")
        return real(card, signatures)

    monkeypatch.setattr(xml, "build", fail_for_an)
    caplog.set_level(logging.DEBUG)
    assert build() == {"built": 1, "failed": 1}
    assert set(files()) == {
        (issued["An"], "pdf"),
        (issued["Bao"], "xml"),
        (issued["Bao"], "pdf"),
    }
    ours = [r.getMessage() for r in caplog.records if r.name.startswith("report_cards")]
    assert f"report card {issued['An']}: no xml file (ValueError)" in ours
    assert not any("SECRET" in line or "Bao" in line or "Chăm" in line for line in ours)


def test_without_pango_the_xml_is_built_and_the_pdf_reported_failed(
    issued, build, files, monkeypatch, caplog
):
    def missing():
        raise pdf.Unavailable

    monkeypatch.setattr(pdf, "weasyprint", missing)
    assert build() == {"built": 0, "failed": 2}
    assert {kind for _, kind in files()} == {"xml"}
    warnings = [r for r in caplog.records if r.name.startswith("report_cards")]
    assert any("Pango" in r.getMessage() for r in warnings)
    assert not any(r.exc_info for r in warnings)


def test_a_file_whose_row_fails_is_removed(issued, pdfs, build, files, files_root, monkeypatch):
    def fail(self, *args, **kwargs):
        raise RuntimeError

    monkeypatch.setattr(CardFile, "save", fail)
    assert build() == {"built": 0, "failed": 2}
    assert files() == {} and stored(files_root) == []


def test_a_file_that_cannot_be_removed_stops_no_other_card(
    issued, pdfs, build, monkeypatch, caplog
):
    def fail(self, *args, **kwargs):
        raise OSError("SECRET")

    monkeypatch.setattr(CardFile, "save", fail)
    monkeypatch.setattr(FieldFile, "delete", fail)
    assert build() == {"built": 0, "failed": 2}
    ours = [r.getMessage() for r in caplog.records if r.name.startswith("report_cards")]
    assert any("left in storage (OSError)" in line for line in ours)
    assert not any("SECRET" in line for line in ours)


def lost_answers(monkeypatch, look_fails=False):
    """Every commit that wrote a file row happens, and then its answer is lost; with
    `look_fails` the next transaction cannot be opened either."""
    scope, save, state = tasks.school_scope, CardFile.save, {}

    def saved(self, *args, **kwargs):
        save(self, *args, **kwargs)
        state["wrote"] = True

    @contextmanager
    def lossy(school_id):
        if state.pop("down", False):
            raise OperationalError("SECRET")
        with scope(school_id):
            yield
        if state.pop("wrote", False):
            state["down"] = look_fails
            raise OperationalError("SECRET")

    monkeypatch.setattr(CardFile, "save", saved)
    monkeypatch.setattr(tasks, "school_scope", lossy)


@pytest.mark.parametrize(
    "look_fails, counted",
    [(False, {"built": 2, "failed": 0}), (True, {"built": 0, "failed": 2})],
)
def test_a_lost_commit_answer_leaves_every_row_its_file(
    issued, pdfs, build, files, files_root, monkeypatch, caplog, look_fails, counted
):
    with monkeypatch.context() as lost:
        lost_answers(lost, look_fails)
        assert build() == counted
    assert sorted(f.file.name for f in files().values()) == stored(files_root)
    assert len(stored(files_root)) == 4
    ours = [r.getMessage() for r in caplog.records if r.name.startswith("report_cards")]
    left = [line for line in ours if "left in storage (OperationalError)" in line]
    assert len(left) == (4 if look_fails else 0)
    assert not any("SECRET" in line for line in ours)


def test_a_write_that_fails_midway_is_logged(issued, pdfs, build, files_root, monkeypatch, caplog):
    def half(self, name, content):
        path = files_root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content.read()[:5])
        raise OSError("SECRET")

    monkeypatch.setattr(FileSystemStorage, "_save", half)
    assert build() == {"built": 0, "failed": 2}
    ours = [r.getMessage() for r in caplog.records if r.name.startswith("report_cards")]
    for card in issued.values():
        for kind in ("xml", "pdf"):
            assert f"report card {card}: part of a {kind} file may be left in storage" in ours
    assert not any("SECRET" in line for line in ours)


def test_two_builds_at_once_take_turns_on_a_card(issued, pdfs, build, files_root, monkeypatch):
    make, inside, release, results = xml.build, threading.Event(), threading.Event(), []

    def held(card, signatures):
        if not inside.is_set():  # the first build stops here, holding its card
            inside.set()
            release.wait(10)
        return make(card, signatures)

    def run():
        try:
            results.append(build())
        finally:
            connections.close_all()

    monkeypatch.setattr(xml, "build", held)
    first, second = threading.Thread(target=run), threading.Thread(target=run)
    first.start()
    assert inside.wait(10)
    second.start()
    second.join(2)  # waits for the card; without its lock it would build past the first
    release.set()
    first.join(10)
    second.join(10)
    assert results == [{"built": 2, "failed": 0}] * 2
    assert len(stored(files_root)) == 4


def test_a_queued_build_does_not_hold_back_a_signing_poll(schools, r):
    build_class_files.enqueue(school_id=schools[0].pk, class_id=r["7A"].pk, member_id=r["t1"].pk)
    poll_signing_request.enqueue(school_id=schools[0].pk, request_id=0)
    work()
    taken = DBTaskResult.objects.order_by("started_at").values_list("task_path", flat=True)
    assert list(taken) == [poll_signing_request.module_path, build_class_files.module_path]


def test_the_audit_log_names_who_asked_for_the_build(schools, r, issued, pdfs, call, client_of):
    body = {"school_class": r["7A"].pk}
    call(client_of(BOARD), "post", "report-cards/build-files/", body)
    work()
    with school_scope(schools[0].pk):
        asked = Membership.objects.get(account__email=BOARD)
        events = AuditEvent.objects.filter(target_table="report_cards_cardfile")
        assert [(e.actor, e.actor_membership_id) for e in events] == [("member", asked.pk)] * 4


def test_a_revoked_cards_files_stay_readable_and_the_new_card_gets_its_own(
    issued, pdfs, build, files, made, revoke, sign_all, get
):
    build()
    for pk in issued.values():
        revoke(pk)
    again = made()["An"]["id"]
    sign_all("subject", "homeroom", "principal", "school")
    assert build() == {"built": 2, "failed": 0}
    assert {(issued["An"], "pdf"), (again, "pdf")} <= set(files())
    assert get(BOARD, f"{issued['An']}/files/pdf/").status_code == 200


# --- the API ----------------------------------------------------------------------------------


def test_the_school_admin_starts_a_build_and_is_told_counts_only(
    r, issued, pdfs, call, admin, counts
):
    assert counts() == {"issued": 2, "built": 0, "failed": 0}
    response = call(admin, "post", "report-cards/build-files/", {"school_class": r["7A"].pk})
    assert (response.status_code, response.json()) == (
        202,
        {"issued": 2, "built": 0, "failed": 0},
    )
    work()
    assert counts() == counts(BOARD) == {"issued": 2, "built": 2, "failed": 0}


def test_the_counts_say_what_the_last_build_could_not_build(
    r, issued, pdfs, call, admin, counts, monkeypatch
):
    def fail(card, signatures):
        raise ValueError

    body = {"school_class": r["7A"].pk}
    with monkeypatch.context() as broken:
        broken.setattr(pdf, "build", fail)
        call(admin, "post", "report-cards/build-files/", body)
        work()
        assert counts() == {"issued": 2, "built": 0, "failed": 2}
    call(admin, "post", "report-cards/build-files/", body)
    assert counts() == {"issued": 2, "built": 0, "failed": 0}  # queued, nothing has failed yet
    work()
    assert counts() == {"issued": 2, "built": 2, "failed": 0}


@pytest.mark.parametrize(
    "who, may_build, may_pdf, may_xml",
    [
        (ADMIN, True, False, False),
        (BOARD, True, True, True),
        (HOMEROOM, False, True, False),
        ("t1@example.com", False, False, False),
        ("t3@example.com", False, False, False),  # the homeroom teacher of 7B
    ],
)
def test_who_builds_and_who_downloads(
    r,
    admin_a,
    homeroom_7b,
    issued,
    pdfs,
    build,
    call,
    client_of,
    get,
    who,
    may_build,
    may_pdf,
    may_xml,
):
    build()
    klass = r["7A"].pk
    body = {"school_class": klass}
    asked = [
        call(client_of(who), "post", "report-cards/build-files/", body),
        get(who, f"build-files/?school_class={klass}"),
    ]
    assert [x.status_code for x in asked] == ([202, 200] if may_build else [403, 403])
    for kind, may in (("pdf", may_pdf), ("xml", may_xml)):
        downloads = [
            get(who, f"{issued['An']}/files/{kind}/"),
            get(who, f"files/?school_class={klass}&kind={kind}"),
        ]
        assert [x.status_code for x in downloads] == ([200, 200] if may else [403, 403]), kind


def test_a_download_is_an_attachment_and_one_event(schools, issued, pdfs, build, get, frozen):
    build()
    card, signatures = frozen(issued["An"])
    response = get(BOARD, f"{card.pk}/files/xml/")
    assert b"".join(response.streaming_content) == xml.build(card, signatures)
    assert response["Content-Type"] == "application/xml"
    assert response["Content-Disposition"] == f'attachment; filename="{card.number}.xml"'
    assert response["X-Content-Type-Options"] == "nosniff"
    assert response["Content-Security-Policy"] == "sandbox"
    assert response["Cache-Control"] == "no-store"
    events = get(BOARD, f"{card.pk}/").json()["events"]
    downloaded = [e for e in events if e["kind"] == "downloaded"]
    assert [(e["file_kind"], e["by_name"]) for e in downloaded] == [("xml", "Board")]


def test_a_class_zip_holds_the_issued_cards_files_with_an_event_each(
    schools, r, issued, pdfs, build, get, revoke, frozen
):
    build()
    revoke(issued["Bao"])
    response = get(BOARD, f"files/?school_class={r['7A'].pk}&kind=pdf")
    assert response.status_code == 200, response.content
    assert response["Content-Type"] == "application/zip"
    assert response["Content-Disposition"].startswith("attachment")
    assert response["Cache-Control"] == "no-store"
    card, _ = frozen(issued["An"])
    archive = zipfile.ZipFile(io.BytesIO(b"".join(response.streaming_content)))
    assert archive.namelist() == [f"{card.number}.pdf"]
    assert archive.read(f"{card.number}.pdf") == b"%PDF-stub " + card.number.bytes
    with school_scope(schools[0].pk):
        downloaded = CardEvent.objects.filter(kind="downloaded")
        assert [(e.card_id, e.file_kind) for e in downloaded] == [(issued["An"], "pdf")]


def test_nothing_to_download_is_404_and_leaves_no_event(schools, r, issued, get):
    # Refused before any file is looked for: nothing tells a homeroom teacher there is none.
    assert get(HOMEROOM, f"{issued['An']}/files/xml/").status_code == 403
    assert get(HOMEROOM, f"files/?school_class={r['7A'].pk}&kind=xml").status_code == 403
    assert get(BOARD, f"{issued['An']}/files/pdf/").status_code == 404
    assert get(BOARD, f"{issued['An']}/files/doc/").status_code == 404
    assert get(BOARD, f"files/?school_class={r['7A'].pk}&kind=pdf").status_code == 404
    assert get(BOARD, f"files/?school_class={r['7A'].pk}&kind=doc").status_code == 400
    with school_scope(schools[0].pk):
        assert not CardEvent.objects.filter(kind="downloaded").exists()


def test_another_school_finds_no_file_and_builds_nothing(schools, r, issued, pdfs, build, files):
    build()
    account = make_account("board-b@example.com")
    board = member(schools[1], account, "principal_board")
    client = sign_in(B, "board-b@example.com")
    klass = r["7A"].pk
    for path, code in (
        (f"{issued['An']}/files/pdf/", 404),
        (f"{issued['An']}/files/xml/", 404),
        (f"files/?school_class={klass}&kind=pdf", 400),
        (f"build-files/?school_class={klass}", 400),
    ):
        response = client.get(f"/api/setup/report-cards/{path}", HTTP_HOST=B)
        assert response.status_code == code, (path, response.status_code)
    assert build_class_files.func(school_id=schools[1].pk, class_id=klass, member_id=board.pk) == {
        "built": 0,
        "failed": 0,
    }
    with school_scope(schools[1].pk):
        assert not CardFile.objects.exists()


# --- the database's own rules -----------------------------------------------------------------


@pytest.fixture
def raw_file(schools):
    def insert(card, kind="pdf", **fields):
        return CardFile.objects.create(
            school=schools[0],
            card_id=card,
            kind=kind,
            **{"file": "x", "sha256": "0" * 64, **fields},
        )

    return insert


def test_a_file_is_added_only_to_an_issued_card(schools, ready, made, refused, raw_file):
    pk = made()["An"]["id"]
    refused("cardfile_card_issued", schools[0], lambda: raw_file(pk))


def test_a_card_has_one_file_of_a_kind(schools, issued, refused, raw_file):
    with school_scope(schools[0].pk):
        raw_file(issued["An"])
    refused("cardfile_once_per_card_and_kind", schools[0], lambda: raw_file(issued["An"]))
    refused("cardfile_kind_is_known", schools[0], lambda: raw_file(issued["An"], "doc"))
    refused("cardfile_sha256_is_hex", schools[0], lambda: raw_file(issued["Bao"], sha256="x"))


def test_an_event_names_a_file_kind_when_and_only_when_it_is_a_download(
    schools, issued, refused, raw_event
):
    pk, rule = issued["An"], "cardevent_file_when_downloaded"
    refused(rule, schools[0], lambda: raw_event(pk, "downloaded"))
    refused(rule, schools[0], lambda: raw_event(pk, "viewed", file_kind="pdf"))


def test_a_file_cannot_be_changed_or_removed(schools, issued, raw_file):
    with school_scope(schools[0].pk):
        raw_file(issued["An"])
    for change in (lambda: CardFile.objects.update(sha256="1" * 64), CardFile.objects.all().delete):
        with pytest.raises(Exception, match="permission denied"), school_scope(schools[0].pk):
            with transaction.atomic():
                change()


def test_the_audit_log_has_the_file_but_neither_its_path_nor_its_hash(schools, issued, raw_file):
    with school_scope(schools[0].pk):
        raw_file(issued["An"])
        (event,) = AuditEvent.objects.filter(target_table="report_cards_cardfile")
    assert {"card_id", "kind"} <= set(event.details)
    assert not {"file", "sha256"} & set(event.details)
