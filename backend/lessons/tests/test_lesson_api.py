"""Writing, finding, giving and reading lessons through the API, as the app role."""

import json

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext

from accounts.models import RoleAssignment
from grades.tests.conftest import behind
from lessons import serializers
from lessons.models import Lesson, LessonPublication, LessonVersion
from online_tests.models import Question
from online_tests.tests.conftest import image_document
from schools.models import Subject
from tenancy.rls import school_scope
from testing import A, B

from .conftest import DAY, TODAY, Role, assign, text_document

pytestmark = pytest.mark.usefixtures("as_app_role")

NO_LESSONS = ("admin", "homeroom", "primary", "student", "nobody")


@pytest.fixture
def scope(world):
    return lambda: school_scope(world["school"].pk)


@pytest.fixture
def written(call, body):
    """`written(title="...")`: a lesson saved by its author; what the API says of it."""

    def save(who="chem", **fields):
        response = call(who, "post", "lessons/", body(**fields))
        assert response.status_code == 201, response.content
        return response.json()

    return save


@pytest.fixture
def saved(call, body):
    """`saved(lesson, expected=1, title="...")`: the author's next version."""

    def save(lesson, expected=1, **fields):
        sent = body(expected=expected, **fields)
        response = call("chem", "post", f"lessons/{lesson['id']}/versions/", sent)
        assert response.status_code == 201, response.content
        return response.json()

    return save


@pytest.fixture
def publish(world, call):
    """`publish(lesson, version=2, classes=("7A",))`: the response."""

    def send(lesson, version=1, classes=("7A",), who="chem", **fields):
        sent = {"classes": [world[name].pk for name in classes], "version": version, **fields}
        return call(who, "post", f"lessons/{lesson['id']}/publish/", sent)

    return send


@pytest.fixture
def withdraw(world, call):
    def send(lesson, classes=("7A",), who="chem"):
        sent = {"classes": [world[name].pk for name in classes]}
        return call(who, "post", f"lessons/{lesson['id']}/withdraw/", sent)

    return send


@pytest.fixture
def teaches_7b(world, scope):
    with scope():
        assign(
            world["school"],
            world["chem"],
            Role.SUBJECT_TEACHER,
            subject=world["CHEM"],
            school_class=world["7B"],
        )


def told(response):
    return response.status_code, response.json()


def constraint(name):
    return (400, {"constraint": [name]})


def ids(response):
    assert response.status_code == 200, response.content
    found = response.json()
    return [row["id"] for row in (found["results"] if isinstance(found, dict) else found)]


def end_teaching(world, name="chem"):
    with school_scope(world["school"].pk):
        RoleAssignment.objects.filter(membership=world[name]).update(valid_to=TODAY - DAY)


# --- the slice's "done when" ----------------------------------------------------------------------


def test_a_lesson_is_read_by_its_class_alone_and_a_later_edit_once_published_again(
    pupils, call, written, saved, publish
):
    lesson = written()
    path = f"my-lessons/{lesson['id']}/"
    assert call("student", "get", path).status_code == 404  # a draft
    assert publish(lesson).status_code == 200
    given = call("student", "get", path)
    assert given.status_code == 200, given.content
    assert given.json()["content"] == text_document("Axit làm quỳ tím hoá đỏ.")
    assert call("binh", "get", path).status_code == 404

    saved(lesson, title="Axit, bản hai", content=text_document("Bí mật: bản nháp"))
    assert call("student", "get", path).json() == given.json()
    assert "nháp" not in call("student", "get", "my-lessons/").content.decode()
    assert publish(lesson, version=2).status_code == 200
    again = call("student", "get", path).json()
    assert (again["title"], again["content"]) == (
        "Axit, bản hai",
        text_document("Bí mật: bản nháp"),
    )
    assert call("binh", "get", path).status_code == 404


# --- writing --------------------------------------------------------------------------------------


def test_what_is_saved_is_what_was_sent(world, call, body, written):
    given = written()
    sent = body()
    assert {name: given[name] for name in sent} == sent
    assert (given["author"], given["author_name"]) == (world["chem"].pk, "Chem")
    assert (given["subject_name"], given["archived"]) == ("CHEM", False)
    assert (given["number"], given["latest"]) == (1, 1)
    assert given["can"] == {"edit": True, "withdraw": True}
    assert call("chem", "get", f"lessons/{given['id']}/").json() == given
    del sent["chapter"]
    assert call("chem", "post", "lessons/", sent).json()["chapter"] == ""


