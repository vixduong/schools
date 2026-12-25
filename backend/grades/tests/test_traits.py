"""Qualities and competencies (docs/slices/2-slice-2.md): who rates whom and when, what a row
holds, what a semester lock closes and what it warns of. Every database rule is tried through the
API and by a direct INSERT as the app role."""

import pytest
from django.core.management import call_command
from django.db import IntegrityError, ProgrammingError, connection
from django.test.utils import CaptureQueriesContext

from accounts.models import RoleAssignment
from audit.models import AuditEvent
from grades.models import Gradebook, GradebookStep, SemesterLockStep, TraitRating
from schools.models import (
    AssessmentProfileVersion,
    Enrollment,
    Grade,
    GuardianLink,
    Level,
    SchoolClass,
    SchoolYear,
    Subject,
    Term,
)
from schools.tests.factories import make_membership, make_student
from tenancy.rls import school_scope
from testing import enroll, make_account, owner_role

from .conftest import DAY, TODAY, behind, beside, staff, taken, teach

# Circular 27/2020, written out apart from the seed: five qualities, three general and seven
# specific competencies.
CODES = (
    "patriotism kindness diligence honesty responsibility autonomy communication problem_solving"
    " language numeracy science technology informatics aesthetics physical"
).split()
ALL = dict.fromkeys(CODES, "good")
HEAD, BOARD = "head4a@example.com", "board@example.com"


@pytest.fixture
def p(schools, w, primary_profile, board_member):
    """`w` with the Primary profile in force. Class 4A (head4a@ is its homeroom teacher): Hoa and
    Khoa since the year began, Tam since the year began until three days ago, Lan since three days
    ago. Class 4B (head4b@): Mai."""
    a = schools[0]
    head, other = staff(a, HEAD), staff(a, "head4b@example.com")
    with school_scope(a.pk):
        level = Level.objects.get(school=a, kind=Level.Kind.PRIMARY)
        grade = Grade.objects.get_or_create(school=a, number=4, defaults={"level": level})[0]
        for name, teacher in (("4A", head), ("4B", other)):
            w[name] = SchoolClass.objects.create(
                school=a, school_year=w["year"], grade=grade, name=name
            )
            RoleAssignment.objects.create(
                school=a,
                membership=teacher,
                role=RoleAssignment.Role.HOMEROOM_TEACHER,
                school_year=w["year"],
                school_class=w[name],
                valid_from=TODAY - 30 * DAY,
            )
        w["ethics"] = Subject.objects.create(
            school=a, name="ethics", code="ethics", primary_code="ethics"
        )
        for name, klass in (("hoa", "4A"), ("khoa", "4A"), ("mai", "4B")):
            w[name] = make_student(a, name.title())
            enroll(a, w[name], w[klass])
        for name, start, end, started, ended in (
            ("tam", w["year"].starts_on, TODAY - 3 * DAY, "new_year", "class_change"),
            ("lan", TODAY - 3 * DAY, None, "transfer_in", None),
        ):
            w[name] = make_student(a, name.title())
            Enrollment.objects.create(
                school=a,
                student=w[name],
                school_year=w["year"],
                school_class=w["4A"],
                valid_from=start,
                valid_to=end,
                reason_started=started,
                reason_ended=ended,
            )
    return {**w, "head": head}


@pytest.fixture
def semester_two(schools, p):
    """HK I ended ten days ago and HK II runs."""
    with school_scope(schools[0].pk):
        Term.objects.filter(pk=p["hk1"].pk).update(ends_on=TODAY - 10 * DAY)
        Term.objects.filter(pk=p["hk2"].pk).update(starts_on=TODAY - 9 * DAY)
        p["hk1"].refresh_from_db()
        p["hk2"].refresh_from_db()


