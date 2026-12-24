"""Uploading and reading the figures and the files of subject blocks, and naming them in a question,
as the app role. Images: test_image_api.py."""

import hashlib

import pytest
from django.http import HttpRequest

from content.models import ContentFigure, ContentFile
from online_tests.tests.conftest import block_document, text_document
from tenancy.rls import school_scope
from testing import B

from .pictures import FIGURE, PDB, SDF, block_nodes

pytestmark = pytest.mark.usefixtures("as_app_role")

KINDS = ("images", "figures", "files")
NEW = ("figures", "files")
MISSING = {"images": "image_not_found", "figures": "figure_not_found", "files": "file_not_found"}


def content_of(response):
    return b"".join(response.streaming_content)


def told(response):
    return response.status_code, response.json()


def one_block(kind, ids, **options):
    nodes = block_nodes(ids["images"], ids["figures"], ids["files"], **options)
    return {"v": 1, "type": "doc", "content": [node for node in nodes if node["type"] == kind]}


# --- uploading --------------------------------------------------------------------------------


def test_a_figure_is_stored_reduced_and_served_so_that_it_can_do_nothing(world, upload, see):
    hostile = FIGURE.replace(b"<path", b'<script>alert(1)</script><path onclick="alert(1)"')
    response = upload("chem", hostile, name="../../nha-toi.html", what="figures")
    assert response.status_code == 201, response.content
    pk = response.json()["id"]
    assert response.json() == {"id": pk}
    with school_scope(world["school"].pk):
        row = ContentFigure.objects.get()
    assert row.uploaded_by_id == world["chem"].pk
    assert row.file.name.startswith(f"{world['school'].pk}/content/")
    assert row.file.name.endswith(".svg") and "nha-toi" not in row.file.name

    served = see("chem", pk, what="figures")
    content = content_of(served)
    assert (served.status_code, content) == (200, FIGURE)
    assert hashlib.sha256(content).hexdigest() == row.sha256
    assert served["Content-Type"] == "image/svg+xml; charset=utf-8"
    assert served["X-Content-Type-Options"] == "nosniff"
    assert served["Content-Security-Policy"] == (
        "default-src 'none'; style-src 'unsafe-inline'; sandbox"
    )
    assert served["Content-Disposition"] == f'inline; filename="figure-{pk}.svg"'
    assert served["Cache-Control"] == "private, max-age=3600"
    assert "Cookie" in served["Vary"]


@pytest.mark.parametrize(("data", "of"), [(PDB, "pdb"), (SDF, "sdf")], ids=["pdb", "sdf"])
def test_a_file_is_stored_as_it_was_sent_and_served_as_a_download(world, upload, see, data, of):
    response = upload("chem", data, name="nuoc.html", what="files")
    assert response.status_code == 201, response.content
    pk = response.json()["id"]
    assert response.json() == {"id": pk, "format": of}
    with school_scope(world["school"].pk):
        row = ContentFile.objects.get()
    assert (row.uploaded_by_id, row.format) == (world["chem"].pk, of)
    assert row.file.name.endswith(f".{of}")

    served = see("chem", pk, what="files")
    content = content_of(served)
    assert (served.status_code, content) == (200, data)
    assert hashlib.sha256(content).hexdigest() == row.sha256
    assert served["Content-Type"] == "text/plain; charset=us-ascii"
    assert served["X-Content-Type-Options"] == "nosniff"
    assert served["Content-Security-Policy"] == "default-src 'none'; sandbox"
    assert served["Content-Disposition"] == f'attachment; filename="molecule-{pk}.{of}"'
    assert served["Cache-Control"] == "private, max-age=3600"


