"""What the database holds of an attempt, whoever writes: who starts one and when, its deadline, its
answers and marks, and what a started test keeps (migration 0004)."""

from decimal import Decimal

import pytest
from django.db import IntegrityError, ProgrammingError, connection
from django.db.models import F, Func
from django.utils import timezone

from audit.models import AuditEvent
from online_tests.models import (
    Attempt,
    AttemptAnswer,
    ItemMark,
    OnlineTest,
    OnlineTestClass,
    OnlineTestItem,
)
from schools.models import Enrollment
from schools.tests.factories import make_student
from tenancy.rls import school_scope
from testing import enroll

from .conftest import (
    DAY,
    HOUR,
    MINUTE,
    PERIODIC,
    SECOND,
    TODAY,
    add_item,
    as_if,
    begin,
    give,
    item_of,
    past_deadline,
    pupil_of,
    step,
)

CLOCK = Func(function="clock_timestamp")


@pytest.fixture
def refused(world):
    """`refused("name", make)`: `make()` in a scope of its own breaks that constraint."""

    def check(constraint, make):
        with pytest.raises(IntegrityError) as raised, school_scope(world["school"].pk):
            make()
        assert raised.value.__cause__.diag.constraint_name == constraint

    return check


@pytest.fixture
def scope(world):
    return lambda: school_scope(world["school"].pk)


@pytest.fixture
def running(world, scope, open_test):
    """`running()`: a published test and the attempt its student of 7A is in."""

    def make(**fields):
        with scope():
            test = open_test(**fields)
            return test, begin(test, world["7A"], pupil_of(world))

    return make


def save(attempt, item, answer, seq=1):
    return AttemptAnswer.objects.create(
        school_id=attempt.school_id, attempt=attempt, item=item, answer=answer, seq=seq
    )


def end(attempts, by):
    with connection.cursor() as cursor:
        cursor.execute("SELECT attempt_end(%s, %s)", [[a.pk for a in attempts], by])
        return [pk for (pk,) in cursor.fetchall()]


# --- starting -------------------------------------------------------------------------------------


def test_the_database_works_out_the_number_the_start_and_the_deadline(world, scope, open_test):
    with scope():
        test = open_test()
        before = timezone.now()
        far = before + 5 * HOUR
        attempt = begin(test, world["7A"], pupil_of(world), number=7, started_at=far, deadline=far)
    assert attempt.number == 1
    assert abs(attempt.started_at - before) < 30 * SECOND
    assert attempt.deadline == attempt.started_at + 45 * MINUTE
    assert (attempt.status, attempt.submitted_at, attempt.submitted_by) == ("running", None, "")


def test_the_deadline_is_cut_at_the_end_of_the_window(world, scope, open_test):
    now = timezone.now()
    with scope():
        test = open_test(window=(now - HOUR, now + 10 * MINUTE))
        attempt = begin(test, world["7A"], pupil_of(world))
    assert attempt.deadline == now + 10 * MINUTE


@pytest.mark.parametrize(("opens", "closes"), [(1, 3), (-3, -1)], ids=["before", "after"])
def test_nobody_starts_outside_the_window(world, scope, refused, open_test, opens, closes):
    with scope():
        test = open_test()
        window = test.onlinetestclass_set.get()
    now = timezone.now()
    as_if(window, opens_at=now + opens * HOUR, closes_at=now + closes * HOUR)
    refused("attempt_in_window", lambda: begin(test, world["7A"], pupil_of(world)))


def test_a_student_starts_in_their_own_classs_window(world, scope, refused, open_test):
    """7A sits it now, 7B tomorrow."""
    with scope():
        test = open_test(classes=("7A", "7B"))
        other = make_student(world["school"], "Binh")
        enroll(world["school"], other, world["7B"])
        window = test.onlinetestclass_set.get(school_class=world["7B"])
    as_if(window, opens_at=window.opens_at + DAY, closes_at=window.closes_at + DAY)
    refused("attempt_in_window", lambda: begin(test, world["7B"], other))
    refused("attempt_student_in_class", lambda: begin(test, world["7A"], other))
    with scope():
        begin(test, world["7A"], pupil_of(world))


