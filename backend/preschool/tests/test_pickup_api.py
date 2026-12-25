"""Children going home, for the teachers of the class (docs/slices/6-slice-5.md)."""

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext

from accounts.models import Account, RoleAssignment
from audit.models import AuditEvent
from grades.tests.conftest import behind
from grades.tests.test_save_cells import in_thread
from preschool.models import Collector, DayAttendance, DayPermission, HandOver, PickupBar
from schools.models import Enrollment, GuardianLink
from schools.tests.factories import make_preschool_class, make_student, make_subject
from tenancy.rls import school_scope
from testing import A, B, enroll, make_account, member, owner_role, sign_in
from timetable.tests.test_timetable import teach, teacher

from .conftest import DAY, TODAY, lead
from .pickup import FATHER, MOTHER, NEIGHBOUR, PHONE, guardian_of, present
from .test_day_attendance_api import BOARD, CO1, CO2, CO3

TEACHER = "0912000009"


@pytest.fixture
def pickup(door):
    """`pickup(client)`: the class's sheet; with fields, hands over a child (Bông unless said)."""

    def ask(client, on=TODAY, klass="Mầm", host=A, **body):
        path = f"/api/preschool/classes/{door[klass].pk}/days/{on}/pickup/"
        if not body:
            return client.get(path, HTTP_HOST=host)
        body = {"student": door["bong"].pk, **body}
        return client.post(path, body, content_type="application/json", HTTP_HOST=host)

    return ask


def ok(response, status=200):
    assert response.status_code == status, response.content
    return response.json()


def refusal(response, body):
    assert (response.status_code, response.json()) == (400, body)


MAY_NOT = {"constraint": ["handover_may_collect"]}


def stored(school):
    with school_scope(school.pk):
        return HandOver.objects.count()


def child(response, name="Bông"):
    [found] = [c for c in ok(response)["children"] if c["name"] == name]
    return found


def test_the_sheet_shows_who_may_collect_each_child_today(schools, door, rows, pickup):
    with school_scope(schools[0].pk):
        listed = rows.collector(photo="1/collectors/x.jpg")
        later = rows.collector(name="Bà Bảy", from_on=TODAY + DAY)
        off = rows.collector(name="Bà Tám")
        Collector.objects.filter(pk=off.pk).update(ended_on=TODAY, ended_by=door["mother"])
        fathers = rows.collector(name="Bà Chín", added_by=door["father"])
        both = rows.collector(name="Bà Mười", added_by=door["father"], from_on=TODAY + DAY)
        permission = rows.permission()
        rows.permission(name="Chú Năm", on=TODAY + DAY)
        gone = rows.permission(name="Chú Sáu", given_by=door["father"])
        bar = rows.bar(guardian=door["father"], document="1/pickup-bars/x.pdf")
    body = ok(pickup(sign_in(A, CO1)))
    assert {key: value for key, value in body.items() if key != "children"} == {
        "school_class": door["Mầm"].pk,
        "class_name": "Mầm",
        "on": str(TODAY),
        "is_today": True,
        "can_record": True,
    }
    assert [(c["name"], c["status"]) for c in body["children"]] == [
        ("Bông", "present"),
        ("Cún", "absent_excused"),
        ("Dâu", "present"),
    ]

    def shown(row, **more):
        person = {"id": row.pk, "name": row.name, "phone": row.phone}
        listed = {"relation": "Bà ngoại", "has_photo": False, "from_on": str(TODAY)}
        listed |= {"same_name_as_barred": False, "ask_the_school": False}
        return {**person, **listed, **more}

    assert body["children"][0] == {
        "id": door["bong"].pk,
        "name": "Bông",
        "status": "present",
        "hand_over": None,
        "taken_back": None,
        "bars": [
            {
                "id": bar.pk,
                "who": "Bố của bé",
                "guardian": door["father"].pk,
                "from_on": str(TODAY),
                "has_document": True,
            }
        ],
        "guardians": [
            {
                "id": door["father"].pk,
                "name": "Bố của Bông",
                "relation": "father",
                "phone": FATHER,
                "may_collect": False,
                "former": False,
                "same_name_as_barred": False,
            },
            {
                "id": door["mother"].pk,
                "name": "Mẹ của Bông",
                "relation": "mother",
                "phone": MOTHER,
                "may_collect": True,
                "former": False,
                "same_name_as_barred": False,
            },
        ],
        "collectors": [
            shown(later, from_on=str(TODAY + DAY), may_collect=False),
            shown(fathers, may_collect=False, ask_the_school=True),
            # Barred and yet to begin: that day will not make them welcome.
            shown(both, from_on=str(TODAY + DAY), may_collect=False, ask_the_school=True),
            shown(listed, has_photo=True, may_collect=True),
        ],
        "permissions": [
            {
                "id": permission.pk,
                "name": "Chú Tư",
                "phone": permission.phone,
                "given_by_name": "Mẹ của Bông",
                "same_name_as_barred": False,
            }
        ],
    }
    # What the sheet says is what the database holds.
    co1 = sign_in(A, CO1)
    for person in ({"guardian": door["father"].pk}, {"collector": later.pk}):
        refusal(pickup(co1, **person), MAY_NOT)
    for person in ({"collector": fathers.pk}, {"permission": gone.pk}):
        refusal(pickup(co1, **person), MAY_NOT)
    ok(pickup(co1, permission=permission.pk), 201)
    assert child(pickup(co1))["permissions"] == []  # used


