"""The rules the database holds for activities (docs/slices/5-slice-1.md), by direct writes as the
app role: whoever writes, they hold."""

from datetime import time

import pytest
from django.db import DatabaseError, ProgrammingError, connection

from accounts.models import RoleAssignment
from activities.models import (
    Activity,
    ActivityConsent,
    ActivitySession,
    Registration,
    RegistrationStep,
)
from audit.models import AuditEvent
from schools.models import Enrollment, GuardianLink, SchoolYear, Student, StudentStatusEvent
from schools.tests.factories import make_student
from tenancy.rls import school_scope, set_actor

from .conftest import CONSENT, DAY, TODAY, behind, link, move

ACTIVITY_MOVES = {
    ("draft", "open"),
    ("draft", "cancelled"),
    ("open", "closed"),
    ("open", "cancelled"),
    ("closed", "cancelled"),
}
STATUSES = ("draft", "open", "closed", "cancelled")


@pytest.fixture
def a(schools):
    return schools[0]


@pytest.fixture
def leave(a, p):
    """`leave("an")`: out of their class since yesterday."""

    def end(student):
        with school_scope(a.pk):
            Enrollment.objects.filter(student=p[student], valid_to__isnull=True).update(
                valid_to=TODAY - DAY, reason_ended=Enrollment.ReasonEnded.TRANSFER_OUT
            )

    return end


@pytest.fixture
def next_year(a, p):
    ends_on = p["year"].ends_on
    with school_scope(a.pk):
        return SchoolYear.objects.create(
            school=a, name="next", starts_on=ends_on + DAY, ends_on=ends_on + 300 * DAY
        )


@pytest.fixture
def between_years(a, p):
    """`between_years("an")`: their class ended with the school year, two days ago."""

    def end(student):
        with school_scope(a.pk):
            Enrollment.objects.filter(student=p[student], valid_to__isnull=True).update(
                valid_to=TODAY - 2 * DAY, reason_ended=Enrollment.ReasonEnded.YEAR_END
            )

    return end


@pytest.fixture
def status_event(a, p):
    """`status_event("an", "graduated", TODAY)`"""

    def record(student, status, on):
        with school_scope(a.pk):
            StudentStatusEvent.objects.create(
                school=a, student=p[student], status=status, on=on, recorded_by=p["t1"]
            )

    return record


# --- the activity --------------------------------------------------------------------------------


@pytest.mark.parametrize("before", STATUSES)
@pytest.mark.parametrize("after", STATUSES)
def test_an_activity_moves_only_forward(a, make_activity, refused, before, after):
    activity = make_activity(before)
    if before == after:
        return
    if (before, after) in ACTIVITY_MOVES:
        with school_scope(a.pk):
            move(activity, after)
    else:
        # The reason goes with the status, so that only the rule of the moves refuses.
        reason = "Trời mưa" if after == "cancelled" else ""
        refused(
            "activity_status_moves",
            a,
            lambda: Activity.objects.filter(pk=activity.pk).update(
                status=after, cancel_reason=reason
            ),
        )


def test_an_activity_starts_as_a_draft(a, p, refused, make_activity):
    draft = make_activity("draft")
    fields = {f.attname: getattr(draft, f.attname) for f in Activity._meta.concrete_fields}
    del fields["id"]
    refused(
        "activity_status_moves", a, lambda: Activity.objects.create(**{**fields, "status": "open"})
    )


def test_opening_needs_a_session(a, make_activity, refused):
    activity = make_activity("draft")
    with school_scope(a.pk):
        ActivitySession.objects.filter(activity=activity).delete()  # a draft may lose one
    refused("activity_has_session", a, lambda: move(activity, "open"))


@pytest.mark.parametrize("status", ["open", "closed"])
def test_an_opened_activity_keeps_its_sessions_and_a_cancelled_one_does_not_change(
    a, make_activity, change, refused, status
):
    activity = make_activity(status)
    sessions = ActivitySession.objects.filter(activity=activity)
    refused("activitysession_kept", a, sessions.delete)
    with school_scope(a.pk):
        sessions.update(starts_at=time(9))  # a new time is no loss
    change(activity, status="cancelled", cancel_reason="Trời mưa")
    refused("activitysession_activity_live", a, lambda: sessions.update(starts_at=time(10)))
    refused(
        "activitysession_activity_live",
        a,
        lambda: ActivitySession.objects.create(
            school=a, activity=activity, on=TODAY, starts_at=time(8), ends_at=time(9)
        ),
    )


@pytest.mark.parametrize("status", ["open", "closed"])
def test_what_an_activity_is_does_not_change_once_open(
    a, p, make_activity, refused, next_year, status
):
    activity = make_activity(status, consent=True, school_class=p["7A"])
    everyone = make_activity(status, grades=[7])
    for found, fields in (
        (activity, {"off_grounds": True}),
        (everyone, {"school_year": next_year}),
        (activity, {"school_class": p["7B"]}),
        (activity, {"school_class": None}),
        (activity, {"needs_consent": False}),
        (activity, {"consent_text": "Khác"}),
        (everyone, {"grades": [7, 8]}),
    ):
        refused(
            "activity_frozen",
            a,
            lambda pk=found.pk, fields=fields: Activity.objects.filter(pk=pk).update(**fields),
        )
    with school_scope(a.pk):  # the rest may
        Activity.objects.filter(pk=activity.pk).update(title="Khác", place="Khác", capacity=3)


