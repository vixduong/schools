"""Students sit online tests through the API, as the app role: nothing of the key reaches them, no
answer is lost, and none is taken outside the attempt's time (docs/slices/3-slice-3.md)."""

from decimal import Decimal
from io import StringIO
from itertools import count

import pytest
from django.core.management import CommandError, call_command
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from accounts.models import Membership, RoleAssignment
from online_tests.attempts import end
from online_tests.models import Attempt, AttemptAnswer, ItemMark, QuestionVersionImage
from schools.models import Enrollment, GuardianLink, Student, Term
from schools.tests.factories import make_student
from tenancy.rls import school_scope
from testing import A, B, enroll, make_account, owner_role, sign_in

from .conftest import (
    CHOICE,
    DAY,
    HOUR,
    KINDS,
    MINUTE,
    POINTS,
    STATEMENTS,
    TODAY,
    add_item,
    as_if,
    begin,
    behind,
    image_document,
    item_of,
    options,
    past_deadline,
    pupil_of,
    step,
    text_document,
)

pytestmark = pytest.mark.usefixtures("as_app_role")

STAFF = ("admin", "board", "gl_science", "homeroom", "chem", "chem2", "primary", "nobody")


def constraint(name):
    return (400, {"constraint": [name]})


def told(response):
    return response.status_code, response.json()


@pytest.fixture
def scope(world):
    return lambda: school_scope(world["school"].pk)


@pytest.fixture
def opened(scope, open_test):
    """`opened(attempts=2)`: `open_test` in a scope of its own."""

    def make(**fields):
        with scope():
            return open_test(**fields)

    return make


@pytest.fixture
def mates(world):
    """Two more students who sign in: `mate` of 7A and `binh` of 7B."""
    school = world["school"]
    for name, klass in (("mate", "7A"), ("binh", "7B")):
        account = make_account(f"{name}@example.com", display_name=name.title())
        with school_scope(school.pk):
            world[name] = Membership.objects.create(school=school, account=account)
            pupil = make_student(school, name.title())
            enroll(school, pupil, world[klass])
            Student.objects.filter(pk=pupil.pk).update(membership=world[name])
    return world


@pytest.fixture
def start(call):
    """`start(test)`: the student starts it; what the API gives."""

    def post(test, who="student", code=201):
        response = call(who, "post", f"my-tests/{test.pk}/attempts/")
        assert response.status_code == code, response.content
        return response.json()

    return post


@pytest.fixture
def put(call):
    """`put(attempt, {"written": "Bài làm"}, seq=2)`: saves answers by the question's kind, from a
    device that has the answer before (`base`)."""

    def save(attempt, answers, seq=1, who="student", base=None):
        ids = {item["kind"]: item["id"] for item in attempt["items"]}
        rest = {"seq": seq, "base": seq - 1 if base is None else base}
        body = [{"item": ids[kind], "answer": a, **rest} for kind, a in answers.items()]
        return call(who, "put", f"my-attempts/{attempt['id']}/answers/", {"answers": body})

    return save


@pytest.fixture
def submit(call):
    def post(attempt, who="student", **body):
        return call(who, "post", f"my-attempts/{attempt['id']}/submit/", body)

    return post


def saved(response):
    assert response.status_code == 200, response.content
    return [(a["seq"], a["taken"]) for a in response.json()["answers"]]


def row_of(world, attempt):
    with school_scope(world["school"].pk):
        return Attempt.objects.get(pk=attempt["id"])


def marks_of(world, attempt):
    with school_scope(world["school"].pk):
        marks = ItemMark.objects.filter(attempt=attempt["id"])
        return dict(marks.values_list("item__question_version__kind", "points"))


RIGHT = {
    "single_choice": "bbbbbbbb",
    "true_false": dict(zip(STATEMENTS, (True, False, True, False), strict=True)),
    "short_answer": "bimat 1.5 ",
    "written": "Bài làm",
}


# --- the slice's "done when" ----------------------------------------------------------------------


def test_a_student_goes_on_with_another_device_by_the_same_clock(world, opened, start, put, submit):
    attempt = start(opened())
    assert put(attempt, {"written": "Một nửa", "single_choice": "aaaaaaaa"}).status_code == 200

    second = sign_in(A, "student@example.com")  # the network and the first device are gone
    path = f"/api/online-tests/my-attempts/{attempt['id']}/"
    found = second.get(path, HTTP_HOST=A).json()
    assert (found["started_at"], found["deadline"]) == (attempt["started_at"], attempt["deadline"])
    given = {item["kind"]: (item["given"], item["seq"]) for item in found["items"]}
    assert given == {
        "single_choice": ("aaaaaaaa", 1),
        "true_false": (None, 0),
        "short_answer": (None, 0),
        "written": ("Một nửa", 1),
    }
    assert put(found, RIGHT, seq=2).status_code == 200
    done = submit(found).json()
    assert (done["status"], done["submitted_by"], done["items"]) == ("submitted", "student", [])
    assert marks_of(world, attempt) == {
        "single_choice": Decimal("0.05"),
        "true_false": 2,
        "short_answer": Decimal("1.5"),
    }


# --- starting -------------------------------------------------------------------------------------


def test_an_attempt_gives_the_clock_and_the_questions(world, opened, start):
    attempt = start(opened(instructions=text_document("Dặn dò")))
    row = row_of(world, attempt)
    assert (attempt["title"], attempt["subject_name"], attempt["number"]) == ("Bài 1", "CHEM", 1)
    assert attempt["instructions"] == text_document("Dặn dò")
    assert (row.deadline - row.started_at, attempt["status"]) == (45 * MINUTE, "running")
    assert attempt["started_at"] <= attempt["now"] < attempt["deadline"]
    points = [(kind, f"{Decimal(value):.2f}") for kind, value in POINTS.items()]
    assert [(i["kind"], i["points"]) for i in attempt["items"]] == points
    assert attempt["items"][0]["options"] == options(*CHOICE)


def test_a_double_press_starts_one(world, scope, opened, start):
    test = opened(attempts=3)
    first = start(test)
    again = start(test, code=200)
    assert (again["id"], again["deadline"]) == (first["id"], first["deadline"])
    with scope():
        assert Attempt.objects.count() == 1


