"""Notes of a child, the assessments of a stage, and what a Guardian sees of them
(docs/slices/6-slice-4.md)."""

import json

import pytest
from django.core import mail
from django.db import connection
from django.test.utils import CaptureQueriesContext

from accounts.models import RoleAssignment
from audit.models import AuditEvent
from config.observability import JsonFormatter
from grades.tests.conftest import behind
from grades.tests.test_save_cells import in_thread
from notices.models import Notice
from preschool.models import Observation, StageAssessment, StageRelease
from schools.models import AssessmentProfileVersion, Enrollment, GuardianLink
from schools.tests.factories import make_student, make_subject
from tenancy.rls import school_scope
from testing import A, B, enroll, make_account, member, sign_in
from timetable.tests.test_timetable import teach, teacher

from .conftest import AUNT, DAY, FATHER, MOTHER, OTHER, TODAY
from .test_day_attendance_api import change_class

CO1, CO2, CO3, BOARD = (f"{name}@example.com" for name in ("co1", "co2", "co3", "board"))
NOTE = {"domains": ["language"], "text": "Kể lại chuyện", "for_family": False}
THEME = {"kind": "theme", "name": "Chủ đề Gia đình"}
DOMAINS = ["physical", "cognition", "language", "social", "aesthetic"]
SECRET = "BÍMẬT"
NOTHING = {"notes": [], "stages": []}


def ok(response, status=200):
    assert response.status_code == status, response.content
    return response.json()


def told(response):
    """What the family is told of the child, without the School years."""
    return {name: found for name, found in ok(response).items() if name not in ("year", "years")}


def refusal(response, body, status=400):
    assert (response.status_code, response.json()) == (status, body)


def constraint(name):
    return {"constraint": [name]}


class Calls:
    """The API as its clients call it. A child is Bông and a class Mầm unless said."""

    def __init__(self, ask, observed):
        self.ask, self.world = ask, observed

    def notes(self, client, student="bong", query="", host=A):
        path = f"preschool/students/{self.world[student].pk}/observations/{query}"
        return self.ask(client, path, host=host)

    def note(self, client, student="bong", host=A, **fields):
        path = f"preschool/students/{self.world[student].pk}/observations/"
        return self.ask(client, path, {"on": str(TODAY), **NOTE, **fields}, host=host)

    def change(self, client, note, host=A, **fields):
        body = {**NOTE, **fields}
        return self.ask(client, f"preschool/observations/{note['id']}/", body, "put", host)

    def class_notes(self, client, first=TODAY - 7 * DAY, last=TODAY, klass="Mầm", host=A):
        path = f"preschool/classes/{self.world[klass].pk}/observations/?from={first}&to={last}"
        return self.ask(client, path, host=host)

    def stages(self, client, klass="Mầm", host=A):
        return self.ask(client, f"preschool/classes/{self.world[klass].pk}/stages/", host=host)

    def stage(self, client, first=TODAY - 5 * DAY, last=TODAY, klass="Mầm", host=A, **fields):
        body = {**THEME, "from_on": str(first), "to_on": str(last), **fields}
        path = f"preschool/classes/{self.world[klass].pk}/stages/"
        return self.ask(client, path, body, host=host)

    def sheet(self, client, stage, host=A):
        return self.ask(client, f"preschool/stages/{stage['id']}/assessments/", host=host)

    def assess(self, client, stage, given, student="bong", seen=None, host=A):
        """`given`: {domain: text or fields}, each expecting what the sheet `seen` showed."""
        shown = {}
        if seen:
            shown = {a["domain"]: a["at"] for a in child(seen, student)["assessments"]}
        entries = [
            {
                "domain": domain,
                "expected": shown.get(domain),
                **({"text": what} if isinstance(what, str) else {"text": "", **what}),
            }
            for domain, what in given.items()
        ]
        body = {"student": self.world[student].pk, "assessments": entries}
        path = f"preschool/stages/{stage['id']}/assessments/"
        return self.ask(client, path, body, "put", host)

    def change_stage(self, client, stage, host=A, **fields):
        body = {key: stage[key] for key in ("name", "from_on", "to_on")} | fields
        return self.ask(client, f"preschool/stages/{stage['id']}/", body, "put", host)

    def drop_stage(self, client, stage, host=A):
        return client.delete(f"/api/preschool/stages/{stage['id']}/", HTTP_HOST=host)

    def release(self, client, stage, with_gaps=True, seen=None, host=A):
        """Of the stage as the sheet `seen` showed it, or shows it now."""
        seen = seen or self.sheet(client, stage, host=host).json()
        body = {
            "with_gaps": with_gaps,
            "last_release": (seen.get("last_release") or {}).get("id"),
            "uses_marks": seen.get("uses_marks", False),
            "texts": seen.get("texts", "unseen"),
            "seen_gaps": self.gaps(seen),
        }
        return self.ask(client, f"preschool/stages/{stage['id']}/release/", body, host=host)

    @staticmethod
    def gaps(seen):
        """Who lacks a text on the sheet, as the screen finds them."""
        found = []
        for one in seen.get("children", []):
            has = {a["domain"] for a in one["assessments"] if a["text"]}
            if one["in_class_at_end"] and not has.issuperset(DOMAINS):
                found.append(
                    {"student": one["id"], "domains": [d for d in DOMAINS if d not in has]}
                )
        return found

    def withdraw(self, client, stage, reason="Viết nhầm", seen=None, host=A):
        """The release that the sheet `seen` showed, or shows now."""
        seen = seen or self.sheet(client, stage, host=host).json()
        body = {"reason": reason, "last_release": (seen.get("last_release") or {}).get("id")}
        return self.ask(client, f"preschool/stages/{stage['id']}/withdraw/", body, host=host)

    def marks(self, client, on=None, host=A):
        body = None if on is None else {"uses_marks": on}
        return self.ask(client, "preschool/settings/", body, "put", host)

    def family(self, client, student="bong", host=A):
        path = f"portal/children/{self.world[student].pk}/observations/"
        return self.ask(client, path, host=host)


NAMES = {"bong": "Bông", "cun": "Cún", "dau": "Dâu", "ech": "Ếch", "gau": "Gấu"}


def child(sheet, name):
    return next(c for c in sheet["children"] if c["name"] == NAMES[name])


def written(sheet, name="bong"):
    return {a["domain"]: (a["text"], a["mark"]) for a in child(sheet, name)["assessments"]}


@pytest.fixture
def api(ask, observed):
    return Calls(ask, observed)


# --- notes ---------------------------------------------------------------------------------------