def block(kind, **attrs):
    inside = [{"type": "text", "text": "Ghi nhớ"}]
    if kind == "callout":
        inside = [{"type": "paragraph", "content": inside}]
    return {"v": 1, "type": "doc", "content": [{"type": kind, "attrs": attrs, "content": inside}]}


def link_document(href="https://example.com/a"):
    document = text_document("xem")
    (text,) = document["content"][0]["content"]
    text["marks"] = [{"type": "link", "attrs": {"href": href}}]
    return document


ONLY_IN_A_LESSON = [
    (block("heading", level=2), "unknown_node"),
    (block("heading", level=3), "unknown_node"),
    (block("callout", tone="note"), "unknown_node"),
    (block("callout", tone="example"), "unknown_node"),
    (block("callout", tone="remember"), "unknown_node"),
    (link_document(), "unknown_mark"),
]


@pytest.mark.parametrize(("content", "code"), ONLY_IN_A_LESSON, ids=lambda v: str(v)[40:110])
def test_a_question_and_a_test_refuse_what_only_a_lesson_holds(
    world, scope, call, written, content, code
):
    assert written(content=content)["content"] == content
    question = {
        "subject": world["CHEM"].pk,
        "grade_number": 7,
        "kind": "single_choice",
        "difficulty": "know",
        "content": text_document("Chất nào là axit?"),
        "options": [{"id": n, "content": text_document(n)} for n in "ab"],
        "answer": {"option": "a"},
    }
    path = "online-tests/questions/"
    options = [question["options"][0], {"id": "b", "content": content}]
    assert told(call("chem", "post", path, {**question, "content": content})) == (
        400,
        {"content": [code]},
    )
    assert told(call("chem", "post", path, {**question, "options": options})) == (
        400,
        {"options": {"1": {"content": [code]}}},
    )
    assert told(call("chem", "post", path, {**question, "solution": content})) == (
        400,
        {"solution": [code]},
    )
    test = {
        "title": "Bài 1",
        "subject": world["CHEM"].pk,
        "grade_number": 7,
        "term": world["term"].pk,
        "kind": "regular",
        "minutes": 15,
        "instructions": content,
    }
    assert told(call("chem", "post", "online-tests/tests/", test)) == (
        400,
        {"instructions": [code]},
    )
    with scope():
        assert not Question.objects.exists()


@pytest.mark.parametrize(
    ("fields", "refused"),
    [
        ({"content": link_document("javascript:alert(1)")}, {"content": ["bad_link"]}),
        ({"content": link_document("https://a:b@example.com")}, {"content": ["bad_link"]}),
        ({"content": block("html")}, {"content": ["unknown_node"]}),
        ({"content": text_document(" ")}, {"content": ["required"]}),
        ({"content": json.dumps(text_document("a"))}, {"content": ["malformed"]}),
        ({"content": image_document(999_999)}, {"content": ["image_not_found"]}),
    ],
    ids=lambda v: str(v)[:60],
)
def test_content_that_is_not_on_the_list_is_refused(scope, call, body, fields, refused):
    assert told(call("chem", "post", "lessons/", body(**fields))) == (400, refused)
    with scope():
        assert not Lesson.objects.exists()


@pytest.mark.parametrize(
    "fields",
    [
        {"title": ""},
        {"title": "  "},
        {"title": "x" * 201},
        {"title": "a\x00"},
        {"chapter": "x" * 201},
        {"grade_number": 5},
        {"grade_number": 13},
        {"subject": 10**30},
        {"content": None},
    ],
    ids=lambda v: str(v)[:40],
)
def test_a_field_out_of_its_range_is_refused(call, body, fields):
    response = call("chem", "post", "lessons/", body(**fields))
    assert (response.status_code, list(response.json())) == (400, list(fields))


def test_an_inactive_subject_or_one_of_another_school_is_refused(world, scope, call, body):
    with scope():
        Subject.objects.filter(pk=world["PHYS"].pk).update(is_active=False)
    for who, subject in (("physics", world["PHYS"]), ("chem", world["other"]["CHEM"])):
        response = call(who, "post", "lessons/", body(subject=subject.pk))
        assert (response.status_code, list(response.json())) == (400, ["subject"]), who