def test_the_limit_and_the_window_are_told_by_name(scope, opened, start, submit, call):
    test = opened()
    submit(start(test), unanswered_ok=True)
    response = call("student", "post", f"my-tests/{test.pk}/attempts/")
    assert told(response) == constraint("attempt_limit")
    now = timezone.now()
    for opens, closes in ((1, 3), (-3, -1)):
        other = opened()
        with scope():
            window = other.onlinetestclass_set.get()
        as_if(window, opens_at=now + opens * HOUR, closes_at=now + closes * HOUR)
        response = call("student", "post", f"my-tests/{other.pk}/attempts/")
        assert told(response) == constraint("attempt_in_window")


def test_only_a_test_of_ones_own_class_is_started(mates, opened, call, start):
    ours = opened()
    assert call("binh", "post", f"my-tests/{ours.pk}/attempts/").status_code == 404
    for status in ("draft", "withdrawn"):
        hidden = opened(status=status)
        assert call("student", "post", f"my-tests/{hidden.pk}/attempts/").status_code == 404
    assert call("student", "post", "my-tests/999999/attempts/").status_code == 404
    start(ours, "mate")


def test_the_order_is_drawn_once_and_kept(opened, start, call):
    plain = start(opened(kinds=("single_choice", "true_false")))
    orders = [[o["id"] for o in item["options"]] for item in plain["items"]]
    assert orders == [list(CHOICE), list(STATEMENTS)]  # the author's, unless shuffled
    seen, questions = set(), set()
    for _ in range(8):
        attempt = start(opened(shuffle_questions=True, shuffle_options=True))
        order = {i["kind"]: [o["id"] for o in i["options"]] for i in attempt["items"]}
        assert sorted(order) == sorted(KINDS)
        assert sorted(order["single_choice"]) == list(CHOICE)
        seen.add(tuple(order["single_choice"]))
        questions.add(tuple(i["kind"] for i in attempt["items"]))
        again = call("student", "get", f"my-attempts/{attempt['id']}/").json()
        assert again["items"] == attempt["items"]
    assert len(seen) > 1 and len(questions) > 1


# --- saving ---------------------------------------------------------------------------------------


def test_the_highest_seq_counts_whatever_comes_when(opened, start, put, call):
    attempt = start(opened())

    def now_given():
        found = call("student", "get", f"my-attempts/{attempt['id']}/").json()
        return next((i["given"], i["seq"]) for i in found["items"] if i["kind"] == "written")

    assert saved(put(attempt, {"written": "một"}, 1)) == [(1, True)]
    assert saved(put(attempt, {"written": "ba"}, 3)) == [(3, True)]
    # A late one, and the same one twice, are no error and change nothing.
    assert saved(put(attempt, {"written": "hai"}, 2)) == [(3, False)]
    assert saved(put(attempt, {"written": "ba"}, 3)) == [(3, True)]
    # A second device that counted up to the same number is told that its answer is not the one.
    assert saved(put(attempt, {"written": "khác"}, 3)) == [(3, False)]
    assert now_given() == ("ba", 3)
    assert saved(put(attempt, {"written": None}, 4)) == [(4, True)]  # taken back
    assert now_given() == (None, 4)


def test_an_older_answer_typed_offline_replaces_no_newer_one(opened, start, put, call):
    """Device A saves 4, goes offline and types to 30; B goes on from 4 to 10; A comes back."""
    attempt = start(opened())
    assert (
        saved(put(attempt, {"written": "một", "short_answer": "1"}, 4, base=0)) == [(4, True)] * 2
    )
    assert saved(put(attempt, {"written": "B năm"}, 5, base=4)) == [(5, True)]
    assert saved(put(attempt, {"written": "B mười"}, 10, base=5)) == [(10, True)]
    response = put(
        attempt, {"written": "A cũ", "short_answer": "2", "single_choice": "aaaaaaaa"}, 30, base=4
    )
    ids = {item["kind"]: item["id"] for item in attempt["items"]}
    taken = {"seq": 30, "taken": True, "newer_elsewhere": False, "given": None}
    assert response.json()["answers"] == [
        {
            "item": ids["written"],
            "seq": 10,
            "taken": False,
            "newer_elsewhere": True,
            "given": "B mười",
        },
        {"item": ids["short_answer"], **taken},
        {"item": ids["single_choice"], **taken},
    ]
    found = call("student", "get", f"my-attempts/{attempt['id']}/").json()
    assert {i["kind"]: (i["given"], i["seq"]) for i in found["items"]} == {
        "single_choice": ("aaaaaaaa", 30),
        "true_false": (None, 0),
        "short_answer": ("2", 30),
        "written": ("B mười", 10),
    }
    # The student chose their own words after all: they go on from what they were shown.
    assert saved(put(attempt, {"written": "A cũ"}, 31, base=10)) == [(31, True)]


def test_a_save_whose_reply_was_lost_is_taken_when_it_comes_again(scope, opened, start, put):
    attempt = start(opened())
    put(attempt, {"written": "một"}, 1)
    for _ in range(2):
        assert saved(put(attempt, {"written": "hai"}, 5, base=1)) == [(5, True)]
    with scope():
        assert AttemptAnswer.objects.count() == 2
    # Typed on before the reply: the answer told is the device's own, and it goes on from that.
    (told_,) = put(attempt, {"written": "ba"}, 6, base=1).json()["answers"]
    assert (told_["newer_elsewhere"], told_["seq"], told_["given"]) == (True, 5, "hai")
    assert saved(put(attempt, {"written": "ba"}, 6, base=5)) == [(6, True)]
    # Another device went on since: the same request again is the older answer now.
    (told_,) = put(attempt, {"written": "hai"}, 5, base=1).json()["answers"]
    assert (told_["newer_elsewhere"], told_["seq"], told_["given"]) == (True, 6, "ba")


def test_an_answer_taken_back_elsewhere_is_newer_too(opened, start, put):
    attempt = start(opened())
    put(attempt, {"written": "một"}, 1)
    put(attempt, {"written": None}, 2)
    (told_,) = put(attempt, {"written": "một, thêm"}, 9, base=1).json()["answers"]
    assert (told_["newer_elsewhere"], told_["seq"], told_["given"]) == (True, 2, None)