def test_a_draft_may_change_and_a_cancelled_activity_may_not(a, p, make_activity, change, refused):
    draft, cancelled = make_activity("draft"), make_activity("cancelled")
    change(draft, school_class=p["7A"], needs_consent=True, consent_text="Khác")
    refused(
        "activity_frozen",
        a,
        lambda: Activity.objects.filter(pk=cancelled.pk).update(title="Khác"),
    )


@pytest.mark.parametrize(
    "constraint,fields",
    [
        ("activity_title_not_blank", {"title": " "}),
        ("activity_capacity_1_to_5000", {"capacity": 0}),
        ("activity_capacity_1_to_5000", {"capacity": 5001}),
        ("activity_grades_1_to_12", {"grades": [13]}),
        ("activity_consent_text_when_needed", {"needs_consent": True, "consent_text": " "}),
        ("activity_off_grounds_needs_consent", {"off_grounds": True}),
        ("activity_reason_when_cancelled", {"status": "cancelled"}),
        ("activity_reason_when_cancelled", {"cancel_reason": "x"}),
    ],
)
def test_a_draft_with_a_wrong_value_is_refused(a, make_activity, refused, constraint, fields):
    activity = make_activity("draft")
    refused(constraint, a, lambda: Activity.objects.filter(pk=activity.pk).update(**fields))


def test_a_class_activity_is_of_its_year_and_has_no_grades(a, p, make_activity, refused, next_year):
    activity = make_activity("draft", school_class=p["7A"])
    rows = Activity.objects.filter(pk=activity.pk)
    refused("activity_class_has_no_grades", a, lambda: rows.update(grades=[7]))
    refused("activity_class_in_school_year", a, lambda: rows.update(school_year=next_year))


def test_a_session_ends_after_it_starts(a, make_activity, refused):
    activity = make_activity("draft")
    sessions = ActivitySession.objects.filter(activity=activity)
    refused("activitysession_ends_after_start", a, lambda: sessions.update(ends_at=time(8)))


def test_the_lead_is_staff_today(a, p, make_activity, refused):
    activity = make_activity("draft")
    rows = Activity.objects.filter(pk=activity.pk)
    refused("activity_lead_is_staff", a, lambda: rows.update(lead=p["g"]))
    with school_scope(a.pk):
        rows.update(lead=p["t2"])
        RoleAssignment.objects.filter(membership=p["t3"]).update(valid_to=TODAY - DAY)
    refused("activity_lead_is_staff", a, lambda: rows.update(lead=p["t3"]))


# --- the queue -----------------------------------------------------------------------------------


def test_places_go_to_the_first_who_ask_and_the_rest_wait(make_activity, ask, states):
    activity = make_activity(capacity=2)
    ask(activity, "an", "bao", "eve", "binh")
    assert states(activity) == {
        "An": "accepted",
        "Bao": "accepted",
        "Eve": "waiting",
        "Binh": "waiting",
    }


def test_without_a_capacity_everyone_has_a_place(make_activity, ask, states):
    activity = make_activity()
    ask(activity, "an", "bao", "eve", "binh")
    assert set(states(activity).values()) == {"accepted"}


@pytest.mark.parametrize("how", ["withdrawn", "removed"])
def test_a_freed_place_goes_to_the_first_in_the_queue(make_activity, ask, turn, states, how):
    activity = make_activity(capacity=1)
    an, *_ = ask(activity, "an", "bao", "eve")
    turn(an, how, reason="Trùng lịch" if how == "removed" else "")
    assert states(activity) == {"An": how, "Bao": "accepted", "Eve": "waiting"}


def test_leaving_the_queue_frees_no_place(make_activity, ask, turn, states):
    activity = make_activity(capacity=1)
    _, bao, _ = ask(activity, "an", "bao", "eve")
    turn(bao, "withdrawn")
    assert states(activity) == {"An": "accepted", "Bao": "withdrawn", "Eve": "waiting"}


def test_asking_again_is_at_the_back_of_the_queue(a, make_activity, ask, turn, states):
    activity = make_activity(capacity=1)
    an, bao, _ = ask(activity, "an", "bao", "eve")
    turn(bao, "withdrawn")
    turn(bao, "waiting")  # the same row, now after Eve
    turn(an, "withdrawn")
    assert states(activity) == {"An": "withdrawn", "Bao": "waiting", "Eve": "accepted"}
    with school_scope(a.pk):
        rows = Registration.objects.filter(activity=activity).order_by("asked_at")
        assert [r.student.full_name for r in rows] == ["An", "Eve", "Bao"]