def test_the_sheet_agrees_about_somebody_barred_whom_others_named(schools, door, rows, pickup):
    """The father, by his phone. By his name alone, with another phone, the teacher is warned and
    nothing is refused."""
    with school_scope(schools[0].pk):
        named = rows.collector(name="Ba nó", phone=FATHER)
        hidden = rows.permission(name="Ba nó", phone=FATHER)
        fathers = rows.collector(name="bo  cua BÔNG")
        described = rows.permission(name="Lê Ba")
        rows.collector(name="Bà Sáu")
        rows.bar(guardian=door["father"], who="Bố của bé")
        rows.bar(who="Ông Lê Ba, hàng xóm")
    co1 = sign_in(A, CO1)
    sheet = child(pickup(co1))
    told = {c["name"]: (c["may_collect"], c["same_name_as_barred"]) for c in sheet["collectors"]}
    assert told == {
        "Ba nó": (False, False),
        "bo  cua BÔNG": (True, True),
        "Bà Sáu": (True, False),
    }
    assert [(p["name"], p["same_name_as_barred"]) for p in sheet["permissions"]] == [
        ("Lê Ba", True)
    ]
    for person in ({"collector": named.pk}, {"permission": hidden.pk}):
        refusal(pickup(co1, **person), MAY_NOT)
    first = ok(pickup(co1, collector=fathers.pk), 201)
    ok(pickup(co1, permission=described.pk, corrects=first["id"]), 201)


def test_a_guardian_named_like_somebody_barred_is_marked(schools, door, rows, pickup):
    """Not the barred one themselves: that they may not collect is said of them already."""
    with school_scope(schools[0].pk):
        rows.bar(guardian=door["father"])
        rows.bar(who="mẹ của bông, theo quyết định của tòa")
    told = {
        g["name"]: (g["may_collect"], g["same_name_as_barred"])
        for g in child(pickup(sign_in(A, CO1)))["guardians"]
    }
    assert told == {"Bố của Bông": (False, False), "Mẹ của Bông": (True, True)}


@pytest.mark.parametrize("how", ["bar", "link"])
def test_a_former_guardian_is_in_the_sheet_while_barred(schools, door, rows, pickup, how):
    co1 = sign_in(A, CO1)
    assert "Cô của Bông" not in {g["name"] for g in child(pickup(co1))["guardians"]}
    with school_scope(schools[0].pk):
        if how == "bar":
            rows.bar(guardian=door["aunt"])
        else:
            GuardianLink.objects.filter(membership=door["aunt"]).update(may_collect=False)
    [aunt] = [g for g in child(pickup(co1))["guardians"] if g["name"] == "Cô của Bông"]
    assert (aunt["id"], aunt["former"], aunt["may_collect"]) == (door["aunt"].pk, True, False)


def test_an_id_no_row_can_have_is_refused(door, pickup):
    co1 = sign_in(A, CO1)
    for field in ("student", "guardian", "collector", "permission", "corrects"):
        for number in (2**63, 0):
            answer = pickup(co1, **{"guardian": door["mother"].pk, field: number})
            assert (answer.status_code, list(answer.json())) == (400, [field])


