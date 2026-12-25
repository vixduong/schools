"""The daily log of a class, its sending, health notes, and what a Guardian sees of them
(docs/slices/6-slice-2.md)."""

import json

import pytest
from django.core import mail
from django.db import connection
from django.test.utils import CaptureQueriesContext

from accounts.models import RoleAssignment
from audit.models import AuditEvent
from config.observability import JsonFormatter
from grades.tests.conftest import behind, lock_wait, second_conn  # noqa: F401
from grades.tests.test_save_cells import in_thread
from notices.models import Notice
from preschool.models import DayLog, DayLogCorrection, DayLogRelease, HealthNote
from schools.models import Enrollment, GuardianLink
from schools.tests.factories import make_student, make_subject
from tenancy.rls import school_scope
from testing import A, B, enroll, make_account, member, sign_in
from timetable.tests.test_timetable import teach, teacher

from .conftest import AUNT, DAY, FATHER, MOTHER, OTHER, TODAY, lead
from .test_day_attendance_api import change_class

CO1, CO2, CO3, BOARD = (f"{name}@example.com" for name in ("co1", "co2", "co3", "board"))
BLANK = {"meal": "", "sleep_minutes": None, "toilet": "", "mood": "", "note": ""}
GOOD = {"meal": "all", "sleep_minutes": 90, "toilet": "normal", "mood": "happy", "note": "Ngoan"}
SECRET = "BÍMẬT"
MONTH = f"{TODAY:%Y-%m}"


@pytest.fixture
def log(family, ask):
    """`log(client)`: the class's day; `log(client, {"bong": {...}}, seen=<a day>)` saves these
    children's logs, each expecting what the day showed (nothing sent and no log, without one)."""

    def request(client, given=None, seen=None, on=TODAY, klass="Mầm", host=A):
        path = f"preschool/classes/{family[klass].pk}/days/{on}/log/"
        if given is None:
            return ask(client, path, host=host)
        shown = {s["id"]: s["log"] for s in seen["students"]} if seen else {}
        logs = [
            {
                "student": family[name].pk,
                **BLANK,
                **values,
                "expected": (shown.get(family[name].pk) or {}).get("at"),
                "sent": (shown.get(family[name].pk) or {}).get("sent", False),
            }
            for name, values in given.items()
        ]
        body = {"sent": bool(seen and seen["sent"]), "logs": logs}
        return ask(client, path, body, "put", host)

    return request


@pytest.fixture
def send(family, ask):
    def request(client, on=TODAY, klass="Mầm"):
        return ask(client, f"preschool/classes/{family[klass].pk}/days/{on}/log/send/", {})

    return request


@pytest.fixture
def note(family, ask):
    """`note(client, "bong", text="…")`: writes a health note, of midnight today unless said."""

    def request(client, student="bong", host=A, **fields):
        body = {"on": str(TODAY), "time": "00:00", "text": "Sốt nhẹ", "corrects": None, **fields}
        pk = family[student].pk
        return ask(client, f"preschool/students/{pk}/health-notes/", body, host=host)

    return request


@pytest.fixture
def days(family, ask):
    """`days(client)`: the month of Bông (or another child) as the portal gives it."""

    def request(client, student="bong", month=MONTH, host=A):
        path = f"portal/children/{family[student].pk}/days/?month={month}"
        return ask(client, path, host=host)

    return request


def ok(response, status=200):
    assert response.status_code == status, response.content
    return response.json()


def refusal(response, body, status=400):
    assert (response.status_code, response.json()) == (status, body)


def values_of(found):
    return found and {name: found[name] for name in BLANK}


def shown(day):
    return {s["name"]: values_of(s["log"]) for s in day["students"]}


def today_of(month):
    return next((day for day in month["days"] if day["on"] == str(TODAY)), None)