@pytest.mark.parametrize("capacity,accepted", [(2, 2), (3, 3), (None, 4)])
def test_a_raised_capacity_moves_the_queue(make_activity, ask, change, states, capacity, accepted):
    activity = make_activity(capacity=1)
    ask(activity, "an", "bao", "eve", "binh")
    change(activity, capacity=capacity)
    names = ["An", "Bao", "Eve", "Binh"]
    assert states(activity) == {
        name: "accepted" if place < accepted else "waiting" for place, name in enumerate(names)
    }


def test_the_capacity_does_not_go_below_the_places_taken(
    a, make_activity, ask, change, refused, states
):
    activity = make_activity(capacity=3)
    ask(activity, "an", "bao")
    refused(
        "activity_capacity_taken",
        a,
        lambda: Activity.objects.filter(pk=activity.pk).update(capacity=1),
    )
    change(activity, capacity=2)
    assert set(states(activity).values()) == {"accepted"}


@pytest.mark.parametrize("after", ["closed", "past"])
def test_the_queue_still_moves_when_registration_is_over(
    make_activity, ask, turn, change, states, after
):
    activity = make_activity(capacity=1)
    an, _ = ask(activity, "an", "bao")
    over = {"status": "closed"} if after == "closed" else {"registers_until": TODAY - DAY}
    change(activity, **over)
    turn(an, "withdrawn")
    assert states(activity) == {"An": "withdrawn", "Bao": "accepted"}


def test_the_place_of_a_student_who_left_goes_at_the_next_move(
    make_activity, ask, leave, turn, states
):
    activity = make_activity(capacity=2)
    _, bao, *_ = ask(activity, "an", "bao", "eve", "binh")
    leave("an")
    assert states(activity)["An"] == "accepted"  # nothing runs by itself
    turn(bao, "withdrawn")
    assert states(activity) == {
        "An": "withdrawn",
        "Bao": "withdrawn",
        "Eve": "accepted",
        "Binh": "accepted",
    }


def test_the_capacity_may_go_down_to_the_students_who_are_still_there(
    make_activity, ask, leave, change, states
):
    activity = make_activity(capacity=2)
    ask(activity, "an", "bao")
    leave("an")
    change(activity, capacity=1)
    assert states(activity) == {"An": "withdrawn", "Bao": "accepted"}


def test_a_student_who_left_is_passed_over_in_the_queue(make_activity, ask, leave, turn, states):
    activity = make_activity(capacity=1)
    an, *_ = ask(activity, "an", "bao", "eve")
    leave("bao")
    turn(an, "withdrawn")
    assert states(activity) == {"An": "withdrawn", "Bao": "waiting", "Eve": "accepted"}


def test_a_closed_year_keeps_the_places_until_the_next_class(
    p, make_activity, ask, turn, states, between_years
):
    """Between two school years a continuing student has no enrollment in force; they did not
    leave."""
    activity = make_activity(capacity=1, school_class=p["7A"])
    _, bao = ask(activity, "an", "bao")
    between_years("an")
    turn(bao, "withdrawn")
    turn(bao, "waiting")
    assert states(activity) == {"An": "accepted", "Bao": "waiting"}


@pytest.mark.parametrize(
    "status",
    [Student.Status.GRADUATED, Student.Status.TRANSFERRED_OUT, Student.Status.DROPPED_OUT],
)
def test_a_student_who_leaves_between_school_years_gives_up_the_place(
    make_activity, ask, turn, states, between_years, status_event, status
):
    """That leave is a status event alone: the last enrollment still says `year_end`."""
    activity = make_activity(capacity=1)
    _, bao, _ = ask(activity, "an", "bao", "eve")
    between_years("an")
    status_event("an", status, TODAY - DAY)
    turn(bao, "withdrawn")
    turn(bao, "waiting")
    assert states(activity) == {"An": "withdrawn", "Bao": "waiting", "Eve": "accepted"}


def test_a_leave_to_come_or_one_followed_by_a_return_keeps_the_place(
    make_activity, ask, turn, states, between_years, status_event
):
    activity = make_activity(capacity=2)
    _, _, eve = ask(activity, "an", "bao", "eve")
    for student in ("an", "bao"):
        between_years(student)
    status_event("an", Student.Status.GRADUATED, TODAY + DAY)
    status_event("bao", Student.Status.TRANSFERRED_OUT, TODAY - DAY)
    status_event("bao", Student.Status.STUDYING, TODAY)
    turn(eve, "withdrawn")
    turn(eve, "waiting")
    assert states(activity) == {"An": "accepted", "Bao": "accepted", "Eve": "waiting"}


def test_the_last_day_in_the_class_still_counts(a, p, make_activity, ask, states, status_event):
    """A leave in the year is dated with the last day of the enrollment, which is in force."""
    with school_scope(a.pk):
        Enrollment.objects.filter(student=p["an"]).update(
            valid_to=TODAY, reason_ended=Enrollment.ReasonEnded.TRANSFER_OUT
        )
    status_event("an", Student.Status.TRANSFERRED_OUT, TODAY)
    activity = make_activity()
    ask(activity, "an")
    assert states(activity) == {"An": "accepted"}


