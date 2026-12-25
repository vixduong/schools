"""What the database holds of attendance and points (docs/slices/5-slice-2.md), by direct writes as
the app role: who may be marked, what the marks are worth, and what a semester lock closes."""

from datetime import time
from functools import partial

import pytest
from django.db import IntegrityError, ProgrammingError, connection

from activities.models import (
    Activity,
    ActivityMark,
    ActivityPointAdjustment,
    ActivitySession,
    Registration,
)
from audit.models import AuditEvent
from grades.models import ConductRating
from schools.models import Enrollment, Student
from schools.tests.test_imports import commit, upload, xlsx
from tenancy.rls import school_scope
from testing import A, sign_in

from .conftest import DAY, TODAY, behind, move

NO_PLACE = "activitymark_takes_part"
LOCKED = "activitymark_semester_open"


@pytest.fixture
def a(schools):
    return schools[0]


@pytest.fixture
def points(a, p):
    """`points("an")`: {title: (sessions present, points)}."""

    def read(student):
        with school_scope(a.pk), connection.cursor() as cursor:
            cursor.execute(
                "SELECT a.title, p.present, p.points FROM activity_points(%s, %s::bigint[]) p"
                " JOIN activities_activity a ON a.id = p.activity_id",
                [a.pk, [p[student].pk]],
            )
            return {title: (present, earned) for title, present, earned in cursor.fetchall()}

    return read


@pytest.fixture
def played(make_activity, join, mark, session_of):
    """`played("an", points=5)`: an activity of one session, yesterday, they were all present at."""

    def make(*students, on=TODAY - DAY, **fields):
        activity = make_activity(session_on=on, **{"points": 5, **fields})
        join(activity, *students)
        for student in students:
            mark(session_of(activity), student)
        return activity

    return make


# --- who is marked, and when ----------------------------------------------------------------------


@pytest.mark.parametrize(
    "days,constraint",
    [
        (1, "activitymark_day_has_come"),
        (0, None),
        (-14, None),
        (-15, "activitymark_open_for_14_days"),
    ],
)
def test_a_session_is_marked_from_its_day_to_14_days_after(
    a, make_activity, join, session_of, raw_mark, mark, refused, days, constraint
):
    activity = make_activity(session_on=TODAY + days * DAY)
    join(activity, "an")
    session = session_of(activity)
    if constraint:
        refused(constraint, a, lambda: raw_mark(session, "an"))
    else:
        mark(session, "an")


@pytest.mark.parametrize("status", ["awaiting_consent", "waiting", "withdrawn", "removed", None])
def test_only_who_has_a_place_is_marked(
    a, make_activity, join, ask, turn, session_of, raw_mark, refused, status
):
    consent = status == "awaiting_consent"
    activity = make_activity(capacity=1, consent=consent, session_on=TODAY)
    if consent:
        ask(activity, "an", status=status)
    elif status == "waiting":
        ask(activity, "bao", "an")
    elif status:
        [an] = join(activity, "an")
        turn(an, status, reason="Trùng lịch" if status == "removed" else "")
        # Out before the session began, whatever the hour these tests run at.
        with school_scope(a.pk):
            ActivitySession.objects.filter(activity=activity).update(
                starts_at=time(23, 59), ends_at=time(23, 59, 59)
            )
    for mark_ in ActivityMark.Status.values:
        refused(NO_PLACE, a, partial(raw_mark, session_of(activity), "an", mark_))


def test_a_withdrawal_keeps_the_sessions_before_it(
    a, make_activity, add_session, join, turn, happened, session_of, mark, raw_mark, refused
):
    activity = make_activity(session_on=TODAY - 5 * DAY)
    later = add_session(activity, TODAY - DAY)
    [an] = join(activity, "an")
    turn(an, "withdrawn")
    happened(an, "withdrawn", 3)
    mark(session_of(activity), "an")
    refused(NO_PLACE, a, lambda: raw_mark(later, "an"))


