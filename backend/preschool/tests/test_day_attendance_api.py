"""The sheet of a Preschool class's day (docs/slices/6-slice-1.md)."""

from datetime import UTC, datetime, time

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from accounts.models import RoleAssignment
from audit.models import AuditEvent
from grades.tests.conftest import behind, lock_wait, second_conn  # noqa: F401
from grades.tests.test_save_cells import in_thread
from preschool.models import DayAttendance
from schools.models import Enrollment, SchoolYear
from schools.tests.factories import make_student, make_subject
from tenancy.rls import school_scope
from testing import A, B, enroll, make_account, member, sign_in
from timetable.models import LeaveRequest
from timetable.tests.test_timetable import teach, teacher

from .conftest import DAY, TODAY, lead

CO1, CO2, CO3, BOARD = (f"{name}@example.com" for name in ("co1", "co2", "co3", "board"))


@pytest.fixture
def day(n):
    """`day(client, marks=None, on=TODAY, klass="Mầm")`: GET the sheet, or PUT the marks."""

    def ask(client, marks=None, on=TODAY, klass="Mầm", host=A):
        pk = n[klass].pk if klass in n else klass
        path = f"/api/preschool/classes/{pk}/days/{on}/attendance/"
        if marks is None:
            return client.get(path, HTTP_HOST=host)
        return client.put(path, {"marks": marks}, content_type="application/json", HTTP_HOST=host)

    return ask


@pytest.fixture
def rows(n):
    """`rows("bong", cun="absent_excused", seen=<a sheet>)`: marks to save, present unless said,
    each expecting what the sheet showed (nothing, without one)."""

    def make(*present, seen=None, **others):
        shown = {s["id"]: s["mark"] for s in seen["students"]} if seen else {}
        return [
            {
                "student": n[name].pk,
                "status": status,
                "arrived_at": None,
                "expected": (shown.get(n[name].pk) or {}).get("at"),
            }
            for name, status in [*((name, "present") for name in present), *others.items()]
        ]

    return make


ALL = ("bong", "cun", "dau")


def shown(response):
    assert response.status_code == 200, response.content
    return {
        s["name"]: s["mark"] and (s["mark"]["status"], s["mark"]["arrived_at"])
        for s in response.json()["students"]
    }


def stored(school):
    with school_scope(school.pk):
        return {m.student_id: m for m in DayAttendance.objects.all()}


def test_a_teacher_takes_the_day_and_reads_it_back(schools, n, day, rows):
    co1 = sign_in(A, CO1)
    empty = day(co1).json()
    assert empty == {
        "school_class": n["Mầm"].pk,
        "class_name": "Mầm",
        "on": str(TODAY),
        "can_take": True,
        "students": [
            {"id": n[key].pk, "name": name, "mark": None, "leave": None, "conditions": []}
            for key, name in (("bong", "Bông"), ("cun", "Cún"), ("dau", "Dâu"))
        ],
    }
    marks = rows("bong", cun="absent_excused", dau="absent_unexcused")
    marks[0]["arrived_at"] = "07:35"
    saved = day(co1, marks)
    expected = {
        "Bông": ("present", "07:35:00"),
        "Cún": ("absent_excused", None),
        "Dâu": ("absent_unexcused", None),
    }
    assert shown(saved) == shown(day(co1)) == expected
    bong = stored(schools[0])[n["bong"].pk]
    assert (bong.by_id, bong.school_class_id, bong.on) == (n["co1"].pk, n["Mầm"].pk, TODAY)
    assert bong.arrived_at == time(7, 35)


def test_the_sheet_holds_exactly_the_children_in_the_class_that_day(schools, n, day, rows):
    co1 = sign_in(A, CO1)
    for on, marks, missing, extra in (
        (TODAY, rows("bong", "cun"), ["dau"], []),
        (TODAY, rows(*ALL, "ech"), [], ["ech"]),  # left
        (TODAY, rows(*ALL, "gau"), [], ["gau"]),  # of another class
        (TODAY, rows(*ALL, "bong"), [], ["bong"]),  # twice
        (TODAY - 4 * DAY, rows(*ALL), [], ["dau"]),  # the day before entry
        (TODAY - 5 * DAY, rows("bong", "cun", "ech"), [], ["ech"]),  # the day after leaving
    ):
        refused = day(co1, marks, on)
        assert (refused.status_code, refused.json()) == (
            400,
            {
                "students": {
                    key: [n[x].pk for x in names]
                    for key, names in (("missing", missing), ("extra", extra))
                }
            },
        )
    assert stored(schools[0]) == {}  # all or nothing
    assert day(co1, rows("bong", "cun", "ech"), TODAY - 6 * DAY).status_code == 200