def test_a_teacher_notes_what_a_child_did_and_the_colleagues_read_it(observed, api):
    co1, co2 = sign_in(A, CO1), sign_in(A, CO2)
    first = ok(api.note(co1, domains=["language", "social"]), 201)
    assert first == {
        "id": first["id"],
        "student": observed["bong"].pk,
        "student_name": "Bông",
        "on": str(TODAY),
        "domains": ["language", "social"],
        "text": "Kể lại chuyện",
        "for_family": False,
        "by_name": CO1,
        "can_edit": True,
    }
    older = ok(api.note(co2, on=str(TODAY - 2 * DAY), text="Xếp hình"), 201)
    assert ok(api.notes(co1)) == [first, {**older, "can_edit": False}]  # the latest first
    assert ok(api.notes(co2)) == [{**first, "can_edit": False}, older]
    since = f"?from={TODAY - DAY}"
    assert ok(api.notes(co1, query=since)) == [first]
    assert ok(api.notes(co2, query=f"?to={TODAY - DAY}")) == [older]
    assert ok(api.notes(co1, "cun")) == []


def test_a_note_that_does_not_fit_is_refused_and_its_text_asks_nothing(observed, api):
    co1 = sign_in(A, CO1)
    for fields, field in (
        ({"domains": ["maths"]}, "domains"),
        ({"domains": []}, "domains"),
        ({"text": "x" * 1001}, "text"),
        ({"text": "  "}, "text"),
    ):
        refused = api.note(co1, **fields)
        assert (refused.status_code, list(refused.json())) == (400, [field])
    with CaptureQueriesContext(connection) as queries:
        for fields, rule in (
            ({"domains": ["social", "social"]}, "domains_of_the_profile"),
            ({"on": str(TODAY + DAY)}, "not_in_the_future"),
            ({"on": str(TODAY - 8 * DAY)}, "open_for_7_days"),
        ):
            refusal(api.note(co1, text=SECRET, **fields), constraint(f"observation_{rule}"))
        early = api.note(co1, "dau", text=SECRET, on=str(TODAY - 4 * DAY))
        refusal(early, constraint("observation_student_in_class"))
    # The database's own log keeps a statement it refuses.
    assert not [query for query in queries if SECRET in query["sql"]]


def test_a_note_is_changed_by_its_writer_alone_until_it_stands(
    schools, observed, api, without_rules
):
    co1, co2 = sign_in(A, CO1), sign_in(A, CO2)
    note = ok(api.note(co1), 201)
    for who in (CO2, CO3, BOARD, MOTHER):
        assert api.change(sign_in(A, who), note, text=SECRET).status_code == 403
    assert ok(api.notes(co2))[0]["text"] == "Kể lại chuyện"
    changed = ok(api.change(co1, note, domains=["social"], text="Chia đồ chơi", for_family=True))
    assert changed == {
        **note,
        "domains": ["social"],
        "text": "Chia đồ chơi",
        "for_family": True,
    }
    with without_rules("observation"), school_scope(schools[0].pk):
        old = Observation.objects.create(
            school=schools[0],
            student_id=note["student"],
            on=TODAY - 8 * DAY,
            domains=["social"],
            text="Đã lâu",
            by=observed["co1"],
        )
    assert [n["can_edit"] for n in ok(api.notes(co1))] == [True, False]
    with CaptureQueriesContext(connection) as queries:
        refused = api.change(co1, {"id": old.pk}, text=SECRET)
    refusal(refused, constraint("observation_open_for_7_days"))
    assert not [query for query in queries if SECRET in query["sql"]]
    assert api.change(co1, {"id": 0}).status_code == 404


def test_a_class_reads_the_notes_of_a_period_of_the_children_it_still_has(schools, observed, api):
    co1, co3 = sign_in(A, CO1), sign_in(A, CO3)
    yesterday = str(TODAY - DAY)
    ok(api.note(co1, on=yesterday, text="Bông vẽ"), 201)
    ok(api.note(co1, "dau", on=yesterday, text="Dâu hát"), 201)
    ok(api.note(co1, "dau", text="Dâu múa"), 201)
    ok(api.note(co3, "gau", on=yesterday, text="Gấu chạy"), 201)

    def texts(response):
        return [(n["student_name"], n["text"]) for n in ok(response)]

    assert texts(api.class_notes(co1)) == [
        ("Dâu", "Dâu múa"),
        ("Dâu", "Dâu hát"),
        ("Bông", "Bông vẽ"),
    ]
    assert texts(api.class_notes(co1, last=TODAY - DAY)) == [
        ("Dâu", "Dâu hát"),
        ("Bông", "Bông vẽ"),
    ]
    change_class(schools[0], observed, "dau", "Chồi", TODAY)
    assert texts(api.class_notes(co1)) == [("Bông", "Bông vẽ")]
    # The new class reads them on the child, and in its own list only what was noted in it.
    assert [n["text"] for n in ok(api.notes(co3, "dau"))] == ["Dâu múa", "Dâu hát"]
    assert texts(api.class_notes(co3, klass="Chồi")) == [("Dâu", "Dâu múa"), ("Gấu", "Gấu chạy")]
    path = f"preschool/classes/{observed['Mầm'].pk}/observations/"
    for query, body in (
        ("", {"from": ["required"], "to": ["required"]}),
        (f"?from={TODAY}", {"to": ["required"]}),
    ):
        refusal(api.ask(co1, path + query), body)
    assert list(api.ask(co1, f"{path}?from=nay&to={TODAY}").json()) == ["from"]
    refusal(
        api.class_notes(sign_in(A, "alice@example.com"), klass="7A"),
        {"school_class": ["not_preschool"]},
    )


# --- stages --------------------------------------------------------------------------------------


def test_a_class_lists_its_stages_and_a_wrong_one_is_refused(observed, api):
    co1 = sign_in(A, CO1)
    theme = ok(api.stage(co1), 201)
    assert theme == {
        "id": theme["id"],
        **THEME,
        "from_on": str(TODAY - 5 * DAY),
        "to_on": str(TODAY),
        "last_release": None,
    }
    month = ok(api.stage(co1, TODAY - 9 * DAY, kind="month", name="Tháng 12"), 201)
    assert ok(api.stages(co1)) == ok(api.stages(sign_in(A, BOARD))) == [theme, month]
    assert ok(api.stages(sign_in(A, CO3), "Chồi")) == []
    refusal(api.stage(co1, TODAY, TODAY), constraint("stage_no_overlap"))
    refusal(api.stage(co1, TODAY, TODAY - DAY), constraint("stage_to_on_after_from_on"))
    after = observed["year"].ends_on + DAY
    refusal(api.stage(co1, TODAY + DAY, after), constraint("stage_inside_school_year"))
    assert list(api.stage(co1, kind="term").json()) == ["kind"]
    alice = sign_in(A, "alice@example.com")
    refusal(api.stage(alice, klass="7A"), {"school_class": ["not_preschool"]})


