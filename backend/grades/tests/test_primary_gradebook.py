"""The Primary gradebook (docs/slices/2-slice-1.md): the columns the profile gives, what each takes,
and the workflow of phase 1 on them. Every rule is tried through the API and by a direct INSERT as
the app role."""

from decimal import Decimal

import pytest
from django.db import DataError, IntegrityError, ProgrammingError, connection
from django.test.utils import CaptureQueriesContext

from accounts.models import RoleAssignment
from audit.models import AuditEvent
from grades.models import (
    CarriedResult,
    Gradebook,
    GradebookColumn,
    GradebookComment,
    ScoreEntry,
)
from report_cards.models import ReportCard
from schools.models import (
    AssessmentProfileVersion,
    Enrollment,
    Grade,
    GuardianLink,
    Level,
    SchoolClass,
    Subject,
    SubjectLoad,
    Term,
)
from schools.tests.factories import make_preschool_class, make_student
from tenancy.rls import school_scope
from testing import A, enroll, owner_role

from .conftest import BOARD, DAY, STUDENT_IMPORT, TODAY, behind, staff, taken, teach

TEACHER, HEAD, BOSS = "t1@example.com", "head4a@example.com", "boss@example.com"
LEVELS = ["mid_level", "end_level"]


def make_grade_class(school, year, name):
    """The Primary class of that name ("4A" is of Grade 4)."""
    level = Level.objects.get(school=school, kind=Level.Kind.PRIMARY)
    number = int(name[0])
    grade = Grade.objects.get_or_create(school=school, number=number, defaults={"level": level})[0]
    return SchoolClass.objects.get_or_create(
        school=school, school_year=year, name=name, defaults={"grade": grade}
    )[0]


@pytest.fixture
def p(schools, w, primary_profile, reviewers, board_member):
    """`w` with the Primary profile in force. Classes 1A (Mai) and 4A: Hoa and Khoa since the year
    began, Lan who arrived from another School three days ago; head4a@ is the homeroom teacher of
    4A. The subjects of the curriculum by their Primary code, `local` (Môn khác) and `uncoded`."""
    a = schools[0]
    head = staff(a, HEAD)
    with school_scope(a.pk):
        for name in ("1A", "2A", "3A", "4A"):
            w[name] = make_grade_class(a, w["year"], name)
        for name, code in (
            ("vietnamese", "vietnamese"),
            ("maths", "maths"),
            ("ethics", "ethics"),
            ("foreign_language_1", "foreign_language_1"),
            ("local", "other"),
            ("uncoded", None),
        ):
            w[name] = Subject.objects.create(school=a, name=name, code=name, primary_code=code)
        for name, klass in (("hoa", "4A"), ("khoa", "4A"), ("mai", "1A")):
            w[name] = make_student(a, name.title())
            enroll(a, w[name], w[klass])
        w["lan"] = make_student(a, "Lan")
        Enrollment.objects.create(
            school=a,
            student=w["lan"],
            school_year=w["year"],
            school_class=w["4A"],
            valid_from=TODAY - 3 * DAY,
            reason_started=Enrollment.ReasonStarted.TRANSFER_IN,
        )
        RoleAssignment.objects.create(
            school=a,
            membership=head,
            role=RoleAssignment.Role.HOMEROOM_TEACHER,
            school_year=w["year"],
            school_class=w["4A"],
            valid_from=TODAY - 30 * DAY,
        )
    return {**w, "head": head}


@pytest.fixture
def taught(schools, p):
    """`taught("ethics", "1A")`: t1 teaches the subject there, and the Grade has it in its load."""

    def make(subject, klass):
        with school_scope(schools[0].pk):
            if (
                not p["t1"]
                .roleassignment_set.filter(subject=p[subject], school_class=p[klass])
                .exists()
            ):
                teach(schools[0], p["t1"], p[subject], p[klass])
            SubjectLoad.objects.get_or_create(
                school=schools[0],
                school_year=p["year"],
                grade=p[klass].grade,
                subject=p[subject],
                defaults={"periods_per_year": 70},
            )

    return make


@pytest.fixture
def open_in(p, taught, open_book):
    """`open_in("ethics", "1A", "hk1")`: t1 opens that book; its JSON."""

    def make(subject="vietnamese", klass="4A", term="hk1"):
        taught(subject, klass)
        return open_book(term=p[term], subject=p[subject], klass=p[klass])

    return make


@pytest.fixture
def book(open_in):
    """Tiếng Việt, 4A, HK I: a level and a test at both checkpoints."""
    return open_in()


def kinds(book):
    return [c["kind"] for c in book["columns"]]


def right(kind):
    """What a column of the kind takes."""
    return {"value": 8} if kind.endswith("_test") else {"result": "done"}


def cells_of(book, *students, **given):
    """A cell for each student in every column, as `right` or as `given` by column kind."""
    return [
        {
            "column": c["id"],
            "student": s.pk,
            "expected": None,
            **given.get(c["kind"], right(c["kind"])),
        }
        for c in book["columns"]
        for s in students
    ]


@pytest.fixture
def raw(schools, p):
    """`raw("ethics", "1A", ("mid_level", 1))`: a book and its columns straight in the database;
    call it inside a `school_scope`, as `refused` does."""

    def make(subject, klass, *columns, version="primary", term="hk1"):
        a = schools[0]
        book = Gradebook.objects.create(
            school=a,
            school_year=p["year"],
            term=p[term],
            subject=p[subject],
            school_class=p[klass],
            profile_version=AssessmentProfileVersion.objects.get(level_kind=version),
            opened_by=p["t1"],
        )
        return book, [
            GradebookColumn.objects.create(school=a, gradebook=book, kind=kind, index=index)
            for kind, index in columns
        ]

    return make