def test_one_request_may_bring_several_answers_to_a_question(scope, opened, start, call):
    """What was typed offline: the last one is kept."""
    attempt = start(opened())
    item = attempt["items"][3]["id"]
    body = [{"item": item, "answer": str(seq), "seq": seq, "base": 0} for seq in (1, 3, 2)]
    response = call("student", "put", f"my-attempts/{attempt['id']}/answers/", {"answers": body})
    assert saved(response) == [(3, True)]
    with scope():
        assert [a.answer for a in AttemptAnswer.objects.all()] == ["3"]


@pytest.mark.parametrize(
    ("kind", "answer"),
    [
        ("single_choice", "eeeeeeee"),  # of another question
        ("single_choice", {"option": "aaaaaaaa"}),
        ("single_choice", ["aaaaaaaa"]),
        ("true_false", {"aaaaaaaa": True}),
        ("true_false", {"eeeeeeee": 1}),
        ("true_false", ["eeeeeeee"]),
        ("short_answer", "x" * 201),
        ("short_answer", f"a{chr(0)}b"),
        ("short_answer", 5),
        ("written", "x" * 20_001),
        ("written", chr(0xD800)),  # half of a pair: Postgres stores neither
        ("written", text_document("Bài làm")),
    ],
    ids=lambda v: ascii(v)[:20],
)
def test_an_answer_that_does_not_fit_is_refused_and_nothing_is_saved(
    scope, opened, start, put, kind, answer
):
    attempt = start(opened())
    response = put(attempt, {**RIGHT, kind: answer})
    assert told(response) == (400, {"answers": ["does_not_fit"]})
    with scope():
        assert not AttemptAnswer.objects.exists()


def test_a_question_of_another_test_is_refused(scope, opened, start, call):
    attempt, other = start(opened()), opened()
    with scope():
        theirs = item_of(other, "written").pk
    path = f"my-attempts/{attempt['id']}/answers/"
    for item in (theirs, 999_999):
        body = {"answers": [{"item": item, "answer": "Bài làm", "seq": 1, "base": 0}]}
        assert told(call("student", "put", path, body)) == (400, {"answers": ["item_not_found"]})


@pytest.mark.parametrize(
    "bad",
    [
        {"item": 10**30},
        {"item": "x"},
        {"seq": 0},
        {"seq": 2**53},
        {"seq": "x"},
        {"seq": ...},
        {"base": -1},
        {"base": 2**53},
        {"base": ...},
        {"answer": ...},
    ],
    ids=str,
)
def test_a_body_that_is_no_answer_is_refused(opened, start, call, bad):
    attempt = start(opened())
    given = {"item": attempt["items"][3]["id"], "answer": "Bài làm", "seq": 1, "base": 0, **bad}
    given = {name: value for name, value in given.items() if value is not ...}
    path = f"my-attempts/{attempt['id']}/answers/"
    response = call("student", "put", path, {"answers": [given]})
    assert (response.status_code, list(response.json())) == (400, ["answers"])
    assert call("student", "put", path, {}).status_code == 400


# --- the clock ------------------------------------------------------------------------------------


def test_an_answer_on_its_way_at_the_deadline_is_taken(world, opened, start, put, call, submit):
    """Also when someone read the attempt in between: ten seconds are held for it."""
    test = opened()
    attempt = start(test)
    past_deadline(row_of(world, attempt), 1)
    for who, path in (
        ("student", f"my-attempts/{attempt['id']}/"),
        ("student", "my-tests/"),
        ("chem", f"tests/{test.pk}/attempts/"),
    ):
        assert call(who, "get", path).status_code == 200
    call_command("end_attempts", stdout=StringIO())
    past_deadline(row_of(world, attempt), 1)  # however long those took
    assert row_of(world, attempt).status == "running"
    assert saved(put(attempt, RIGHT)) == [(1, True)] * 4
    assert submit(attempt).json()["submitted_by"] == "student"
    assert marks_of(world, attempt)["true_false"] == 2


def test_an_answer_past_the_ten_seconds_is_not_taken_and_ends_the_attempt(
    world, scope, opened, start, put, submit
):
    attempt = start(opened())
    put(attempt, {"written": "Đúng giờ", "single_choice": "bbbbbbbb"})
    past_deadline(row_of(world, attempt), 11)
    late = put(attempt, {"written": "Muộn", "single_choice": "aaaaaaaa"}, seq=2)
    assert saved(late) == [(1, False), (1, False)]
    assert late.json()["status"] == "submitted"
    row = row_of(world, attempt)
    assert (row.status, row.submitted_by, row.submitted_at) == ("submitted", "time", row.deadline)
    with scope():
        assert sorted(a.answer for a in AttemptAnswer.objects.all()) == ["bbbbbbbb", "Đúng giờ"]
    assert marks_of(world, attempt)["single_choice"] == Decimal("0.05")
    # The request whose reply was lost comes again: what counts is said.
    assert saved(put(attempt, {"written": "Đúng giờ"})) == [(1, True)]
    assert submit(attempt).json()["submitted_by"] == "time"


READERS = {
    "the student": ("student", "my-attempts/{attempt}/"),
    "the list": ("student", "my-tests/"),
    "the teacher": ("chem", "tests/{test}/attempts/"),
}


@pytest.mark.parametrize("reader", READERS)
def test_whoever_reads_it_ends_an_attempt_whose_time_is_over(
    world, opened, start, put, call, reader
):
    test = opened()
    attempt = start(test)
    put(attempt, {"single_choice": "bbbbbbbb"})
    past_deadline(row_of(world, attempt), 11)
    who, path = READERS[reader]
    response = call(who, "get", path.format(attempt=attempt["id"], test=test.pk))
    assert response.status_code == 200
    row = row_of(world, attempt)
    assert (row.status, row.submitted_by) == ("submitted", "time")
    assert marks_of(world, attempt) == {
        "single_choice": Decimal("0.05"),
        "true_false": 0,
        "short_answer": 0,
    }


def test_a_refused_start_ends_an_attempt_whose_time_is_over(world, opened, start, call, move):
    test = opened()
    attempt = start(test)
    past_deadline(row_of(world, attempt), 11)
    response = call("student", "post", f"my-tests/{test.pk}/attempts/")
    assert told(response) == constraint("attempt_limit")
    assert row_of(world, attempt).submitted_by == "time"

    left = opened()  # the same where the student's class has it no more
    attempt = start(left)
    past_deadline(row_of(world, attempt), 11)
    move()
    assert call("student", "post", f"my-tests/{left.pk}/attempts/").status_code == 404
    assert row_of(world, attempt).submitted_by == "time"