def test_a_day_that_has_not_come_or_is_closed_or_outside_the_year_is_refused(schools, n, day, rows):
    co1 = sign_in(A, CO1)
    for on, code in (
        (TODAY + DAY, "not_after_today"),
        (TODAY - 8 * DAY, "more_than_7_days_ago"),
        (n["year"].ends_on + DAY, "outside_school_year"),
        (n["year"].starts_on - DAY, "outside_school_year"),
    ):
        refused = day(co1, rows("bong", "cun"), on)
        assert (refused.status_code, refused.json()) == (400, {"on": [code]}), on
    # To read: a day of the year, taken or not, without the right to write.
    for on in (TODAY + DAY, TODAY - 8 * DAY):
        assert day(co1, on=on).json()["can_take"] is False
    assert day(co1, on=n["year"].ends_on + DAY).json() == {"on": ["outside_school_year"]}
    assert day(co1, on="hom-nay").status_code == 400
    assert day(co1, rows("bong", "cun", "ech"), TODAY - 7 * DAY).status_code == 200
    with school_scope(schools[0].pk):  # the last day of the year was yesterday
        SchoolYear.objects.filter(pk=n["year"].pk).update(ends_on=TODAY - DAY)
    assert day(co1, rows(*ALL)).json() == {"on": ["outside_school_year"]}


def test_at_23_30_utc_the_day_is_the_schools(n, day, rows, monkeypatch):
    """23:30 UTC of yesterday is 06:30 of today at the School: today is taken, tomorrow is not."""
    co1 = sign_in(A, CO1)
    eve = TODAY - DAY
    late = datetime(eve.year, eve.month, eve.day, 23, 30, tzinfo=UTC)
    monkeypatch.setattr(timezone, "now", lambda: late)
    assert day(co1).json()["can_take"] is True
    assert day(co1, rows(*ALL)).status_code == 200
    assert day(co1, rows(*ALL), TODAY + DAY).json() == {"on": ["not_after_today"]}


def test_only_a_preschool_class_has_a_day(n, day):
    board = sign_in(A, BOARD)
    for response in (
        day(board, klass="7A"),
        day(sign_in(A, "alice@example.com"), [], klass="7A"),  # its homeroom teacher
    ):
        assert (response.status_code, response.json()) == (
            400,
            {"school_class": ["not_preschool"]},
        )
    assert day(board, klass=0).status_code == 404


def test_a_child_arrives_only_when_present(schools, n, day, rows):
    marks = rows("cun", "dau", bong="absent_excused")
    marks[-1]["arrived_at"] = "07:35"
    refused = day(sign_in(A, CO1), marks)
    assert (refused.status_code, refused.json()) == (
        400,
        {"constraint": ["dayattendance_arrives_when_present"]},
    )
    assert stored(schools[0]) == {}


def test_of_two_teachers_the_second_does_not_undo_the_first(schools, n, day, rows):
    co1, co2 = sign_in(A, CO1), sign_in(A, CO2)
    untaken = day(co2).json()
    assert day(co1, rows("bong", "dau", cun="absent_excused")).status_code == 200
    first = stored(schools[0])

    def refused(response, *names):
        assert (response.status_code, response.json()) == (
            400,
            {"marks": [{"student": n[x].pk, "code": "changed_meanwhile"} for x in names]},
        )

    # co2 still sees an untaken sheet. Only Cún differs from what co1 saved: nothing is written.
    refused(day(co2, rows("bong", "dau", cun="present", seen=untaken)), "cun")
    # Both saw the sheet as taken; each corrects Bông. The row keeps its id: the time tells.
    taken = day(co2).json()
    kept = {"cun": "absent_excused", "dau": "present"}
    assert day(co1, rows(bong="absent_unexcused", seen=taken, **kept)).status_code == 200
    refused(day(co2, rows(bong="absent_excused", seen=taken, **kept)), "bong")
    now = stored(schools[0])
    assert now[n["bong"].pk].status == "absent_unexcused"
    # What is saved again as it is stays as it was, whoever saw what.
    assert day(co2, rows(bong="absent_unexcused", **kept)).status_code == 200
    again = stored(schools[0])
    assert again[n["cun"].pk].at == first[n["cun"].pk].at
    assert again[n["bong"].pk].by_id == n["co1"].pk


TAKE_SQL = """INSERT INTO preschool_dayattendance
  (school_id, student_id, school_class_id, "on", status, by_id, at)
  VALUES (%s, %s, %s, %s, 'absent_excused', %s, now())"""


