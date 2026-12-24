"""Activities on top of the portal world (`p` in portal's conftest): An and Bao are in 7A since the
year began, Eve since three days ago, Dung left it three days ago, Binh is in 7B and Chi in 3A.
`g` is the Guardian of An and Binh, `other` of Bao, `s_an` signs in as An, alice is the homeroom
teacher of 7A and t1 teaches there. Everything runs as the app role."""

# The fixtures are imported by name, so this conftest offers them too.
# ruff: noqa: F401, F811

from datetime import time

import pytest

from accounts.models import Membership
from activities.models import Activity, ActivityConsent, ActivitySession, Registration
from grades.tests.conftest import (
    BOARD,
    DAY,
    HOMEROOM,
    TODAY,
    _as_app_role,
    behind,
    board_member,
    call,
    client_of,
    lock_wait,
    profile_versions,
    refused,
    second_conn,
    staff,
    w,
)
from portal.tests.conftest import link, p, portal
from tenancy.rls import school_scope
from testing import A

CONSENT = "Tôi đồng ý cho con tham gia và tự đưa đón."


@pytest.fixture
def make_activity(schools, p):
    """`make_activity(capacity=1)`: an open activity of the whole School that needs no consent, with
    one session in ten days, straight in the database; `consent=True`: it asks for one."""

    def make(status="open", consent=False, session_on=TODAY + 10 * DAY, **fields):
        a = schools[0]
        with school_scope(a.pk):
            activity = Activity.objects.create(
                school=a,
                made_by=p["t1"],
                **{
                    "school_year": p["year"],
                    "title": "Hội trại xuân",
                    "description": "BI-MAT mô tả",
                    "place": "Sân trường",
                    "needs_consent": consent,
                    "consent_text": CONSENT if consent else "",
                    "registers_until": TODAY + 7 * DAY,
                    "lead": p["t1"],
                    **fields,
                },
            )
            ActivitySession.objects.create(
                school=a, activity=activity, on=session_on, starts_at=time(8), ends_at=time(11)
            )
            path = {"draft": (), "open": ("open",), "closed": ("open", "closed")}
            for step in path.get(status, ("open",)):
                move(activity, step)
            if status == "cancelled":
                move(activity, "cancelled")
        return activity

    return make


def move(activity, status):
    """Straight in the database (call inside a `school_scope`)."""
    reason = {"cancel_reason": "Trời mưa"} if status == "cancelled" else {}
    Activity.objects.filter(pk=activity.pk).update(status=status, **reason)


@pytest.fixture
def change(schools):
    """`change(activity, registers_until=...)`: an update straight in the database."""

    def update(activity, **fields):
        with school_scope(schools[0].pk):
            Activity.objects.filter(pk=activity.pk).update(**fields)

    return update


@pytest.fixture
def raw_ask(schools, p):
    """`raw_ask(activity, "an", "waiting")`: a registration written straight into the database (call
    inside a `school_scope`, as `refused` does)."""

    def insert(activity, student, status="waiting", **fields):
        return Registration.objects.create(
            school=schools[0],
            activity=activity,
            student=p[student],
            status=status,
            **{"asked_by": p["g"], **fields},
        )

    return insert


@pytest.fixture
def raw_consent(schools, p):
    """`raw_consent(registration, "g", False)`: as `raw_ask`."""

    def insert(registration, guardian="g", given=True, **fields):
        return ActivityConsent.objects.create(
            school=schools[0],
            registration=registration,
            guardian=p[guardian],
            given=given,
            **fields,
        )

    return insert


@pytest.fixture
def ask(schools, raw_ask):
    """`ask(activity, "an", "bao")`: they ask one after another; the registrations."""

    def make(activity, *students, status="waiting"):
        found = []
        for student in students:
            with school_scope(schools[0].pk):
                found.append(raw_ask(activity, student, status))
        return found

    return make


@pytest.fixture
def agree(schools, raw_consent):
    """`agree(registration, "g", given=False)`"""

    def make(registration, guardian="g", given=True):
        with school_scope(schools[0].pk):
            return raw_consent(registration, guardian, given)

    return make


@pytest.fixture
def turn(schools):
    """`turn(registration, "withdrawn")`: a move straight in the database."""

    def update(registration, status, **fields):
        with school_scope(schools[0].pk):
            Registration.objects.filter(pk=registration.pk).update(status=status, **fields)

    return update


@pytest.fixture
def states(schools):
    """`states(activity)`: {student name: status}."""

    def read(activity):
        with school_scope(schools[0].pk):
            rows = Registration.objects.filter(activity=activity)
            return dict(rows.values_list("student__full_name", "status"))

    return read


@pytest.fixture
def alice_member(schools, p):
    with school_scope(schools[0].pk):
        return Membership.objects.get(account__email=HOMEROOM)


@pytest.fixture
def portal_post():
    """`portal_post(client, "children/1/activities/2/register/", {...})`"""
    return lambda client, path, body=None: client.post(
        f"/api/portal/{path}", body or {}, content_type="application/json", HTTP_HOST=A
    )
