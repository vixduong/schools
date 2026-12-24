"""Writing, approving, publishing and withdrawing online tests through the API, as the app role."""

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext

from accounts.models import RoleAssignment
from online_tests.models import OnlineTest, OnlineTestClass, OnlineTestItem, OnlineTestStep
from schools.models import Grade, SchoolYear, Student, Subject, SubjectGroup, Term
from tenancy.rls import school_scope
from testing import A, B

from .conftest import (
    DAY,
    PERIODIC,
    TODAY,
    Role,
    assign,
    at,
    behind,
    image_document,
    step,
    text_document,
)

pytestmark = pytest.mark.usefixtures("as_app_role")

NO_TESTS = ("admin", "homeroom", "primary", "student", "nobody")
WRONG_STATE = (400, {"status": ["wrong_state"]})
CHANGED = (400, {"expected": ["changed_meanwhile"]})


def constraint(name):
    return (400, {"constraint": [name]})


def told(response):
    return response.status_code, response.json()


def window(klass, opens_at=None, closes_at=None):
    return {
        "school_class": klass.pk,
        "opens_at": (opens_at or at(1, 8)).isoformat(),
        "closes_at": (closes_at or at(1, 10)).isoformat(),
    }


@pytest.fixture
def fields(world):
    """The body of a new Chemistry test for Grade 7, with any field replaced."""

    def make(**given):
        return {
            "title": "Kiểm tra 15 phút",
            "subject": world["CHEM"].pk,
            "grade_number": 7,
            "term": world["term"].pk,
            "kind": "regular",
            "instructions": text_document("Không dùng tài liệu"),
            "minutes": 15,
            "attempts": 2,
            "shuffle_questions": True,
            "shuffle_options": False,
            **given,
        }

    return make


@pytest.fixture
def raw(world, raw_test):
    """`raw("end_term", "submitted")`: a test as rows (`raw_test`), in a scope of its own."""

    def make(*args, **given):
        with school_scope(world["school"].pk):
            return raw_test(*args, **given)

    return make


@pytest.fixture
def act(call):
    """`act("chem", test, "submit")`: a step, as (status code, body)."""

    def request(who, test, action, **body):
        return told(call(who, "post", f"tests/{test.pk}/{action}/", body))

    return request


def status_of(world, test):
    with school_scope(world["school"].pk):
        return OnlineTest.objects.get(pk=test.pk).status


def version_of(call, question):
    listed = call("chem", "get", "questions/").json()["results"]
    return next(q["version"] for q in listed if q["id"] == question["id"])


# --- the slice's "done when" ------------------------------------------------------------------


def test_a_regular_test_is_written_and_published_to_7a_alone(world, call, made, body, fields):
    question = made()
    first = version_of(call, question)
    created = call("chem", "post", "tests/", fields())
    assert created.status_code == 201, created.content
    test = created.json()
    path = f"tests/{test['id']}/"
    assert (test["status"], test["version"], test["items"], test["classes"]) == ("draft", 1, [], [])
    assert {k: test[k] for k in fields()} == fields()

    items = {"items": [{"question_version": first, "points": "2.5"}], "expected": 1}
    given = call("chem", "put", f"{path}items/", items)
    assert given.status_code == 200, given.content
    classes = {"classes": [window(world["7A"])], "expected": 2}
    given = call("chem", "put", f"{path}classes/", classes)
    assert given.status_code == 200, given.content
    published = call("chem", "post", f"{path}publish/", {"expected": 3})
    assert published.status_code == 200, published.content
    assert published.json()["status"] == "published"
    assert [c["school_class_name"] for c in published.json()["classes"]] == ["7A"]

    # The question changes; the test does not.
    sent = body(content=text_document("Bản hai"), expected=1)
    assert call("chem", "post", f"questions/{question['id']}/versions/", sent).status_code == 201
    (item,) = call("chem", "get", path).json()["items"]
    assert (item["question_version"], item["number"]) == (first, 1)
    assert item["content"] == question["content"]
    assert (item["points"], item["answer"]) == ("2.50", question["answer"])
    assert item["newest_version"] == version_of(call, question) != first


def test_a_periodic_test_is_published_only_after_approval(world, call, act, raw):
    test = raw("end_term")
    assert act("chem", test, "publish", expected=1) == WRONG_STATE
    code, given = act("chem", test, "submit")
    assert (code, given["status"]) == (200, "submitted")
    assert act("chem", test, "publish", expected=1) == WRONG_STATE
    code, given = act("gl_science", test, "approve", expected=given["version"])
    assert (code, given["status"]) == (200, "approved")
    code, given = act("chem", test, "publish", expected=given["version"])
    assert (code, given["status"]) == (200, "published")
    history = [(s["from_status"], s["to_status"], s["by_name"]) for s in given["steps"]]
    assert history == [
        ("draft", "submitted", "Chem"),
        ("submitted", "approved", "Gl_Science"),
        ("approved", "published", "Chem"),
    ]