# --- who ------------------------------------------------------------------------------------------


def test_who_writes_a_lesson(call, body):
    for who in ("chem", "chem2"):
        assert call(who, "post", "lessons/", body()).status_code == 201, who
    for who in ("board", "gl_science", "physics", "maths", *NO_LESSONS):
        assert call(who, "post", "lessons/", body()).status_code == 403, who


def test_who_reads_a_lesson_and_a_colleague_does_not(pupils, call, written, publish):
    lesson = written()
    publish(lesson)
    path = f"lessons/{lesson['id']}/"
    for who in ("chem", "board", "gl_science"):
        assert ids(call(who, "get", "lessons/")) == [lesson["id"]], who
        found = call(who, "get", path)
        assert found.status_code == 200, who
        assert found.json()["can"] == {"edit": who == "chem", "withdraw": who == "chem"}, who
        assert call(who, "get", f"{path}publications/").status_code == 200, who
    for who in ("chem2", "physics", "maths", "gl_maths"):
        assert ids(call(who, "get", "lessons/")) == [], who
    for who in (*NO_LESSONS, "guardian"):
        assert call(who, "get", "lessons/").status_code == 403, who
    for who in ("chem2", "physics", "maths", "gl_maths", *NO_LESSONS, "guardian"):
        assert call(who, "get", path).status_code == 404, who
        assert call(who, "get", f"{path}publications/").status_code == 404, who
    assert ids(call("chem", "get", "lessons/", host=B)) == []
    assert call("chem", "get", path, host=B).status_code == 404


@pytest.mark.parametrize("action", ["versions", "archive", "restore", "publish", "withdraw"])
def test_only_the_author_changes_a_lesson(world, scope, call, body, written, publish, action):
    lesson = written()
    publish(lesson)
    sent = body(expected=1, classes=[world["7A"].pk], version=1)
    for who, code in (("board", 403), ("gl_science", 403), ("chem2", 404), ("student", 404)):
        response = call(who, "post", f"lessons/{lesson['id']}/{action}/", sent)
        assert response.status_code == code, who
    with scope():
        assert LessonVersion.objects.count() == 1
        assert Lesson.objects.get().archived_at is None
        assert LessonPublication.objects.get().withdrawn_at is None


def test_an_author_who_no_longer_teaches_the_subject_reads_and_the_board_withdraws(
    world, call, body, written, publish, withdraw
):
    lesson = written()
    publish(lesson)
    assert withdraw(lesson, who="board").status_code == 403
    end_teaching(world)
    path = f"lessons/{lesson['id']}/"
    assert ids(call("chem", "get", "lessons/")) == [lesson["id"]]
    found = call("chem", "get", path).json()
    assert found["can"] == {"edit": False, "withdraw": False}
    for action in ("versions", "archive", "restore", "publish", "withdraw"):
        sent = body(expected=1, classes=[world["7A"].pk], version=1)
        assert call("chem", "post", f"{path}{action}/", sent).status_code == 403, action
    assert call("student", "get", f"my-lessons/{lesson['id']}/").status_code == 200
    assert withdraw(lesson, who="gl_science").status_code == 403
    assert call("board", "get", path).json()["can"] == {"edit": False, "withdraw": True}
    assert withdraw(lesson, who="board").status_code == 200
    assert call("student", "get", f"my-lessons/{lesson['id']}/").status_code == 404


def test_nothing_is_open_without_signing_in(client, world):
    for path in ("lessons/", "lessons/1/", "lessons/1/publications/", "my-lessons/"):
        assert client.get(f"/api/{path}", HTTP_HOST=A).status_code == 403, path


# --- versions -------------------------------------------------------------------------------------


def test_a_new_version_leaves_the_earlier_one_as_it_was(call, written, saved):
    first = written()
    path = f"lessons/{first['id']}/"
    second = saved(first, title="Bản hai", chapter="", content=text_document("Khác"))
    assert (second["number"], second["latest"], second["title"]) == (2, 2, "Bản hai")
    assert call("board", "get", path).json()["content"] == text_document("Khác")
    assert call("chem", "get", path, version=1).json() == {**first, "latest": 2}
    for version, code in ((3, 404), (10**30, 404), (0, 400), ("x", 400)):
        assert call("chem", "get", path, version=version).status_code == code, version