def test_the_student_is_in_the_class_today(world, scope, refused, open_test):
    with scope():
        test = open_test()
        student = pupil_of(world)
        rows = Enrollment.objects.filter(student=student)
        rows.update(valid_to=TODAY - DAY, reason_ended="class_change")
    refused("attempt_student_in_class", lambda: begin(test, world["7A"], student))


def test_a_class_the_test_is_not_given_to_does_not_start(world, scope, refused, open_test):
    with scope():
        test = open_test()
        other = make_student(world["school"], "Binh")
        enroll(world["school"], other, world["7B"])
    refused("attempt_class_given", lambda: begin(test, world["7B"], other))


@pytest.mark.parametrize("status", ["draft", "withdrawn"])
def test_only_a_published_test_is_started(world, scope, refused, open_test, status):
    with scope():
        test = open_test(status=status)
    refused("attempt_test_published", lambda: begin(test, world["7A"], pupil_of(world)))


def test_the_attempts_are_numbered_up_to_the_limit(world, scope, refused, open_test):
    with scope():
        test = open_test(attempts=2)
        first = begin(test, world["7A"], pupil_of(world))
    refused("attempt_one_running", lambda: begin(test, world["7A"], pupil_of(world)))
    with scope():
        assert end([first], "student") == [first.pk]
        second = begin(test, world["7A"], pupil_of(world))
        assert (first.number, second.number) == (1, 2)
        end([second], "student")
    refused("attempt_limit", lambda: begin(test, world["7A"], pupil_of(world)))


# --- what changes, and how it ends ----------------------------------------------------------------


def test_nothing_of_an_attempt_is_edited(world, refused, running):
    test, attempt = running()
    rows = Attempt.objects.filter(pk=attempt.pk)
    for change in (
        {"deadline": F("deadline") + MINUTE},
        {"started_at": F("started_at") - MINUTE},
        {"number": 2},
        {"layout": []},
        {"school_class": world["7B"]},
        {"status": "running"},
        {"status": "submitted", "submitted_by": "student", "number": 2},
        {"status": "submitted", "submitted_by": "student", "deadline": F("deadline") + MINUTE},
    ):
        refused("attempt_frozen", lambda change=change: rows.update(**change))


def test_an_attempt_ends_once(world, scope, refused, running):
    test, attempt = running()
    with scope():
        assert end([attempt], "student") == [attempt.pk]
        attempt.refresh_from_db()
        ended = (attempt.status, attempt.submitted_by, attempt.submitted_at)
        assert ended[:2] == ("submitted", "student")
        assert attempt.started_at <= attempt.submitted_at <= attempt.deadline
    rows = Attempt.objects.filter(pk=attempt.pk)
    refused("attempt_frozen", lambda: rows.update(status="running", submitted_by=""))
    refused("attempt_frozen", lambda: rows.update(submitted_at=attempt.deadline))
    with scope():
        assert end([attempt], "student") == end([attempt], "time") == []
        attempt.refresh_from_db()
        assert (attempt.status, attempt.submitted_by, attempt.submitted_at) == ended


def test_time_ends_an_attempt_ten_seconds_past_its_deadline(world, scope, refused, running):
    """Until then an answer may be on its way, and an end would lose it."""
    test, attempt = running()
    rows = Attempt.objects.filter(pk=attempt.pk)
    for seconds in (-60, 0, 7):
        past_deadline(attempt, seconds)
        with scope():
            assert end([attempt], "time") == [], seconds
        refused("attempt_time_left", lambda: rows.update(status="submitted", submitted_by="time"))
    past_deadline(attempt, 11)
    with scope():
        assert end([attempt], "time") == [attempt.pk]
        attempt.refresh_from_db()
    assert (attempt.submitted_by, attempt.submitted_at) == ("time", attempt.deadline)


