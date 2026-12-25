"""Writing, finding, reading, archiving and copying questions through the API, as the app role."""

import json
import re
from base64 import b64encode
from urllib.parse import parse_qs, urlsplit

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext
from rest_framework import serializers as drf

from accounts.models import Membership, RoleAssignment
from content import serializers as content_serializers
from online_tests import serializers
from online_tests.models import Question, QuestionVersion
from schools.models import Subject
from tenancy.rls import school_scope
from testing import A, B

from .conftest import DAY, TODAY, Role, assign, behind, image_document, text_document

pytestmark = pytest.mark.usefixtures("as_app_role")

READERS = ("board", "gl_science", "chem", "chem2", "physics")
NO_BANK = ("admin", "homeroom", "primary", "student", "nobody")


def math_document(latex, kind="mathBlock"):
    return {"v": 1, "type": "doc", "content": [{"type": kind, "attrs": {"latex": latex}}]}


def count_in(world, model=Question):
    with school_scope(world["school"].pk):
        return model.objects.count()


def end_roles(world, name):
    with school_scope(world["school"].pk):
        RoleAssignment.objects.filter(membership=world[name]).update(valid_to=TODAY - DAY)


# --- the slice's "done when" ------------------------------------------------------------------


def test_a_chemistry_question_is_written_found_and_copied_and_hidden_from_another_group(
    world, call, body, upload
):
    image = upload("chem").json()["id"]
    content = image_document(image, line="Cân bằng phương trình")
    content["content"].append({"type": "mathBlock", "attrs": {"latex": r"\ce{2H2 + O2 -> 2H2O}"}})
    written = call("chem", "post", "questions/", body(content=content))
    assert written.status_code == 201, written.content
    pk = written.json()["id"]

    found = call("chem2", "get", "questions/", q="can bang phuong trinh").json()["results"]
    assert [q["id"] for q in found] == [pk]
    assert found[0]["content"] == content
    copy = {"subject": world["CHEM"].pk, "grade_number": 9}
    copied = call("chem2", "post", f"questions/{pk}/copy/", copy)
    assert copied.status_code == 201, copied.content
    assert copied.json()["id"] != pk

    assert call("maths", "get", "questions/").json()["results"] == []
    assert call("maths", "get", f"questions/{pk}/").status_code == 404
    markup = {"type": "html", "content": [{"type": "text", "text": "<script>"}]}
    refused = call("chem", "post", "questions/", body(content={**content, "content": [markup]}))
    assert (refused.status_code, refused.json()) == (400, {"content": ["unknown_node"]})


# --- writing ----------------------------------------------------------------------------------


def test_what_is_saved_is_what_was_sent_with_the_options_named_anew(world, call, body):
    sent = body()
    response = call("chem", "post", "questions/", sent)
    assert response.status_code == 201, response.content
    given = response.json()
    ids = [o["id"] for o in given["options"]]
    assert all(re.fullmatch("[a-z0-9]{8}", pk) for pk in ids) and len(set(ids)) == 4
    assert [o["content"] for o in given["options"]] == [o["content"] for o in sent["options"]]
    assert given["answer"] == {"option": ids[1]}
    assert {k: given[k] for k in ("kind", "chapter", "difficulty", "content", "solution")} == {
        k: sent[k] for k in ("kind", "chapter", "difficulty", "content", "solution")
    }
    assert (given["subject"], given["grade_number"]) == (world["CHEM"].pk, 8)
    assert (given["author"], given["author_name"]) == (world["chem"].pk, "Chem")
    assert (given["number"], given["latest"], given["archived"]) == (1, 1, False)
    assert given["can"] == {"edit": True, "copy": True}
    assert call("chem", "get", f"questions/{given['id']}/").json() == given


@pytest.mark.parametrize(
    ("fields", "answer"),
    [
        (
            {"kind": "true_false", "answer": {"statements": dict(a=True, b=False, c=True, d=True)}},
            [True, False, True, True],
        ),
        (
            {
                "kind": "short_answer",
                "options": [],
                "answer": {"accepted": [" 2,5 ", "2.5"], "match_case": True},
            },
            {"accepted": ["2,5", "2.5"], "match_case": True},
        ),
        ({"kind": "written", "options": [], "answer": {}}, {}),
    ],
    ids=["true_false", "short_answer", "written"],
)
def test_each_kind_keeps_its_answer(made, fields, answer):
    given = made(**fields)
    if fields["kind"] == "true_false":
        assert list(given["answer"]) == ["statements"]
        found = [given["answer"]["statements"][o["id"]] for o in given["options"]]
        assert found == answer
    else:
        assert given["answer"] == answer


