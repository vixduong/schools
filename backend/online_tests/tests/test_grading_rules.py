"""What the database holds of marking, key corrections, releases and pushes (migration 0005), each
rule by its name."""

from decimal import Decimal

import pytest
from django.db import IntegrityError, ProgrammingError, connection
from django.utils import timezone

from audit.models import AuditEvent
from grades.models import ScoreEntry
from online_tests.models import (
    ItemMark,
    KeyCorrection,
    OnlineTestRelease,
    ScorePush,
    ScorePushRow,
)
from tenancy.rls import school_scope

from .conftest import (
    CHOICE,
    HOUR,
    STATEMENTS,
    begin,
    item_of,
    over,
    past_deadline,
    pupil_of,
    sit,
)


@pytest.fixture
def refused(scope):
    def check(rule, make):
        with pytest.raises(IntegrityError) as raised, scope():
            make()
        assert raised.value.__cause__.diag.constraint_name == rule

    return check


@pytest.fixture
def sat(world, scope, open_test):
    """A test of 7A whose window is over, and the student's finished attempt."""
    with scope():
        test = open_test()
        attempt = sit(test, world["7A"], pupil_of(world), {"single_choice": "aaaaaaaa"})
    over(test)
    return test, attempt


def mark(attempt, item, points, by=None, comment="", correction=None):
    return ItemMark.objects.create(
        school_id=attempt.school_id,
        attempt=attempt,
        item=item,
        points=Decimal(points),
        by=by,
        comment=comment,
        correction=correction,
    )


def correct(item, answer, by, reason="Sai đáp án"):
    return KeyCorrection.objects.create(
        school_id=item.school_id, item=item, answer=answer, reason=reason, by=by
    )


def release(test, klass, by, **fields):
    return OnlineTestRelease.objects.create(
        school_id=test.school_id, test=test, school_class=klass, by=by, **fields
    )


# --- marks ----------------------------------------------------------------------------------------


def test_a_persons_mark_fits_the_question_and_gives_its_reason(world, scope, refused, sat):
    test, attempt = sat
    chem = world["chem"]
    with scope():
        written, choice = item_of(test, "written"), item_of(test, "single_choice")
        mark(attempt, written, "2.75", chem)
        mark(attempt, written, "0", chem, "Lạc đề")  # again: a new row
        mark(attempt, choice, "0.05", chem, "Đáp án sai")
        assert ItemMark.objects.filter(by=chem).count() == 3
    refused("itemmark_fits", lambda: mark(attempt, written, "3.01", chem))
    refused("itemmark_fits", lambda: mark(attempt, written, "2.755", chem))
    refused("itemmark_points_from_0", lambda: mark(attempt, written, "-0.01", chem))
    for blank in ("", "  "):
        refused("itemmark_reason_needed", lambda c=blank: mark(attempt, choice, "0", chem, c))


def test_the_app_marks_by_the_key_in_force_and_never_over_a_person(world, scope, refused, sat):
    test, attempt = sat
    with scope():
        choice, short = item_of(test, "single_choice"), item_of(test, "short_answer")
        first = correct(choice, {"option": "cccccccc"}, world["chem"])
        second = correct(choice, {"option": "aaaaaaaa"}, world["chem"])
        about_short = correct(short, {"accepted": ["2"], "match_case": True}, world["chem"])
        mark(attempt, choice, "0.05", correction=second)
    refused("itemmark_fits", lambda: mark(attempt, choice, "0", correction=first))
    refused("itemmark_fits", lambda: mark(attempt, choice, "0"))
    refused("itemmark_fits", lambda: mark(attempt, choice, "0", correction=about_short))
    refused("itemmark_fits", lambda: mark(attempt, short, "0", comment="x", correction=about_short))
    refused(
        "itemmark_fits",
        lambda: mark(attempt, short, "0", world["chem"], "x", correction=about_short),
    )
    refused("itemmark_once_by_a_correction", lambda: mark(attempt, choice, "0", correction=second))
    with scope():
        mark(attempt, short, "1", world["chem"], "Gần đúng")
    refused("itemmark_person_stays", lambda: mark(attempt, short, "0", correction=about_short))