def test_a_teacher_writes_the_class_and_reads_it_back(family, log):
    co1 = sign_in(A, CO1)
    empty = ok(log(co1))
    assert empty == {
        "school_class": family["Mầm"].pk,
        "class_name": "Mầm",
        "on": str(TODAY),
        "can_write": True,
        "sent": None,
        "students": [
            {
                "id": family[key].pk,
                "name": name,
                "attendance": attendance,
                "log": None,
                "health_notes": [],
                "conditions": [],
            }
            for key, name, attendance in (
                ("bong", "Bông", "present"),
                ("cun", "Cún", "absent_excused"),
                ("dau", "Dâu", "present"),
            )
        ],
    }
    # The absent child is left out; an empty row leaves nothing behind.
    saved = ok(log(co1, {"bong": GOOD, "dau": BLANK}))
    assert shown(saved) == shown(ok(log(co1))) == {"Bông": GOOD, "Cún": None, "Dâu": None}
    bong = saved["students"][0]["log"]
    assert (bong["by_name"], bong["corrected"]) == ("co1@example.com", False)


def test_a_log_is_only_of_the_children_in_the_class_that_day(schools, family, log):
    co1 = sign_in(A, CO1)
    for given, extra, on in (
        ({"bong": GOOD, "gau": GOOD}, "gau", TODAY),  # of another class
        ({"bong": GOOD, "ech": GOOD}, "ech", TODAY - 5 * DAY),  # the day after leaving
        ({"bong": GOOD, "dau": GOOD}, "dau", TODAY - 4 * DAY),  # the day before entry
    ):
        body = {"students": {"missing": [], "extra": [family[extra].pk]}}
        refusal(log(co1, given, on=on), body)
    with school_scope(schools[0].pk):
        assert not DayLog.objects.exists()  # all or nothing


def test_values_outside_what_a_log_knows_are_refused(family, log):
    co1 = sign_in(A, CO1)
    for field, value in (
        ("meal", "half"),
        ("sleep_minutes", 301),
        ("sleep_minutes", -1),
        ("toilet", "odd"),
        ("mood", "sad"),
        ("note", "x" * 501),
    ):
        refused = log(co1, {"bong": {field: value}})
        assert refused.status_code == 400
        assert list(refused.json()["logs"]["0"]) == [field]


def test_a_day_to_come_or_closed_or_of_another_level_is_neither_written_nor_sent(family, log, send):
    co1, alice = sign_in(A, CO1), sign_in(A, "alice@example.com")
    year = family["year"]
    for on, code in (
        (TODAY + DAY, "not_after_today"),
        (TODAY - 8 * DAY, "more_than_7_days_ago"),
        (year.ends_on + DAY, "outside_school_year"),
    ):
        refusal(log(co1, {"bong": GOOD}, on=on), {"on": [code]})
        refusal(send(co1, on), {"on": [code]})
    assert ok(log(co1, on=TODAY - 8 * DAY))["can_write"] is False
    for response in (log(alice, klass="7A"), log(alice, {}, klass="7A"), send(alice, klass="7A")):
        refusal(response, {"school_class": ["not_preschool"]})
    assert ok(log(co1, {"bong": GOOD}, on=TODAY - 7 * DAY))


def test_of_two_teachers_the_second_does_not_write_over_the_first(family, log):
    co1, co2 = sign_in(A, CO1), sign_in(A, CO2)
    unwritten = ok(log(co2))
    ok(log(co1, {"bong": GOOD}))
    changed = {"logs": [{"student": family["bong"].pk, "code": "changed_meanwhile"}]}
    refusal(log(co2, {"bong": {"note": "Quấy"}, "dau": GOOD}, seen=unwritten), changed)
    assert shown(ok(log(co1))) == {"Bông": GOOD, "Cún": None, "Dâu": None}
    written = ok(log(co2))
    ok(log(co1, {"bong": {**GOOD, "note": "Rất ngoan"}}, seen=written))
    refusal(log(co2, {"bong": {**GOOD, "note": "Quấy"}}, seen=written), changed)
    # What is saved again as it is stays as it was, whoever saw what.
    ok(log(co2, {"bong": {**GOOD, "note": "Rất ngoan"}}))
    assert ok(log(co1))["students"][0]["log"]["by_name"] == CO1


