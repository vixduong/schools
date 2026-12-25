"""A child's allergies, conditions, diet, height and weight: who reads and writes them, and the
marks on the class's screens (docs/slices/6-slice-3.md)."""

import json
import re

import pytest
from django.core import mail
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from drf_spectacular.generators import SchemaGenerator

from accounts.models import RoleAssignment
from audit.models import AuditEvent
from config.observability import JsonFormatter
from grades.tests.conftest import behind, lock_wait, second_conn  # noqa: F401
from grades.tests.test_save_cells import in_thread
from notices.models import Notice
from preschool.models import DayAttendance, Growth, HealthCondition
from schools.models import Enrollment, GuardianLink
from schools.tests.factories import make_membership, make_student, make_subject
from tenancy.rls import school_scope
from testing import A, B, enroll, make_account, member, owner_role, sign_in
from timetable.tests.test_timetable import teach, teacher

from .conftest import AUNT, DAY, FATHER, MOTHER, OTHER, TODAY, lead
from .test_day_attendance_api import change_class
from .test_day_log_api import BLANK, BOARD, CO1, CO2, CO3, SECRET, ok, refusal

RECORD = "preschool/students/{bong}/health/"
CONDITIONS = "preschool/students/{bong}/conditions/"
GROWTH = "preschool/students/{bong}/growth/"
CLASS_GROWTH = "preschool/classes/{Mầm}/growth/"
MINE = "portal/children/{bong}/health/"
PROPOSE = "portal/children/{bong}/conditions/"
EGG = {"kind": "allergy", "what": "Trứng", "proposed": False}


@pytest.fixture
def api(family, ask):
    """`ask` with the fixture's names in the path: `api(client, RECORD)`."""

    def request(client, path, body=None, method="post", host=A):
        path = path.format(**{key: getattr(value, "pk", value) for key, value in family.items()})
        return ask(client, path, body, method, host)

    return request


def words(**fields):
    egg = {"kind": "allergy", "what": "Trứng", "what_to_do": "Gọi 115", "from_on": str(TODAY)}
    return {**egg, "corrects": None, **fields}


def figures(**fields):
    return {"on": str(TODAY), "height_cm": 101.5, "weight_kg": 15.2, "corrects": None, **fields}


@pytest.fixture
def marks(api):
    """What each child of the class is marked with, the same on the attendance and the log."""

    def read(client, klass="Mầm", on=TODAY):
        attendance, log = (
            ok(api(client, f"preschool/classes/{{{klass}}}/days/{on}/{sheet}/"))["students"]
            for sheet in ("attendance", "log")
        )
        found = {s["name"]: s["conditions"] for s in log}
        for student in attendance:
            assert found.setdefault(student["name"], student["conditions"]) == student["conditions"]
        return found

    return read


# --- on the class's screens -----------------------------------------------------------------------


def test_an_allergy_is_on_the_classs_screens_as_soon_as_it_is_written(family, api, marks):
    co1, co2, board = (sign_in(A, who) for who in (CO1, CO2, BOARD))
    assert marks(co2) == {"Bông": [], "Cún": [], "Dâu": []}
    ok(api(co1, CONDITIONS, words()), 201)
    ok(api(board, CONDITIONS, words(kind="diet", what="Không thịt bò")), 201)
    beef = {"kind": "diet", "what": "Không thịt bò", "proposed": False}
    for client in (co1, co2, board):
        # As it stands now, on whichever day's sheet.
        for on in (TODAY, TODAY - DAY, TODAY - 5 * DAY, TODAY + DAY):
            assert marks(client, on=on)["Bông"] == [EGG, beef]
    # On the sheets a save answers with, too.
    log = {"student": family["bong"].pk, **BLANK, "note": "Ngoan", "expected": None, "sent": False}
    path = f"preschool/classes/{{Mầm}}/days/{TODAY}/"
    saved = ok(api(co2, path + "log/", {"sent": False, "logs": [log]}, "put"))
    assert saved["students"][0]["conditions"] == [EGG, beef]
    sent = ok(api(co2, path + "log/send/", {}))
    assert sent["students"][0]["conditions"] == [EGG, beef]
    seen = ok(api(co2, path + "attendance/"))["students"]
    taken = [
        {"student": s["id"], "status": "present", "arrived_at": None, "expected": s["mark"]["at"]}
        for s in seen
    ]
    saved = ok(api(co2, path + "attendance/", {"marks": taken}, "put"))
    assert saved["students"][0]["conditions"] == [EGG, beef]


def test_a_corrected_allergy_takes_the_place_of_the_old_one_and_both_stay_on_record(
    family, api, marks
):
    co1, co2 = sign_in(A, CO1), sign_in(A, CO2)
    first = ok(api(co1, CONDITIONS, words()), 201)
    assert first == {
        "id": first["id"],
        "kind": "allergy",
        "what": "Trứng",
        "what_to_do": "Gọi 115",
        "from_on": str(TODAY),
        "corrects": None,
        "proposed": False,
        "by_name": CO1,
        "accepted_by_name": CO1,
        "ended_on": None,
        "ended_by_name": None,
    }
    second = ok(api(co2, CONDITIONS, words(what="Trứng và sữa", corrects=first["id"])), 201)
    assert marks(co1)["Bông"] == [{**EGG, "what": "Trứng và sữa"}]
    ended = {**first, "ended_on": str(TODAY), "ended_by_name": CO2}
    record = ok(api(co1, RECORD))
    assert record == {
        "id": family["bong"].pk,
        "name": "Bông",
        "can_write": True,
        "conditions": [second, ended],
        "growth": [],
    }
    # Of two who correct one, the second is told, and nothing is lost.
    refusal(
        api(co1, CONDITIONS, words(what="Sữa", corrects=first["id"])),
        {"constraint": ["healthcondition_corrects_one_in_force"]},
    )
    refusal(
        api(co1, CONDITIONS.replace("bong", "dau"), words(corrects=second["id"])),
        {"constraint": ["healthcondition_corrects_one_in_force"]},
    )
    assert marks(co1)["Bông"] == [{**EGG, "what": "Trứng và sữa"}]