@pytest.fixture
def raw(schools, p):
    """`raw("hoa", term="hk1")`: a rating written straight into the database (call inside a
    `school_scope`, as `refused` does)."""

    def make(student, term="hk1", klass="4A", checkpoint="end_term", levels=ALL, **comments):
        return TraitRating.objects.create(
            school=schools[0],
            school_year=p["year"],
            term=p[term],
            school_class=p[klass],
            student=p[student],
            checkpoint=checkpoint,
            levels=levels,
            rated_by=p["head"],
            **comments,
        )

    return make


@pytest.fixture
def rated(schools, raw):
    def make(*args, **kwargs):
        with school_scope(schools[0].pk):
            return raw(*args, **kwargs)

    return make


@pytest.fixture
def lock(schools, p):
    """`lock("hk1")`: an approved (column-less) book of the term, then the term is locked for the
    class, all straight in the database."""

    def make(term="hk1", klass="4A"):
        a = schools[0]
        with school_scope(a.pk):
            book, opened = Gradebook.objects.get_or_create(
                school=a,
                term=p[term],
                subject=p["ethics"],
                school_class=p[klass],
                defaults={
                    "school_year": p["year"],
                    "profile_version": AssessmentProfileVersion.objects.get(level_kind="primary"),
                    "opened_by": p["t1"],
                },
            )
            if opened:
                for action, by in (("submit", "t1"), ("approve", "t2")):
                    GradebookStep.objects.create(school=a, gradebook=book, action=action, by=p[by])
            step(a, p, term, klass, "lock")

    return make


def step(school, p, term, klass, action):
    SemesterLockStep.objects.create(
        school=school,
        school_year=p["year"],
        term=p[term],
        school_class=p[klass],
        action=action,
        by=p["t1"],
        reason="" if action == "lock" else "x",
    )


def move(school, p, student, to="4B", on=TODAY):
    """A class change: the enrollment in force ends the day before `on`, the new one starts."""
    Enrollment.objects.filter(student=p[student], valid_to__isnull=True).update(
        valid_to=on - DAY, reason_ended=Enrollment.ReasonEnded.CLASS_CHANGE
    )
    Enrollment.objects.create(
        school=school,
        student=p[student],
        school_year=p["year"],
        school_class=p[to],
        valid_from=on,
        reason_started=Enrollment.ReasonStarted.CLASS_CHANGE,
    )


def stored(school):
    """Every rating of the School as (student, levels), oldest first."""
    with school_scope(school.pk):
        return list(TraitRating.objects.order_by("id").values_list("student", "levels"))


# --- the database's rules ---------------------------------------------------------------------

NOT_IN_CLASS = "traitrating_student_in_class"
UNKNOWN = "traitrating_levels_known"
LOCKED = "traitrating_semester_open"


@pytest.mark.parametrize("klass", ["7A", "3A"])
def test_only_a_primary_class_rates_traits(schools, p, raw, rated, refused, klass):
    a = schools[0]
    with school_scope(a.pk):
        p["3A"] = SchoolClass.objects.get(name="3A")
    if klass == "3A":
        rated("chi", klass="3A")
    else:
        refused("traitrating_primary_level", a, lambda: raw("an", klass="7A"))


def test_a_rating_is_for_a_student_in_the_class_on_the_terms_day(schools, p, raw, rated, refused):
    a = schools[0]
    rated("hoa")
    refused(NOT_IN_CLASS, a, lambda: raw("tam"))  # left three days ago, while HK I runs
    refused(NOT_IN_CLASS, a, lambda: raw("mai"))  # another class
    refused(NOT_IN_CLASS, a, lambda: raw("hoa", term="hk2"))  # HK II has not started


def test_a_student_who_left_after_the_term_ended_is_still_rated_for_it(
    schools, p, semester_two, raw, rated, refused
):
    rated("tam")
    rated("hoa", term="hk2")
    refused(NOT_IN_CLASS, schools[0], lambda: raw("tam", term="hk2"))


