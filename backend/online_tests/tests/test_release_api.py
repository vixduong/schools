"""Results are released to a class: what its students and their Guardians see, and not a moment
before (docs/slices/3-slice-4.md). As the app role."""

import pytest
from django.utils import timezone

from online_tests.models import QuestionVersionImage
from schools.models import Enrollment, GuardianLink
from testing import A, B

from .conftest import (
    BLOCK_KINDS,
    CHOICE,
    DAY,
    HOUR,
    KINDS,
    STATEMENTS,
    TODAY,
    add_item,
    begin,
    image_document,
    options,
    over,
    past_deadline,
    pupil_of,
    shown_in,
    sit,
    step,
    text_document,
    without_source,
)

pytestmark = pytest.mark.usefixtures("as_app_role")

ANSWERS = {"single_choice": "aaaaaaaa", "true_false": {STATEMENTS[0]: True}, "written": "Của em"}


def constraint(name):
    return (400, {"constraint": [name]})


def told(response):
    return response.status_code, response.json()


@pytest.fixture
def guardian(world, scope):
    """`nobody` is the Guardian of the student of 7A."""
    with scope():
        GuardianLink.objects.create(
            school=world["school"],
            membership=world["nobody"],
            student=pupil_of(world),
            relation="mother",
            valid_from=TODAY - DAY,
        )
        return pupil_of(world).pk


@pytest.fixture
def child_results(client_of, guardian):
    """What a Guardian's page gives of the tests of a child."""

    def get(who="nobody", child=None):
        path = f"/api/portal/children/{child or guardian}/test-results/"
        return client_of(who).get(path, HTTP_HOST=A)

    return get


@pytest.fixture
def sat(world, scope, opened):
    """A test of 7A, over; its student's attempt waits for the mark of the written answer."""
    test = opened()
    with scope():
        attempt = sit(test, world["7A"], pupil_of(world), ANSWERS)
    over(test)
    return test, attempt


@pytest.fixture
def seen(call, child_results):
    """`seen(test)`: (the student's result, or None; does their list say there is one; what the
    Guardian sees)."""

    def read(test, who="student"):
        response = call(who, "get", f"my-tests/{test.pk}/result/")
        assert response.status_code in (200, 404)
        rows = {row["id"]: row["released"] for row in call(who, "get", "my-tests/").json()}
        result = response.json()["result"] if response.status_code == 200 else None
        return result, rows[test.pk], [row["result"] for row in child_results().json()]

    return read


HIDDEN = (None, False, [])


# --- when -----------------------------------------------------------------------------------------


def test_nothing_is_seen_before_the_release_nor_after_its_withdrawal(sat, mark, release, seen):
    test, attempt = sat
    assert seen(test) == HIDDEN
    mark(attempt, {"written": "3"})
    assert seen(test) == HIDDEN  # marked is not released
    assert release(test).status_code == 200
    assert seen(test) == (4.9, True, [4.9])  # (0 + 0.2 + 0 + 3) / 6.55
    assert release(test, undo=True).status_code == 200
    assert seen(test) == HIDDEN
    assert told(release(test, undo=True)) == constraint("onlinetestrelease_not_released")
    release(test)
    assert seen(test) == (4.9, True, [4.9])


def test_a_release_is_refused_while_something_is_missing(
    world, mates, scope, opened, call, mark, release, seen
):
    test = opened()
    with scope():
        attempt = sit(test, world["7A"], pupil_of(world), ANSWERS)
        late = begin(test, world["7A"], pupil_of(world, "mate"))
    mark(attempt, {"written": "3"})
    assert told(release(test)) == constraint("onlinetestrelease_window_open")
    over(test)
    assert told(release(test)) == constraint("onlinetestrelease_attempt_running")
    past_deadline(late, 11)
    assert told(release(test)) == constraint("onlinetestrelease_unmarked")
    with scope():
        late.refresh_from_db()
        assert late.submitted_by == "time"  # a refusal does not undo its ending
    assert seen(test) == HIDDEN
    mark(late, {"written": "0"})
    assert release(test).status_code == 200


def test_a_released_window_opens_no_more(world, scope, sat, mark, release, call):
    test, attempt = sat
    mark(attempt, {"written": "3"})
    release(test, show_answers=True)
    with scope():
        window = test.onlinetestclass_set.get()
    row = {
        "school_class": world["7A"].pk,
        "opens_at": window.opens_at.isoformat(),
        "closes_at": (timezone.now() + HOUR).isoformat(),
    }
    body = {"expected": 1, "classes": [row]}
    refused = call("chem", "put", f"tests/{test.pk}/classes/", body)
    assert told(refused) == constraint("onlinetestclass_released")


