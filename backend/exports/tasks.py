import logging
import uuid
from contextlib import contextmanager
from datetime import timedelta

from django.core.files.base import ContentFile
from django.db.models import Q
from django.utils import timezone
from django_tasks import TaskResultStatus, task
from django_tasks_db.models import DBTaskResult

from permissions.actor import Actor
from tenancy.rls import school_scope, set_actor

from . import papers, pdf, sources, word
from .models import Export
from .programs import Failed

logger = logging.getLogger(__name__)

BUILDERS = {Export.Format.PDF: pdf.build, Export.Format.DOCX: word.build}
# A build is five programs of a minute at most: one that takes longer than this has lost its worker.
STALE = timedelta(minutes=15)
Status = Export.Status


@contextmanager
def _as_asker(export):
    """A School scope in which the audit log's actor is the member who asked."""
    with school_scope(export.school_id):
        set_actor("member", export.asked_by_id)
        yield


# A queue and a worker of their own: a build of minutes keeps no notice waiting.
@task(queue_name="exports")
def build_export(school_id: int, export_id: int) -> None:
    """Build one export. It is claimed first, with the name its file will have, so that a task run
    twice builds once and no file is without a row. The source is read as the member who asked may
    read it now; the programs run outside any transaction.

    Nothing raised leaves this function, and the log says ids, codes and types of exceptions: the
    worker's table and the log are no places for what a lesson says."""
    with school_scope(school_id):
        export = Export.objects.select_related("asked_by").get(pk=export_id)
    export.file = f"{school_id}/exports/{uuid.uuid4().hex}.{export.format}"
    with _as_asker(export):
        queued = Export.objects.filter(pk=export_id, status=Status.QUEUED)
        if not queued.update(
            status=Status.BUILDING, started_at=timezone.now(), file=export.file.name
        ):
            return
    code, letters = "failed", ""
    try:
        paper = _paper(export)
        content = BUILDERS[export.format](paper)
        export.file.storage.save(export.file.name, ContentFile(content))
        with _as_asker(export):
            if _claimed(export).update(status=Status.READY, correction_read=paper.correction_read):
                return
    except Failed as error:
        code, letters = str(error), error.letters
    except Exception as error:
        logger.warning("export %s: %s", export_id, type(error).__name__)
    logger.warning("export %s was not built (%s)", export_id, code)
    try:
        # First: a row whose file could not be deleted keeps its name, for `tend_exports`.
        export.file.storage.delete(export.file.name)
        with _as_asker(export):
            _claimed(export).update(status=Status.FAILED, error=code, letters=letters, file="")
    except Exception as error:
        logger.warning("export %s is left to tend_exports: %s", export_id, type(error).__name__)


def _claimed(export):
    """The export while it is still this build's: not one that was ended as interrupted."""
    return Export.objects.filter(pk=export.pk, status=Status.BUILDING, file=export.file.name)


def _paper(export):
    with _as_asker(export):
        readable = sources.exports_of(Actor(export.asked_by)).filter(pk=export.pk)
        found = readable.select_related("lesson_version__lesson__subject", "test__subject").first()
        if found is None:
            raise Failed("source_not_found")
        if found.kind == Export.Kind.LESSON:
            return papers.of_lesson(found.lesson_version)
        with_answers = found.kind == Export.Kind.TEST_WITH_ANSWERS
        return papers.of_test(found.test, with_answers=with_answers)


def end_interrupted(exports) -> None:
    """Those of `exports` that no worker will end: building for longer than any build takes, or
    queued while their task neither waits nor has just been taken. In a scope."""
    late = timezone.now() - STALE
    ended = {"status": Status.FAILED, "error": "interrupted"}
    exports.filter(status=Status.BUILDING, started_at__lt=late).update(**ended)
    tasks = DBTaskResult.objects.filter(
        Q(status=TaskResultStatus.READY) | Q(status=TaskResultStatus.RUNNING, started_at__gt=late),
        task_path=build_export.module_path,
    )
    queued = exports.filter(status=Status.QUEUED)
    # By id: a member who asks and `tend_exports` may end the same ones at once.
    for export in queued.filter(asked_at__lt=late).order_by("pk").values_list("pk", flat=True):
        if not tasks.filter(args_kwargs__kwargs__export_id=export).exists():
            queued.filter(pk=export).update(**ended)