@pytest.mark.parametrize(("seconds", "by"), [(5, "student"), (11, "time")])
def test_a_student_who_hands_in_late(scope, running, seconds, by):
    """In the ten seconds it is theirs; after them the time was first. Never dated past the end."""
    _, attempt = running()
    past_deadline(attempt, seconds)
    with scope():
        assert end([attempt], "student") == [attempt.pk]
        attempt.refresh_from_db()
    assert (attempt.submitted_by, attempt.submitted_at) == (by, attempt.deadline)


# --- the answers ----------------------------------------------------------------------------------


def test_an_answer_is_dated_by_the_database(scope, running):
    test, attempt = running()
    with scope():
        row = AttemptAnswer.objects.create(
            school_id=attempt.school_id,
            attempt=attempt,
            item=item_of(test, "written"),
            answer="Bài làm",
            seq=1,
            saved_at=timezone.now() - HOUR,
        )
        row.refresh_from_db()
        assert row.saved_at >= attempt.started_at


def test_an_answer_counts_until_ten_seconds_past_the_deadline(scope, refused, running):
    test, attempt = running()
    with scope():
        item = item_of(test, "written")
    for seq, seconds in enumerate((-60, 0, 7), 1):
        past_deadline(attempt, seconds)
        with scope():
            save(attempt, item, "Bài làm", seq)
    past_deadline(attempt, 11)
    refused("attemptanswer_in_time", lambda: save(attempt, item, "Muộn", 4))


def test_nothing_is_answered_once_it_is_handed_in(scope, refused, running):
    test, attempt = running()
    with scope():
        end([attempt], "student")
        item = item_of(test, "written")
    refused("attemptanswer_in_time", lambda: save(attempt, item, "Thêm"))


@pytest.mark.parametrize(
    ("kind", "answer", "fits"),
    [
        ("single_choice", "aaaaaaaa", True),
        ("single_choice", None, True),  # taken back
        ("single_choice", "eeeeeeee", False),  # of another question
        ("single_choice", ["aaaaaaaa"], False),
        ("single_choice", True, False),
        ("true_false", {"eeeeeeee": True, "hhhhhhhh": False}, True),
        ("true_false", {}, True),
        ("true_false", {"aaaaaaaa": True}, False),
        ("true_false", {"eeeeeeee": "true"}, False),
        ("true_false", {"eeeeeeee": None}, False),
        ("true_false", "eeeeeeee", False),
        ("true_false", [True], False),
        ("short_answer", "x" * 200, True),
        ("short_answer", "", True),
        ("short_answer", "x" * 201, False),
        ("short_answer", 5, False),
        ("written", "x" * 20_000, True),
        ("written", "x" * 20_001, False),
        ("written", {"v": 1}, False),
    ],
    ids=lambda v: str(v)[:20],
)
def test_an_answer_fits_its_question(scope, refused, running, kind, answer, fits):
    test, attempt = running()
    with scope():
        item = item_of(test, kind)
    if fits:
        with scope():
            save(attempt, item, answer)
    else:
        refused("attemptanswer_fits", lambda: save(attempt, item, answer))


def test_an_answer_is_to_a_question_of_the_test(scope, refused, running, open_test):
    _, attempt = running()
    with scope():
        item = item_of(open_test(), "written")
    refused("attemptanswer_fits", lambda: save(attempt, item, "Bài làm"))


def test_an_answer_has_a_place_in_the_order(scope, refused, running):
    test, attempt = running()
    with scope():
        item = item_of(test, "written")
        save(attempt, item, "một", 5)
        save(attempt, item, "hai", 3)  # late: kept, not the one that counts
    refused("attemptanswer_seq_key", lambda: save(attempt, item, "ba", 5))
    refused("attemptanswer_seq_from_1", lambda: save(attempt, item, "ba", 0))