def test_an_allergy_ended_by_mistake_says_who_ended_it_and_is_written_again(schools, api, marks):
    co1, co2 = sign_in(A, CO1), sign_in(A, CO2)
    first = ok(api(co1, CONDITIONS, words()), 201)
    end = f"preschool/conditions/{first['id']}/end/"
    for client in (co2, co1):  # once is enough
        assert api(client, end, {}).status_code == 204
    assert marks(co1)["Bông"] == []
    [ended] = ok(api(co1, RECORD))["conditions"]
    assert ended == {**first, "ended_on": str(TODAY), "ended_by_name": CO2}
    refusal(
        api(co1, f"preschool/conditions/{first['id']}/accept/", {}),
        {"constraint": ["healthcondition_ended_once"]},
    )
    ok(api(co1, CONDITIONS, words()), 201)
    assert marks(co1)["Bông"] == [EGG]
    with school_scope(schools[0].pk):
        events = AuditEvent.objects.filter(target_table="preschool_healthcondition")
        assert events.filter(action="update", target_id=first["id"]).count() == 1


def test_what_a_guardian_says_is_shown_at_once_until_staff_accept_it(family, api, marks):
    mother, father, co1 = (sign_in(A, who) for who in (MOTHER, FATHER, CO1))
    mine = ok(api(mother, PROPOSE, words()), 201)
    assert mine == {
        "id": mine["id"],
        "kind": "allergy",
        "what": "Trứng",
        "what_to_do": "Gọi 115",
        "from_on": str(TODAY),
        "proposed": True,
        "ended_on": None,
    }
    assert marks(co1)["Bông"] == [{**EGG, "proposed": True}]
    assert ok(api(father, MINE))["conditions"] == [mine]
    [told] = ok(api(co1, RECORD))["conditions"]
    assert (told["by_name"], told["accepted_by_name"]) == ("Mẹ của Bông", None)
    for _ in range(2):  # once is enough
        assert api(co1, f"preschool/conditions/{mine['id']}/accept/", {}).status_code == 204
    assert marks(co1)["Bông"] == [EGG]
    assert ok(api(mother, MINE))["conditions"] == [{**mine, "proposed": False}]
    # A Guardian takes the place of nothing the School has: `corrects` is not theirs to send.
    ok(api(mother, PROPOSE, words(what="Sữa", corrects=mine["id"])), 201)
    assert [m["what"] for m in marks(co1)["Bông"]] == ["Trứng", "Sữa"]
    for path, status in (
        (f"preschool/conditions/{mine['id']}/end/", 404),
        (CONDITIONS, 403),
        (GROWTH, 403),
    ):
        assert api(mother, path, words()).status_code == status


def test_what_is_wrong_with_a_condition_is_said_without_its_words(family, api):
    co1, mother = sign_in(A, CO1), sign_in(A, MOTHER)
    for client, path in ((co1, CONDITIONS), (mother, PROPOSE)):
        for fields, field in (
            ({"what": " "}, "what"),
            ({"what": SECRET * 41}, "what"),
            ({"what_to_do": SECRET * 201}, "what_to_do"),
            ({"kind": "other"}, "kind"),
            ({"from_on": "hôm qua"}, "from_on"),
            ({"from_on": str(TODAY + DAY)}, "constraint"),
        ):
            refused = api(client, path, words(**fields))
            assert (refused.status_code, list(refused.json())) == (400, [field])
            assert SECRET not in refused.content.decode()
    assert ok(api(co1, RECORD))["conditions"] == []


def test_a_class_change_hands_the_allergy_to_the_new_classs_teachers(schools, family, api, marks):
    a = schools[0]
    co1, co3 = sign_in(A, CO1), sign_in(A, CO3)
    allergy = ok(api(co1, CONDITIONS, words()), 201)
    ok(api(co1, GROWTH, figures()), 201)
    with school_scope(a.pk):  # yesterday Bông was in Mầm, which keeps the day's mark
        assert DayAttendance.objects.filter(student=family["bong"], on=TODAY).exists()
    change_class(a, family, "bong", "Chồi", TODAY)
    assert marks(co3, "Chồi") == {"Bông": [EGG], "Gấu": []}
    # The class left still lists the child, and is told nothing: null is not "no allergy".
    for on in (TODAY, TODAY - DAY):
        assert marks(co1, on=on)["Bông"] is None
    end = f"preschool/conditions/{allergy['id']}/end/"
    for path, body in ((RECORD, None), (CONDITIONS, words()), (GROWTH, figures())):
        assert api(co1, path, body).status_code == 403
    assert api(co1, end, {}).status_code == 404
    record = ok(api(co3, RECORD))
    assert [c["what"] for c in record["conditions"]] == ["Trứng"]
    assert len(record["growth"]) == 1