def test_a_guardian_sees_the_day_only_once_it_is_sent(family, log, send, days):
    co1, mother = sign_in(A, CO1), sign_in(A, MOTHER)
    ok(log(co1, {"bong": GOOD, "dau": GOOD}))
    unsent = ok(days(mother))
    assert unsent == {"month": MONTH, "days": []}  # not even that there is one
    sent = ok(send(co1))
    assert sent["sent"]["by_name"] == CO1
    [day] = ok(days(mother))["days"]
    assert day["on"] == str(TODAY)
    assert values_of(day["log"]) == GOOD
    assert (day["log"]["by_name"], day["log"]["corrected"]) == (CO1, False)
    assert day["health_notes"] == []
    assert ok(days(sign_in(A, FATHER))) == ok(days(mother))
    # Another day of the class, and another class's day, are not sent with it.
    ok(log(co1, {"bong": {"note": SECRET}}, on=TODAY - DAY))
    ok(log(sign_in(A, CO3), {"gau": {"note": SECRET}}, klass="Chồi"))
    for month in {MONTH, f"{TODAY - DAY:%Y-%m}"}:
        assert SECRET not in json.dumps(ok(days(mother, month=month)), ensure_ascii=False)
    assert ok(send(sign_in(A, CO2)))["sent"] == sent["sent"]  # sent once, by the first


def test_a_change_after_the_sending_is_a_correction_the_family_is_told_of(
    schools, family, log, send, days
):
    co1, co2, mother = sign_in(A, CO1), sign_in(A, CO2), sign_in(A, MOTHER)
    ok(log(co1, {"bong": GOOD}))
    draft = ok(log(co2))
    sent = ok(send(co1))
    # Whoever still sees a draft does not publish with a save.
    refusal(log(co2, {"bong": {"note": "Quấy"}}, seen=draft), {"sent": ["changed_meanwhile"]})
    better = {**GOOD, "meal": "some", "note": "Ăn ít"}
    fixed = ok(log(co2, {"bong": better, "dau": {"note": "Quên ghi"}}, seen=sent))
    assert shown(fixed) == {
        "Bông": better,
        "Cún": None,
        "Dâu": {**BLANK, "note": "Quên ghi"},
    }
    seen = today_of(ok(days(mother)))["log"]
    assert values_of(seen) == better
    assert (seen["corrected"], seen["by_name"]) == (True, CO2)
    # Again from what was sent: the first correction is not lost; saved as it is, it adds none.
    changed = {"logs": [{"student": family["bong"].pk, "code": "changed_meanwhile"}]}
    refusal(log(co1, {"bong": {**GOOD, "note": "Khác"}}, seen=sent), changed)
    ok(log(co1, {"bong": better}, seen=fixed))
    last = {**better, "note": "Ăn ít, ngủ sâu"}
    ok(log(co1, {"bong": last}, seen=fixed))
    assert values_of(today_of(ok(days(mother)))["log"]) == last
    with school_scope(schools[0].pk):
        assert DayLog.objects.get(student=family["bong"]).note == "Ngoan"  # what was sent stands
        assert DayLogCorrection.objects.count() == 2


def test_a_blank_log_is_not_shown_to_the_family_until_it_is_corrected(family, log, send, days):
    co1, mother = sign_in(A, CO1), sign_in(A, MOTHER)
    draft = ok(log(co1, {"bong": GOOD}))
    ok(log(co1, {"bong": BLANK}, seen=draft))
    sent = ok(send(co1))
    assert ok(days(mother))["days"] == []
    awake = {**BLANK, "sleep_minutes": 0}
    seen = ok(log(co1, {"bong": awake}, seen=sent))
    assert values_of(today_of(ok(days(mother)))["log"]) == awake
    ok(log(co1, {"bong": BLANK}, seen=seen))
    assert today_of(ok(days(mother)))["log"]["corrected"] is True  # taken back


def test_a_log_follows_a_child_whose_class_changed_since(schools, family, log, send, days):
    """Bông's log is a draft in Mầm, then a move to Chồi from today is recorded."""
    co1, co3, mother = sign_in(A, CO1), sign_in(A, CO3), sign_in(A, MOTHER)
    ok(log(co1, {"bong": GOOD, "dau": GOOD}))
    change_class(schools[0], family, "bong", "Chồi", TODAY)
    seen = ok(log(co3, klass="Chồi"))
    assert shown(seen) == {"Bông": GOOD, "Gấu": None}
    sent = ok(send(co3, klass="Chồi"))  # still Mầm's: not sent with Chồi's
    assert ok(days(mother))["days"] == []
    ok(log(co3, {"bong": GOOD}, seen=sent, klass="Chồi"))
    assert values_of(today_of(ok(days(mother)))["log"]) == GOOD
    assert "Bông" not in shown(ok(log(co1)))