def test_the_command_ends_the_rest(world, mates, opened, start, put):
    test = opened()
    late, running = start(test), start(test, "mate")
    put(late, {"short_answer": "BIMAT 1.5"})
    past_deadline(row_of(world, late), 11)
    for _ in range(2):  # again: nothing more to do
        call_command("end_attempts", stdout=StringIO())
        assert row_of(world, late).submitted_by == "time"
        assert row_of(world, running).status == "running"
        assert marks_of(world, late)["short_answer"] == Decimal("1.5")
        assert marks_of(world, running) == {}


def test_the_command_ends_them_in_every_school(world, opened, start, open_test):
    here, there = start(opened()), world["other"]
    past_deadline(row_of(world, here), 11)
    with school_scope(there["school"].pk):
        fields = {"name": "HK I", "starts_on": TODAY - 30 * DAY, "ends_on": TODAY + 60 * DAY}
        year = there["7A"].school_year
        term = Term.objects.create(school=there["school"], school_year=year, **fields)
        pupil = make_student(there["school"], "Bình")
        enroll(there["school"], pupil, there["7A"])
        ours = dict(world)
        world.update(there, term=term)  # `open_test` in School B
        late = begin(open_test(), there["7A"], pupil)
        world.update(ours)
    past_deadline(late, 11)
    call_command("end_attempts", stdout=StringIO())
    assert row_of(world, here).submitted_by == "time"
    with school_scope(there["school"].pk):
        late.refresh_from_db()
        assert (late.submitted_by, ItemMark.objects.count()) == ("time", 3)


def test_an_attempt_that_does_not_end_keeps_no_other_from_ending(
    world, mates, monkeypatch, caplog, opened, start
):
    test = opened()
    broken, late = start(test), start(test, "mate")
    for attempt in (broken, late):
        past_deadline(row_of(world, attempt), 11)

    def end_or_fail(attempts, by):
        if broken["id"] in attempts:
            raise ValueError("Bí mật của em")
        end(attempts, by)

    monkeypatch.setattr("online_tests.management.commands.end_attempts.end", end_or_fail)
    with pytest.raises(CommandError, match="1 attempts"):
        call_command("end_attempts", stdout=StringIO())
    assert row_of(world, late).status == "submitted"
    assert "ValueError" in caplog.text and "Bí mật" not in caplog.text


def test_a_server_whose_clock_is_behind_changes_nothing(world, monkeypatch, opened, start, put):
    attempt = start(opened())
    past_deadline(row_of(world, attempt), 11)
    earlier = timezone.now() - HOUR
    monkeypatch.setattr(timezone, "now", lambda: earlier)
    assert saved(put(attempt, {"written": "Muộn"})) == [(0, False)]


# --- handing in -----------------------------------------------------------------------------------


def test_what_is_unanswered_is_named_first(world, opened, start, put, submit):
    attempt = start(opened())
    ids = {item["kind"]: item["id"] for item in attempt["items"]}
    put(attempt, {"single_choice": "aaaaaaaa", "true_false": {STATEMENTS[0]: True}, "written": " "})
    missing = [ids["true_false"], ids["short_answer"], ids["written"]]  # one of four is not all
    for body in ({}, {"unanswered_ok": False}):
        assert told(submit(attempt, **body)) == (400, {"unanswered": missing})
    assert row_of(world, attempt).status == "running"
    assert submit(attempt, unanswered_ok=True).json()["status"] == "submitted"
    assert marks_of(world, attempt) == {
        "single_choice": 0,
        "true_false": Decimal("0.2"),
        "short_answer": 0,
    }


def test_handing_in_twice_is_handing_in_once(scope, opened, start, submit, put):
    attempt = start(opened())
    first = submit(attempt, unanswered_ok=True).json()
    again = submit(attempt)
    assert again.status_code == 200
    assert again.json()["submitted_at"] == first["submitted_at"]
    assert saved(put(attempt, {"written": "Thêm"})) == [(0, False)]
    with scope():
        assert ItemMark.objects.count() == 3


# --- who ------------------------------------------------------------------------------------------


def test_an_attempt_is_its_students_alone(world, mates, scope, opened, start, call, put, submit):
    attempt = start(opened())
    for who in ("mate", "binh"):
        assert call(who, "get", f"my-attempts/{attempt['id']}/").status_code == 404
        assert put(attempt, RIGHT, who=who).status_code == 404
        assert submit(attempt, who=who, unanswered_ok=True).status_code == 404
    assert row_of(world, attempt).status == "running"
    with scope():
        assert not AttemptAnswer.objects.exists()


def test_staff_and_guardians_take_no_test(world, scope, opened, start, call):
    test = opened()
    attempt = start(test)
    with scope():
        GuardianLink.objects.create(
            school=world["school"],
            membership=world["nobody"],
            student=pupil_of(world),
            relation="mother",
            valid_from=TODAY - DAY,
        )
    for who, host in (*((who, A) for who in STAFF), ("chem", B)):
        for method, path in (
            ("get", "my-tests/"),
            ("post", f"my-tests/{test.pk}/attempts/"),
            ("get", f"my-attempts/{attempt['id']}/"),
            ("put", f"my-attempts/{attempt['id']}/answers/"),
            ("post", f"my-attempts/{attempt['id']}/submit/"),
        ):
            body = {"answers": [], "unanswered_ok": True}
            assert call(who, method, path, body, host=host).status_code == 403, (who, path)
    assert row_of(world, attempt).status == "running"


def test_a_student_who_left_takes_no_test(world, scope, opened, start, call):
    attempt = start(opened())
    with scope():
        rows = Enrollment.objects.filter(student=pupil_of(world))
        rows.update(valid_to=TODAY - DAY, reason_ended="dropped_out")
    for path in ("my-tests/", f"my-attempts/{attempt['id']}/"):
        assert call("student", "get", path).status_code == 403


@pytest.fixture
def move(world, scope):
    """`move()`: the student is in 7B from today."""

    def change():
        with scope():
            pupil = pupil_of(world)
            rows = Enrollment.objects.filter(student=pupil)
            rows.update(valid_to=TODAY - DAY, reason_ended="class_change")
            Enrollment.objects.create(
                school=world["school"],
                student=pupil,
                school_year=world["7B"].school_year,
                school_class=world["7B"],
                valid_from=TODAY,
                reason_started="class_change",
            )

    return change