# --- the moves --------------------------------------------------------------------------------

BODIES = {
    "approve": {"expected": 1},
    "publish": {"expected": 1},
    "return": {"comment": "Sửa câu 1"},
    "withdraw": {"reason": "Nhầm lớp"},
}
# action: (who, the statuses it starts from, the status it leads to)
STEPS = {
    "submit": ("chem", {"draft"}, "submitted"),
    "take-back": ("chem", {"submitted"}, "draft"),
    "return": ("gl_science", {"submitted"}, "draft"),
    "approve": ("gl_science", {"submitted"}, "approved"),
    "publish": ("chem", {"approved"}, "published"),
    "withdraw": ("chem", {"published"}, "withdrawn"),
}


@pytest.mark.parametrize("status", PERIODIC)
def test_each_step_starts_where_it_may(world, act, raw, status):
    for action, (who, starts, end) in STEPS.items():
        test = raw("end_term", status)
        answer = act(who, test, action, **BODIES.get(action, {}))
        if status in starts:
            assert (answer[0], answer[1]["status"]) == (200, end), action
        else:
            assert answer == WRONG_STATE, action
            assert status_of(world, test) == status


def test_a_regular_test_has_no_approval(act, raw):
    assert act("chem", raw(), "submit") == WRONG_STATE
    assert act("gl_science", raw(), "approve", expected=1) == WRONG_STATE
    code, given = act("chem", raw(), "publish", expected=1)
    assert (code, given["status"]) == (200, "published")


def test_a_return_and_a_withdrawal_say_why(world, act, raw):
    submitted, published = raw("end_term", "submitted"), raw(status="published")
    for test, who, action, name in (
        (submitted, "gl_science", "return", "comment"),
        (published, "chem", "withdraw", "reason"),
    ):
        for body in ({}, {name: "  "}, {name: "x" * 501}):
            code, given = act(who, test, action, **body)
            assert (code, list(given)) == (400, [name])
        code, given = act(who, test, action, **{name: " Lý do "})
        assert (code, given["steps"][-1]["comment"]) == (200, "Lý do")


def test_an_approval_names_the_version_that_was_read(world, call, act, raw):
    test = raw("end_term", "submitted")
    assert act("chem", test, "take-back")[0] == 200
    changed = call("chem", "patch", f"tests/{test.pk}/", {"title": "Khác", "expected": 1})
    assert (changed.status_code, changed.json()["version"]) == (200, 2)
    assert act("chem", test, "submit")[0] == 200
    assert act("gl_science", test, "approve", expected=1) == CHANGED
    code, given = act("gl_science", test, "approve")
    assert (code, list(given)) == (400, ["expected"])
    assert status_of(world, test) == "submitted"
    assert act("gl_science", test, "approve", expected=2)[0] == 200


def test_publishing_names_the_version_that_was_shown(world, call, act, raw):
    """An old tab does not publish what it does not show."""
    test = raw()
    changed = call("chem", "patch", f"tests/{test.pk}/", {"title": "Khác", "expected": 1})
    assert changed.status_code == 200
    assert act("chem", test, "publish", expected=1) == CHANGED
    code, given = act("chem", test, "publish")
    assert (code, list(given)) == (400, ["expected"])
    assert status_of(world, test) == "draft"
    assert act("chem", test, "publish", expected=2)[0] == 200


def test_the_author_does_not_approve_as_group_leader(world, act, raw):
    with school_scope(world["school"].pk):
        science = SubjectGroup.objects.get(pk=world["CHEM"].subject_group_id)
        assign(world["school"], world["chem"], Role.GROUP_LEADER, subject_group=science)
    test = raw("end_term", "submitted")
    assert act("chem", test, "approve", expected=1)[0] == 403
    assert act("chem", test, "return", comment="Trả lại")[0] == 403
    assert act("board", test, "approve", expected=1)[0] == 200


@pytest.mark.parametrize(
    ("made", "name"),
    [
        ({"items": 0}, "onlinetest_without_items"),
        ({"classes": ()}, "onlinetest_without_classes"),
        ({"classes": ("7A", "7B")}, "onlinetestclass_taught"),
    ],
    ids=str,
)
def test_what_is_not_ready_is_not_published(world, act, raw, made, name):
    test = raw(**made)
    assert act("chem", test, "publish", expected=1) == constraint(name)
    assert status_of(world, test) == "draft"


# --- editing ----------------------------------------------------------------------------------