def test_a_written_question_needs_no_options_answer_solution_or_chapter(call, body):
    sent = body(kind="written")
    for field in ("options", "answer", "solution", "chapter"):
        del sent[field]
    given = call("chem", "post", "questions/", sent)
    assert given.status_code == 201, given.content
    found = given.json()
    assert (found["options"], found["answer"], found["solution"]) == ([], {}, None)
    assert found["chapter"] == ""


@pytest.mark.parametrize(
    ("fields", "refused"),
    [
        ({"answer": {"option": "e"}}, {"answer": ["does_not_fit"]}),
        ({"answer": {"option": None}}, {"answer": ["does_not_fit"]}),
        ({"answer": {"option": ["b"]}}, {"answer": ["does_not_fit"]}),
        ({"answer": {"option": "b", "more": 1}}, {"answer": ["does_not_fit"]}),
        ({"answer": {}}, {"answer": ["does_not_fit"]}),
        ({"answer": []}, {"answer": ["does_not_fit"]}),
        ({"answer": "b"}, {"answer": ["does_not_fit"]}),
        ({"options": []}, {"options": ["wrong_count"]}),
        ({"kind": "written"}, {"options": ["wrong_count"]}),
        ({"kind": "short_answer"}, {"options": ["wrong_count"]}),
        ({"kind": "true_false"}, {"answer": ["does_not_fit"]}),
        (
            {"kind": "true_false", "answer": {"statements": dict(a=True, b=True, c=True)}},
            {"answer": ["does_not_fit"]},
        ),
        (
            {"kind": "true_false", "answer": {"statements": dict.fromkeys("abcd", 1)}},
            {"answer": ["does_not_fit"]},
        ),
        (
            {"kind": "true_false", "answer": {"statements": [True] * 4}},
            {"answer": ["does_not_fit"]},
        ),
        *(
            (
                {"kind": "short_answer", "options": [], "answer": answer},
                {"answer": ["does_not_fit"]},
            )
            for answer in (
                {"accepted": [], "match_case": False},
                {"accepted": ["x"] * 11, "match_case": False},
                {"accepted": ["x" * 101], "match_case": False},
                {"accepted": ["  "], "match_case": False},
                {"accepted": [2], "match_case": False},
                {"accepted": "x", "match_case": False},
                {"accepted": ["x"], "match_case": "no"},
                {"accepted": ["x"]},
                {"accepted": ["a\x00"], "match_case": False},
                {"accepted": ["a" + chr(0xD800)], "match_case": False},
            )
        ),
        ({"solution": {"v": 1}}, {"solution": ["malformed"]}),
        ({"solution": math_document(r"\href{x}{y}")}, {"solution": ["latex_command"]}),
        ({"content": text_document(" ")}, {"content": ["required"]}),
        ({"content": "abc"}, {"content": ["malformed"]}),
        ({"content": json.dumps(text_document("a"))}, {"content": ["malformed"]}),
    ],
    ids=lambda v: str(v)[:60],
)
def test_what_does_not_fit_is_refused(world, call, body, fields, refused):
    response = call("chem", "post", "questions/", body(**fields))
    assert (response.status_code, response.json()) == (400, refused)
    assert count_in(world) == 0


def test_options_are_checked_one_by_one(call, body):
    options = body()["options"]
    options[2]["content"] = math_document(r"\def\a{b}")
    refused = call("chem", "post", "questions/", body(options=options)).json()
    assert refused == {"options": {"2": {"content": ["latex_command"]}}}
    options = body()["options"]
    options[2]["id"] = "a"
    refused = call("chem", "post", "questions/", body(options=options)).json()
    assert refused == {"options": ["duplicate"]}
    options = [{"id": str(n), "content": text_document("x")} for n in range(7)]
    response = call("chem", "post", "questions/", body(options=options, answer={"option": "1"}))
    assert response.status_code == 400 and list(response.json()) == ["options"]


def test_what_is_sent_beside_an_option_is_not_kept(made, body):
    options = body()["options"]
    options[1]["right"] = True
    given = made(options=options)
    assert {key for o in given["options"] for key in o} == {"id", "content"}


@pytest.mark.parametrize(
    "fields",
    [
        {"grade_number": 5},
        {"grade_number": 13},
        {"kind": "essay"},
        {"difficulty": "hard"},
        {"chapter": "x" * 201},
        {"chapter": "a\x00b"},
        {"subject": 10**30},
        {"subject": None},
        {"content": None},
    ],
    ids=str,
)
def test_a_field_out_of_its_range_is_refused(call, body, fields):
    response = call("chem", "post", "questions/", body(**fields))
    assert response.status_code == 400
    assert list(response.json()) == list(fields)