def test_a_stage_nobody_used_is_changed_or_removed(schools, api):
    co1, co2 = sign_in(A, CO1), sign_in(A, CO2)
    stage, month = ok(api.stage(co1), 201), ok(api.stage(co1, kind="month"), 201)
    days = {"from_on": str(TODAY - 3 * DAY), "to_on": str(TODAY + DAY)}
    changed = ok(api.change_stage(co2, stage, name="Chủ đề Bản thân", kind="month", **days))
    assert {**stage, "name": "Chủ đề Bản thân", **days}.items() <= changed.items()  # not its kind
    refusal(
        api.change_stage(co1, stage, from_on=str(TODAY + DAY)),
        constraint("stage_to_on_after_from_on"),
    )
    assert list(api.change_stage(co1, stage, name=" ").json()) == ["name"]
    response = api.drop_stage(co2, stage)
    assert (response.status_code, response.content) == (204, b"")
    assert [s["id"] for s in ok(api.stages(co1))] == [month["id"]]
    again = ok(api.stage(co1), 201)  # its days are free
    used = constraint("stage_not_used_yet")
    ok(api.assess(co1, again, {"language": SECRET}))
    ok(api.release(co1, month))
    ok(api.withdraw(co1, month))  # a family may have read it
    for kept in (again, month):
        refusal(api.change_stage(co1, kept), used)
        refusal(api.drop_stage(co1, kept), used)
    assert api.drop_stage(co1, stage).status_code == 404


def test_two_stages_made_at_once_are_one(schools, observed, api, app_conn, lock_wait):
    """The other teacher's transaction holds a stage and makes a second one: neither waits for a
    row of this request."""
    co1 = sign_in(A, CO1)
    insert = """INSERT INTO preschool_stage (school_id, school_class_id, kind, name, from_on, to_on)
      VALUES (%s, %s, 'theme', 'Của cô 2', %s, %s)"""
    klass = [schools[0].pk, observed["Mầm"].pk]
    response = behind(
        app_conn,
        lock_wait,
        schools[0],
        insert,
        [*klass, TODAY - 5 * DAY, TODAY - 3 * DAY],
        lambda: api.stage(co1),
        then=(insert, [*klass, TODAY - 2 * DAY, TODAY]),
    )
    refusal(response, constraint("stage_no_overlap"))
    assert {s["name"] for s in ok(api.stages(co1))} == {"Của cô 2"}


def test_a_stage_is_not_removed_from_under_an_assessment(
    schools, observed, api, app_conn, lock_wait
):
    co1 = sign_in(A, CO1)
    stage, month = ok(api.stage(co1), 201), ok(api.stage(co1, kind="month"), 201)
    colleagues = """INSERT INTO preschool_stageassessment
      (school_id, stage_id, student_id, domain, text, by_id, at)
      VALUES (%s, %s, %s, 'language', 'Của cô 2', %s, now())"""
    row = [schools[0].pk, stage["id"], observed["bong"].pk, observed["co2"].pk]
    response = behind(
        app_conn, lock_wait, schools[0], colleagues, row, lambda: api.drop_stage(co1, stage)
    )
    refusal(response, constraint("stage_not_used_yet"))
    # The other way round there is no stage to write in.
    response = behind(
        app_conn,
        lock_wait,
        schools[0],
        "DELETE FROM preschool_stage WHERE id = %s",
        [month["id"]],
        lambda: api.assess(co1, month, {"language": "x"}),
    )
    assert response.status_code == 404


def test_a_teacher_writes_a_child_of_the_stage_and_reads_the_sheet(observed, api):
    co1 = sign_in(A, CO1)
    stage = ok(api.stage(co1), 201)
    saved = ok(api.assess(co1, stage, {"language": "Nói rõ câu", "social": ""}))
    row = child(saved, "bong")["assessments"][0]
    assert saved == {
        **stage,
        "school_class": observed["Mầm"].pk,
        "class_name": "Mầm",
        "can_write": True,
        "uses_marks": False,
        "texts": saved["texts"],
        "domains": [
            {"code": "physical", "name": "Thể chất"},
            {"code": "cognition", "name": "Nhận thức"},
            {"code": "language", "name": "Ngôn ngữ"},
            {"code": "social", "name": "Tình cảm và kỹ năng xã hội"},
            {"code": "aesthetic", "name": "Thẩm mĩ"},
        ],
        "children": [
            {
                "id": observed["bong"].pk,
                "name": "Bông",
                "in_class_at_end": True,
                "assessments": [  # an empty one leaves nothing behind
                    {
                        "domain": "language",
                        "text": "Nói rõ câu",
                        "mark": None,
                        "at": row["at"],
                        "by_name": CO1,
                    }
                ],
            },
            *(
                {
                    "id": observed[key].pk,
                    "name": NAMES[key],
                    "in_class_at_end": True,
                    "assessments": [],
                }
                for key in ("cun", "dau")
            ),
        ],
    }
    assert ok(api.sheet(co1, stage)) == saved
    # In the order of the profile, whatever the order of writing; emptied again, it says nothing.
    again = ok(api.assess(co1, stage, {"physical": "Đi vững", "language": ""}, seen=saved))
    assert written(again) == {"physical": ("Đi vững", None), "language": ("", None)}
    assert [a["domain"] for a in child(again, "bong")["assessments"]] == ["physical", "language"]


def test_an_assessment_that_does_not_fit_is_refused_and_its_text_asks_nothing(observed, api):
    co1 = sign_in(A, CO1)
    stage = ok(api.stage(co1), 201)
    for given in ({"maths": "x"}, {"language": "x" * 1001}, {"language": {"mark": "good"}}):
        refused = api.assess(co1, stage, given)
        assert (refused.status_code, list(refused.json())) == (400, ["assessments"])
    path, one = f"preschool/stages/{stage['id']}/assessments/", {"domain": "social", "text": "x"}
    twice = {"student": observed["bong"].pk, "assessments": [{**one, "expected": None}] * 2}
    refusal(api.ask(co1, path, twice, "put"), {"assessments": ["domain_twice"]})
    with CaptureQueriesContext(connection) as queries:
        for student in ("gau", "ech", "an"):
            refusal(
                api.assess(co1, stage, {"social": SECRET}, student),
                constraint("stageassessment_student_in_class"),
            )
        ok(api.release(co1, stage))
        refusal(
            api.assess(co1, stage, {"social": SECRET}),
            constraint("stageassessment_not_while_released"),
        )
    assert not [query for query in queries if SECRET in query["sql"]]


