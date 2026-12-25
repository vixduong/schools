"""Attempts (GLOSSARY "Attempt"): whose they are, how one is laid out, which of its answers count,
how it ends and is marked. When one starts and ends is the database's to say (migration 0004)."""

import random
from collections.abc import Iterable

from django.db import connection
from django.db.models import DateTimeField, DurationField, Func, QuerySet

from content.models import STORED, Stored
from content.schema import uses
from permissions.actor import Actor
from permissions.engine import visible_classes

from .marking import share
from .models import (
    USED,
    Attempt,
    AttemptAnswer,
    ItemMark,
    KeyCorrection,
    OnlineTest,
    OnlineTestItem,
    QuestionVersion,
)
from .results import latest_marks, released_attempts

# The database's clock, now and not when the transaction began: what holds a deadline.
CLOCK = Func(function="clock_timestamp", output_field=DateTimeField())
GRACE = Func(function="attempt_grace", output_field=DurationField())


def takes_tests(actor: Actor) -> bool:
    return visible_classes(actor, "tests.take").exists()


def own_attempts(actor: Actor) -> QuerySet[Attempt]:
    """Also those begun in a class the student has left since."""
    return Attempt.objects.filter(student__in=actor.own_student_ids)


def overdue(attempts: QuerySet[Attempt]) -> QuerySet[Attempt]:
    """The running ones whose time is over, and the ten seconds for a request on its way too."""
    return attempts.filter(status=Attempt.Status.RUNNING, deadline__lt=CLOCK - GRACE)


def end(attempts: Iterable[int], by: str) -> None:
    """End those that are running (`attempt_end`) and mark what the app marks. In a transaction: an
    attempt that has ended has its marks."""
    with connection.cursor() as cursor:
        cursor.execute("SELECT attempt_end(%s, %s)", [list(attempts), by])
        ended = [pk for (pk,) in cursor.fetchall()]
    if ended:
        _mark(ended)


def hold_for_start(test: int) -> None:
    """A start locks the test (`attempt_rules`); before an older attempt is ended here, for whoever
    corrects a key, releases or closes locks the test first and then the attempts."""
    with connection.cursor() as cursor:
        cursor.execute("SELECT 1 FROM online_tests_onlinetest WHERE id = %s FOR SHARE", [test])


def end_overdue(attempts: QuerySet[Attempt]) -> None:
    """Whoever reads an attempt after its time ends it first."""
    if late := list(overdue(attempts).values_list("pk", flat=True)):
        end(late, Attempt.SubmittedBy.TIME)


def corrections(items: Iterable[int]) -> dict[int, KeyCorrection]:
    """item -> the correction of its key in force: the latest. None: the version's own key."""
    rows = KeyCorrection.objects.filter(item__in=items).order_by("item_id", "-id")
    return {row.item_id: row for row in rows.distinct("item_id")}


def _marked(attempt: int, item: OnlineTestItem, correction, row: AttemptAnswer | None) -> ItemMark:
    """The app's mark, not saved yet, by the key in force."""
    version = item.question_version
    key = correction.answer if correction else version.answer
    earned = share(version.kind, key, row and row.answer)
    return ItemMark(
        school_id=item.school_id,
        attempt_id=attempt,
        item=item,
        points=item.points * earned,
        correction=correction,
    )


def _mark(ended: list[int]) -> None:
    test_of = dict(Attempt.objects.filter(pk__in=ended).values_list("pk", "test_id"))
    items = OnlineTestItem.objects.filter(test__in=set(test_of.values())).exclude(
        question_version__kind=QuestionVersion.Kind.WRITTEN
    )
    items = list(items.select_related("question_version"))
    ids = [item.pk for item in items]
    # Read with the attempts locked: a correction locks them too, so it is seen here or marks again.
    given, corrected = latest_answers(ended, ids), corrections(ids)
    ItemMark.objects.bulk_create(
        _marked(attempt, item, corrected.get(item.pk), given.get((attempt, item.pk)))
        for attempt, test in test_of.items()
        for item in items
        if item.test_id == test
    )