# --- opening and the columns -----------------------------------------------------------------


@pytest.mark.parametrize(
    ("subject", "klass", "expected"),
    [
        ("ethics", "1A", LEVELS),
        ("maths", "1A", ["mid_level", "end_level", "end_test"]),
        ("foreign_language_1", "3A", ["mid_level", "end_level", "end_test"]),
        ("vietnamese", "4A", ["mid_level", "mid_test", "end_level", "end_test"]),
        ("foreign_language_1", "2A", LEVELS),  # optional there: levels only (P7)
        ("local", "4A", LEVELS),  # Môn khác: outside the circular's list
    ],
)
def test_the_columns_follow_the_subjects_code_and_the_grade(open_in, subject, klass, expected):
    book = open_in(subject, klass)
    assert kinds(book) == expected
    assert {c["index"] for c in book["columns"]} == {1}
    assert book["form"] == "primary"
    assert book["profile_source"].startswith("Circular 27/2020")
    assert all(s["averages"] is None for s in book["students"])


def test_a_subject_without_a_primary_code_opens_no_primary_book(
    schools, p, taught, raw, refused, open_in, call, client_of
):
    taught("uncoded", "4A")
    body = {"term": p["hk1"].pk, "subject": p["uncoded"].pk, "school_class": p["4A"].pk}
    response = call(client_of(TEACHER), "post", "gradebooks/", body)
    assert (response.status_code, response.json()) == (400, {"gradebook": ["no_primary_code"]})
    refused("gradebook_primary_code", schools[0], lambda: raw("uncoded", "4A"))
    # The School admin sets a code, and the book opens.
    path = f"subjects/{p['uncoded'].pk}/"
    patched = call(client_of("admin-a@example.com"), "patch", path, {"primary_code": "other"})
    assert patched.status_code == 200, patched.content
    assert kinds(open_in("uncoded", "4A")) == LEVELS


def test_an_opening_that_waited_behind_a_cleared_code_is_refused(
    schools, p, raw, app_conn, lock_wait
):
    a = schools[0]

    def opening():
        try:
            with school_scope(a.pk):
                raw("ethics", "1A")
        except IntegrityError as error:
            return error.__cause__.diag.constraint_name

    clear = "UPDATE schools_subject SET primary_code = NULL WHERE id = %s"
    found = behind(app_conn, lock_wait, a, clear, [p["ethics"].pk], opening)
    assert found == "gradebook_primary_code"


def test_the_assessment_form_freezes_only_once_a_secondary_book_uses_the_subject(
    p, open_in, call, client_of
):
    admin = client_of("admin-a@example.com")

    def patch(assessment):
        path = f"subjects/{p['vietnamese'].pk}/"
        response = call(admin, "patch", path, {"assessment": assessment})
        return response.status_code, response.json() if response.status_code == 400 else None

    open_in("vietnamese", "4A")  # not read at Primary
    assert patch("comment_only")[0] == 200
    open_in("vietnamese", "7A")
    held = (400, {"constraint": ["subject_assessment_frozen_by_gradebooks"]})
    assert patch("scored") == held


def test_a_secondary_book_is_as_before(p, open_book):
    book = open_book()
    assert kinds(book) == ["regular", "regular", "regular", "mid_term", "end_term"]
    assert book["form"] == "secondary"
    assert all(s["averages"]["semester"]["state"] for s in book["students"])


def test_opening_still_needs_the_subject_load(schools, p, call, client_of):
    with school_scope(schools[0].pk):
        teach(schools[0], p["t1"], p["ethics"], p["1A"])
    body = {"term": p["hk1"].pk, "subject": p["ethics"].pk, "school_class": p["1A"].pk}
    response = call(client_of(TEACHER), "post", "gradebooks/", body)
    assert (response.status_code, response.json()) == (400, {"gradebook": ["no_subject_load"]})


@pytest.mark.parametrize(
    ("subject", "klass", "version", "column"),
    [
        ("ethics", "1A", "primary", ("regular", 1)),
        ("ethics", "1A", "primary", ("mid_term", 1)),
        ("ethics", "1A", "primary", ("end_term", 1)),
        ("ethics", "1A", "primary", ("mid_level", 2)),
        ("ethics", "1A", "primary", ("end_test", 1)),  # no test in the subject
        ("vietnamese", "1A", "primary", ("mid_test", 1)),  # none in the Grade
        ("local", "4A", "primary", ("end_test", 1)),  # Môn khác has no test
        ("vietnamese", "7A", "lower_secondary", ("mid_level", 1)),
        ("vietnamese", "7A", "lower_secondary", ("end_test", 1)),
    ],
)
def test_the_database_refuses_a_column_the_level_does_not_have(
    schools, raw, refused, subject, klass, version, column
):
    refused(
        "gradebookcolumn_fits_level",
        schools[0],
        lambda: raw(subject, klass, column, version=version),
    )


def test_a_book_has_the_profile_of_its_classs_level(schools, p, raw, refused):
    refused("gradebook_secondary_level", schools[0], lambda: raw("ethics", "7A"))
    refused(
        "gradebook_secondary_level",
        schools[0],
        lambda: raw("ethics", "1A", version="lower_secondary"),
    )