def test_a_class_a_child_enters_tomorrow_reads_nothing_yet(schools, family, api, marks):
    co1, co3 = sign_in(A, CO1), sign_in(A, CO3)
    ok(api(co1, CONDITIONS, words()), 201)
    change_class(schools[0], family, "bong", "Chồi", TODAY + DAY)
    assert marks(co1)["Bông"] == [EGG]
    assert marks(co3, "Chồi", TODAY + DAY)["Bông"] is None
    assert api(co3, RECORD).status_code == 403


@pytest.mark.parametrize(
    ("first", "last", "sees"),
    [
        (TODAY, TODAY, True),
        (TODAY + DAY, None, False),
        (TODAY - 9 * DAY, TODAY - DAY, False),
    ],
    ids=["today", "from tomorrow", "until yesterday"],
)
def test_a_substitute_sees_it_on_the_days_they_have_the_class(
    schools, family, api, marks, first, last, sees
):
    a = schools[0]
    ok(api(sign_in(A, CO1), CONDITIONS, words()), 201)
    account = make_account("standin@example.com")
    with school_scope(a.pk):
        RoleAssignment.objects.create(
            school=a,
            membership=make_membership(a, account),
            role=RoleAssignment.Role.HOMEROOM_TEACHER,
            school_year=family["year"],
            school_class=family["Mầm"],
            valid_from=first,
            valid_to=last,
        )
    client = sign_in(A, "standin@example.com")
    if sees:
        assert marks(client)["Bông"] == [EGG]
        ok(api(client, RECORD))
        return
    day = f"preschool/classes/{{Mầm}}/days/{TODAY}/"
    for path in (RECORD, CLASS_GROWTH, day + "log/", day + "attendance/"):
        assert api(client, path).status_code == 403


# --- who ------------------------------------------------------------------------------------------


def test_who_reads_and_writes_a_childs_health(schools, family, api, admin_a, admin_b):
    a, b = schools
    member(b, make_account("board-b@example.com", display_name="Board B"), "principal_board")
    ended, music = lead(a, "ended@example.com", family["Mầm"]), teacher(a, "music@example.com")
    with school_scope(a.pk):
        RoleAssignment.objects.filter(membership=ended).update(valid_to=TODAY - DAY)
        teach(a, music, make_subject(a, "MUSIC"), family["Mầm"])
    co1, mother = sign_in(A, CO1), sign_in(A, MOTHER)
    pk = ok(api(co1, CONDITIONS, words(what=SECRET)), 201)["id"]
    ok(api(co1, GROWTH, figures(height_cm=123.4)), 201)
    staff = (
        (RECORD, None, "post"),
        (CONDITIONS, words(), "post"),
        (GROWTH, figures(), "post"),
        (CLASS_GROWTH, None, "post"),
        (CLASS_GROWTH, {"measurements": []}, "put"),
    )
    changes = [f"preschool/conditions/{pk}/{change}/" for change in ("end", "accept")]
    for who in (
        CO3,
        "alice@example.com",
        "ended@example.com",
        "music@example.com",
        "admin-a@example.com",
        MOTHER,
        OTHER,
        AUNT,
    ):
        client = sign_in(A, who)
        for path, body, method in staff:
            response = api(client, path, body, method)
            assert response.status_code == 403, (who, path)
            assert SECRET not in response.content.decode()
        for path in changes:  # as one that does not exist: an id tells nothing
            unknown = api(client, path.replace(str(pk), "999999"), {})
            refusal(api(client, path, {}), unknown.json(), 404)
        if who != MOTHER:
            assert api(client, MINE).status_code == 404, who
            assert api(client, PROPOSE, words()).status_code == 404, who
    assert SECRET in api(mother, MINE).content.decode()
    other = sign_in(B, "board-b@example.com")
    for path in changes:
        assert api(other, path, {}, host=B).status_code == 404
    for path, body, method in (*staff, (MINE, None, "post"), (PROPOSE, words(), "post")):
        assert api(other, path, body, method, B).status_code == 404, path
    board = sign_in(A, BOARD)
    assert ok(api(board, RECORD))["can_write"] is True
    assert ok(api(board, CLASS_GROWTH))["can_write"] is True
    with school_scope(a.pk):
        assert HealthCondition.objects.filter(ended_on=None).count() == 1


def test_a_child_who_moved_up_is_not_an_open_book_to_the_new_teacher(schools, family, api):
    """Bông goes to 7A, whose homeroom teacher is alice: the Preschool record is not the other
    Levels'."""
    co1, alice, board = (sign_in(A, who) for who in (CO1, "alice@example.com", BOARD))
    pk = ok(api(co1, CONDITIONS, words(what=SECRET)), 201)["id"]
    change_class(schools[0], family, "bong", "7A", TODAY)
    for path, body, status in (
        (RECORD, None, 403),
        (CONDITIONS, words(), 403),
        (GROWTH, figures(), 403),
        (f"preschool/conditions/{pk}/end/", {}, 404),
        (f"preschool/conditions/{pk}/accept/", {}, 404),
    ):
        for client in (co1, alice):
            assert api(client, path, body).status_code == status, path
    assert ok(api(board, RECORD))["conditions"][0]["what"] == SECRET
    assert ok(api(sign_in(A, MOTHER), MINE))["conditions"][0]["what"] == SECRET
    refusal(api(board, CONDITIONS, words()), {"constraint": ["healthcondition_preschool_class"]})


