"""The group library through the API, as the app role: sharing a lesson, reading and copying it."""

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext

from accounts.models import Membership
from grades.tests.conftest import behind
from lessons.models import Lesson, LessonVersion
from online_tests.tests.conftest import block_document, image_document
from schools.models import Subject
from tenancy.rls import school_scope
from testing import A, B

from .conftest import TODAY, end_teaching, ids, text_document, told

pytestmark = pytest.mark.usefixtures("as_app_role")

READERS = ("chem", "chem2", "physics", "gl_science", "board")  # of the bank of Chemistry
OTHER_BANKS = ("maths", "gl_maths", "art")  # another group's, its leader's, one of no group
NO_BANK = ("admin", "homeroom", "primary", "student", "nobody")
OUTSIDERS = (*OTHER_BANKS, *NO_BANK)


@pytest.fixture
def share(call):
    """`share(lesson, version=2)`: by its author; the response."""

    def send(lesson, version=1, who="chem"):
        return call(who, "post", f"lessons/{lesson['id']}/share/", {"version": version})

    return send


@pytest.fixture
def unshare(call):
    return lambda lesson, who="chem": call(who, "post", f"lessons/{lesson['id']}/unshare/")


@pytest.fixture
def copy(world, call):
    """`copy(lesson, who="physics", subject="PHYS")`: the response."""

    def send(lesson, who="chem2", subject="CHEM", grade_number=7):
        sent = {"subject": world[subject].pk, "grade_number": grade_number}
        return call(who, "post", f"lessons/{lesson['id']}/copy/", sent)

    return send


@pytest.fixture
def shared(written, share):
    """`shared(title="...")`: a lesson written and shared by its author."""

    def make(who="chem", **fields):
        lesson = written(who, **fields)
        response = share(lesson, who=who)
        assert response.status_code == 200, response.content
        return response.json()

    return make


@pytest.fixture
def copied(copy):
    def make(lesson, **where):
        response = copy(lesson, **where)
        assert response.status_code == 201, response.content
        return response.json()

    return make


def said(lesson):
    return lesson["title"], lesson["chapter"], lesson["content"]


# --- the slice's "done when" ----------------------------------------------------------------------


def test_a_copy_and_its_original_never_change_each_other(call, shared, saved, share, copied):
    original = shared()
    copy = copied(original, grade_number=8)
    assert said(copy) == said(original)
    assert (copy["author_name"], copy["number"], copy["grade_number"]) == ("Chem2", 1, 8)
    assert copy["can"]["edit"] and copy["id"] != original["id"]

    changed = saved(copy, who="chem2", title="Của tôi", content=text_document("Sửa ở bản chép"))
    assert call("chem", "get", f"lessons/{original['id']}/").json() == {**original, "copies": 1}
    assert (
        call("physics", "get", f"lessons/library/{original['id']}/").json()["title"]
        == (original["title"])
    )
    saved(original, title="Bản hai", content=text_document("Sửa ở bản gốc"))
    share(original, version=2)
    assert call("chem2", "get", f"lessons/{copy['id']}/").json() == changed


# --- who ------------------------------------------------------------------------------------------


def test_who_reads_the_library(call, shared):
    lesson = shared()
    path = f"lessons/library/{lesson['id']}/"
    for who in READERS:
        assert ids(call(who, "get", "lessons/library/")) == [lesson["id"]], who
        found = call(who, "get", path)
        assert found.status_code == 200, who
        assert said(found.json()) == said(lesson), who
    for who in OTHER_BANKS:
        assert ids(call(who, "get", "lessons/library/")) == [], who
    for who in NO_BANK:
        assert call(who, "get", "lessons/library/").status_code == 403, who
    for who in OUTSIDERS:
        assert call(who, "get", path).status_code == 404, who
    assert ids(call("chem", "get", "lessons/library/", host=B)) == []
    assert call("chem", "get", path, host=B).status_code == 404