def test_a_log_sent_with_the_class_a_child_has_left_is_not_changed_unawares(
    schools, family, log, send, days
):
    """Bông's log was sent with Mầm's day; Chồi's own day is not sent."""
    co1, co3, mother = sign_in(A, CO1), sign_in(A, CO3), sign_in(A, MOTHER)
    ok(log(co1, {"bong": GOOD}))
    change_class(schools[0], family, "bong", "Chồi", TODAY)
    draft = ok(log(co3, klass="Chồi"))
    ok(send(co1))
    better = {**GOOD, "note": "Ăn ít"}
    changed = {"logs": [{"student": family["bong"].pk, "code": "changed_meanwhile"}]}
    refusal(log(co3, {"bong": better}, seen=draft, klass="Chồi"), changed)
    assert values_of(today_of(ok(days(mother)))["log"]) == GOOD
    seen = ok(log(co3, klass="Chồi"))
    assert (seen["sent"], seen["students"][0]["log"]["sent"]) == (None, True)
    ok(log(co3, {"bong": better}, seen=seen, klass="Chồi"))
    after = today_of(ok(days(mother)))["log"]
    assert (values_of(after), after["corrected"]) == (better, True)
    assert "sent" not in after


SEND_SQL = """INSERT INTO preschool_daylogrelease (school_id, school_class_id, "on", by_id, at)
  VALUES (%s, %s, %s, %s, now())"""


def test_a_save_that_waited_behind_the_sending_publishes_nothing(
    schools,
    family,
    log,
    app_conn,
    lock_wait,  # noqa: F811
):
    a = schools[0]
    co2 = sign_in(A, CO2)
    row = [a.pk, family["Mầm"].pk, TODAY, family["co1"].pk]
    response = behind(
        app_conn, lock_wait, a, SEND_SQL, row, lambda: log(co2, {"bong": {"note": SECRET}})
    )
    refusal(response, {"sent": ["changed_meanwhile"]})
    with school_scope(a.pk):
        assert not DayLog.objects.exists()


def test_a_save_that_waited_behind_a_leave_writes_nothing_of_the_child(
    schools,
    family,
    log,
    app_conn,
    lock_wait,  # noqa: F811
):
    co1 = sign_in(A, CO1)
    asked_of_database = []

    def save():
        with CaptureQueriesContext(connection) as queries:
            response = log(co1, {"bong": {"note": SECRET}})
        asked_of_database.extend(query["sql"] for query in queries)
        return response

    leave = """UPDATE schools_enrollment SET valid_to = %s, reason_ended = 'class_change'
      WHERE student_id = %s"""
    row = [TODAY - DAY, family["bong"].pk]
    response = behind(app_conn, lock_wait, schools[0], leave, row, save)
    refusal(response, {"students": {"missing": [], "extra": [family["bong"].pk]}})
    assert asked_of_database
    assert not [sql for sql in asked_of_database if SECRET in sql]  # its log would keep it


@pytest.mark.parametrize("path", ["log", "send", "note"])
@pytest.mark.parametrize(
    ("first", "then", "mode"),
    [
        ("schools_schoolyear", "schools_schoolclass", "UPDATE"),
        ("schools_student", "schools_enrollment", "UPDATE"),
        ("schools_enrollment", "schools_student", "SHARE"),
    ],
    ids=["the closing of a year", "the student import", "a class change"],
)
def test_no_write_deadlocks_with(
    schools,
    family,
    log,
    send,
    note,
    app_conn,
    lock_wait,  # noqa: F811
    first,
    then,
    mode,
    path,
):
    """As `test_day_attendance_api.test_a_save_never_deadlocks_with`."""
    if path == "send" and first != "schools_schoolyear":
        pytest.skip("a sending reads no child")
    with school_scope(schools[0].pk):
        held = {
            "schools_schoolyear": family["year"].pk,
            "schools_schoolclass": family["Mầm"].pk,
            "schools_student": family["bong"].pk,
            "schools_enrollment": Enrollment.objects.get(student=family["bong"]).pk,
        }
    client = sign_in(A, CO1)
    write = {"log": lambda: log(client, {"bong": GOOD}), "send": lambda: send(client)}
    write["note"] = lambda: note(client)
    app_conn.execute("BEGIN")
    app_conn.execute("SELECT set_config('app.school_id', %s, true)", [str(schools[0].pk)])
    app_conn.execute(f"SELECT 1 FROM {first} WHERE id = %s FOR UPDATE", [held[first]])
    results = {}
    thread = in_thread(write[path], results, "write")
    try:
        lock_wait()
        app_conn.execute(f"SELECT 1 FROM {then} WHERE id = %s FOR {mode} NOWAIT", [held[then]])
    finally:
        app_conn.execute("ROLLBACK")
        thread.join(10)
    assert results["write"].status_code in (200, 201)


