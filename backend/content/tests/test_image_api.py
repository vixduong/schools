"""Uploading and reading the images of rich content, as the app role."""

import hashlib
import io

import pytest
from django.conf import settings
from django.http import HttpRequest
from PIL import Image

from content.models import ContentImage
from online_tests.tests.conftest import image_document, text_document
from tenancy.rls import school_scope
from testing import B

from .pictures import MARKERS, phone_photo, picture, png_claiming

pytestmark = pytest.mark.usefixtures("as_app_role")


def content_of(response):
    return b"".join(response.streaming_content)


# --- uploading --------------------------------------------------------------------------------


def test_a_picture_is_stored_as_ours_and_given_back(world, upload, see):
    response = upload("chem", phone_photo(), name="../../nha-toi.html")
    assert response.status_code == 201, response.content
    pk = response.json()["id"]
    assert response.json() == {"id": pk, "width": 40, "height": 60}
    with school_scope(world["school"].pk):
        row = ContentImage.objects.get()
    assert row.uploaded_by_id == world["chem"].pk
    assert row.file.name.startswith(f"{world['school'].pk}/content/")
    assert "nha-toi" not in row.file.name

    served = see("chem", pk)
    assert served.status_code == 200
    content = content_of(served)
    assert [m for m in MARKERS if m in content] == []
    assert hashlib.sha256(content).hexdigest() == row.sha256
    assert Image.open(io.BytesIO(content)).size == (40, 60)
    assert served["Content-Type"] == "image/jpeg"
    assert served["X-Content-Type-Options"] == "nosniff"
    assert served["Content-Disposition"] == f'inline; filename="image-{pk}.jpg"'
    assert served["Content-Security-Policy"] == "sandbox"
    assert "private" in served["Cache-Control"] and "public" not in served["Cache-Control"]
    # The next person on a shared computer is not given the last one's copy.
    assert "Cookie" in served["Vary"]


@pytest.mark.parametrize(
    ("data", "code"),
    [
        (b"<html><script>alert(1)</script></html>", "unsupported_type"),
        (b'<svg xmlns="http://www.w3.org/2000/svg"/>', "unsupported_type"),
        (b"\x89PNG\r\n\x1a\n<html></html>", "unsupported_type"),
        (png_claiming(60_000, 60_000), "too_many_pixels"),
        (png_claiming(5001, 4000), "too_many_pixels"),
        (picture() + b"\0" * (5 * 1024 * 1024), "too_large"),
        (b"\0" * (5 * 1024 * 1024 + 64 * 1024), "too_large"),
    ],
    ids=["html", "svg", "html as png", "bomb", "over 20 megapixels", "over 5 MB", "far over"],
)
def test_what_is_no_picture_or_too_large_is_refused(world, upload, data, code):
    response = upload("chem", data, name="hinh.png")
    assert (response.status_code, response.json()) == (400, {"file": [code]})
    with school_scope(world["school"].pk):
        assert not ContentImage.objects.exists()


def test_a_file_is_needed_and_its_length(world, client_of):
    client, url = client_of("chem"), "/api/content/images/"
    response = client.post(url, {}, HTTP_HOST="a.localhost")
    assert (response.status_code, response.json()) == (400, {"file": ["required"]})
    response = client.post(url, {}, HTTP_HOST="a.localhost", CONTENT_LENGTH="")
    assert response.status_code == 411


@pytest.mark.parametrize(("length", "status"), [(str(6 * 1024 * 1024), 400), ("", 411)])
def test_an_upload_past_the_limit_is_not_read(client_of, monkeypatch, length, status):
    """In a browser the CSRF check of the sign-in reads a form's body, before the view runs."""
    client = client_of("chem")
    client.handler.enforce_csrf_checks = True
    client.cookies[settings.CSRF_COOKIE_NAME] = "a" * 32
    monkeypatch.setattr(HttpRequest, "_load_post_and_files", lambda _: pytest.fail("body read"))
    response = client.post(
        "/api/content/images/",
        {},
        HTTP_HOST="a.localhost",
        HTTP_X_CSRFTOKEN="a" * 32,
        CONTENT_LENGTH=length,
    )
    assert response.status_code == status