def test_a_draft_is_edited_field_by_field(call, raw):
    test = raw(instructions=text_document("Dặn dò"))
    for number, (name, value) in enumerate(
        {
            "title": "Tên mới",
            "minutes": 20,
            "attempts": 3,
            "instructions": None,
            "shuffle_options": True,
        }.items(),
        1,
    ):
        body = {name: value, "expected": number}
        response = call("chem", "patch", f"tests/{test.pk}/", body)
        assert response.status_code == 200, response.content
        assert (response.json()[name], response.json()["version"]) == (value, number + 1)


@pytest.mark.parametrize(
    ("given", "refused"),
    [
        ({"title": " "}, ["title"]),
        ({"title": "x" * 151}, ["title"]),
        ({"minutes": 0}, ["minutes"]),
        ({"minutes": 181}, ["minutes"]),
        ({"attempts": 6}, ["attempts"]),
        ({"grade_number": 5}, ["grade_number"]),
        ({"kind": "quiz"}, ["kind"]),
        ({"instructions": {"v": 1, "type": "html"}}, ["instructions"]),
        ({"instructions": image_document(1)}, ["instructions"]),
        ({"kind": "mid_term", "attempts": 2}, ["constraint"]),
    ],
    ids=lambda v: str(v)[:50],
)
def test_a_field_that_does_not_fit_is_refused(world, call, raw, fields, given, refused):
    created = call("chem", "post", "tests/", fields(**given))
    assert (created.status_code, list(created.json())) == (400, refused)
    test = raw()
    changed = call("chem", "patch", f"tests/{test.pk}/", {**given, "expected": 1})
    assert (changed.status_code, list(changed.json())) == (400, refused)
    with school_scope(world["school"].pk):
        assert OnlineTest.objects.get().version == 1


def test_another_schools_term_and_subject_are_not_found(world, call, fields):
    other = world["other"]
    with school_scope(other["school"].pk):
        year = SchoolYear.objects.get()
        term = Term.objects.create(
            school=other["school"],
            school_year=year,
            name="HK I",
            starts_on=TODAY - DAY,
            ends_on=TODAY + DAY,
        )
    for name, row in (("subject", other["CHEM"]), ("term", term)):
        response = call("chem", "post", "tests/", fields(**{name: row.pk}))
        assert (response.status_code, list(response.json())) == (400, [name])


def test_a_test_moves_only_to_a_subject_its_author_teaches(world, call, raw):
    test = raw(items=0, classes=())
    path = f"tests/{test.pk}/"
    for code in ("PHYS", "MATH"):
        body = {"subject": world[code].pk, "expected": 1}
        assert call("chem", "patch", path, body).status_code == 403, code
    with school_scope(world["school"].pk):
        assign(
            world["school"],
            world["chem"],
            Role.SUBJECT_TEACHER,
            subject=world["PHYS"],
            school_class=world["7A"],
        )
    response = call("chem", "patch", path, {"subject": world["PHYS"].pk, "expected": 1})
    assert (response.status_code, response.json()["subject"]) == (200, world["PHYS"].pk)


def edits(world, test):
    """Each way to edit a test, as (method, path, body without `expected`)."""
    with school_scope(world["school"].pk):
        version = test.onlinetestitem_set.get().question_version_id
    items = [{"question_version": version, "points": 3}]
    path = f"tests/{test.pk}/"
    return [
        ("patch", path, {"title": "Khác"}),
        ("put", f"{path}items/", {"items": items}),
        ("put", f"{path}classes/", {"classes": [window(world["7A"], at(2, 8), at(2, 10))]}),
    ]


def test_an_edit_from_an_old_page_is_refused(world, call, raw):
    test = raw()
    for method, path, body in edits(world, test):
        assert told(call("chem", method, path, {**body, "expected": 2})) == CHANGED
        response = call("chem", method, path, body)
        assert (response.status_code, list(response.json())) == (400, ["expected"])


@pytest.mark.parametrize("status", ["submitted", "published", "withdrawn"])
def test_a_test_out_of_the_authors_hands_is_not_edited(world, call, raw, status):
    test = raw("end_term", status)
    refusals = [
        told(call("chem", method, path, {**body, "expected": 1}))
        for method, path, body in edits(world, test)
    ]
    moved = constraint("onlinetest_frozen") if status == "published" else WRONG_STATE
    assert refusals == [WRONG_STATE, WRONG_STATE, moved]


def test_an_edit_after_approval_loses_it(world, call, act, raw):
    for at_edit in (0, 1):
        test = raw("end_term", "approved")
        method, path, body = edits(world, test)[at_edit]
        response = call("chem", method, path, {**body, "expected": 1})
        assert response.status_code == 200, response.content
        assert (response.json()["status"], response.json()["version"]) == ("draft", 2)
        last = response.json()["steps"][-1]
        assert (last["from_status"], last["to_status"]) == ("approved", "draft")
        assert act("chem", test, "publish", expected=2) == WRONG_STATE