def test_each_class_has_its_own_release(world, mates, scope, opened, call, mark, release):
    test = opened(classes=("7A", "7B"))
    with scope():
        ours = sit(test, world["7A"], pupil_of(world), ANSWERS)
        sit(test, world["7B"], pupil_of(world, "binh"), ANSWERS)
    over(test)
    mark(ours, {"written": "3"})
    assert release(test).status_code == 200  # 7B still waits for a mark
    assert told(release(test, klass="7B")) == constraint("onlinetestrelease_unmarked")
    path = f"my-tests/{test.pk}/result/"
    assert call("student", "get", path).status_code == 200
    for who in ("binh", "mate"):  # of 7B; of 7A, and sat it not
        assert call(who, "get", path).status_code == 404


def test_who_sat_it_in_two_classes_waits_for_both(
    world, mates, scope, opened, move, mark, release, seen
):
    """The better attempt was sat in 7A: 7B alone says nothing of it, and nothing wrong."""
    test = opened(classes=("7A", "7B"), attempts=2)
    with scope():
        first = sit(test, world["7A"], pupil_of(world), ANSWERS)
    move()
    with scope():
        second = sit(test, world["7B"], pupil_of(world), ANSWERS)
    over(test)
    mark(first, {"written": "3"})
    mark(second, {"written": "1"})
    assert release(test, klass="7B").status_code == 200
    assert seen(test) == HIDDEN
    release(test)
    assert seen(test) == (4.9, True, [4.9])


# --- what -----------------------------------------------------------------------------------------


def test_what_a_student_sees_with_and_without_the_answers(scope, sat, mark, release, call):
    test, attempt = sat
    mark(attempt, {"written": "3"}, comment="Bài tốt")
    path = f"my-tests/{test.pk}/result/"
    release(test)
    page = call("student", "get", path)
    for secret in ("BIMAT", "bbbbbbbb", "Câu ", "Của em", "Chem"):
        assert secret not in page.content.decode(), secret
    body = page.json()
    with scope():
        attempt.refresh_from_db()
    assert body.pop("submitted_at") == timezone.localtime(attempt.submitted_at).isoformat()
    items = body.pop("items")
    assert body == {
        "id": test.pk,
        "title": "Bài 1",
        "subject_name": "CHEM",
        "number": 1,
        "result": 4.9,
        "show_answers": False,
    }
    nothing = dict.fromkeys(("content", "options", "given", "key", "solution"))
    assert items == [
        {"kind": "single_choice", "points": "0.05", "earned": "0.0000", "comment": "", **nothing},
        {"kind": "true_false", "points": "2.00", "earned": "0.2000", "comment": "", **nothing},
        {"kind": "short_answer", "points": "1.50", "earned": "0.0000", "comment": "", **nothing},
        {"kind": "written", "points": "3.00", "earned": "3.0000", "comment": "Bài tốt", **nothing},
    ]
    release(test, show_answers=True)
    body = call("student", "get", path).json()
    assert body["show_answers"] is True
    assert body["items"][0] == {
        **items[0],
        "content": text_document("Câu single_choice"),
        "options": KINDS["single_choice"]["options"],
        "given": "aaaaaaaa",
        "key": {"option": "bbbbbbbb"},
        "solution": text_document("BIMAT lời giải"),
    }


def test_a_guardian_sees_the_title_the_date_and_the_result_only(
    world, scope, sat, mark, release, child_results, call
):
    test, attempt = sat
    mark(attempt, {"written": "3"}, comment="Bài tốt")
    release(test, show_answers=True)
    with scope():
        attempt.refresh_from_db()
    day = timezone.localdate(attempt.submitted_at).isoformat()
    assert child_results().json() == [{"title": "Bài 1", "date": day, "result": 4.9}]
    assert call("nobody", "get", f"my-tests/{test.pk}/result/").status_code == 403
    assert child_results(who="student").json() == child_results().json()  # their own
    for who in ("chem", "board", "homeroom"):  # staff are no Guardians
        assert child_results(who=who).status_code == 404


def test_another_student_sees_nothing_of_it(world, mates, sat, mark, release, call, child_results):
    test, attempt = sat
    mark(attempt, {"written": "3"})
    release(test, show_answers=True)
    for who in ("mate", "binh"):
        assert call(who, "get", f"my-tests/{test.pk}/result/").status_code == 404
        assert child_results(who=who).status_code == 404


def test_a_mark_or_a_key_changed_after_the_release_shows_at_once(
    scope, sat, mark, release, seen, call, world
):
    test, attempt = sat
    mark(attempt, {"written": "3"})
    release(test)

    def changed():
        (klass,) = call("chem", "get", f"tests/{test.pk}/attempts/").json()
        return klass["grading"]["release"]["changed_after"]

    assert not changed()
    mark(attempt, {"written": "2"})
    assert seen(test)[0] == 3.4  # 2.2 / 6.55
    assert changed()
    release(test, show_answers=True)
    assert not changed()
    with scope():
        item = test.onlinetestitem_set.get(position=1).pk
    body = {"answer": {"option": "cccccccc"}, "reason": "Sai", "expected": None}
    done = call("chem", "post", f"items/{item}/correct-key/", body).json()
    assert (done["changed"], changed()) == (0, True)  # no mark is another, the key shown is
    release(test, show_answers=True)
    assert not changed()
    body = {**body, "answer": {"option": "aaaaaaaa"}, "expected": done["correction"]}
    assert call("chem", "post", f"items/{item}/correct-key/", body).status_code == 200
    page = call("student", "get", f"my-tests/{test.pk}/result/").json()
    assert (page["result"], page["items"][0]["key"]) == (3.4, {"option": "aaaaaaaa"})  # 2.25
    assert page["items"][0]["earned"] == "0.0500"
    assert changed()