def test_an_arrival_of_semester_2_is_not_rated_for_semester_1(
    schools, p, semester_two, raw, rated, refused
):
    refused(NOT_IN_CLASS, schools[0], lambda: raw("lan"))
    rated("lan", term="hk2")


def test_the_class_and_the_term_are_of_the_ratings_school_year(schools, p, raw, refused):
    a = schools[0]
    with school_scope(a.pk):
        later = SchoolYear.objects.create(
            school=a,
            name="next",
            starts_on=p["year"].ends_on + DAY,
            ends_on=p["year"].ends_on + 300 * DAY,
        )
        p["next class"] = SchoolClass.objects.create(
            school=a, school_year=later, grade=p["4A"].grade, name="4A"
        )
        p["next term"] = Term.objects.create(
            school=a,
            school_year=later,
            name="HK I",
            starts_on=later.starts_on,
            ends_on=later.ends_on,
        )

    def trigger(state):
        with owner_role(), connection.cursor() as cursor:
            cursor.execute(f"ALTER TABLE grades_traitrating {state} TRIGGER traitrating_rules")

    # Nobody is in either yet, which the trigger says first: only the keys are left to refuse.
    trigger("DISABLE")
    try:
        refused("traitrating_class_in_school_year", a, lambda: raw("hoa", klass="next class"))
        refused("traitrating_term_in_school_year", a, lambda: raw("hoa", term="next term"))
    finally:
        trigger("ENABLE")


def test_after_a_class_change_the_class_they_are_in_rates_them(schools, p, raw, rated, refused):
    a = schools[0]
    with school_scope(a.pk):
        move(a, p, "hoa")
    refused(NOT_IN_CLASS, a, lambda: raw("hoa"))
    rated("hoa", klass="4B")


@pytest.mark.parametrize(
    "levels",
    [
        {"courage": "good"},
        {**ALL, "courage": "good"},
        {"honesty": "excellent"},
        {"honesty": None},
        {"honesty": 1},
        ["honesty"],
        "good",
    ],
)
def test_codes_and_levels_are_those_of_the_profile(schools, raw, refused, levels):
    refused(UNKNOWN, schools[0], lambda: raw("hoa", levels=levels))


@pytest.mark.parametrize("starts", ["on the year's first day", "the day after"])
def test_the_profile_is_the_version_in_force_on_the_years_first_day(
    schools, p, raw, rated, refused, sheet, starts
):
    """A second Primary version with another trait list, both of them past today."""
    first_day = p["year"].starts_on
    start = first_day if starts == "on the year's first day" else first_day + DAY
    with owner_role():
        first = AssessmentProfileVersion.objects.get(level_kind="primary")
        first.effective_to = start - DAY
        first.save(update_fields=["effective_to"])
        courage = {"code": "courage", "group": "quality", "name": "Dũng cảm"}
        AssessmentProfileVersion.objects.create(
            level_kind="primary",
            effective_from=start,
            source="test",
            rules={**first.rules, "traits": [courage]},
        )
    asked, other = {"courage": "good"}, {"honesty": "good"}
    if start != first_day:
        asked, other = other, asked
    rated("hoa", levels=asked)
    refused(UNKNOWN, schools[0], lambda: raw("hoa", levels=other))
    codes = [t["code"] for t in sheet().json()["traits"]]
    assert codes == (["courage"] if start == first_day else CODES)


def test_a_partial_row_and_every_level_are_taken(rated):
    rated("hoa", levels={"honesty": "good", "science": "met", "physical": "needs_effort"})
    rated("khoa", levels={}, checkpoint="mid_term")


def test_a_checkpoint_is_known(schools, raw, refused):
    refused("traitrating_checkpoint_is_known", schools[0], lambda: raw("hoa", checkpoint="annual"))


