"""A Preschool class in the School's other lists and forms (docs/slices/6-slice-1.md, the table of
"Deviations (Part A)"): it works, is left out, or is refused by name. What each table refuses by a
direct write is tested beside that table."""

from datetime import time, timedelta

import pytest
from django.db import IntegrityError
from django.utils import timezone

from activities.models import Activity, ActivitySession
from grades.models import (
    ConductException,
    ConductRating,
    PrimaryAward,
    SemesterLockStep,
    TraitRating,
)
from online_tests.models import OnlineTest, OnlineTestClass, Question
from schools.models import Enrollment, Term
from schools.tests.factories import make_subject
from schools.tests.test_imports import commit, upload, xlsx
from tenancy.rls import school_scope
from testing import A, sign_in
from timetable.tests.test_timetable import teach, teacher

from .conftest import DAY, TODAY

BOARD, CO1, MUSIC = "board@example.com", "co1@example.com", "music@example.com"


@pytest.fixture
def s(schools, n):
    """`n` with two terms and music@, who teaches MUSIC in Mầm and in 7A."""
    a = schools[0]
    music = teacher(a, MUSIC)
    with school_scope(a.pk):
        year = n["year"]
        first = Term.objects.create(
            school=a, school_year=year, name="HK I", starts_on=year.starts_on, ends_on=TODAY
        )
        Term.objects.create(
            school=a, school_year=year, name="HK II", starts_on=TODAY + DAY, ends_on=year.ends_on
        )
        subject = make_subject(a, "MUSIC")
        teach(a, music, subject, n["Mầm"])
        teach(a, music, subject, n["7A"])
    return {**n, "hk1": first, "music": music, "subject": subject}


def call(email, path, body=None, method="post"):
    client = sign_in(A, email)
    if body is None:
        return client.get(f"/api/{path}", HTTP_HOST=A)
    return getattr(client, method)(
        f"/api/{path}", body, content_type="application/json", HTTP_HOST=A
    )


def ok(response):
    assert response.status_code in (200, 201), response.content
    return response.json()


def test_the_pages_of_scores_and_ratings_refuse_or_leave_out_a_preschool_class(s):
    mam = s["Mầm"].pk
    where = f"?school_class={mam}&term={s['hk1'].pk}"
    for path, code in (
        (f"setup/conduct/{where}", "not_secondary"),
        (f"setup/traits/{where}&checkpoint={TraitRating.Checkpoint.MID_TERM}", "not_primary"),
        (f"setup/class-results/{where}", "not_secondary"),
        (f"setup/report-cards/?school_class={mam}", "not_secondary"),
    ):
        response = call(BOARD, path)
        assert (response.status_code, response.json()) == (400, {"school_class": [code]}), path
    term = {"term": s["hk1"].pk, "school_class": mam}
    for path in ("setup/semester-locks/lock/", "setup/report-cards/make/"):
        response = call(BOARD, path, term)
        assert (response.status_code, response.json()) == (
            400,
            {"school_class": ["not_secondary"]},
        ), path
    locks = str(ok(call(BOARD, f"setup/semester-locks/?term={s['hk1'].pk}")))
    assert "7A" in locks and "Mầm" not in locks
    mine = str(ok(call(MUSIC, "setup/gradebooks/mine/")))
    assert "7A" in mine and "Mầm" not in mine
    opened = call(MUSIC, "setup/gradebooks/", {**term, "subject": s["subject"].pk})
    assert (opened.status_code, opened.json()) == (400, {"school_class": ["not_secondary"]})


def test_the_tables_of_ratings_tests_and_activities_refuse_a_preschool_class(schools, s):
    """By direct write. The gradebook and the report card: beside those tables."""
    a, klass = schools[0], {"school_year": s["year"], "school_class": s["Mầm"]}
    child, by = {"student": s["bong"]}, s["co1"]
    test = {
        "title": "Kiểm tra",
        "subject": s["subject"],
        "term": s["hk1"],
        "kind": "regular",
        "author": s["music"],
        "minutes": 15,
    }
    activity = {
        "title": "Hội trại",
        "description": "Vui",
        "place": "Sân trường",
        "registers_until": TODAY,
        "lead": by,
        "made_by": by,
        "needs_consent": False,
    }
    with school_scope(a.pk):
        for_grade_7 = OnlineTest.objects.create(school=a, grade_number=7, **test)
    opens = timezone.now()
    for rule, model, fields in (
        (
            "semesterlockstep_gradebooks_approved",
            SemesterLockStep,
            {**klass, "term": s["hk1"], "action": "lock", "by": by},
        ),
        (
            "conductrating_secondary_level",
            ConductRating,
            {**klass, **child, "term": s["hk1"], "level": "good", "rated_by": by},
        ),
        (
            "conductexception_after_failed_year",
            ConductException,
            {**klass, **child, "level": "pass", "reason": "Rèn luyện hè", "entered_by": by},
        ),
        (
            "traitrating_primary_level",
            TraitRating,
            {
                **klass,
                **child,
                "term": s["hk1"],
                "checkpoint": "mid",
                "levels": {},
                "rated_by": by,
            },
        ),
        (
            "primaryaward_primary_level",
            PrimaryAward,
            {**klass, **child, "given": True, "entered_by": by},
        ),
        (
            "question_grade_6_to_12",
            Question,
            {"subject": s["subject"], "grade_number": 104, "author": s["music"]},
        ),
        ("onlinetest_grade_6_to_12", OnlineTest, {**test, "grade_number": 104}),
        (
            "onlinetestclass_fits",
            OnlineTestClass,
            {
                "test": for_grade_7,
                "school_class": s["Mầm"],
                "opens_at": opens,
                "closes_at": opens + timedelta(hours=1),
            },
        ),
        (
            "activity_grades_1_to_12",
            Activity,
            {**activity, "school_year": s["year"], "grades": [104]},
        ),
    ):
        with pytest.raises(IntegrityError) as raised, school_scope(a.pk):
            model.objects.create(school=a, **fields)
        assert raised.value.__cause__.diag.constraint_name == rule