def test_a_save_that_waited_behind_another_is_changed_meanwhile(
    schools,
    n,
    day,
    rows,
    app_conn,
    lock_wait,  # noqa: F811
):
    a = schools[0]
    co2 = sign_in(A, CO2)
    row = [a.pk, n["bong"].pk, n["Mầm"].pk, TODAY, n["co1"].pk]
    response = behind(app_conn, lock_wait, a, TAKE_SQL, row, lambda: day(co2, rows(*ALL)))
    assert (response.status_code, response.json()) == (
        400,
        {"marks": [{"student": n["bong"].pk, "code": "changed_meanwhile"}]},
    )
    assert set(stored(a)) == {n["bong"].pk}


@pytest.mark.parametrize(
    ("first", "then", "mode"),
    [
        ("schools_schoolyear", "schools_schoolclass", "UPDATE"),
        ("schools_student", "schools_enrollment", "UPDATE"),
        ("schools_enrollment", "schools_student", "SHARE"),
    ],
    ids=["the closing of a year", "the student import", "a class change"],
)
def test_a_save_never_deadlocks_with(
    schools,
    n,
    day,
    rows,
    app_conn,
    lock_wait,  # noqa: F811
    first,
    then,
    mode,
):
    """The other transaction holds the first row, which the save waits for, and then takes the
    second in its own mode: a save that kept it from that would deadlock with it."""
    with school_scope(schools[0].pk):
        held = {
            "schools_schoolyear": n["year"].pk,
            "schools_schoolclass": n["Mầm"].pk,
            "schools_student": n["bong"].pk,
            "schools_enrollment": Enrollment.objects.get(student=n["bong"]).pk,
        }
    client = sign_in(A, CO1)
    app_conn.execute("BEGIN")
    app_conn.execute("SELECT set_config('app.school_id', %s, true)", [str(schools[0].pk)])
    app_conn.execute(f"SELECT 1 FROM {first} WHERE id = %s FOR UPDATE", [held[first]])
    results = {}
    thread = in_thread(lambda: day(client, rows(*ALL)), results, "save")
    try:
        lock_wait()
        app_conn.execute(f"SELECT 1 FROM {then} WHERE id = %s FOR {mode} NOWAIT", [held[then]])
    finally:
        app_conn.execute("ROLLBACK")
        thread.join(10)
    assert results["save"].status_code == 200


def change_class(school, n, student, to, on):
    with school_scope(school.pk):
        Enrollment.objects.filter(student=n[student], valid_to=None).update(
            valid_to=on - DAY, reason_ended=Enrollment.ReasonEnded.CLASS_CHANGE
        )
        Enrollment.objects.create(
            school=school,
            student=n[student],
            school_year=n["year"],
            school_class=n[to],
            valid_from=on,
            reason_started=Enrollment.ReasonStarted.CLASS_CHANGE,
        )


def test_a_mark_follows_a_child_whose_class_changed_since(schools, n, day, rows):
    """Bông is marked in Mầm, then moves to Chồi from today, recorded afterwards."""
    a = schools[0]
    co1, co3 = sign_in(A, CO1), sign_in(A, CO3)
    assert day(co1, rows("cun", "dau", bong="absent_excused")).status_code == 200
    change_class(a, n, "bong", "Chồi", TODAY)
    # Mầm still lists the mark it took and need not send it.
    assert shown(day(co1))["Bông"] == ("absent_excused", None)
    seen = day(co1).json()
    assert day(co1, rows("cun", "dau", seen=seen)).status_code == 200
    # Chồi sees it, and takes it over with its own sheet, changed or not.
    seen = day(co3, klass="Chồi").json()
    assert shown(day(co3, klass="Chồi")) == {"Bông": ("absent_excused", None), "Gấu": None}
    blind = day(co3, rows("bong", "gau"), klass="Chồi")
    assert blind.json() == {"marks": [{"student": n["bong"].pk, "code": "changed_meanwhile"}]}
    taken = day(co3, rows("gau", bong="absent_excused", seen=seen), klass="Chồi")
    assert taken.status_code == 200, taken.content
    assert stored(a)[n["bong"].pk].school_class_id == n["Chồi"].pk
    assert "Bông" not in shown(day(co1))
    assert day(co1, rows("cun", "dau", "bong")).json() == {
        "students": {"missing": [], "extra": [n["bong"].pk]}
    }