def test_a_locked_semester_takes_no_rating(schools, p, semester_two, raw, rated, lock, refused):
    a = schools[0]
    lock("hk1")
    refused(LOCKED, a, lambda: raw("hoa"))
    refused(LOCKED, a, lambda: raw("hoa", checkpoint="mid_term"))
    rated("hoa", term="hk2")
    rated("mai", term="hk2", klass="4B")
    lock("hk2")
    refused(LOCKED, a, lambda: raw("hoa", term="hk2"))
    with school_scope(a.pk):
        step(a, p, "hk2", "4A", "unlock")
    rated("hoa", term="hk2")


def test_ratings_are_append_only(schools, rated):
    rated("hoa")
    for write in (lambda rows: rows.update(levels={}), lambda rows: rows.delete()):
        with (
            pytest.raises(ProgrammingError, match="permission denied"),
            school_scope(schools[0].pk),
        ):
            write(TraitRating.objects.all())


def test_the_audit_log_holds_no_level_or_comment(schools, p, rated):
    rated("hoa", qualities_comment="secret one", competencies_comment="secret two")
    with school_scope(schools[0].pk):
        (event,) = AuditEvent.objects.filter(target_table="grades_traitrating")
        assert event.action == "insert"
        assert not {"levels", "qualities_comment", "competencies_comment"} & set(event.details)
        assert event.details["student_id"] == p["hoa"].pk


def test_another_school_sees_no_trait_rating(schools, rated):
    rated("hoa")
    with school_scope(schools[1].pk):
        assert not TraitRating.objects.exists()


def test_the_migrations_reverse(schools):
    def exists():
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT to_regclass('grades_traitrating') IS NOT NULL,"
                " (SELECT count(*) FROM pg_proc WHERE proname = 'traitrating_rules')"
            )
            return cursor.fetchone()

    with owner_role():
        try:
            call_command("migrate", "grades", "0014", verbosity=0)
            assert exists() == (False, 0)
            call_command("migrate", "schools", "0015", verbosity=0)
            call_command("migrate", verbosity=0)
            assert exists() == (True, 1)
        finally:
            call_command("migrate", verbosity=0)


# --- the API ----------------------------------------------------------------------------------


@pytest.fixture
def sheet(p, call, client_of):
    """`sheet(term="hk1")`: the class's sheet as its homeroom teacher (the response)."""

    def get(term="hk1", klass="4A", who=HEAD, checkpoint="end_term"):
        query = f"term={p[term].pk}&school_class={p[klass].pk}&checkpoint={checkpoint}"
        return call(client_of(who), "get", f"traits/?{query}")

    return get


@pytest.fixture
def rows(sheet):
    """`rows(term="hk1")`: {student name: its row}."""

    def get(*args, **kwargs):
        response = sheet(*args, **kwargs)
        assert response.status_code == 200, response.content
        return {row["name"]: row for row in response.json()["students"]}

    return get


@pytest.fixture
def row(p):
    """`row("hoa")`: one rating of a PUT."""

    def make(student, levels=ALL, qualities="", competencies="", expected=None):
        return {
            "student": p[student].pk,
            "expected": expected,
            "levels": levels,
            "qualities_comment": qualities,
            "competencies_comment": competencies,
        }

    return make


@pytest.fixture
def put(p, call, client_of):
    def send(*ratings, term="hk1", klass="4A", who=HEAD, checkpoint="end_term"):
        body = {
            "term": p[term].pk,
            "school_class": p[klass].pk,
            "checkpoint": checkpoint,
            "ratings": list(ratings),
        }
        return call(client_of(who), "put", "traits/", body)

    return send


@pytest.fixture
def history(p, call, client_of):
    def get(student, term="hk1", klass="4A", who=HEAD, checkpoint="end_term"):
        query = (
            f"term={p[term].pk}&school_class={p[klass].pk}&student={p[student].pk}"
            f"&checkpoint={checkpoint}"
        )
        return call(client_of(who), "get", f"traits/history/?{query}")

    return get