def test_an_inactive_subject_or_one_of_another_school_is_refused(world, call, body):
    with school_scope(world["school"].pk):
        Subject.objects.filter(pk=world["PHYS"].pk).update(is_active=False)
    for who, subject in (("physics", world["PHYS"]), ("chem", world["other"]["CHEM"])):
        response = call(who, "post", "questions/", body(subject=subject.pk))
        assert (response.status_code, list(response.json())) == (400, ["subject"]), who
    assert count_in(world) == 0


# --- a hostile body ---------------------------------------------------------------------------


def send_raw(client_of, data):
    return client_of("chem").post(
        "/api/online-tests/questions/", data, content_type="application/json", HTTP_HOST=A
    )


@pytest.mark.parametrize(
    "data",
    [
        "[" * 100_000,
        '{"content":' * 50_000 + "1" + "}" * 50_000,
        '{"content": 1' + "0" * 5000 + "}",
        '{"content": NaN}',
        '{"content": ',
        "[]",
        "null",
        '"abc"',
        b"\xff\xfe",
    ],
    ids=["arrays", "objects", "number", "nan", "cut", "list", "null", "string", "bytes"],
)
def test_a_hostile_body_is_a_bad_request(world, client_of, data):
    assert send_raw(client_of, data).status_code == 400
    assert count_in(world) == 0


def test_a_body_past_every_documents_limit_is_not_read(world, client_of, body):
    response = send_raw(client_of, json.dumps(body(padding="x" * 1024 * 1024)))
    assert (response.status_code, response.json()) == (400, {"content": ["too_large"]})
    assert count_in(world) == 0


def test_of_a_key_sent_twice_only_the_one_that_was_checked_is_kept(client_of, body):
    good, bad = json.dumps(text_document("Đúng")), '{"type": "html"}'
    rest = json.dumps(body())[1:]
    rest = rest.replace(json.dumps(body()["content"]), "@", 1)
    refused = send_raw(client_of, "{" + rest.replace("@", f'{good}, "content": {bad}'))
    assert refused.status_code == 400
    kept = send_raw(client_of, "{" + rest.replace("@", f'{bad}, "content": {good}'))
    assert (kept.status_code, kept.json()["content"]) == (201, text_document("Đúng"))


# --- who --------------------------------------------------------------------------------------


@pytest.mark.parametrize("who", ["chem", "chem2"])
def test_a_teacher_of_the_subject_writes_a_question(call, body, who):
    assert call(who, "post", "questions/", body()).status_code == 201


@pytest.mark.parametrize("who", ["board", "gl_science", "physics", "maths", *NO_BANK])
def test_no_one_else_writes_one(world, call, body, who):
    assert call(who, "post", "questions/", body()).status_code == 403
    assert count_in(world) == 0


def test_who_reads_a_question(call, made):
    pk = made()["id"]
    for who in READERS:
        listed = call(who, "get", "questions/")
        assert [q["id"] for q in listed.json()["results"]] == [pk], who
        response = call(who, "get", f"questions/{pk}/")
        assert response.status_code == 200, who
        assert response.json()["can"] == {
            "edit": who == "chem",
            "copy": who in ("chem", "chem2", "physics"),
        }, who
    for who in ("maths", "gl_maths", "art"):
        assert call(who, "get", "questions/").json()["results"] == [], who
        assert call(who, "get", f"questions/{pk}/").status_code == 404, who
    for who in NO_BANK:
        assert call(who, "get", "questions/").status_code == 403, who
        assert call(who, "get", "chapters/").status_code == 403, who
        assert call(who, "get", f"questions/{pk}/").status_code == 404, who


def test_the_subjects_of_the_bank_are_those_whose_questions_are_read(world, call):
    """Each with whether the member writes for it, by name."""
    everything = {"CHEM", "PHYS", "MATH", "ART", "MUSIC"}
    for who, seen, written in (
        ("board", everything, set()),
        ("gl_science", {"CHEM", "PHYS"}, set()),
        ("chem", {"CHEM", "PHYS"}, {"CHEM"}),
        ("physics", {"CHEM", "PHYS"}, {"PHYS"}),
        ("maths", {"MATH"}, {"MATH"}),
        ("art", {"ART"}, {"ART"}),
    ):
        expected = sorted(
            ({"id": world[c].pk, "name": world[c].name, "can_author": c in written} for c in seen),
            key=lambda s: s["name"],
        )
        response = call(who, "get", "subjects/")
        assert (response.status_code, response.json()) == (200, expected), who
    for who in NO_BANK:
        assert call(who, "get", "subjects/").status_code == 403, who
    theirs = call("chem", "get", "subjects/", host=B).json()
    assert [s["id"] for s in theirs] == [world["other"]["CHEM"].pk]