def test_who_copies(world, scope, call, body, shared, copy):
    lesson = shared()
    assert copy(lesson, "chem2").status_code == 201
    assert copy(lesson, "physics", "PHYS").status_code == 201
    assert copy(lesson, "physics", "CHEM").status_code == 403  # not a subject she teaches
    for who in ("board", "gl_science"):  # they read, and write no lesson
        assert copy(lesson, who).status_code == 403, who
    for who in OUTSIDERS:
        assert copy(lesson, who).status_code == 404, who
    theirs = {"subject": world["other"]["CHEM"].pk, "grade_number": 7}
    response = call("chem", "post", f"lessons/{lesson['id']}/copy/", theirs, host=B)
    assert response.status_code == 404
    with scope():
        assert Lesson.objects.count() == 3


def test_a_former_teacher_of_the_group_reads_and_copies_no_more(
    world, call, see, upload, shared, copy, copied
):
    image = upload("chem").json()["id"]
    lesson = shared(content=image_document(image))
    path = f"lessons/library/{lesson['id']}/"
    mine = copied(lesson, who="physics", subject="PHYS")
    assert call("chem2", "get", path).status_code == see("chem2", image).status_code == 200
    for who in ("chem2", "physics"):
        end_teaching(world, who)
        assert call(who, "get", "lessons/library/").status_code == 403, who
        assert call(who, "get", path).status_code == 404, who
        assert copy(lesson, who).status_code == 404, who
    assert see("chem2", image).status_code == 404
    assert see("physics", image).status_code == 200  # she copied it while she could
    assert call("physics", "get", f"lessons/{mine['id']}/").status_code == 200


def test_only_the_author_shares_and_ends_it(call, written, share, unshare):
    lesson = written()
    others = (("board", 403), ("gl_science", 403), ("chem2", 404), ("student", 404))
    for who, code in others:
        assert share(lesson, who=who).status_code == code, who
    assert ids(call("chem2", "get", "lessons/library/")) == []
    assert share(lesson).status_code == 200
    for who, code in others:
        assert unshare(lesson, who=who).status_code == code, who
    assert ids(call("chem2", "get", "lessons/library/")) == [lesson["id"]]
    assert share(lesson, who="nobody").status_code == 404


def test_an_author_who_no_longer_teaches_ends_the_sharing_and_starts_none(
    world, call, shared, share, unshare
):
    lesson = shared()
    end_teaching(world)
    assert ids(call("chem2", "get", "lessons/library/")) == [lesson["id"]]
    assert share(lesson).status_code == 403
    assert unshare(lesson).status_code == 200
    assert ids(call("chem2", "get", "lessons/library/")) == []


def test_nothing_is_open_without_signing_in(client, world):
    for path in ("lessons/library/", "lessons/library/1/", "lessons/library/chapters/"):
        assert client.get(f"/api/{path}", HTTP_HOST=A).status_code == 403, path


# --- which version --------------------------------------------------------------------------------


def test_a_draft_or_a_later_version_is_not_shared(call, written, share, saved, copy, copied):
    lesson = written()
    path = f"lessons/library/{lesson['id']}/"
    for who in READERS:
        assert ids(call(who, "get", "lessons/library/")) == [], who
        assert call(who, "get", path).status_code == 404, who
        assert copy(lesson, who).status_code == 404, who
    assert share(lesson).status_code == 200
    before = call("chem2", "get", path).json()
    assert said(before) == said(lesson)
    listed = call("chem2", "get", "lessons/library/").json()["results"]

    saved(lesson, title="Nháp", chapter="Nháp", content=text_document("Bí mật: bản nháp"))
    assert call("chem2", "get", path).json() == before
    assert call("chem2", "get", "lessons/library/").json()["results"] == listed
    assert said(copied(lesson)) == said(lesson)
    for q in ("nhap", "bi mat"):
        assert ids(call("chem2", "get", "lessons/library/", q=q)) == [], q
    assert ids(call("chem2", "get", "lessons/library/", chapter="Nháp")) == []
    for path in ("", "publications/"):  # sharing opens the library's page alone
        assert call("chem2", "get", f"lessons/{lesson['id']}/{path}").status_code == 404

    assert share(lesson, version=2).status_code == 200
    assert call("chem2", "get", f"lessons/library/{lesson['id']}/").json()["title"] == "Nháp"
    assert ids(call("chem2", "get", "lessons/library/")) == [lesson["id"]]  # once


