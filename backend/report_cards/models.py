import uuid

from django.db import models
from django.db.models import Func, Q
from django.db.models.expressions import RawSQL

from schools.models import TenantModel


class ReportCard(TenantModel):
    """One student's record for one school year at this School (GLOSSARY "Report card"): the frozen
    `snapshot` (`snapshot.py`), its hash and where the signing stands. One per student and year is
    not revoked. It is made in `signing_subjects`, from the last day of the year's last term on, of
    a student in the class that day, once every term is locked in the class whose results it
    holds, and it `replaces` the latest revoked card of the same student and year (trigger
    `reportcard_rules`). Afterwards only `status` changes (column grant, trigger
    `reportcard_frozen`), and only as the card's events say (`reportcard_lifecycle`); there is no
    DELETE. While it is not revoked those terms stay locked (`semesterlockstep_report_cards_open`),
    the student takes no new conduct exception (`conductexception_report_card_open`), their
    absences up to the day it was made do not change (`attendancemark_report_card_open`) and no
    term of its year moves (`term_report_cards_live`). The way to correct any of these is to revoke,
    correct and make again. The snapshot and its hash are hidden from the audit log: the School
    admin reads it and sees no student results."""

    class Status(models.TextChoices):
        SIGNING_SUBJECTS = "signing_subjects"
        SIGNING_HOMEROOM = "signing_homeroom"
        SIGNING_PRINCIPAL = "signing_principal"
        SIGNING_SCHOOL = "signing_school"
        ISSUED = "issued"
        REVOKED = "revoked"

    number = models.UUIDField(default=uuid.uuid4, unique=True, editable=False)
    student = models.ForeignKey("schools.Student", on_delete=models.PROTECT, db_constraint=False)
    school_year = models.ForeignKey(
        "schools.SchoolYear", on_delete=models.PROTECT, db_constraint=False
    )
    school_class = models.ForeignKey(
        "schools.SchoolClass", on_delete=models.PROTECT, db_constraint=False
    )
    snapshot = models.JSONField()
    snapshot_sha256 = models.CharField(max_length=64)
    status = models.CharField(max_length=20, choices=Status, default=Status.SIGNING_SUBJECTS)
    made_by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    made_at = models.DateTimeField(
        db_default=Func(function="now", output_field=models.DateTimeField())
    )
    replaces = models.ForeignKey(
        "self",
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        db_constraint=False,
        related_name="+",
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="reportcard_school_id_key"),
            models.UniqueConstraint(
                fields=["school", "student", "school_year"],
                condition=~Q(status="revoked"),
                name="reportcard_one_live_per_student_year",
            ),
            models.CheckConstraint(
                condition=Q(
                    status__in=[
                        "signing_subjects",
                        "signing_homeroom",
                        "signing_principal",
                        "signing_school",
                        "issued",
                        "revoked",
                    ]
                ),
                name="reportcard_status_is_known",
            ),
            models.CheckConstraint(
                condition=Q(snapshot_sha256__regex=r"^[0-9a-f]{64}$"),
                name="reportcard_sha256_is_hex",
            ),
        ]
        indexes = [models.Index(fields=["school", "school_class"], name="reportcard_class")]

    def __str__(self):
        return f"{self.number} ({self.status})"


def holding(klass, term):
    """The live cards that keep `term` of `klass` locked, by the unlock trigger's own query (SQL
    `reportcard_holding`, migration 0002)."""
    ids = RawSQL(
        "SELECT id FROM reportcard_holding(%s, %s, %s, %s)",
        [klass.school_id, klass.school_year_id, klass.pk, term.pk],
    )
    return ReportCard.objects.filter(pk__in=ids)


class CardEvent(TenantModel):
    """What happened to a report card, by whom and when: the School's log of the card (Circular
    70/2026 Art. 10.2 and 16.3). Append-only: INSERT and SELECT only. The database writes `made`
    with the card (trigger `reportcard_made`); `revoked` moves the card's status (trigger
    `cardevent_applies`); `issued` needs an issued card (`cardevent_card_is_issued`). The reason
    of a revocation, the purpose and the recipient of a copy are hidden from the audit log."""

    class Kind(models.TextChoices):
        MADE = "made"
        ISSUED = "issued"
        REVOKED = "revoked"
        VIEWED = "viewed"
        COPY_ISSUED = "copy_issued"

    card = models.ForeignKey(ReportCard, on_delete=models.PROTECT, db_constraint=False)
    kind = models.CharField(max_length=20, choices=Kind)
    by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    # now(), the transaction's start: `reportcard_lifecycle` looks for the event of the
    # transaction that changes the status.
    at = models.DateTimeField(db_default=Func(function="now", output_field=models.DateTimeField()))
    reason = models.CharField(max_length=500, blank=True, default="")
    purpose = models.CharField(max_length=200, blank=True, default="")
    recipient = models.CharField(max_length=200, blank=True, default="")

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="cardevent_school_id_key"),
            models.UniqueConstraint(
                fields=["school", "card", "kind"],
                condition=Q(kind__in=["made", "issued", "revoked"]),
                name="cardevent_once_per_card",
            ),
            models.CheckConstraint(
                condition=Q(kind__in=["made", "issued", "revoked", "viewed", "copy_issued"]),
                name="cardevent_kind_is_known",
            ),
            models.CheckConstraint(
                condition=(Q(kind="revoked") & ~Q(reason__regex=r"^\s*$"))
                | (~Q(kind="revoked") & Q(reason="")),
                name="cardevent_reason_when_needed",
            ),
            models.CheckConstraint(
                condition=(
                    Q(kind="copy_issued")
                    & ~Q(purpose__regex=r"^\s*$")
                    & ~Q(recipient__regex=r"^\s*$")
                )
                | (~Q(kind="copy_issued") & Q(purpose="", recipient="")),
                name="cardevent_copy_says_why_and_to_whom",
            ),
        ]
        indexes = [models.Index(fields=["school", "card", "id"], name="cardevent_card")]

    def __str__(self):
        return f"{self.card_id}: {self.kind}"