def test_an_attempt_counts_in_whichever_class_it_was_sat(
    world, scope, opened, start, submit, call, move
):
    """One attempt, sat in 7A; then 7B, whose window is still to open."""
    test = opened(classes=("7A", "7B"))
    submit(start(test), unanswered_ok=True)
    move()
    with scope():
        window = test.onlinetestclass_set.get(school_class=world["7B"])
    now = timezone.now()
    for opens, closes in ((1, 3), (-1, 3)):
        as_if(window, opens_at=now + opens * HOUR, closes_at=now + closes * HOUR)
        (row,) = call("student", "get", "my-tests/").json()
        assert (row["state"], row["attempts_used"], row["running"]) == ("done", 1, None)
    for klass in call("chem", "get", f"tests/{test.pk}/attempts/").json():
        (pupil,) = klass["students"]
        assert (pupil["state"], pupil["attempts_used"]) == ("submitted", 1), klass


def test_a_student_who_changes_class_keeps_the_attempt_they_started(
    opened, start, put, submit, call, move
):
    test, other = opened(attempts=2), opened()
    attempt = start(test)
    move()
    (row,) = call("student", "get", "my-tests/").json()
    assert (row["id"], row["state"], row["running"]) == (test.pk, "open", attempt["id"])
    assert start(test, code=200)["id"] == attempt["id"]
    assert saved(put(attempt, RIGHT)) == [(1, True)] * 4
    assert submit(attempt).json()["status"] == "submitted"
    for given in (test, other):  # 7A's: no new one, though one is left
        assert call("student", "post", f"my-tests/{given.pk}/attempts/").status_code == 404
    (row,) = call("student", "get", "my-tests/").json()
    assert (row["state"], row["running"], row["attempts_used"]) == ("done", None, 1)


# --- the student's list ---------------------------------------------------------------------------


def test_the_list_says_when_and_nothing_of_the_questions(scope, opened, call):
    now = timezone.now()
    later, over, open_ = opened(), opened(), opened(instructions=text_document("Dặn dò"))
    opened(status="draft"), opened(status="withdrawn")
    for test, hours in ((later, 1), (over, -4)):
        with scope():
            window = test.onlinetestclass_set.get()
        as_if(window, opens_at=now + hours * HOUR, closes_at=now + (hours + 3) * HOUR)
    rows = call("student", "get", "my-tests/").json()
    assert {row["id"]: row["state"] for row in rows} == {
        later.pk: "upcoming",
        open_.pk: "open",
        over.pk: "done",
    }
    (row,) = (row for row in rows if row["id"] == open_.pk)
    with scope():
        window = open_.onlinetestclass_set.get()
    times = [timezone.localtime(at).isoformat() for at in (window.opens_at, window.closes_at)]
    assert [row.pop("opens_at"), row.pop("closes_at")] == times
    assert row == {
        "id": open_.pk,
        "title": "Bài 1",
        "subject_name": "CHEM",
        "kind": "regular",
        "instructions": text_document("Dặn dò"),
        "minutes": 45,
        "attempts": 1,
        "attempts_used": 0,
        "state": "open",
        "running": None,
    }


def test_a_test_with_no_attempt_left_is_done(opened, start, submit, call):
    test = opened(attempts=2)
    for used, state in ((1, "open"), (2, "done")):
        attempt = start(test)
        (row,) = call("student", "get", "my-tests/").json()
        assert (row["running"], row["state"]) == (attempt["id"], "open")
        submit(attempt, unanswered_ok=True)
        (row,) = call("student", "get", "my-tests/").json()
        assert (row["running"], row["attempts_used"], row["state"]) == (None, used, state)


def test_the_teachers_pages_stay_closed_to_a_student(opened, call):
    test = opened()
    for path in ("tests/", "tests/to-approve/", f"tests/{test.pk}/", f"tests/{test.pk}/attempts/"):
        assert call("student", "get", path).status_code in (403, 404), path


# --- the key stays with the staff -----------------------------------------------------------------

# Every name a student's endpoint may use, and nothing else.
LIST_KEYS = {
    "id", "title", "subject_name", "kind", "instructions", "minutes", "attempts", "attempts_used",
    "opens_at", "closes_at", "state", "running",
}  # fmt: skip
ATTEMPT_KEYS = {
    "id", "title", "subject_name", "instructions", "number", "status", "started_at", "deadline",
    "submitted_at", "submitted_by", "now", "items",
}  # fmt: skip
ITEM_KEYS = {"id", "kind", "content", "options", "points", "given", "seq"}
SAVED_KEYS = {"status", "deadline", "now", "answers"}
ANSWER_KEYS = {"item", "seq", "taken", "newer_elsewhere", "given"}


@pytest.fixture
def everything(call, start, put, submit):
    """What each of the student's endpoints says of a test, from the first look to after its end."""

    def walk(test):
        walked = [("list", call("student", "get", "my-tests/"))]
        attempt = start(test)
        page, again = f"my-attempts/{attempt['id']}/", f"my-tests/{test.pk}/attempts/"
        walked += [
            ("attempt", call("student", "get", page)),
            ("attempt", call("student", "post", again)),
            ("saved", put(attempt, {"single_choice": "aaaaaaaa", "written": "Của em"})),
            ("refused", put(attempt, {"single_choice": "x"}, seq=2)),
            ("refused", submit(attempt)),
            ("list", call("student", "get", "my-tests/")),
            ("attempt", submit(attempt, unanswered_ok=True)),
            ("attempt", call("student", "get", page)),
            ("saved", put(attempt, {"single_choice": "bbbbbbbb"}, seq=3)),
            ("refused", call("student", "post", again)),
            ("list", call("student", "get", "my-tests/")),
        ]
        return walked

    return walk