def test_a_health_note_shows_at_once_and_is_corrected_by_another(family, log, note, days):
    co1, co2, mother = sign_in(A, CO1), sign_in(A, CO2), sign_in(A, MOTHER)
    first = ok(note(co1, text="Sốt 38 độ"), 201)
    assert first == {
        "id": first["id"],
        "on": str(TODAY),
        "time": "00:00:00",
        "text": "Sốt 38 độ",
        "corrects": None,
        "corrected": False,
        "by_name": CO1,
    }
    ok(log(co1, {"bong": GOOD}))  # a draft: the note does not wait for it, nor give it away
    assert ok(days(mother))["days"] == [{"on": str(TODAY), "log": None, "health_notes": [first]}]
    assert ok(log(co2))["students"][0]["health_notes"] == [first]
    second = ok(note(co2, text="Sốt 37,8 độ", corrects=first["id"]), 201)
    refusal(
        note(co1, text="Sốt 39 độ", corrects=first["id"]),
        {"constraint": ["healthnote_corrected_once"]},
    )
    both = [{**first, "corrected": True}, second]
    assert today_of(ok(days(mother)))["health_notes"] == both
    assert ok(log(co2))["students"][0]["health_notes"] == both
    refused = note(co1, corrects=2**63)
    assert (refused.status_code, list(refused.json())) == (400, ["corrects"])
    # By the principal board too, never naming another child's note.
    ok(note(sign_in(A, BOARD), text="Đã gọi mẹ"), 201)
    refusal(
        note(co1, "dau", corrects=first["id"]), {"constraint": ["healthnote_corrects_the_childs"]}
    )


def test_a_health_note_corrected_on_another_day_says_so_on_its_own(family, log, note, days):
    co1, mother, yesterday = sign_in(A, CO1), sign_in(A, MOTHER), TODAY - DAY
    first = ok(note(co1, on=str(yesterday)), 201)
    ok(note(co1, corrects=first["id"]), 201)
    corrected = [{**first, "corrected": True}]
    assert ok(log(co1, on=yesterday))["students"][0]["health_notes"] == corrected
    month = ok(days(mother, month=f"{yesterday:%Y-%m}"))
    [day] = [day for day in month["days"] if day["on"] == str(yesterday)]
    assert day["health_notes"] == corrected


NOTE_SQL = """INSERT INTO preschool_healthnote
  (school_id, student_id, "on", "time", text, corrects_id, by_id)
  VALUES (%s, %s, %s, '00:00', 'Sốt 37,8 độ', %s, %s)"""


def test_of_two_corrections_at_once_the_second_is_refused_before_it_is_written(
    schools,
    family,
    note,
    app_conn,
    lock_wait,  # noqa: F811
):
    a = schools[0]
    first = ok(note(sign_in(A, CO1)), 201)["id"]
    co2 = sign_in(A, CO2)
    asked_of_database = []

    def second():
        with CaptureQueriesContext(connection) as queries:
            response = note(co2, text=SECRET, corrects=first)
        asked_of_database.extend(query["sql"] for query in queries)
        return response

    row = [a.pk, family["bong"].pk, TODAY, first, family["co1"].pk]
    response = behind(app_conn, lock_wait, a, NOTE_SQL, row, second)
    refusal(response, {"constraint": ["healthnote_corrected_once"]})
    assert asked_of_database
    assert not [sql for sql in asked_of_database if SECRET in sql]  # its log would keep it


