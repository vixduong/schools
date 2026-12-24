"""Ends the attempts nobody handed in and nobody read since (docs/slices/3-slice-3.md)."""

import logging

from django.core.management.base import BaseCommand, CommandError

from online_tests.attempts import end, overdue
from online_tests.models import Attempt
from tenancy.models import School
from tenancy.rls import school_scope

logger = logging.getLogger(__name__)


class Command(BaseCommand):
    help = (
        "End and mark every attempt at an online test whose time is over, in every School. Safe to "
        "repeat; the deploy runs it every five minutes, as the app role."
    )

    def handle(self, *args, **options):
        failed = 0
        for school in School.objects.order_by("pk"):
            with school_scope(school.pk):
                late = list(overdue(Attempt.objects.all()).values_list("pk", flat=True))
            for attempt in late:  # each on its own: one that fails keeps no other from ending
                try:
                    with school_scope(school.pk):
                        end([attempt], Attempt.SubmittedBy.TIME)
                except Exception as error:
                    # Its type alone: the message of a database error quotes the row.
                    logger.error("attempt %s not ended: %s", attempt, type(error).__name__)
                    failed += 1
        if failed:
            raise CommandError(f"{failed} attempts were not ended (see the log).")