def test_a_removed_student_is_marked_at_no_session(
    a, make_activity, join, turn, session_of, raw_mark, refused
):
    activity = make_activity(session_on=TODAY - 5 * DAY)
    [an] = join(activity, "an")
    turn(an, "removed", reason="Trùng lịch")
    refused(NO_PLACE, a, partial(raw_mark, session_of(activity), "an"))


def test_a_place_after_the_session_is_none_in_it(
    a, make_activity, ask, session_of, raw_mark, mark, refused
):
    over = make_activity(session_on=TODAY - DAY)
    ask(over, "an")
    refused(NO_PLACE, a, partial(raw_mark, session_of(over), "an"))
    running = make_activity(session_on=TODAY)
    with school_scope(a.pk):  # one who joins while it runs is there
        ActivitySession.objects.filter(activity=running).update(
            starts_at=time(0), ends_at=time(23, 59, 59)
        )
    ask(running, "an")
    mark(session_of(running), "an")


def test_a_consent_counts_for_the_sessions_it_was_in_force_at(
    a, make_activity, add_session, ask, agree, happened, session_of, mark, raw_mark, refused
):
    """Taken back after the first session it leaves the registration `accepted`: the status alone
    would let the later sessions through."""
    activity = make_activity(consent=True, session_on=TODAY - 9 * DAY)
    second, third = (add_session(activity, TODAY - days * DAY) for days in (5, 1))
    [an] = ask(activity, "an", status="awaiting_consent")
    agree(an)
    refused(NO_PLACE, a, lambda: raw_mark(second, "an"))  # agreed only today
    for what in ("accepted", "given"):
        happened(an, what, 7)
    agree(an, given=False)
    happened(an, "taken_back", 3)
    refused(NO_PLACE, a, partial(raw_mark, session_of(activity), "an"))
    mark(second, "an")
    refused(NO_PLACE, a, lambda: raw_mark(third, "an"))


@pytest.mark.parametrize("leaves", [True, False])
def test_a_student_is_marked_while_they_are_in_the_activitys_class(
    a,
    p,
    make_activity,
    add_session,
    join,
    change_class,
    session_of,
    mark,
    raw_mark,
    refused,
    leaves,
):
    """The registration stays `accepted` until the queue next moves."""
    activity = make_activity(session_on=TODAY - 5 * DAY, school_class=p["7A"])
    later = add_session(activity, TODAY - DAY)
    join(activity, "an")
    if leaves:
        with school_scope(a.pk):
            Enrollment.objects.filter(student=p["an"]).update(
                valid_to=TODAY - 3 * DAY, reason_ended=Enrollment.ReasonEnded.TRANSFER_OUT
            )
    else:
        change_class("an", TODAY - 2 * DAY)
    mark(session_of(activity), "an")
    refused(NO_PLACE, a, lambda: raw_mark(later, "an"))


@pytest.mark.parametrize("leaves", [True, False])
def test_a_mark_is_corrected_after_a_backdated_leave_or_move(
    a, p, make_activity, join, change_class, session_of, mark, raw_mark, refused, points, leaves
):
    """As in period attendance: the mark still earns points, so it must not be stuck. It opens the
    session to no one else, and to no one who was taken off."""
    activity = make_activity(session_on=TODAY - DAY, school_class=p["7A"], points=5)
    [an, _] = join(activity, "an", "bao")
    session = session_of(activity)
    mark(session, "an")
    for student in ("an", "bao"):
        if leaves:
            with school_scope(a.pk):
                Enrollment.objects.filter(student=p[student], valid_to=None).update(
                    valid_to=TODAY - 3 * DAY, reason_ended=Enrollment.ReasonEnded.TRANSFER_OUT
                )
        else:
            change_class(student, TODAY - 2 * DAY)
    assert points("an") == {"Hội trại xuân": (1, 5)}
    mark(session, "an", "absent")
    assert points("an") == {}
    refused(NO_PLACE, a, lambda: raw_mark(session, "bao"))
    with school_scope(a.pk):
        Registration.objects.filter(pk=an.pk).update(status="removed", reason="Trùng lịch")
    refused(NO_PLACE, a, lambda: raw_mark(session, "an"))