def test_a_version_made_from_an_old_one_is_refused(scope, call, body, written, saved):
    lesson = written()
    saved(lesson)
    path = f"lessons/{lesson['id']}/versions/"
    for expected in (1, 3):
        assert told(call("chem", "post", path, body(expected=expected))) == (
            400,
            {"expected": ["changed_meanwhile"]},
        )
    response = call("chem", "post", path, body())
    assert (response.status_code, list(response.json())) == (400, ["expected"])
    with scope():
        assert LessonVersion.objects.count() == 2


SECOND = """
WITH held AS (SELECT id FROM lessons_lesson WHERE id = %s FOR NO KEY UPDATE)
INSERT INTO lessons_lessonversion
    (school_id, lesson_id, number, title, chapter, content, search_text, made_by_id)
SELECT %s, held.id, 2, 'x', '', '{}', '', %s FROM held
"""


def test_a_version_that_waited_behind_another_is_changed_meanwhile(
    world, scope, call, client_of, body, written, app_conn, lock_wait
):
    pk = written()["id"]
    client_of("chem")
    response = behind(
        app_conn,
        lock_wait,
        world["school"],
        SECOND,
        [pk, world["school"].pk, world["chem"].pk],
        lambda: call("chem", "post", f"lessons/{pk}/versions/", body(expected=1)),
    )
    assert told(response) == (400, {"expected": ["changed_meanwhile"]})
    with scope():
        assert LessonVersion.objects.count() == 2


# --- finding --------------------------------------------------------------------------------------


def test_the_list_is_filtered_by_what_the_lesson_is_now(world, call, written, saved):
    acid = written(title="Xưa kia", chapter="Cũ")
    saved(acid, title="Điện phân", chapter="Chương 2", content=text_document("Dung dịch muối"))
    physics = written("physics", subject=world["PHYS"].pk, grade_number=9, title="Lực")

    def listed(who="gl_science", **query):
        return ids(call(who, "get", "lessons/", **query))

    both = [physics["id"], acid["id"]]  # newest first
    assert listed() == both
    assert listed("chem") == [acid["id"]]
    assert listed(subject=world["CHEM"].pk) == [acid["id"]]
    assert listed(subject=world["MATH"].pk) == []
    assert listed(grade=9) == [physics["id"]]
    assert listed(chapter="Chương 2") == [acid["id"]]
    assert listed(chapter="Cũ") == []
    for q, found in (
        ("dien phan", True),  # the title
        ("DUNG DỊCH", True),
        ("xua kia", False),
        ("%", False),
    ):
        assert (listed(q=q) == [acid["id"]]) is found, q
    for query in ({"subject": "x"}, {"grade": "x"}, {"q": "a\x00"}, {"archived": "x"}):
        response = call("chem", "get", "lessons/", **query)
        assert (response.status_code, list(response.json())) == (400, list(query))


def test_an_archived_lesson_leaves_the_list_and_its_class_keeps_it(call, written, publish):
    lesson = written()
    publish(lesson)
    path = f"lessons/{lesson['id']}/"
    for _ in range(2):  # a second time changes nothing
        response = call("chem", "post", f"{path}archive/")
        assert (response.status_code, response.json()["archived"]) == (200, True)
    assert ids(call("chem", "get", "lessons/")) == []
    assert ids(call("chem", "get", "lessons/", archived=1)) == [lesson["id"]]
    assert ids(call("student", "get", "my-lessons/")) == [lesson["id"]]
    response = call("chem", "post", f"{path}restore/")
    assert (response.status_code, response.json()["archived"]) == (200, False)
    assert ids(call("chem", "get", "lessons/")) == [lesson["id"]]


def fill(world, raw_lesson, raw_version, raw_publication, count):
    with school_scope(world["school"].pk):
        for _ in range(count):
            raw_publication(raw_version(raw_lesson()))