def test_images_are_read_with_the_answers_only(
    world, scope, upload, open_test, raw_question, raw_version, see, release
):
    ids = {place: upload("chem").json()["id"] for place in ("content", "option", "solution")}
    choices = options(*CHOICE)
    choices[2]["content"] = image_document(ids["option"])
    with scope():
        test = open_test(kinds=("true_false",), status="draft")
        version = raw_version(
            raw_question(),
            kind="single_choice",
            content=image_document(ids["content"]),
            options=choices,
            answer={"option": CHOICE[1]},
            solution=image_document(ids["solution"]),
        )
        for pk in ids.values():
            QuestionVersionImage.objects.create(
                school=world["school"], version=version, image_id=pk
            )
        add_item(test, version, 2)
        step(test, "published", world["chem"])
        sit(test, world["7A"], pupil_of(world), {"true_false": {STATEMENTS[0]: True}})
    over(test)

    def readable():
        return [see("student", pk).status_code == 200 for pk in ids.values()]

    assert readable() == [False] * 3
    release(test)
    assert readable() == [False] * 3
    release(test, show_answers=True)
    assert readable() == [True] * 3
    release(test, undo=True)
    assert readable() == [False] * 3


def test_what_a_block_uses_is_read_with_the_answers_only(
    world, scope, blocks_in_a_test, see, release
):
    test, ids = blocks_in_a_test("true_false")
    with scope():
        sit(test, world["7A"], pupil_of(world), {"true_false": {STATEMENTS[0]: True}})
    over(test)

    def readable():
        return {
            (place, what)
            for place, stored in ids.items()
            for what, pk in stored.items()
            if see("student", pk, what=what).status_code == 200
        }

    assert readable() == set()
    release(test)
    assert readable() == set()
    release(test, show_answers=True)
    # Not the molecule itself: a question shows its picture.
    assert readable() == {(place, what) for place in ids for what in ("images", "figures")}


@pytest.mark.parametrize("place", ["content", "option", "statement", "solution"])
@pytest.mark.parametrize("block", BLOCK_KINDS)
def test_a_released_result_gives_a_block_without_its_source(
    world, scope, blocks_in_a_test, release, call, block, place
):
    asked, beside = "single_choice", "true_false"
    if place == "statement":
        asked, beside = beside, asked
    test, ids = blocks_in_a_test(beside, asked=asked)
    with scope():
        sit(test, world["7A"], pupil_of(world), {beside: ANSWERS[beside]})
    over(test)
    assert release(test, show_answers=True).status_code == 200
    items = call("student", "get", f"my-tests/{test.pk}/result/").json()["items"]
    (item,) = (item for item in items if item["kind"] == asked)
    assert shown_in(item, place)[block] == without_source(ids, place)[block]


# --- who ------------------------------------------------------------------------------------------


def test_a_class_is_released_by_who_teaches_the_subject_there(world, scope, opened, release, call):
    test = opened(classes=("7A", "7B"))
    over(test)
    for who, code in (
        ("chem2", 403),
        ("board", 403),
        ("gl_science", 403),
        ("homeroom", 404),
        ("student", 404),
        ("admin", 404),
    ):
        for undo in (False, True):
            assert release(test, who=who, undo=undo).status_code == code, who
    assert release(test, host=B).status_code == 404
    assert call("chem", "post", f"tests/{test.pk}/classes/999999/release/").status_code == 404
    assert release(test, klass="7B", who="chem2").status_code == 200


def test_the_class_page_says_when_and_by_whom(world, sat, mark, release, call):
    test, attempt = sat
    mark(attempt, {"written": "3"})
    answer = release(test, show_answers=True).json()
    said = dict(answer["grading"]["release"])
    assert said.pop("at") is not None
    assert said == {"by_name": "Chem", "show_answers": True, "changed_after": False}
    (klass,) = call("chem", "get", f"tests/{test.pk}/attempts/").json()
    assert klass == answer
    assert release(test, undo=True).json()["grading"]["release"] is None


def test_a_child_who_left_keeps_their_results_for_the_guardian(
    scope, sat, mark, release, child_results, world
):
    test, attempt = sat
    mark(attempt, {"written": "3"})
    release(test)
    with scope():
        rows = Enrollment.objects.filter(student=pupil_of(world))
        rows.update(valid_to=TODAY - DAY, reason_ended="dropped_out")
    assert [row["result"] for row in child_results().json()] == [4.9]