def test_a_cancelled_activity_is_not_marked(a, make_activity, join, session_of, raw_mark, refused):
    activity = make_activity(session_on=TODAY - DAY)
    join(activity, "an")
    with school_scope(a.pk):
        move(activity, "cancelled")
    refused("activitymark_activity_live", a, partial(raw_mark, session_of(activity), "an"))


# --- what the marks are worth ---------------------------------------------------------------------


@pytest.mark.parametrize("needed,worth", [(None, [0, 0, 5]), (2, [0, 5, 5]), (1, [5, 5, 5])])
def test_the_points_come_with_the_sessions_needed(
    make_activity, add_session, join, session_of, mark, points, needed, worth
):
    activity = make_activity("draft", session_on=TODAY - 3 * DAY, points=5, title="B")
    sessions = [session_of(activity), *(add_session(activity, TODAY - d * DAY) for d in (2, 1))]
    with school_scope(activity.school_id):
        Activity.objects.filter(pk=activity.pk).update(sessions_needed=needed, status="open")
    join(activity, "an", "bao")
    for session in sessions:
        mark(session, "bao", "excused")
    found = []
    for session in sessions:
        mark(session, "an")
        found.append(points("an")["B"])
    assert found == [(n + 1, earned) for n, earned in enumerate(worth)]
    assert points("bao") == {}  # was at none


def test_a_correction_never_counts_twice(played, session_of, mark, points):
    activity = played("an")
    for status, found in (
        ("present", {"Hội trại xuân": (1, 5)}),
        ("absent", {}),
        ("present", {"Hội trại xuân": (1, 5)}),
    ):
        mark(session_of(activity), "an", status)
        assert points("an") == found


def test_who_withdraws_keeps_the_points_and_who_is_removed_has_none(
    make_activity, join, session_of, mark, turn, points
):
    activity = make_activity(session_on=TODAY - DAY, points=5)
    an, bao = join(activity, "an", "bao")
    for student in ("an", "bao"):
        mark(session_of(activity), student)
    turn(an, "withdrawn")
    turn(bao, "removed", reason="Trùng lịch")
    assert points("an") == {"Hội trại xuân": (1, 5)}
    assert points("bao") == {}


def test_a_mark_before_a_session_the_student_then_left_is_worth_nothing(
    a, make_activity, join, session_of, mark, turn, points
):
    activity = make_activity(session_on=TODAY, points=5)
    with school_scope(a.pk):  # its day has come, and it has not begun
        ActivitySession.objects.filter(activity=activity).update(
            starts_at=time(23, 59), ends_at=time(23, 59, 59)
        )
    [an] = join(activity, "an")
    mark(session_of(activity), "an")
    turn(an, "withdrawn")
    assert points("an") == {}


def test_cancelling_takes_no_points_away(a, played, points):
    activity = played("an")
    with school_scope(a.pk):
        move(activity, "cancelled")
    assert points("an") == {"Hội trại xuân": (1, 5)}


@pytest.mark.parametrize("status", ["open", "closed"])
def test_what_an_activity_is_worth_does_not_change_once_open(a, make_activity, refused, status):
    activity = make_activity(status)
    for fields in ({"points": 5}, {"sessions_needed": 1}):
        refused(
            "activity_frozen",
            a,
            lambda fields=fields: Activity.objects.filter(pk=activity.pk).update(**fields),
        )


def test_an_activity_opens_with_enough_sessions(a, make_activity, add_session, refused):
    activity = make_activity("draft")
    rows = Activity.objects.filter(pk=activity.pk)
    refused("activity_sessions_needed_from_1", a, lambda: rows.update(sessions_needed=0))
    refused("activity_points_0_to_10", a, lambda: rows.update(points=11))
    with school_scope(a.pk):
        rows.update(sessions_needed=2)
    refused("activity_sessions_needed_held", a, lambda: move(activity, "open"))
    add_session(activity, TODAY)
    with school_scope(a.pk):
        move(activity, "open")


# --- adjustments ----------------------------------------------------------------------------------