def test_the_lists_take_a_fixed_number_of_queries_and_load_no_content(
    world, call, raw_lesson, raw_version, raw_publication
):
    def count(who, path):
        with CaptureQueriesContext(connection) as queries:
            response = call(who, "get", path)
        for column in ("content", "search_text"):
            assert not any(f'"lessons_lessonversion"."{column}"' in q["sql"] for q in queries)
        return len(queries), len(ids(response)), response

    lists = (("chem", "lessons/"), ("student", "my-lessons/"))
    fill(world, raw_lesson, raw_version, raw_publication, 1)
    few = {}
    for who, path in lists:
        count(who, path)  # signs in
        few[path] = count(who, path)[0]
    fill(world, raw_lesson, raw_version, raw_publication, 51)
    for who, path in lists:
        many, rows, response = count(who, path)
        assert many == few[path], path
        assert rows == (50 if who == "chem" else 52)
        assert "Bí mật" not in response.content.decode()
    assert call("chem", "get", "lessons/").json()["next"] is not None


# --- giving it to classes -------------------------------------------------------------------------


def given_to(call, lesson, who="chem"):
    """{class: (version, its first day, whether it was withdrawn)}."""
    rows = call(who, "get", f"lessons/{lesson['id']}/publications/").json()
    return {
        row["school_class_name"]: (
            row["version"],
            row["visible_from"],
            row["withdrawn_at"] is not None,
        )
        for row in rows
    }


def test_each_class_has_its_own_version_and_day(
    pupils, teaches_7b, call, written, saved, publish, withdraw
):
    lesson = written()
    saved(lesson, title="Bản hai")
    today, tomorrow = TODAY.isoformat(), (TODAY + DAY).isoformat()
    first = publish(lesson, classes=("7B", "7A"))
    assert first.status_code == 200, first.content
    assert first.json() == call("chem", "get", f"lessons/{lesson['id']}/publications/").json()
    assert given_to(call, lesson) == {"7A": (1, today, False), "7B": (1, today, False)}
    publish(lesson, version=2, classes=("7B",), visible_from=today)
    titles = [
        call(who, "get", f"my-lessons/{lesson['id']}/").json()["title"]
        for who in ("student", "binh")
    ]
    assert titles == ["Axit và bazơ", "Bản hai"]
    publish(lesson, version=2, visible_from=tomorrow)
    withdraw(lesson, classes=("7B",))
    assert given_to(call, lesson) == {"7A": (2, tomorrow, False), "7B": (2, today, True)}


def test_before_its_day_a_lesson_is_not_there(world, scope, call, written, saved, publish):
    lesson = written()
    path = f"my-lessons/{lesson['id']}/"
    publish(lesson, visible_from=(TODAY + DAY).isoformat())
    assert ids(call("student", "get", "my-lessons/")) == []
    assert call("student", "get", path).status_code == 404
    publish(lesson, visible_from=TODAY.isoformat())
    assert ids(call("student", "get", "my-lessons/")) == [lesson["id"]]
    # The newest publication counts alone: one for a later day takes the lesson away until then.
    saved(lesson)
    publish(lesson, version=2, visible_from=(TODAY + DAY).isoformat())
    assert ids(call("student", "get", "my-lessons/")) == []
    assert call("student", "get", path).status_code == 404


def test_a_withdrawn_lesson_is_gone_with_what_was_given_before_it(
    call, written, saved, publish, withdraw
):
    lesson = written()
    path = f"my-lessons/{lesson['id']}/"
    publish(lesson)
    saved(lesson, title="Bản hai")
    publish(lesson, version=2)
    response = withdraw(lesson)
    assert response.status_code == 200, response.content
    assert ids(call("student", "get", "my-lessons/")) == []
    assert call("student", "get", path).status_code == 404  # not version 1 again
    assert told(withdraw(lesson)) == (400, {"classes": ["not_published"]})
    publish(lesson, version=1)
    assert call("student", "get", path).json()["title"] == "Axit và bazơ"