def test_a_child_is_handed_over_and_the_record_corrected(schools, door, rows, pickup):
    co1, co2 = sign_in(A, CO1), sign_in(A, CO2)
    with school_scope(schools[0].pk):
        listed = rows.collector()
    first = ok(pickup(co1, guardian=door["mother"].pk), 201)
    assert first == {
        "id": first["id"],
        "on": str(TODAY),
        "time": first["time"],
        "kind": "guardian",
        "name": "Mẹ của Bông",
        "by_name": CO1,
        "was_handed_over": True,
        "corrects": None,
    }
    assert child(pickup(co2))["hand_over"] == first
    refusal(pickup(co2, collector=listed.pk), {"constraint": ["handover_once_per_child_day"]})
    second = ok(pickup(co2, collector=listed.pk, corrects=first["id"]), 201)
    assert (second["kind"], second["name"], second["corrects"], second["by_name"]) == (
        "collector",
        "Bà Sáu",
        first["id"],
        CO2,
    )
    assert child(pickup(co1))["hand_over"] == second
    refusal(
        pickup(co1, guardian=door["father"].pk, corrects=first["id"]),
        {"constraint": ["handover_corrected_once"]},
    )
    assert stored(schools[0]) == 2


def test_a_hand_over_recorded_by_mistake_is_taken_back_and_a_real_one_follows(
    schools, door, rows, pickup
):
    co1, co2 = sign_in(A, CO1), sign_in(A, CO2)
    with school_scope(schools[0].pk):
        permission = rows.permission().pk
    first = ok(pickup(co1, permission=permission), 201)
    assert child(pickup(co1))["permissions"] == []
    back = ok(pickup(co2, was_handed_over=False, corrects=first["id"]), 201)
    assert back == {
        "id": back["id"],
        "on": str(TODAY),
        "time": back["time"],
        "kind": None,
        "name": None,
        "by_name": CO2,
        "was_handed_over": False,
        "corrects": first["id"],
    }
    sheet = child(pickup(co1))
    assert (sheet["hand_over"], sheet["taken_back"]) == (None, back)  # still to be collected
    assert [p["id"] for p in sheet["permissions"]] == [permission]  # nobody came with it
    # A real one names the row that took the first back; what a first one is asked, it is asked.
    refusal(pickup(co1, guardian=door["neighbour"].pk, corrects=back["id"]), MAY_NOT)
    refusal(
        pickup(co1, was_handed_over=False, corrects=back["id"]),
        {"constraint": ["handover_takes_one_back"]},
    )
    real = ok(pickup(co1, permission=permission, corrects=back["id"]), 201)
    sheet = child(pickup(co2))
    assert (sheet["hand_over"], sheet["taken_back"]) == (real, None)
    # The family sees all three.
    told = sign_in(A, MOTHER).get(f"/api/portal/children/{door['bong'].pk}/handovers/", HTTP_HOST=A)
    assert ok(told) == [real, back, first]


def test_nobody_else_is_recorded_as_the_collector(schools, door, rows, pickup):
    a, b = schools
    with school_scope(a.pk):
        off = rows.collector(name="Bà Bảy")
        Collector.objects.filter(pk=off.pk).update(ended_on=TODAY, ended_by=door["mother"])
        people = [
            {"guardian": door["neighbour"].pk},  # of another child
            {"guardian": door["aunt"].pk},  # no longer one
            {"guardian": door["co1"].pk},
            {"collector": rows.collector(student="cun", added_by=door["neighbour"]).pk},
            {"collector": off.pk},
            {"collector": rows.collector(name="Bà Tám", from_on=TODAY + DAY).pk},
            {"collector": 999999},
            {"permission": rows.permission(on=TODAY + DAY).pk},
            {"permission": rows.permission(student="cun", given_by=door["neighbour"]).pk},
            {"permission": 999999},
        ]
    # Those of another School, each really there.
    with school_scope(b.pk):
        there = make_student(b, "Bê")
        enroll(b, there, make_preschool_class(b))
    parent = guardian_of(b, "0912000099", "Mẹ của Bê", there)
    with school_scope(b.pk):
        words = {"school": b, "student": there, "name": "Bà Bê", "phone": PHONE}
        people += [
            {"guardian": parent.pk},
            {
                "collector": Collector.objects.create(
                    **words, relation="Bà", added_by=parent, from_on=TODAY
                ).pk
            },
            {"permission": DayPermission.objects.create(**words, given_by=parent, on=TODAY).pk},
        ]
    co1 = sign_in(A, CO1)
    for person in people:
        assert pickup(co1, **person).json() == MAY_NOT, person
    assert stored(a) == 0