@pytest.fixture
def preschool(schools, p):
    """A Preschool class, and a version of its own, so only the Level is at fault."""
    a = schools[0]
    with school_scope(a.pk):
        p["Lá"] = make_preschool_class(a, p["year"], "Lá")
    with owner_role():
        AssessmentProfileVersion.objects.create(
            level_kind="preschool", effective_from=TODAY - 400 * DAY, source="test", rules={}
        )
    return p


def test_a_preschool_class_has_no_gradebook(schools, preschool, raw, refused):
    refused(
        "gradebook_secondary_level", schools[0], lambda: raw("ethics", "Lá", version="preschool")
    )


# --- what a cell takes -----------------------------------------------------------------------


@pytest.mark.parametrize("assessment", ["scored", "comment_only"])
def test_a_level_column_takes_a_level_and_a_test_a_whole_score(
    schools, p, open_in, save, stored, call, client_of, assessment
):
    with school_scope(schools[0].pk):  # not read at Primary
        Subject.objects.filter(pk=p["vietnamese"].pk).update(assessment=assessment)
    book = open_in()
    given = {
        "mid_level": {"result": "well_done"},
        "mid_test": {"value": 10},
        "end_level": {"result": "not_done"},
        "end_test": {"value": 1},
    }
    saved = save(book["id"], cells_of(book, p["hoa"], **given))
    assert saved.status_code == 200, saved.content
    assert [entry[2:] for entry in stored()] == [
        (None, "well_done"),
        (Decimal("10.0"), None),
        (None, "not_done"),
        (Decimal("1.0"), None),
    ]
    detail = call(client_of(TEACHER), "get", f"gradebooks/{book['id']}/").json()
    hoa = next(s for s in detail["students"] if s["name"] == "Hoa")
    shown = {c["column"]: (c["value"], c["result"]) for c in hoa["cells"]}
    assert [shown[c["id"]] for c in book["columns"]] == [
        (None, "well_done"),
        (10.0, None),
        (None, "not_done"),
        (1.0, None),
    ]
    # An empty cell clears either kind.
    entries = {c["column"]: c["entry"] for c in saved.json()["cells"]}
    cleared = [
        {"column": column, "student": p["hoa"].pk, "expected": entry}
        for column, entry in entries.items()
    ]
    assert save(book["id"], cleared).status_code == 200
    assert [entry[2:] for entry in stored()[4:]] == [(None, None)] * 4


WRONG = [
    ("mid_level", {"value": 8}, "not_a_level"),
    ("mid_level", {"result": "pass"}, "not_a_level"),
    ("end_level", {"result": "fail"}, "not_a_level"),
    ("end_level", {"result": "done", "value": 8}, "not_a_level"),
    ("mid_test", {"result": "done"}, "not_a_test_score"),
    ("end_test", {"result": "pass"}, "not_a_test_score"),
    ("end_test", {"value": 7.5}, "not_a_test_score"),
    ("end_test", {"value": 0}, "not_a_test_score"),
    ("end_test", {"value": 11}, "not_a_test_score"),
    ("mid_test", {"value": "tám"}, "not_a_test_score"),
]


@pytest.mark.parametrize(("kind", "given", "code"), WRONG)
def test_a_cell_of_the_wrong_kind_is_refused_and_nothing_is_saved(
    p, book, save, stored, kind, given, code
):
    refused = save(book["id"], cells_of(book, p["hoa"], **{kind: given}))
    assert refused.status_code == 400
    assert [(c["column"], c["code"]) for c in refused.json()["cells"]] == [
        (c["id"], code) for c in book["columns"] if c["kind"] == kind
    ]
    assert stored() == []


@pytest.mark.parametrize("subject", ["math", "pe"])
def test_a_secondary_book_takes_no_achievement_level(
    schools, p, open_book, save, stored, refused, subject
):
    book = open_book(subject=p[subject])
    column = book["columns"][0]["id"]
    cell = {"column": column, "student": p["an"].pk, "expected": None, "result": "well_done"}
    response = save(book["id"], [cell])
    assert response.status_code == 400
    assert [c["code"] for c in response.json()["cells"]] == ["wrong_form"]
    assert stored() == []
    refused(
        "scoreentry_fits_subject",
        schools[0],
        lambda: ScoreEntry.objects.create(
            school=schools[0],
            column_id=column,
            student=p["an"],
            entered_by=p["t1"],
            result="well_done",
        ),
    )


def test_the_database_holds_what_each_column_takes(schools, p, book, columns, refused):
    a = schools[0]

    def entry(kind, **given):
        return ScoreEntry.objects.create(
            school=a,
            column_id=columns(book)[kind, 1],
            student=p["hoa"],
            entered_by=p["t1"],
            **given,
        )

    for kind, given, _ in WRONG:
        if given.get("value") != "tám":
            given = {
                **given,
                **({"value": Decimal(str(given["value"]))} if "value" in given else {}),
            }
            refused("scoreentry_fits_subject", a, lambda k=kind, g=given: entry(k, **g))
    with school_scope(a.pk):
        for result in ("well_done", "done", "not_done", None):
            entry("mid_level", result=result)
        for value in (1, 10, None):
            entry("end_test", value=value)