def test_no_answer_solution_or_question_id_reaches_a_student(scope, opened, everything):
    with owner_role(), scope(), connection.cursor() as cursor:  # ids that nothing else has
        for number, table in ((770_001, "question"), (880_001, "questionversion")):
            cursor.execute(f"ALTER SEQUENCE online_tests_{table}_id_seq RESTART WITH {number}")
    test = opened()
    with scope():
        versions = [item.question_version for item in test.onlinetestitem_set.all()]
        ids = [str(pk) for v in versions for pk in (v.pk, v.question_id)]
    assert min(ids) > "77"
    for kind, response in everything(test):
        text = response.content.decode()
        # The key and the solution, the ids, the question's author and its difficulty.
        for secret in ("BIMAT", "Chem", "know", *ids):
            assert secret not in text, (secret, text)
        body = response.json()
        if kind == "list":
            assert all(row.keys() == LIST_KEYS for row in body)
        elif kind == "attempt":
            assert body.keys() == ATTEMPT_KEYS
            for item in body["items"]:
                assert item.keys() == ITEM_KEYS
                assert all(option.keys() == {"id", "content"} for option in item["options"])
        elif kind == "saved":
            assert body.keys() == SAVED_KEYS
            assert all(a.keys() == ANSWER_KEYS for a in body["answers"])
        else:
            assert response.status_code == 400
            assert len(body) == 1 and body.keys() <= {"answers", "unanswered", "constraint"}


def blank(value):
    """The same JSON without what differs between any two attempts: ids and times."""
    if isinstance(value, dict):
        differs = {"now", "started_at", "deadline", "submitted_at", "opens_at", "closes_at"}
        return {
            name: "-" if name in differs or name in ("id", "item") and type(v) is int else blank(v)
            for name, v in value.items()
            if name not in ("unanswered", "running")
        }
    return [blank(v) for v in value] if isinstance(value, list) else value


def test_two_tests_that_differ_in_the_key_look_the_same(monkeypatch, mates, opened, everything):
    """Which option is right shows nowhere: not in a word, an order, a number, a missing field."""
    said = []
    for right, truth, accepted in (("bbbbbbbb", True, "một"), ("dddddddd", False, "hai")):
        for kind, key in {
            "single_choice": {"option": right},
            "true_false": {"statements": dict.fromkeys(STATEMENTS, truth)},
            "short_answer": {"accepted": [accepted], "match_case": truth},
        }.items():
            monkeypatch.setitem(KINDS[kind], "answer", key)
        walked = everything(opened())
        said.append([(r.status_code, blank(r.json())) for kind, r in walked if kind != "list"])
    assert said[0] == said[1]


def test_the_key_is_not_even_loaded(opened, start, call, put):
    attempt = start(opened())
    with CaptureQueriesContext(connection) as queries:
        call("student", "get", f"my-attempts/{attempt['id']}/")
        put(attempt, RIGHT)
        call("student", "get", "my-tests/")
    sql = " ".join(q["sql"] for q in queries)
    assert '"online_tests_questionversion"."content"' in sql
    for column in ("answer", "solution", "search_text"):
        assert f'"online_tests_questionversion"."{column}"' not in sql, column


# --- images ---------------------------------------------------------------------------------------


@pytest.fixture
def pictured(world, scope, upload, open_test, raw_question, raw_version):
    """An open test with a picture in a question's content, in an option and in the solution:
    (test, {place: image id})."""
    ids = {place: upload("chem").json()["id"] for place in ("content", "option", "solution")}
    choices = options(*CHOICE)
    choices[2]["content"] = image_document(ids["option"])
    with scope():
        test = open_test(kinds=("written",), status="draft")
        version = raw_version(
            raw_question(),
            kind="single_choice",
            content=image_document(ids["content"]),
            options=choices,
            answer={"option": CHOICE[1]},
            solution=image_document(ids["solution"]),
        )
        for pk in ids.values():  # which does not say where the picture is
            QuestionVersionImage.objects.create(
                school=world["school"], version=version, image_id=pk
            )
        add_item(test, version, 2)
        step(test, "published", world["chem"])
    return test, ids


def test_an_image_is_read_while_the_attempt_runs_and_never_the_solutions(
    mates, pictured, see, start, submit
):
    test, ids = pictured

    def readable(who="student"):
        return {place for place, pk in ids.items() if see(who, pk).status_code == 200}

    assert readable("chem") == set(ids)
    assert readable() == set()  # the test is open and not started
    attempt = start(test)
    assert readable() == {"content", "option"}
    assert readable("mate") == readable("binh") == set()
    submit(attempt, unanswered_ok=True)
    assert readable() == set()
    start(test, "mate")
    assert (readable("mate"), readable()) == ({"content", "option"}, set())


def test_an_id_that_no_row_can_have_is_not_found(opened, start, call, see):
    start(opened())
    huge = 10**30
    assert call("student", "post", f"my-tests/{huge}/attempts/").status_code == 404
    for path in ("", "answers/", "submit/"):
        method = {"": "get", "answers/": "put", "submit/": "post"}[path]
        body = {"answers": []}
        assert call("student", method, f"my-attempts/{huge}/{path}", body).status_code == 404
    assert see("student", huge).status_code == 404


def test_an_image_is_gone_when_the_time_is_over(world, pictured, see, start):
    test, ids = pictured
    attempt = start(test)
    past_deadline(row_of(world, attempt), 1)
    assert see("student", ids["content"]).status_code == 404


# --- the teacher ----------------------------------------------------------------------------------


def test_the_teacher_sees_who_sits_and_who_is_done(
    world, mates, scope, opened, start, submit, put, call
):
    test = opened(attempts=2)
    path = f"tests/{test.pk}/attempts/"
    done = start(test, "mate")
    put(done, RIGHT, who="mate")
    submitted = submit(done, who="mate").json()["submitted_at"]
    start(test)
    with scope():
        absent = make_student(world["school"], "Vang")
        enroll(world["school"], absent, world["7A"])
        sitting, finished = pupil_of(world), pupil_of(world, "mate")
    for who in ("chem", "board", "gl_science"):
        response = call(who, "get", path)
        assert response.status_code == 200, who
        (klass,) = response.json()
        assert (klass["school_class"], klass["school_class_name"]) == (world["7A"].pk, "7A")
        assert sorted(klass["students"], key=lambda s: s["student"]) == [
            {
                "student": pupil.pk,
                "student_name": pupil.full_name,
                "state": state,
                "attempts_used": used,
                "submitted_at": at,
            }
            for pupil, state, used, at in (
                (sitting, "running", 1, None),
                (finished, "submitted", 1, submitted),
                (absent, "not_started", 0, None),
            )
        ]
    for who in ("chem2", "maths", "student", "mate", "nobody"):
        assert call(who, "get", path).status_code == 404, who