def test_only_a_child_of_the_class_who_is_present_is_handed_over_and_only_today(
    schools, door, pickup
):
    co1, mother = sign_in(A, CO1), door["mother"].pk
    refusal(
        pickup(co1, student=door["cun"].pk, guardian=door["neighbour"].pk),
        {"constraint": ["handover_child_is_present"]},
    )
    for name in ("gau", "ech", "an"):  # of another class, left, of a Primary one
        refusal(pickup(co1, student=door[name].pk, guardian=mother), {"student": ["not_in_class"]})
    for on in (TODAY - DAY, TODAY + DAY):
        refusal(pickup(co1, on, guardian=mother), {"constraint": ["handover_is_today"]})
    refusal(pickup(co1, corrects=None), {"constraint": ["handover_names_one"]})
    assert pickup(co1, klass="7A").status_code == 403
    refusal(pickup(sign_in(A, BOARD), klass="7A"), {"school_class": ["not_preschool"]})
    assert stored(schools[0]) == 0


def test_another_day_shows_who_collected_and_no_phone(schools, door, rows, pickup):
    co1 = sign_in(A, CO1)
    with school_scope(schools[0].pk):
        rows.collector(), rows.permission(on=TODAY + DAY), rows.bar()
    for on in (TODAY - DAY, TODAY + DAY):
        sheet = ok(pickup(co1, on))
        assert (sheet["is_today"], sheet["can_record"]) == (False, False)
        for found in sheet["children"]:
            for key in ("guardians", "collectors", "permissions", "bars"):
                assert found[key] == [], key


def test_who_hands_over_and_who_reads_the_sheet(schools, door, pickup, admin_a, admin_b):
    a, b = schools
    ended, music = lead(a, "ended@example.com", door["Mầm"]), teacher(a, "music@example.com")
    member(b, make_account("board-b@example.com", display_name="Board B"), "principal_board")
    with school_scope(a.pk):
        RoleAssignment.objects.filter(membership=ended).update(valid_to=TODAY - DAY)
        teach(a, music, make_subject(a, "MUSIC"), door["Mầm"])
    mother = {"guardian": door["mother"].pk}
    board = sign_in(A, BOARD)
    assert ok(pickup(board))["can_record"] is False
    assert pickup(board, **mother).status_code == 403
    others = (CO3, "alice@example.com", "ended@example.com", "music@example.com")
    for who in (*others, "admin-a@example.com", MOTHER, FATHER, NEIGHBOUR):
        client = sign_in(A, who)
        assert pickup(client).status_code == 403, who
        assert pickup(client, **mother).status_code == 403, who
    assert pickup(sign_in(B, "board-b@example.com"), host=B).status_code == 404
    assert stored(a) == 0
    ok(pickup(sign_in(A, CO2), **mother), 201)


# --- two connections ------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("change", "person"),
    [
        ("permission withdrawn", "permission"),
        ("taken off the list", "collector"),
        ("link ended", "guardian"),
        ("link ended", "permission"),
        ("may not collect", "guardian"),
        ("may not collect", "collector"),
        ("deactivated", "guardian"),
        ("deactivated", "permission"),
        ("barred", "guardian"),
        ("barred", "collector"),
        ("barred", "permission"),
        ("marked absent", "guardian"),
    ],
)
def test_what_changed_a_moment_before_the_hand_over_counts(
    schools, door, rows, pickup, app_conn, lock_wait, change, person
):
    a, mother = schools[0], door["mother"].pk
    with school_scope(a.pk):
        ids = {"guardian": mother, "collector": rows.collector().pk}
        ids["permission"] = rows.permission().pk
    link = "UPDATE schools_guardianlink SET {} WHERE membership_id = %s"
    sql, params = {
        "permission withdrawn": (
            "UPDATE preschool_daypermission SET withdrawn_at = now() WHERE id = %s",
            [ids["permission"]],
        ),
        "taken off the list": (
            "UPDATE preschool_collector SET ended_on = %s, ended_by_id = %s WHERE id = %s",
            [TODAY, mother, ids["collector"]],
        ),
        "link ended": (link.format("valid_to = %s"), [TODAY - DAY, mother]),
        "may not collect": (link.format("may_collect = false"), [mother]),
        "deactivated": (
            "UPDATE accounts_membership SET status = 'inactive' WHERE id = %s",
            [mother],
        ),
        "barred": (
            "INSERT INTO preschool_pickupbar"
            " (school_id, student_id, who, guardian_id, document, from_on)"
            " VALUES (%s, %s, 'x', %s, '', %s)",
            [a.pk, door["bong"].pk, mother, TODAY],
        ),
        "marked absent": (
            "UPDATE preschool_dayattendance SET status = 'absent_excused' WHERE student_id = %s",
            [door["bong"].pk],
        ),
    }[change]
    co1 = sign_in(A, CO1)
    answer = behind(
        app_conn, lock_wait, a, sql, params, lambda: pickup(co1, **{person: ids[person]})
    )
    rule = "handover_child_is_present" if change == "marked absent" else "handover_may_collect"
    refusal(answer, {"constraint": [rule]})
    assert stored(a) == 0


