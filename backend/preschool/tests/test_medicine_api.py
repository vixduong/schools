"""Medicine a Guardian asks for and who gave it (docs/slices/6-slice-2.md)."""

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext

from accounts.models import RoleAssignment
from audit.models import AuditEvent
from config.observability import JsonFormatter
from grades.tests.conftest import behind, lock_wait, second_conn  # noqa: F401
from grades.tests.test_save_cells import in_thread
from notices.models import Notice
from preschool.models import DayAttendance, MedicineGiven, MedicineRequest
from schools.models import Enrollment, GuardianLink
from schools.tests.factories import make_student
from tenancy.rls import school_scope
from testing import A, B, enroll, make_account, member, sign_in

from .conftest import AUNT, DAY, FATHER, MOTHER, OTHER, TODAY, lead, soon
from .test_day_attendance_api import change_class
from .test_day_log_api import BOARD, CO1, CO2, CO3, SECRET, ok, refusal

WORDS = {"medicine": "Siro ho", "dose": "5 ml", "when_to_give": "sau bữa trưa"}


@pytest.fixture
def medicine(family, ask):
    """`medicine(client)`: the child's requests in the portal; with fields, sends one for today."""

    def request(client, student="bong", host=A, **fields):
        path = f"portal/children/{family[student].pk}/medicine/"
        body = {"from_on": str(TODAY), "to_on": str(TODAY), **WORDS, **fields} if fields else None
        return ask(client, path, body, host=host)

    return request


@pytest.fixture
def withdraw(family, ask):
    def request(client, pk, student="bong"):
        path = f"portal/children/{family[student].pk}/medicine/{pk}/withdraw/"
        return ask(client, path, {})

    return request


@pytest.fixture
def give(ask):
    def request(client, pk, on=TODAY, host=A, **fields):
        body = {"on": str(on), "time": "00:00", "was_given": True, "note": "", "corrects": None}
        return ask(client, f"preschool/medicine/{pk}/given/", {**body, **fields}, host=host)

    return request


@pytest.fixture
def to_give(family, ask):
    """`to_give(client)`: the medicine of the class's day."""

    def request(client, on=TODAY, klass="Mầm", host=A):
        return ask(client, f"preschool/classes/{family[klass].pk}/days/{on}/medicine/", host=host)

    return request


@pytest.fixture
def asked(medicine):
    """The mother's request for Bông, for today."""
    return ok(medicine(sign_in(A, MOTHER), dose="5 ml"), 201)["id"]


def stored(school):
    with school_scope(school.pk):
        return [(g.request_id, g.on, g.by_id) for g in MedicineGiven.objects.order_by("id")]


def test_a_guardian_asks_and_sees_who_gave_it_and_when(schools, family, medicine, give, to_give):
    mother, father, co1 = (sign_in(A, who) for who in (MOTHER, FATHER, CO1))
    last = str(TODAY + 13 * DAY)
    sent = ok(medicine(mother, to_on=last), 201)
    request = {
        "id": sent["id"],
        "from_on": str(TODAY),
        "to_on": last,
        **WORDS,
        "status": "open",
        "withdrawn_at": None,
        "in_force": True,
    }
    assert sent == {**request, "given": []}
    listed = {
        **request,
        "student": family["bong"].pk,
        "student_name": "Bông",
        "guardian_name": "Mẹ của Bông",
    }
    assert ok(to_give(co1)) == [{**listed, "given": []}]
    given = ok(give(co1, sent["id"], time="00:05", note="Uống hết"), 201)
    assert given == {
        "id": given["id"],
        "on": str(TODAY),
        "time": "00:05:00",
        "was_given": True,
        "note": "Uống hết",
        "corrects": None,
        "corrected": False,
        "by_name": CO1,
    }
    assert ok(to_give(co1)) == [{**listed, "given": [given]}]
    assert stored(schools[0]) == [(sent["id"], TODAY, family["co1"].pk)]
    for parent in (mother, father):
        assert ok(medicine(parent)) == [{**request, "given": [given]}]
    # Tomorrow it is to be given again.
    assert ok(to_give(co1, TODAY + DAY)) == [{**listed, "given": []}]
    assert ok(to_give(co1, TODAY + 14 * DAY)) == []


