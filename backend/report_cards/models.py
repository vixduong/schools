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
    `reportcard_rules`); its snapshot has the form of its class (`reportcard_class_is_secondary`,
    2-slice-4.md). Afterwards only `status` changes (column grant, trigger
    `reportcard_frozen`), and only as its signatures and its revocation say
    (`reportcard_lifecycle`); there is no DELETE. While it is not revoked those terms stay locked
    (`semesterlockstep_report_cards_open`), the student takes no new conduct exception
    (`conductexception_report_card_open`) and no new Primary award
    (`primaryaward_report_card_open`), their absences up to the day it was made do not change
    (`attendancemark_report_card_open`) and no term of its year moves
    (`term_report_cards_live`). The way to correct any of these is to revoke, correct and make
    again. The snapshot and its hash are hidden from the audit log: the School admin reads it and
    sees no student results."""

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
    with the card (trigger `reportcard_made`) and `issued` with its last signature
    (`cardsignature_applies`; only an issued card has one, `cardevent_card_is_issued`); `revoked`
    moves the card's status (trigger `cardevent_applies`). The reason
    of a revocation, the purpose and the recipient of a copy are hidden from the audit log."""

    class Kind(models.TextChoices):
        MADE = "made"
        ISSUED = "issued"
        REVOKED = "revoked"
        VIEWED = "viewed"
        COPY_ISSUED = "copy_issued"
        DOWNLOADED = "downloaded"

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
    # Which file a `downloaded` event is of; `zip`: a transfer package, both files at once. A
    # database default: the triggers of 0001 and 0003 insert events without it.
    file_kind = models.CharField(max_length=3, blank=True, default="", db_default="")

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="cardevent_school_id_key"),
            models.UniqueConstraint(
                fields=["school", "card", "kind"],
                condition=Q(kind__in=["made", "issued", "revoked"]),
                name="cardevent_once_per_card",
            ),
            models.CheckConstraint(
                condition=Q(
                    kind__in=["made", "issued", "revoked", "viewed", "copy_issued", "downloaded"]
                ),
                name="cardevent_kind_is_known",
            ),
            models.CheckConstraint(
                condition=Q(kind="downloaded", file_kind__in=["xml", "pdf", "zip"])
                | (~Q(kind="downloaded") & Q(file_kind="")),
                name="cardevent_file_when_downloaded",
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


class SignatureStep(models.TextChoices):
    """The stages of signing a card, in order (GLOSSARY "Signature step")."""

    SUBJECT = "subject"
    HOMEROOM = "homeroom"
    PRINCIPAL = "principal"
    SCHOOL = "school"


def _step_is_known(name):
    return models.CheckConstraint(
        condition=Q(step__in=["subject", "homeroom", "principal", "school"]), name=name
    )


def _subject_when_needed(name):
    return models.CheckConstraint(
        condition=Q(step="subject", subject__isnull=False)
        | (~Q(step="subject") & Q(subject__isnull=True)),
        name=name,
    )


class SignerCredential(TenantModel):
    """The account name of a member at the signing provider, or the School's organisational one
    (`membership` null). Never a password, PIN or key: the person confirms at the provider. An
    account is one signer's, so the School's is never a person's
    (`signercredential_one_signer_per_account`). Who may write which is the API's rule: their own,
    or `report_card.sign_principal` for the School's. `credential_id` is hidden from the audit
    log."""

    membership = models.ForeignKey(
        "accounts.Membership", null=True, blank=True, on_delete=models.PROTECT, db_constraint=False
    )
    provider = models.CharField(max_length=50)
    credential_id = models.CharField(max_length=200)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="signercredential_school_id_key"),
            models.UniqueConstraint(
                fields=["school", "membership"],
                nulls_distinct=False,
                name="signercredential_one_per_signer",
            ),
            models.UniqueConstraint(
                fields=["school", "provider", "credential_id"],
                name="signercredential_one_signer_per_account",
            ),
            models.CheckConstraint(
                condition=~Q(credential_id__regex=r"^\s*$"), name="signercredential_not_blank"
            ),
        ]

    def __str__(self):
        return f"{self.provider} ({self.membership_id or 'school'})"