def test_the_primary_code_freezes_once_a_primary_gradebook_uses_it(
    schools, p, open_in, open_book, call, client_of
):
    admin = client_of("admin-a@example.com")

    def patch(subject, code):
        response = call(admin, "patch", f"subjects/{p[subject].pk}/", {"primary_code": code})
        return response.status_code, response.json() if response.status_code == 400 else None

    open_book()  # a secondary book of MATH holds no Primary code
    assert patch("math", "science")[0] == 200
    assert patch("ethics", "music")[0] == 200  # free while no Primary book exists
    assert patch("ethics", "ethics")[0] == 200
    open_in("ethics", "1A")
    held = (400, {"constraint": ["subject_primary_code_frozen_by_gradebooks"]})
    assert patch("ethics", "music") == held
    assert patch("ethics", None) == held
    assert patch("ethics", "ethics")[0] == 200  # unchanged is no change
    assert patch("maths", None)[0] == 200  # another subject is not held


# --- the workflow of phase 1 -----------------------------------------------------------------


@pytest.fixture
def step(call, client_of):
    def post(book, action, who, body=None):
        return call(client_of(who), "post", f"gradebooks/{book['id']}/{action}/", body or {})

    return post


@pytest.mark.parametrize(
    ("subject", "klass", "students"),
    [("vietnamese", "4A", ("hoa", "khoa", "lan")), ("ethics", "1A", ("mai",))],
)
def test_release_submit_return_approve_and_reopen_run_on_a_primary_book(
    p, open_in, save, call, client_of, step, subject, klass, students
):
    book = open_in(subject, klass)
    first = book["columns"][0]["id"]
    release = f"gradebooks/{book['id']}/columns/{first}/release/"
    assert call(client_of(TEACHER), "post", release).json()["column"] == ["incomplete"]
    refused = step(book, "submit", TEACHER)
    assert refused.status_code == 400
    assert len(refused.json()["cells"]) == len(book["columns"]) * len(students)
    cells = cells_of(book, *(p[s] for s in students))
    saved = save(book["id"], cells)
    assert saved.status_code == 200, saved.content
    assert call(client_of(TEACHER), "post", release).status_code == 200
    assert step(book, "submit", TEACHER).json()["status"] == "submitted"
    assert save(book["id"], cells).json() == {"gradebook": ["not_draft"]}
    assert step(book, "return", BOARD, {"comment": "Xem lại"}).json()["status"] == "draft"
    assert step(book, "submit", TEACHER).status_code == 200
    approved = step(book, "approve", BOARD).json()
    assert approved["status"] == "approved"
    assert all(c["released_at"] for c in approved["columns"])
    reopened = step(book, "reopen", BOSS, {"reason": "Ghi nhầm"}).json()
    assert reopened["status"] == "draft"
    changed = {**cells[0], "result": "well_done", "expected": saved.json()["cells"][0]["entry"]}
    assert save(book["id"], [changed]).status_code == 200
    history = f"gradebooks/{book['id']}/history/?column={first}&student={p[students[0]].pk}"
    entries = call(client_of(TEACHER), "get", history).json()
    assert [e["result"] for e in entries] == ["done", "well_done"]


# --- transfers -------------------------------------------------------------------------------


@pytest.fixture
def carry(p, call, client_of):
    """`carry(book, [{"kind": ...}])`: the homeroom teacher of 4A saves Lan's carried results."""

    def put(book, results):
        path = f"gradebooks/{book['id']}/students/{p['lan'].pk}/carried/"
        return call(client_of(HEAD), "put", path, {"results": results})

    return put


def test_a_carried_result_fills_a_primary_cell(p, book, carry, save, step):
    carried = [
        {"kind": "mid_level", "index": 1, "result": "well_done"},
        {"kind": "mid_test", "index": 1, "value": 9},
    ]
    response = carry(book, carried)
    assert response.status_code == 200, response.content
    lan = next(s for s in response.json()["students"] if s["name"] == "Lan")
    assert [(c["kind"], c["value"], c["result"]) for c in lan["carried"]] == [
        ("mid_level", None, "well_done"),
        ("mid_test", 9.0, None),
    ]
    ends = [
        c for c in cells_of(book, p["lan"]) if c["column"] in {x["id"] for x in book["columns"][2:]}
    ]
    assert save(book["id"], [*cells_of(book, p["hoa"], p["khoa"]), *ends]).status_code == 200
    assert step(book, "submit", TEACHER).status_code == 200


def second_term(school, p):
    """Today is in HK II, where Lan arrived."""
    with school_scope(school.pk):
        Term.objects.filter(pk=p["hk1"].pk).update(ends_on=TODAY - 10 * DAY)
        Term.objects.filter(pk=p["hk2"].pk).update(starts_on=TODAY - 9 * DAY)


def test_a_carried_result_follows_the_rule_of_its_column(schools, p, open_in, carry):
    second_term(schools[0], p)
    book = open_in(term="hk2")
    refused = carry(
        book,
        [
            {"kind": "mid_level", "index": 1, "result": "pass"},
            {"kind": "mid_test", "index": 1, "value": 7.5},
            {"kind": "end_level", "index": 1, "value": 7},
            {"kind": "end_test", "index": 1, "result": "done"},
            {"kind": "regular", "index": 1, "value": 7},
            {"kind": "previous_semester_average", "index": 1, "value": 7},
        ],
    )
    assert refused.status_code == 400
    assert [(r["kind"], r["code"]) for r in refused.json()["results"]] == [
        ("mid_level", "not_a_level"),
        ("mid_test", "not_a_test_score"),
        ("end_level", "not_a_level"),
        ("end_test", "not_a_test_score"),
        ("regular", "unknown_column"),
        ("previous_semester_average", "unknown_column"),
    ]
    with school_scope(schools[0].pk):
        assert not CarriedResult.objects.exists()


