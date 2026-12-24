"""What the class's screens show beside a child's name (docs/slices/6-slice-3.md). In a module of
its own: the views of the class's day read it, and those of the health record build on them."""

from django.utils import timezone

from audit import log as audit
from audit.models import AuditEvent
from permissions.actor import Actor
from permissions.engine import visible_students

from .models import HealthCondition

VIEWED = "child_health.view_marks"


def health_marks(request, klass, students):
    """{child id: their conditions in force now, whatever the sheet's day, those only proposed too}.
    None for a child whose health the member does not read, as one who has left the class: that is
    not "no allergy". Logged once per member, class and day."""
    readable = visible_students(Actor.of(request), "child_health.view").filter(pk__in=students)
    # Read once: a class change between two readings would show an allergic child without a mark.
    readable = list(readable.values_list("pk", flat=True))
    marks = dict.fromkeys(students) | {pk: [] for pk in readable}
    rows = HealthCondition.objects.filter(student__in=readable, ended_on=None)
    for row in rows.order_by("kind", "id"):
        marks[row.student_id].append(row)
    if any(marks.values()):
        seen = AuditEvent.objects.filter(
            action=VIEWED,
            target_table=klass._meta.db_table,
            target_id=klass.pk,
            actor_membership=request.membership,
            at__date=timezone.localdate(),
        )
        if not seen.exists():
            audit.record(VIEWED, klass)
    return marks