def test_the_sheet_lists_the_terms_students_and_what_is_asked(p, sheet, rows):
    body = sheet().json()
    assert {k: body[k] for k in ("class_name", "term", "checkpoint", "locked", "can")} == {
        "class_name": "4A",
        "term": p["hk1"].pk,
        "checkpoint": "end_term",
        "locked": False,
        "can": ["rate"],
    }
    assert body["terms"] == [{"id": p[t].pk, "name": p[t].name} for t in ("hk1", "hk2")]
    assert [t["code"] for t in body["traits"]] == CODES
    assert [t["group"] for t in body["traits"]] == ["quality"] * 5 + ["general_competency"] * 3 + [
        "specific_competency"
    ] * 7
    assert body["traits"][0] == {"code": "patriotism", "group": "quality", "name": "Yêu nước"}
    assert body["levels"] == [
        {"code": "good", "name": "Tốt"},
        {"code": "met", "name": "Đạt"},
        {"code": "needs_effort", "name": "Cần cố gắng"},
    ]
    assert [s["name"] for s in body["students"]] == ["Hoa", "Khoa", "Lan", "Tam"]
    assert body["students"][0] == {
        "id": p["hoa"].pk,
        "name": "Hoa",
        "left_on": None,
        "rateable": True,
        "rating": None,
    }
    tam = rows()["Tam"]
    assert (tam["rateable"], tam["left_on"]) == (False, str(TODAY - 3 * DAY))
    assert not any(s["rateable"] for s in rows("hk2").values())  # not started


def test_the_homeroom_teacher_saves_and_only_changes_are_written(schools, p, put, row, rows):
    response = put(row("hoa", qualities="Ngoan"), row("khoa", {"honesty": "met"}))
    assert response.status_code == 200, response.content
    hoa = rows()["Hoa"]["rating"]
    assert hoa == {
        "id": hoa["id"],
        "levels": ALL,
        "qualities_comment": "Ngoan",
        "competencies_comment": "",
        "by_name": HEAD,
        "at": hoa["at"],
    }
    assert rows()["Khoa"]["rating"]["levels"] == {"honesty": "met"}  # a partial row
    assert rows(checkpoint="mid_term")["Hoa"]["rating"] is None  # a checkpoint of its own
    khoa = rows()["Khoa"]["rating"]
    response = put(
        row("hoa", qualities="Ngoan", expected=hoa["id"]),
        row("khoa", {"honesty": "met"}, competencies="Tính nhanh", expected=khoa["id"]),
    )
    assert response.status_code == 200, response.content
    assert stored(schools[0]) == [
        (p["hoa"].pk, ALL),
        (p["khoa"].pk, {"honesty": "met"}),
        (p["khoa"].pk, {"honesty": "met"}),
    ]


def test_a_save_is_refused_whole_and_names_each_row(schools, p, put, row):
    assert put(row("hoa")).status_code == 200
    response = put(row("hoa", {}), row("khoa"), row("tam"), row("mai"))  # `expected` is stale
    assert (response.status_code, response.json()) == (
        400,
        {
            "ratings": [
                {"student": p["hoa"].pk, "code": "changed_meanwhile"},
                {"student": p["tam"].pk, "code": "not_in_class"},
                {"student": p["mai"].pk, "code": "not_in_class"},
            ]
        },
    )
    assert stored(schools[0]) == [(p["hoa"].pk, ALL)]
    response = put(row("khoa"), row("khoa", {}))
    assert (response.status_code, response.json()) == (400, {"ratings": ["duplicate"]})


@pytest.mark.parametrize("levels", [{"courage": "good"}, {"honesty": "excellent"}])
def test_an_unknown_code_or_level_is_refused_by_the_api(schools, put, row, levels):
    response = put(row("khoa"), row("hoa", levels))
    assert (response.status_code, response.json()) == (400, {"constraint": [UNKNOWN]})
    assert stored(schools[0]) == []