@pytest.mark.parametrize(
    ("what", "data", "code"),
    [
        ("figures", b"<html><script>alert(1)</script></html>", "unsupported_type"),
        ("figures", b"\x89PNG\r\n\x1a\n", "unsupported_type"),
        ("figures", b"<!DOCTYPE svg>" + FIGURE, "unsupported_type"),
        ("figures", b'<svg xmlns="http://www.w3.org/2000/svg"><image/></svg>', "empty"),
        ("figures", FIGURE.replace(b"<path", b"<g>" * 40 + b"<path"), "too_complex"),
        ("figures", FIGURE + b" " * 500_000, "too_large"),
        ("figures", b" " * 600_000, "too_large"),
        ("files", b"<html><script>alert(1)</script></html>", "unsupported_type"),
        ("files", FIGURE, "unsupported_type"),
        ("files", "ATOM  é".encode(), "unsupported_type"),
        ("files", PDB + b" " * 1024 * 1024, "too_large"),
        ("files", b" " * (1024 * 1024 + 128 * 1024), "too_large"),
    ],
    ids=lambda v: repr(v)[:40],
)
def test_what_is_no_such_file_is_refused_and_not_kept(world, upload, what, data, code):
    assert told(upload("chem", data, what=what)) == (400, {"file": [code]})
    with school_scope(world["school"].pk):
        assert not ContentFigure.objects.exists() and not ContentFile.objects.exists()


@pytest.mark.parametrize("what", NEW)
def test_a_file_is_needed_and_its_length_is_known_before_it_is_read(client_of, monkeypatch, what):
    client, url = client_of("chem"), f"/api/content/{what}/"
    assert told(client.post(url, {}, HTTP_HOST="a.localhost")) == (400, {"file": ["required"]})
    monkeypatch.setattr(HttpRequest, "_load_post_and_files", lambda _: pytest.fail("body read"))
    for length, status in ((str(2 * 1024 * 1024), 400), ("", 411)):
        response = client.post(url, {}, HTTP_HOST="a.localhost", CONTENT_LENGTH=length)
        assert response.status_code == status


@pytest.mark.parametrize("what", NEW)
def test_who_writes_questions_may_upload(upload, what):
    for who in ("chem", "maths", "art"):
        assert upload(who, what=what).status_code == 201, who
    for who in ("primary", "gl_science", "board", "admin", "homeroom", "student", "nobody"):
        assert upload(who, what=what).status_code == 403, who


@pytest.mark.parametrize("what", NEW)
def test_nothing_is_open_without_signing_in(client, stored, what):
    pk = stored()[what]
    assert client.get(f"/api/content/{what}/{pk}/", HTTP_HOST="a.localhost").status_code == 403
    assert client.post(f"/api/content/{what}/", HTTP_HOST="a.localhost").status_code in (403, 411)


# --- reading ----------------------------------------------------------------------------------

READERS = ("chem2", "physics", "gl_science", "board")
OTHERS = ("maths", "gl_maths", "art", "primary", "admin", "homeroom", "student", "nobody")


@pytest.mark.parametrize("place", ["content", "options", "solution"])
def test_what_is_stored_is_its_uploaders_until_a_question_uses_it(stored, see, made, body, place):
    ids = stored()

    def readable(who):
        return [what for what, pk in ids.items() if see(who, pk, what=what).status_code == 200]

    assert readable("chem") == list(KINDS)
    for who in (*READERS, *OTHERS):
        assert readable(who) == [], who
    used = block_document(ids)
    options = body()["options"]
    options[3]["content"] = used
    made(**{place: options if place == "options" else used})
    for who in ("chem", *READERS):
        assert readable(who) == list(KINDS), who
    for who in OTHERS:
        assert readable(who) == [], who
    for what, pk in ids.items():
        assert see("chem", pk, host=B, what=what).status_code == 404


@pytest.mark.parametrize("what", NEW)
@pytest.mark.parametrize("pk", [999_999, 10**30])
def test_what_does_not_exist_is_not_found(see, what, pk):
    assert see("chem", pk, what=what).status_code == 404


# --- naming one in a question -----------------------------------------------------------------


@pytest.mark.parametrize("what", KINDS)
@pytest.mark.parametrize("place", ["content", "options", "solution"])
def test_anothers_is_refused_as_one_that_does_not_exist(
    world, stored, call, body, made, what, place
):
    theirs, mine = stored(), stored("maths")
    made(content=block_document(theirs))
    kind = {"images": "labelledImage", "figures": "board", "files": "molecule3d"}[what]
    for pk in (theirs[what], 999_999):
        document = one_block(kind, {**mine, what: pk})
        fields = {place: document}
        if place == "options":
            fields = {"options": body()["options"]}
            fields["options"][0]["content"] = document
        response = call("maths", "post", "questions/", body(subject=world["MATH"].pk, **fields))
        assert told(response) == (400, {place: [MISSING[what]]})
    assert call("maths", "get", "questions/").json()["results"] == []
    made("maths", subject=world["MATH"].pk, content=block_document(mine))