def test_every_field_a_colleague_is_given_is_written_down_here(call, shared):
    """Nothing of a later draft, of a version's number or of who copied."""
    lesson = shared()
    listed = {
        "id",
        "title",
        "chapter",
        "subject",
        "subject_name",
        "grade_number",
        "author",
        "author_name",
        "shared_at",
    }
    (row,) = call("chem2", "get", "lessons/library/").json()["results"]
    assert set(row) == listed
    assert (row["author_name"], row["subject_name"], row["grade_number"]) == ("Chem", "CHEM", 7)
    assert row["shared_at"].startswith(TODAY.isoformat())
    found = call("chem2", "get", f"lessons/library/{lesson['id']}/").json()
    assert set(found) == listed | {"content"}


def test_the_editor_is_told_which_version_is_shared(call, written, saved, share, unshare):
    lesson = written()
    path = f"lessons/{lesson['id']}/"
    assert lesson["shared_version"] is None
    saved(lesson)
    assert share(lesson, version=1).json()["shared_version"] == 1
    (row,) = call("chem2", "get", "lessons/library/").json()["results"]
    share(lesson, version=1)  # again: nothing changes, nor its day
    assert call("chem2", "get", "lessons/library/").json()["results"] == [row]
    for who in ("chem", "gl_science"):
        found = call(who, "get", path).json()
        assert (found["number"], found["shared_version"]) == (2, 1), who
    assert share(lesson, version=2).json()["shared_version"] == 2
    for _ in range(2):  # a second time changes nothing
        response = unshare(lesson)
        assert (response.status_code, response.json()["shared_version"]) == (200, None)


def test_a_version_of_another_lesson_is_not_shared(call, written, saved, share):
    lesson = written()
    saved(written())  # version 2 is another lesson's
    for version in (2, 0, 10**30):
        assert told(share(lesson, version=version)) == (400, {"version": ["not_found"]}), version
    for version in (None, "x"):
        response = share(lesson, version=version)
        assert (response.status_code, list(response.json())) == (400, ["version"]), version
    assert ids(call("chem", "get", "lessons/library/")) == []


# --- ending it, putting the original away ---------------------------------------------------------


@pytest.mark.parametrize("ending", ["unshare", "archive"])
def test_what_is_no_longer_shared_is_gone_and_its_copies_stay(
    pupils, call, see, upload, shared, copy, copied, publish, ending
):
    image = upload("chem").json()["id"]
    lesson = shared(content=image_document(image))
    mine = copied(lesson)
    assert publish(mine, who="chem2", classes=("7B",)).status_code == 200
    path = f"lessons/library/{lesson['id']}/"
    assert see("physics", image).status_code == 200

    assert call("chem", "post", f"lessons/{lesson['id']}/{ending}/").status_code == 200
    for who in READERS:
        assert ids(call(who, "get", "lessons/library/")) == [], who
        assert call(who, "get", path).status_code == 404, who
    assert copy(lesson, "physics", "PHYS").status_code == 404
    assert see("physics", image).status_code == 404  # it opens for nobody else either
    for who in (*OUTSIDERS, "moved", "guardian"):
        expected = 200 if who == "moved" else 404  # in 7B, which has the copy
        assert see(who, image).status_code == expected, who
    # The copy, its image, and its use in a later version of its own.
    assert call("chem2", "get", f"lessons/{mine['id']}/").json() == mine
    assert see("chem2", image).status_code == 200
    assert call("binh", "get", f"my-lessons/{mine['id']}/").json()["content"] == mine["content"]
    assert see("binh", image).status_code == 200
    sent = {**dict(zip(("title", "chapter", "content"), said(mine), strict=True)), "expected": 1}
    response = call("chem2", "post", f"lessons/{mine['id']}/versions/", sent)
    assert response.status_code == 201, response.content