def test_an_edit_that_changes_nothing_keeps_the_approval(world, call, raw):
    """What is sent is what is stored: no step and no new version."""
    test = raw("end_term", "approved", items=2, instructions=text_document("Dặn dò"))
    path = f"tests/{test.pk}/"
    shown = call("chem", "get", path).json()
    names = ("title", "subject", "term", "kind", "minutes", "instructions", "shuffle_options")
    items = [{n: i[n] for n in ("question_version", "points")} for i in shown["items"]]
    for method, to, body in (
        ("patch", path, {}),
        ("patch", path, {name: shown[name] for name in names}),
        ("put", f"{path}items/", {"items": items}),
    ):
        response = call("chem", method, to, {**body, "expected": 1})
        assert (response.status_code, response.json()) == (200, shown), body
    # The same questions in another order, or worth something else, are a change.
    body = {"items": items[::-1], "expected": 1}
    changed = call("chem", "put", f"{path}items/", body).json()
    assert (changed["status"], changed["version"]) == ("draft", 2)
    body = {"items": [items[1], {**items[0], "points": "3"}], "expected": 2}
    assert call("chem", "put", f"{path}items/", body).json()["version"] == 3


def test_a_refused_edit_keeps_the_approval(world, call, raw):
    test = raw("end_term", "approved")
    body = {"grade_number": 8, "expected": 1}
    response = call("chem", "patch", f"tests/{test.pk}/", body)
    assert told(response) == constraint("onlinetestclass_fits")
    assert status_of(world, test) == "approved"


def test_the_classes_of_an_approved_test_change_and_it_stays_approved(world, call, raw):
    test = raw("end_term", "approved")
    method, path, body = edits(world, test)[2]
    response = call("chem", method, path, {**body, "expected": 1})
    assert response.status_code == 200, response.content
    assert (response.json()["status"], response.json()["version"]) == ("approved", 2)


ADD = """
WITH held AS (UPDATE online_tests_onlinetest SET version = version + 1, title = 'Người khác'
               WHERE id = %s RETURNING id)
SELECT id FROM held
"""


def test_of_two_edits_at_once_the_second_is_refused(
    world, call, client_of, raw, app_conn, lock_wait
):
    test = raw()
    client_of("chem")
    response = behind(
        app_conn,
        lock_wait,
        world["school"],
        ADD,
        [test.pk],
        lambda: call("chem", "patch", f"tests/{test.pk}/", {"title": "Của tôi", "expected": 1}),
    )
    assert told(response) == CHANGED


# --- the questions ----------------------------------------------------------------------------


def test_the_questions_are_replaced_as_a_whole(world, call, raw, made):
    test = raw(items=2)
    versions = [version_of(call, made()) for _ in range(3)]
    items = [{"question_version": pk, "points": "0.05"} for pk in reversed(versions)]
    path = f"tests/{test.pk}/items/"
    response = call("chem", "put", path, {"items": items, "expected": 1})
    assert response.status_code == 200, response.content
    assert [i["question_version"] for i in response.json()["items"]] == versions[::-1]
    with school_scope(world["school"].pk):
        rows = OnlineTestItem.objects.filter(test=test).order_by("position")
        assert [r.position for r in rows] == [1, 2, 3]
    response = call("chem", "put", path, {"items": [], "expected": 2})
    assert (response.status_code, response.json()["items"]) == (200, [])


def test_a_list_with_one_wrong_question_changes_nothing(world, call, raw, made, body):
    test = raw()
    good = made()
    path = f"tests/{test.pk}/items/"
    ours = version_of(call, good)
    newer = call("chem", "post", f"questions/{good['id']}/versions/", body(expected=1)).json()[
        "version"
    ]
    physics = made("physics", subject=world["PHYS"].pk)["version"]
    maths = made("maths", subject=world["MATH"].pk)["version"]
    not_found = (400, {"items": ["question_not_found"]})
    for wrong, refusal in (
        ([maths], not_found),  # hers, which he may not read
        ([999_999], not_found),
        ([physics], constraint("onlinetestitem_fits")),
        ([ours], constraint("onlinetestitem_question_once")),
        ([newer], constraint("onlinetestitem_question_once")),
    ):
        items = [{"question_version": pk, "points": 1} for pk in [ours, *wrong]]
        assert told(call("chem", "put", path, {"items": items, "expected": 1})) == refusal, wrong
    for bad in (
        {"question_version": ours},
        {"question_version": ours, "points": 0},
        {"question_version": ours, "points": 100.01},
        {"question_version": ours, "points": 1.001},
        {"question_version": 10**30, "points": 1},
        {"question_version": "x", "points": 1},
        "x",
    ):
        response = call("chem", "put", path, {"items": [bad], "expected": 1})
        assert (response.status_code, list(response.json())) == (400, ["items"]), bad
    with school_scope(world["school"].pk):
        assert OnlineTestItem.objects.filter(test=test).count() == 1