def test_only_the_latest_class_of_a_student_counts(
    a, p, make_activity, raw_ask, refused, between_years
):
    between_years("an")
    with school_scope(a.pk):
        Enrollment.objects.create(
            school=a,
            student=p["an"],
            school_year=p["year"],
            school_class=p["7B"],
            valid_from=TODAY - DAY,
            reason_started=Enrollment.ReasonStarted.NEW_YEAR,
        )
    of_7a, of_7b = (make_activity(school_class=p[name]) for name in ("7A", "7B"))
    refused("registration_student_may_join", a, lambda: raw_ask(of_7a, "an"))
    with school_scope(a.pk):
        raw_ask(of_7b, "an")


# --- each move -----------------------------------------------------------------------------------

REGISTERED = ("awaiting_consent", "waiting", "accepted", "withdrawn", "removed")


@pytest.fixture
def stand(make_activity, ask, turn):
    """`stand("waiting")`: An's registration in that status, in an activity that is then full unless
    the status is `accepted`."""

    def make(status):
        if status == "awaiting_consent":
            return ask(make_activity(consent=True), "an", status=status)[0]
        activity = make_activity(capacity=1)
        if status == "accepted":
            return ask(activity, "an")[0]
        _, an = ask(activity, "bao", "an")
        if status != "waiting":
            turn(an, status, reason="Trùng lịch" if status == "removed" else "")
        return an

    return make


# What the database answers to a direct write of each move; None: it is made.
MOVES = {
    ("awaiting_consent", "waiting"): "registration_consent",  # an agreement makes it
    ("awaiting_consent", "accepted"): "registration_consent",
    ("awaiting_consent", "withdrawn"): None,
    ("awaiting_consent", "removed"): None,
    ("waiting", "accepted"): "registration_place",  # it waits because there is none
    ("waiting", "withdrawn"): None,
    ("waiting", "removed"): None,
    ("accepted", "withdrawn"): None,
    ("accepted", "removed"): None,
    ("withdrawn", "waiting"): None,
    ("withdrawn", "accepted"): "registration_place",
    ("withdrawn", "awaiting_consent"): "registration_consent",  # none is asked for here
}


@pytest.mark.parametrize("before", REGISTERED)
@pytest.mark.parametrize("after", REGISTERED)
def test_every_move_of_a_registration(a, stand, turn, refused, before, after):
    registration = stand(before)
    reason = "Trùng lịch" if after == "removed" else ""
    constraint = MOVES.get((before, after), "registration_moves")
    if constraint is None:
        turn(registration, after, reason=reason)
        with school_scope(a.pk):
            assert Registration.objects.get(pk=registration.pk).status == after
    else:
        rows = Registration.objects.filter(pk=registration.pk)
        refused(constraint, a, lambda: rows.update(status=after, reason=reason))


@pytest.mark.parametrize("status", ["withdrawn", "removed"])
def test_a_registration_is_not_asked_as_over(a, make_activity, raw_ask, refused, status):
    activity = make_activity()
    reason = "x" if status == "removed" else ""
    refused("registration_moves", a, lambda: raw_ask(activity, "an", status, reason=reason))


def test_who_asked_and_when_change_only_by_asking_again(a, p, make_activity, ask, refused, turn):
    activity = make_activity(capacity=1)
    _, bao = ask(activity, "an", "bao")
    rows = Registration.objects.filter(pk=bao.pk)
    refused("registration_moves", a, lambda: rows.update(asked_by=p["other"]))
    refused("registration_moves", a, lambda: rows.update(status="withdrawn", asked_by=p["other"]))
    turn(bao, "withdrawn")
    turn(bao, "waiting", asked_by=p["other"])


def test_a_student_registers_once(a, make_activity, ask, raw_ask, refused):
    activity = make_activity()
    ask(activity, "an")
    refused("registration_once_per_student", a, lambda: raw_ask(activity, "an"))


def test_removing_has_a_reason_and_nothing_else_does(a, make_activity, ask, refused):
    [an] = ask(make_activity(), "an")
    rows = Registration.objects.filter(pk=an.pk)
    refused("registration_reason_when_removed", a, lambda: rows.update(status="removed"))
    refused(
        "registration_reason_when_removed",
        a,
        lambda: rows.update(status="withdrawn", reason="x"),
    )


def test_a_place_may_be_taken_only_while_there_is_one(a, make_activity, raw_ask, refused, states):
    activity = make_activity(capacity=1)
    with school_scope(a.pk):
        raw_ask(activity, "an", "accepted")
    refused("registration_place", a, lambda: raw_ask(activity, "bao", "accepted"))


# --- who may ask, and until when -----------------------------------------------------------------


@pytest.mark.parametrize("status", ["draft", "closed", "cancelled"])
def test_only_an_open_activity_is_asked_for(a, make_activity, raw_ask, refused, status):
    activity = make_activity(status)
    refused("registration_activity_open", a, lambda: raw_ask(activity, "an"))