def test_a_request_is_from_today_for_at_most_14_days_of_a_preschool_child(
    schools, family, medicine
):
    mother = sign_in(A, MOTHER)
    for fields, rule in (
        ({"from_on": str(TODAY - DAY)}, "medicinerequest_from_today"),
        ({"to_on": str(TODAY + 14 * DAY)}, "medicinerequest_at_most_14_days"),
        ({"to_on": str(TODAY - DAY)}, "medicinerequest_to_on_after_from_on"),
    ):
        refusal(medicine(mother, **fields), {"constraint": [rule]})
    for word in WORDS:
        refused = medicine(mother, **{word: "  "})
        assert (refused.status_code, list(refused.json())) == (400, [word])
    with school_scope(schools[0].pk):
        for name in ("an", "ech"):
            GuardianLink.objects.create(
                school=schools[0],
                membership=family["guardian"],
                student=family[name],
                relation="mother",
                valid_from=TODAY - DAY,
            )
    refusal(medicine(mother, "an", dose="1"), {"constraint": ["medicinerequest_preschool_class"]})
    assert ok(medicine(mother, "an")) == []
    assert medicine(mother, "ech", dose="1").status_code == 404  # left the School
    # One tap too many does not make it twice.
    ok(medicine(mother, dose="5 ml"), 201)
    refusal(medicine(mother, dose="5 ml"), {"constraint": ["medicinerequest_not_sent_twice"]})
    ok(medicine(mother, when_to_give="sau giấc ngủ"), 201)


def test_the_same_medicine_for_days_that_overlap_is_refused_before_it_is_written(
    family, medicine, withdraw
):
    mother, father = sign_in(A, MOTHER), sign_in(A, FATHER)
    first = ok(medicine(mother, to_on=str(TODAY + 2 * DAY)), 201)["id"]
    with CaptureQueriesContext(connection) as queries:
        refusal(
            medicine(father, to_on=str(TODAY + 4 * DAY)),
            {"constraint": ["medicinerequest_not_sent_twice"]},
        )
    # Not left to the database, whose log would keep the words of what it refuses.
    assert not [q for q in queries.captured_queries if "INSERT INTO" in q["sql"]]
    ok(medicine(father, from_on=str(TODAY + 3 * DAY), to_on=str(TODAY + 4 * DAY)), 201)
    ok(withdraw(mother, first))
    ok(medicine(father, to_on=str(TODAY + 2 * DAY)), 201)


def test_medicine_is_given_only_in_the_period_to_a_child_who_is_present(
    schools, family, medicine, asked, give
):
    co1 = sign_in(A, CO1)
    cun = ok(medicine(sign_in(A, OTHER), "cun", dose="1"), 201)["id"]
    refusal(give(co1, cun), {"constraint": ["medicinegiven_child_is_present"]})
    refusal(give(co1, asked, TODAY - DAY), {"constraint": ["medicinegiven_in_the_period"]})
    refusal(give(co1, asked, TODAY + DAY), {"constraint": ["medicinegiven_not_in_the_future"]})
    for missing in ("on", "time"):
        refused = give(co1, asked, **{missing: None})
        assert (refused.status_code, list(refused.json())) == (400, [missing])
    with school_scope(schools[0].pk):  # nobody has taken today's attendance
        DayAttendance.objects.filter(student=family["bong"], on=TODAY).update(
            status="absent_unexcused"
        )
    refusal(give(co1, asked), {"constraint": ["medicinegiven_child_is_present"]})
    assert stored(schools[0]) == []


def test_medicine_is_given_once_a_day_whoever_records_it(schools, family, asked, give):
    ok(give(sign_in(A, CO1), asked), 201)
    twice = {"constraint": ["medicinegiven_once_per_request_day"]}
    for who in (CO1, CO2, BOARD):
        refusal(give(sign_in(A, who), asked, time="00:01"), twice)
    assert len(stored(schools[0])) == 1