# --- the classes ------------------------------------------------------------------------------


def test_each_class_has_its_own_window(world, call, raw):
    test = raw(classes=())
    classes = [window(world["7A"]), window(world["7B"], at(2, 8), at(2, 9))]
    path = f"tests/{test.pk}/classes/"
    response = call("chem", "put", path, {"classes": classes, "expected": 1})
    assert response.status_code == 200, response.content
    given = response.json()["classes"]
    assert [c["school_class_name"] for c in given] == ["7A", "7B"]
    assert given[1]["opens_at"] == at(2, 8).isoformat()
    # 7A alone, an hour later
    classes = [window(world["7A"], at(1, 9), at(1, 11))]
    response = call("chem", "put", path, {"classes": classes, "expected": 2})
    (only,) = response.json()["classes"]
    assert (only["opens_at"], only["closes_at"]) == (at(1, 9).isoformat(), at(1, 11).isoformat())


def test_a_class_or_a_window_that_does_not_fit_is_refused(world, call, raw):
    test = raw()
    path = f"tests/{test.pk}/classes/"
    for given, refusal in (
        ([window(world["7A"]), window(world["7A"])], (400, {"classes": ["duplicate"]})),
        ([window(world["7A"], at(1, 8), at(1, 8, 30))], constraint("onlinetestclass_too_short")),
        ([window(world["7A"], at(1), at(90))], constraint("onlinetestclass_outside_term")),
        (
            [window(world["7A"], at(1, 9), at(1, 8))],
            constraint("onlinetestclass_closes_after_opens"),
        ),
        ([{**window(world["7A"]), "school_class": 999_999}], constraint("onlinetestclass_fits")),
    ):
        response = call("chem", "put", path, {"classes": given, "expected": 1})
        assert told(response) == refusal
    for bad in ({"school_class": 10**30}, {"opens_at": "x"}, {"closes_at": None}):
        given = [{**window(world["7A"]), **bad}]
        response = call("chem", "put", path, {"classes": given, "expected": 1})
        assert (response.status_code, list(response.json())) == (400, ["classes"]), bad
    with school_scope(world["school"].pk):
        assert OnlineTestClass.objects.get(test=test).opens_at == at(1, 8)


def test_a_published_window_is_only_made_longer(world, call, raw):
    test = raw(status="published")
    path = f"tests/{test.pk}/classes/"
    for given in (
        [window(world["7A"], at(1, 8), at(1, 9))],
        [window(world["7A"], at(1, 7), at(1, 11))],
        [window(world["7A"]), window(world["7B"])],
        [],
    ):
        response = call("chem", "put", path, {"classes": given, "expected": 1})
        assert told(response) == constraint("onlinetest_frozen")
    given = [window(world["7A"], at(1, 8), at(1, 11))]
    response = call("chem", "put", path, {"classes": given, "expected": 1})
    assert response.status_code == 200, response.content
    assert response.json()["classes"][0]["closes_at"] == at(1, 11).isoformat()


# --- who --------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "who", ["board", "gl_science", "physics", "maths", "homeroom", "primary", "admin", "student"]
)
def test_only_a_teacher_of_the_subject_writes_a_test(world, call, fields, who):
    assert call(who, "post", "tests/", fields()).status_code == 403
    with school_scope(world["school"].pk):
        assert not OnlineTest.objects.exists()


def test_who_reads_a_test(world, call, raw):
    """The author, the board, the group leader, and who teaches the subject in a class of it."""
    ours, shared = raw(), raw(classes=("7A", "7B"))
    for who, seen in (
        ("chem", [shared, ours]),
        ("board", [shared, ours]),
        ("gl_science", [shared, ours]),
        ("chem2", [shared]),
        ("physics", []),
        ("maths", []),
        ("gl_maths", []),
    ):
        listed = call(who, "get", "tests/")
        assert [t["id"] for t in listed.json()["results"]] == [t.pk for t in seen], who
        for test in (ours, shared):
            code = call(who, "get", f"tests/{test.pk}/").status_code
            assert code == (200 if test in seen else 404), who
    for who in NO_TESTS:
        assert call(who, "get", "tests/").status_code == 403, who
        assert call(who, "get", f"tests/{shared.pk}/").status_code == 404, who
    assert call("chem", "get", f"tests/{ours.pk}/", host=B).status_code == 404
    assert call("chem", "get", "tests/", host=B).json()["results"] == []


def test_nothing_is_open_without_signing_in(client, world):
    for path in ("tests/", "tests/to-approve/", "tests/1/"):
        assert client.get(f"/api/online-tests/{path}", HTTP_HOST=A).status_code == 403