def test_what_blocks_use_is_read_while_it_is_shared_and_through_a_copy(
    call, see, stored, shared, saved, share, unshare, copied
):
    """A board's figure, a molecule's image and its data file."""
    old, new = stored(), stored()
    lesson = shared(content=block_document(old))
    saved(lesson, content=block_document(new))

    def readable(who, ids):
        return [what for what, pk in ids.items() if see(who, pk, what=what).status_code == 200]

    everything = ["images", "figures", "files"]
    for who in ("chem2", "physics", "gl_science", "board"):
        assert readable(who, old) == everything, who
    for who in ("chem2", "physics"):
        assert readable(who, new) == [], who  # a later draft
    for who in OUTSIDERS:
        assert readable(who, old) == [], who
    found = call("chem2", "get", f"lessons/library/{lesson['id']}/").json()
    assert found["content"] == block_document(old)
    mine = copied(lesson)
    assert mine["content"] == block_document(old)

    assert share(lesson, version=2).status_code == 200
    assert (readable("chem2", new), readable("physics", new)) == (everything, everything)
    assert unshare(lesson).status_code == 200
    assert (readable("chem2", new), readable("physics", new)) == ([], [])
    assert (readable("chem2", old), readable("physics", old)) == (everything, [])
    assert saved(mine, who="chem2", content=block_document(old))["number"] == 2


def test_a_restored_lesson_is_shared_as_it_was(call, shared):
    lesson = shared()
    for action, seen in (("archive", []), ("restore", [lesson["id"]])):
        assert call("chem", "post", f"lessons/{lesson['id']}/{action}/").status_code == 200
        assert ids(call("chem2", "get", "lessons/library/")) == seen, action


def test_a_draft_s_images_stay_the_authors(call, see, upload, written, saved, share, unshare):
    old, new = (upload("chem").json()["id"] for _ in range(2))
    lesson = written(content=image_document(old))
    saved(lesson, content=image_document(new))

    def readable(who="chem2"):
        return {pk for pk in (old, new) if see(who, pk).status_code == 200}

    assert readable() == set()
    share(lesson, version=1)
    assert readable() == readable("physics") == {old}
    for who in OUTSIDERS:
        assert readable(who) == set(), who
    assert see("chem", old, host=B).status_code == 404
    share(lesson, version=2)
    assert readable() == {new}
    unshare(lesson)
    assert readable() == set()


def test_when_people_leave_what_was_shared_and_copied_stays(
    world, scope, call, see, upload, shared, copied
):
    image = upload("chem").json()["id"]
    lesson = shared(content=image_document(image))
    mine = copied(lesson)
    with scope():
        Membership.objects.filter(pk=world["chem2"].pk).update(status="inactive")
    assert call("board", "get", f"lessons/{mine['id']}/").json()["content"] == lesson["content"]
    assert call("chem", "get", f"lessons/{lesson['id']}/").json()["copies"] == 1
    with scope():
        Membership.objects.filter(pk=world["chem"].pk).update(status="inactive")
    found = call("physics", "get", f"lessons/library/{lesson['id']}/")
    assert found.json()["author_name"] == "Chem"
    assert copied(lesson, who="physics", subject="PHYS")["content"] == lesson["content"]
    assert see("physics", image).status_code == 200


# --- copying --------------------------------------------------------------------------------------


def test_who_copied_is_told_to_nobody_and_the_author_sees_how_many(call, shared, copied):
    lesson = shared()
    assert lesson["copies"] == 0
    copies = [copied(lesson), copied(lesson, who="physics", subject="PHYS")]
    copied(lesson, who="chem", grade_number=8)  # the author's own is no colleague's
    path = f"lessons/{lesson['id']}/"
    assert call("chem", "get", path).json()["copies"] == 2
    for who in ("board", "gl_science"):  # they read the lesson and its copies
        assert call(who, "get", path).json()["copies"] is None, who
        for copy in copies:
            found = call(who, "get", f"lessons/{copy['id']}/").json()
            assert found["copies"] is None
            assert found.keys() == lesson.keys()
    assert not [name for name in lesson if "from" in name or "origin" in name]