def test_what_cannot_be_given_is_refused_and_nothing_of_it_is_kept(
    world, scope, call, written, saved, publish
):
    lesson, longer = written(), written()
    saved(longer)
    eighth = written(grade_number=8)
    path = f"lessons/{lesson['id']}/publish/"
    classes = [world["7A"].pk]
    assert told(publish(lesson, classes=("7A", "7B"))) == constraint("lessonpublication_taught")
    assert told(publish(eighth)) == constraint("lessonpublication_fits")
    for sent, field in (
        ({"classes": [], "version": 1}, "classes"),
        ({"classes": [10**30], "version": 1}, "classes"),
        ({"classes": "7A", "version": 1}, "classes"),
        ({"version": 1}, "classes"),
        ({"classes": classes}, "version"),
        ({"classes": classes, "version": 1, "visible_from": "x"}, "visible_from"),
    ):
        response = call("chem", "post", path, sent)
        assert (response.status_code, list(response.json())) == (400, [field]), sent
    # Version 2 is another lesson's.
    for version in (2, 10**30):
        assert told(publish(lesson, version=version)) == (400, {"version": ["not_found"]})
    theirs = {"classes": [*classes, world["other"]["chem"].pk + 10**6], "version": 1}
    assert told(call("chem", "post", path, theirs)) == constraint("lessonpublication_fits")
    with scope():
        assert not LessonPublication.objects.exists()


def test_a_class_named_twice_is_given_once(world, scope, call, written):
    lesson = written()
    sent = {"classes": [world["7A"].pk] * 2, "version": 1}
    assert call("chem", "post", f"lessons/{lesson['id']}/publish/", sent).status_code == 200
    with scope():
        assert LessonPublication.objects.count() == 1


def test_a_withdrawal_names_classes_that_have_it(
    world, scope, teaches_7b, call, written, publish, withdraw
):
    lesson = written()
    publish(lesson)
    assert told(withdraw(lesson, classes=("7A", "7B"))) == (400, {"classes": ["not_published"]})
    with scope():
        assert LessonPublication.objects.get().withdrawn_at is None


PUBLISHED = """
INSERT INTO lessons_lessonpublication
    (school_id, lesson_id, version_id, school_class_id, visible_from, by_id)
SELECT school_id, lesson_id, id, %s, %s, made_by_id FROM lessons_lessonversion
 WHERE lesson_id = %s AND number = 2
"""


def test_a_withdrawal_that_waited_behind_a_publication_takes_that_one_back(
    world, call, client_of, written, saved, publish, withdraw, app_conn, lock_wait
):
    lesson = written()
    saved(lesson)
    publish(lesson)
    client_of("chem")
    response = behind(
        app_conn,
        lock_wait,
        world["school"],
        PUBLISHED,
        [world["7A"].pk, TODAY, lesson["id"]],
        lambda: withdraw(lesson),
    )
    assert response.status_code == 200, response.content
    assert given_to(call, lesson) == {"7A": (2, TODAY.isoformat(), True)}
    assert call("student", "get", f"my-lessons/{lesson['id']}/").status_code == 404


def test_a_publication_that_waited_behind_another_is_the_newest(
    world, call, client_of, written, saved, publish, app_conn, lock_wait
):
    """Its row is numbered once the wait is over, not before: the last word is the last one's."""
    lesson = written()
    saved(lesson, title="Bản hai")
    client_of("chem")
    response = behind(
        app_conn,
        lock_wait,
        world["school"],
        "SELECT 1 FROM lessons_lesson WHERE id = %s FOR NO KEY UPDATE",
        [lesson["id"]],
        lambda: publish(lesson, version=1),
        then=(PUBLISHED, [world["7A"].pk, TODAY, lesson["id"]]),
    )
    assert response.status_code == 200, response.content
    assert given_to(call, lesson) == {"7A": (1, TODAY.isoformat(), False)}


def test_publishing_takes_the_author_before_their_assignment(
    world, call, client_of, written, publish, app_conn, lock_wait
):
    """As a deactivation does (schools.views), or the two deadlock."""
    lesson = written()
    client_of("chem")
    ends = "UPDATE accounts_roleassignment SET valid_to = %s WHERE membership_id = %s"
    response = behind(
        app_conn,
        lock_wait,
        world["school"],
        "SELECT 1 FROM accounts_membership WHERE id = %s FOR UPDATE",
        [world["chem"].pk],
        lambda: publish(lesson),
        then=(ends, [TODAY - DAY, world["chem"].pk]),
    )
    assert told(response) == constraint("lessonpublication_taught")


# --- the student ----------------------------------------------------------------------------------