# --- the marks ------------------------------------------------------------------------------------


def test_a_mark_fits_its_question(world, scope, refused, running, open_test):
    test, attempt = running()

    def mark(kind, points, by=None, of=test):
        ItemMark.objects.create(
            school_id=attempt.school_id, attempt=attempt, item=item_of(of, kind), points=points,
            by=by,
        )  # fmt: skip

    refused("itemmark_fits", lambda: mark("true_false", 1))  # still running
    with scope():
        end([attempt], "student")
        other = open_test()
        mark("single_choice", Decimal("0.0125"))
        mark("written", 3, world["chem"])
        assert ItemMark.objects.filter(points=Decimal("0.0125")).exists()
    refused("itemmark_fits", lambda: mark("true_false", Decimal("2.0001")))
    refused("itemmark_fits", lambda: mark("true_false", 1, of=other))
    refused("itemmark_fits", lambda: mark("written", 1))  # a teacher's
    refused("itemmark_points_from_0", lambda: mark("true_false", -1))
    refused("itemmark_once_by_the_app", lambda: mark("single_choice", 0))


# --- what a started test keeps --------------------------------------------------------------------


@pytest.mark.parametrize("ended", [False, True])
def test_a_started_test_stays_published(world, scope, refused, running, ended):
    """Not withdrawn, and never a draft again, by a step or by a bare write."""
    test, attempt = running()
    if ended:
        with scope():
            end([attempt], "student")
    refused("onlinetest_has_attempts", lambda: step(test, "withdrawn", world["chem"], "Sai đề"))
    rows = OnlineTest.objects.filter(pk=test.pk)
    for status in set(PERIODIC) - {"published"}:
        for comment in ("", "Lý do"):
            refused(
                "onlinetest_has_attempts",
                lambda s=status, c=comment: step(test, s, world["chem"], c),
            )
        refused("onlinetest_has_attempts", lambda s=status: rows.update(status=s))


def test_a_started_test_keeps_its_questions_and_fields(
    world, scope, refused, running, raw_question, raw_version
):
    test, _ = running()
    with scope():
        version = raw_version(raw_question())
        items = OnlineTestItem.objects.filter(test=test)
        item = items.first()
    refused("onlinetest_frozen", lambda: add_item(test, version, 9))
    refused("onlinetest_frozen", lambda: items.filter(pk=item.pk).update(points=1))
    refused("onlinetest_frozen", lambda: OnlineTest.objects.filter(pk=test.pk).update(minutes=5))
    rows = OnlineTestClass.objects.filter(test=test)
    refused("onlinetest_frozen", lambda: rows.delete())
    refused("onlinetest_frozen", lambda: give(test, world["7B"]))
    # Deleting a question runs into its answers' foreign key or the freeze, whichever is first.
    with pytest.raises(IntegrityError), scope():
        connection.cursor().execute(
            "DELETE FROM online_tests_onlinetestitem WHERE id = %s", [item.pk]
        )


# --- closing early --------------------------------------------------------------------------------


def close(test, klass, closes_at=CLOCK):
    rows = OnlineTestClass.objects.filter(test=test, school_class=klass)
    assert rows.update(closes_at=closes_at) == 1


def test_a_window_closed_early_cuts_the_running_attempts(world, scope, refused, open_test):
    with scope():
        test = open_test(classes=("7A", "7B"), attempts=2)
        binh, chi = (make_student(world["school"], name) for name in ("Binh", "Chi"))
        enroll(world["school"], binh, world["7B"])
        enroll(world["school"], chi, world["7A"])
        ours, theirs = begin(test, world["7A"], pupil_of(world)), begin(test, world["7B"], binh)
        done = begin(test, world["7A"], chi)
        end([done], "student")
        close(test, world["7A"])
        window = test.onlinetestclass_set.get(school_class=world["7A"])
        cut = Attempt.objects.get(pk=ours.pk)
        assert ours.started_at < cut.deadline == window.closes_at < ours.deadline
        for other in (theirs, done):
            assert Attempt.objects.get(pk=other.pk).deadline == other.deadline
        events = AuditEvent.objects.filter(action="update", target_id=ours.pk)
        event = events.get(target_table="online_tests_attempt")
        assert list(event.details) == ["deadline"]
    refused("attempt_in_window", lambda: begin(test, world["7A"], chi))


