"""Who gets a notice on a paid channel, what the message says and what it costs
(docs/slices/5-slice-3.md). The same questions are asked for the estimate, when the send is asked
for, and again for each message as it goes out."""

import math
import unicodedata
from dataclasses import dataclass
from datetime import datetime, time, timedelta

from django.conf import settings
from django.db import connection
from django.db.models import Q
from django.utils import timezone

from accounts.models import Membership
from notices.models import NoticeRecipient
from schools.models import Enrollment, GuardianLink

from .models import Channel, ChannelConsent

SENDS_FROM, SENDS_UNTIL = time(7), time(21)  # the School's time (docs/phase-5.md, A5)

# The approved template at the provider says this, and nothing of the notice itself.
TEXT = "{school}: {student} có thông báo mới từ nhà trường. Xem tại {url}"


def opens_at(now: datetime) -> datetime:
    """`now` by day, else the next morning's seven o'clock."""
    local = timezone.localtime(now)
    morning = datetime.combine(local.date(), SENDS_FROM, local.tzinfo)
    if local.time() >= SENDS_UNTIL:
        return morning + timedelta(days=1)
    return max(local, morning)


def guardians(notice, **only) -> dict[int, tuple[str, str | None]]:
    """The notice's recipients who are today the Guardian of a student of its audience: Membership
    id -> (the student's full name, the Guardian's number). Of several students the first added."""
    today = timezone.localdate()
    enrolled = Enrollment.objects.in_force(today)
    if notice.school_class_id:
        enrolled = enrolled.filter(school_class=notice.school_class_id)
    links = GuardianLink.objects.filter(
        Q(valid_to__isnull=True) | Q(valid_to__gte=today),
        valid_from__lte=today,
        membership__status=Membership.Status.ACTIVE,
        membership__in=NoticeRecipient.objects.filter(notice=notice).values("membership"),
        student__in=enrolled.values("student"),
        **only,
    ).order_by("-student_id")
    return {
        member: (student, phone)
        for member, student, phone in links.values_list(
            "membership_id", "student__full_name", "membership__account__phone"
        )
    }


def agreed(members) -> set[tuple[str, int]]:
    """(channel, Membership id) of those whose latest word on the channel is yes."""
    latest = (
        ChannelConsent.objects.filter(membership__in=members)
        .order_by("channel", "membership_id", "-id")
        .distinct("channel", "membership_id")
    )
    return {(c.channel, c.membership_id) for c in latest if c.given}


def template_params(school, student_name: str) -> dict[str, str]:
    scheme = "https" if settings.SECURE_COOKIES else "http"
    return {
        "school": unicodedata.normalize("NFC", school.name),
        # The given name. A blank one must not stop the messages after it.
        "student": (unicodedata.normalize("NFC", student_name).split() or [""])[-1],
        "url": f"{scheme}://{school.subdomain}.{settings.BASE_DOMAIN}",
    }


def parts(channel: str, params: dict[str, str]) -> int:
    """How many times the price a message costs: an SMS with Vietnamese letters is in UCS-2, 70 to
    a single one and 67 to each part of a longer one."""
    if channel != Channel.SMS:
        return 1
    units = len(TEXT.format(**params).encode("utf-16-le")) // 2
    return 1 if units <= 70 else math.ceil(units / 67)


@dataclass(frozen=True)
class Estimate:
    parts: dict[int, int]  # Membership id -> parts, of those who will get it
    without_number: int
    not_agreed: int  # they have a number

    def cost(self, price: int) -> int:
        return price * sum(self.parts.values())


def estimates(notice) -> dict[str, Estimate]:
    """Per channel."""
    found = guardians(notice)
    numbered = {member: student for member, (student, phone) in found.items() if phone}
    yes = agreed(numbered)
    params = {member: template_params(notice.school, name) for member, name in numbered.items()}
    return {
        channel: Estimate(
            parts={m: parts(channel, params[m]) for m in sorted(numbered) if (channel, m) in yes},
            without_number=len(found) - len(numbered),
            not_agreed=sum((channel, m) not in yes for m in numbered),
        )
        for channel in Channel.values
    }


def used(school, channel: str) -> int:
    """Đồng of this month's limit (`channel_used`, migration 0002)."""
    with connection.cursor() as cursor:
        cursor.execute("SELECT channel_used(%s, %s)", [school.pk, channel])
        return cursor.fetchone()[0]


def reserve(school, channel: str, amount: int) -> bool:
    """Is there room for `amount`? The channel's row stays locked until the transaction ends
    (`channel_reserve`), so the messages written in it are counted by whoever asks next."""
    with connection.cursor() as cursor:
        cursor.execute("SELECT channel_reserve(%s, %s, %s)", [school.pk, channel, amount])
        return cursor.fetchone()[0]