def test_the_database_holds_what_a_carried_result_takes(schools, p, refused):
    a = schools[0]
    second_term(a, p)

    def carried(student, kind, subject="vietnamese", **given):
        return CarriedResult.objects.create(
            school=a,
            student=p[student],
            term=p["hk2"],
            subject=p[subject],
            kind=kind,
            index=1,
            entered_by=p["head"],
            **given,
        )

    # Lan arrived in a Primary class, Eve in a secondary one.
    for student, kind, given in (
        ("lan", "regular", {"value": 7}),
        ("lan", "end_term", {"value": 7}),
        ("lan", "previous_semester_average", {"value": 7}),
        ("eve", "mid_level", {"result": "done"}),
        ("eve", "end_test", {"value": 7}),
    ):
        refused(
            "carriedresult_fits_level", a, lambda s=student, k=kind, g=given: carried(s, k, **g)
        )
    for kind, given in (
        ("mid_level", {"value": 7}),
        ("mid_level", {"result": "pass"}),
        ("end_test", {"result": "done"}),
        ("end_test", {"value": Decimal("7.5")}),
        ("end_test", {"value": 0}),
    ):
        refused("carriedresult_fits_subject", a, lambda k=kind, g=given: carried("lan", k, **g))
    refused(
        "carriedresult_fits_subject",
        a,
        lambda: carried("eve", "regular", subject="pe", result="well_done"),
    )
    with school_scope(a.pk):
        carried("lan", "mid_level", result="not_done")
        carried("lan", "end_test", value=10)
        carried("lan", "end_test")
        carried("eve", "regular", subject="math", value=Decimal("7.5"))


def test_a_child_who_arrived_in_a_preschool_class_carries_no_result(schools, preschool, refused):
    a, p = schools[0], preschool
    second_term(a, p)
    with school_scope(a.pk):
        bong = make_student(a, "Bông")
        Enrollment.objects.create(
            school=a,
            student=bong,
            school_year=p["year"],
            school_class=p["Lá"],
            valid_from=TODAY - 3 * DAY,
            reason_started=Enrollment.ReasonStarted.TRANSFER_IN,
        )
    for subject, kind, given in (
        ("math", "regular", {"value": 7}),
        ("vietnamese", "mid_level", {"result": "done"}),
    ):
        refused(
            "carriedresult_fits_level",
            a,
            lambda s=subject, k=kind, g=given: CarriedResult.objects.create(
                school=a,
                student=bong,
                term=p["hk2"],
                subject=p[s],
                kind=k,
                index=1,
                entered_by=p["head"],
                **g,
            ),
        )


@pytest.fixture
def moved(schools, p):
    """`moved("5A", "6A")`: today is in HK II, where Nam arrived from another School in the first
    class and was moved to the second two days later. Returns (Nam, the homeroom teacher's email of
    the second class)."""

    def make(came_to, now_in):
        a = schools[0]
        second_term(a, p)
        teacher = staff(a, "gvcn@example.com")
        with school_scope(a.pk):
            sixth = Grade.objects.get_or_create(
                school=a, number=6, defaults={"level": p["7A"].grade.level}
            )[0]
            p["5A"] = make_grade_class(a, p["year"], "5A")
            p["6A"] = SchoolClass.objects.create(
                school=a, school_year=p["year"], grade=sixth, name="6A"
            )
            nam = make_student(a, "Nam")
            Enrollment.objects.create(
                school=a,
                student=nam,
                school_year=p["year"],
                school_class=p[came_to],
                valid_from=TODAY - 3 * DAY,
                valid_to=TODAY - 2 * DAY,
                reason_started=Enrollment.ReasonStarted.TRANSFER_IN,
                reason_ended=Enrollment.ReasonEnded.CLASS_CHANGE,
            )
            Enrollment.objects.create(
                school=a,
                student=nam,
                school_year=p["year"],
                school_class=p[now_in],
                valid_from=TODAY - DAY,
                reason_started=Enrollment.ReasonStarted.CLASS_CHANGE,
            )
            RoleAssignment.objects.create(
                school=a,
                membership=teacher,
                role=RoleAssignment.Role.HOMEROOM_TEACHER,
                school_year=p["year"],
                school_class=p[now_in],
                valid_from=TODAY - 30 * DAY,
            )
        return nam, "gvcn@example.com"

    return make


@pytest.mark.parametrize(
    ("came_to", "now_in", "results"),
    [
        (
            "5A",
            "6A",
            [("regular", None, 7.5), ("mid_term", None, 8), ("previous_semester_average", None, 7)],
        ),
        ("6A", "5A", [("mid_level", "done", None), ("mid_test", None, 8)]),
    ],
)
def test_an_arrival_moved_across_levels_carries_the_results_of_the_new_one(
    moved, open_in, call, client_of, came_to, now_in, results
):
    nam, homeroom = moved(came_to, now_in)
    book = open_in("vietnamese", now_in, "hk2")
    rows = [
        {"kind": kind, "index": 1, "result": result, "value": value}
        for kind, result, value in results
    ]
    path = f"gradebooks/{book['id']}/students/{nam.pk}/carried/"
    response = call(client_of(homeroom), "put", path, {"results": rows})
    assert response.status_code == 200, response.content
    row = next(s for s in response.json()["students"] if s["name"] == "Nam")
    assert {(c["kind"], c["result"], c["value"]) for c in row["carried"]} == set(results)


# --- the comment per student -----------------------------------------------------------------