def test_the_mark_of_a_child_who_left_since_is_corrected(schools, n, day, rows):
    a = schools[0]
    co1 = sign_in(A, CO1)
    assert day(co1, rows(*ALL)).status_code == 200
    with school_scope(a.pk):  # the leave is recorded afterwards
        Enrollment.objects.filter(student=n["dau"]).update(
            valid_to=TODAY - DAY, reason_ended=Enrollment.ReasonEnded.TRANSFER_OUT
        )
    seen = day(co1).json()
    assert [s["name"] for s in seen["students"]] == ["Bông", "Cún", "Dâu"]
    fixed = day(co1, rows("bong", "cun", dau="absent_unexcused", seen=seen))
    assert shown(fixed)["Dâu"] == ("absent_unexcused", None)


def test_only_an_approved_leave_of_the_day_is_proposed(schools, n, day):
    a = schools[0]
    with school_scope(a.pk):
        for name, first, last, status in (
            ("bong", TODAY, TODAY + DAY, "approved"),
            ("cun", TODAY, TODAY, "waiting"),
            ("dau", TODAY + DAY, TODAY + DAY, "approved"),
        ):
            leave = LeaveRequest.objects.create(
                school=a,
                student=n[name],
                sent_by=n["guardian"],
                from_on=first,
                to_on=last,
                reason="Bé sốt",
            )
            if status == "approved":
                LeaveRequest.objects.filter(pk=leave.pk).update(
                    status=status, decided_by=n["co1"], decided_at=timezone.now()
                )
            if name == "bong":
                asked = leave.pk
    students = {s["name"]: s for s in day(sign_in(A, CO1)).json()["students"]}
    assert students["Bông"]["leave"] == {
        "id": asked,
        "from_on": str(TODAY),
        "to_on": str(TODAY + DAY),
    }
    assert students["Bông"]["mark"] is None  # proposed, not written
    assert students["Cún"]["leave"] is students["Dâu"]["leave"] is None


def test_who_takes_the_day_and_who_reads_it(schools, n, day, rows, admin_a, admin_b):
    a, b = schools
    member(b, make_account("board-b@example.com", display_name="Board B"), "principal_board")
    ended, music = lead(a, "ended@example.com", n["Mầm"]), teacher(a, "music@example.com")
    with school_scope(a.pk):
        RoleAssignment.objects.filter(membership=ended).update(valid_to=TODAY - DAY)
        teach(a, music, make_subject(a, "MUSIC"), n["Mầm"])
    for email in (CO1, CO2):  # both homeroom teachers of the class
        client = sign_in(A, email)
        seen = day(client).json()
        assert seen["can_take"] is True
        assert day(client, rows(*ALL, seen=seen)).status_code == 200
    board = sign_in(A, BOARD)
    assert day(board).json()["can_take"] is False
    assert day(board, rows(*ALL)).status_code == 403
    for who in (
        CO3,
        "alice@example.com",
        "ended@example.com",
        "music@example.com",
        "admin-a@example.com",
        "0912000005",
    ):
        client = sign_in(A, who)
        assert day(client).status_code == 403, who
        assert day(client, rows(*ALL)).status_code == 403, who
    # The class of School A is not there for School B.
    other = sign_in(B, "board-b@example.com")
    assert day(other, host=B).status_code == 404
    with school_scope(b.pk):
        assert not DayAttendance.objects.exists()


def test_a_correction_is_audited_and_the_taking_is_not(schools, n, day, rows):
    a = schools[0]
    co1, co2 = sign_in(A, CO1), sign_in(A, CO2)
    assert day(co1, rows(*ALL)).status_code == 200

    def events():
        with school_scope(a.pk):
            return list(AuditEvent.objects.filter(target_table="preschool_dayattendance"))

    assert events() == []
    seen = day(co2).json()
    assert day(co2, rows("bong", "cun", dau="absent_excused", seen=seen)).status_code == 200
    (event,) = events()
    assert (event.action, event.actor_membership_id) == ("update", n["co2"].pk)
    assert event.details["status"] == ["present", "absent_excused"]
    assert event.details["by_id"] == [n["co1"].pk, n["co2"].pk]


def test_the_query_counts_do_not_grow_with_the_class(schools, n, day, rows):
    a = schools[0]
    co1 = sign_in(A, CO1)

    def counts(on, names):
        """Of reading the sheet, taking it and correcting it whole."""
        found = []
        for status in (None, "present", "absent_excused"):
            marks = status and rows(seen=day(co1, on=on).json(), **dict.fromkeys(names, status))
            with CaptureQueriesContext(connection) as queries:
                assert day(co1, marks, on).status_code == 200
            found.append(len(queries))
        return found

    before = counts(TODAY, ALL)
    more = [f"b{number}" for number in range(25)]
    with school_scope(a.pk):
        for name in more:
            n[name] = make_student(a, name)
            enroll(a, n[name], n["Mầm"])
    assert counts(TODAY - DAY, [*ALL, *more]) == before