def test_an_adjustment_is_added_and_never_goes_below_0(
    a, played, adjust, raw_adjust, points, refused
):
    activity = played("an")
    adjust(activity, "an", 3)
    assert points("an") == {"Hội trại xuân": (1, 8)}
    refused("activitypointadjustment_not_below_0", a, lambda: raw_adjust(activity, "an", -9))
    adjust(activity, "an", -8)
    assert points("an") == {"Hội trại xuân": (1, 0)}
    refused("activitypointadjustment_not_below_0", a, lambda: raw_adjust(activity, "an", -1))


@pytest.mark.parametrize("why", ["absent", "unmarked", "removed", "stranger"])
def test_only_who_took_part_gets_an_adjustment(
    a, make_activity, join, mark, turn, session_of, raw_adjust, refused, why
):
    activity = make_activity(session_on=TODAY - DAY, points=5)
    if why != "stranger":
        [an] = join(activity, "an")
    if why == "absent":
        mark(session_of(activity), "an", "absent")
    if why == "removed":
        mark(session_of(activity), "an")
        turn(an, "removed", reason="Trùng lịch")
    refused("activitypointadjustment_took_part", a, lambda: raw_adjust(activity, "an", 1))


def test_a_corrected_mark_takes_the_adjustment_with_it(
    make_activity, add_session, join, mark, session_of, adjust, points
):
    activity = make_activity(session_on=TODAY - 2 * DAY, points=5)
    first, second = session_of(activity), add_session(activity, TODAY - DAY)
    join(activity, "an", "bao")
    for student, given in (("an", 3), ("bao", -3)):
        mark(first, student)
        mark(second, student)
        adjust(activity, student, given)
    mark(second, "bao", "absent")
    assert points("bao") == {"Hội trại xuân": (1, 0)}  # not -3
    mark(first, "an", "absent")
    assert points("an") == {"Hội trại xuân": (1, 3)}
    mark(second, "an", "absent")
    assert points("an") == {}


@pytest.mark.parametrize(
    "constraint,given",
    [
        ("activitypointadjustment_up_to_10", (0,)),
        ("activitypointadjustment_up_to_10", (11,)),
        ("activitypointadjustment_up_to_10", (-11,)),
        ("activitypointadjustment_reason_not_blank", (1, " ")),
    ],
)
def test_an_adjustment_is_up_to_10_with_a_reason(
    a, played, adjust, raw_adjust, refused, constraint, given
):
    activity = played("an")
    adjust(activity, "an", 10)  # enough for -11 to fail by its size alone
    refused(constraint, a, lambda: raw_adjust(activity, "an", *given))


# --- the semester lock ----------------------------------------------------------------------------


def test_a_locked_semester_takes_no_mark_and_no_adjustment(
    a, played, session_of, semester_step, raw_mark, mark, raw_adjust, adjust, refused, points
):
    activity = played("an", "binh")
    semester_step("lock")
    refused(LOCKED, a, partial(raw_mark, session_of(activity), "an", "absent"))
    refused("activitypointadjustment_semester_open", a, lambda: raw_adjust(activity, "an", 1))
    mark(session_of(activity), "binh", "absent")  # 7B is not locked
    semester_step("unlock")
    adjust(activity, "an", 1)
    mark(session_of(activity), "an", "absent")


def test_a_locked_semester_keeps_who_was_there(
    a, played, turn, ask, semester_step, points, refused
):
    activity = played("an")
    [bao] = ask(activity, "bao")
    semester_step("lock")
    with school_scope(a.pk):
        an = Registration.objects.get(activity=activity, student__full_name="An")
    refused(
        "registration_semester_open",
        a,
        lambda: Registration.objects.filter(pk=an.pk).update(status="removed", reason="x"),
    )
    turn(bao, "removed", reason="x")  # was at no session: nothing to lose
    turn(an, "withdrawn")
    with school_scope(a.pk):
        move(activity, "cancelled")
    assert points("an") == {"Hội trại xuân": (1, 5)}