def test_a_subject_no_longer_in_use_is_read_but_not_written_for(world, call):
    with school_scope(world["school"].pk):
        Subject.objects.filter(pk=world["CHEM"].pk).update(is_active=False)
    found = {s["id"]: s["can_author"] for s in call("chem", "get", "subjects/").json()}
    assert found[world["CHEM"].pk] is False


def test_nothing_is_open_without_signing_in(client, world):
    for path in (
        "online-tests/questions/",
        "online-tests/chapters/",
        "online-tests/subjects/",
        "content/images/1/",
    ):
        assert client.get(f"/api/{path}", HTTP_HOST=A).status_code == 403


def test_a_subject_without_a_group_is_its_own_teachers_only(world, call, made):
    pk = made("art", subject=world["ART"].pk)["id"]
    for who in ("art", "board"):
        assert call(who, "get", f"questions/{pk}/").status_code == 200, who
    # Music has no group either: that is no group they share.
    for who in ("art2", "chem", "gl_science"):
        assert call(who, "get", f"questions/{pk}/").status_code == 404, who


def test_another_school_sees_nothing(world, call, made):
    pk = made()["id"]
    assert call("chem", "get", "questions/", host=B).json()["results"] == []
    assert call("chem", "get", f"questions/{pk}/", host=B).status_code == 404
    copy = {"subject": world["other"]["CHEM"].pk, "grade_number": 8}
    assert call("chem", "post", f"questions/{pk}/copy/", copy, host=B).status_code == 404


@pytest.mark.parametrize("action", ["versions", "archive", "restore"])
def test_only_the_author_changes_a_question(call, body, made, action):
    pk = made()["id"]
    sent = body(expected=1)
    for who in ("chem2", "physics", "gl_science", "board"):
        assert call(who, "post", f"questions/{pk}/{action}/", sent).status_code == 403, who
    for who in ("maths", *NO_BANK):
        assert call(who, "post", f"questions/{pk}/{action}/", sent).status_code == 404, who
    found = call("chem", "get", f"questions/{pk}/").json()
    assert (found["latest"], found["archived"]) == (1, False)


def test_the_right_to_edit_ends_with_the_assignment_and_the_question_stays(world, call, body, made):
    pk = made()["id"]
    end_roles(world, "chem")
    assert call("chem", "get", f"questions/{pk}/").status_code == 404
    with school_scope(world["school"].pk):
        assign(world["school"], world["chem"], Role.PRINCIPAL_BOARD)
    found = call("chem", "get", f"questions/{pk}/")
    assert found.json()["can"] == {"edit": False, "copy": False}
    for action in ("versions", "archive", "restore"):
        response = call("chem", "post", f"questions/{pk}/{action}/", body(expected=1))
        assert response.status_code == 403, action
    assert call("chem2", "get", f"questions/{pk}/").status_code == 200


def test_when_the_author_is_gone_colleagues_still_read_and_copy(world, call, made):
    pk = made()["id"]
    with school_scope(world["school"].pk):
        Membership.objects.filter(pk=world["chem"].pk).update(status="inactive")
    assert call("chem2", "get", f"questions/{pk}/").json()["author_name"] == "Chem"
    copy = {"subject": world["CHEM"].pk, "grade_number": 8}
    copied = call("chem2", "post", f"questions/{pk}/copy/", copy)
    assert copied.status_code == 201
    assert copied.json()["can"]["edit"]


# --- versions ---------------------------------------------------------------------------------


def test_a_new_version_leaves_the_earlier_one_as_it_was(call, body, made):
    first = made()
    path = f"questions/{first['id']}/"
    sent = body(
        kind="short_answer",
        options=[],
        answer={"accepted": ["HCl"], "match_case": True},
        content=text_document("Bản hai"),
        expected=1,
    )
    second = call("chem", "post", f"{path}versions/", sent)
    assert second.status_code == 201, second.content
    assert (second.json()["number"], second.json()["kind"]) == (2, "short_answer")
    assert call("chem2", "get", path).json()["content"] == text_document("Bản hai")
    earlier = call("chem", "get", path, version=1).json()
    assert earlier == {**first, "latest": 2}
    for version, status in ((3, 404), (10**30, 404), (0, 400), ("x", 400)):
        assert call("chem", "get", path, version=version).status_code == status, version


def test_the_options_get_new_ids_at_each_saving(call, body, made):
    first = made()
    sent = body(options=first["options"], answer=first["answer"], expected=1)
    second = call("chem", "post", f"questions/{first['id']}/versions/", sent).json()
    before, after = ([o["id"] for o in v["options"]] for v in (first, second))
    assert not set(before) & set(after)
    assert second["answer"] == {"option": after[1]}