def mark_again(item: OnlineTestItem, correction: KeyCorrection) -> tuple[int, int]:
    """By the corrected key, every attempt that has ended, where the points differ and no person has
    marked. (How many; how many a person's mark holds at other points.) The test is locked: no
    attempt starts meanwhile; those that run are locked here, for one that is ending may have read
    the old key."""
    attempts = Attempt.objects.filter(test=item.test_id).order_by("pk")
    attempts = attempts.select_for_update(no_key=True).values_list("pk", "status")
    ended = [pk for pk, status in attempts if status == Attempt.Status.SUBMITTED]
    given, marks = latest_answers(ended, [item.pk]), latest_marks(ended, item=item)
    new, person_differs = [], 0
    for attempt in ended:
        now = marks.get((attempt, item.pk))
        mark = _marked(attempt, item, correction, given.get((attempt, item.pk)))
        if now and now.points == mark.points:
            continue
        if now and now.by_id:
            person_differs += 1
        else:
            new.append(mark)
    ItemMark.objects.bulk_create(new)
    return len(new), person_differs


def latest_answers(
    attempts: Iterable[int], items: Iterable[int]
) -> dict[tuple[int, int], AttemptAnswer]:
    """(attempt, item) -> the answer that counts: the one with the highest `seq`."""
    rows = AttemptAnswer.objects.filter(attempt__in=attempts, item__in=items)
    rows = rows.order_by("attempt_id", "item_id", "-seq").distinct("attempt_id", "item_id")
    return {(row.attempt_id, row.item_id): row for row in rows}


def drawn_layout(test: OnlineTest) -> list[dict]:
    """The order one student sees (`Attempt.layout`)."""

    def order(rows, shuffled):
        return random.sample(rows, len(rows)) if shuffled else rows

    items = test.onlinetestitem_set.order_by("position")
    rows = list(items.values_list("pk", "question_version__options"))
    return [
        {"item": pk, "options": order([o["id"] for o in options], test.shuffle_options)}
        for pk, options in order(rows, test.shuffle_questions)
    ]


def asked_items(attempt: Attempt, *, with_key: bool = False) -> list[OnlineTestItem]:
    """The questions in the order of the attempt, each with its `version` (its options in that
    order too), the answer that counts (`given`) and its `seq`. The key, the solution and the words
    they are found by stay in the database; `with_key`, for a result released with its answers,
    brings the solution and the `key` in force."""
    items = OnlineTestItem.objects.filter(test=attempt.test_id).select_related("question_version")
    fields = ("kind", "content", "options", *(("answer", "solution") if with_key else ()))
    items = items.only("points", *(f"question_version__{name}" for name in fields))
    by_id = {item.pk: item for item in items}
    given = latest_answers([attempt.pk], by_id)
    corrected = corrections(by_id) if with_key else {}
    asked = []
    for place in attempt.layout:
        item = by_id[place["item"]]
        options = {option["id"]: option for option in item.question_version.options}
        item.options = [options[pk] for pk in place["options"]]
        if with_key:
            found = corrected.get(item.pk)
            item.key = found.answer if found else item.question_version.answer
        row = given.get((attempt.pk, item.pk))
        item.given, item.seq = (row.answer, row.seq) if row else (None, 0)
        asked.append(item)
    return asked


def unanswered(attempt: Attempt) -> list[int]:
    """The questions with no answer, or not all of one: a statement left out, a blank text."""
    return [
        item.pk
        for item in asked_items(attempt)
        if not (item.given.strip() if isinstance(item.given, str) else item.given)
        or (isinstance(item.given, dict) and len(item.given) < len(item.options))
    ]


def taken_stored(actor: Actor, kind: str, pk: int) -> Stored | None:
    """The image or figure, if it is shown in an attempt that `actor` is in now: in the content or
    an option of a question. The tables of uses (`models.USED`) do not say when it is the
    solution's: the documents do. Or if a test that uses it was released to them with its answers:
    then anywhere in it. Never a file, the source of a molecule: a question shows its picture."""
    if kind == "file" or not actor.own_student_ids or not takes_tests(actor):
        return None
    running = own_attempts(actor).filter(status=Attempt.Status.RUNNING, deadline__gt=CLOCK)
    items = OnlineTestItem.objects.filter(test__in=running.values("test"))
    using = QuestionVersion.objects.filter(
        pk__in=USED[kind].objects.filter(**{kind: pk}).values("version")
    )
    versions = using.filter(pk__in=items.values("question_version"))
    for content, options in versions.values_list("content", "options"):
        if any(pk in uses(shown)[kind] for shown in (content, *(o["content"] for o in options))):
            return STORED[kind].objects.get(pk=pk)
    tests = OnlineTestItem.objects.filter(question_version__in=using).values("test")
    if any(released_attempts(own_attempts(actor).filter(test__in=tests)).values()):
        return STORED[kind].objects.get(pk=pk)
    return None