def test_of_two_teachers_the_second_writes_over_nothing(api):
    co1, co2 = sign_in(A, CO1), sign_in(A, CO2)
    stage = ok(api.stage(co1), 201)
    ok(api.assess(co1, stage, {"language": "Của cô 1"}))
    changed = {"assessments": [{"domain": "language", "code": "changed_meanwhile"}]}
    # All or nothing, from the sheet as it was before the first one wrote.
    refusal(api.assess(co2, stage, {"language": "Của cô 2", "social": "Của cô 2"}), changed)
    assert written(ok(api.sheet(co1, stage))) == {"language": ("Của cô 1", None)}
    ok(api.assess(co2, stage, {"social": "Của cô 2"}))  # another domain of the same child
    seen = ok(api.sheet(co2, stage))
    ok(api.assess(co1, stage, {"language": "Sửa"}, seen=seen))
    refusal(api.assess(co2, stage, {"language": "Khác"}, seen=seen), changed)
    ok(api.assess(co2, stage, {"language": "Sửa"}, seen=seen))  # as it is: nothing to write
    sheet = ok(api.sheet(co1, stage))
    assert written(sheet) == {"language": ("Sửa", None), "social": ("Của cô 2", None)}
    assert [a["by_name"] for a in child(sheet, "bong")["assessments"]] == [CO1, CO2]


def test_two_saves_at_once_take_turns(schools, observed, api, app_conn, lock_wait):
    co1, co2 = sign_in(A, CO1), sign_in(A, CO2)
    stage = ok(api.stage(co1), 201)
    colleagues = """INSERT INTO preschool_stageassessment
      (school_id, stage_id, student_id, domain, text, by_id, at)
      VALUES (%s, %s, %s, 'language', 'Của cô 1', %s, now())"""
    row = [schools[0].pk, stage["id"], observed["bong"].pk, observed["co1"].pk]
    response = behind(
        app_conn,
        lock_wait,
        schools[0],
        colleagues,
        row,
        lambda: api.assess(co2, stage, {"language": "Của cô 2"}),
    )
    refusal(response, {"assessments": [{"domain": "language", "code": "changed_meanwhile"}]})
    assert written(ok(api.sheet(co1, stage))) == {"language": ("Của cô 1", None)}


def test_a_save_that_waited_behind_the_release_writes_nothing(
    schools, observed, api, app_conn, lock_wait
):
    stage = ok(api.stage(sign_in(A, CO1)), 201)
    co2, asked_of_database = sign_in(A, CO2), []

    def save():
        with CaptureQueriesContext(connection) as queries:
            response = api.assess(co2, stage, {"language": SECRET})
        asked_of_database.extend(query["sql"] for query in queries)
        return response

    release = """INSERT INTO preschool_stagerelease
      (school_id, stage_id, action, reason, with_marks, by_id, at)
      VALUES (%s, %s, 'release', '', false, %s, now())"""
    row = [schools[0].pk, stage["id"], observed["co1"].pk]
    response = behind(app_conn, lock_wait, schools[0], release, row, save)
    refusal(response, constraint("stageassessment_not_while_released"))
    assert asked_of_database
    assert not [sql for sql in asked_of_database if SECRET in sql]
    with school_scope(schools[0].pk):
        assert not StageAssessment.objects.exists()


def test_a_child_who_joined_or_left_in_the_stage_is_on_its_sheet(schools, observed, api):
    co1, co3 = sign_in(A, CO1), sign_in(A, CO3)
    before = ok(api.stage(co1, TODAY - 9 * DAY, TODAY - 6 * DAY), 201)
    ends = {c["name"]: c["in_class_at_end"] for c in ok(api.sheet(co1, before))["children"]}
    assert ends == {"Bông": True, "Cún": True, "Ếch": True}  # Ếch left after its last day
    change_class(schools[0], observed, "bong", "Chồi", TODAY)
    stage, theirs = ok(api.stage(co1), 201), ok(api.stage(co3, klass="Chồi"), 201)
    ends = {c["name"]: c["in_class_at_end"] for c in ok(api.sheet(co1, stage))["children"]}
    assert ends == {"Bông": False, "Cún": True, "Dâu": True}
    ok(api.assess(co1, stage, {"language": "Ở lớp Mầm"}))
    ok(api.assess(co3, theirs, {"language": "Ở lớp Chồi"}))
    ok(api.release(co1, stage))
    [seen] = told(api.family(sign_in(A, MOTHER)))["stages"]
    assert [a["text"] for a in seen["assessments"]] == ["Ở lớp Mầm"]


# --- release and the family ----------------------------------------------------------------------


def test_a_release_with_gaps_is_confirmed(observed, api):
    co1, mother = sign_in(A, CO1), sign_in(A, MOTHER)
    stage = ok(api.stage(co1), 201)
    ok(api.assess(co1, stage, dict.fromkeys(DOMAINS, "Tốt")))
    ok(api.assess(co1, stage, dict.fromkeys(DOMAINS[1:], "Tốt"), "cun"))
    refusal(
        api.release(co1, stage, with_gaps=False),
        {
            "gaps": [
                {"student": observed["cun"].pk, "domains": ["physical"]},
                {"student": observed["dau"].pk, "domains": DOMAINS},
            ]
        },
    )
    assert told(api.family(mother)) == NOTHING
    released = ok(api.release(co1, stage))
    assert released["can_write"] is False
    last = released["last_release"]
    said = {"action": "release", "reason": "", "at": last["at"], "by_name": CO1}
    assert last == {"id": last["id"], **said}
    assert ok(api.stages(co1))[0]["last_release"] == last
    assert ok(api.release(sign_in(A, CO2), stage))["last_release"] == last  # once, by the first
    # Nobody lacks anything: nothing to confirm. A child who left in the stage is no gap.
    second = ok(api.stage(co1, kind="month", name="Tháng 12"), 201)
    for name in ("bong", "cun", "dau"):
        ok(api.assess(co1, second, dict.fromkeys(DOMAINS, "Tốt"), name))
    ok(api.release(co1, second, with_gaps=False))


def test_a_release_is_of_the_stage_as_it_was_seen(schools, api):
    """Withdrawn and marks turned on by others since: what this teacher never saw is not sent."""
    co1, co2, mother = sign_in(A, CO1), sign_in(A, CO2), sign_in(A, MOTHER)
    stage = ok(api.stage(co1), 201)
    seen = ok(api.assess(co1, stage, {"language": SECRET}))
    ok(api.release(co2, stage))
    changed = {"last_release": ["changed_meanwhile"]}
    refusal(api.release(co1, stage, seen=seen), changed)  # released already, by the colleague
    ok(api.withdraw(co2, stage))
    refusal(api.release(co1, stage, seen=seen), changed)
    seen = ok(api.sheet(co1, stage))
    ok(api.marks(sign_in(A, BOARD), True))
    for with_gaps in (True, False):  # before it asks for the gaps
        refusal(
            api.release(co1, stage, with_gaps, seen=seen), {"uses_marks": ["changed_meanwhile"]}
        )
    assert told(api.family(mother)) == NOTHING
    path = f"preschool/stages/{stage['id']}/release/"
    left_out = api.ask(co1, path, {"with_gaps": True})
    wanted = {"last_release", "uses_marks", "texts", "seen_gaps"}
    assert (left_out.status_code, set(left_out.json())) == (400, wanted)
    ok(api.release(co1, stage))
    assert told(api.family(mother))["stages"]