def test_who_writes_and_reads_the_log_and_the_health_notes(
    schools, family, log, send, note, days, admin_a, admin_b
):
    a, b = schools
    member(b, make_account("board-b@example.com", display_name="Board B"), "principal_board")
    ended, music = lead(a, "ended@example.com", family["Mầm"]), teacher(a, "music@example.com")
    with school_scope(a.pk):
        RoleAssignment.objects.filter(membership=ended).update(valid_to=TODAY - DAY)
        teach(a, music, make_subject(a, "MUSIC"), family["Mầm"])
    co1, board = sign_in(A, CO1), sign_in(A, BOARD)
    ok(log(co1, {"bong": {"note": SECRET}}))
    ok(note(co1, text=SECRET), 201)
    seen = ok(log(board))
    assert seen["can_write"] is False
    assert seen["students"][0]["health_notes"][0]["text"] == SECRET
    assert log(board, {"bong": GOOD}).status_code == send(board).status_code == 403
    for who in (
        CO3,
        "alice@example.com",
        "ended@example.com",
        "music@example.com",
        "admin-a@example.com",
        MOTHER,
        OTHER,
    ):
        client = sign_in(A, who)
        for response in (log(client), log(client, {"bong": GOOD}), send(client), note(client)):
            assert response.status_code == 403, who
            assert SECRET not in response.content.decode()
        if who != MOTHER:
            assert days(client).status_code == 404, who
    assert days(sign_in(A, AUNT)).status_code == 404  # a Guardian whose link ended
    other = sign_in(B, "board-b@example.com")
    assert log(other, host=B).status_code == note(other, host=B).status_code == 404
    assert days(other, host=B).status_code == 404


def test_a_class_a_child_has_left_reads_no_health_note_of_theirs(schools, family, log, note):
    co1 = sign_in(A, CO1)
    ok(log(co1, {"bong": GOOD}, on=TODAY - DAY))
    ok(note(co1, on=str(TODAY - DAY), text=SECRET), 201)
    change_class(schools[0], family, "bong", "Chồi", TODAY)
    before = ok(log(co1, on=TODAY - DAY))
    assert shown(before)["Bông"] == GOOD  # the class's day, as its attendance
    assert SECRET not in json.dumps(before, ensure_ascii=False)
    assert note(co1).status_code == 403
    assert note(sign_in(A, CO3)).status_code == 201


def test_a_family_no_longer_reads_the_days_after_the_child_has_left(
    schools, family, log, send, note, days
):
    co1, mother = sign_in(A, CO1), sign_in(A, MOTHER)
    ok(note(co1), 201)
    assert ok(days(mother))["days"]
    with school_scope(schools[0].pk):
        Enrollment.objects.filter(student=family["bong"]).update(
            valid_to=TODAY - DAY, reason_ended=Enrollment.ReasonEnded.TRANSFER_OUT
        )
    assert days(mother).status_code == 404


def test_a_teacher_who_is_a_guardian_reaches_only_the_linked_child(schools, family, days):
    with school_scope(schools[0].pk):
        GuardianLink.objects.create(
            school=schools[0],
            membership=family["co1"],
            student=family["gau"],
            relation="mother",
            valid_from=TODAY - DAY,
        )
    co1 = sign_in(A, CO1)
    assert days(co1, "gau").status_code == 200
    assert days(co1, "bong").status_code == 404  # of the class they lead


def test_a_month_is_asked_for_and_a_bad_one_is_refused(family, note, days):
    co1, mother = sign_in(A, CO1), sign_in(A, MOTHER)
    ok(note(co1, on=str(TODAY - 7 * DAY)), 201)
    before = f"{TODAY - 7 * DAY:%Y-%m}"
    assert [day["on"] for day in ok(days(mother, month=before))["days"]] == [str(TODAY - 7 * DAY)]
    assert ok(days(mother, month="2019-02")) == {"month": "2019-02", "days": []}
    for bad in ("2026", "2026-13", "nay", "2026-01-05", "9999-12"):
        refused = days(mother, month=bad)
        assert (refused.status_code, list(refused.json())) == (400, ["month"]), bad