def test_no_session_moves_points_out_of_a_locked_semester_or_into_one(
    a, p, two_terms, played, make_activity, add_session, session_of, semester_step, refused
):
    def new_session(activity, on):
        return lambda: ActivitySession.objects.create(
            school=a, activity=activity, on=on, starts_at=time(8), ends_at=time(11)
        )

    before = played("an", on=TODAY - 12 * DAY, title="hk1")
    after = played("an", on=TODAY - DAY, title="hk2")
    unmarked = make_activity(session_on=TODAY - 12 * DAY, title="unmarked")
    coming = add_session(after, TODAY + DAY)
    semester_step("lock", "hk1")
    closed = "activitysession_semester_open"
    refused(closed, a, new_session(before, TODAY))  # HK I would lose the activity
    refused(closed, a, new_session(before, TODAY - 13 * DAY))  # one more to have been at
    new_session_of_hk2 = add_session(after, TODAY)
    add_session(unmarked, TODAY - 13 * DAY)
    semester_step("lock", "hk2")
    for session in (coming, new_session_of_hk2):
        refused(
            closed,
            a,
            lambda pk=session.pk: ActivitySession.objects.filter(pk=pk).update(on=TODAY - 11 * DAY),
        )


def test_a_session_moved_into_a_locked_semester_is_refused(
    a, two_terms, played, add_session, semester_step, refused
):
    """Its activity ends in the open HK II until the move would end it in HK I."""
    activity = played("an", on=TODAY - 12 * DAY)
    last = add_session(activity, TODAY)
    semester_step("lock", "hk1")
    refused(
        "activitysession_semester_open",
        a,
        lambda: ActivitySession.objects.filter(pk=last.pk).update(on=TODAY - 11 * DAY),
    )


def test_a_session_with_marks_keeps_its_time(a, played, session_of, refused):
    activity = played("an")
    rows = ActivitySession.objects.filter(pk=session_of(activity).pk)
    for fields in ({"on": TODAY + DAY}, {"starts_at": time(7)}, {"ends_at": time(12)}):
        refused("activitysession_marked", a, lambda fields=fields: rows.update(**fields))
    with school_scope(a.pk):
        rows.update(on=TODAY - DAY)  # the editor sends every session back


def test_the_class_the_student_is_rated_in_decides(
    a, played, session_of, change_class, semester_step, raw_mark, mark, refused
):
    activity = played("an")
    change_class("an", TODAY)
    semester_step("lock", klass="7A")
    mark(session_of(activity), "an", "absent")
    semester_step("lock", klass="7B")
    refused(LOCKED, a, partial(raw_mark, session_of(activity), "an"))


def test_a_student_who_left_is_held_by_the_class_they_left(
    a, p, played, session_of, semester_step, raw_mark, refused
):
    activity = played("an")
    with school_scope(a.pk):
        Enrollment.objects.filter(student=p["an"]).update(
            valid_to=TODAY - DAY, reason_ended=Enrollment.ReasonEnded.TRANSFER_OUT
        )
    semester_step("lock")
    refused(LOCKED, a, partial(raw_mark, session_of(activity), "an"))


def test_the_term_of_the_last_session_decides(
    a, two_terms, played, add_session, session_of, semester_step, raw_mark, mark, refused
):
    ended = played("an", on=TODAY - 12 * DAY)
    goes_on = played("an", on=TODAY - 12 * DAY, title="Bóng đá")
    add_session(goes_on, TODAY + DAY)
    semester_step("lock", "hk1")
    refused(LOCKED, a, partial(raw_mark, session_of(ended), "an", "absent"))
    mark(session_of(goes_on), "an", "absent")


# --- grants, audit, other Schools -----------------------------------------------------------------


@pytest.mark.parametrize("table", ["activitymark", "activitypointadjustment"])
@pytest.mark.parametrize("sql", ["DELETE FROM activities_{}", "UPDATE activities_{} SET at = at"])
def test_marks_and_adjustments_are_append_only(a, table, sql):
    with pytest.raises(ProgrammingError, match="permission denied"), school_scope(a.pk):
        with connection.cursor() as cursor:
            cursor.execute(sql.format(table))