def test_the_record_of_a_child_who_left_is_read_by_the_principal_board_alone(
    schools, family, api, marks
):
    co1, mother, board = (sign_in(A, who) for who in (CO1, MOTHER, BOARD))
    ok(api(co1, CONDITIONS, words()), 201)
    with school_scope(schools[0].pk):
        Enrollment.objects.filter(student=family["bong"]).update(
            valid_to=TODAY - DAY, reason_ended=Enrollment.ReasonEnded.TRANSFER_OUT
        )
    assert api(co1, RECORD).status_code == 403
    assert api(mother, MINE).status_code == api(mother, PROPOSE, words()).status_code == 404
    assert marks(co1)["Bông"] is None  # still on today's sheet, with the mark taken
    assert ok(api(board, RECORD))["conditions"][0]["ended_on"] is None


def test_a_teacher_who_is_a_guardian_reaches_only_the_linked_child_in_the_portal(
    schools, family, api
):
    with school_scope(schools[0].pk):
        GuardianLink.objects.create(
            school=schools[0],
            membership=family["co1"],
            student=family["gau"],
            relation="mother",
            valid_from=TODAY - DAY,
        )
    co1 = sign_in(A, CO1)
    ok(api(co1, "portal/children/{gau}/health/"))
    ok(api(co1, "portal/children/{gau}/conditions/", words()), 201)
    assert api(co1, MINE).status_code == api(co1, PROPOSE, words()).status_code == 404
    # Their own child is not in the class they lead.
    assert api(co1, "preschool/students/{gau}/health/").status_code == 403


# --- growth ---------------------------------------------------------------------------------------


@pytest.fixture
def measure(family, api):
    """`measure(client)`: the class's sheet; `measure(client, {"bong": (101.5, 15.2)}, seen=&lt;a
    sheet&gt;)` saves these children's, each expecting what the sheet showed."""

    def request(client, given=None, seen=None, on=TODAY, klass="Mầm"):
        path = f"preschool/classes/{{{klass}}}/growth/?on={on}"
        if given is None:
            return api(client, path)
        shown = {s["id"]: s["measured"] for s in seen["students"]} if seen else {}
        rows = [
            {
                "student": family[name].pk,
                "height_cm": height,
                "weight_kg": weight,
                "expected": (shown.get(family[name].pk) or {}).get("id"),
            }
            for name, (height, weight) in given.items()
        ]
        return api(client, path, {"measurements": rows}, "put")

    return request


def measured(sheet):
    return {
        s["name"]: s["measured"] and (s["measured"]["height_cm"], s["measured"]["weight_kg"])
        for s in sheet["students"]
    }


def test_a_class_is_measured_on_a_day_and_a_change_is_a_correction(schools, family, api, measure):
    co1, co2, mother = sign_in(A, CO1), sign_in(A, CO2), sign_in(A, MOTHER)
    assert ok(api(co1, CLASS_GROWTH)) == {
        "school_class": family["Mầm"].pk,
        "class_name": "Mầm",
        "on": str(TODAY),
        "can_write": True,
        "students": [
            {"id": family[key].pk, "name": name, "measured": None, "last": None}
            for key, name in (("bong", "Bông"), ("cun", "Cún"), ("dau", "Dâu"))
        ],
    }
    # A child who was not measured is left out, or sent empty.
    saved = ok(measure(co1, {"bong": (101.5, 15.2), "dau": (None, None)}))
    assert measured(saved) == {"Bông": ("101.5", "15.2"), "Cún": None, "Dâu": None}
    first = saved["students"][0]["measured"]
    assert first == {
        "id": first["id"],
        "on": str(TODAY),
        "height_cm": "101.5",
        "weight_kg": "15.2",
        "corrected": False,
        "by_name": CO1,
    }
    # Saved again as it is, it stays as it was; changed by who has not seen it, nothing is saved.
    ok(measure(co2, {"bong": (101.5, 15.2)}))
    changed = {"measurements": [{"student": family["bong"].pk, "code": "changed_meanwhile"}]}
    refusal(measure(co2, {"bong": (100, 15.2), "dau": (99, 14)}), changed)
    fixed = ok(measure(co2, {"bong": (100, 15.2), "dau": (99, 14)}, seen=saved))
    assert measured(fixed) == {"Bông": ("100.0", "15.2"), "Cún": None, "Dâu": ("99.0", "14.0")}
    [shown] = ok(api(mother, MINE))["growth"]
    assert (shown["height_cm"], shown["corrected"], shown["by_name"]) == ("100.0", True, CO2)
    assert ok(api(co1, RECORD))["growth"] == [shown]
    refusal(measure(co1, {"bong": (101, 15)}, seen=saved), changed)
    with school_scope(schools[0].pk):  # what was written stays
        assert Growth.objects.filter(student=family["bong"]).count() == 2


def last_ones(sheet):
    return {
        s["name"]: s["last"] and (s["last"]["on"], s["last"]["height_cm"], s["last"]["weight_kg"])
        for s in sheet["students"]
    }