def test_a_release_is_of_the_texts_as_they_were_seen(api):
    co1, co2, mother = sign_in(A, CO1), sign_in(A, CO2), sign_in(A, MOTHER)
    stage = ok(api.stage(co1), 201)
    empty = ok(api.sheet(co1, stage))
    seen = ok(api.assess(co1, stage, {"language": "Nói rõ câu"}))
    assert seen["texts"] != empty["texts"]
    assert ok(api.sheet(co2, stage))["texts"] == seen["texts"]  # the same for whoever reads it
    ok(api.assess(co2, stage, {"language": SECRET}, seen=seen))
    for with_gaps in (True, False):  # before it asks for the gaps
        refusal(api.release(co1, stage, with_gaps, seen=seen), {"texts": ["changed_meanwhile"]})
    assert told(api.family(mother)) == NOTHING
    ok(api.release(co1, stage))


def test_a_release_is_of_the_gaps_as_they_were_seen(schools, observed, api):
    """A child who joined meanwhile, with days before the stage's end, does not go out unseen."""
    co1, mother = sign_in(A, CO1), sign_in(A, MOTHER)
    stage = ok(api.stage(co1), 201)
    seen = ok(api.assess(co1, stage, {"language": "Nói rõ câu"}))
    with school_scope(schools[0].pk):
        enroll(schools[0], make_student(schools[0], "Hoa"), observed["Mầm"])
    changed = {"seen_gaps": ["changed_meanwhile"]}
    for with_gaps in (True, False):  # before it asks for the gaps
        refusal(api.release(co1, stage, with_gaps, seen=seen), changed)
    now = ok(api.sheet(co1, stage))
    assert "Hoa" in [one["name"] for one in now["children"]]
    fewer = {**now, "children": now["children"][:-1]}
    refusal(api.release(co1, stage, seen=fewer), changed)
    gone = {"id": 0, "in_class_at_end": True, "assessments": []}  # a child who has left since
    more = {**now, "children": [*now["children"], gone]}
    refusal(api.release(co1, stage, seen=more), changed)
    assert told(api.family(mother)) == NOTHING
    with school_scope(schools[0].pk):
        assert not StageRelease.objects.exists()
    turned = {**now, "children": now["children"][::-1]}
    ok(api.release(co1, stage, seen=turned))  # the same ones, in whatever order


@pytest.mark.parametrize(
    "colleagues",
    [
        """INSERT INTO preschool_stageassessment
          (school_id, stage_id, student_id, domain, text, by_id, at)
          VALUES (%(school)s, %(stage)s, %(student)s, 'social', 'Của cô 2', %(by)s, now())""",
        """UPDATE preschool_stageassessment SET text = 'Của cô 2', by_id = %(by)s, at = now()
          WHERE stage_id = %(stage)s""",
    ],
    ids=["written", "changed"],
)
def test_a_release_that_waited_behind_a_text_is_refused(
    schools, observed, api, app_conn, lock_wait, colleagues
):
    co1 = sign_in(A, CO1)
    stage = ok(api.stage(co1), 201)
    seen = ok(api.assess(co1, stage, {"language": "Nói rõ câu"}))
    ids = {"school": schools[0].pk, "stage": stage["id"]}
    ids |= {"student": observed["bong"].pk, "by": observed["co2"].pk}
    response = behind(
        app_conn,
        lock_wait,
        schools[0],
        colleagues,
        ids,
        lambda: api.release(co1, stage, seen=seen),
    )
    refusal(response, {"texts": ["changed_meanwhile"]})
    with school_scope(schools[0].pk):
        assert not StageRelease.objects.exists()


def test_a_withdrawal_that_waited_behind_another_takes_back_no_later_release(
    schools, observed, api, app_conn, lock_wait
):
    co1 = sign_in(A, CO1)
    stage = ok(api.stage(co1), 201)
    ok(api.assess(co1, stage, {"language": "Nói rõ câu"}))
    seen = ok(api.release(co1, stage))
    step = """INSERT INTO preschool_stagerelease
      (school_id, stage_id, action, reason, with_marks, by_id, at)
      VALUES (%s, %s, %s, %s, false, %s, now())"""
    of_stage, by = [schools[0].pk, stage["id"]], observed["co2"].pk
    response = behind(
        app_conn,
        lock_wait,
        schools[0],
        step,
        [*of_stage, "withdraw", "Viết nhầm", by],
        lambda: api.withdraw(co1, stage, seen=seen),
        then=(step, [*of_stage, "release", "", by]),
    )
    changed = {"last_release": ["changed_meanwhile"]}
    refusal(response, changed)
    refusal(api.withdraw(co1, stage, seen=seen), changed)
    assert ok(api.family(sign_in(A, MOTHER)))["stages"]
    path = f"preschool/stages/{stage['id']}/withdraw/"
    left_out = api.ask(co1, path, {"reason": "Viết nhầm"})
    assert (left_out.status_code, set(left_out.json())) == (400, {"last_release"})
    withdrawn = ok(api.withdraw(co1, stage))
    assert ok(api.withdraw(co1, stage, seen=seen)) == withdrawn  # withdrawn already: as it is


def test_a_release_that_waited_behind_the_marks_turned_off_is_refused(
    schools, api, app_conn, lock_wait
):
    co1 = sign_in(A, CO1)
    ok(api.marks(sign_in(A, BOARD), True))
    stage = ok(api.stage(co1), 201)
    ok(api.assess(co1, stage, {"language": {"mark": "reached"}}))
    response = behind(
        app_conn,
        lock_wait,
        schools[0],
        "UPDATE preschool_preschoolsetting SET uses_marks = false WHERE school_id = %s",
        [schools[0].pk],
        lambda: api.release(co1, stage),
    )
    refusal(response, {"uses_marks": ["changed_meanwhile"]})
    with school_scope(schools[0].pk):
        assert not StageRelease.objects.exists()


def test_a_stage_is_released_from_its_last_day(api):
    co1 = sign_in(A, CO1)
    stage = ok(api.stage(co1, last=TODAY + DAY), 201)
    ok(api.assess(co1, stage, {"language": "Đang viết"}))
    for with_gaps in (True, False):
        refusal(api.release(co1, stage, with_gaps), constraint("stagerelease_from_its_last_day"))