def test_a_giving_recorded_by_mistake_is_corrected_and_both_sides_are_told(
    family, asked, medicine, withdraw, give, to_give
):
    mother, co1, co2 = (sign_in(A, who) for who in (MOTHER, CO1, CO2))

    def shown():
        [staff], [portal] = ok(to_give(co1)), ok(medicine(mother))
        assert staff["given"] == portal["given"]
        return staff["given"]

    refusal(give(co1, asked, was_given=False), {"constraint": ["medicinegiven_first_is_given"]})
    wrong = ok(give(co1, asked, note="Uống hết"), 201)
    right = ok(give(co2, asked, time="00:01", corrects=wrong["id"]), 201)
    assert (right["corrected"], right["by_name"]) == (True, CO2)
    assert shown() == [right]
    for fields, rule in (
        ({"corrects": wrong["id"]}, "corrected_once"),
        ({}, "once_per_request_day"),
        ({"corrects": 999999}, "corrects_the_requests"),
    ):
        refusal(give(co1, asked, **fields), {"constraint": [f"medicinegiven_{rule}"]})
    refused = give(co1, asked, corrects=2**63)
    assert (refused.status_code, list(refused.json())) == (400, ["corrects"])
    never = ok(give(co1, asked, was_given=False, corrects=right["id"]), 201)
    assert (never["was_given"], shown()) == (False, [never])
    ok(withdraw(mother, asked))
    after = ok(give(co1, asked, corrects=never["id"]), 201)
    assert shown() == [after]


def test_a_giving_corrected_to_another_day_shows_on_both(
    schools, family, medicine, give, to_give, without_rules
):
    co1, yesterday = sign_in(A, CO1), TODAY - DAY
    with without_rules("medicinerequest"), school_scope(schools[0].pk):
        asked = MedicineRequest.objects.create(
            school=schools[0],
            student=family["bong"],
            guardian=family["guardian"],
            from_on=TODAY - 2 * DAY,
            to_on=TODAY,
            **WORDS,
        ).pk
    wrong = ok(give(co1, asked), 201)["id"]
    moved = ok(give(co1, asked, yesterday, corrects=wrong), 201)
    for on, given in ((TODAY, [moved]), (yesterday, [moved]), (TODAY - 2 * DAY, [])):
        assert [r["given"] for r in ok(to_give(co1, on))] == [given]
    assert [r["given"] for r in ok(medicine(sign_in(A, MOTHER)))] == [[moved]]


GIVE_SQL = """INSERT INTO preschool_medicinegiven
  (school_id, request_id, "on", "time", was_given, note, by_id, at)
  VALUES (%s, %s, %s, '00:00', true, '', %s, now())"""
WITHDRAW_SQL = "UPDATE preschool_medicinerequest SET status = 'withdrawn' WHERE id = %s"


def test_two_teachers_at_once_give_it_once(
    schools,
    family,
    asked,
    give,
    app_conn,
    lock_wait,  # noqa: F811
):
    a = schools[0]
    co2 = sign_in(A, CO2)
    row = [a.pk, asked, TODAY, family["co1"].pk]
    asked_of_database = []

    def second():
        with CaptureQueriesContext(connection) as queries:
            response = give(co2, asked, note=SECRET)
        asked_of_database.extend(query["sql"] for query in queries)
        return response

    response = behind(app_conn, lock_wait, a, GIVE_SQL, row, second)
    refusal(response, {"constraint": ["medicinegiven_once_per_request_day"]})
    assert asked_of_database
    assert not [sql for sql in asked_of_database if SECRET in sql]  # its log would keep it
    assert stored(a) == [(asked, TODAY, family["co1"].pk)]


ASK_SQL = """INSERT INTO preschool_medicinerequest (school_id, student_id, guardian_id, from_on,
  to_on, medicine, dose, when_to_give, status) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 'open')"""


def test_a_request_sent_twice_at_once_is_kept_once(
    schools,
    family,
    medicine,
    app_conn,
    lock_wait,  # noqa: F811
):
    father = sign_in(A, FATHER)
    row = [schools[0].pk, family["bong"].pk, family["guardian"].pk, TODAY, TODAY, *WORDS.values()]
    asked_of_database = []

    def second():
        with CaptureQueriesContext(connection) as queries:
            response = medicine(father, **WORDS)
        asked_of_database.extend(query["sql"] for query in queries)
        return response

    response = behind(app_conn, lock_wait, schools[0], ASK_SQL, row, second)
    refusal(response, {"constraint": ["medicinerequest_not_sent_twice"]})
    # Not left to the database, whose log would keep the words of what it refuses.
    assert not [sql for sql in asked_of_database if "INSERT INTO" in sql]
    with school_scope(schools[0].pk):
        assert MedicineRequest.objects.count() == 1