def test_a_sheet_has_each_childs_last_measurement_before_its_day(family, api, measure):
    co1 = sign_in(A, CO1)
    first, second = TODAY - 2 * DAY, TODAY - DAY
    ok(measure(co1, {"bong": (95, 14), "cun": (96, 15)}, on=first))
    seen = ok(measure(co1, {"bong": (59, 14.1)}, on=second))
    seen = ok(measure(co1, {"bong": (95.5, 14.1)}, seen=seen, on=second))
    ok(measure(co1, {"bong": (96, 14.2)}))  # of the day itself: not the last one before it
    sheet = ok(measure(co1))
    assert sheet["students"][0]["last"] == {
        "on": str(second),
        "height_cm": "95.5",
        "weight_kg": "14.1",
    }
    cun = (str(first), "96.0", "15.0")
    assert last_ones(sheet) == {"Bông": (str(second), "95.5", "14.1"), "Cún": cun, "Dâu": None}
    before = {"Bông": (str(first), "95.0", "14.0"), "Cún": cun, "Dâu": None}
    assert last_ones(seen) == before  # the answer to a save has it too
    assert last_ones(ok(measure(co1, on=first))) == dict.fromkeys(before)
    # One taken back is no measurement: the one before it is the last.
    ok(measure(co1, {"bong": (None, None)}, seen=seen, on=second))
    assert last_ones(ok(measure(co1))) == before


def test_a_sheet_that_shows_only_earlier_measurements_is_a_read_of_them(
    schools, family, api, measure
):
    co1 = sign_in(A, CO1)
    ok(measure(co1, {"bong": (95, 14)}, on=TODAY - DAY))
    ok(measure(co1))
    with school_scope(schools[0].pk):
        event = AuditEvent.objects.filter(action="child_health.view").latest("id")
    assert (event.target_id, event.details) == (family["Mầm"].pk, {"on": str(TODAY)})


def test_a_measurement_of_another_child_or_day_is_taken_back(family, api, measure):
    co1, mother = sign_in(A, CO1), sign_in(A, MOTHER)
    seen = ok(measure(co1, {"bong": (101.5, 15.2)}))
    gone = ok(measure(co1, {"bong": (None, None), "dau": (101.5, 15.2)}, seen=seen))
    assert measured(gone) == {"Bông": (None, None), "Cún": None, "Dâu": ("101.5", "15.2")}
    [shown] = ok(api(mother, MINE))["growth"]
    assert (shown["height_cm"], shown["weight_kg"], shown["corrected"]) == (None, None, True)
    ok(measure(co1, {"bong": (98, 14)}, seen=gone))
    assert ok(api(mother, MINE))["growth"][0]["height_cm"] == "98.0"


def test_a_measurement_in_another_unit_or_with_a_slip_is_refused_not_rounded(
    schools, family, api, measure
):
    co1 = sign_in(A, CO1)
    for height, weight, field in (
        (1.05, 15.2, "height_cm"),  # metres
        (1050, 15.2, "height_cm"),  # millimetres
        (101.5, 15200, "weight_kg"),  # grams
        (15.2, 101.5, "height_cm"),  # one for the other
        (101.55, 15.2, "height_cm"),
        (29.9, 15.2, "height_cm"),
        (150.1, 15.2, "height_cm"),
        (101.5, 1.9, "weight_kg"),
        (101.5, 80.1, "weight_kg"),
        ("101,5", 15.2, "height_cm"),
        ("NaN", 15.2, "height_cm"),
        (101.5, None, "constraint"),
        (None, 15.2, "constraint"),
    ):
        refused = measure(co1, {"dau": (99, 14), "bong": (height, weight)})
        assert refused.status_code == 400, (height, weight)
        assert field in refused.json()["measurements"]["1"]
        one = api(co1, GROWTH, figures(height_cm=height, weight_kg=weight))
        assert (one.status_code, field in one.json()) == (400, True), (height, weight)
    refusal(
        api(co1, GROWTH, figures(height_cm=None, weight_kg=None)),
        {"constraint": ["growth_has_both_figures"]},
    )
    with school_scope(schools[0].pk):
        assert not Growth.objects.exists()  # all or nothing


def test_a_class_is_measured_only_with_its_own_children_and_within_7_days(
    schools, family, api, measure
):
    co1 = sign_in(A, CO1)
    for given, extra, on in (
        (("bong", "gau"), "gau", TODAY),  # of another class
        (("bong", "ech"), "ech", TODAY - 5 * DAY),  # the day after leaving
        (("bong", "ech"), "ech", TODAY - 6 * DAY),  # in class then, and no longer a child of theirs
        (("bong", "dau"), "dau", TODAY - 4 * DAY),  # the day before entry
    ):
        body = {"students": {"missing": [], "extra": [family[extra].pk]}}
        refusal(measure(co1, dict.fromkeys(given, (99, 14)), on=on), body)
    twice = [{"student": family["bong"].pk, "height_cm": 99, "weight_kg": 14, "expected": None}] * 2
    refusal(
        api(co1, CLASS_GROWTH, {"measurements": twice}, "put"),
        {"students": {"missing": [], "extra": [family["bong"].pk]}},
    )
    for on, code in (
        (TODAY + DAY, "not_after_today"),
        (TODAY - 8 * DAY, "more_than_7_days_ago"),
        (family["year"].ends_on + DAY, "outside_school_year"),
    ):
        refusal(measure(co1, {"bong": (99, 14)}, on=on), {"on": [code]})
    assert ok(measure(co1, on=TODAY - 8 * DAY))["can_write"] is False
    assert api(co1, CLASS_GROWTH + "?on=nay").status_code == 400
    alice = sign_in(A, "alice@example.com")
    refusal(measure(alice, klass="7A"), {"school_class": ["not_preschool"]})
    with school_scope(schools[0].pk):
        assert not Growth.objects.exists()
    ok(measure(co1, {"bong": (99, 14)}, on=TODAY - 7 * DAY))