@pytest.mark.parametrize(
    ("who", "status"),
    [
        ("chem", 201),
        ("maths", 201),
        ("art", 201),
        ("primary", 403),
        ("gl_science", 403),
        ("board", 403),
        ("admin", 403),
        ("homeroom", 403),
        ("student", 403),
        ("nobody", 403),
    ],
)
def test_who_writes_questions_may_upload(upload, who, status):
    assert upload(who).status_code == status


# --- reading ----------------------------------------------------------------------------------

READERS = ("chem2", "physics", "gl_science", "board")
OTHERS = (
    "maths",
    "gl_maths",
    "art",
    "primary",
    "admin",
    "homeroom",
    "student",
    "nobody",
)


def test_an_image_is_its_uploaders_until_a_question_uses_it(upload, see, made):
    pk = upload("chem").json()["id"]
    for who in (*READERS, *OTHERS):
        assert see(who, pk).status_code == 404, who
    made(content=image_document(pk))
    for who in ("chem", *READERS):
        assert see(who, pk).status_code == 200, who
    for who in OTHERS:
        assert see(who, pk).status_code == 404, who
    assert see("chem", pk, host=B).status_code == 404


@pytest.mark.parametrize("place", ["options", "solution"])
def test_an_image_of_an_option_or_the_solution_is_read_with_the_question(
    upload, see, made, body, place
):
    pk = upload("chem").json()["id"]
    options = body()["options"]
    options[3]["content"] = image_document(pk)
    made(**({"options": options} if place == "options" else {"solution": image_document(pk)}))
    assert see("chem2", pk).status_code == 200
    assert see("maths", pk).status_code == 404


def test_an_image_of_an_earlier_version_is_still_read(upload, see, made, call, body):
    pk = upload("chem").json()["id"]
    question = made(content=image_document(pk))
    later = call("chem", "post", f"questions/{question['id']}/versions/", {**body(), "expected": 1})
    assert later.status_code == 201, later.content
    assert see("chem2", pk).status_code == 200


@pytest.mark.parametrize("pk", [999_999, 10**30])
def test_an_image_that_does_not_exist_is_not_found(see, pk):
    assert see("chem", pk).status_code == 404


# --- naming one in a question -----------------------------------------------------------------


@pytest.mark.parametrize("place", ["content", "options", "solution"])
def test_anothers_image_is_refused_as_one_that_does_not_exist(
    world, upload, call, body, made, see, place
):
    theirs = upload("chem").json()["id"]
    made(content=image_document(theirs))
    mine = {"subject": world["MATH"].pk}

    def answer_to(pk):
        fields = {place: image_document(pk)}
        if place == "options":
            fields = {"options": body()["options"]}
            fields["options"][0]["content"] = image_document(pk)
        return call("maths", "post", "questions/", body(**mine, **fields))

    for pk in (theirs, 999_999):
        response = answer_to(pk)
        assert (response.status_code, response.json()) == (400, {place: ["image_not_found"]})
    assert see("maths", theirs).status_code == 404
    listed = call("maths", "get", "questions/")
    assert listed.json()["results"] == []


def test_an_image_is_checked_again_at_every_saving(world, upload, call, body, made):
    question = made("maths", subject=world["MATH"].pk)
    theirs = upload("chem").json()["id"]
    response = call(
        "maths",
        "post",
        f"questions/{question['id']}/versions/",
        body(content=image_document(theirs), expected=1),
    )
    assert (response.status_code, response.json()) == (400, {"content": ["image_not_found"]})
    again = call("maths", "get", f"questions/{question['id']}/").json()
    assert (again["number"], again["content"]) == (1, text_document("Chất nào là axit?"))


def test_an_image_of_another_school_is_refused(upload, call, body):
    theirs = upload("chem", host=B)
    assert theirs.status_code == 201, theirs.content
    response = call("chem", "post", "questions/", body(content=image_document(theirs.json()["id"])))
    assert (response.status_code, response.json()) == (400, {"content": ["image_not_found"]})


def test_a_copy_keeps_the_image_for_its_new_author(world, upload, see, call, made):
    pk = upload("chem").json()["id"]
    question = made(content=image_document(pk))
    copied = call(
        "physics",
        "post",
        f"questions/{question['id']}/copy/",
        {"subject": world["PHYS"].pk, "grade_number": 9},
    )
    assert copied.status_code == 201, copied.content
    assert copied.json()["content"] == image_document(pk)
    assert see("physics", pk).status_code == 200