def test_nothing_moves_in_a_cancelled_activity(a, make_activity, ask, change, refused):
    activity = make_activity()
    [an] = ask(activity, "an")
    change(activity, status="cancelled", cancel_reason="Trời mưa")
    rows = Registration.objects.filter(pk=an.pk)
    refused("registration_activity_open", a, lambda: rows.update(status="withdrawn"))


def test_the_last_day_to_register_is_included(a, make_activity, ask, raw_ask, refused, states):
    today = make_activity(registers_until=TODAY)
    ask(today, "an")
    assert states(today) == {"An": "accepted"}
    past = make_activity(registers_until=TODAY - DAY)
    refused("registration_deadline", a, lambda: raw_ask(past, "an"))


def test_a_student_of_another_class_grade_or_none_may_not_join(
    a, p, make_activity, raw_ask, refused, ask
):
    of_7a = make_activity(school_class=p["7A"])
    of_grade_7, of_grade_3 = make_activity(grades=[7]), make_activity(grades=[3, 4])
    ask(of_7a, "an", "eve")
    ask(of_grade_7, "an", "binh")
    ask(of_grade_3, "chi")
    for activity, student in (
        (of_7a, "binh"),
        (of_7a, "dung"),  # was in 7A until three days ago
        (of_grade_7, "chi"),
        (of_grade_3, "an"),
        (make_activity(), "dung"),  # in no class today
    ):
        refused(
            "registration_student_may_join",
            a,
            lambda activity=activity, student=student: raw_ask(activity, student),
        )


def test_a_student_of_another_school_may_not_join(schools, make_activity, raw_ask, refused, p):
    a, b = schools
    activity = make_activity()
    with school_scope(b.pk):
        p["stranger"] = make_student(b, "Stranger")
    refused("registration_student_may_join", a, lambda: raw_ask(activity, "stranger"))


# --- consent -------------------------------------------------------------------------------------


def test_no_one_waits_or_has_a_place_without_the_consent_asked_for(
    a, make_activity, raw_ask, refused, ask, agree, states
):
    activity = make_activity(consent=True)
    for status in ("waiting", "accepted"):
        refused(
            "registration_consent",
            a,
            lambda status=status: raw_ask(activity, "an", status),
        )
    free = make_activity()
    refused("registration_consent", a, lambda: raw_ask(free, "an", "awaiting_consent"))
    [an] = ask(activity, "an", status="awaiting_consent")
    assert states(activity) == {"An": "awaiting_consent"}
    agree(an)
    assert states(activity) == {"An": "accepted"}


def test_an_agreement_joins_the_queue_when_it_is_full(make_activity, ask, agree, states):
    activity = make_activity(consent=True, capacity=1)
    an, bao = ask(activity, "an", "bao", status="awaiting_consent")
    agree(bao, "other")
    agree(an)
    assert states(activity) == {"An": "waiting", "Bao": "accepted"}


def test_consent_withdrawn_before_the_first_session_frees_the_place(
    make_activity, ask, agree, states
):
    activity = make_activity(consent=True, capacity=1)
    an, bao = ask(activity, "an", "bao", status="awaiting_consent")
    agree(an)
    agree(bao, "other")
    agree(an, given=False)
    assert states(activity) == {"An": "withdrawn", "Bao": "accepted"}


def test_consent_withdrawn_after_the_first_session_keeps_a_participant_only(
    a, make_activity, ask, agree, states
):
    activity = make_activity(consent=True, capacity=1, session_on=TODAY - DAY)
    an, bao, eve = ask(activity, "an", "bao", "eve", status="awaiting_consent")
    agree(an)
    agree(bao, "other")
    agree(an, given=False)
    agree(bao, "other", given=False)
    assert states(activity) == {"An": "accepted", "Bao": "withdrawn", "Eve": "awaiting_consent"}


def test_a_refusal_ends_a_registration_that_waits_for_consent(make_activity, ask, agree, states):
    activity = make_activity(consent=True)
    [an] = ask(activity, "an", status="awaiting_consent")
    agree(an, given=False)
    assert states(activity) == {"An": "withdrawn"}


def test_asking_again_needs_a_new_consent(a, make_activity, ask, agree, turn, refused, states):
    activity = make_activity(consent=True)
    [an] = ask(activity, "an", status="awaiting_consent")
    agree(an)
    turn(an, "withdrawn")
    rows = Registration.objects.filter(pk=an.pk)
    refused("registration_consent", a, lambda: rows.update(status="waiting"))
    turn(an, "awaiting_consent")
    assert states(activity) == {"An": "awaiting_consent"}
    agree(an)
    assert states(activity) == {"An": "accepted"}


def test_consent_is_given_until_the_last_day_too(
    a, make_activity, ask, change, raw_consent, refused
):
    activity = make_activity(consent=True)
    [an] = ask(activity, "an", status="awaiting_consent")
    change(activity, registers_until=TODAY - DAY)
    refused("registration_deadline", a, lambda: raw_consent(an))