# --- keys -----------------------------------------------------------------------------------------


def test_only_a_published_test_has_its_key_corrected(world, scope, refused, open_test):
    for status in ("draft", "withdrawn"):
        with scope():
            item = item_of(open_test(status=status), "single_choice")
        refused(
            "keycorrection_test_published",
            lambda item=item: correct(item, {"option": "aaaaaaaa"}, world["chem"]),
        )


@pytest.mark.parametrize(
    ("kind", "answer"),
    [
        ("single_choice", {"option": STATEMENTS[0]}),
        ("single_choice", {"option": None}),
        ("single_choice", {"option": CHOICE[0], "more": 1}),
        ("single_choice", {}),
        ("single_choice", [CHOICE[0]]),
        ("true_false", {"statements": dict.fromkeys(STATEMENTS[:3], True)}),
        ("true_false", {"statements": dict.fromkeys(STATEMENTS, 1)}),
        ("true_false", {"statements": list(STATEMENTS)}),
        ("short_answer", {"accepted": [], "match_case": False}),
        ("short_answer", {"accepted": ["  "], "match_case": False}),
        ("short_answer", {"accepted": ["x" * 101], "match_case": False}),
        ("short_answer", {"accepted": ["x"]}),
        ("written", {}),
    ],
    ids=str,
)
def test_a_corrected_key_fits_its_question(world, scope, refused, sat, kind, answer):
    with scope():
        item = item_of(sat[0], kind)
    refused("keycorrection_fits", lambda: correct(item, answer, world["chem"]))


def test_a_correction_says_why(world, scope, refused, sat):
    with scope():
        item = item_of(sat[0], "single_choice")
    answer = {"option": "aaaaaaaa"}
    refused("keycorrection_reason_not_blank", lambda: correct(item, answer, world["chem"], "  "))


# --- release --------------------------------------------------------------------------------------


def test_results_are_released_once_all_is_over_and_marked(world, scope, refused, open_test):
    with scope():
        test = open_test()
        attempt = begin(test, world["7A"], pupil_of(world))
        window = test.onlinetestclass_set.get()

    def go(klass="7A", **fields):
        return release(test, world[klass], world["chem"], **fields)

    refused("onlinetestrelease_window_open", go)
    refused("onlinetestrelease_class_given", lambda: go("7B"))
    refused("onlinetestrelease_not_released", lambda: go(withdrawn=True))
    over(test)
    refused("onlinetestrelease_attempt_running", go)
    past_deadline(attempt, 11)
    with scope(), connection.cursor() as cursor:
        cursor.execute("SELECT attempt_end(ARRAY[%s]::bigint[], 'time')", [attempt.pk])
        for kind in ("single_choice", "true_false", "short_answer"):
            mark(attempt, item_of(test, kind), "0")
    refused("onlinetestrelease_unmarked", go)
    with scope():
        mark(attempt, item_of(test, "written"), "1", world["chem"])
        go()
        go(show_answers=True)  # the choice may change
    refused(
        "onlinetestrelease_withdrawn_shows_nothing", lambda: go(withdrawn=True, show_answers=True)
    )

    def reopen():
        window.closes_at = timezone.now() + HOUR
        window.save(update_fields=["closes_at"])

    refused("onlinetestclass_released", reopen)
    with scope():
        go(withdrawn=True)
    refused("onlinetestrelease_not_released", lambda: go(withdrawn=True))
    with scope():
        reopen()


# --- push -----------------------------------------------------------------------------------------


@pytest.fixture
def ready(world, scope, chem_book, sat):
    """The test of `sat` with every mark, and the gradebook's columns."""
    test, attempt = sat
    with scope():
        mark(attempt, item_of(test, "written"), "1", world["chem"])
    return test, attempt, chem_book()