def test_the_snapshots_of_a_structure_and_a_molecule_are_checked_too(stored, call, body):
    ids = stored()
    for kind in ("molecule", "molecule3d"):
        document = one_block(kind, {**ids, "images": 999_999})
        response = call("chem", "post", "questions/", body(content=document))
        assert told(response) == (400, {"content": ["image_not_found"]}), kind


def test_an_id_of_another_kind_is_not_one_of_this_kind(upload, call, body):
    """Three images and no figure: the third image's id is no figure's."""
    image = [upload("chem").json()["id"] for _ in range(3)][-1]
    ids = {"images": image, "figures": image, "files": image}
    for kind, code in (("board", "figure_not_found"), ("molecule3d", "file_not_found")):
        response = call("chem", "post", "questions/", body(content=one_block(kind, ids)))
        assert told(response) == (400, {"content": [code]})


def test_a_molecule_has_the_format_of_its_file(stored, call, body):
    ids = stored()
    wrong = one_block("molecule3d", ids, file_format="sdf")
    response = call("chem", "post", "questions/", body(content=wrong))
    assert told(response) == (400, {"content": ["file_not_found"]})


def test_what_another_school_stored_is_refused(upload, stored, call, body):
    ids = stored()
    kinds = {"figures": "board", "files": "molecule3d"}
    for what, kind in kinds.items():
        for _ in range(3):  # past every id of this School's
            theirs = upload("chem", host=B, what=what).json()["id"]
        response = call(
            "chem", "post", "questions/", body(content=one_block(kind, {**ids, what: theirs}))
        )
        assert told(response) == (400, {"content": [MISSING[what]]})


@pytest.mark.parametrize("kind", ["board", "molecule", "molecule3d", "labelledImage"])
def test_a_block_alone_is_content_and_a_tests_instructions_hold_none(
    world, stored, made, call, kind
):
    document = one_block(kind, stored())
    assert made(content=document)["content"] == document
    test = {
        "title": "Bài 1",
        "subject": world["CHEM"].pk,
        "grade_number": 7,
        "term": world["term"].pk,
        "kind": "regular",
        "minutes": 15,
    }
    refused = call("chem", "post", "tests/", {**test, "instructions": document})
    assert told(refused) == (400, {"instructions": ["image_not_allowed"]})
    kept = call("chem", "post", "tests/", {**test, "instructions": text_document("Làm bài")})
    assert kept.status_code == 201, kept.content
    changed = {"instructions": document, "expected": 1}
    refused = call("chem", "patch", f"tests/{kept.json()['id']}/", changed)
    assert told(refused) == (400, {"instructions": ["image_not_allowed"]})


def test_a_board_with_a_script_in_it_is_refused(stored, call, body):
    document = one_block("board", stored())
    (element,) = document["content"][0]["attrs"]["spec"]["elements"]
    for change, code in (
        ({"label": "<script>alert(1)</script>"}, "bad_text"),
        ({"onclick": "alert(1)"}, "unknown_attribute"),
        ({"kind": "script"}, "malformed"),
    ):
        kept = {**element}
        element.update(change)
        response = call("chem", "post", "questions/", body(content=document))
        assert told(response) == (400, {"content": [code]})
        element.clear()
        element.update(kept)


def test_a_copy_keeps_the_blocks_for_its_new_author(world, stored, see, call, made):
    ids = stored()
    question = made(content=block_document(ids))
    where = {"subject": world["PHYS"].pk, "grade_number": 9}
    copied = call("physics", "post", f"questions/{question['id']}/copy/", where)
    assert copied.status_code == 201, copied.content
    assert copied.json()["content"] == block_document(ids)
    for what, pk in ids.items():
        assert see("physics", pk, what=what).status_code == 200