@pytest.mark.parametrize("person", ["collector", "permission"])
def test_who_is_named_and_was_barred_a_moment_before_is_refused(
    schools, door, rows, pickup, app_conn, lock_wait, person
):
    a = schools[0]
    with school_scope(a.pk):
        make = getattr(rows, person)
        named = make(name="Chú Ba", phone=FATHER).pk
    sql = "UPDATE schools_guardianlink SET may_collect = false WHERE membership_id = %s"
    co1 = sign_in(A, CO1)
    answer = behind(
        app_conn, lock_wait, a, sql, [door["father"].pk], lambda: pickup(co1, **{person: named})
    )
    refusal(answer, MAY_NOT)
    assert stored(a) == 0


HAND_OVER_SQL = """INSERT INTO preschool_handover
  (school_id, student_id, "on", "time", was_handed_over, guardian_id, permission_id, by_id,
   corrects_id)
  VALUES (%s, %s, %s, '00:00', true, %s, %s, %s, %s)"""
TAKE_BACK_SQL = """INSERT INTO preschool_handover
  (school_id, student_id, "on", "time", was_handed_over, by_id, corrects_id)
  VALUES (%s, %s, %s, '00:00', false, %s, %s)"""


@pytest.mark.parametrize("second", ["takes it back too", "corrects it", "hands over after it"])
def test_of_two_teachers_at_once_one_puts_a_mistake_right(
    schools, door, rows, pickup, app_conn, lock_wait, second
):
    a, mother = schools[0], door["mother"]
    ours = [a.pk, door["bong"].pk, TODAY]
    with school_scope(a.pk):
        named = rows.hand_over(guardian=mother)
        if second == "hands over after it":
            named = rows.hand_over(was_handed_over=False, corrects=named)
    if second == "hands over after it":
        sql, row = HAND_OVER_SQL, [*ours, door["father"].pk, None, door["co1"].pk, named.pk]
    else:
        sql, row = TAKE_BACK_SQL, [*ours, door["co1"].pk, named.pk]
    who = {"was_handed_over": False} if second == "takes it back too" else {"guardian": mother.pk}
    co2 = sign_in(A, CO2)
    answer = behind(app_conn, lock_wait, a, sql, row, lambda: pickup(co2, corrects=named.pk, **who))
    refusal(answer, {"constraint": ["handover_corrected_once"]})
    with school_scope(a.pk):
        assert HandOver.objects.filter(corrects=named).count() == 1


@pytest.mark.parametrize("corrects", [False, True])
def test_of_two_teachers_at_once_one_records(
    schools, door, rows, pickup, app_conn, lock_wait, corrects
):
    a = schools[0]
    first = None
    if corrects:
        with school_scope(a.pk):
            first = rows.hand_over(guardian=door["mother"]).pk
    row = [a.pk, door["bong"].pk, TODAY, door["father"].pk, None, door["co1"].pk, first]
    co2 = sign_in(A, CO2)
    answer = behind(
        app_conn,
        lock_wait,
        a,
        HAND_OVER_SQL,
        row,
        lambda: pickup(co2, guardian=door["mother"].pk, corrects=first),
    )
    rule = "handover_corrected_once" if corrects else "handover_once_per_child_day"
    refusal(answer, {"constraint": [rule]})
    assert stored(a) == 1 + corrects