class SigningRequest(TenantModel):
    """One person's request to sign one step of many cards of a class: they confirm once, on the
    phone, for all of them. Made `waiting` by someone who may sign that step today (trigger
    `signingrequest_rules`); the polling task sends it, which sets `provider_ref` once, and it
    leaves `waiting` once, to `signed` only with a signature on every card and to anything else only
    without one (`signingrequest_lifecycle`). `payload_format` says what its hashes are of
    (`signing.signed_payload`). `provider_ref` is hidden from the audit log."""

    class Status(models.TextChoices):
        WAITING = "waiting"
        SIGNED = "signed"
        REFUSED = "refused"
        EXPIRED = "expired"
        FAILED = "failed"

    step = models.CharField(max_length=20, choices=SignatureStep)
    subject = models.ForeignKey(
        "schools.Subject", null=True, blank=True, on_delete=models.PROTECT, db_constraint=False
    )
    school_class = models.ForeignKey(
        "schools.SchoolClass", on_delete=models.PROTECT, db_constraint=False
    )
    school_year = models.ForeignKey(
        "schools.SchoolYear", on_delete=models.PROTECT, db_constraint=False
    )
    member = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    provider = models.CharField(max_length=50)
    provider_ref = models.CharField(max_length=200, blank=True, default="")
    payload_format = models.CharField(max_length=30)
    status = models.CharField(max_length=20, choices=Status, default=Status.WAITING)
    created_at = models.DateTimeField(
        db_default=Func(function="now", output_field=models.DateTimeField())
    )
    finished_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="signingrequest_school_id_key"),
            _step_is_known("signingrequest_step_is_known"),
            _subject_when_needed("signingrequest_subject_when_needed"),
            models.CheckConstraint(
                condition=Q(status="waiting", finished_at__isnull=True)
                | Q(
                    status__in=["signed", "refused", "expired", "failed"],
                    finished_at__isnull=False,
                ),
                name="signingrequest_finished_when_not_waiting",
            ),
        ]
        indexes = [
            models.Index(
                fields=["school", "school_class"],
                condition=Q(status="waiting"),
                name="signingrequest_waiting",
            )
        ]

    def __str__(self):
        return f"{self.step} of class {self.school_class_id} ({self.status})"


class SigningRequestCard(TenantModel):
    """A card of a signing request and the hash sent for it. Insert only, before the request is
    sent, of a card of the class in the request's step; a card x step x subject is in at most one
    waiting request (trigger `signingrequestcard_rules`)."""

    request = models.ForeignKey(SigningRequest, on_delete=models.PROTECT, db_constraint=False)
    card = models.ForeignKey(ReportCard, on_delete=models.PROTECT, db_constraint=False)
    payload_sha256 = models.CharField(max_length=64)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["school", "id"], name="signingrequestcard_school_id_key"
            ),
            models.UniqueConstraint(
                fields=["school", "request", "card"], name="signingrequestcard_once_per_request"
            ),
            models.CheckConstraint(
                condition=Q(payload_sha256__regex=r"^[0-9a-f]{64}$"),
                name="signingrequestcard_sha256_is_hex",
            ),
        ]
        indexes = [models.Index(fields=["school", "card"], name="signingrequestcard_card")]

    def __str__(self):
        return f"card {self.card_id} in request {self.request_id}"


class CardSignature(TenantModel):
    """A signature the provider returned for a card. Append-only: INSERT and SELECT only. It is of
    a waiting request that was sent, with its member, step, subject, provider, payload format and
    the card's hash, on a card in that step, by someone who may sign it today (trigger
    `cardsignature_rules`, which also sets `signed_at`: when it was recorded). The last missing one
    of a step moves the card's status, and the School's writes the `issued` event
    (`cardsignature_applies`). `signer_name` is the signer's account name when it was recorded,
    whatever the insert said (`cardsignature_signer_name`); the audit log has it, as it has other
    names. `value`, `certificate` and the hash are hidden from the audit log."""

    card = models.ForeignKey(ReportCard, on_delete=models.PROTECT, db_constraint=False)
    step = models.CharField(max_length=20, choices=SignatureStep)
    subject = models.ForeignKey(
        "schools.Subject", null=True, blank=True, on_delete=models.PROTECT, db_constraint=False
    )
    signer = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    signer_name = models.CharField(max_length=200, blank=True, default="", db_default="")
    request = models.ForeignKey(SigningRequest, on_delete=models.PROTECT, db_constraint=False)
    payload_sha256 = models.CharField(max_length=64)
    payload_format = models.CharField(max_length=30)
    value = models.TextField()
    certificate = models.TextField()
    provider = models.CharField(max_length=50)
    signed_at = models.DateTimeField(
        db_default=Func(function="now", output_field=models.DateTimeField())
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="cardsignature_school_id_key"),
            models.UniqueConstraint(
                fields=["school", "card", "step", "subject"],
                nulls_distinct=False,
                name="cardsignature_once_per_step",
            ),
            _step_is_known("cardsignature_step_is_known"),
            _subject_when_needed("cardsignature_subject_when_needed"),
            models.CheckConstraint(
                condition=~Q(value__regex=r"^\s*$") & ~Q(certificate__regex=r"^\s*$"),
                name="cardsignature_not_blank",
            ),
        ]

    def __str__(self):
        return f"{self.step} signature of card {self.card_id}"