def test_a_version_made_from_an_old_one_is_refused(world, call, body, made):
    path = f"questions/{made()['id']}/versions/"
    assert call("chem", "post", path, body(expected=1)).status_code == 201
    for expected in (1, 3):
        response = call("chem", "post", path, body(expected=expected))
        assert (response.status_code, response.json()) == (400, {"expected": ["changed_meanwhile"]})
    response = call("chem", "post", path, body())
    assert (response.status_code, list(response.json())) == (400, ["expected"])
    assert count_in(world, QuestionVersion) == 2


SECOND = """
WITH held AS (SELECT id FROM online_tests_question WHERE id = %s FOR NO KEY UPDATE)
INSERT INTO online_tests_questionversion (school_id, question_id, number, kind, chapter,
    difficulty, content, options, answer, search_text, made_by_id)
SELECT %s, held.id, 2, 'written', '', 'know', '{}', '[]', '{}', '', %s FROM held
"""


def test_a_version_that_waited_behind_another_is_changed_meanwhile(
    world, call, client_of, body, made, app_conn, lock_wait
):
    pk = made()["id"]
    client_of("chem")
    ids = [pk, world["school"].pk, world["chem"].pk]
    response = behind(
        app_conn,
        lock_wait,
        world["school"],
        SECOND,
        ids,
        lambda: call("chem", "post", f"questions/{pk}/versions/", body(expected=1)),
    )
    assert (response.status_code, response.json()) == (400, {"expected": ["changed_meanwhile"]})
    assert count_in(world, QuestionVersion) == 2


# --- archiving and copying --------------------------------------------------------------------


def test_an_archived_question_leaves_the_list_and_comes_back(call, made):
    pk = made()["id"]

    def listed(**query):
        return [q["id"] for q in call("chem2", "get", "questions/", **query).json()["results"]]

    for _ in range(2):  # a second time changes nothing
        response = call("chem", "post", f"questions/{pk}/archive/")
        assert (response.status_code, response.json()["archived"]) == (200, True)
    assert (listed(), listed(archived=1)) == ([], [pk])
    assert call("chem2", "get", f"questions/{pk}/").status_code == 200
    response = call("chem", "post", f"questions/{pk}/restore/")
    assert (response.status_code, response.json()["archived"]) == (200, False)
    assert (listed(), listed(archived=1)) == ([pk], [])


def test_a_copy_is_a_new_question_of_the_copier(world, call, body, made):
    first = made()
    path = f"questions/{first['id']}/"
    call("chem", "post", f"{path}versions/", body(content=text_document("Bản hai"), expected=1))
    call("chem", "post", f"{path}archive/")  # a wrong subject or Grade: archived, then copied
    source = call("chem", "get", path).json()
    response = call(
        "physics", "post", f"{path}copy/", {"subject": world["PHYS"].pk, "grade_number": 11}
    )
    assert response.status_code == 201, response.content
    copied = response.json()
    assert (copied["subject"], copied["grade_number"]) == (world["PHYS"].pk, 11)
    assert (copied["author"], copied["number"]) == (world["physics"].pk, 1)
    assert (copied["archived"], copied["can"]["edit"]) == (False, True)
    for field in ("kind", "chapter", "difficulty", "content", "solution"):
        assert copied[field] == source[field], field
    assert [o["content"] for o in copied["options"]] == [o["content"] for o in source["options"]]
    ids = [o["id"] for o in copied["options"]]
    assert not set(ids) & {o["id"] for o in source["options"]}
    assert copied["answer"] == {"option": ids[1]}
    with school_scope(world["school"].pk):
        origin = Question.objects.get(pk=copied["id"]).copied_from
        assert (origin.question_id, origin.number) == (first["id"], 2)


def test_a_copy_goes_only_where_the_copier_writes(world, call, made):
    pk = made()["id"]
    for who, subject in (("physics", "CHEM"), ("chem", "PHYS"), ("board", "CHEM")):
        copy = {"subject": world[subject].pk, "grade_number": 8}
        assert call(who, "post", f"questions/{pk}/copy/", copy).status_code == 403, who
    copy = {"subject": world["MATH"].pk, "grade_number": 8}
    assert call("maths", "post", f"questions/{pk}/copy/", copy).status_code == 404
    copy = {"subject": world["CHEM"].pk, "grade_number": 5}
    assert call("chem2", "post", f"questions/{pk}/copy/", copy).status_code == 400
    assert count_in(world) == 1


# --- finding ----------------------------------------------------------------------------------