def test_one_child_is_measured_and_corrected_long_after(schools, family, api, without_rules):
    a, co1 = schools[0], sign_in(A, CO1)
    first = ok(api(co1, GROWTH, figures()), 201)
    assert (first["height_cm"], first["corrected"]) == ("101.5", False)
    again = {"constraint": ["growth_once_per_student_day"]}
    refusal(api(co1, GROWTH, figures(height_cm=99)), again)
    ok(api(co1, GROWTH, figures(height_cm=99, corrects=first["id"])), 201)
    refusal(
        api(co1, GROWTH, figures(corrects=first["id"])), {"constraint": ["growth_corrected_once"]}
    )
    old = TODAY - 30 * DAY
    with without_rules("growth"), school_scope(a.pk):
        row = Growth.objects.create(
            school=a, student=family["bong"], on=old, height_cm=140, weight_kg=15, by=family["co1"]
        )
    refusal(
        api(co1, GROWTH, figures(on=str(old - DAY))), {"constraint": ["growth_open_for_7_days"]}
    )
    refusal(
        api(co1, GROWTH, figures(corrects=row.pk)), {"constraint": ["growth_corrects_the_days"]}
    )
    ok(api(co1, GROWTH, figures(on=str(old), height_cm=100, corrects=row.pk)), 201)
    shown = ok(api(co1, RECORD))["growth"]
    assert [(g["on"], g["height_cm"]) for g in shown] == [(str(old), "100.0"), (str(TODAY), "99.0")]


# --- two at once ----------------------------------------------------------------------------------


@pytest.mark.parametrize("change", ["leaves", "enters"])
def test_a_class_change_while_the_marks_are_read_never_reads_as_no_allergy(
    schools, family, api, app_conn, change
):
    """The change is committed after whose marks may be read was asked, before the marks are."""
    a, bong = schools[0], family["bong"]
    co1 = sign_in(A, CO1)
    ok(api(co1, CONDITIONS, words()), 201)
    leave = """UPDATE schools_enrollment SET valid_to = %s, reason_ended = 'class_change'
      WHERE student_id = %s"""
    enter = """INSERT INTO schools_enrollment (school_id, student_id, school_year_id,
      school_class_id, valid_from, reason_started) VALUES (%s, %s, %s, %s, %s, 'class_change')"""
    left = (leave, [TODAY - DAY, bong.pk])
    entered = (enter, [a.pk, bong.pk, family["year"].pk, family["Mầm"].pk, TODAY])

    def commit(statement):
        app_conn.execute("BEGIN")
        app_conn.execute("SELECT set_config('app.school_id', %s, true)", [str(a.pk)])
        app_conn.execute(*statement)
        app_conn.execute("COMMIT")

    if change == "enters":  # until then only today's mark keeps Bông on the class's sheet
        commit(left)
    waiting = [left if change == "leaves" else entered]

    def before_the_marks(execute, sql, params, many, context):
        if waiting and 'FROM "preschool_healthcondition"' in sql:
            commit(waiting.pop())
        return execute(sql, params, many, context)

    with connection.execute_wrapper(before_the_marks):
        sheet = ok(api(co1, f"preschool/classes/{{Mầm}}/days/{TODAY}/attendance/"))
    assert not waiting
    [found] = [s["conditions"] for s in sheet["students"] if s["id"] == bong.pk]
    assert found == ([EGG] if change == "leaves" else None)


@pytest.mark.parametrize("what", ["correct", "accept", "end"])
def test_who_waited_behind_the_ending_of_a_condition_changes_nothing(
    schools,
    family,
    api,
    app_conn,
    lock_wait,  # noqa: F811
    what,
):
    a = schools[0]
    co2 = sign_in(A, CO2)
    pk = ok(api(sign_in(A, MOTHER), PROPOSE, words()), 201)["id"]
    asked_of_database = []

    def request():
        path, body = {
            "correct": (CONDITIONS, words(what=SECRET, corrects=pk)),
            "accept": (f"preschool/conditions/{pk}/accept/", {}),
            "end": (f"preschool/conditions/{pk}/end/", {}),
        }[what]
        with CaptureQueriesContext(connection) as queries:
            response = api(co2, path, body)
        asked_of_database.extend(query["sql"] for query in queries)
        return response

    end = "UPDATE preschool_healthcondition SET ended_on = %s, ended_by_id = %s WHERE id = %s"
    response = behind(app_conn, lock_wait, a, end, [TODAY, family["co1"].pk, pk], request)
    if what == "end":
        assert response.status_code == 204
    else:
        rule = {"correct": "corrects_one_in_force", "accept": "ended_once"}[what]
        refusal(response, {"constraint": [f"healthcondition_{rule}"]})
    assert asked_of_database
    assert not [sql for sql in asked_of_database if SECRET in sql]  # its log would keep it
    with school_scope(a.pk):
        [row] = HealthCondition.objects.all()
    assert (row.ended_by_id, row.accepted_by_id) == (family["co1"].pk, None)


GROWTH_SQL = """INSERT INTO preschool_growth
  (school_id, student_id, "on", height_cm, weight_kg, by_id) VALUES (%s, %s, %s, 101.5, 15.2, %s)"""