@pytest.fixture
def comment(p, call, client_of):
    """`comment(book, ("hoa", "Đọc tốt", None), who=...)`: PUT the rows (a response)."""

    def put(book, *rows, who=TEACHER):
        body = [{"student": p[s].pk, "text": text, "expected": at} for s, text, at in rows]
        return call(client_of(who), "put", f"gradebooks/{book['id']}/comments/", {"comments": body})

    return put


def comments(detail):
    """{name: the current comment} of a book's JSON."""
    return {s["name"]: s["comment"] for s in detail["students"]}


@pytest.fixture
def comment_rows(schools):
    """Every comment of School A as (student, text), oldest first."""

    def read(school=schools[0]):
        with school_scope(school.pk):
            return list(GradebookComment.objects.order_by("id").values_list("student_id", "text"))

    return read


def test_the_subject_teacher_comments_on_a_student_and_the_history_stays(
    schools, p, book, comment, comment_rows, call, client_of
):
    assert comments(book) == {"Hoa": None, "Khoa": None, "Lan": None}
    saved = comment(book, ("hoa", "  Đọc tốt ", None), ("khoa", "Cần luyện viết", None))
    assert saved.status_code == 200, saved.content
    hoa = comments(saved.json())["Hoa"]
    assert (hoa["text"], hoa["by_name"]) == ("Đọc tốt", TEACHER) and hoa["at"]
    assert comments(saved.json())["Lan"] is None
    # The same text again writes nothing; another one adds a row, a blank one clears it.
    assert comment(book, ("hoa", "Đọc tốt", hoa["id"])).status_code == 200
    second = comments(comment(book, ("hoa", "Đọc rất tốt", hoa["id"])).json())["Hoa"]
    cleared = comments(comment(book, ("hoa", "", second["id"])).json())["Hoa"]
    assert cleared["text"] == "" and cleared["id"] > second["id"] > hoa["id"]
    assert comment(book, ("lan", "", None)).status_code == 200  # nothing to clear
    assert [text for _, text in comment_rows()] == [
        "Đọc tốt",
        "Cần luyện viết",
        "Đọc rất tốt",
        "",
    ]
    seen = call(client_of(HEAD), "get", f"gradebooks/{book['id']}/").json()
    assert comments(seen)["Hoa"] == cleared
    # Another School sees none of it, and the School admin's log says nothing.
    assert comment_rows(schools[1]) == []
    with school_scope(schools[0].pk):
        assert not AuditEvent.objects.filter(target_table="grades_gradebookcomment").exists()
        assert "Đọc" not in str(list(AuditEvent.objects.values_list("details", flat=True)))


def test_a_stale_comment_or_a_student_not_in_the_class_refuses_the_whole_save(
    p, book, comment, comment_rows
):
    first = comments(comment(book, ("hoa", "Một", None)).json())["Hoa"]["id"]
    refused = comment(
        book, ("hoa", "Hai", None), ("khoa", "Ba", None), ("mai", "Bốn", None), ("an", "x", first)
    )
    assert refused.status_code == 400
    assert refused.json() == {
        "comments": [
            {"student": p["hoa"].pk, "code": "changed_meanwhile"},
            {"student": p["mai"].pk, "code": "not_enrolled"},
            {"student": p["an"].pk, "code": "not_enrolled"},
        ]
    }
    twice = comment(book, ("hoa", "Hai", first), ("hoa", "Ba", first))
    assert (twice.status_code, twice.json()) == (400, {"comments": ["duplicate"]})
    long = comment(book, ("khoa", "x" * 1001, None))
    assert (long.status_code, list(long.json())) == (400, ["comments"])
    assert [text for _, text in comment_rows()] == ["Một"]
    assert comment(book, ("khoa", "x" * 1000, None)).status_code == 200


def test_a_comment_needs_scores_enter_a_draft_and_a_primary_book(
    p, book, open_book, comment, save, step
):
    for who in (HEAD, BOARD, "t2@example.com", "admin-a@example.com"):
        assert comment(book, ("hoa", "x", None), who=who).status_code == 403, who
    secondary = comment(open_book(), ("an", "x", None))
    assert (secondary.status_code, secondary.json()) == (400, {"gradebook": ["not_primary"]})
    # A comment is not required to submit, and none is written afterwards.
    cells = cells_of(book, p["hoa"], p["khoa"], p["lan"])
    assert save(book["id"], cells).status_code == 200
    assert step(book, "submit", TEACHER).status_code == 200
    late = comment(book, ("hoa", "x", None))
    assert (late.status_code, late.json()) == (400, {"gradebook": ["not_draft"]})


def test_the_database_guards_a_comment(schools, p, book, open_book, save, step, comment, refused):
    a = schools[0]
    secondary = open_book()

    def write(of, student, text="x"):
        return GradebookComment.objects.create(
            school=a, gradebook_id=of["id"], student=p[student], text=text, by=p["t1"]
        )

    refused("gradebookcomment_primary_level", a, lambda: write(secondary, "an"))
    refused("gradebookcomment_student_in_class", a, lambda: write(book, "mai"))
    with pytest.raises(DataError), school_scope(a.pk):
        write(book, "hoa", "x" * 1001)
    with school_scope(a.pk):
        written = write(book, "hoa")
    for change in (
        lambda rows: rows.update(text="y"),
        lambda rows: rows.delete(),
    ):
        with pytest.raises(ProgrammingError, match="permission denied"), school_scope(a.pk):
            change(GradebookComment.objects.filter(pk=written.pk))
    assert save(book["id"], cells_of(book, p["hoa"], p["khoa"], p["lan"])).status_code == 200
    assert step(book, "submit", TEACHER).status_code == 200
    refused("gradebookcomment_gradebook_open", a, lambda: write(book, "hoa"))