def test_an_activity_of_the_school_or_of_a_preschool_class_takes_its_children(schools, s):
    a = schools[0]
    with school_scope(a.pk):
        for title, school_class in (("Hội trại", None), ("Dã ngoại", s["Mầm"]), ("Xa", s["7A"])):
            activity = Activity.objects.create(
                school=a,
                school_year=s["year"],
                school_class=school_class,
                title=title,
                description="Vui",
                place="Sân trường",
                registers_until=TODAY,
                lead=s["co1"],
                made_by=s["co1"],
                needs_consent=False,
            )
            ActivitySession.objects.create(
                school=a,
                activity=activity,
                on=TODAY + DAY,
                starts_at=time(8),
                ends_at=time(11),
            )
            Activity.objects.filter(pk=activity.pk).update(status="open")
    seen = str(ok(call("0912000005", f"portal/children/{s['bong'].pk}/activities/")))
    assert "Hội trại" in seen and "Dã ngoại" in seen and "'Xa'" not in seen


def test_a_teacher_of_preschool_alone_has_no_bank_and_no_periods(schools, s):
    a = schools[0]
    only = teacher(a, "mua@example.com")
    with school_scope(a.pk):
        teach(a, only, s["subject"], s["Mầm"])
    for email in ("mua@example.com", CO1):
        assert call(email, "online-tests/subjects/").status_code == 403
    assert ok(call(CO1, "setup/timetable/mine/")) == []


def test_the_schools_lists_hold_the_preschool_class_and_its_children(s, admin):
    def listed(name):
        return ok(admin.get(f"/api/setup/{name}/", HTTP_HOST=A))

    assert "Mầm" in str(listed("classes"))
    assert {104, 105} <= {g["number"] for g in listed("grades")}
    assert "Bông" in str(listed("students"))
    leaders = [
        r
        for r in listed("role-assignments")
        if r["school_class"] == s["Mầm"].pk and r["role"] == "homeroom_teacher"
    ]
    assert len(leaders) == 2  # M1: several homeroom teachers of one class at once


def test_a_notice_and_a_leave_request_reach_a_preschool_class(s):
    sent = call(
        CO1,
        "setup/notices/",
        {
            "audience": "homeroom_guardians",
            "school_class": s["Mầm"].pk,
            "title": "Mai đi dã ngoại",
            "body": "Bé mang theo mũ.",
        },
    )
    assert ok(sent)["recipient_count"] == 1  # Bông's Guardian
    guardian = "0912000005"
    assert [c["class_name"] for c in ok(call(guardian, "setup/leave-requests/children/"))] == [
        "Mầm"
    ]
    asked = {"student": s["bong"].pk, "from_on": str(TODAY), "to_on": str(TODAY), "reason": "Sốt"}
    leave = ok(call(guardian, "setup/leave-requests/", asked))
    assert ok(call(CO1, f"setup/leave-requests/{leave['id']}/approve/", {}))["status"] == "approved"


def test_the_portal_of_a_preschool_child_has_no_scores_results_or_cards(s):
    def child(path):
        return ok(call("0912000005", f"portal/children/{s['bong'].pk}/{path}/"))

    assert child("scores")["gradebooks"] == []
    results = child("results")
    assert (results["semester"], results["year"]) == (None, None)
    assert child("report-cards") == []


def test_children_are_imported_into_a_preschool_class_by_its_name(schools, s, admin):
    file = xlsx("students", [["MN1", None, "Hổ", "01/02/2023", "Nam", "Mầm", None]])
    batch = ok(upload(admin, "students", file, s["year"]))
    assert batch["errors"] == []
    assert ok(commit(admin, batch["id"]))["results"][0]["enrollment"] == "started"
    with school_scope(schools[0].pk):
        row = Enrollment.objects.get(student__full_name="Hổ")
        assert row.school_class_id == s["Mầm"].pk


def test_a_preschool_year_closes_and_the_next_one_has_its_classes(schools, s, admin):
    year = s["year"]

    def post(path, body):
        return admin.post(f"/api/setup/{path}/", body, content_type="application/json", HTTP_HOST=A)

    start = year.ends_on + DAY
    following = ok(
        post(
            "school-years",
            {
                "name": "next",
                "starts_on": str(start),
                "ends_on": str(start + timedelta(days=300)),
            },
        )
    )
    grown = ok(
        post(
            "classes",
            {"school_year": following["id"], "grade": s["Chồi"].grade_id, "name": "Chồi 2"},
        )
    )
    closed = post(f"school-years/{year.pk}/close", {})
    assert closed.status_code == 200, closed.content
    with school_scope(schools[0].pk):
        rows = Enrollment.objects.filter(school_class=s["Mầm"], valid_to=year.ends_on)
        assert {r.student_id for r in rows} == {s[x].pk for x in ("bong", "cun", "dau")}
    assert ok(
        post(
            "enrollments",
            {
                "student": s["bong"].pk,
                "school_year": following["id"],
                "school_class": grown["id"],
                "valid_from": str(start),
                "reason_started": "new_year",
            },
        )
    )