@pytest.mark.parametrize("what", ["one child", "the class"])
def test_of_two_measurements_at_once_the_second_is_told_of_the_first(
    schools,
    family,
    api,
    measure,
    app_conn,
    lock_wait,  # noqa: F811
    what,
):
    a = schools[0]
    co2 = sign_in(A, CO2)
    request, body = {
        "one child": (
            lambda: api(co2, GROWTH, figures(height_cm=123.4)),
            {"constraint": ["growth_once_per_student_day"]},
        ),
        "the class": (
            lambda: measure(co2, {"bong": (123.4, 15.2), "dau": (99, 14)}),
            {"measurements": [{"student": family["bong"].pk, "code": "changed_meanwhile"}]},
        ),
    }[what]
    asked_of_database = []

    def second():
        with CaptureQueriesContext(connection) as queries:
            response = request()
        asked_of_database.extend(query["sql"] for query in queries)
        return response

    row = [a.pk, family["bong"].pk, TODAY, family["co1"].pk]
    refusal(behind(app_conn, lock_wait, a, GROWTH_SQL, row, second), body)
    assert asked_of_database
    assert not [sql for sql in asked_of_database if "123.4" in sql]  # its log would keep it
    with school_scope(a.pk):
        assert [str(g.height_cm) for g in Growth.objects.all()] == ["101.5"]


def test_a_class_measured_behind_a_class_change_writes_nothing_of_the_child(
    schools,
    family,
    measure,
    app_conn,
    lock_wait,  # noqa: F811
):
    co1 = sign_in(A, CO1)
    asked_of_database = []

    def save():
        with CaptureQueriesContext(connection) as queries:
            response = measure(co1, {"bong": (123.4, 15.2), "dau": (99, 14)})
        asked_of_database.extend(query["sql"] for query in queries)
        return response

    leave = """UPDATE schools_enrollment SET valid_to = %s, reason_ended = 'class_change'
      WHERE student_id = %s"""
    row = [TODAY - DAY, family["bong"].pk]
    response = behind(app_conn, lock_wait, schools[0], leave, row, save)
    refusal(response, {"students": {"missing": [], "extra": [family["bong"].pk]}})
    assert asked_of_database
    assert not [sql for sql in asked_of_database if "123.4" in sql]  # its log would keep it
    with school_scope(schools[0].pk):
        assert not Growth.objects.exists()


@pytest.mark.parametrize("path", ["condition", "proposal", "growth", "the class"])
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
    api,
    measure,
    app_conn,
    lock_wait,  # noqa: F811
    first,
    then,
    mode,
    path,
):
    """As `test_day_attendance_api.test_a_save_never_deadlocks_with`."""
    with school_scope(schools[0].pk):
        held = {
            "schools_schoolyear": family["year"].pk,
            "schools_schoolclass": family["Mầm"].pk,
            "schools_student": family["bong"].pk,
            "schools_enrollment": Enrollment.objects.get(student=family["bong"]).pk,
        }
    client = sign_in(A, MOTHER if path == "proposal" else CO1)
    write = {
        "condition": lambda: api(client, CONDITIONS, words()),
        "proposal": lambda: api(client, PROPOSE, words()),
        "growth": lambda: api(client, GROWTH, figures()),
        "the class": lambda: measure(client, {"bong": (99, 14)}),
    }[path]
    app_conn.execute("BEGIN")
    app_conn.execute("SELECT set_config('app.school_id', %s, true)", [str(schools[0].pk)])
    app_conn.execute(f"SELECT 1 FROM {first} WHERE id = %s FOR UPDATE", [held[first]])
    results = {}
    thread = in_thread(write, results, "write")
    try:
        lock_wait()
        app_conn.execute(f"SELECT 1 FROM {then} WHERE id = %s FOR {mode} NOWAIT", [held[then]])
    finally:
        app_conn.execute("ROLLBACK")
        thread.join(10)
    assert results["write"].status_code in (200, 201)


# --- what is told elsewhere -----------------------------------------------------------------------


def test_a_read_is_logged_the_record_each_time_and_the_screens_once_a_day(
    schools, family, api, marks, measure
):
    a = schools[0]
    co1, co2, mother = sign_in(A, CO1), sign_in(A, CO2), sign_in(A, MOTHER)

    def reads(action):
        with school_scope(a.pk):
            events = AuditEvent.objects.filter(action=action).order_by("id")
            return [(e.actor_membership_id, e.target_table, e.target_id, e.details) for e in events]

    marks(co1)  # nothing to read yet
    assert reads("child_health.view_marks") == []
    # The record is, though empty: an entry says nothing of whether there is something in it.
    ok(api(co1, RECORD))
    ok(api(co1, RECORD))
    opened = (family["co1"].pk, "schools_student", family["bong"].pk, {})
    assert reads("child_health.view") == [opened, opened]
    ok(api(co1, CONDITIONS, words()), 201)
    for client in (co1, co2, co1):
        marks(client)
        marks(client, on=TODAY - DAY)
    klass = ("schools_schoolclass", family["Mầm"].pk, {})
    once_each = [(family[who].pk, *klass) for who in ("co1", "co2")]
    assert reads("child_health.view_marks") == once_each
    with owner_role(), school_scope(a.pk):  # yesterday's reading is not today's
        AuditEvent.objects.filter(action="child_health.view_marks").update(at=timezone.now() - DAY)
    marks(co2)
    assert reads("child_health.view_marks") == [*once_each, once_each[1]]
    ok(measure(co1))  # nobody measured
    ok(measure(co1, {"bong": (99, 14)}))
    assert reads("child_health.view")[2:] == [
        (family["co1"].pk, *klass[:2], {"on": str(TODAY)}),
    ]
    ok(api(mother, MINE))  # the family's own
    assert len(reads("child_health.view")) == 3