def test_a_giving_that_waited_behind_a_withdrawal_is_refused(
    schools,
    family,
    asked,
    give,
    app_conn,
    lock_wait,  # noqa: F811
):
    co1, late = sign_in(A, CO1), str(soon())
    response = behind(
        app_conn, lock_wait, schools[0], WITHDRAW_SQL, [asked], lambda: give(co1, asked, time=late)
    )
    refusal(response, {"constraint": ["medicinegiven_not_withdrawn"]})
    assert stored(schools[0]) == []


def test_a_request_that_waited_behind_the_end_of_the_link_is_refused(
    schools,
    family,
    medicine,
    app_conn,
    lock_wait,  # noqa: F811
):
    mother = sign_in(A, MOTHER)
    response = behind(
        app_conn,
        lock_wait,
        schools[0],
        "UPDATE schools_guardianlink SET valid_to = %s WHERE membership_id = %s",
        [TODAY - DAY, family["guardian"].pk],
        lambda: medicine(mother, dose="5 ml"),
    )
    refusal(response, {"constraint": ["medicinerequest_guardian_is_linked"]})
    with school_scope(schools[0].pk):
        assert not MedicineRequest.objects.exists()


@pytest.mark.parametrize("path", ["request", "given"])
@pytest.mark.parametrize(
    ("first", "then", "mode"),
    [
        ("schools_schoolyear", "schools_schoolclass", "UPDATE"),
        ("schools_student", "schools_enrollment", "UPDATE"),
        ("schools_enrollment", "schools_student", "SHARE"),
        ("schools_student", "accounts_membership", "UPDATE"),
        ("schools_student", "preschool_dayattendance", "UPDATE"),
        ("accounts_membership", "schools_guardianlink", "UPDATE"),
    ],
    ids=[
        "the closing of a year",
        "the student import",
        "a class change",
        "a student's invitation",
        "a sheet of the day",
        "the deactivation of a member",
    ],
)
def test_no_write_deadlocks_with(
    schools,
    family,
    asked,
    medicine,
    give,
    app_conn,
    lock_wait,  # noqa: F811
    first,
    then,
    mode,
    path,
):
    """As `test_day_attendance_api.test_a_save_never_deadlocks_with`."""
    if path == "given" and first == "accounts_membership":
        pytest.skip("a giving takes the Membership of who gives, not the Guardian's")
    with school_scope(schools[0].pk):
        held = {
            "schools_schoolyear": family["year"].pk,
            "schools_schoolclass": family["Mầm"].pk,
            "schools_student": family["bong"].pk,
            "schools_enrollment": Enrollment.objects.get(student=family["bong"]).pk,
            "accounts_membership": family["guardian"].pk,
            "preschool_dayattendance": DayAttendance.objects.get(
                student=family["bong"], on=TODAY
            ).pk,
            "schools_guardianlink": GuardianLink.objects.get(membership=family["guardian"]).pk,
        }
    mother, co1 = sign_in(A, MOTHER), sign_in(A, CO1)
    write = {
        "request": lambda: medicine(mother, when_to_give="sau giấc ngủ"),
        "given": lambda: give(co1, asked),
    }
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
    assert results["write"].status_code == 201


