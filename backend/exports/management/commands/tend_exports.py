"""Ends the exports whose worker died, deletes the files that expired and what dead programs left
(docs/slices/4-slice-4.md)."""

import logging
import shutil
import tempfile
from contextlib import suppress
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone

from exports.models import Export
from exports.programs import FOLDER
from exports.tasks import STALE, end_interrupted
from tenancy.models import School
from tenancy.rls import school_scope

logger = logging.getLogger(__name__)


class Command(BaseCommand):
    help = (
        "In every School, end the exports that no worker will end and delete the files of those "
        "that have expired; their rows stay. Delete the temporary folders of dead builds on this "
        "machine. Safe to repeat; the deploy runs it every five minutes, as the app role."
    )

    def handle(self, *args, **options):
        failed = 0
        for school in School.objects.order_by("pk"):
            with school_scope(school.pk):
                end_interrupted(Export.objects.all())
                expired = list(
                    Export.objects.filter(
                        expires_at__lte=timezone.now(),
                        status__in=[Export.Status.READY, Export.Status.FAILED],
                    ).exclude(file="")
                )
            for export in expired:  # each on its own: one that fails keeps no other
                try:
                    export.file.storage.delete(export.file.name)
                    with school_scope(school.pk):
                        Export.objects.filter(pk=export.pk).update(file="")
                except Exception as error:
                    # Its type alone: the message may name the file.
                    logger.error("export %s not deleted: %s", export.pk, type(error).__name__)
                    failed += 1
        late = (timezone.now() - STALE).timestamp()
        for folder in Path(tempfile.gettempdir()).glob(f"{FOLDER}*"):
            try:
                with suppress(FileNotFoundError):  # its build has just ended
                    if folder.lstat().st_mtime < late:
                        shutil.rmtree(folder)
            except OSError as error:
                logger.error("a temporary folder is not deleted: %s", type(error).__name__)
                failed += 1
        if failed:
            raise CommandError(f"{failed} files or folders were not deleted (see the log).")