def test_a_family_reads_only_notes_marked_for_it_and_released_stages(api):
    co1, co2, mother = sign_in(A, CO1), sign_in(A, CO2), sign_in(A, MOTHER)
    assert told(api.family(mother)) == NOTHING
    hidden = ok(api.note(co1, text=SECRET), 201)
    ok(api.note(co2, "cun", text=SECRET, for_family=True), 201)  # another child's
    stage = ok(api.stage(co1), 201)
    ok(api.assess(co1, stage, {"language": SECRET}))
    ok(api.assess(co1, stage, {"language": SECRET}, "cun"))
    assert told(api.family(mother)) == NOTHING  # not even that there is something
    ok(api.note(co2, text="Hát hay", domains=["aesthetic"], for_family=True), 201)
    shown = told(api.family(mother))
    assert shown == {
        "notes": [{"on": str(TODAY), "domains": ["aesthetic"], "text": "Hát hay", "by_name": CO2}],
        "stages": [],
    }
    seen = ok(api.sheet(co1, stage))
    ok(api.assess(co1, stage, {"language": "Nói rõ câu", "physical": "Đi vững"}, seen=seen))
    ok(api.release(co1, stage))
    shown = told(api.family(mother))
    assert shown["stages"] == [
        {
            **THEME,
            "from_on": str(TODAY - 5 * DAY),
            "to_on": str(TODAY),
            "assessments": [
                {"domain": "physical", "text": "Đi vững", "mark": None, "by_name": CO1},
                {"domain": "language", "text": "Nói rõ câu", "mark": None, "by_name": CO1},
            ],
        }
    ]
    assert SECRET not in json.dumps(shown, ensure_ascii=False)
    assert told(api.family(sign_in(A, FATHER))) == shown
    # A note taken back from the family is gone again; one given to it is there.
    ok(api.change(co1, hidden, text="Vẽ nhà", for_family=True))
    assert [n["text"] for n in told(api.family(mother))["notes"]] == ["Hát hay", "Vẽ nhà"]
    ok(api.change(co1, hidden, text="Vẽ nhà", for_family=False))
    assert told(api.family(mother)) == shown


def test_a_released_stage_with_nothing_of_the_child_is_not_in_their_answer(api):
    co1, mother = sign_in(A, CO1), sign_in(A, MOTHER)
    stage = ok(api.stage(co1), 201)
    seen = ok(api.assess(co1, stage, {"language": SECRET}))
    ok(api.assess(co1, stage, {"language": ""}, seen=seen))
    ok(api.assess(co1, stage, {"language": SECRET}, "dau"))
    ok(api.release(co1, stage))
    assert told(api.family(mother)) == NOTHING


def test_a_withdrawn_stage_leaves_no_trace_until_it_is_released_again(schools, api):
    co1, co2, mother = sign_in(A, CO1), sign_in(A, CO2), sign_in(A, MOTHER)
    stage = ok(api.stage(co1), 201)
    ok(api.withdraw(co1, stage))  # not released: as it is
    seen = ok(api.assess(co1, stage, {"language": "Nhầm bạn"}))
    ok(api.release(co1, stage))
    released = constraint("stageassessment_not_while_released")
    refusal(api.assess(co2, stage, {"language": "Sửa"}, seen=seen), released)
    for reason in ("", "  "):
        assert list(api.withdraw(co1, stage, reason).json()) == ["reason"]
    assert told(api.family(mother))["stages"]
    withdrawn = ok(api.withdraw(co2, stage, SECRET))
    last = withdrawn["last_release"]
    said = {"action": "withdraw", "reason": SECRET, "at": last["at"], "by_name": CO2}
    assert last == {"id": last["id"], **said}
    assert withdrawn["can_write"] is True
    assert told(api.family(mother)) == NOTHING
    ok(api.assess(co2, stage, {"language": "Nói rõ câu"}, seen=seen))
    assert told(api.family(mother)) == NOTHING
    ok(api.release(co2, stage))
    shown = told(api.family(mother))
    assert [a["text"] for a in shown["stages"][0]["assessments"]] == ["Nói rõ câu"]
    assert SECRET not in json.dumps(shown, ensure_ascii=False)
    with school_scope(schools[0].pk):
        actions = StageRelease.objects.order_by("id").values_list("action", flat=True)
        assert list(actions) == ["release", "withdraw", "release"]


# --- marks ---------------------------------------------------------------------------------------


def test_marks_are_written_and_shown_only_while_the_school_uses_them(schools, api):
    co1, board, mother = sign_in(A, CO1), sign_in(A, BOARD), sign_in(A, MOTHER)
    assert ok(api.marks(board)) == {"uses_marks": False}
    stage = ok(api.stage(co1), 201)
    marked = {
        "language": {"text": "Nói rõ câu", "mark": "reached"},
        "social": {"mark": "developing"},
    }
    refused = constraint("stageassessment_marks_are_used")
    refusal(api.assess(co1, stage, marked), refused)
    assert ok(api.marks(board, True)) == {"uses_marks": True}
    seen = ok(api.assess(co1, stage, marked))
    assert seen["uses_marks"] is True
    assert written(seen) == {"language": ("Nói rõ câu", "reached"), "social": ("", "developing")}
    ok(api.release(co1, stage))

    def family():
        return [
            {a["domain"]: a["mark"] for a in stage["assessments"]}
            for stage in told(api.family(mother))["stages"]
        ]

    assert family() == [{"language": "reached", "social": "developing"}]
    ok(api.marks(board, False))
    # Kept, not shown: a domain with a mark alone says nothing now, not even that it is there.
    assert family() == [{"language": None}]
    ok(api.withdraw(co1, stage))
    hidden = ok(api.sheet(co1, stage))
    assert written(hidden) == {"language": ("Nói rõ câu", None), "social": ("", None)}
    # A text saved without a mark, as the screen does then, leaves the mark; clearing it is refused.
    ok(api.assess(co1, stage, {"language": "Nói cả câu"}, seen=hidden))
    seen = ok(api.sheet(co1, stage))
    refusal(api.assess(co1, stage, {"social": {"mark": None}}, seen=seen), refused)
    with school_scope(schools[0].pk):
        kept = dict(StageAssessment.objects.values_list("domain", "mark"))
        assert kept == {"language": "reached", "social": "developing"}
    # Released while nobody sees the marks, they stay hidden though the School turns them on.
    ok(api.release(co1, stage))
    ok(api.marks(board, True))
    assert family() == [{"language": None}]
    assert written(ok(api.sheet(co1, stage)))["language"] == ("Nói cả câu", "reached")
    ok(api.withdraw(co1, stage))
    ok(api.release(co1, stage))
    assert family() == [{"language": "reached", "social": "developing"}]


