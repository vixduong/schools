"""Queues the turn of a paid send that has none left (docs/slices/5-slice-3.md)."""

import logging

from django.core.management.base import BaseCommand, CommandError
from django_tasks.base import TaskResultStatus
from django_tasks_db.models import DBTaskResult

from channels.models import ChannelSend
from channels.tasks import send_messages
from tenancy.models import School
from tenancy.rls import school_scope

logger = logging.getLogger(__name__)


class Command(BaseCommand):
    help = (
        "Queue send_messages again for every paid send, in every School, that is not done and has "
        "no turn waiting: a worker died before it had queued the next one, and the send holds its "
        "part of the monthly limit. Safe to repeat, as a message is handed over once; the deploy "
        "runs it every five minutes, as the app role."
    )

    def handle(self, *args, **options):
        failed = 0
        turns = DBTaskResult.objects.filter(
            task_path=send_messages.module_path, status=TaskResultStatus.READY
        )
        for school in School.objects.order_by("pk"):
            with school_scope(school.pk):
                sends = ChannelSend.objects.filter(
                    status__in=[ChannelSend.Status.QUEUED, ChannelSend.Status.SENDING]
                )
                not_done = list(sends.order_by("pk").values_list("pk", flat=True))
            for send in not_done:  # each on its own: one that fails keeps no other from going on
                try:
                    with school_scope(school.pk):
                        if not turns.filter(args_kwargs__kwargs__send_id=send).exists():
                            send_messages.enqueue(school_id=school.pk, send_id=send)
                except Exception as error:
                    # Its type alone: the message of a database error quotes the row.
                    logger.error("send %s not resumed: %s", send, type(error).__name__)
                    failed += 1
        if failed:
            raise CommandError(f"{failed} sends were not resumed (see the log).")
