"""Lessons: who reads which version and image, and the one way a version is written."""

from django.db.models import OuterRef, Q, QuerySet, Subquery
from rest_framework.exceptions import ValidationError

from content.models import STORED, Stored
from content.schema import plain_text
from content.uses import missing_use, write_uses
from online_tests.bank import folded, readable_stored
from permissions.actor import Actor
from permissions.engine import visible_subjects

from .models import USED, Lesson, LessonPublication, LessonShare, LessonVersion


def readable_lessons(actor: Actor) -> QuerySet[Lesson]:
    """Staff, every version: their own; the principal board's and a group leader's by the subject.
    The matrix gives a subject teacher no subject here, only its classes: a colleague's lesson is
    not theirs to read."""
    return Lesson.objects.filter(
        Q(author=actor.membership) | Q(subject__in=visible_subjects(actor, "lessons.view"))
    )


def latest_versions(lessons: QuerySet[Lesson]) -> QuerySet[LessonVersion]:
    newest = LessonVersion.objects.filter(lesson=OuterRef("lesson")).order_by("-number")
    return LessonVersion.objects.filter(lesson__in=lessons, pk=Subquery(newest.values("pk")[:1]))


def newest_publications() -> QuerySet[LessonPublication]:
    """The one that counts of each lesson and class, withdrawn or before its day as it may be: what
    is asked of it is asked after this, or an older one would come back."""
    newest = LessonPublication.objects.filter(
        lesson=OuterRef("lesson"), school_class=OuterRef("school_class")
    ).order_by("-pk")
    return LessonPublication.objects.filter(pk=Subquery(newest.values("pk")[:1]))


def shown_publications(actor: Actor) -> QuerySet[LessonPublication]:
    """What a student reads today."""
    return newest_publications().filter(
        school_class__in=actor.latest_classes,
        withdrawn_at__isnull=True,
        visible_from__lte=actor.on,
    )


def library_shares(actor: Actor) -> QuerySet[LessonShare]:
    """The group library: what is shared now, to the readers of the subject's question bank. A
    lesson put away is not in it."""
    return LessonShare.objects.filter(
        ended_at__isnull=True,
        lesson__archived_at__isnull=True,
        lesson__subject__in=visible_subjects(actor, "question.view"),
    )


def lesson_stored(actor: Actor, kind: str) -> QuerySet[Stored]:
    """What any version of a lesson staff may read uses, of a kind of `STORED`, what a version
    shared with them does, and what the version a student is shown does."""
    versions = LessonVersion.objects.filter(
        Q(lesson__in=readable_lessons(actor))
        | Q(pk__in=library_shares(actor).values("version"))
        | Q(pk__in=shown_publications(actor).values("version"))
    )
    used = USED[kind].objects.filter(version__in=versions)
    return STORED[kind].objects.filter(pk__in=used.values(kind))


def write_version(actor: Actor, lesson: Lesson, number: int, data: dict) -> LessonVersion:
    """Save `data` (`LessonInputSerializer`) as this version of the lesson."""
    code = missing_use(
        [data["content"]],
        lambda kind: readable_stored(actor, kind) | lesson_stored(actor, kind),
    )
    if code:
        raise ValidationError({"content": [code]})
    version = LessonVersion.objects.create(
        school_id=lesson.school_id,
        lesson=lesson,
        number=number,
        title=data["title"],
        chapter=data["chapter"],
        content=data["content"],
        search_text=folded(f"{data['title']} {plain_text(data['content'])}"),
        made_by=actor.membership,
    )
    write_uses(USED, version, [data["content"]])
    return version