def test_which_students_read_what_is_given_to_7a(pupils, call, written, publish):
    lesson = written()
    publish(lesson)
    path = f"my-lessons/{lesson['id']}/"
    for who in ("student", "resting"):  # resting: between school years, the last class
        assert ids(call(who, "get", "my-lessons/")) == [lesson["id"]], who
        assert call(who, "get", path).status_code == 200, who
    for who in ("binh", "moved"):
        assert ids(call(who, "get", "my-lessons/")) == [], who
        assert call(who, "get", path).status_code == 404, who
    for who in ("left", "guardian", "chem", "board", "admin", "nobody"):
        assert call(who, "get", "my-lessons/").status_code == 403, who
        assert call(who, "get", path).status_code == 403, who
    assert call("chem", "get", path, host=B).status_code == 403
    assert call("student", "get", f"my-lessons/{10**30}/").status_code == 404


def test_a_student_finds_lessons_by_subject_the_latest_day_first(
    world, call, written, saved, publish
):
    acid = written()
    physics = written("physics", subject=world["PHYS"].pk, title="Lực", chapter="")
    publish(physics, who="physics", visible_from=(TODAY - DAY).isoformat())
    publish(acid)
    saved(acid, title="Nháp", chapter="Nháp")
    assert call("student", "get", "my-lessons/").json() == [
        {
            "id": acid["id"],
            "title": "Axit và bazơ",
            "subject": world["CHEM"].pk,
            "subject_name": "CHEM",
            "chapter": "Chương 1",
            "visible_from": TODAY.isoformat(),
        },
        {
            "id": physics["id"],
            "title": "Lực",
            "subject": world["PHYS"].pk,
            "subject_name": "PHYS",
            "chapter": "",
            "visible_from": (TODAY - DAY).isoformat(),
        },
    ]
    assert ids(call("student", "get", "my-lessons/", subject=world["PHYS"].pk)) == [physics["id"]]
    assert ids(call("student", "get", "my-lessons/", subject=10**30)) == []


def test_every_field_a_student_is_given_is_written_down_here():
    """A new one is added here first: nothing of a draft, a version's number or who else reads."""
    listed = {"id", "title", "subject", "subject_name", "chapter", "visible_from"}
    assert set(serializers.MyLessonItemSerializer().fields) == listed
    assert set(serializers.MyLessonSerializer().fields) == listed | {"content"}


# --- images ---------------------------------------------------------------------------------------


def test_a_student_reads_the_images_of_the_published_version_only(
    pupils, call, see, upload, written, saved, publish, withdraw
):
    old, new = (upload("chem").json()["id"] for _ in range(2))
    lesson = written(content=image_document(old))

    def readable(who="student"):
        return {pk for pk in (old, new) if see(who, pk).status_code == 200}

    assert readable() == set()  # a draft
    publish(lesson, visible_from=(TODAY + DAY).isoformat())
    assert readable() == set()
    publish(lesson)
    assert readable() == {old}
    saved(lesson, content=image_document(new))
    assert readable() == readable("resting") == {old}
    for who in ("chem", "board", "gl_science"):
        assert readable(who) == {old, new}, who
    for who in ("binh", "moved", "left", "guardian", "chem2", "physics", "gl_maths", "admin"):
        assert readable(who) == set(), who
    assert see("chem", old, host=B).status_code == 404
    publish(lesson, version=2)
    assert readable() == {new}
    withdraw(lesson)
    assert readable() == set()


def test_a_lesson_uses_only_images_its_author_may_read(world, call, body, upload, written, saved):
    theirs = upload("chem2").json()["id"]
    refused = (400, {"content": ["image_not_found"]})
    assert told(call("chem", "post", "lessons/", body(content=image_document(theirs)))) == refused
    call("chem2", "post", "lessons/", body(content=image_document(theirs)))
    assert told(call("chem", "post", "lessons/", body(content=image_document(theirs)))) == refused
    lesson = written()
    sent = body(content=image_document(theirs), expected=1)
    assert told(call("chem", "post", f"lessons/{lesson['id']}/versions/", sent)) == refused
    # A question of the group's bank uses it: now he may read it, so he may use it.
    question = {
        "subject": world["CHEM"].pk,
        "grade_number": 7,
        "kind": "written",
        "difficulty": "know",
        "content": image_document(theirs),
    }
    assert call("chem2", "post", "online-tests/questions/", question).status_code == 201
    assert saved(lesson, content=image_document(theirs))["content"] == image_document(theirs)
