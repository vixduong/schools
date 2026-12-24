"""Which form a report card has (docs/slices/2-slice-4.md, Part A): the database's rule, the classes
without one, and a student who came from a Primary to a secondary class inside the year."""

# ruff: noqa: F401, F811

import pytest
from django.core.management import call_command
from django.db import connection

from grades.models import CarriedResult, ConductRating, GradebookColumn, ScoreEntry
from grades.tests.conftest import BOARD, DAY, TODAY, primary_profile
from grades.tests.test_primary_results import p
from report_cards.tests.conftest import without_triggers
from schools.models import Enrollment, Grade, Level, SchoolClass
from tenancy.rls import school_scope
from testing import owner_role

PRIMARY = {"form": "primary"}


@pytest.fixture
def lock_4a(lock):
    """`lock_4a("hk1", "hk2")`, without its books."""

    def run(*terms, action="lock"):
        with without_triggers("grades_semesterlockstep"):
            lock(*terms, klass="4A", action=action)

    return run


@pytest.fixture
def preschool(schools, p, r):
    """A Preschool class: no Grade fits that Level yet (`grade_number_fits_level`)."""
    a = schools[0]
    with without_triggers("schools_grade"), school_scope(a.pk):
        grade = Grade.objects.create(
            school=a,
            number=12,
            level=Level.objects.create(school=a, kind=Level.Kind.PRESCHOOL),
        )
        p["Lá"] = r["Lá"] = SchoolClass.objects.create(
            school=a, school_year=p["year"], grade=grade, name="Lá"
        )


def test_a_preschool_class_has_no_cards(p, preschool, make, call, client_of):
    where = f"?school_class={p['Lá'].pk}"
    for response in (
        make("Lá"),
        call(client_of(BOARD), "get", f"report-cards/{where}"),
        call(client_of(BOARD), "get", f"report-cards/build-files/{where}"),
        call(client_of(BOARD), "get", f"report-cards/files/{where}&kind=pdf"),
        call(client_of(BOARD), "post", "report-cards/build-files/", {"school_class": p["Lá"].pk}),
    ):
        assert (response.status_code, response.json()) == (400, {"school_class": ["not_secondary"]})


def test_the_form_of_a_card_is_its_classs(schools, p, preschool, ready, lock_4a, raw_card, refused):
    a = schools[0]
    lock_4a("hk1", "hk2")
    for student, klass, snapshot in (
        ("hoa", "4A", {}),
        ("hoa", "4A", {"form": None}),
        ("hoa", "4A", {"form": "secondary"}),
        ("an", "7A", PRIMARY),
        ("an", "7A", {"form": "secondary"}),
        ("hoa", "Lá", {}),
        ("hoa", "Lá", PRIMARY),
    ):
        refused(
            "reportcard_class_is_secondary",
            a,
            lambda s=student, k=klass, c=snapshot: raw_card(s, k, snapshot=c),
        )
    with school_scope(a.pk):
        assert raw_card("hoa", "4A", snapshot=PRIMARY).pk
        assert raw_card("an", "7A").pk


def test_the_migration_reverses(schools):
    def rules():
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT (SELECT prosrc LIKE '%form%' FROM pg_proc"
                " WHERE proname = 'reportcard_class_is_secondary'),"
                " (SELECT count(*) FROM pg_trigger WHERE tgname = 'primaryaward_report_card_open')"
            )
            return cursor.fetchone()

    with owner_role():
        try:
            call_command("migrate", "report_cards", "0007", verbosity=0)
            assert rules() == (False, 0)
        finally:
            call_command("migrate", verbosity=0)
        assert rules() == (True, 1)


def test_from_primary_to_a_secondary_class_inside_the_year(schools, p, ready, lock_4a, make, card):
    """Semester 1 in 4A gives no learning and no subject; its lock still counts. The conduct and
    the averages of semester 1 are written past their rules, which know no such student."""
    a = schools[0]
    with school_scope(a.pk):
        Enrollment.objects.filter(student=p["hoa"]).update(
            valid_to=TODAY - 10 * DAY, reason_ended=Enrollment.ReasonEnded.CLASS_CHANGE
        )
        Enrollment.objects.create(
            school=a,
            student=p["hoa"],
            school_year=p["year"],
            school_class=p["7A"],
            valid_from=TODAY - 9 * DAY,
            reason_started=Enrollment.ReasonStarted.CLASS_CHANGE,
        )
        columns = GradebookColumn.objects.filter(
            gradebook__school_class=p["7A"], gradebook__term=p["hk2"]
        ).select_related("gradebook__subject")
        books = {column.gradebook.subject: column for column in columns}
    with without_triggers("grades_scoreentry"), school_scope(a.pk):
        for subject, column in books.items():
            scored = subject.assessment == "scored"
            ScoreEntry.objects.create(
                school=a,
                column=column,
                student=p["hoa"],
                entered_by=p["t1"],
                **({"value": 8} if scored else {"result": "pass"}),
            )
    body = make("7A").json()
    hoa = next(entry for entry in body["not_made"] if entry["name"] == "Hoa")
    assert hoa["reason"] == "learning"
    assert {m["cause"] for m in hoa["learning"]["missing"]} == {"missing"}  # no `one_semester`
    assert {c["student_name"] for c in body["cards"]} == {"An", "Bao"}

    with without_triggers("grades_carriedresult"), school_scope(a.pk):
        for subject in books:
            if subject.assessment == "scored":
                CarriedResult.objects.create(
                    school=a,
                    student=p["hoa"],
                    term=p["hk2"],
                    subject=subject,
                    kind="previous_semester_average",
                    index=1,
                    value=9,
                    entered_by=p["t1"],
                )
    with without_triggers("grades_conductrating"), school_scope(a.pk):
        for term in ("hk1", "hk2"):
            ConductRating.objects.create(
                school=a,
                school_year=p["year"],
                term=p[term],
                school_class=p["7A"],
                student=p["hoa"],
                level="good",
                rated_by=p["t1"],
            )
    body = make("7A").json()
    reason = {entry["name"]: entry["reason"] for entry in body["not_made"]}
    assert reason["Hoa"] == "first_semester_open"
    lock_4a("hk1")
    made = next(c for c in make("7A").json()["cards"] if c["student_name"] == "Hoa")
    said = card(made["id"])["snapshot"]
    assert "form" not in said
    assert said["semester_1"]["learning"] is None
    assert said["year"]["learning"]["state"] == "final"