def test_either_parent_withdraws_and_what_was_given_stays(
    schools, family, asked, medicine, withdraw, give, to_give
):
    mother, father, co1 = (sign_in(A, who) for who in (MOTHER, FATHER, CO1))
    ok(give(co1, asked), 201)
    ungiven = ok(medicine(mother, dose="1", to_on=str(TODAY + DAY)), 201)["id"]
    for pk in (asked, ungiven):
        gone = ok(withdraw(father, pk))
        assert (gone["status"], gone["in_force"]) == ("withdrawn", False)
        assert gone["withdrawn_at"]
        assert ok(withdraw(mother, pk)) == gone  # already
    # Nothing more to give; what was given before it is still seen, and recorded.
    left = ok(to_give(co1))
    assert [(r["id"], r["in_force"], len(r["given"])) for r in left] == [
        (asked, False, 1),
        (ungiven, False, 0),
    ]
    late = give(co1, ungiven, time=str(soon()))
    refusal(late, {"constraint": ["medicinegiven_not_withdrawn"]})
    ok(give(co1, ungiven), 201)
    assert ok(to_give(co1, TODAY + DAY)) == []
    assert withdraw(mother, 999999).status_code == 404


def test_a_request_no_longer_holds_once_its_senders_link_has_ended(
    schools, family, medicine, withdraw, give, to_give
):
    mother, father, co1 = (sign_in(A, who) for who in (MOTHER, FATHER, CO1))
    asked = ok(medicine(father, dose="5 ml"), 201)["id"]
    with school_scope(schools[0].pk):
        GuardianLink.objects.filter(membership=family["father"]).update(valid_to=TODAY - DAY)
    [request] = ok(to_give(co1))
    assert (request["status"], request["in_force"]) == ("open", False)  # the teacher asks
    refusal(give(co1, asked), {"constraint": ["medicinegiven_guardian_is_linked"]})
    assert medicine(father).status_code == withdraw(father, asked).status_code == 404
    assert [r["id"] for r in ok(medicine(mother))] == [asked]
    ok(withdraw(mother, asked))


def test_a_request_whose_senders_link_has_ended_does_not_block_the_other_parents(
    schools, family, medicine, give, to_give
):
    mother, father, co1 = (sign_in(A, who) for who in (MOTHER, FATHER, CO1))
    dead = ok(medicine(father, to_on=str(TODAY + DAY)), 201)["id"]
    twice = {"constraint": ["medicinerequest_not_sent_twice"]}
    refusal(medicine(mother, to_on=str(TODAY)), twice)  # still in force
    with school_scope(schools[0].pk):
        GuardianLink.objects.filter(membership=family["father"]).update(valid_to=TODAY - DAY)

    def shown():
        return {r["id"]: (r["status"], r["in_force"]) for r in ok(medicine(mother))}

    assert shown() == {dead: ("open", False)}
    assert medicine(mother, to_on=str(TODAY + 14 * DAY)).status_code == 400
    assert shown() == {dead: ("open", False)}  # a refused one replaces nothing
    new = ok(medicine(mother, to_on=str(TODAY)), 201)["id"]
    assert shown() == {dead: ("withdrawn", False), new: ("open", True)}
    ok(give(co1, new), 201)


def test_who_reaches_a_medicine_request(
    schools, family, asked, medicine, withdraw, give, to_give, admin_a
):
    a, b = schools
    member(b, make_account("board-b@example.com", display_name="Board B"), "principal_board")
    ended = lead(a, "ended@example.com", family["Mầm"])
    with school_scope(a.pk):
        RoleAssignment.objects.filter(membership=ended).update(valid_to=TODAY - DAY)
    for who in (CO1, CO2, BOARD):
        assert [r["id"] for r in ok(to_give(sign_in(A, who)))] == [asked]
    for who in (
        CO3,
        "alice@example.com",
        "ended@example.com",
        "admin-a@example.com",
        MOTHER,
        OTHER,
    ):
        client = sign_in(A, who)
        for response in (to_give(client), give(client, asked)):
            assert response.status_code == 403, who
            assert "Siro" not in response.content.decode()
    for who in (AUNT, OTHER, CO1, BOARD, "admin-a@example.com"):
        client = sign_in(A, who)
        for response in (medicine(client), medicine(client, dose="1"), withdraw(client, asked)):
            assert response.status_code == 404, who
    # Through their own child, the Guardian of another does not reach it.
    assert withdraw(sign_in(A, OTHER), asked, "cun").status_code == 404
    other = sign_in(B, "board-b@example.com")
    assert to_give(other, host=B).status_code == give(other, asked, host=B).status_code == 404
    assert give(sign_in(A, CO1), 999999).status_code == 404
    refusal(to_give(sign_in(A, BOARD), klass="7A"), {"school_class": ["not_preschool"]})