def test_nobody_but_the_author_edits(world, call, raw):
    test = raw(classes=("7A", "7B"))
    calls = [
        *((m, path, {**body, "expected": 1}) for m, path, body in edits(world, test)),
        *(
            ("post", f"tests/{test.pk}/{action}/", {})
            for action in ("submit", "take-back", "publish")
        ),
    ]
    for method, path, body in calls:
        for who, code in (("chem2", 403), ("gl_science", 403), ("board", 403), ("maths", 404)):
            assert call(who, method, path, body).status_code == code, (who, path)


def test_who_approves_and_returns(world, act, raw):
    for action, body in (("approve", {"expected": 1}), ("return", {"comment": "Sửa"})):
        test = raw("end_term", "submitted", classes=("7A", "7B"))
        for who, code in (("chem2", 403), ("gl_maths", 404), ("physics", 404), ("board", 200)):
            assert act(who, test, action, **body)[0] == code, (who, action)


def end_roles(world, name):
    with school_scope(world["school"].pk):
        RoleAssignment.objects.filter(membership=world[name]).update(valid_to=TODAY - DAY)


def test_the_board_withdraws_only_when_the_author_no_longer_teaches(world, call, act, raw):
    test, draft = raw(status="published"), raw()
    assert act("gl_science", test, "withdraw", reason="Sai đề")[0] == 403
    assert act("board", test, "withdraw", reason="Sai đề")[0] == 403
    end_roles(world, "chem")
    given = call("chem", "get", f"tests/{test.pk}/")  # still theirs to read
    assert given.status_code == 200
    assert not any(given.json()["can"].values())
    assert (given.json()["items"][0]["answer"], given.json()["items"][0]["solution"]) == (
        None,
        None,
    )
    assert act("chem", test, "withdraw", reason="Sai đề")[0] == 403
    assert call("chem", "patch", f"tests/{draft.pk}/", {"expected": 1}).status_code == 403
    assert act("gl_science", test, "withdraw", reason="Sai đề")[0] == 403
    code, given = act("board", test, "withdraw", reason="Sai đề")
    assert (code, given["status"]) == (200, "withdrawn")


def test_an_author_on_the_principal_board_withdraws_after_the_assignment(world, call, act, raw):
    test = raw(status="published")
    end_roles(world, "chem")
    with school_scope(world["school"].pk):
        assign(world["school"], world["chem"], Role.PRINCIPAL_BOARD)
    assert call("chem", "get", f"tests/{test.pk}/").json()["can"]["withdraw"]
    code, given = act("chem", test, "withdraw", reason="Sai đề")
    assert (code, given["status"]) == (200, "withdrawn")


def test_an_author_with_no_bank_left_still_lists_their_tests(world, call, raw):
    test = raw()
    end_roles(world, "chem")
    response = call("chem", "get", "tests/")
    assert response.status_code == 200
    assert [t["id"] for t in response.json()["results"]] == [test.pk]


def test_what_each_may_do_is_what_the_server_takes(world, call, raw):
    """`can` of every status, for the author and for the approver."""
    everything = {
        "edit", "edit_classes", "submit", "take_back", "review", "publish", "withdraw", "close",
        "copy",
    }  # fmt: skip
    mine = {
        "draft": {"edit", "edit_classes", "submit"},
        "submitted": {"take_back"},
        "approved": {"edit", "edit_classes", "publish"},
        "published": {"edit_classes", "withdraw"},
        "withdrawn": set(),
    }
    for status, expected in mine.items():
        test = raw("end_term", status)
        can = call("chem", "get", f"tests/{test.pk}/").json()["can"]
        assert can.keys() == everything
        assert {name for name in can if can[name]} == {*expected, "copy"}, status
        can = call("gl_science", "get", f"tests/{test.pk}/").json()["can"]
        assert {n for n in can if can[n]} == ({"review"} if status == "submitted" else set())
    can = call("chem", "get", f"tests/{raw().pk}/").json()["can"]
    assert {name for name in can if can[name]} == {"edit", "edit_classes", "publish", "copy"}


# --- lists and copies -------------------------------------------------------------------------


def test_the_list_is_filtered(world, call, raw):
    draft, published = raw(), raw("end_term", "published")
    both = raw(classes=("7A", "7B"))

    def listed(**query):
        response = call("board", "get", "tests/", **query)
        assert response.status_code == 200, response.content
        return [t["id"] for t in response.json()["results"]]

    assert listed() == [both.pk, published.pk, draft.pk]
    assert listed(status="published") == [published.pk]
    assert listed(subject=world["CHEM"].pk, term=world["term"].pk) == listed()
    assert listed(subject=world["PHYS"].pk) == listed(term=999_999) == []
    assert listed(**{"class": world["7B"].pk}) == [both.pk]
    assert listed(**{"class": world["7A"].pk}) == listed()  # each once
    for query in ({"status": "x"}, {"subject": "x"}, {"class": "x"}):
        assert call("board", "get", "tests/", **query).status_code == 400
    assert call("board", "get", "tests/", cursor="cD14").status_code == 404