def test_no_text_or_value_reaches_the_audit_log_a_notice_a_log_line_or_a_refused_statement(
    schools, family, log, send, note, caplog
):
    a = schools[0]
    co1 = sign_in(A, CO1)
    given = {"meal": "some", "toilet": "unusual", "mood": "upset", "note": SECRET}
    with CaptureQueriesContext(connection) as refused:
        for corrects, on in ((999999, TODAY), (None, TODAY + DAY), (None, TODAY - 8 * DAY)):
            answer = note(co1, text=SECRET, corrects=corrects, on=str(on))
            assert answer.status_code == 400
            assert SECRET not in answer.content.decode()
        assert log(co1, {"bong": given, "gau": given}).status_code == 400
        assert log(co1, {"bong": {**given, "meal": SECRET}}).status_code == 400
    # What the database refuses it logs, with the statement: the text was never sent to it.
    assert not [q for q in refused.captured_queries if SECRET in q["sql"]]
    drafted = ok(log(co1, {"bong": given}))
    ok(log(co1, {"bong": {**given, "note": SECRET * 2}}, seen=drafted))
    sent = ok(send(co1))
    ok(log(co1, {"bong": {**given, "note": SECRET * 3}}, seen=sent))
    ok(note(co1, text=SECRET), 201)
    ok(log(co1))
    with school_scope(a.pk):
        events = list(AuditEvent.objects.filter(target_table__startswith="preschool_"))
        assert not Notice.objects.exists()
    assert {(e.target_table, e.action) for e in events} == {
        ("preschool_daylog", "update"),
        ("preschool_daylogrelease", "insert"),
        ("preschool_daylogcorrection", "insert"),
        ("preschool_healthnote", "insert"),
    }
    for event in events:
        assert not {*BLANK, "text"} & set(event.details), event.details
        assert SECRET not in json.dumps(event.details, ensure_ascii=False)
        if event.target_table == "preschool_healthnote":
            assert "student_id" not in event.details
    assert mail.outbox == []
    assert not [r for r in caplog.records if SECRET in JsonFormatter().format(r)]


def test_a_read_of_health_notes_is_logged_without_the_child(schools, family, log, note):
    co1, board = sign_in(A, CO1), sign_in(A, BOARD)
    ok(log(board))  # nothing to read yet

    def reads():
        with school_scope(schools[0].pk):
            return [
                (e.actor_membership_id, e.target_table, e.target_id, e.details)
                for e in AuditEvent.objects.filter(action="child_health.view")
            ]

    assert reads() == []
    ok(note(co1), 201)
    ok(log(board))
    [(reader, table, target, details)] = reads()
    assert reader != family["co1"].pk
    assert (table, target, details) == (
        "schools_schoolclass",
        family["Mầm"].pk,
        {"on": str(TODAY)},
    )


def test_the_query_counts_do_not_grow_with_the_class(schools, family, log, send, note):
    a = schools[0]
    co1 = sign_in(A, CO1)

    def counts(on, names):
        """Of reading the day, writing it, changing it, sending it and correcting it whole."""
        found = []

        def count(request):
            with CaptureQueriesContext(connection) as queries:
                answer = ok(request())
            found.append(len(queries))
            return answer

        for name in names[:2]:
            ok(note(co1, name, on=str(on)), 201)
        seen = count(lambda: log(co1, on=on))
        for text in ("a", "b"):
            seen = count(lambda s=seen, t=text: log(co1, dict.fromkeys(names, {"note": t}), s, on))
        seen = count(lambda: send(co1, on))
        count(lambda: log(co1, dict.fromkeys(names, {"note": "c"}), seen, on))
        return found

    names = ["bong", "cun", "dau"]
    before = counts(TODAY, names)
    more = [f"b{number}" for number in range(27)]
    with school_scope(a.pk):
        for name in more:
            family[name] = make_student(a, name)
            enroll(a, family[name], family["Mầm"])
    assert counts(TODAY - DAY, [*names, *more]) == before


def test_a_month_of_days_takes_the_same_queries(schools, family, log, send, note, days):
    co1, mother = sign_in(A, CO1), sign_in(A, MOTHER)

    def count():
        with CaptureQueriesContext(connection) as queries:
            ok(days(mother))
        return len(queries)

    def day(on):
        ok(log(co1, {"bong": GOOD}, on=on))
        sent = ok(send(co1, on))
        ok(log(co1, {"bong": {"note": "b"}}, seen=sent, on=on))
        ok(note(co1, on=str(on)), 201)

    day(TODAY)
    one = count()
    for ago in range(1, 8):
        day(TODAY - ago * DAY)
    assert count() == one
    with school_scope(schools[0].pk):
        assert DayLogRelease.objects.count() == HealthNote.objects.count() == 8