def test_only_a_guardian_linked_today_consents(a, p, make_activity, ask, raw_consent, refused):
    activity = make_activity(consent=True)
    [an] = ask(activity, "an", status="awaiting_consent")
    for who in ("other", "s_an", "t1"):  # another child's Guardian, the student, a teacher
        refused("activityconsent_giver_may", a, lambda who=who: raw_consent(an, who))
    with school_scope(a.pk):
        GuardianLink.objects.filter(membership=p["g"]).update(valid_to=TODAY - DAY)
    refused("activityconsent_giver_may", a, lambda: raw_consent(an))


def test_consent_is_to_a_live_registration_that_asks_for_it(
    a, make_activity, ask, turn, raw_consent, refused
):
    [free] = ask(make_activity(), "an")
    refused("activityconsent_asked_for", a, lambda: raw_consent(free))
    [an] = ask(make_activity(consent=True), "an", status="awaiting_consent")
    turn(an, "withdrawn")
    refused("activityconsent_asked_for", a, lambda: raw_consent(an))


def test_the_text_agreed_to_is_the_activitys(a, make_activity, ask, raw_consent):
    [an] = ask(make_activity(consent=True), "an", status="awaiting_consent")
    with school_scope(a.pk):
        consent = raw_consent(an, text="Đồng ý mọi thứ")
        assert ActivityConsent.objects.get(pk=consent.pk).text == CONSENT


# --- history, grants, audit, other Schools --------------------------------------------------------


def test_every_move_is_a_step(a, p, make_activity, raw_ask, raw_consent):
    activity = make_activity(consent=True, capacity=1)
    with school_scope(a.pk):
        set_actor("member", p["g"].pk)
        an = raw_ask(activity, "an", "awaiting_consent")
        raw_consent(an)
        set_actor("member", p["t1"].pk)
        Registration.objects.filter(pk=an.pk).update(status="removed", reason="Trùng lịch")
        steps = RegistrationStep.objects.filter(registration=an).order_by("id")
        assert list(steps.values_list("from_status", "to_status", "by", "reason")) == [
            ("", "awaiting_consent", p["g"].pk, ""),
            ("awaiting_consent", "waiting", p["g"].pk, ""),
            ("waiting", "accepted", p["g"].pk, ""),
            ("accepted", "removed", p["t1"].pk, "Trùng lịch"),
        ]


@pytest.mark.parametrize(
    "sql",
    [
        "DELETE FROM activities_activity",
        "DELETE FROM activities_registration",
        "DELETE FROM activities_activityconsent",
        "DELETE FROM activities_registrationstep",
        "UPDATE activities_activityconsent SET given = true",
        "UPDATE activities_registrationstep SET reason = ''",
        "UPDATE activities_registration SET student_id = student_id",
        "UPDATE activities_registration SET asked_at = now()",
        "UPDATE activities_activity SET made_by_id = made_by_id",
        "UPDATE activities_activitysession SET activity_id = activity_id",
        "INSERT INTO activities_registrationstep (school_id) VALUES (1)",
    ],
)
def test_the_app_role_may_not(a, sql):
    with pytest.raises(ProgrammingError, match="permission denied"), school_scope(a.pk):
        with connection.cursor() as cursor:
            cursor.execute(sql)


def test_the_audit_log_has_the_writes_without_the_texts(a, make_activity, ask, agree, turn):
    activity = make_activity(consent=True)
    [an] = ask(activity, "an", status="awaiting_consent")
    agree(an)
    turn(an, "removed", reason="BI-MAT trùng lịch")
    with school_scope(a.pk):
        move(activity, "cancelled")
        events = AuditEvent.objects.filter(target_table__startswith="activities_")
        logged = {e.target_table.removeprefix("activities_") for e in events}
        details = " ".join(str(e.details) for e in events)
    assert logged == {"activity", "activitysession", "registration", "activityconsent"}
    assert "removed" in details and "cancelled" in details
    for text in ("BI-MAT", CONSENT, "Trời mưa"):
        assert text not in details


def test_another_school_sees_none_of_it(schools, make_activity, ask, agree):
    [an] = ask(make_activity(consent=True), "an", status="awaiting_consent")
    agree(an)
    models = (Activity, ActivitySession, Registration, RegistrationStep, ActivityConsent)
    with school_scope(schools[0].pk):
        assert all(model.objects.exists() for model in models)
    with school_scope(schools[1].pk):
        assert not any(model.objects.exists() for model in models)


# --- two at once ---------------------------------------------------------------------------------

ASK_SQL = (
    "INSERT INTO activities_registration (school_id, activity_id, student_id, status, asked_by_id,"
    " reason) VALUES (%s, %s, %s, %s, %s, '')"
)
MOVE_SQL = "UPDATE activities_registration SET status = 'withdrawn' WHERE id = %s"


