import uuid

from django.db import models
from django.db.models import Q
from django.db.models.functions import Now

from schools.models import TenantModel

UNKNOWN = "unknown"  # `Message.error_code`: the provider's answer never came
TRY_LATER = "try_later"  # and: queued again, the provider did not take it
CHANNEL_OFF = "channel_off"  # and: skipped, the channel was turned off


class Channel(models.TextChoices):
    ZALO = "zalo"
    SMS = "sms"


class ChannelSetting(TenantModel):
    """One Paid channel of a School. The operator's command `set_channel` makes the row and sets
    the price, the template and the sender's name (the app role has no grant for them); the
    principal board turns the channel on and sets the monthly limit. The provider's secrets are in
    the environment, never here."""

    channel = models.CharField(max_length=10, choices=Channel)
    enabled = models.BooleanField(default=False)
    price = models.PositiveIntegerField()  # đồng per message, for SMS per part
    monthly_limit = models.PositiveIntegerField(default=0)  # đồng
    template_id = models.CharField(max_length=100)
    sender_name = models.CharField(max_length=50, blank=True, default="")

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="channelsetting_school_id_key"),
            models.UniqueConstraint(
                fields=["school", "channel"], name="channelsetting_one_per_channel"
            ),
            models.CheckConstraint(
                condition=Q(channel__in=["zalo", "sms"]), name="channelsetting_channel_is_known"
            ),
            # Never 0: a message that costs nothing would pass any limit.
            models.CheckConstraint(
                condition=Q(price__gte=1, price__lte=10_000), name="channelsetting_price_1_to_10000"
            ),
        ]

    def __str__(self):
        return f"{self.channel} of {self.school_id}"


class ChannelSend(TenantModel):
    """A Notice also sent on one Paid channel, once: only a send the limit refused, which sent
    nothing, may be asked again. Its messages are written and paid for against the limit in the
    same transaction, all or none. Only `status` changes, forward (trigger
    `channelsend_lifecycle`)."""

    class Status(models.TextChoices):
        QUEUED = "queued"
        SENDING = "sending"
        DONE = "done"
        REFUSED_LIMIT = "refused_limit"

    notice = models.ForeignKey("notices.Notice", on_delete=models.PROTECT, db_constraint=False)
    channel = models.CharField(max_length=10, choices=Channel)
    asked_by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    recipients = models.PositiveIntegerField()
    estimated_cost = models.PositiveIntegerField()
    status = models.CharField(max_length=20, choices=Status, default=Status.QUEUED)
    created_at = models.DateTimeField(db_default=Now())

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="channelsend_school_id_key"),
            models.UniqueConstraint(
                fields=["school", "notice", "channel"],
                condition=~Q(status="refused_limit"),
                name="channelsend_once_per_notice",
            ),
            models.CheckConstraint(
                condition=Q(channel__in=["zalo", "sms"]), name="channelsend_channel_is_known"
            ),
            models.CheckConstraint(
                condition=Q(status__in=["queued", "sending", "done", "refused_limit"]),
                name="channelsend_status_is_known",
            ),
        ]
        indexes = [models.Index(fields=["school", "created_at"], name="channelsend_by_month")]

    def __str__(self):
        return f"{self.channel} send {self.pk} of notice {self.notice_id}"


class Message(TenantModel):
    """One Notice to one Guardian on one Paid channel, with its cost and result. `sending` is
    committed before the provider is called and is entered once (trigger `message_lifecycle`), so
    no message is paid for twice; only one the provider says it did not take is queued again, with
    the code `try_later`. `reference` is the provider's idempotency key. The cost is written with
    the message and later only falls to 0, when nothing is to be paid. An answer that never came is
    `failed` with the code `unknown` and keeps its cost. `error_code` is one of these two, the
    provider's code, or why a message was skipped. Not audited (it says to whom), and the phone
    number is not kept."""

    class Status(models.TextChoices):
        QUEUED = "queued"
        SENDING = "sending"
        SENT = "sent"
        DELIVERED = "delivered"
        FAILED = "failed"
        SKIPPED = "skipped"

    send = models.ForeignKey(ChannelSend, on_delete=models.PROTECT, db_constraint=False)
    membership = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    status = models.CharField(max_length=10, choices=Status, default=Status.QUEUED)
    parts = models.PositiveSmallIntegerField()
    cost = models.PositiveIntegerField()  # đồng
    reference = models.UUIDField(default=uuid.uuid4, unique=True, editable=False)
    provider = models.CharField(max_length=50, blank=True, default="")
    provider_ref = models.CharField(max_length=200, blank=True, default="")
    error_code = models.CharField(max_length=40, blank=True, default="")
    # Both set by the trigger: when it was handed over, and when its result last changed.
    claimed_at = models.DateTimeField(null=True, blank=True)
    result_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="message_school_id_key"),
            models.UniqueConstraint(
                fields=["school", "send", "membership"], name="message_once_per_recipient"
            ),
            models.CheckConstraint(
                condition=Q(
                    status__in=["queued", "sending", "sent", "delivered", "failed", "skipped"]
                ),
                name="message_status_is_known",
            ),
            models.CheckConstraint(condition=Q(parts__gte=1), name="message_has_a_part"),
            models.CheckConstraint(
                condition=~Q(status="skipped") | Q(cost=0), name="message_skipped_costs_nothing"
            ),
            # A code, never a text, which could quote the number.
            models.CheckConstraint(
                condition=Q(error_code__regex=r"^[A-Za-z0-9_-]*$")
                & ~Q(error_code__regex=r"([0-9][^0-9]*){7}"),
                name="message_error_code_is_a_code",
            ),
        ]
        indexes = [
            models.Index(
                fields=["school"], condition=Q(status="queued"), name="message_still_queued"
            ),
            models.Index(fields=["school", "claimed_at"], name="message_claimed_at"),
        ]

    def __str__(self):
        return f"message {self.pk} of send {self.send_id}"


class ChannelConsent(TenantModel):
    """A Guardian's own yes or no to messages on a Paid channel; the latest row counts, and without
    one there is none. Append-only (INSERT and SELECT only), and a yes needs a Guardian link in
    force (trigger `channelconsent_by_a_guardian`)."""

    membership = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    channel = models.CharField(max_length=10, choices=Channel)
    given = models.BooleanField()
    at = models.DateTimeField(db_default=Now())

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="channelconsent_school_id_key"),
            models.CheckConstraint(
                condition=Q(channel__in=["zalo", "sms"]), name="channelconsent_channel_is_known"
            ),
        ]
        indexes = [
            models.Index(
                fields=["school", "channel", "membership", "id"], name="channelconsent_latest"
            )
        ]

    def __str__(self):
        return f"{self.membership_id} on {self.channel}: {self.given}"