def test_a_mark_sent_without_a_text_leaves_the_text_as_it_is(observed, api):
    """Whoever touched the mark alone does not send the text of a colleague back."""
    co1 = sign_in(A, CO1)
    ok(api.marks(sign_in(A, BOARD), True))
    stage = ok(api.stage(co1), 201)
    seen = ok(api.assess(co1, stage, {"language": "Nói rõ câu"}))
    [language] = child(seen, "bong")["assessments"]
    entries = [
        {"domain": "language", "mark": "reached", "expected": language["at"]},
        {"domain": "social", "mark": "developing", "expected": None},
    ]
    body = {"student": observed["bong"].pk, "assessments": entries}
    saved = ok(api.ask(co1, f"preschool/stages/{stage['id']}/assessments/", body, "put"))
    assert written(saved) == {"language": ("Nói rõ câu", "reached"), "social": ("", "developing")}


def test_a_mark_sent_while_they_are_off_is_compared_with_nothing(api):
    """No answer tells which mark is kept, or that there is one."""
    co1, board = sign_in(A, CO1), sign_in(A, BOARD)
    ok(api.marks(board, True))
    stage = ok(api.stage(co1), 201)
    seen = ok(api.assess(co1, stage, {"language": {"text": "Rõ", "mark": "reached"}}))
    ok(api.marks(board, False))
    for mark in ("reached", "developing", None):
        for sheet in (seen, None):  # up to date, and stale
            given = {"language": {"text": "Rõ", "mark": mark}}
            refusal(
                api.assess(co1, stage, given, seen=sheet),
                constraint("stageassessment_marks_are_used"),
            )


def test_a_mark_that_waited_behind_the_marks_turned_off_is_not_written(
    schools, api, app_conn, lock_wait
):
    co1 = sign_in(A, CO1)
    ok(api.marks(sign_in(A, BOARD), True))
    stage = ok(api.stage(co1), 201)
    response = behind(
        app_conn,
        lock_wait,
        schools[0],
        "UPDATE preschool_preschoolsetting SET uses_marks = false WHERE school_id = %s",
        [schools[0].pk],
        lambda: api.assess(co1, stage, {"language": {"text": "Rõ", "mark": "reached"}}),
    )
    refusal(response, constraint("stageassessment_marks_are_used"))
    with school_scope(schools[0].pk):
        assert not StageAssessment.objects.exists()


def test_marks_are_turned_off_after_the_mark_being_written(
    schools, observed, api, app_conn, lock_wait
):
    co1, board = sign_in(A, CO1), sign_in(A, BOARD)
    ok(api.marks(board, True))
    stage = ok(api.stage(co1), 201)
    marked = """INSERT INTO preschool_stageassessment
      (school_id, stage_id, student_id, domain, text, mark, by_id, at)
      VALUES (%s, %s, %s, 'language', '', 'reached', %s, now())"""
    row = [schools[0].pk, stage["id"], observed["bong"].pk, observed["co1"].pk]
    ok(behind(app_conn, lock_wait, schools[0], marked, row, lambda: api.marks(board, False)))
    assert written(ok(api.sheet(co1, stage))) == {"language": ("", None)}


def test_only_the_principal_board_says_whether_the_school_uses_marks(schools, api, admin_a):
    for who in (CO1, "admin-a@example.com", MOTHER):
        client = sign_in(A, who)
        assert api.marks(client).status_code == api.marks(client, True).status_code == 403, who
    ok(api.marks(sign_in(A, BOARD), True))
    member(schools[1], make_account("board-b@example.com"), "principal_board")
    other = sign_in(B, "board-b@example.com")
    assert ok(api.marks(other, host=B)) == {"uses_marks": False}


# --- who -----------------------------------------------------------------------------------------


def test_who_writes_and_reads_observations(schools, observed, api, admin_a):
    a, b = schools
    music = teacher(a, "music@example.com")
    with school_scope(a.pk):
        teach(a, music, make_subject(a, "MUSIC"), observed["Mầm"])
    co1, board = sign_in(A, CO1), sign_in(A, BOARD)
    note = ok(api.note(co1, text=SECRET), 201)
    stage = ok(api.stage(co1, name=SECRET), 201)
    ok(api.assess(co1, stage, {"language": SECRET}))

    def reads(client, host=A):
        return (
            api.notes(client, host=host),
            api.class_notes(client, host=host),
            api.stages(client, host=host),
            api.sheet(client, stage, host=host),
        )

    def writes(client, host=A):
        return (
            api.note(client, host=host),
            api.change(client, note, host=host),
            api.stage(client, TODAY - 9 * DAY, TODAY - 8 * DAY, host=host),
            api.assess(client, stage, {"social": "x"}, host=host),
            api.release(client, stage, host=host),
            api.withdraw(client, stage, host=host),
            api.change_stage(client, stage, host=host),
            api.drop_stage(client, stage, host=host),
        )

    assert ok(api.notes(board))[0]["can_edit"] is ok(api.sheet(board, stage))["can_write"] is False
    assert all(SECRET in response.content.decode() for response in reads(board))
    assert {response.status_code for response in writes(board)} == {403}
    for who in (
        CO3,
        "alice@example.com",
        "music@example.com",
        "admin-a@example.com",
        MOTHER,
        OTHER,
    ):
        client = sign_in(A, who)
        for response in (*reads(client), *writes(client)):
            assert response.status_code == 403, who
            assert SECRET not in response.content.decode()
        if who != MOTHER:
            assert api.family(client).status_code == 404, who
    assert api.family(sign_in(A, AUNT)).status_code == 404  # a Guardian whose link ended
    member(b, make_account("board-b@example.com"), "principal_board")
    other = sign_in(B, "board-b@example.com")
    for response in (*reads(other, B), *writes(other, B), api.family(other, host=B)):
        assert response.status_code == 404


def test_a_child_who_moved_up_is_not_an_open_book_to_the_new_teacher(schools, observed, api):
    """Bông goes to 7A, led by alice and by now by co1@ too: what was observed is not the other
    Levels', as the health record."""
    co1, alice, board = (sign_in(A, who) for who in (CO1, "alice@example.com", BOARD))
    before = str(TODAY - DAY)
    note = ok(api.note(co1, on=before, text=SECRET), 201)
    with school_scope(schools[0].pk):
        RoleAssignment.objects.create(
            school=schools[0],
            membership=observed["co1"],
            role=RoleAssignment.Role.HOMEROOM_TEACHER,
            school_year=observed["year"],
            school_class=observed["7A"],
            valid_from=TODAY - DAY,
        )
    change_class(schools[0], observed, "bong", "7A", TODAY)
    for client in (co1, alice):
        assert api.notes(client).status_code == 403
        assert api.note(client, on=before).status_code == 403
        assert api.change(client, note).status_code == 403
    assert ok(api.class_notes(co1)) == []
    assert [n["text"] for n in ok(api.notes(board))] == [SECRET]
    assert [n["text"] for n in ok(api.class_notes(board))] == [SECRET]