def test_no_word_or_figure_reaches_the_audit_log_a_notice_a_log_line_or_a_refused_statement(
    schools, family, api, measure, caplog
):
    co1, mother = sign_in(A, CO1), sign_in(A, MOTHER)
    secret = words(what=SECRET, what_to_do=SECRET)
    odd = figures(height_cm=123.4, weight_kg=67.8)
    told = (SECRET, "123.4", "67.8")  # no clock says 67.8 seconds
    first = ok(api(co1, GROWTH, figures()), 201)["id"]
    ok(api(co1, GROWTH, figures(corrects=first)), 201)
    with CaptureQueriesContext(connection) as refused:
        for client, path, body in (
            (co1, CONDITIONS, {**secret, "from_on": str(TODAY + DAY)}),
            (co1, CONDITIONS, {**secret, "corrects": 999999}),
            (co1, CONDITIONS.replace("bong", "ech"), secret),
            (mother, PROPOSE, {**secret, "from_on": str(TODAY + DAY)}),
            (co1, GROWTH, {**odd, "on": str(TODAY + DAY)}),
            (co1, GROWTH, {**odd, "corrects": 999999}),
            (co1, GROWTH, odd),  # measured already
            (co1, GROWTH, {**odd, "corrects": first}),  # corrected already
        ):
            answer = api(client, path, body)
            assert answer.status_code in (400, 403)
            assert not [word for word in told if word in answer.content.decode()]
        answer = measure(co1, {"bong": (123.4, 67.8), "gau": (123.4, 67.8)})
        assert answer.status_code == 400
    # What the database refuses it logs, with the statement: they were never sent to it.
    assert not [q for q in refused.captured_queries if any(word in q["sql"] for word in told)]
    pk = ok(api(mother, PROPOSE, secret), 201)["id"]
    assert api(co1, f"preschool/conditions/{pk}/accept/", {}).status_code == 204
    pk = ok(api(co1, CONDITIONS, {**secret, "corrects": pk}), 201)["id"]
    assert api(co1, f"preschool/conditions/{pk}/end/", {}).status_code == 204
    ok(measure(co1, {"bong": (123.4, 67.8)}, seen=ok(measure(co1))))
    ok(api(co1, RECORD))
    with school_scope(schools[0].pk):
        details = json.dumps(
            list(AuditEvent.objects.values_list("details", flat=True)), ensure_ascii=False
        )
        written = AuditEvent.objects.filter(target_table__startswith="preschool_")
        assert written.count() == 8
        assert not Notice.objects.exists()
    assert not [word for word in told if word in details]
    assert mail.outbox == []
    took = re.compile(r'"duration_ms": [\d.]+')
    lines = [took.sub("", JsonFormatter().format(record)) for record in caplog.records]
    assert not [line for line in lines if any(word in line for word in told)]


def test_only_these_endpoints_answer_with_a_condition_or_a_measurement():
    """No other list, export or search carries one: a new endpoint that does is named here."""
    schema = SchemaGenerator().get_schema(public=True)
    components = schema["components"]["schemas"]

    def names(node):
        if isinstance(node, dict):
            if "$ref" in node:
                yield node["$ref"].rsplit("/", 1)[-1]
            for value in node.values():
                yield from names(value)
        elif isinstance(node, list):
            for value in node:
                yield from names(value)

    def reached(node):
        found, waiting = set(), set(names(node))
        while waiting:
            name = waiting.pop()
            if name not in found:
                found.add(name)
                waiting |= set(names(components[name]))
        return found

    health = {
        name
        for name, component in components.items()
        if {"what", "weight_kg"} & set(component.get("properties", {}))
    }
    assert health
    answering = {
        path.removeprefix("/api/")
        for path, methods in schema["paths"].items()
        for operation in methods.values()
        if reached(operation["responses"]) & health
    }
    assert answering == {
        "portal/children/{id}/conditions/",
        "portal/children/{id}/health/",
        "preschool/classes/{id}/days/{on}/attendance/",
        "preschool/classes/{id}/days/{on}/log/",
        "preschool/classes/{id}/days/{on}/log/send/",
        "preschool/classes/{id}/growth/",
        "preschool/students/{id}/conditions/",
        "preschool/students/{id}/growth/",
        "preschool/students/{id}/health/",
    }


def test_the_query_counts_do_not_grow_with_the_class(schools, family, api, marks, measure):
    a = schools[0]
    co1 = sign_in(A, CO1)

    def counts(on, names):
        """Of the class's screens, and of reading, measuring and correcting it whole."""
        for name in names[:2]:
            ok(api(co1, CONDITIONS.replace("bong", name), words()), 201)
        marks(co1)  # today's entry of the log
        ok(measure(co1, dict.fromkeys(names, (97, 13)), on=on - DAY))
        found = []

        def count(request):
            with CaptureQueriesContext(connection) as queries:
                answer = request()
            found.append(len(queries))
            return answer

        count(lambda: marks(co1))
        seen = count(lambda: ok(measure(co1, on=on)))
        for height in (99, 98):
            given = dict.fromkeys(names, (height, 14))
            seen = count(lambda g=given, s=seen: ok(measure(co1, g, s, on)))
        sheet = count(lambda: ok(measure(co1, on=on)))
        assert len([last for last in last_ones(sheet).values() if last]) == len(names)
        return found

    names = ["bong", "cun", "dau"]
    before = counts(TODAY, names)
    more = [f"b{number}" for number in range(27)]
    with school_scope(a.pk):
        for name in more:
            family[name] = make_student(a, name)
            enroll(a, family[name], family["Mầm"])
    assert counts(TODAY - 2 * DAY, [*names, *more]) == before
