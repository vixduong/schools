from django.db import models
from django.db.models import Q
from django.utils import timezone

from schools.models import TenantModel


class DayAttendance(TenantModel):
    """A Preschool child's attendance of one day: one mark per child and day, whatever the class.
    The app role corrects a mark, or moves it to the class the child was in that day after all (a
    backdated class change), and never deletes one. The trigger `dayattendance_rules` holds the
    rest: a Preschool class the child is in that day, a day of its School year that has come, at
    most 7 days ago (the School's day). Every correction is audited (all in the migration)."""

    class Status(models.TextChoices):
        PRESENT = "present"
        ABSENT_EXCUSED = "absent_excused"
        ABSENT_UNEXCUSED = "absent_unexcused"

    student = models.ForeignKey("schools.Student", on_delete=models.PROTECT, db_constraint=False)
    school_class = models.ForeignKey(
        "schools.SchoolClass", on_delete=models.PROTECT, db_constraint=False
    )
    on = models.DateField()
    status = models.CharField(max_length=20, choices=Status)
    arrived_at = models.TimeField(null=True)
    by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    at = models.DateTimeField(default=timezone.now)  # of the last change: what a save expects

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["school", "student", "on"], name="dayattendance_once_per_student_day"
            ),
            models.UniqueConstraint(fields=["school", "id"], name="dayattendance_school_id_key"),
            models.CheckConstraint(
                condition=Q(status__in=["present", "absent_excused", "absent_unexcused"]),
                name="dayattendance_status_is_known",
            ),
            models.CheckConstraint(
                condition=Q(arrived_at__isnull=True) | Q(status="present"),
                name="dayattendance_arrives_when_present",
            ),
        ]
        indexes = [
            models.Index(fields=["school", "school_class", "on"], name="dayattendance_class_day")
        ]

    def __str__(self):
        return f"{self.student_id} {self.on} {self.status}"