def test_the_list_is_filtered_by_what_the_question_is_now(world, call, body, made):
    old = made(chapter="Bazơ", difficulty="apply", content=text_document("Xưa kia"))
    call(
        "chem",
        "post",
        f"questions/{old['id']}/versions/",
        body(kind="written", options=[], answer={}, content=text_document("Nay"), expected=1),
    )
    physics = made("physics", subject=world["PHYS"].pk, grade_number=9, chapter="Lực")

    def listed(**query):
        response = call("chem", "get", "questions/", **query)
        assert response.status_code == 200, response.content
        return [q["id"] for q in response.json()["results"]]

    both = [physics["id"], old["id"]]  # newest first
    assert listed() == both
    assert listed(subject=world["CHEM"].pk) == [old["id"]]
    assert listed(subject=world["MATH"].pk) == []
    assert listed(grade=9) == [physics["id"]]
    assert listed(kind="written") == [old["id"]]
    assert listed(kind="single_choice") == [physics["id"]]
    assert listed(difficulty="apply") == []
    assert listed(difficulty="know") == both
    assert listed(chapter="Bazơ") == []
    assert listed(chapter="Axit") == [old["id"]]
    assert listed(q="xua kia") == []
    assert listed(q="nay") == [old["id"]]
    assert listed(mine=1) == [old["id"]]
    assert listed(kind="written", grade=9) == []


@pytest.mark.parametrize(
    ("q", "found"),
    [
        ("điện phân", True),
        ("DIEN PHAN", True),
        ("  dien   phan ", True),
        ("H2SO4", True),
        (r"\ce{", True),
        ("phương án bốn", True),
        ("%", False),
        ("dien_phan", False),
        ("ion", False),
        ("mật", False),
    ],
)
def test_words_are_found_without_accents_and_never_in_the_answer(made, call, q, found):
    content = text_document("Điện phân dung dịch")
    content["content"].append({"type": "mathBlock", "attrs": {"latex": r"\ce{H2SO4}"}})
    lines = ("một", "hai", "ba", "bốn")
    options = [{"id": n, "content": text_document(f"Phương án {n}")} for n in lines]
    made(
        content=content,
        options=options,
        answer={"option": "hai"},
        solution=text_document("Bí mật: vì có ion"),
    )
    assert bool(call("chem2", "get", "questions/", q=q).json()["results"]) is found


def test_an_accepted_answer_is_not_searched(made, call):
    made(kind="short_answer", options=[], answer={"accepted": ["BIMAT"], "match_case": False})
    assert call("chem2", "get", "questions/", q="chat nao").json()["results"]
    assert call("chem2", "get", "questions/", q="bimat").json()["results"] == []


def test_a_sign_that_stands_for_letters_is_found_by_them(made, call):
    made(content=text_document("Đun ở 25 ℃"))
    for q in ("25 °c", "25 °C", "25 ℃"):
        assert call("chem2", "get", "questions/", q=q).json()["results"], q


@pytest.mark.parametrize(
    "query",
    [
        {"q": "a\x00"},
        {"subject": "x"},
        {"grade": "x"},
        {"kind": "essay"},
        {"difficulty": "x"},
        {"mine": "x"},
        {"archived": "x"},
        {"chapter": "a\x00"},
    ],
    ids=str,
)
def test_a_filter_that_makes_no_sense_is_refused(call, query):
    response = call("chem", "get", "questions/", **query)
    assert (response.status_code, list(response.json())) == (400, list(query))


@pytest.mark.parametrize("name", ["subject", "grade"])
def test_a_filter_past_any_number_finds_nothing(call, made, name):
    made()
    for path, key in (("questions/", "results"), ("chapters/", "chapters")):
        response = call("chem", "get", path, **{name: 10**30})
        assert (response.status_code, response.json()[key]) == (200, [])


def test_the_chapters_are_those_of_the_bank_now(world, call, body, made):
    made(chapter="Muối")
    made(chapter="Axit")
    made(chapter="Axit", grade_number=9)
    made(chapter="")
    gone = made(chapter="Cũ")
    call("chem", "post", f"questions/{gone['id']}/archive/")
    made("physics", subject=world["PHYS"].pk, chapter="Lực")
    made("maths", subject=world["MATH"].pk, chapter="Hình học")

    def chapters(**query):
        return call("chem2", "get", "chapters/", **query).json()["chapters"]

    assert chapters() == ["Axit", "Lực", "Muối"]
    assert chapters(subject=world["CHEM"].pk) == ["Axit", "Muối"]
    assert chapters(subject=world["CHEM"].pk, grade=9) == ["Axit"]
    assert chapters(subject=world["MATH"].pk) == []


def fill(world, raw_question, raw_version, count):
    with school_scope(world["school"].pk):
        for _ in range(count):
            raw_version(raw_question())


