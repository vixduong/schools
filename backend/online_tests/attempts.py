"""Attempts (GLOSSARY "Attempt"): whose they are, how one is laid out, which of its answers count,
how it ends and is marked. When one starts and ends is the database's to say (migration 0004)."""

import random
from collections.abc import Iterable

from django.db import connection
from django.db.models import DateTimeField, DurationField, Func, QuerySet

from content.models import ContentImage
from content.schema import image_ids
from permissions.actor import Actor
from permissions.engine import visible_classes

from .marking import share
from .models import Attempt, AttemptAnswer, ItemMark, OnlineTest, OnlineTestItem, QuestionVersion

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


def end_overdue(attempts: QuerySet[Attempt]) -> None:
    """Whoever reads an attempt after its time ends it first."""
    if late := list(overdue(attempts).values_list("pk", flat=True)):
        end(late, Attempt.SubmittedBy.TIME)


def _mark(ended: list[int]) -> None:
    test_of = dict(Attempt.objects.filter(pk__in=ended).values_list("pk", "test_id"))
    items = OnlineTestItem.objects.filter(test__in=set(test_of.values())).exclude(
        question_version__kind=QuestionVersion.Kind.WRITTEN
    )
    items = list(items.select_related("question_version"))
    given = latest_answers(ended, [item.pk for item in items])
    marks = []
    for attempt, test in test_of.items():
        for item in items:
            if item.test_id != test:
                continue
            row = given.get((attempt, item.pk))
            version = item.question_version
            earned = share(version.kind, version.answer, row and row.answer)
            marks.append(
                ItemMark(
                    school_id=item.school_id,
                    attempt_id=attempt,
                    item=item,
                    points=item.points * earned,
                )
            )
    ItemMark.objects.bulk_create(marks)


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


def asked_items(attempt: Attempt) -> list[OnlineTestItem]:
    """The questions in the order of the attempt, each with its `version` (its options in that
    order too), the answer that counts (`given`) and its `seq`. The key, the solution and the words
    they are found by stay in the database."""
    items = OnlineTestItem.objects.filter(test=attempt.test_id).select_related("question_version")
    fields = ("kind", "content", "options")
    items = items.only("points", *(f"question_version__{name}" for name in fields))
    by_id = {item.pk: item for item in items}
    given = latest_answers([attempt.pk], by_id)
    asked = []
    for place in attempt.layout:
        item = by_id[place["item"]]
        options = {option["id"]: option for option in item.question_version.options}
        item.options = [options[pk] for pk in place["options"]]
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


def taken_image(actor: Actor, pk: int) -> ContentImage | None:
    """The image, if it is shown in an attempt that `actor` is in now: in the content or an option
    of a question. `QuestionVersionImage` does not say when it is the solution's: the documents
    do."""
    if not actor.own_student_ids or not takes_tests(actor):
        return None
    running = own_attempts(actor).filter(status=Attempt.Status.RUNNING, deadline__gt=CLOCK)
    items = OnlineTestItem.objects.filter(test__in=running.values("test"))
    versions = QuestionVersion.objects.filter(
        pk__in=items.values("question_version"), questionversionimage__image=pk
    )
    for content, options in versions.values_list("content", "options"):
        if any(pk in image_ids(shown) for shown in (content, *(o["content"] for o in options))):
            return ContentImage.objects.get(pk=pk)
    return None