def test_a_student_who_left_yesterday_takes_no_comment(schools, p, book, refused):
    a = schools[0]
    with school_scope(a.pk):
        Enrollment.objects.filter(student=p["hoa"]).update(
            valid_to=TODAY - DAY, reason_ended=Enrollment.ReasonEnded.TRANSFER_OUT
        )
    refused(
        "gradebookcomment_student_in_class",
        a,
        lambda: GradebookComment.objects.create(
            school=a, gradebook_id=book["id"], student=p["hoa"], text="x", by=p["t1"]
        ),
    )


def test_a_comment_save_that_waited_behind_another_is_a_conflict(
    schools, p, book, comment, comment_rows, app_conn, lock_wait
):
    a = schools[0]
    # the other write holds the gradebook (the trigger): the save waits, then reads its row
    insert = (
        "INSERT INTO grades_gradebookcomment (school_id, gradebook_id, student_id, text, by_id)"
        " VALUES (%s, %s, %s, 'Một', %s)"
    )
    ids = [a.pk, book["id"], p["hoa"].pk, p["t1"].pk]
    response = behind(
        app_conn, lock_wait, a, insert, ids, lambda: comment(book, ("hoa", "Hai", None))
    )
    assert response.json() == {"comments": [{"student": p["hoa"].pk, "code": "changed_meanwhile"}]}
    assert [text for _, text in comment_rows()] == ["Một"]


def test_a_comment_save_beside_a_student_import_does_not_deadlock(
    schools, p, book, comment, app_conn, lock_wait
):
    ids, (first, then) = taken(p, "hoa", "khoa"), STUDENT_IMPORT
    send = lambda: comment(book, ("khoa", "Hai", None), ("hoa", "Một", None))  # noqa: E731
    response = behind(app_conn, lock_wait, schools[0], first, ids, send, then=(then, ids))
    assert response.status_code == 200, response.json()


# --- the semester lock and the lists ---------------------------------------------------------


@pytest.fixture
def lock(p, call, client_of):
    def post(action="lock", who=BOSS, klass="4A", term="hk1", **body):
        body = {"term": p[term].pk, "school_class": p[klass].pk, **body}
        return call(client_of(who), "post", f"semester-locks/{action}/", body)

    return post


@pytest.fixture
def approved(p, book, save, step):
    """`book`, filled and approved."""
    assert save(book["id"], cells_of(book, p["hoa"], p["khoa"], p["lan"])).status_code == 200
    assert step(book, "submit", TEACHER).status_code == 200
    assert step(book, "approve", BOARD).status_code == 200
    return book


def test_a_lock_waits_for_a_primary_class_closes_its_books_and_comes_off(
    schools,
    p,
    approved,
    taught,
    open_in,
    save,
    comment,
    carry,
    step,
    lock,
    comment_rows,
    call,
    client_of,
):
    taught("ethics", "4A")
    waiting = lock()
    assert waiting.status_code == 400
    assert [(s["subject_name"], s["state"]) for s in waiting.json()["subjects"]] == [
        ("ethics", "not_opened")
    ]
    ethics = open_in("ethics")
    assert [s["state"] for s in lock().json()["subjects"]] == ["draft"]
    cells = cells_of(ethics, p["hoa"], p["khoa"], p["lan"])
    assert save(ethics["id"], cells).status_code == 200
    assert step(ethics, "submit", TEACHER).status_code == 200
    assert step(ethics, "approve", BOARD).status_code == 200
    locked = lock()
    assert locked.status_code == 200, locked.content
    assert (locked.json()["locked"], locked.json()["unrated"]) == (True, 3)
    held = {"gradebook": ["semester_locked"]}
    assert save(approved["id"], cells_of(approved, p["hoa"])).json() == held
    assert comment(approved, ("hoa", "x", None)).json() == held
    assert carry(approved, [{"kind": "mid_test", "index": 1, "value": 7}]).json() == held
    assert step(approved, "reopen", BOSS, {"reason": "x"}).json() == {"status": ["semester_locked"]}
    taught("maths", "4A")
    body = {"term": p["hk1"].pk, "subject": p["maths"].pk, "school_class": p["4A"].pk}
    assert call(client_of(TEACHER), "post", "gradebooks/", body).json() == held
    assert lock("unlock", reason="Ghi nhầm").json()["locked"] is False
    assert step(approved, "reopen", BOSS, {"reason": "x"}).status_code == 200
    assert comment(approved, ("hoa", "x", None)).status_code == 200
    assert len(comment_rows()) == 1


def test_a_comment_is_not_written_in_a_locked_semester_even_in_a_draft(
    schools, p, open_in, save, step, lock, refused
):
    draft = open_in("ethics", "1A")  # without a score, so HK II locks first and closes HK I
    later = open_in("ethics", "1A", "hk2")
    assert save(later["id"], cells_of(later, p["mai"])).status_code == 200
    assert step(later, "submit", TEACHER).status_code == 200
    assert step(later, "approve", BOARD).status_code == 200
    locked = lock(klass="1A", term="hk2")
    assert locked.status_code == 200, locked.content
    refused(
        "gradebookcomment_semester_open",
        schools[0],
        lambda: GradebookComment.objects.create(
            school=schools[0], gradebook_id=draft["id"], student=p["mai"], text="x", by=p["t1"]
        ),
    )


