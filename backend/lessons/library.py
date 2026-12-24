"""Lessons: who reads which version and image, and the one way a version is written."""

from django.db.models import OuterRef, Q, QuerySet, Subquery
from rest_framework.exceptions import ValidationError

from content.models import ContentImage
from content.schema import image_ids, plain_text
from online_tests.bank import folded, readable_images
from permissions.actor import Actor
from permissions.engine import visible_subjects

from .models import Lesson, LessonPublication, LessonShare, LessonVersion, LessonVersionImage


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


def lesson_images(actor: Actor) -> QuerySet[ContentImage]:
    """The images of any version of a lesson staff may read, of a version shared with them, and of
    the version a student is shown."""
    versions = LessonVersion.objects.filter(
        Q(lesson__in=readable_lessons(actor))
        | Q(pk__in=library_shares(actor).values("version"))
        | Q(pk__in=shown_publications(actor).values("version"))
    )
    used = LessonVersionImage.objects.filter(version__in=versions)
    return ContentImage.objects.filter(pk__in=used.values("image"))


def write_version(actor: Actor, lesson: Lesson, number: int, data: dict) -> LessonVersion:
    """Save `data` (`LessonInputSerializer`) as this version of the lesson."""
    named = image_ids(data["content"])
    images = readable_images(actor) | lesson_images(actor)
    # The same words for an image the author may not read and for one that does not exist.
    if named - set(images.filter(pk__in=named).values_list("pk", flat=True)):
        raise ValidationError({"content": ["image_not_found"]})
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
    LessonVersionImage.objects.bulk_create(
        LessonVersionImage(school_id=lesson.school_id, version=version, image_id=pk)
        for pk in sorted(named)
    )
    return version
