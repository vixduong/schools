"""The notices' world with phone numbers, consents and two priced channels. Of the Guardians a
whole-School notice reaches, An's and Chi's agreed and have a number; Binh's has a number and never
agreed; Chi's other one (the homeroom teacher) agreed and has none. All runs as the app role."""

# The notice fixtures are imported by name, so this conftest offers them too.
# ruff: noqa: F401, F811

from contextlib import contextmanager
from datetime import timedelta

import pytest
from django.db import connection
from django.utils import timezone

from accounts.models import Account
from channels.models import ChannelConsent, ChannelSend, ChannelSetting, Message
from channels.tests.fake_provider import FakeProvider
from notices.models import Notice
from notices.services import create_notice
from notices.tests.conftest import world
from tenancy.rls import school_scope
from testing import owner_role

PHONES = {
    "g_an": "0912000101",
    "g_chi": "0912000102",
    "g_binh": "0912000103",
    "g_an_ended": "0912000104",
    "g_inactive": "0912000105",
    "s_an": "0912000106",
}
AGREED = ("g_an", "g_chi", "hr_7a")
PRICE = {"zalo": 200, "sms": 300}


FAKE = "channels.tests.fake_provider.FakeProvider"


@pytest.fixture
def quick_passwords(settings):
    """`world` makes twenty Accounts."""
    settings.PASSWORD_HASHERS = ["django.contrib.auth.hashers.MD5PasswordHasher"]


@pytest.fixture
def paid(quick_passwords, world):
    """`world` with both channels on, a limit of 1000 đồng each, and the notices of the homeroom
    teacher of 7A (reaches g_an and g_chi) and of the School."""
    school, m = world["school"], world["m"]
    for name, phone in PHONES.items():
        Account.objects.filter(pk=m[name].account_id).update(phone=phone)
    with school_scope(school.pk):
        for channel, price in PRICE.items():
            ChannelSetting.objects.create(
                school=school,
                channel=channel,
                enabled=True,
                price=price,
                monthly_limit=1000,
                template_id=f"template-{channel}",
                sender_name="TRUONG A",
            )
            for name in AGREED:
                ChannelConsent.objects.create(
                    school=school, membership=m[name], channel=channel, given=True
                )
        said = {"title": "Bí mật tiêu đề", "body": "Bí mật nội dung"}
        homeroom = {"audience": "homeroom_guardians", "school_class": world["7A"], **said}
        notices = {
            "7A": create_notice(school=school, sender=m["hr_7a"], **homeroom),
            "7A again": create_notice(school=school, sender=m["hr_7a"], **homeroom),
            "school": create_notice(school=school, sender=m["admin"], audience="school", **said),
            "class": create_notice(
                school=school,
                sender=m["t_math"],
                audience="class",
                school_class=world["7A"],
                **said,
            ),
        }
    return {**world, "notices": notices}


@pytest.fixture(autouse=True)
def _as_app_role(paid, as_app_role):
    pass


@pytest.fixture
def scope(paid):
    return lambda: school_scope(paid["school"].pk)


@pytest.fixture
def change_setting(paid):
    """As the operator's command: the owner role."""

    def change(channel="zalo", **fields):
        with owner_role(), school_scope(paid["school"].pk):
            ChannelSetting.objects.filter(channel=channel).update(**fields)

    return change


@pytest.fixture
def make_send(paid):
    """A send and its messages written straight to the tables, inside a School scope."""

    def make(notice="7A", channel="zalo", to=("g_an", "g_chi"), parts=1, **fields):
        cost = PRICE[channel] * parts
        send = ChannelSend.objects.create(
            school=paid["school"],
            notice=paid["notices"][notice],
            channel=channel,
            asked_by=paid["m"]["hr_7a"],
            recipients=len(to),
            estimated_cost=cost * len(to),
        )
        Message.objects.bulk_create(
            Message(
                school=paid["school"],
                send=send,
                membership=paid["m"][name],
                **{"parts": parts, "cost": cost, **fields},
            )
            for name in to
        )
        return send

    return make


@contextmanager
def without_triggers(school):
    """The owner writes a message's history, which the rules refuse."""
    with owner_role(), school_scope(school.pk), connection.cursor() as cursor:
        cursor.execute("ALTER TABLE channels_message DISABLE TRIGGER USER")
        yield
        cursor.execute("ALTER TABLE channels_message ENABLE TRIGGER USER")


@pytest.fixture
def provider(settings, monkeypatch):
    """The tests' provider, configured for both channels and as new."""
    settings.CHANNEL_PROVIDERS = {"zalo": FAKE, "sms": FAKE}
    monkeypatch.setattr(FakeProvider, "sent", [])
    monkeypatch.setattr(FakeProvider, "asked", [])
    monkeypatch.setattr(FakeProvider, "answer", staticmethod(FakeProvider.answer))
    monkeypatch.setattr(FakeProvider, "becomes", staticmethod(FakeProvider.becomes))
    return FakeProvider


@pytest.fixture
def clock(monkeypatch):
    """`clock(21)`: from now on it is 21:00 of today at the School, for Python. 10:00 at first."""
    today = timezone.localtime().replace(hour=0, minute=0, second=0, microsecond=0)

    def set_to(hour, minute=0, days=0):
        now = today + timedelta(days=days, hours=hour, minutes=minute)
        monkeypatch.setattr(timezone, "now", lambda: now)
        return now

    set_to(10)
    return set_to
