"""What a member may export, and so what they may go on downloading: found anew when it is asked
for, when it is built and at every look at the export."""

from django.db.models import Q, QuerySet
from django.utils import timezone

from accounts.models import Membership
from lessons.library import latest_versions, library_shares, readable_lessons
from lessons.models import LessonVersion
from online_tests.models import OnlineTest
from online_tests.online_test_views import readable_tests
from permissions.actor import Actor
from permissions.engine import visible_subjects

from .models import Export


def readable_versions(actor: Actor) -> QuerySet[LessonVersion]:
    """Staff only: every version of a lesson they read, and the one a colleague shares. What a
    student is shown is printed from the browser."""
    return LessonVersion.objects.filter(
        Q(lesson__in=readable_lessons(actor)) | Q(pk__in=library_shares(actor).values("version"))
    )


def lesson_version(actor: Actor, lesson: int, number: int | None) -> LessonVersion | None:
    """The version of that number; without one the latest, or the one shared with them."""
    versions = readable_versions(actor).filter(lesson=lesson)
    if number is not None:
        return versions.filter(number=number).first()
    newest = latest_versions(readable_lessons(actor).filter(pk=lesson)).first()
    return newest or versions.order_by("-number").first()


def exportable_tests(actor: Actor) -> QuerySet[OnlineTest]:
    """Those they may read with the answers, for the test alone too."""
    return readable_tests(actor).filter(subject__in=visible_subjects(actor, "question.view"))


def exports_of(actor: Actor) -> QuerySet[Export]:
    """Their own that have not expired, while they are a member and may read what is in them."""
    return Export.objects.filter(
        Q(lesson_version__in=readable_versions(actor)) | Q(test__in=exportable_tests(actor)),
        asked_by=actor.membership,
        asked_by__status=Membership.Status.ACTIVE,
        expires_at__gt=timezone.now(),
    )