def test_a_page_is_fifty_and_the_next_follows(world, call, raw_question, raw_version):
    fill(world, raw_question, raw_version, 52)
    first = call("chem", "get", "questions/").json()
    assert (len(first["results"]), first["previous"]) == (50, None)
    cursor = parse_qs(urlsplit(first["next"]).query)["cursor"][0]
    second = call("chem", "get", "questions/", cursor=cursor).json()
    assert (len(second["results"]), second["next"]) == (2, None)
    ids = [q["id"] for q in first["results"] + second["results"]]
    assert ids == sorted(ids, reverse=True) and len(set(ids)) == 52


@pytest.mark.parametrize("position", ["x", "-1", "1.5", "1" * 5000], ids=lambda p: p[:5])
def test_a_position_that_is_no_number_is_a_bad_cursor(call, made, position):
    made()
    cursor = b64encode(f"p={position}".encode()).decode()
    response = call("chem", "get", "questions/", cursor=cursor)
    assert (response.status_code, response.json()) == (404, {"detail": "Invalid cursor"})


def test_the_list_does_not_load_what_it_does_not_show(made, call):
    made()
    with CaptureQueriesContext(connection) as queries:
        assert call("chem", "get", "questions/").json()["results"]
    sql = " ".join(q["sql"] for q in queries)
    assert '"online_tests_questionversion"."content"' in sql
    for column in ("answer", "solution", "search_text"):
        assert f'"online_tests_questionversion"."{column}"' not in sql, column


def test_the_list_takes_a_fixed_number_of_queries(world, call, raw_question, raw_version):
    def count(**query):
        with CaptureQueriesContext(connection) as queries:
            response = call("chem", "get", "questions/", **query)
        return len(queries), len(response.json()["results"])

    fill(world, raw_question, raw_version, 1)
    count()
    few, one = count(q="de", subject=world["CHEM"].pk)
    fill(world, raw_question, raw_version, 30)
    many, all_ = count()
    assert (one, all_) == (0, 31)
    assert many == few


# --- the answer stays with the staff ------------------------------------------------------------


def test_the_list_gives_no_answer_or_solution(made, call):
    made(
        kind="short_answer",
        options=[],
        answer={"accepted": ["BIMAT-ANSWER"], "match_case": False},
        solution=text_document("BIMAT-SOLUTION"),
    )
    response = call("chem", "get", "questions/")
    (question,) = response.json()["results"]
    assert not {"answer", "solution"} & question.keys()
    assert "BIMAT" not in response.content.decode()