@pytest.fixture
def race(a, app_conn, lock_wait):
    """`race(sql, params, write)`: `sql` in a transaction that is open while `write()` starts on
    another connection and waits for it; `then=(sql, params)` follows in the first one, which
    deadlocks if `write()` already holds what it needs."""

    def run(sql, params, write, then=None):
        def second():
            try:
                with school_scope(a.pk):
                    write()
            except DatabaseError as error:
                return error
            return "written"

        def wait():
            lock_wait()
            if then:
                app_conn.execute(*then)

        assert behind(app_conn, wait, a, sql, params, second) == "written"

    return run


def test_two_at_once_for_the_last_place(a, p, make_activity, raw_ask, race, states):
    activity = make_activity(capacity=1)
    race(
        ASK_SQL,
        [a.pk, activity.pk, p["an"].pk, "waiting", p["g"].pk],
        lambda: raw_ask(activity, "bao"),
    )
    assert states(activity) == {"An": "accepted", "Bao": "waiting"}


def test_a_withdrawal_while_another_asks(p, make_activity, ask, raw_ask, race, states):
    """The place goes to who already waits, not to who asks at that moment."""
    activity = make_activity(capacity=1)
    an, _ = ask(activity, "an", "bao")
    race(MOVE_SQL, [an.pk], lambda: raw_ask(activity, "eve"))
    assert states(activity) == {"An": "withdrawn", "Bao": "accepted", "Eve": "waiting"}


def test_a_request_while_another_withdraws(a, p, make_activity, ask, race, states):
    activity = make_activity(capacity=1)
    [an] = ask(activity, "an")

    def withdraw():  # as the API does: the activity first
        Activity.objects.select_for_update().get(pk=activity.pk)
        Registration.objects.filter(pk=an.pk).update(status="withdrawn")

    race(ASK_SQL, [a.pk, activity.pk, p["bao"].pk, "waiting", p["g"].pk], withdraw)
    assert states(activity) == {"An": "withdrawn", "Bao": "accepted"}


def test_a_raised_capacity_while_another_asks(make_activity, ask, raw_ask, race, states):
    activity = make_activity(capacity=1)
    ask(activity, "an", "bao")
    race(
        "UPDATE activities_activity SET capacity = 2 WHERE id = %s",
        [activity.pk],
        lambda: raw_ask(activity, "eve"),
    )
    assert states(activity) == {"An": "accepted", "Bao": "accepted", "Eve": "waiting"}


def test_a_lowered_capacity_waits_for_a_request(a, p, make_activity, ask, race, states):
    activity = make_activity(capacity=3)
    ask(activity, "an")
    race(
        ASK_SQL,
        [a.pk, activity.pk, p["bao"].pk, "waiting", p["g"].pk],
        lambda: Activity.objects.filter(pk=activity.pk).update(capacity=2),
    )
    assert states(activity) == {"An": "accepted", "Bao": "accepted"}


def test_consent_withdrawn_while_a_place_is_freed(a, p, make_activity, ask, agree, race, states):
    """Bao's Guardian takes the consent back as An's place is freed: Eve has it."""
    with school_scope(a.pk):
        link(a, p["other"], p["eve"])
    activity = make_activity(consent=True, capacity=1)
    an, bao, eve = ask(activity, "an", "bao", "eve", status="awaiting_consent")
    agree(an)
    agree(bao, "other")
    agree(eve, "other")

    def withdraw():
        Activity.objects.select_for_update().get(pk=activity.pk)
        Registration.objects.filter(pk=an.pk).update(status="withdrawn")

    race(
        "INSERT INTO activities_activityconsent (school_id, registration_id, guardian_id, given,"
        " text) VALUES (%s, %s, %s, false, '')",
        [a.pk, bao.pk, p["other"].pk],
        withdraw,
    )
    assert states(activity) == {"An": "withdrawn", "Bao": "withdrawn", "Eve": "accepted"}


def test_a_student_who_leaves_as_a_place_is_freed_is_passed_over(
    p, make_activity, ask, race, states
):
    activity = make_activity(capacity=1)
    an, *_ = ask(activity, "an", "bao", "eve")

    def withdraw():
        Activity.objects.select_for_update().get(pk=activity.pk)
        Registration.objects.filter(pk=an.pk).update(status="withdrawn")

    race(
        "UPDATE schools_enrollment SET valid_to = %s, reason_ended = 'transfer_out'"
        " WHERE student_id = %s",
        [TODAY - DAY, p["bao"].pk],
        withdraw,
    )
    assert states(activity) == {"An": "withdrawn", "Bao": "waiting", "Eve": "accepted"}


# --- beside the other writers of what these rules read --------------------------------------------


def test_a_consent_beside_a_deactivation_does_not_deadlock(
    p, make_activity, ask, raw_consent, race, states
):
    """Deactivating takes the Membership FOR UPDATE, then ends its Guardian links."""
    activity = make_activity(consent=True)
    [an] = ask(activity, "an", status="awaiting_consent")
    g = p["g"].pk
    race(
        "SELECT 1 FROM accounts_membership WHERE id = %s FOR UPDATE",
        [g],
        lambda: raw_consent(an),
        then=(
            "UPDATE schools_guardianlink SET valid_to = %s WHERE membership_id = %s",
            [TODAY, g],
        ),
    )
    assert states(activity) == {"An": "accepted"}