# --- after a start: closing instead of withdrawing ------------------------------------------------


def test_a_started_test_is_closed_not_withdrawn(world, mates, opened, start, put, call):
    test = opened()
    path = f"tests/{test.pk}/"
    can = call("chem", "get", path).json()["can"]
    assert (can["withdraw"], can["close"]) == (True, True)
    attempt = start(test)
    can = call("chem", "get", path).json()["can"]
    assert (can["withdraw"], can["close"]) == (False, True)
    refused = call("chem", "post", f"{path}withdraw/", {"reason": "Sai đề"})
    assert told(refused) == constraint("onlinetest_has_attempts")

    body = {"school_class": world["7A"].pk, "expected": 1}
    for who, code in (("chem2", 404), ("gl_science", 403), ("board", 403), ("student", 404)):
        assert call(who, "post", f"{path}close/", body).status_code == code, who
    old = call("chem", "post", f"{path}close/", {**body, "expected": 0})
    assert told(old) == (400, {"expected": ["changed_meanwhile"]})
    closed = call("chem", "post", f"{path}close/", body)
    assert closed.status_code == 200, closed.content
    assert (closed.json()["status"], closed.json()["version"]) == ("published", 2)
    assert not closed.json()["can"]["close"]
    again = call("chem", "post", f"{path}close/", {**body, "expected": 2})
    assert told(again) == (400, {"school_class": ["not_open"]})

    assert row_of(world, attempt).deadline < timezone.now()
    assert saved(put(attempt, {"written": "Đang gửi"})) == [(1, True)]  # within the ten seconds
    response = call("mate", "post", f"my-tests/{test.pk}/attempts/")
    assert told(response) == constraint("attempt_in_window")


def test_the_board_closes_when_the_author_no_longer_teaches(world, scope, opened, call):
    test = opened()
    with scope():
        rows = RoleAssignment.objects.filter(membership=world["chem"])
        rows.update(valid_to=TODAY - DAY)
    body = {"school_class": world["7A"].pk, "expected": 1}
    assert call("chem", "post", f"tests/{test.pk}/close/", body).status_code == 403
    assert call("board", "post", f"tests/{test.pk}/close/", body).status_code == 200


# --- two at once ----------------------------------------------------------------------------------


@pytest.fixture
def waits(world, client_of, call, app_conn, lock_wait):
    """`waits(sql, params, who, method, path, body)`: the request waits for that open write."""

    def run(sql, params, who, method, path, body=None):
        client_of(who)
        return behind(
            app_conn, lock_wait, world["school"], sql, params, lambda: call(who, method, path, body)
        )

    return run


START = """INSERT INTO online_tests_attempt
    (student_id, school_id, test_id, school_class_id, layout, submitted_by, status)
    VALUES (%s, %s, %s, %s, '[]', '', 'running')"""
END = "SELECT attempt_end(ARRAY[%s]::bigint[], 'student')"
SAVE = """INSERT INTO online_tests_attemptanswer (school_id, attempt_id, item_id, answer, seq)
    VALUES (%s, %s, %s, '"bbbbbbbb"', 1)"""


@pytest.fixture
def started(world, scope):
    def params(test):
        with scope():
            return [pupil_of(world).pk, world["school"].pk, test.pk, world["7A"].pk]

    return params


def test_two_starts_at_once_are_one_attempt(scope, opened, started, waits):
    test = opened(attempts=3)
    path = f"my-tests/{test.pk}/attempts/"
    response = waits(START, started(test), "student", "post", path)
    assert response.status_code == 200, response.content
    with scope():
        assert response.json()["id"] == Attempt.objects.get().pk


def test_an_answer_behind_the_end_is_not_taken(opened, start, waits):
    attempt = start(opened())
    answer = {"item": attempt["items"][3]["id"], "answer": "Muộn", "seq": 1, "base": 0}
    body = {"answers": [answer]}
    path = f"my-attempts/{attempt['id']}/answers/"
    response = waits(END, [attempt["id"]], "student", "put", path, body)
    assert saved(response) == [(0, False)]
    assert response.json()["status"] == "submitted"


def test_an_answer_before_the_end_is_marked(world, opened, start, waits):
    """The end waits for an answer that is being saved."""
    attempt = start(opened())
    params = [world["school"].pk, attempt["id"], attempt["items"][0]["id"]]
    path = f"my-attempts/{attempt['id']}/submit/"
    response = waits(SAVE, params, "student", "post", path, {"unanswered_ok": True})
    assert response.json()["status"] == "submitted"
    assert marks_of(world, attempt)["single_choice"] == Decimal("0.05")


def test_two_ends_at_once_mark_once(world, opened, start, waits):
    attempt = start(opened())
    past_deadline(row_of(world, attempt), 11)
    path = f"my-attempts/{attempt['id']}/"
    response = waits(END, [attempt["id"]], "student", "get", path)
    assert response.json()["submitted_by"] == "time"
    assert marks_of(world, attempt) == {}  # the other one's to write, in its own transaction


def test_a_withdrawal_behind_a_start_is_refused(opened, started, waits):
    test = opened()
    path = f"tests/{test.pk}/withdraw/"
    response = waits(START, started(test), "chem", "post", path, {"reason": "Sai đề"})
    assert told(response) == constraint("onlinetest_has_attempts")


def test_a_start_behind_a_withdrawal_is_refused(world, opened, waits):
    test = opened()
    sql = """INSERT INTO online_tests_onlineteststep
        (school_id, test_id, from_status, to_status, by_id, comment)
        VALUES (%s, %s, '', 'withdrawn', %s, 'Sai đề')"""
    params = [world["school"].pk, test.pk, world["chem"].pk]
    response = waits(sql, params, "student", "post", f"my-tests/{test.pk}/attempts/")
    assert told(response) == constraint("attempt_test_published")


def test_a_start_behind_a_closing_is_refused(opened, waits):
    test = opened()
    sql = "UPDATE online_tests_onlinetestclass SET closes_at = clock_timestamp() WHERE test_id = %s"
    response = waits(sql, [test.pk], "student", "post", f"my-tests/{test.pk}/attempts/")
    assert told(response) == constraint("attempt_in_window")