# The only ones that carry an answer, a mark or a result: given to staff, or taken from them.
STAFF_ONLY = {
    "ItemMarkSerializer",
    "KeyedItemSerializer",
    "PaperItemSerializer",
    "PaperSerializer",
    "GiveMarkSerializer",
    "GiveMarksSerializer",
    "MarkRefusedSerializer",
    "MarksRefusedSerializer",
    "HideNamesSerializer",
    "MarkingQuerySerializer",
    "MarkingAnswerSerializer",
    "MarkingSerializer",
    "CorrectKeySerializer",
    "KeyCorrectedSerializer",
    "KeyRefusedSerializer",
    "ReleaseSerializer",
    "ReleaseTestRefusedSerializer",
    "ReleasedSerializer",
    "PushQuerySerializer",
    "PushLineSerializer",
    "PushPreviewSerializer",
    "SeenCellSerializer",
    "PushSerializer",
    "PushRefusedSerializer",
    "PushedSerializer",
    "SatSerializer",
    "StudentGradingSerializer",
    "ClassGradingSerializer",
    "QuestionSerializer",
    "AnswerSerializer",
    "VersionInputSerializer",
    "NewQuestionSerializer",
    "NewVersionSerializer",
    "QuestionRefusedSerializer",
    "ChosenQuestionSerializer",
    "OnlineTestDetailSerializer",
}
NEW_TEST = {
    "title",
    "subject",
    "grade_number",
    "term",
    "kind",
    "instructions",
    "minutes",
    "attempts",
    "shuffle_questions",
    "shuffle_options",
}
# Every other serializer of the two apps, which a student's endpoint may come to use.
OPEN = {
    "OptionSerializer": {"id", "content"},
    "QuestionItemSerializer": {
        "id",
        "version",
        "number",
        "subject",
        "subject_name",
        "grade_number",
        "author",
        "author_name",
        "kind",
        "chapter",
        "difficulty",
        "content",
        "options",
        "archived",
        "made_at",
    },
    "QuestionQuerySerializer": {
        "subject",
        "grade",
        "chapter",
        "kind",
        "difficulty",
        "q",
        "mine",
        "archived",
    },
    "VersionQuerySerializer": {"version"},
    "ChapterQuerySerializer": {"subject", "grade"},
    "ChaptersSerializer": {"chapters"},
    "BankSubjectSerializer": {"id", "name", "can_author"},
    "CopySerializer": {"subject", "grade_number"},
    "QuestionCanSerializer": {"edit", "copy"},
    "ImageSerializer": {"id", "width", "height"},
    "UploadSerializer": {"file"},
    "ImageUploadSerializer": {"file"},
    "ImageRefusedSerializer": {"file"},
    "FigureSerializer": {"id"},
    "FigureRefusedSerializer": {"file"},
    "MoleculeSerializer": {"id", "format"},
    "MoleculeRefusedSerializer": {"file"},
    "OnlineTestSerializer": {
        "id",
        "title",
        "subject",
        "subject_name",
        "grade_number",
        "term",
        "term_name",
        "kind",
        "status",
        "author",
        "author_name",
        "created_at",
        "classes",
    },
    "OnlineTestClassSerializer": {"school_class", "school_class_name", "opens_at", "closes_at"},
    "OnlineTestStepSerializer": {"from_status", "to_status", "by", "by_name", "at", "comment"},
    "OnlineTestCanSerializer": {
        "edit",
        "edit_classes",
        "submit",
        "take_back",
        "review",
        "publish",
        "withdraw",
        "close",
        "copy",
    },
    "NewOnlineTestSerializer": NEW_TEST,
    "EditOnlineTestSerializer": NEW_TEST | {"expected"},
    "ExpectedSerializer": {"expected"},
    "ChoiceOfQuestionSerializer": {"question_version", "points"},
    "ChooseQuestionsSerializer": {"items", "expected"},
    "ChoiceOfClassSerializer": {"school_class", "opens_at", "closes_at"},
    "ChooseClassesSerializer": {"classes", "expected"},
    "ReturnTestSerializer": {"comment"},
    "WithdrawTestSerializer": {"reason"},
    "CloseTestSerializer": {"school_class", "expected"},
    "OnlineTestRefusedSerializer": {
        "instructions",
        "items",
        "classes",
        "school_class",
        "status",
        "expected",
        "constraint",
    },
    "OnlineTestQuerySerializer": {"status", "subject", "term", "class"},
    "StudentAttemptsSerializer": {
        "student",
        "student_name",
        "state",
        "attempts_used",
        "submitted_at",
        "grading",
    },
    "ClassAttemptsSerializer": {
        "school_class",
        "school_class_name",
        "opens_at",
        "closes_at",
        "students",
        "grading",
    },
    "MyTestSerializer": {
        "id",
        "title",
        "subject_name",
        "kind",
        "instructions",
        "minutes",
        "attempts",
        "attempts_used",
        "opens_at",
        "closes_at",
        "state",
        "running",
        "released",
    },
    "AskedOptionSerializer": {"id", "content"},
    "TakeItemSerializer": {"id", "kind", "content", "options", "points", "given", "seq"},
    "TakeSerializer": {
        "id",
        "title",
        "subject_name",
        "instructions",
        "number",
        "status",
        "started_at",
        "deadline",
        "submitted_at",
        "submitted_by",
        "now",
        "items",
    },
    "SaveAnswersSerializer": {"answers"},
    "SavedAnswerSerializer": {"item", "seq", "taken", "newer_elsewhere", "given"},
    "SavedSerializer": {"status", "deadline", "now", "answers"},
    "HandInSerializer": {"unanswered_ok"},
    "TakeRefusedSerializer": {"answers", "unanswered", "constraint"},
}
# What a student sends: their own answer, never given back under this name.
SENT = {"SaveAnswerSerializer": {"item", "answer", "seq", "base"}}
# Only of a released result (test_release_api.py); an item's last five null without the answers.
RELEASED = {
    "MyResultSerializer": {
        "id",
        "title",
        "subject_name",
        "number",
        "submitted_at",
        "result",
        "show_answers",
        "items",
    },
    "MyResultItemSerializer": {
        "kind",
        "points",
        "earned",
        "comment",
        "content",
        "options",
        "given",
        "key",
        "solution",
    },
    "ChildTestResultSerializer": {"title", "date", "result"},
}


def test_no_serializer_a_student_may_be_given_carries_an_answer():
    """A new field, or a new serializer, is written down here first: an answer or a solution goes
    into `QuestionSerializer`, the marking and a released result alone."""
    found = {
        name: set(cls().fields)
        for module in (serializers, content_serializers)
        for name, cls in vars(module).items()
        if isinstance(cls, type)
        and issubclass(cls, drf.Serializer)
        and cls.__module__ == module.__name__
    }
    assert {n: f for n, f in found.items() if n not in STAFF_ONLY} == {
        **OPEN,
        **SENT,
        **RELEASED,
    }
    assert STAFF_ONLY <= found.keys()
    assert not any({"answer", "solution", "search_text"} & fields for fields in OPEN.values())