def test_a_consent_beside_a_student_invitation_does_not_deadlock(
    p, make_activity, ask, raw_consent, race, states
):
    """An invitation takes the student, then the Membership of whoever redeems it: a Guardian too,
    who is refused only after that."""
    activity = make_activity(consent=True)
    [an] = ask(activity, "an", status="awaiting_consent")
    race(
        "SELECT 1 FROM schools_student WHERE id = %s FOR UPDATE",
        [p["an"].pk],
        lambda: raw_consent(an),
        then=("SELECT 1 FROM accounts_membership WHERE id = %s FOR UPDATE", [p["g"].pk]),
    )
    assert states(activity) == {"An": "accepted"}


def test_a_registration_beside_a_student_import_does_not_deadlock(
    p, make_activity, raw_ask, race, states
):
    """The import takes the student FOR UPDATE, then the enrollment."""
    activity = make_activity()
    an = p["an"].pk
    race(
        "SELECT 1 FROM schools_student WHERE id = %s FOR UPDATE",
        [an],
        lambda: raw_ask(activity, "an"),
        then=("SELECT 1 FROM schools_enrollment WHERE student_id = %s FOR UPDATE", [an]),
    )
    assert states(activity) == {"An": "accepted"}


HOLD_STUDENT = "SELECT 1 FROM schools_student WHERE id = %s FOR UPDATE"


@pytest.fixture
def by_id(p):
    """An, Bao and Eve in the order of their ids, which is the import's."""
    return sorted(("an", "bao", "eve"), key=lambda student: p[student].pk)


def test_a_fill_beside_a_student_import_does_not_deadlock(
    p, make_activity, ask, race, states, by_id
):
    """The queue is in the other order: who has the highest id asked first."""
    activity = make_activity(capacity=1)
    ask(activity, by_id[1], by_id[2], by_id[0])
    race(
        HOLD_STUDENT,
        [p[by_id[0]].pk],
        lambda: Activity.objects.filter(pk=activity.pk).update(capacity=3),
        then=(HOLD_STUDENT, [p[by_id[2]].pk]),
    )
    assert set(states(activity).values()) == {"accepted"}


def test_a_registration_that_moves_the_queue_beside_a_student_import_does_not_deadlock(
    p, make_activity, ask, raw_ask, leave, race, states, by_id
):
    """Asking holds the own student before the queue moves: the first in it has a lower id."""
    activity = make_activity(capacity=1)
    ask(activity, by_id[1], by_id[0])
    leave(by_id[1])
    race(
        HOLD_STUDENT,
        [p[by_id[0]].pk],
        lambda: raw_ask(activity, by_id[2]),
        then=(HOLD_STUDENT, [p[by_id[2]].pk]),
    )
    first, left, last = (student.capitalize() for student in by_id)
    assert states(activity) == {first: "accepted", left: "withdrawn", last: "waiting"}


# Closing takes the year FOR UPDATE, then ends its enrollments (`SchoolYearViewSet`), here one
# student's after another's.
CLOSE_FOR_ONE = """
UPDATE schools_enrollment e SET valid_to = y.ends_on, reason_ended = 'year_end'
  FROM (SELECT id, ends_on FROM schools_schoolyear WHERE id = %s FOR UPDATE) y
 WHERE e.school_year_id = y.id AND e.valid_to IS NULL AND e.student_id = %s
"""


def test_a_fill_beside_closing_the_school_year_does_not_deadlock(
    p, make_activity, ask, race, states
):
    activity = make_activity(capacity=1)
    ask(activity, "an", "bao", "eve")
    year = p["year"].pk
    race(
        CLOSE_FOR_ONE,
        [year, p["eve"].pk],
        lambda: Activity.objects.filter(pk=activity.pk).update(capacity=3),
        then=(CLOSE_FOR_ONE, [year, p["bao"].pk]),
    )
    assert set(states(activity).values()) == {"accepted"}


def test_a_registration_beside_closing_the_school_year_does_not_deadlock(
    p, make_activity, ask, raw_ask, race, states
):
    """Asking holds the own enrollment, and then the queue moves: Eve, whose place was freed by a
    student who left, is accepted in the same transaction."""
    activity = make_activity(capacity=1)
    ask(activity, "bao", "eve")
    with school_scope(p["a"].pk):
        Enrollment.objects.filter(student=p["bao"]).update(
            valid_to=TODAY - DAY, reason_ended=Enrollment.ReasonEnded.TRANSFER_OUT
        )
    year = p["year"].pk
    race(
        CLOSE_FOR_ONE,
        [year, p["eve"].pk],
        lambda: raw_ask(activity, "an"),
        then=(CLOSE_FOR_ONE, [year, p["an"].pk]),
    )
    assert states(activity) == {"Bao": "withdrawn", "Eve": "accepted", "An": "waiting"}