def test_a_copy_is_refused_as_a_new_lesson_is(world, scope, call, shared):
    lesson = shared()
    path = f"lessons/{lesson['id']}/copy/"
    good = {"subject": world["CHEM"].pk, "grade_number": 7}
    for change, field in (
        ({"grade_number": 5}, "grade_number"),
        ({"grade_number": 13}, "grade_number"),
        ({"subject": 10**30}, "subject"),
        ({"subject": world["other"]["CHEM"].pk}, "subject"),
    ):
        response = call("chem2", "post", path, {**good, **change})
        assert (response.status_code, list(response.json())) == (400, [field]), change
    with scope():
        Subject.objects.filter(pk=world["CHEM"].pk).update(is_active=False)
    response = call("chem2", "post", path, good)
    assert (response.status_code, list(response.json())) == (400, ["subject"])
    with scope():
        assert Lesson.objects.count() == 1


# --- at the same time -----------------------------------------------------------------------------

ENDED = "UPDATE lessons_lessonshare SET ended_at = now() WHERE lesson_id = %s AND ended_at IS NULL"
LOCKED = "SELECT 1 FROM lessons_lesson WHERE id = %s FOR NO KEY UPDATE"
SHARED = """
INSERT INTO lessons_lessonshare (school_id, lesson_id, version_id, by_id)
SELECT school_id, lesson_id, id, made_by_id FROM lessons_lessonversion
 WHERE lesson_id = %s AND number = 2
"""


@pytest.mark.parametrize(
    ("sql", "then", "code"),
    [
        (LOCKED, ENDED, 404),
        (ENDED, None, 400),  # past the view's lock: the database's rule
        ("UPDATE lessons_lesson SET archived_at = now() WHERE id = %s", None, 404),
    ],
    ids=["unshare", "a bare row", "archive"],
)
def test_a_copy_that_waited_behind_the_end_of_the_sharing_is_not_made(
    world, scope, client_of, shared, copy, app_conn, lock_wait, sql, then, code
):
    lesson = shared()
    client_of("chem2")
    pk = [lesson["id"]]
    response = behind(
        app_conn,
        lock_wait,
        world["school"],
        sql,
        pk,
        lambda: copy(lesson),
        then=(then, pk) if then else None,
    )
    assert response.status_code == code, response.content
    if code == 400:
        assert response.json() == {"constraint": ["lesson_copied_from_shared"]}
    with scope():
        assert (Lesson.objects.count(), LessonVersion.objects.count()) == (1, 1)


def test_a_copy_that_waited_behind_another_version_takes_that_one(
    world, client_of, shared, saved, copy, app_conn, lock_wait
):
    lesson = shared()
    saved(lesson, title="Bản hai")
    client_of("chem2")
    moved = f"{ENDED}; {SHARED}".replace("%s", str(lesson["id"]))
    response = behind(
        app_conn,
        lock_wait,
        world["school"],
        LOCKED,
        [lesson["id"]],
        lambda: copy(lesson),
        then=(moved,),
    )
    assert response.status_code == 201, response.content
    assert response.json()["title"] == "Bản hai"


def test_two_shares_at_once_leave_one_in_force(
    world, scope, call, client_of, written, saved, share, app_conn, lock_wait
):
    lesson = written()
    saved(lesson, title="Bản hai")
    client_of("chem")
    response = behind(
        app_conn,
        lock_wait,
        world["school"],
        LOCKED,
        [lesson["id"]],
        lambda: share(lesson, version=1),
        then=(SHARED, [lesson["id"]]),
    )
    assert response.status_code == 200, response.content
    assert response.json()["shared_version"] == 1
    (row,) = call("chem2", "get", "lessons/library/").json()["results"]
    assert row["title"] == lesson["title"]