def test_released_results_go_into_a_column_that_fits(
    world, scope, refused, ready, chem_book, open_test
):
    test, _, columns = ready

    def push(column, klass="7A", of=test):
        return ScorePush.objects.create(
            school_id=test.school_id,
            test=of,
            school_class=world[klass],
            column=column,
            by=world["chem"],
        )

    refused("scorepush_released", lambda: push(columns["regular", 1]))
    with scope():
        release(test, world["7A"], world["chem"])
        push(columns["regular", 2])
    others = {
        "another kind": columns["mid_term", 1],
        "another subject": chem_book(subject="PHYS")["regular", 1],
        "another class": chem_book(klass="7B")["regular", 1],
        "another term": chem_book(term="HK II")["regular", 1],
    }
    for column in others.values():
        refused("scorepush_fits", lambda column=column: push(column))
    with scope():
        release(test, world["7A"], world["chem"], withdrawn=True)
    refused("scorepush_released", lambda: push(columns["regular", 1]))


def test_a_row_of_a_push_names_the_entry_that_holds_the_result(world, scope, refused, ready, mates):
    test, attempt, columns = ready
    with scope():
        release(test, world["7A"], world["chem"])
        push = ScorePush.objects.create(
            school_id=test.school_id,
            test=test,
            school_class=world["7A"],
            column=columns["regular", 1],
            by=world["chem"],
        )
        pupil, mate = pupil_of(world), pupil_of(world, "mate")

        def entry(column):
            return ScoreEntry.objects.create(
                school_id=test.school_id,
                column=column,
                student=pupil,
                value=Decimal("7.5"),
                entered_by=world["chem"],
            )

        here, elsewhere = entry(columns["regular", 1]), entry(columns["regular", 2])

    def row(student=pupil, result="7.5", of=here):
        return ScorePushRow.objects.create(
            school_id=test.school_id, push=push, student=student, result=Decimal(result), entry=of
        )

    refused("scorepushrow_fits", lambda: row(result="7.6"))
    refused("scorepushrow_fits", lambda: row(student=mate))
    refused("scorepushrow_fits", lambda: row(of=elsewhere))
    with scope():
        row()
    refused("scorepushrow_once_per_student", row)


# --- as the app role, and the log -----------------------------------------------------------------

TABLES = ("keycorrection", "onlinetestrelease", "scorepush", "scorepushrow")


@pytest.mark.usefixtures("as_app_role")
class TestAsTheAppRole:
    @pytest.mark.parametrize("table", TABLES)
    @pytest.mark.parametrize(
        "sql", ["UPDATE online_tests_{} SET id = id", "DELETE FROM online_tests_{}"]
    )
    def test_history_never_changes(self, scope, sql, table):
        with pytest.raises(ProgrammingError, match="permission denied"), scope():
            connection.cursor().execute(sql.format(table))

    def test_another_school_sees_nothing_and_the_log_no_score(self, world, scope, ready):
        test, attempt, columns = ready
        with scope():
            correct(
                item_of(test, "single_choice"), {"option": "aaaaaaaa"}, world["chem"], "Bí mật A"
            )
            mark(attempt, item_of(test, "short_answer"), "1.23", world["chem"], "Bí mật B")
            release(test, world["7A"], world["chem"], show_answers=True)
            entry = ScoreEntry.objects.create(
                school_id=test.school_id,
                column=columns["regular", 1],
                student=pupil_of(world),
                value=Decimal("7.7"),
                entered_by=world["chem"],
            )
            push = ScorePush.objects.create(
                school_id=test.school_id,
                test=test,
                school_class=world["7A"],
                column=columns["regular", 1],
                by=world["chem"],
            )
            ScorePushRow.objects.create(
                school_id=test.school_id,
                push=push,
                student=pupil_of(world),
                result=Decimal("7.7"),
                entry=entry,
            )
            events = AuditEvent.objects.filter(
                target_table__regex="keycorrection|onlinetestrelease|scorepush|itemmark"
            )
            assert {e.target_table.removeprefix("online_tests_") for e in events} == {
                "itemmark",
                *TABLES[:3],
            }
            said = str([e.details for e in events])
        for secret in ("Bí mật", "1.23", "7.7", "aaaaaaaa"):
            assert secret not in said, secret
        with school_scope(world["other"]["school"].pk):
            for model in (KeyCorrection, OnlineTestRelease, ScorePush, ScorePushRow):
                assert model.objects.count() == 0