def test_the_inbox_holds_what_waits_for_this_approver(world, call, raw):
    with school_scope(world["school"].pk):
        science = SubjectGroup.objects.get(pk=world["CHEM"].subject_group_id)
        assign(world["school"], world["chem"], Role.GROUP_LEADER, subject_group=science)
    waiting = raw("end_term", "submitted")
    raw("end_term"), raw("end_term", "approved"), raw()

    def inbox(who):
        return [t["id"] for t in call(who, "get", "tests/to-approve/").json()]

    assert inbox("gl_science") == inbox("board") == [waiting.pk]
    assert inbox("chem") == []  # their own
    assert inbox("gl_maths") == []
    for who in ("chem2", *NO_TESTS):
        assert call(who, "get", "tests/to-approve/").status_code == 403, who


def test_the_lists_and_a_test_take_a_fixed_number_of_queries(world, call, raw):
    def count(path):
        call("gl_science", "get", path)
        with CaptureQueriesContext(connection) as queries:
            response = call("gl_science", "get", path)
        assert response.status_code == 200
        return len(queries)

    small = raw("end_term", "submitted")
    few = [count(p) for p in ("tests/", "tests/to-approve/", f"tests/{small.pk}/")]
    large = raw("end_term", "submitted", items=10, classes=("7A", "7B"))
    for _ in range(5):
        raw("end_term", "submitted")
    many = [count(p) for p in ("tests/", "tests/to-approve/", f"tests/{large.pk}/")]
    assert many == few


def test_the_list_says_nothing_of_the_questions(call, raw):
    raw()
    response = call("chem", "get", "tests/")
    (row,) = response.json()["results"]
    assert "items" not in row and "Bí mật" not in response.content.decode()
    assert "Bí mật" in call("chem", "get", f"tests/{row['id']}/").content.decode()


def test_a_copy_is_a_draft_of_the_copiers_own(world, call, raw):
    test = raw("end_term", "approved", items=2, classes=("7A", "7B"), title="Cuối kỳ")
    response = call("chem2", "post", f"tests/{test.pk}/copy/")
    assert response.status_code == 201, response.content
    copied, source = response.json(), call("chem", "get", f"tests/{test.pk}/").json()
    assert copied["id"] != test.pk
    assert (copied["author"], copied["status"], copied["version"]) == (
        world["chem2"].pk,
        "draft",
        1,
    )
    assert (copied["classes"], copied["steps"]) == ([], [])
    for name in ("title", "subject", "grade_number", "term", "kind", "minutes", "attempts"):
        assert copied[name] == source[name], name
    assert copied["items"] == source["items"]
    for who, code in (("gl_science", 403), ("board", 403), ("physics", 404)):
        assert call(who, "post", f"tests/{test.pk}/copy/").status_code == code, who


def test_a_test_of_an_inactive_subject_is_not_copied(world, call, raw):
    test = raw()
    with school_scope(world["school"].pk):
        Subject.objects.filter(pk=world["CHEM"].pk).update(is_active=False)
    assert not call("chem", "get", f"tests/{test.pk}/").json()["can"]["copy"]
    assert call("chem", "post", f"tests/{test.pk}/copy/").status_code == 403
    with school_scope(world["school"].pk):
        assert OnlineTest.objects.count() == 1


def test_a_student_of_the_class_sees_nothing_of_the_staffs_pages(world, call, raw):
    """What they are given is `my-tests/` (test_attempt_api.py)."""
    test = raw(status="published")
    with school_scope(world["school"].pk):
        assert Student.objects.filter(membership=world["student"]).exists()
    for path in ("tests/", "tests/to-approve/", f"tests/{test.pk}/"):
        assert call("student", "get", path).status_code in (403, 404)


def test_a_step_that_waited_behind_another_is_refused(
    world, call, client_of, raw, app_conn, lock_wait
):
    """Taken back while the approver approves."""
    test = raw("end_term", "submitted")
    client_of("gl_science")
    sql = """INSERT INTO online_tests_onlineteststep
        (school_id, test_id, from_status, to_status, by_id, comment)
        VALUES (%s, %s, '', 'draft', %s, '')"""
    response = behind(
        app_conn,
        lock_wait,
        world["school"],
        sql,
        [world["school"].pk, test.pk, world["chem"].pk],
        lambda: call("gl_science", "post", f"tests/{test.pk}/approve/", {"expected": 1}),
    )
    assert told(response) == WRONG_STATE
    with school_scope(world["school"].pk):
        assert OnlineTestStep.objects.filter(test=test).count() == 2


# --- the triggers' locks: a direct write that is not committed yet --------------------------------

ITEM = """INSERT INTO online_tests_onlinetestitem
    (school_id, test_id, position, question_version_id, points) VALUES (%s, %s, 2, %s, 1)"""