class FileKind(models.TextChoices):
    XML = "xml"
    PDF = "pdf"


def file_path(instance, filename):
    return f"{instance.school_id}/report-cards/{filename}"


class CardFile(TenantModel):
    """A file of an issued card, built from its snapshot and signatures (`tasks.py`): a file in
    the storage backend, never served by URL, and its hash. One per card and kind, kept and
    readable when the card is revoked later. Append-only: INSERT and SELECT only; a file is added
    only to an issued card (trigger `cardfile_card_issued`). The path and the hash are hidden from
    the audit log."""

    card = models.ForeignKey(ReportCard, on_delete=models.PROTECT, db_constraint=False)
    kind = models.CharField(max_length=3, choices=FileKind)
    file = models.FileField(upload_to=file_path, max_length=255)
    sha256 = models.CharField(max_length=64)
    built_at = models.DateTimeField(
        db_default=Func(function="now", output_field=models.DateTimeField())
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="cardfile_school_id_key"),
            models.UniqueConstraint(
                fields=["school", "card", "kind"], name="cardfile_once_per_card_and_kind"
            ),
            models.CheckConstraint(
                condition=Q(kind__in=["xml", "pdf"]), name="cardfile_kind_is_known"
            ),
            models.CheckConstraint(
                condition=Q(sha256__regex=r"^[0-9a-f]{64}$"), name="cardfile_sha256_is_hex"
            ),
        ]

    def __str__(self):
        return f"{self.kind} of card {self.card_id}"


class TransferConsent(TenantModel):
    """A Guardian's agreement, or the student's own from the day they turn 18, that the School
    hands the student's report cards to one named School (Circular 70/2026 Art. 13 and 15). Given
    by a Guardian linked that day or by the student (trigger `transferconsent_giver_may`), and
    withdrawn once, by the only change there is (column grant, trigger
    `transferconsent_withdrawn_once`). One in force per student and School name. The School's name
    is hidden from the audit log: it says where a child goes."""

    class GivenAs(models.TextChoices):
        GUARDIAN = "guardian"
        SELF = "self"

    student = models.ForeignKey("schools.Student", on_delete=models.PROTECT, db_constraint=False)
    to_school = models.CharField(max_length=200)  # as `CardEvent.recipient`
    given_by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    given_as = models.CharField(max_length=10, choices=GivenAs)
    given_at = models.DateTimeField(
        db_default=Func(function="now", output_field=models.DateTimeField())
    )
    withdrawn_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="transferconsent_school_id_key"),
            models.UniqueConstraint(
                fields=["school", "student", "to_school"],
                condition=Q(withdrawn_at__isnull=True),
                name="transferconsent_one_in_force",
            ),
            models.CheckConstraint(
                condition=~Q(to_school__regex=r"^\s*$"), name="transferconsent_to_school_not_blank"
            ),
            models.CheckConstraint(
                condition=Q(given_as__in=["guardian", "self"]),
                name="transferconsent_given_as_is_known",
            ),
        ]

    def __str__(self):
        return f"consent {self.pk} of student {self.student_id}"


def package_path(instance, filename):
    return f"{instance.school_id}/transfer-packages/{filename}"


class TransferPackage(TenantModel):
    """The XML and the PDF of an issued card in one ZIP, made to be handed to the School its
    consent names: a file in the storage backend, never served by URL, and its hash. Append-only:
    INSERT and SELECT only. Made only while the consent, for the card's student, is in force and its
    giver may still give it, and the card is issued (trigger `transferpackage_consented`). The path
    and the hash are hidden from the audit log."""

    card = models.ForeignKey(ReportCard, on_delete=models.PROTECT, db_constraint=False)
    consent = models.ForeignKey(TransferConsent, on_delete=models.PROTECT, db_constraint=False)
    file = models.FileField(upload_to=package_path, max_length=255)
    sha256 = models.CharField(max_length=64)
    issued_by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    issued_at = models.DateTimeField(
        db_default=Func(function="now", output_field=models.DateTimeField())
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="transferpackage_school_id_key"),
            models.CheckConstraint(
                condition=Q(sha256__regex=r"^[0-9a-f]{64}$"), name="transferpackage_sha256_is_hex"
            ),
        ]
        indexes = [models.Index(fields=["school", "consent"], name="transferpackage_consent")]

    def __str__(self):
        return f"package {self.pk} of card {self.card_id}"