def test_the_semester_locks_list_counts_a_primary_classs_unrated(p, approved, call, client_of):
    listed = call(client_of(BOARD), "get", f"semester-locks/?term={p['hk1'].pk}")
    assert listed.status_code == 200, listed.content
    rows = {row["class_name"]: row for row in listed.json()}
    assert set(rows) == {"1A", "2A", "3A", "4A", "7A", "7B"}
    assert rows["4A"]["unrated"] == 3
    assert [s["state"] for s in rows["4A"]["subjects"]] == ["approved"]
    assert rows["7A"]["unrated"] == 3


def test_mine_lists_a_primary_pair_with_its_books(p, book, call, client_of):
    mine = call(client_of(TEACHER), "get", "gradebooks/mine/").json()
    pairs = {(m["class_name"], m["subject_name"]): m["terms"] for m in mine}
    assert set(pairs) == {("4A", "vietnamese"), ("7A", "MATH"), ("7A", "PE")}
    assert [t["gradebook"] for t in pairs["4A", "vietnamese"]] == [book["id"], None]


def test_a_primary_book_is_reviewed_from_the_same_list(p, book, save, step, call, client_of):
    assert save(book["id"], cells_of(book, p["hoa"], p["khoa"], p["lan"])).status_code == 200
    assert step(book, "submit", TEACHER).status_code == 200
    review = call(client_of(BOARD), "get", "gradebooks/?to_review=1").json()
    assert [(b["id"], b["class_name"]) for b in review] == [(book["id"], "4A")]


def test_the_secondary_endpoints_refuse_a_primary_class(p, call, client_of):
    term, klass = p["hk1"].pk, p["4A"].pk
    where = f"term={term}&school_class={klass}"
    rating = {"student": p["hoa"].pk, "level": "good", "expected": None}
    exception = {"school_class": klass, "student": p["hoa"].pk, "level": "pass", "reason": "x"}
    for who, method, path, body in (
        (HEAD, "get", f"conduct/?{where}", None),
        (HEAD, "put", "conduct/", {"term": term, "school_class": klass, "ratings": [rating]}),
        (HEAD, "get", f"conduct/history/?{where}&student={p['hoa'].pk}", None),
        (BOARD, "post", "conduct/exceptions/", exception),
    ):
        response = call(client_of(who), method, path, body)
        assert (response.status_code, response.json()) == (
            400,
            {"school_class": ["not_secondary"]},
        ), path


def test_the_database_refuses_a_secondary_report_card_of_a_primary_class(schools, p, refused):
    a = schools[0]
    refused(
        "reportcard_class_is_secondary",
        a,
        lambda: ReportCard.objects.create(
            school=a,
            school_year=p["year"],
            school_class=p["4A"],
            student=p["hoa"],
            made_by=p["t1"],
            snapshot={},
            snapshot_sha256="0" * 64,
        ),
    )


def test_a_guardian_sees_the_released_columns_of_a_primary_book_and_never_the_book(
    schools, p, approved, open_book, save, call, client_of, guardian_of_an
):
    a = schools[0]
    with school_scope(a.pk):
        guardian = GuardianLink.objects.get(student=p["an"]).membership
        GuardianLink.objects.create(
            school=a,
            membership=guardian,
            student=p["hoa"],
            relation="mother",
            valid_from=TODAY - 30 * DAY,
        )
    math = open_book()
    first = math["columns"][0]["id"]
    cells = [
        {"column": first, "student": p[s].pk, "value": 7, "expected": None}
        for s in ("an", "bao", "eve")
    ]
    assert save(math["id"], cells).status_code == 200
    release = f"gradebooks/{math['id']}/columns/{first}/release/"
    assert call(client_of(TEACHER), "post", release).status_code == 200
    client = client_of(guardian_of_an)

    def scores(student):
        path = f"/api/portal/children/{p[student].pk}/scores/?term={p['hk1'].pk}"
        response = client.get(path, HTTP_HOST=A)
        assert response.status_code == 200, response.content
        return [book["subject_name"] for book in response.json()["gradebooks"]]

    assert scores("an") == ["MATH"]
    assert scores("hoa") == ["vietnamese"]
    assert call(client, "get", f"gradebooks/{approved['id']}/").status_code == 403


# --- bounded queries -------------------------------------------------------------------------


def test_the_query_counts_do_not_grow_with_the_roster_the_comments_or_the_classes(
    schools, p, book, save, comment, call, client_of
):
    a = schools[0]
    assert save(book["id"], cells_of(book, p["hoa"])).status_code == 200
    assert comment(book, ("hoa", "Đọc tốt", None)).status_code == 200
    teacher, board = client_of(TEACHER), client_of(BOARD)

    def count():
        found = []
        for client, path in (
            (teacher, f"gradebooks/{book['id']}/"),
            (teacher, "gradebooks/mine/"),
            (board, f"semester-locks/?term={p['hk1'].pk}"),
        ):
            with CaptureQueriesContext(connection) as queries:
                assert call(client, "get", path).status_code == 200
            found.append(len(queries))
        return found

    before = count()
    with school_scope(a.pk):
        more = []
        for n in range(27):
            p[f"s{n}"] = make_student(a, f"S{n:02}")
            enroll(a, p[f"s{n}"], p["4A"])
            more.append(f"s{n}")
        for n in range(8):
            teach(a, p["t1"], p["ethics"], make_grade_class(a, p["year"], f"4{chr(66 + n)}"))
    assert save(book["id"], cells_of(book, *(p[s] for s in more))).status_code == 200
    assert comment(book, *((s, "Đọc tốt", None) for s in more)).status_code == 200
    assert count() == before