CLASS = """INSERT INTO online_tests_onlinetestclass
    (school_id, test_id, school_class_id, opens_at, closes_at)
    SELECT school_id, test_id, %s, opens_at, closes_at
      FROM online_tests_onlinetestclass WHERE test_id = %s"""


@pytest.fixture
def waits(world, client_of, call, app_conn, lock_wait):
    """`waits(sql, params, test, action, body)`: the author's step waits for that open write, then
    answers by what it left. `then` as in `behind`."""

    def run(sql, params, test, action, body=None, then=None):
        client_of("chem")
        return behind(
            app_conn,
            lock_wait,
            world["school"],
            sql,
            params,
            lambda: call("chem", "post", f"tests/{test.pk}/{action}/", body),
            then,
        )

    return run


def test_publishing_takes_the_author_before_their_assignment(world, raw, waits):
    """The order of a deactivation (schools.views), or the two deadlock. Held as a plain UPDATE
    does: behind FOR UPDATE the foreign key of the step waits already, before the trigger."""
    held = "SELECT 1 FROM accounts_membership WHERE id = %s FOR NO KEY UPDATE"
    ends = "UPDATE accounts_roleassignment SET valid_to = %s WHERE membership_id = %s"
    pk = world["chem"].pk
    then = (ends, [TODAY - DAY, pk])
    response = waits(held, [pk], raw(), "publish", {"expected": 1}, then=then)
    assert told(response) == constraint("onlinetestclass_taught")


def test_publishing_waits_for_the_end_of_the_authors_assignment(world, raw, waits):
    sql = "UPDATE accounts_roleassignment SET valid_to = %s WHERE membership_id = %s"
    test = raw()
    response = waits(sql, [TODAY - DAY, world["chem"].pk], test, "publish", {"expected": 1})
    assert told(response) == constraint("onlinetestclass_taught")


def test_publishing_waits_for_a_membership_that_is_ending(world, raw, waits):
    sql = "UPDATE accounts_membership SET status = 'inactive' WHERE id = %s"
    response = waits(sql, [world["chem"].pk], raw(), "publish", {"expected": 1})
    assert told(response) == constraint("onlinetestclass_taught")


def test_publishing_waits_for_a_term_that_is_moving(world, raw, waits):
    sql = "UPDATE schools_term SET ends_on = %s WHERE id = %s"
    response = waits(sql, [TODAY, world["term"].pk], raw(), "publish", {"expected": 1})
    assert told(response) == constraint("onlinetestclass_outside_term")


def test_publishing_waits_for_a_grade_that_is_changing(world, raw, waits):
    sql = "UPDATE schools_grade SET number = 8 WHERE id = %s"
    response = waits(sql, [world["7A"].grade_id], raw(), "publish", {"expected": 1})
    assert told(response) == constraint("onlinetestclass_fits")


def test_publishing_waits_for_a_class_that_is_moving(world, raw, waits):
    with school_scope(world["school"].pk):
        level = world["7A"].grade.level
        eight = Grade.objects.create(school=world["school"], level=level, number=8)
    sql = "UPDATE schools_schoolclass SET grade_id = %s WHERE id = %s"
    response = waits(sql, [eight.pk, world["7A"].pk], raw(), "publish", {"expected": 1})
    assert told(response) == constraint("onlinetestclass_fits")


def test_submitting_waits_for_a_question_being_added(world, raw, raw_question, raw_version, waits):
    test = raw("end_term")
    with school_scope(world["school"].pk):
        version = raw_version(raw_question())
    response = waits(ITEM, [world["school"].pk, test.pk, version.pk], test, "submit")
    assert response.status_code == 200, response.content
    assert len(response.json()["items"]) == 2  # what the approver reads has it


def test_publishing_waits_for_a_class_being_added(world, raw, waits):
    test = raw()
    response = waits(CLASS, [world["7B"].pk, test.pk], test, "publish", {"expected": 1})
    assert told(response) == constraint("onlinetestclass_taught")  # 7B is another teacher's


def test_a_direct_step_starts_where_the_one_before_it_ended(world, raw, app_conn, lock_wait):
    test = raw("end_term", "submitted")
    sql = """INSERT INTO online_tests_onlineteststep
        (school_id, test_id, from_status, to_status, by_id, comment)
        VALUES (%s, %s, '', 'approved', %s, '')"""

    def publish():
        with school_scope(world["school"].pk):
            return step(test, "published", world["chem"]).pk

    params = [world["school"].pk, test.pk, world["gl_science"].pk]
    pk = behind(app_conn, lock_wait, world["school"], sql, params, publish)
    with school_scope(world["school"].pk):
        assert OnlineTestStep.objects.get(pk=pk).from_status == "approved"
    assert status_of(world, test) == "published"