@pytest.mark.parametrize("key", ["honesty\x00", "\x00", "", "honesty good"])
def test_a_key_that_is_no_identifier_is_refused_before_the_database(schools, put, row, key):
    response = put(row("hoa", {key: "good"}))
    assert (response.status_code, response.json()) == (
        400,
        {"ratings": {"0": {"levels": ["not_a_code"]}}},
    )
    assert stored(schools[0]) == []


def test_a_comment_over_1000_characters_is_refused(put, row):
    assert put(row("hoa", qualities="x" * 1001)).status_code == 400
    assert put(row("hoa", competencies="x" * 1000)).status_code == 200


def test_a_locked_semester_is_read_only(lock, put, row, sheet):
    lock("hk1")
    response = put(row("hoa"))
    assert (response.status_code, response.json()) == (400, {"status": ["semester_locked"]})
    assert sheet().json()["locked"] is True


def test_a_class_change_hides_the_new_classs_rating_and_history_is_of_the_class(
    schools, p, semester_two, rated, put, row, rows, history
):
    a = schools[0]
    rated("hoa", term="hk2", qualities_comment="of 4A")
    with school_scope(a.pk):
        move(a, p, "hoa")
    new = {"klass": "4B", "who": "head4b@example.com"}
    hoa = rows("hk2", **new)["Hoa"]
    assert hoa["rating"]["qualities_comment"] == "of 4A"
    # the same rating saved by the new class is its own row
    response = put(row("hoa", qualities="of 4A", expected=hoa["rating"]["id"]), term="hk2", **new)
    assert response.status_code == 200, response.content
    assert len(stored(a)) == 2
    old = rows("hk2")["Hoa"]
    assert (old["rateable"], old["rating"]) == (False, None)
    assert len(history("hoa", "hk2").json()) == 1
    assert len(history("hoa", "hk2", **new).json()) == 1


def test_the_history_is_of_the_checkpoint_newest_first(p, put, row, rows, rated, history):
    assert put(row("hoa", qualities="một")).status_code == 200
    first = rows()["Hoa"]["rating"]["id"]
    assert put(row("hoa", qualities="hai", expected=first)).status_code == 200
    rated("hoa", checkpoint="mid_term")
    found = history("hoa").json()
    assert [r["qualities_comment"] for r in found] == ["hai", "một"]
    assert len(history("hoa", checkpoint="mid_term").json()) == 1
    rated("mai", klass="4B")
    assert history("mai").json() == []  # not this class's


def test_only_the_classs_homeroom_teacher_rates(schools, p, sheet, put, row, history):
    a = schools[0]
    account = make_account(None, "0912000001", "Mẹ của Hoa")
    with school_scope(a.pk):  # a Primary student has no account; the Guardian does
        GuardianLink.objects.create(
            school=a,
            membership=make_membership(a, account),
            student=p["hoa"],
            relation="mother",
            valid_from=TODAY - 30 * DAY,
        )
    outsiders = ("head4b@example.com", "t1@example.com", "admin-a@example.com")
    for who in (*outsiders, "0912000001"):
        assert sheet(who=who).status_code == 403, who
        assert history("hoa", who=who).status_code == 403, who
        assert put(row("hoa"), who=who).status_code == 403, who
    read = sheet(who=BOARD)
    assert (read.status_code, read.json()["can"]) == (200, [])
    assert history("hoa", who=BOARD).status_code == 200
    assert put(row("hoa"), who=BOARD).status_code == 403
    assert stored(a) == []


def test_a_subject_teacher_of_the_class_does_not_rate_it(schools, p, sheet, put, row, history):
    a = schools[0]
    with school_scope(a.pk):
        teach(a, p["t1"], p["ethics"], p["4A"])
    who = "t1@example.com"
    assert sheet(who=who).status_code == 403
    assert history("hoa", who=who).status_code == 403
    assert put(row("hoa"), who=who).status_code == 403
    assert stored(a) == []