def test_a_closing_behind_a_start_cuts_it(world, scope, opened, started, waits):
    test = opened()
    body = {"school_class": world["7A"].pk, "expected": 1}
    response = waits(START, started(test), "chem", "post", f"tests/{test.pk}/close/", body)
    assert response.status_code == 200, response.content
    with scope():
        assert Attempt.objects.get().deadline < timezone.now()


def test_a_start_behind_a_leave_is_refused(opened, started, waits):
    test = opened()
    sql = """UPDATE schools_enrollment SET valid_to = %s, reason_ended = 'class_change'
        WHERE student_id = %s"""
    params = [TODAY - DAY, started(test)[0]]
    response = waits(sql, params, "student", "post", f"my-tests/{test.pk}/attempts/")
    assert told(response) == constraint("attempt_student_in_class")


STUDENT = "SELECT 1 FROM schools_student WHERE id = %s"
PERIODS = "SELECT 1 FROM schools_enrollment WHERE student_id = %s"


@pytest.mark.parametrize(
    ("first", "then"),
    [
        (f"{PERIODS} FOR UPDATE", [f"{STUDENT} FOR SHARE"]),
        (f"{STUDENT} FOR NO KEY UPDATE", [f"{PERIODS} FOR UPDATE", f"{STUDENT} FOR UPDATE"]),
        (f"{STUDENT} FOR UPDATE", [f"{PERIODS} FOR UPDATE"]),
    ],
    ids=["a class change", "a leave", "the student import"],
)
def test_a_start_never_deadlocks_with(
    world, opened, started, client_of, call, app_conn, lock_wait, first, then
):
    """What each of them locks of the student, in its order: the start waits, and they go on."""
    test = opened()
    pupil = started(test)[:1]
    client_of("student")

    def go_on():
        lock_wait()
        for sql in then:
            app_conn.execute(sql, pupil)

    response = behind(
        app_conn,
        go_on,
        world["school"],
        first,
        pupil,
        lambda: call("student", "post", f"my-tests/{test.pk}/attempts/"),
    )
    assert response.status_code == 201


def test_two_devices_at_once_the_second_is_told_of_the_first(world, opened, start, waits):
    attempt = start(opened())
    item = attempt["items"][0]["id"]
    body = {"answers": [{"item": item, "answer": "aaaaaaaa", "seq": 7, "base": 0}]}
    path = f"my-attempts/{attempt['id']}/answers/"
    params = [world["school"].pk, attempt["id"], item]
    response = waits(SAVE, params, "student", "put", path, body)
    assert response.json()["answers"] == [
        {"item": item, "seq": 1, "taken": False, "newer_elsewhere": True, "given": "bbbbbbbb"}
    ]


def test_two_devices_saving_the_same_questions_never_deadlock(
    world, opened, start, client_of, call, app_conn, lock_wait
):
    """The same `seq` in another order: the inserts wait for each other's unique key."""
    attempt = start(opened())
    first, second = (
        item["id"]
        for item in attempt["items"]
        if isinstance(RIGHT[item["kind"]], str) and item["kind"] != "single_choice"
    )
    sql = """INSERT INTO online_tests_attemptanswer (school_id, attempt_id, item_id, answer, seq)
        VALUES (%s, %s, %s, '"x"', 1)"""
    school = world["school"].pk

    def go_on():
        lock_wait()
        app_conn.execute(sql, [school, attempt["id"], second])

    body = {"answers": [{"item": i, "answer": "y", "seq": 1, "base": 0} for i in (second, first)]}
    path = f"my-attempts/{attempt['id']}/answers/"
    params = [school, attempt["id"], first]
    response = behind(
        app_conn, go_on, world["school"], sql, params, lambda: call("student", "put", path, body)
    )
    assert saved(response) == [(1, False), (1, False)]


# --- the load -------------------------------------------------------------------------------------


def test_each_request_takes_a_fixed_number_of_queries(world, scope, opened, start, call):
    """However many questions, answers and students there are."""
    seq = count(1)

    def queries_of(*request):
        with CaptureQueriesContext(connection) as queries:
            response = call(*request)
        assert response.status_code == 200, response.content
        return len(queries)

    def requests(test, attempt):
        answers = [
            {"item": i["id"], "answer": RIGHT[i["kind"]], "seq": next(seq), "base": 2**53 - 1}
            for i in attempt["items"]
        ]
        page = f"my-attempts/{attempt['id']}/"
        return [
            queries_of("student", "put", f"{page}answers/", {"answers": answers}),
            queries_of("student", "get", page),
            queries_of("student", "get", "my-tests/"),
            queries_of("chem", "get", f"tests/{test.pk}/attempts/"),
        ]

    small = opened(kinds=("written",))
    attempt = start(small)
    requests(small, attempt)
    few = requests(small, attempt)
    large = opened(kinds=(*KINDS, *KINDS, *KINDS))
    attempt = start(large)
    with scope():
        for number in range(10):
            pupil = make_student(world["school"], f"HS {number}")
            enroll(world["school"], pupil, world["7A"])
            begin(large, world["7A"], pupil)
    assert requests(large, attempt) == few


def test_marking_loads_no_written_answer(opened, start, put, submit):
    attempt = start(opened())
    put(attempt, RIGHT)
    with CaptureQueriesContext(connection) as queries:
        submit(attempt, unanswered_ok=True)
    (sql,) = (q["sql"] for q in queries if 'DISTINCT ON ("online_tests_attemptanswer"' in q["sql"])
    ids = {item["kind"]: item["id"] for item in attempt["items"]}
    named = sql.split('"item_id" IN (')[1].split(")")[0].split(", ")
    assert sorted(named) == sorted(str(ids[k]) for k in ids if k != "written")


def test_ending_many_takes_a_fixed_number_of_queries(world, scope, opened):
    test = opened()

    def ending(many):
        with scope():
            ids = []
            for number in range(many):
                pupil = make_student(world["school"], f"HS {number}")
                enroll(world["school"], pupil, world["7A"])
                ids.append(begin(test, world["7A"], pupil).pk)
            with CaptureQueriesContext(connection) as queries:
                end(ids, "student")
            assert ItemMark.objects.filter(attempt__in=ids).count() == 3 * many
        return len(queries)

    assert ending(1) == ending(12)