@pytest.mark.parametrize(
    ("first", "then", "mode"),
    [
        ("schools_student", "schools_enrollment", "UPDATE"),
        ("schools_student", "accounts_membership", "UPDATE"),
        ("schools_student", "preschool_dayattendance", "UPDATE"),
        ("accounts_membership", "schools_guardianlink", "UPDATE"),
        ("preschool_dayattendance", "schools_student", "SHARE"),
    ],
    ids=[
        "the student import",
        "a student's invitation",
        "a sheet of the day",
        "the deactivation of a member",
        "a sheet of the day being saved",
    ],
)
@pytest.mark.parametrize("person", ["guardian", "collector", "permission"])
def test_a_hand_over_never_deadlocks_with(
    schools, door, rows, pickup, app_conn, lock_wait, first, then, mode, person
):
    """As `test_day_attendance_api.test_a_save_never_deadlocks_with`."""
    with school_scope(schools[0].pk):
        ids = {"guardian": door["mother"].pk, "collector": rows.collector().pk}
        ids["permission"] = rows.permission().pk
        held = {
            "schools_student": door["bong"].pk,
            "schools_enrollment": Enrollment.objects.get(student=door["bong"]).pk,
            "accounts_membership": door["mother"].pk,
            "preschool_dayattendance": DayAttendance.objects.get(student=door["bong"]).pk,
            "schools_guardianlink": GuardianLink.objects.get(membership=door["mother"]).pk,
        }
    co1 = sign_in(A, CO1)
    app_conn.execute("BEGIN")
    app_conn.execute("SELECT set_config('app.school_id', %s, true)", [str(schools[0].pk)])
    app_conn.execute(f"SELECT 1 FROM {first} WHERE id = %s FOR UPDATE", [held[first]])
    results = {}
    thread = in_thread(lambda: pickup(co1, **{person: ids[person]}), results, "hand-over")
    try:
        lock_wait()
        app_conn.execute(f"SELECT 1 FROM {then} WHERE id = %s FOR {mode} NOWAIT", [held[then]])
    finally:
        app_conn.execute("ROLLBACK")
        thread.join(10)
    assert results["hand-over"].status_code == 201


@pytest.mark.parametrize("who", ["the mother", "somebody with the teacher's own phone"])
def test_a_teacher_who_is_a_guardian_too_never_deadlocks_with_their_deactivation(
    schools, door, rows, pickup, app_conn, lock_wait, who
):
    """It holds their Membership and then ends their links; the hand-over names them as `by`."""
    a, teacher = schools[0], door["co1"]
    with owner_role():
        Account.objects.filter(pk=teacher.account_id).update(phone=TEACHER)
    with school_scope(a.pk):
        fields = {"school": a, "membership": teacher, "student": door["bong"]}
        link = GuardianLink.objects.create(relation="other", valid_from=TODAY, **fields)
        named = {"guardian": door["mother"].pk}
        if who != "the mother":
            named = {"collector": rows.collector(phone=TEACHER).pk}
    co1 = sign_in(A, CO1)
    app_conn.execute("BEGIN")
    app_conn.execute("SELECT set_config('app.school_id', %s, true)", [str(a.pk)])
    app_conn.execute("SELECT 1 FROM accounts_membership WHERE id = %s FOR UPDATE", [teacher.pk])
    results = {}
    thread = in_thread(lambda: pickup(co1, **named), results, "hand-over")
    try:
        lock_wait()
        app_conn.execute(
            "SELECT 1 FROM schools_guardianlink WHERE id = %s FOR UPDATE NOWAIT", [link.pk]
        )
    finally:
        app_conn.execute("ROLLBACK")
        thread.join(10)
    assert results["hand-over"].status_code == 201


# --- what is logged, and how much is asked --------------------------------------------------------


def test_a_reading_with_phones_is_logged_without_a_name(schools, door, pickup):
    co1 = sign_in(A, CO1)
    ok(pickup(co1, TODAY - DAY))  # no phone
    ok(pickup(co1))
    with school_scope(schools[0].pk):
        [event] = AuditEvent.objects.filter(action="pickup.view")
    assert (event.target_id, event.details) == (door["Mầm"].pk, {"on": str(TODAY)})
    assert event.actor_membership_id == door["co1"].pk


def test_the_query_count_does_not_grow_with_the_class(schools, door, rows, pickup):
    a, co1 = schools[0], sign_in(A, CO1)

    def fill(student):
        rows.collector(student=student, added_by=door["mother"])
        rows.permission(student=student)
        rows.bar(student=student)
        rows.hand_over(student=student, guardian=door["mother"])

    def count():
        with CaptureQueriesContext(connection) as queries:
            ok(pickup(co1))
        return len(queries)

    with school_scope(a.pk):
        fill("bong")
    one = count()
    with school_scope(a.pk):
        for number in range(20):
            name = f"b{number}"
            door[name] = make_student(a, name)
            enroll(a, door[name], door["Mầm"])
            GuardianLink.objects.create(
                school=a,
                membership=door["mother"],
                student=door[name],
                relation="mother",
                valid_from=TODAY,
            )
            present(a, door, name)
            fill(name)
        assert PickupBar.objects.count() == 21
    assert count() == one
