"""Building report card files and downloading them (docs/slices/1b-slice-7.md, Part A): the
task, the counts, who may do what, the events, and the database's own rules."""

import hashlib
import io
import logging
import zipfile

import pytest
from django.core.management import call_command
from django.db import transaction
from django.db.models.fields.files import FieldFile

from audit.models import AuditEvent
from report_cards import pdf, xml
from report_cards.models import CardEvent, CardFile
from report_cards.tasks import build_class_files
from report_cards.tests.conftest import BOARD, HOMEROOM
from tenancy.rls import school_scope
from testing import B, sign_in

ADMIN = "admin-a@example.com"


@pytest.fixture
def pdfs(monkeypatch):
    """A PDF builder that needs no Pango; `test_pdf.py` has the real one."""
    monkeypatch.setattr(pdf, "available", lambda: True)
    monkeypatch.setattr(pdf, "build", lambda card, signatures: b"%PDF-stub " + card.number.bytes)


@pytest.fixture
def build(schools, r):
    """`build()`: one run of the task over 7A; what it returns."""
    return lambda: build_class_files.func(school_id=schools[0].pk, class_id=r["7A"].pk)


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
    "who, may_build, may_download",
    [
        (ADMIN, True, False),
        (BOARD, True, True),
        (HOMEROOM, False, True),
        ("t1@example.com", False, False),
    ],
)
def test_who_builds_and_who_downloads(
    r, admin_a, issued, pdfs, build, call, client_of, get, who, may_build, may_download
):
    build()
    klass = r["7A"].pk
    body = {"school_class": klass}
    asked = [
        call(client_of(who), "post", "report-cards/build-files/", body),
        get(who, f"build-files/?school_class={klass}"),
    ]
    assert [x.status_code for x in asked] == ([202, 200] if may_build else [403, 403])
    downloads = [
        get(who, f"{issued['An']}/files/xml/"),
        get(who, f"files/?school_class={klass}&kind=pdf"),
    ]
    assert [x.status_code for x in downloads] == ([200, 200] if may_download else [403, 403])


def test_a_download_is_an_attachment_and_one_event(schools, issued, pdfs, build, get, frozen):
    build()
    card, signatures = frozen(issued["An"])
    response = get(HOMEROOM, f"{card.pk}/files/xml/")
    assert b"".join(response.streaming_content) == xml.build(card, signatures)
    assert response["Content-Type"] == "application/xml"
    assert response["Content-Disposition"] == f'attachment; filename="{card.number}.xml"'
    assert response["X-Content-Type-Options"] == "nosniff"
    assert response["Content-Security-Policy"] == "sandbox"
    assert response["Cache-Control"] == "no-store"
    events = get(BOARD, f"{card.pk}/").json()["events"]
    downloaded = [e for e in events if e["kind"] == "downloaded"]
    assert [(e["file_kind"], e["by_name"]) for e in downloaded] == [("xml", "Alice")]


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
    assert get(BOARD, f"{issued['An']}/files/pdf/").status_code == 404
    assert get(BOARD, f"{issued['An']}/files/doc/").status_code == 404
    assert get(BOARD, f"files/?school_class={r['7A'].pk}&kind=pdf").status_code == 404
    assert get(BOARD, f"files/?school_class={r['7A'].pk}&kind=doc").status_code == 400
    with school_scope(schools[0].pk):
        assert not CardEvent.objects.filter(kind="downloaded").exists()


def test_another_school_finds_no_file_and_builds_nothing(
    schools, r, issued, pdfs, build, files, admin_b
):
    build()
    client = sign_in(B, "admin-b@example.com")
    klass = r["7A"].pk
    for path in (
        f"{issued['An']}/files/pdf/",
        f"files/?school_class={klass}&kind=pdf",
        f"build-files/?school_class={klass}",
    ):
        response = client.get(f"/api/setup/report-cards/{path}", HTTP_HOST=B)
        assert response.status_code in (400, 403, 404), (path, response.status_code)
    assert build_class_files.func(school_id=schools[1].pk, class_id=klass) == {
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