def test_traits_are_of_a_primary_class_and_a_term_of_its_year(
    schools, p, sheet, put, row, history, call, client_of
):
    a = schools[0]
    with school_scope(a.pk):
        later = SchoolYear.objects.create(
            school=a,
            name="next",
            starts_on=p["year"].ends_on + DAY,
            ends_on=p["year"].ends_on + 300 * DAY,
        )
        p["other"] = Term.objects.create(
            school=a,
            school_year=later,
            name="HK I",
            starts_on=later.starts_on,
            ends_on=later.ends_on,
        )
    refusal = (400, {"school_class": ["not_primary"]})
    for response in (
        sheet(klass="7A", who=BOARD),
        history("an", klass="7A", who=BOARD),
        put(row("an"), klass="7A", who="alice@example.com"),
    ):
        assert (response.status_code, response.json()) == refusal
    response = sheet("other", who=BOARD)
    assert (response.status_code, response.json()) == (400, {"term": ["not_in_class_year"]})
    response = call(
        client_of(BOARD), "get", f"conduct/?school_class={p['4A'].pk}&term={p['hk1'].pk}"
    )
    assert (response.status_code, response.json()) == (400, {"school_class": ["not_secondary"]})


def test_without_a_term_the_sheet_is_of_the_latest_started_one(
    schools, p, semester_two, call, client_of
):
    query = f"traits/?school_class={p['4A'].pk}&checkpoint=mid_term"
    response = call(client_of(HEAD), "get", query)
    assert response.status_code == 200, response.content
    assert response.json()["term"] == p["hk2"].pk


def test_a_year_without_terms_has_an_empty_sheet(schools, p, call, client_of):
    a = schools[0]
    with school_scope(a.pk):
        later = SchoolYear.objects.create(
            school=a,
            name="next",
            starts_on=p["year"].ends_on + DAY,
            ends_on=p["year"].ends_on + 300 * DAY,
        )
        klass = SchoolClass.objects.create(
            school=a, school_year=later, grade=p["4A"].grade, name="5A"
        )
    query = f"traits/?school_class={klass.pk}&checkpoint=end_term"
    response = call(client_of(BOARD), "get", query)
    assert response.status_code == 200, response.content
    body = response.json()
    assert (body["class_name"], body["term"], body["students"]) == ("5A", None, [])


# --- races ------------------------------------------------------------------------------------

RATE_SQL = (
    "INSERT INTO grades_traitrating"
    " (school_id, school_year_id, term_id, school_class_id, student_id, rated_by_id, checkpoint,"
    " levels, qualities_comment, competencies_comment)"
    " VALUES (%s, %s, %s, %s, %s, %s, 'end_term', '{}', '', '')"
)
LOCK_SQL = (
    "INSERT INTO grades_semesterlockstep"
    " (school_id, school_year_id, term_id, school_class_id, action, by_id, reason)"
    " VALUES (%s, %s, %s, %s, 'lock', %s, '')"
)
END_SQL = (
    "UPDATE schools_enrollment SET valid_to = %s, reason_ended = 'class_change'"
    " WHERE student_id = %s AND valid_to IS NULL"
)


def test_a_save_that_waited_behind_another_is_changed_meanwhile(
    schools, p, put, row, app_conn, lock_wait
):
    a = schools[0]
    # the other write holds the class (the trigger): the save waits, then reads its row
    ids = [a.pk, p["year"].pk, p["hk1"].pk, p["4A"].pk, p["hoa"].pk, p["head"].pk]
    response = behind(app_conn, lock_wait, a, RATE_SQL, ids, lambda: put(row("hoa")))
    assert response.json() == {"ratings": [{"student": p["hoa"].pk, "code": "changed_meanwhile"}]}
    assert stored(a) == [(p["hoa"].pk, {})]