def test_a_class_a_child_has_left_reads_no_medicine_of_theirs(
    schools, family, asked, give, to_give, without_rules
):
    with without_rules("medicinerequest"), school_scope(schools[0].pk):  # of yesterday, in Mầm
        MedicineRequest.objects.create(
            school=schools[0],
            student=family["bong"],
            guardian=family["guardian"],
            from_on=TODAY - DAY,
            to_on=TODAY - DAY,
            **WORDS,
        )
    assert len(ok(to_give(sign_in(A, CO1), TODAY - DAY))) == 1
    change_class(schools[0], family, "bong", "Chồi", TODAY)
    co1, co3 = sign_in(A, CO1), sign_in(A, CO3)
    for on in (TODAY - DAY, TODAY, TODAY + DAY):
        assert ok(to_give(co1, on)) == []
    assert give(co1, asked).status_code == 403
    assert [r["id"] for r in ok(to_give(co3, klass="Chồi"))] == [asked]
    ok(give(co3, asked), 201)


def test_no_word_of_a_request_reaches_the_audit_log_a_notice_a_log_line_or_a_refused_statement(
    schools, family, medicine, withdraw, give, to_give, caplog
):
    mother, co1 = sign_in(A, MOTHER), sign_in(A, CO1)
    secret = dict.fromkeys(WORDS, SECRET)
    asked = ok(medicine(mother, **secret), 201)["id"]
    with CaptureQueriesContext(connection) as refused:
        for fields in (
            {"from_on": str(TODAY - DAY)},
            {"to_on": str(TODAY + 14 * DAY)},
            {"to_on": str(TODAY - DAY)},
        ):
            answer = medicine(mother, **{**secret, **fields})
            assert (answer.status_code, SECRET in answer.content.decode()) == (400, False)
        for on in (TODAY + DAY, TODAY - DAY):
            assert give(co1, asked, on, note=SECRET).status_code == 400
    assert not [q for q in refused.captured_queries if SECRET in q["sql"]]
    assert medicine(mother, **secret).status_code == 400  # sent twice
    ok(give(co1, asked, note=SECRET), 201)
    ok(to_give(co1))
    ok(withdraw(mother, asked))
    with school_scope(schools[0].pk):
        events = list(
            AuditEvent.objects.filter(target_table__startswith="preschool_medicine").order_by("id")
        )
        assert not Notice.objects.exists()
        reads = AuditEvent.objects.filter(action="child_health.view")
        assert [(e.target_id, e.details) for e in reads] == [(family["Mầm"].pk, {"on": str(TODAY)})]
    assert [(e.target_table, e.action, e.actor_membership_id) for e in events] == [
        ("preschool_medicinerequest", "insert", family["guardian"].pk),
        ("preschool_medicinegiven", "insert", family["co1"].pk),
        ("preschool_medicinerequest", "update", family["guardian"].pk),
    ]
    for event in events:
        hidden = {*WORDS, "note", "was_given", "student_id"}
        assert not hidden & set(event.details), event.details
    assert not [r for r in caplog.records if SECRET in JsonFormatter().format(r)]


def test_the_query_count_does_not_grow_with_the_class(schools, family, medicine, to_give):
    a = schools[0]
    ok(medicine(sign_in(A, MOTHER), dose="5 ml"), 201)
    co1 = sign_in(A, CO1)

    def count(requests):
        with CaptureQueriesContext(connection) as queries:
            assert len(ok(to_give(co1))) == requests
        return len(queries)

    one = count(1)
    with school_scope(a.pk):
        for number in range(30):
            child = make_student(a, f"b{number}")
            enroll(a, child, family["Mầm"])
            GuardianLink.objects.create(
                school=a,
                membership=family["guardian"],
                student=child,
                relation="other",
                valid_from=TODAY - DAY,
            )
            MedicineRequest.objects.create(
                school=a,
                student=child,
                guardian=family["guardian"],
                from_on=TODAY,
                to_on=TODAY,
                **WORDS,
            )
    assert count(31) == one