def test_the_audit_log_says_who_and_not_how_many_points_or_why(a, p, played, raw_adjust):
    activity = played("an")
    with school_scope(a.pk):
        raw_adjust(activity, "an", 3, "BI-MAT lý do")
        rows = {
            table: AuditEvent.objects.get(target_table=f"activities_{table}").details
            for table in ("activitymark", "activitypointadjustment")
        }
    assert rows["activitymark"]["status"] == "present"
    adjusted = rows["activitypointadjustment"]
    assert adjusted["student_id"] == p["an"].pk
    assert not {"points", "reason"} & set(adjusted)


def test_another_school_sees_none_of_it_and_writes_none(
    schools, p, admin_b, played, adjust, session_of
):
    activity = played("an")
    adjust(activity, "an", 1)
    session = session_of(activity)
    with school_scope(schools[0].pk):
        assert ActivityMark.objects.exists() and ActivityPointAdjustment.objects.exists()
    with school_scope(schools[1].pk), connection.cursor() as cursor:
        assert not (ActivityMark.objects.exists() or ActivityPointAdjustment.objects.exists())
        cursor.execute(
            "SELECT count(*) FROM activity_points(%s, %s::bigint[])", [schools[0].pk, [p["an"].pk]]
        )
        assert cursor.fetchone() == (0,)
    with pytest.raises(IntegrityError), school_scope(schools[1].pk):
        ActivityMark.objects.create(
            school=schools[1], session=session, student=p["an"], status="present", by=p["t1"]
        )


def test_nothing_rates_conduct(a, played, adjust):
    adjust(played("an"), "an", 5)
    with school_scope(a.pk):
        assert not ConductRating.objects.exists()


# --- two at once ----------------------------------------------------------------------------------

LOCK_SQL = (
    "INSERT INTO grades_semesterlockstep"
    " (school_id, school_year_id, term_id, school_class_id, action, by_id, reason)"
    " VALUES (%s, %s, %s, %s, %s, %s, '')"
)
MARK_SQL = (
    "INSERT INTO activities_activitymark (school_id, session_id, student_id, status, by_id)"
    " VALUES (%s, %s, %s, 'absent', %s)"
)


def written(a, write):
    """What came of `write()`: `written`, or the name of the rule that refused it."""

    def run():
        try:
            with school_scope(a.pk):
                write()
        except IntegrityError as error:
            return error.__cause__.diag.constraint_name
        return "written"

    return run


@pytest.fixture
def lockable(semester_step):
    """7A's HK I has its approved books, and is open."""
    semester_step("lock")
    semester_step("unlock")


def lock_params(a, p):
    return [a.pk, p["year"].pk, p["hk1"].pk, p["7A"].pk, "lock", p["t1"].pk]


def test_a_mark_that_waited_for_the_lock_is_refused(
    a, p, played, session_of, raw_mark, lockable, app_conn, lock_wait
):
    session = session_of(played("an"))
    found = behind(
        app_conn,
        lock_wait,
        a,
        LOCK_SQL,
        lock_params(a, p),
        written(a, lambda: raw_mark(session, "an", "absent")),
    )
    assert found == LOCKED


def test_a_lock_waits_for_a_mark(a, p, played, session_of, lockable, app_conn, lock_wait, points):
    session = session_of(played("an"))

    def lock():
        with connection.cursor() as cursor:
            cursor.execute(LOCK_SQL, lock_params(a, p))

    found = behind(
        app_conn,
        lock_wait,
        a,
        MARK_SQL,
        [a.pk, session.pk, p["an"].pk, p["t1"].pk],
        written(a, lock),
    )
    assert found == "written"
    assert points("an") == {}


def test_a_mark_beside_a_student_import_does_not_deadlock(
    a, p, played, session_of, raw_mark, app_conn, lock_wait
):
    """The import takes the student FOR UPDATE, then the enrollment."""
    session = session_of(played("an"))
    found = behind(
        app_conn,
        lock_wait,
        a,
        "SELECT 1 FROM schools_student WHERE id = %s FOR UPDATE",
        [p["an"].pk],
        written(a, lambda: raw_mark(session, "an", "absent")),
        then=("SELECT 1 FROM schools_enrollment WHERE student_id = %s FOR UPDATE", [p["an"].pk]),
    )
    assert found == "written"


