"""Activities on top of the portal world (`p` in portal's conftest): An and Bao are in 7A since the
year began, Eve since three days ago, Dung left it three days ago, Binh is in 7B and Chi in 3A.
`g` is the Guardian of An and Binh, `other` of Bao, `s_an` signs in as An, alice is the homeroom
teacher of 7A and t1 teaches there. Everything runs as the app role."""

# The fixtures are imported by name, so this conftest offers them too.
# ruff: noqa: F401, F811

from datetime import time

import pytest
from django.utils import timezone

from accounts.models import Membership
from activities.models import (
    Activity,
    ActivityConsent,
    ActivityMark,
    ActivityPointAdjustment,
    ActivitySession,
    Registration,
    RegistrationStep,
)
from grades.models import Gradebook, GradebookStep, SemesterLockStep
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
from schools.models import AssessmentProfileVersion, Enrollment
from tenancy.rls import school_scope
from testing import A, owner_role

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


# --- attendance and points ------------------------------------------------------------------------


@pytest.fixture
def add_session(schools):
    """`add_session(activity, TODAY - DAY)`: one more session, from 8 to 11."""

    def make(activity, on):
        with school_scope(schools[0].pk):
            return ActivitySession.objects.create(
                school=schools[0], activity=activity, on=on, starts_at=time(8), ends_at=time(11)
            )

    return make


@pytest.fixture
def session_of(schools):
    """`session_of(activity)`: its first session."""

    def get(activity):
        with school_scope(schools[0].pk):
            return ActivitySession.objects.filter(activity=activity).order_by("on", "id")[0]

    return get


@pytest.fixture
def happened(schools):
    """`happened(registration, "accepted", 30)`: that move, or the consent `given` or `taken_back`,
    was so many days ago. The app role cannot say so: the database writes the times."""

    def update(registration, what, days):
        at = timezone.now() - days * DAY
        with owner_role(), school_scope(schools[0].pk):
            if what in ("given", "taken_back"):
                rows = ActivityConsent.objects.filter(
                    registration=registration, given=what == "given"
                )
            else:
                rows = RegistrationStep.objects.filter(registration=registration, to_status=what)
            assert rows.update(at=at)

    return update


@pytest.fixture
def join(ask, happened):
    """`join(activity, "an", "bao")`: they have had a place for 40 days; the registrations."""

    def make(activity, *students):
        found = ask(activity, *students)
        for registration in found:
            happened(registration, "accepted", 40)
        return found

    return make


@pytest.fixture
def raw_mark(schools, p):
    """`raw_mark(session, "an", "absent")`: as `raw_ask`."""

    def insert(session, student, status="present"):
        return ActivityMark.objects.create(
            school=schools[0], session=session, student=p[student], status=status, by=p["t1"]
        )

    return insert


@pytest.fixture
def mark(schools, raw_mark):
    def make(*args):
        with school_scope(schools[0].pk):
            return raw_mark(*args)

    return make


@pytest.fixture
def raw_adjust(schools, p):
    """`raw_adjust(activity, "an", -2)`: as `raw_ask`."""

    def insert(activity, student, points, reason="Giúp ban tổ chức"):
        return ActivityPointAdjustment.objects.create(
            school=schools[0],
            activity=activity,
            student=p[student],
            points=points,
            reason=reason,
            by=p["t1"],
        )

    return insert


@pytest.fixture
def adjust(schools, raw_adjust):
    def make(*args):
        with school_scope(schools[0].pk):
            return raw_adjust(*args)

    return make


@pytest.fixture
def semester_step(schools, p):
    """`semester_step("lock", "hk1", "7A")`, straight in the database: before a lock every subject
    of the class gets an approved book without columns."""

    def make(action="lock", term="hk1", klass="7A"):
        a = schools[0]
        of = {"school": a, "term": p[term], "school_class": p[klass]}
        with school_scope(a.pk):
            version = AssessmentProfileVersion.objects.get(level_kind="lower_secondary")
            for subject in ("math", "pe") if klass == "7A" else ("math",):
                book, opened = Gradebook.objects.get_or_create(
                    **of,
                    subject=p[subject],
                    defaults={
                        "school_year": p["year"],
                        "profile_version": version,
                        "opened_by": p["t1"],
                    },
                )
                for step, by in (("submit", "t1"), ("approve", "t2")) if opened else ():
                    GradebookStep.objects.create(school=a, gradebook=book, action=step, by=p[by])
            SemesterLockStep.objects.create(
                **of,
                school_year=p["year"],
                action=action,
                by=p["t1"],
                reason="" if action == "lock" else "x",
            )

    return make


@pytest.fixture
def two_terms(schools, p):
    """HK I ended ten days ago and HK II runs."""
    with school_scope(schools[0].pk):
        for term, dates in (
            ("hk1", {"ends_on": TODAY - 10 * DAY}),
            ("hk2", {"starts_on": TODAY - 9 * DAY}),
        ):
            for name, value in dates.items():
                setattr(p[term], name, value)
            p[term].save()


@pytest.fixture
def change_class(schools, p):
    """`change_class("an", TODAY)`: from 7A to 7B on that day."""

    def make(student, on, to="7B"):
        with school_scope(schools[0].pk):
            Enrollment.objects.filter(student=p[student], valid_to__isnull=True).update(
                valid_to=on - DAY, reason_ended=Enrollment.ReasonEnded.CLASS_CHANGE
            )
            Enrollment.objects.create(
                school=schools[0],
                student=p[student],
                school_year=p["year"],
                school_class=p[to],
                valid_from=on,
                reason_started=Enrollment.ReasonStarted.CLASS_CHANGE,
            )

    return make