# --- finding --------------------------------------------------------------------------------------


def test_the_library_is_searched_by_what_is_shared_newest_first(world, call, shared, saved, share):
    acid = shared(title="Xưa kia", chapter="Cũ")
    force = shared("physics", subject=world["PHYS"].pk, grade_number=9, title="Lực")
    saved(acid, title="Điện phân", chapter="Chương 2", content=text_document("Dung dịch muối"))
    share(acid, version=2)

    def listed(who="chem2", **query):
        return ids(call(who, "get", "lessons/library/", **query))

    assert listed() == listed("board") == [acid["id"], force["id"]]  # by the day it was shared
    assert listed(subject=world["CHEM"].pk) == [acid["id"]]
    assert listed(subject=world["MATH"].pk) == []
    assert listed(grade=9) == [force["id"]]
    assert listed(chapter="Chương 2") == [acid["id"]]
    assert listed(chapter="Cũ") == []
    for q, found in (
        ("dien phan", True),  # the title
        ("DUNG DỊCH", True),  # the content
        ("dung dich muoi", True),
        ("xua kia", False),
        ("%", False),
    ):
        assert (listed(q=q) == [acid["id"]]) is found, q
    for query in ({"subject": "x"}, {"grade": "x"}, {"q": "a\x00"}):
        response = call("chem2", "get", "lessons/library/", **query)
        assert (response.status_code, list(response.json())) == (400, list(query))


def test_the_chapters_are_those_colleagues_see_now(world, call, written, shared, saved, unshare):
    path = "lessons/library/chapters/"
    moved_on = shared(chapter="Muối")
    saved(moved_on, chapter="Bí mật")  # a later draft
    shared(chapter="Axit")
    shared(chapter="Axit", grade_number=9)
    shared(chapter="")
    written(chapter="Chưa chia sẻ")
    unshare(shared(chapter="Đã ngừng"))
    call("chem", "post", f"lessons/{shared(chapter='Đã cất')['id']}/archive/")
    shared("physics", subject=world["PHYS"].pk, chapter="Lực")

    def chapters(who="chem2", **query):
        response = call(who, "get", path, **query)
        assert response.status_code == 200, (who, response.content)
        return response.json()["chapters"]

    for who in READERS:
        assert chapters(who) == ["Axit", "Lực", "Muối"], who
    assert chapters(subject=world["CHEM"].pk) == ["Axit", "Muối"]
    assert chapters(subject=world["CHEM"].pk, grade=9) == ["Axit"]
    assert chapters(subject=world["MATH"].pk) == []
    for who in OTHER_BANKS:
        assert chapters(who) == [], who
    for who in NO_BANK:
        assert call(who, "get", path).status_code == 403, who
    assert call("chem", "get", path, host=B).json() == {"chapters": []}
    response = call("chem2", "get", path, grade="x")
    assert (response.status_code, list(response.json())) == (400, ["grade"])


def test_the_library_takes_a_fixed_number_of_queries_and_loads_no_content(
    world, call, client_of, raw_lesson, raw_version, raw_share
):
    def fill(count):
        with school_scope(world["school"].pk):
            for _ in range(count):
                raw_share(raw_version(raw_lesson()))

    def count():
        with CaptureQueriesContext(connection) as queries:
            response = call("chem2", "get", "lessons/library/")
        for column in ("content", "search_text"):
            assert not any(f'"lessons_lessonversion"."{column}"' in q["sql"] for q in queries)
        return len(queries), response

    fill(1)
    count()  # signs in
    few, _ = count()
    fill(51)
    many, response = count()
    assert (many, len(ids(response))) == (few, 50)
    assert "Bí mật" not in response.content.decode()
    rest = client_of("chem2").get(response.json()["next"], HTTP_HOST=A)
    assert len(ids(rest)) == 2