def test_a_window_is_closed_now_and_not_at_another_time(world, scope, refused, open_test):
    with scope():
        test = open_test()
        later = open_test(window=(timezone.now() + HOUR, timezone.now() + 3 * HOUR))
    for closes_at in (timezone.now() + HOUR, timezone.now() - MINUTE):
        refused("onlinetest_frozen", lambda at=closes_at: close(test, world["7A"], at))
    refused("onlinetestclass_closes_after_opens", lambda: close(later, world["7A"]))


# --- as the app role ------------------------------------------------------------------------------


@pytest.mark.usefixtures("as_app_role")
class TestAsTheAppRole:
    @pytest.mark.parametrize(
        "sql",
        [
            "UPDATE online_tests_attempt SET deadline = deadline",
            "UPDATE online_tests_attempt SET started_at = started_at",
            "UPDATE online_tests_attempt SET layout = layout",
            "UPDATE online_tests_attempt SET number = number",
            "DELETE FROM online_tests_attempt",
            "UPDATE online_tests_attemptanswer SET answer = answer",
            "DELETE FROM online_tests_attemptanswer",
            "UPDATE online_tests_itemmark SET points = points",
            "DELETE FROM online_tests_itemmark",
        ],
    )
    def test_what_never_changes_is_not_granted(self, world, scope, sql):
        with pytest.raises(ProgrammingError, match="permission denied"), scope():
            connection.cursor().execute(sql)

    def test_a_school_sees_and_ends_nothing_of_anothers(self, world, scope, running):
        test, attempt = running()
        tables = (Attempt, AttemptAnswer, ItemMark)
        with scope():
            save(attempt, item_of(test, "written"), "Bài làm")
        with school_scope(world["other"]["school"].pk):
            assert [model.objects.count() for model in tables] == [0, 0, 0]
            assert end([attempt], "student") == []
        with scope():
            assert end([attempt], "student") == [attempt.pk]

    def test_a_window_closed_early_cuts_what_the_role_may_not_write(self, world, scope, running):
        test, attempt = running()
        with scope():
            close(test, world["7A"])
            assert Attempt.objects.get(pk=attempt.pk).deadline < attempt.deadline


def test_the_audit_log_has_the_attempt_and_its_marks_and_no_answer_or_score(world, scope, running):
    test, attempt = running()
    with scope():
        save(attempt, item_of(test, "written"), "Bí mật của em")
        end([attempt], "student")
        mark = ItemMark.objects.create(
            school_id=attempt.school_id,
            attempt=attempt,
            item=item_of(test, "single_choice"),
            points=Decimal("0.0425"),
        )
        events = AuditEvent.objects.filter(target_table__startswith="online_tests_")
        events = events.filter(target_table__regex="attempt|itemmark")
        assert sorted((e.target_table, e.action) for e in events) == [
            ("online_tests_attempt", "insert"),
            ("online_tests_attempt", "update"),
            ("online_tests_itemmark", "insert"),
        ]
        made = events.get(target_table="online_tests_attempt", action="insert").details
        assert made["student_id"] == attempt.student_id and "layout" not in made
        marked = events.get(target_table="online_tests_itemmark")
        assert (marked.target_id, marked.details["item_id"]) == (mark.pk, mark.item_id)
        assert "points" not in marked.details
        said = str([e.details for e in events])
        assert "Bí mật" not in said and "0.0425" not in said