def test_a_mark_that_waited_for_a_class_move_is_refused(
    a, p, make_activity, join, session_of, raw_mark, app_conn, lock_wait
):
    """The move holds the enrollment, then takes the student: it is not kept from that."""
    activity = make_activity(session_on=TODAY - DAY, school_class=p["7A"])
    join(activity, "an")
    session = session_of(activity)
    found = behind(
        app_conn,
        lock_wait,
        a,
        "UPDATE schools_enrollment SET valid_to = %s, reason_ended = 'class_change'"
        " WHERE student_id = %s AND valid_to IS NULL",
        [TODAY - 3 * DAY, p["an"].pk],
        written(a, lambda: raw_mark(session, "an")),
        then=(
            "INSERT INTO schools_enrollment"
            " (school_id, student_id, school_year_id, school_class_id, valid_from, reason_started)"
            " VALUES (%s, %s, %s, %s, %s, 'class_change')",
            [a.pk, p["an"].pk, p["year"].pk, p["7B"].pk, TODAY - 2 * DAY],
        ),
    )
    assert found == NO_PLACE


@pytest.mark.parametrize(
    ("first", "then"),
    [
        (
            "SELECT 1 FROM schools_schoolyear WHERE id = %(year)s FOR UPDATE",
            "SELECT 1 FROM schools_enrollment WHERE school_year_id = %(year)s FOR UPDATE",
        ),
        (
            "SELECT 1 FROM schools_student WHERE id = %(waiting)s FOR UPDATE",
            "SELECT 1 FROM schools_student s JOIN schools_enrollment e ON e.student_id = s.id"
            " WHERE s.id IN (%(waiting)s, %(marked)s) FOR UPDATE",
        ),
    ],
    ids=["closing the year", "a student import"],
)
def test_a_removal_that_moves_the_queue_never_deadlocks_with(
    a, p, played, ask, states, app_conn, lock_wait, first, then
):
    """Closing takes the school year, then its enrollments; an import its students by id, and here
    who waits has the lower one."""
    waiting, marked = sorted(("an", "bao"), key=lambda student: p[student].pk)
    activity = played(marked, capacity=1)
    ask(activity, waiting)
    ids = {"year": p["year"].pk, "waiting": p[waiting].pk, "marked": p[marked].pk}

    def remove():
        Registration.objects.filter(activity=activity, student=p[marked]).update(
            status="removed", reason="Trùng lịch"
        )

    found = behind(app_conn, lock_wait, a, first, ids, written(a, remove), then=(then, ids))
    assert found == "written"
    assert states(activity) == {marked.capitalize(): "removed", waiting.capitalize(): "accepted"}


@pytest.mark.parametrize("kind", ["students", "guardians"])
def test_a_sheet_beside_an_import_of_its_students_does_not_deadlock(
    a, p, admin_a, make_activity, join, session_of, app_conn, lock_wait, kind
):
    """The file lists them the other way round than the sheet, which takes its students in the
    order of their ids."""
    activity = make_activity(session_on=TODAY - DAY)
    join(activity, "an", "bao")
    session = session_of(activity)
    first, last = sorted((p["an"], p["bao"]), key=lambda student: student.pk)
    rows = []
    for number, student in ((2, last), (1, first)):
        with school_scope(a.pk):
            Student.objects.filter(pk=student.pk).update(ministry_student_id=f"HS{number}")
        rows.append(
            [f"HS{number}", None, student.full_name, "01/02/2013", "Nam", "7A", None]
            if kind == "students"
            else [f"HS{number}", None, student.full_name, "Trần Thị Bình", "Mẹ", None]
        )
    client = sign_in(A, "admin-a@example.com")
    year = p["year"] if kind == "students" else None
    batch = upload(client, kind, xlsx(kind, rows), year).json()
    assert batch["errors"] == []
    response = behind(
        app_conn,
        lock_wait,
        a,
        MARK_SQL,
        [a.pk, session.pk, first.pk, p["t1"].pk],
        lambda: commit(client, batch["id"]),
        then=(MARK_SQL, [a.pk, session.pk, last.pk, p["t1"].pk]),
    )
    assert response.status_code == 200, response.json()
