"""What the marks of an online test come to (docs/slices/3-slice-4.md; docs/phase-3.md Q7, Q8),
always worked out and never stored. A student's result is their best finished attempt, in
whichever class of the test they sat it. It is theirs to see, and the gradebook's to take, once
every class they sat the test in has its results released."""

from collections.abc import Iterable
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal

from django.db.models import QuerySet

from .models import Attempt, ItemMark, OnlineTest, OnlineTestItem, OnlineTestRelease

SCALE = 10
ONE_DECIMAL = Decimal("0.1")


def result_of(points: Decimal, total: Decimal) -> Decimal:
    return (points * SCALE / total).quantize(ONE_DECIMAL, ROUND_HALF_UP)


def counting(sittings: list[tuple[Decimal, Decimal]]) -> int | None:
    """Which of the finished attempts counts, each (points of what is marked, points of what waits
    for a mark): the best of those with every mark, the first of equals. None while there is none,
    or one that waits could still be better."""
    marked = [n for n, (_, waiting) in enumerate(sittings) if not waiting]
    if not marked:
        return None
    best = max(marked, key=lambda n: sittings[n][0])
    if any(points + waiting > sittings[best][0] for points, waiting in sittings if waiting):
        return None
    return best


@dataclass(frozen=True)
class Sitting:
    """A finished attempt and what it comes to so far."""

    attempt: Attempt
    points: Decimal
    waiting: Decimal  # the points of the questions without a mark
    unmarked: int  # how many those are
    result: Decimal | None  # None while a question has no mark


def latest_marks(attempts: Iterable[int], **narrow) -> dict[tuple[int, int], ItemMark]:
    """(attempt, item) -> the mark that counts: the latest."""
    rows = ItemMark.objects.filter(attempt__in=attempts, **narrow).select_related("by__account")
    rows = rows.order_by("attempt_id", "item_id", "-id").distinct("attempt_id", "item_id")
    return {(row.attempt_id, row.item_id): row for row in rows}


def sittings_of(attempts: QuerySet[Attempt]) -> dict[tuple[int, int], list[Sitting]]:
    """(test, student) -> their finished attempts among `attempts`, in order."""
    done = attempts.filter(status=Attempt.Status.SUBMITTED).order_by("number").defer("layout")
    done = list(done)
    items: dict[int, list] = {}
    rows = OnlineTestItem.objects.filter(test__in={attempt.test_id for attempt in done})
    for test, item, points in rows.values_list("test_id", "pk", "points"):
        items.setdefault(test, []).append((item, points))
    marks = latest_marks([attempt.pk for attempt in done])
    found: dict[tuple[int, int], list[Sitting]] = {}
    for attempt in done:
        asked = items[attempt.test_id]
        given = [marks.get((attempt.pk, item)) for item, _ in asked]
        points = sum((mark.points for mark in given if mark), Decimal(0))
        waits = [of for (_, of), mark in zip(asked, given, strict=True) if mark is None]
        total = sum(of for _, of in asked)
        found.setdefault((attempt.test_id, attempt.student_id), []).append(
            Sitting(
                attempt=attempt,
                points=points,
                waiting=sum(waits, Decimal(0)),
                unmarked=len(waits),
                result=None if waits else result_of(points, total),
            )
        )
    return found


def best(sittings: list[Sitting]) -> Sitting | None:
    """The one that counts for the student (`counting`)."""
    chosen = counting([(sitting.points, sitting.waiting) for sitting in sittings])
    return None if chosen is None else sittings[chosen]


def releases(tests) -> dict[tuple[int, int], OnlineTestRelease]:
    """(test, class) -> the release in force: the latest, unless it withdrew the results."""
    rows = OnlineTestRelease.objects.filter(test__in=tests).select_related("by__account")
    rows = rows.order_by("test_id", "school_class_id", "-id").distinct("test_id", "school_class_id")
    return {(row.test_id, row.school_class_id): row for row in rows if not row.withdrawn}


@dataclass(frozen=True)
class Released:
    """A student's result of a test, released to them."""

    test: OnlineTest
    sitting: Sitting
    show_answers: bool


def released_attempts(attempts: QuerySet[Attempt]) -> dict[tuple[int, int], bool]:
    """(test, student) -> do they see the answers too, for each whose results are released: in every
    class they sat the test in. `attempts` holds all of theirs at the test."""
    sat: dict[tuple[int, int], set[int]] = {}
    rows = attempts.values_list("test_id", "student_id", "school_class_id")
    for test, student, klass in rows:
        sat.setdefault((test, student), set()).add(klass)
    given = releases({test for test, _ in sat})
    found = {}
    for (test, student), classes in sat.items():
        rows = [given.get((test, klass)) for klass in classes]
        if all(rows):
            found[test, student] = all(row.show_answers for row in rows)
    return found


def released_results(attempts: QuerySet[Attempt]) -> list[Released]:
    """Of each test and student among `attempts`, which holds all of theirs at the test."""
    shown = released_attempts(attempts)
    sittings = sittings_of(attempts.filter(test__in={test for test, _ in shown}))
    tests = OnlineTest.objects.select_related("subject").in_bulk({test for test, _ in shown})
    return [
        Released(tests[test], sitting, show_answers)
        for (test, student), show_answers in shown.items()
        if (sitting := best(sittings.get((test, student), [])))
    ]