def test_a_teacher_who_is_a_guardian_reaches_only_the_linked_child(schools, observed, api):
    with school_scope(schools[0].pk):
        GuardianLink.objects.create(
            school=schools[0],
            membership=observed["co1"],
            student=observed["gau"],
            relation="mother",
            valid_from=TODAY - DAY,
        )
    ok(api.note(sign_in(A, CO3), "gau", text=SECRET), 201)
    co1 = sign_in(A, CO1)
    assert told(api.family(co1, "gau")) == NOTHING
    assert api.family(co1, "bong").status_code == 404  # of the class they lead
    assert api.notes(co1, "gau").status_code == 403


def test_a_family_no_longer_reads_the_notes_after_the_child_has_left(schools, observed, api):
    mother = sign_in(A, MOTHER)
    ok(api.note(sign_in(A, CO1), for_family=True), 201)
    assert told(api.family(mother))["notes"]
    with school_scope(schools[0].pk):
        Enrollment.objects.filter(student=observed["bong"]).update(
            valid_to=TODAY - DAY, reason_ended=Enrollment.ReasonEnded.TRANSFER_OUT
        )
    assert told(api.family(mother)) == NOTHING


def test_what_reads_scores_refuses_a_class_with_the_observation_profile(schools, observed, api):
    co1, board = sign_in(A, CO1), sign_in(A, BOARD)
    klass = observed["Mầm"].pk
    with school_scope(schools[0].pk):
        assert AssessmentProfileVersion.observation_for(observed["Mầm"]) is not None
        assert AssessmentProfileVersion.in_force_for(observed["Mầm"]) is None
        term = observed["year"].term_set.create(
            school=schools[0],
            name="HK I",
            starts_on=observed["year"].starts_on,
            ends_on=observed["year"].ends_on,
        )
    asked = f"?school_class={klass}&term={term.pk}"
    for path, code in (
        (f"setup/conduct/{asked}", "not_secondary"),
        (f"setup/class-results/{asked}", "not_secondary"),
        (f"setup/traits/{asked}&checkpoint=end_term", "not_primary"),
    ):
        refusal(api.ask(co1, path), {"school_class": [code]})
    locks = ok(api.ask(board, f"setup/semester-locks/?term={term.pk}"))
    assert observed["Mầm"].name not in json.dumps(locks, ensure_ascii=False)


# --- what is kept out ----------------------------------------------------------------------------


def test_no_word_reaches_the_audit_log_a_notice_a_mail_or_a_log_line(
    schools, observed, api, caplog
):
    co1, board = sign_in(A, CO1), sign_in(A, BOARD)
    ok(api.marks(board, True))
    note = ok(api.note(co1, text=SECRET), 201)
    ok(api.change(co1, note, text=SECRET * 2))
    stage = ok(api.stage(co1, name=SECRET), 201)
    seen = ok(api.assess(co1, stage, {"language": SECRET}))
    ok(api.assess(co1, stage, {"language": {"text": SECRET * 2, "mark": "reached"}}, seen=seen))
    ok(api.release(co1, stage))
    ok(api.withdraw(co1, stage, SECRET))
    unused = ok(api.stage(co1, kind="month", name=SECRET), 201)
    ok(api.change_stage(co1, unused, name=SECRET * 2))
    assert api.drop_stage(co1, unused).status_code == 204
    with school_scope(schools[0].pk):
        events = list(
            AuditEvent.objects.filter(target_table__startswith="preschool_").order_by("id")
        )
        assert not Notice.objects.exists()
    assert [(e.target_table, e.action) for e in events] == [
        ("preschool_preschoolsetting", "insert"),
        ("preschool_observation", "update"),
        ("preschool_stage", "insert"),
        ("preschool_stageassessment", "update"),
        ("preschool_stagerelease", "insert"),
        ("preschool_stagerelease", "insert"),
        ("preschool_stage", "insert"),
        ("preschool_stage", "stage.rename"),
        ("preschool_stage", "delete"),
    ]
    assert {e.actor_membership_id for e in events[1:]} == {observed["co1"].pk}
    said = json.dumps([event.details for event in events], ensure_ascii=False)
    assert SECRET not in said and "reached" not in said
    assert mail.outbox == []
    assert not [r for r in caplog.records if SECRET in JsonFormatter().format(r)]


@pytest.mark.parametrize("path", ["note", "assess", "release"])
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
    schools, observed, api, app_conn, lock_wait, first, then, mode, path
):
    """As `test_day_attendance_api.test_a_save_never_deadlocks_with`."""
    if path == "release" and first != "schools_schoolyear":
        pytest.skip("a release holds no child")
    client = sign_in(A, CO1)
    stage = ok(api.stage(client), 201)
    with school_scope(schools[0].pk):
        held = {
            "schools_schoolyear": observed["year"].pk,
            "schools_schoolclass": observed["Mầm"].pk,
            "schools_student": observed["bong"].pk,
            "schools_enrollment": Enrollment.objects.get(student=observed["bong"]).pk,
        }
    write = {
        "note": lambda: api.note(client),
        "assess": lambda: api.assess(client, stage, {"language": "x"}),
        "release": lambda: api.release(client, stage),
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


def test_the_query_counts_do_not_grow_with_the_class_the_notes_or_the_stages(
    schools, observed, api
):
    co1, mother = sign_in(A, CO1), sign_in(A, MOTHER)
    kinds = ("theme", "month", "year_end")

    def fill(kind, names):
        stage = ok(api.stage(co1, kind=kind), 201)
        for name in names:
            ok(api.note(co1, name, for_family=True), 201)
            ok(api.assess(co1, stage, dict.fromkeys(DOMAINS, "x"), name))
        ok(api.release(co1, stage))
        return stage

    def counts(stage):
        found = []
        for request in (
            lambda: api.notes(co1),
            lambda: api.class_notes(co1),
            lambda: api.stages(co1),
            lambda: api.sheet(co1, stage),
            lambda: api.family(mother),
        ):
            with CaptureQueriesContext(connection) as queries:
                ok(request())
            found.append(len(queries))
        return found

    before = counts(fill(kinds[0], ["bong"]))
    with school_scope(schools[0].pk):
        for number in range(10):
            observed[f"b{number}"] = make_student(schools[0], f"b{number}")
            enroll(schools[0], observed[f"b{number}"], observed["Mầm"])
    names = ["bong", "cun", "dau", *(f"b{number}" for number in range(10))]
    fill(kinds[1], names)
    assert counts(fill(kinds[2], names)) == before