def test_a_save_that_waited_behind_a_lock_is_refused(
    schools, p, lock, put, row, app_conn, lock_wait
):
    a = schools[0]
    lock("hk1")  # the books the lock waits for
    with school_scope(a.pk):
        step(a, p, "hk1", "4A", "unlock")
    ids = [a.pk, p["year"].pk, p["hk1"].pk, p["4A"].pk, p["t1"].pk]
    response = behind(app_conn, lock_wait, a, LOCK_SQL, ids, lambda: put(row("hoa")))
    assert (response.status_code, response.json()) == (400, {"status": ["semester_locked"]})
    assert stored(a) == []


@beside
def test_a_save_never_deadlocks_with(schools, p, put, row, app_conn, lock_wait, first, then):
    ids = taken(p, "hoa", "khoa")
    save = lambda: put(row("khoa"), row("hoa"))  # noqa: E731
    response = behind(app_conn, lock_wait, schools[0], first, ids, save, then=(then, ids))
    assert response.status_code == 200, response.json()


def test_an_insert_waits_for_a_class_change_in_progress(schools, p, raw, app_conn, lock_wait):
    a = schools[0]

    def insert():
        try:
            with school_scope(a.pk):
                raw("hoa")
        except IntegrityError as error:
            return error.__cause__.diag.constraint_name
        return None

    ids = [TODAY - DAY, p["hoa"].pk]
    assert behind(app_conn, lock_wait, a, END_SQL, ids, insert) == NOT_IN_CLASS


# --- the sheet's queries and the lock list ----------------------------------------------------


def test_the_sheet_takes_a_fixed_number_of_queries(schools, p, rated, sheet):
    a = schools[0]

    def count():
        with CaptureQueriesContext(connection) as queries:
            response = sheet()
        assert response.status_code == 200, response.content
        students = response.json()["students"]
        return len(queries), len(students), sum(bool(s["rating"]) for s in students)

    rated("hoa")
    few, four, one = count()
    for n in range(20):
        name = f"new {n:02}"
        with school_scope(a.pk):
            p[name] = make_student(a, name)
            enroll(a, p[name], p["4A"])
        rated(name)
    many, all_of_them, ratings = count()
    assert (four, one, all_of_them, ratings) == (4, 1, 24, 21)
    assert many == few


def test_the_lock_list_says_each_classs_level(p, call, client_of):
    response = call(client_of(BOARD), "get", f"semester-locks/?term={p['hk1'].pk}")
    assert response.status_code == 200, response.content
    primary, lower = Level.Kind.PRIMARY, Level.Kind.LOWER_SECONDARY
    assert {e["class_name"]: e.get("level_kind") for e in response.json()} == {
        "3A": primary,
        "4A": primary,
        "4B": primary,
        "7A": lower,
        "7B": lower,
    }


def test_the_lock_list_counts_a_primary_classs_unrated(
    schools, p, rated, call, client_of, semester_two
):
    a = schools[0]

    def unrated(term="hk2"):
        response = call(client_of(BOARD), "get", f"semester-locks/?term={p[term].pk}")
        assert response.status_code == 200, response.content
        return {e["class_name"]: e["unrated"] for e in response.json()}

    assert unrated() == {"3A": 1, "4A": 3, "4B": 1, "7A": 3, "7B": 1}  # Hoa, Khoa, Lan
    assert unrated("hk1")["4A"] == 3  # Hoa, Khoa, Tam
    rated("hoa", term="hk2")
    rated("khoa", term="hk2", levels={k: "met" for k in CODES[1:]})  # one trait lacks
    rated("lan", term="hk2", checkpoint="mid_term")  # not the end of the term
    rated("khoa")  # another term's end
    assert unrated()["4A"] == 2
    rated("hoa", term="hk2", levels={})  # the latest row decides, not the full one before it
    assert unrated()["4A"] == 3
    rated("hoa", term="hk2")
    with school_scope(a.pk):
        move(a, p, "hoa")  # 4A's rating counts for 4B's list
    assert (unrated()["4A"], unrated()["4B"]) == (2, 1)
