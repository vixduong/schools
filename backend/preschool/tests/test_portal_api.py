"""The page of a Preschool child for their Guardians as a whole (docs/slices/6-slice-6.md): which
form a child has, what each answer holds and of whom, the years before, and what ends when the
child leaves. What one answer does alone is tested with its slice."""

from datetime import time

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext

from preschool.models import (
    Collector,
    DayAttendance,
    DayLog,
    DayLogRelease,
    DayPermission,
    Growth,
    HandOver,
    HealthCondition,
    HealthNote,
    MedicineGiven,
    MedicineRequest,
)
from schools.models import Enrollment, GuardianLink, SchoolYear
from schools.tests.factories import make_preschool_class, make_primary_class, make_student
from tenancy.rls import school_scope
from testing import A, B, enroll, make_account, member, sign_in

from .conftest import AUNT, DAY, MOTHER, TODAY
from .test_day_attendance_api import change_class

BOARD, CO1 = "board@example.com", "co1@example.com"

# Each request of a Preschool child's page, with every field it may hold.
NOTE = {"id", "on", "time", "text", "corrects", "corrected", "by_name"}
GIVING = {"id", "on", "time", "was_given", "note", "corrects", "corrected", "by_name"}
YEARS = {"year", "years", "years.id", "years.name"}


def of(prefix, names):
    return {prefix} | {f"{prefix}.{name}" for name in names}


LOG = {"meal", "sleep_minutes", "toilet", "mood", "note", "at", "by_name", "corrected"}
PAGE = {
    "today/": {"on", "periods"} | of("day_attendance", {"status", "arrived_at"}),
    "days/": {"month"} | of("days", {"on"}) | of("days.log", LOG) | of("days.health_notes", NOTE),
    "medicine/": {
        "id",
        "from_on",
        "to_on",
        "medicine",
        "dose",
        "when_to_give",
        "status",
        "withdrawn_at",
        "in_force",
    }
    | of("given", GIVING),
    "handovers/": {
        "id",
        "on",
        "time",
        "kind",
        "name",
        "by_name",
        "was_handed_over",
        "corrects",
    },
    "observations/": YEARS
    | of("notes", {"on", "domains", "text", "by_name"})
    | of("stages", {"kind", "name", "from_on", "to_on"})
    | of("stages.assessments", {"domain", "text", "mark", "by_name"}),
    "attendance/": YEARS | of("days", {"on", "status", "arrived_at"}),
    "health/": of(
        "conditions", {"id", "kind", "what", "what_to_do", "from_on", "proposed", "ended_on"}
    )
    | of("growth", {"id", "on", "height_cm", "weight_kg", "corrected", "by_name"}),
    "collectors/": {
        "id",
        "name",
        "relation",
        "phone",
        "has_photo",
        "from_on",
        "added_by_name",
        "added_by",
        "ask_the_school",
    },
    "day-permissions/": {
        "id",
        "on",
        "name",
        "phone",
        "given_by_name",
        "used",
        "ask_the_school",
    },
    "menu/": {"from_on", "to_on"} | of("meals", {"on", "meal", "text"}),
}
KEPT = {"today/", "observations/", "attendance/"}  # after the child has left


def ok(response, status=200):
    assert response.status_code == status, response.content
    return response.json()


def fields(value, prefix=""):
    """Every key of an answer, dotted by where it stands."""
    if isinstance(value, list):
        return {key for item in value for key in fields(item, prefix)}
    if not isinstance(value, dict):
        return set()
    return {f"{prefix}{key}" for key in value} | {
        key for name, inner in value.items() for key in fields(inner, f"{prefix}{name}.")
    }


def leave(school, student, on=TODAY - DAY):
    """The child's last day at the School."""
    with school_scope(school.pk):
        Enrollment.objects.filter(student=student, valid_to=None).update(
            valid_to=on, reason_ended=Enrollment.ReasonEnded.TRANSFER_OUT
        )


@pytest.fixture
def child(ask, observed):
    """`child(client, "bong", "days/")`: an answer of the portal about that child."""

    def request(client, student, path, host=A):
        return ask(client, f"portal/children/{observed[student].pk}/{path}", host=host)

    return request


@pytest.fixture
def children(ask):
    def request(client):
        return {c["name"]: c for c in ok(ask(client, "portal/children/"))}

    return request


@pytest.fixture
def wrote(schools, observed, observe):
    """`wrote("bong", "BÔNG", 1)`: something of the child in every block of the page, each text
    with the word; the number tells two fillings apart. Call it inside a `school_scope`."""
    a, f, co1, mother = schools[0], observed, observed["co1"], observed["guardian"]

    def write(name, word, number=0):
        by, on = {"school": a, "by": co1}, TODAY - number * DAY
        of_child = {"school": a, "student": f[name]}
        of_day = DayAttendance.objects.filter(student=f[name], on=on)
        if not of_day.update(status="present"):
            DayAttendance.objects.create(
                **of_child, by=co1, on=on, school_class=f["Mầm"], status="present"
            )
        DayLog.objects.create(**of_child, by=co1, on=on, school_class=f["Mầm"], note=word)
        DayLogRelease.objects.get_or_create(
            school=a, school_class=f["Mầm"], on=on, defaults={"by": co1}
        )
        HealthNote.objects.create(**of_child, by=co1, on=on, time=time(0, 0), text=word)
        asked = MedicineRequest.objects.create(
            **of_child,
            guardian=mother,
            from_on=TODAY,
            to_on=TODAY,
            medicine=f"{word} {number}",
            dose=word,
            when_to_give=word,
        )
        MedicineGiven.objects.create(**by, request=asked, on=TODAY, time=time(0, 0), note=word)
        HealthCondition.objects.create(
            **of_child, by=co1, accepted_by=co1, kind="allergy", what=word, from_on=TODAY
        )
        Growth.objects.create(**of_child, by=co1, on=on, height_cm=100, weight_kg=15)
        phone = f"09870{f[name].pk % 1000:03}{number:02}"
        person = {"name": word, "phone": phone}
        listed = Collector.objects.create(
            **of_child, **person, relation=word, added_by=mother, from_on=TODAY
        )
        DayPermission.objects.create(
            **of_child, name=word, phone=phone, given_by=mother, on=TODAY + number * DAY
        )
        if not number:
            HandOver.objects.create(**of_child, by=co1, on=TODAY, time=time(0, 0), collector=listed)
        observe.note(name, on, text=word, for_family=True)

    return write


@pytest.fixture
def two(schools, observed, observe, wrote, ask):
    """Bông's mother is Cún's too. Both are in Mầm, with something in every block; and a menu."""
    a = schools[0]
    with school_scope(a.pk):
        GuardianLink.objects.create(
            school=a,
            membership=observed["guardian"],
            student=observed["cun"],
            relation="mother",
            valid_from=TODAY - 30 * DAY,
        )
        stage = observe.stage()
        for name, word in (("bong", "BÔNG"), ("cun", "CÚN")):
            wrote(name, word)
            observe.assessment(stage, name, text=word)
        observe.release(stage)
    meals = [{"on": str(TODAY), "meal": "lunch", "text": "Canh chua", "expected": ""}]
    ok(ask(sign_in(A, BOARD), f"preschool/menu/?week={TODAY}", {"meals": meals}, "put"))
    return observed


# --- the form of a child --------------------------------------------------------------------------


def test_each_child_of_a_guardian_has_the_form_of_their_own_class(schools, observed, children):
    a = schools[0]
    with school_scope(a.pk):
        for name, klass in (
            ("Mai", make_primary_class(a, observed["year"])),
            ("Lan", observed["7A"]),
        ):
            student = make_student(a, name)
            enroll(a, student, klass)
            GuardianLink.objects.create(
                school=a,
                membership=observed["guardian"],
                student=student,
                relation="mother",
                valid_from=TODAY - DAY,
            )
    found = children(sign_in(A, MOTHER))
    assert {name: (c["form"], c["class_name"]) for name, c in found.items()} == {
        "Bông": ("preschool", "Mầm"),
        "Mai": ("primary", "3A"),
        "Lan": ("secondary", "7A"),
    }


def test_the_form_changes_on_the_first_day_in_the_other_class(schools, observed, children):
    a = schools[0]
    with school_scope(a.pk):
        observed["3A"] = make_primary_class(a, observed["year"])
    mother = sign_in(A, MOTHER)

    def shown():
        bong = children(mother)["Bông"]
        return bong["form"], bong["class_name"], bong["left"]

    change_class(a, observed, "bong", "3A", TODAY + 5 * DAY)  # recorded ahead
    assert shown() == ("preschool", "Mầm", False)
    with school_scope(a.pk):
        in_mam = Enrollment.objects.filter(student=observed["bong"], school_class=observed["Mầm"])
        in_mam.update(valid_to=TODAY - DAY)
        up = Enrollment.objects.filter(student=observed["bong"], school_class=observed["3A"])
        up.update(valid_from=TODAY)
    assert shown() == ("primary", "3A", False)


def test_a_child_who_left_or_waits_for_the_next_year_has_the_form_of_the_last_class(
    schools, observed, children
):
    a = schools[0]
    mother = sign_in(A, MOTHER)
    leave(a, observed["bong"])
    bong = children(mother)["Bông"]
    assert (bong["form"], bong["class_name"], bong["left"]) == ("preschool", None, True)
    with school_scope(a.pk):
        Enrollment.objects.filter(student=observed["bong"]).update(
            reason_ended=Enrollment.ReasonEnded.YEAR_END
        )
    bong = children(mother)["Bông"]
    assert (bong["form"], bong["class_name"], bong["left"]) == ("preschool", None, False)


# --- what an answer holds ------------------------------------------------------------------------


def test_each_answer_holds_the_fields_of_the_plan_and_nothing_of_the_other_child(two, child):
    mother = sign_in(A, MOTHER)
    for path, plan in PAGE.items():
        of_bong, of_cun = child(mother, "bong", path), child(mother, "cun", path)
        assert fields(ok(of_bong)) == fields(ok(of_cun)) == plan, path
        for response, other in ((of_bong, ("CÚN", "Cún")), (of_cun, ("BÔNG", "Bông"))):
            # Every giver and adder here is called "Mẹ của Bông".
            said = response.content.decode().replace("Mẹ của Bông", "")
            assert not [word for word in other if word in said], path


def test_a_day_or_a_year_of_another_child_is_not_found(schools, two, child):
    member(schools[1], make_account("board-b@example.com"), "principal_board")
    for client, host in (
        (sign_in(A, AUNT), A),  # her link has ended
        (sign_in(A, CO1), A),  # their teacher
        (sign_in(B, "board-b@example.com"), B),
    ):
        for path in PAGE:
            assert child(client, "bong", path, host).status_code == 404, path


def test_before_anything_is_written_every_answer_is_there_and_empty(observed, child, children):
    mother = sign_in(A, MOTHER)
    years = {"year": observed["year"].pk, "years": [{"id": observed["year"].pk, "name": "current"}]}
    assert ok(child(mother, "bong", "observations/")) == {**years, "notes": [], "stages": []}
    assert ok(child(mother, "bong", "days/"))["days"] == []
    assert ok(child(mother, "bong", "menu/"))["meals"] == []
    assert ok(child(mother, "bong", "health/")) == {"conditions": [], "growth": []}
    for path in ("medicine/", "handovers/", "collectors/", "day-permissions/"):
        assert ok(child(mother, "bong", path)) == []


# --- by year -------------------------------------------------------------------------------------


@pytest.fixture
def last_year(schools, observed, observe, without_rules):
    """Bông was in Chồi II last year, with a note, a released stage and a day of attendance."""
    a, co1 = schools[0], observed["co1"]
    with school_scope(a.pk):
        year = SchoolYear.objects.create(
            school=a, name="last", starts_on=TODAY - 400 * DAY, ends_on=TODAY - 31 * DAY
        )
        observed["Chồi II"] = make_preschool_class(a, year, "Chồi II", 103)
        Enrollment.objects.create(
            school=a,
            student=observed["bong"],
            school_year=year,
            school_class=observed["Chồi II"],
            valid_from=year.starts_on,
            valid_to=year.ends_on,
            reason_started=Enrollment.ReasonStarted.NEW_YEAR,
            reason_ended=Enrollment.ReasonEnded.YEAR_END,
        )
    on = TODAY - 40 * DAY
    with without_rules("observation"), school_scope(a.pk):
        observe.note(on=on, text="Năm ngoái", for_family=True)
    with without_rules("dayattendance"), school_scope(a.pk):
        DayAttendance.objects.create(
            school=a,
            student=observed["bong"],
            school_class=observed["Chồi II"],
            on=on,
            status="absent_excused",
            by=co1,
        )
    with school_scope(a.pk):
        stage = observe.stage(on, on + DAY, klass="Chồi II", name="Chủ đề cũ")
        observe.assessment(stage, text="Năm ngoái")
        observe.release(stage)
    return year


def told(answer):
    return [n["text"] for n in answer["notes"]], [s["name"] for s in answer["stages"]]


def test_a_year_is_read_alone_the_latest_first(schools, observed, observe, last_year, child):
    mother = sign_in(A, MOTHER)
    with school_scope(schools[0].pk):
        observe.note(text="Năm nay", for_family=True)
    years = [
        {"id": observed["year"].pk, "name": "current"},
        {"id": last_year.pk, "name": "last"},
    ]
    now = ok(child(mother, "bong", "observations/"))
    assert (now["year"], now["years"], told(now)) == (years[0]["id"], years, (["Năm nay"], []))
    then = ok(child(mother, "bong", f"observations/?year={last_year.pk}"))
    assert (then["year"], then["years"]) == (last_year.pk, years)
    assert told(then) == (["Năm ngoái"], ["Chủ đề cũ"])
    attended = ok(child(mother, "bong", "attendance/"))
    assert (attended["year"], attended["years"]) == (years[0]["id"], years)
    assert [d["on"] for d in attended["days"]] == [str(TODAY - k * DAY) for k in range(8)]
    assert ok(child(mother, "bong", f"attendance/?year={last_year.pk}"))["days"] == [
        {"on": str(TODAY - 40 * DAY), "status": "absent_excused", "arrived_at": None}
    ]


def test_the_next_year_recorded_ahead_is_not_a_year_yet(schools, observed, child):
    a, this = schools[0], observed["year"]
    with school_scope(a.pk):
        following = SchoolYear.objects.create(
            school=a,
            name="next",
            starts_on=this.ends_on + DAY,
            ends_on=this.ends_on + 300 * DAY,
        )
        Enrollment.objects.filter(student=observed["bong"]).update(
            valid_to=this.ends_on, reason_ended=Enrollment.ReasonEnded.YEAR_END
        )
        Enrollment.objects.create(
            school=a,
            student=observed["bong"],
            school_year=following,
            school_class=make_preschool_class(a, following, "Lá", 105),
            valid_from=following.starts_on,
            reason_started=Enrollment.ReasonStarted.NEW_YEAR,
        )
    mother = sign_in(A, MOTHER)
    for path in ("observations/", "attendance/"):
        seen = ok(child(mother, "bong", path))
        assert (seen["year"], seen["years"]) == (this.pk, [{"id": this.pk, "name": "current"}]), (
            path
        )


def test_only_a_preschool_year_of_the_child_is_asked_for(schools, observed, last_year, child):
    mother = sign_in(A, MOTHER)
    with school_scope(schools[1].pk):
        elsewhere = SchoolYear.objects.create(
            school=schools[1], name="B", starts_on=TODAY - 30 * DAY, ends_on=TODAY + DAY
        )
    with school_scope(schools[0].pk):
        GuardianLink.objects.create(
            school=schools[0],
            membership=observed["guardian"],
            student=observed["cun"],
            relation="mother",
            valid_from=TODAY - DAY,
        )
    for path in ("observations/", "attendance/"):
        for bad in (elsewhere.pk, 999999, "x", 2**63):
            refused = child(mother, "bong", f"{path}?year={bad}")
            assert (refused.status_code, refused.json()) == (400, {"year": ["unknown"]})
        # Cún was not here last year.
        assert child(mother, "cun", f"{path}?year={last_year.pk}").status_code == 400


def test_a_child_who_moved_up_keeps_the_preschool_years(
    schools, observed, last_year, two, child, children
):
    a = schools[0]
    with school_scope(a.pk):
        observed["3A"] = make_primary_class(a, observed["year"])
    change_class(a, observed, "bong", "3A", TODAY)
    mother = sign_in(A, MOTHER)
    assert children(mother)["Bông"]["form"] == "primary"
    seen = ok(child(mother, "bong", "observations/"))
    assert [y["id"] for y in seen["years"]] == [observed["year"].pk, last_year.pk]
    assert told(seen) == (["BÔNG"], ["Chủ đề Gia đình"])
    then = ok(child(mother, "bong", f"observations/?year={last_year.pk}"))
    assert told(then) == (["Năm ngoái"], ["Chủ đề cũ"])
    assert ok(child(mother, "bong", f"attendance/?year={last_year.pk}"))["days"]
    assert ok(child(mother, "bong", "today/"))["day_attendance"] is None
    assert child(mother, "bong", "menu/").status_code == 404


def test_a_child_who_was_never_in_the_preschool_has_no_year(schools, observed, child):
    a = schools[0]
    with school_scope(a.pk):
        observed["lan"] = make_student(a, "Lan")
        enroll(a, observed["lan"], observed["7A"])
        GuardianLink.objects.create(
            school=a,
            membership=observed["guardian"],
            student=observed["lan"],
            relation="mother",
            valid_from=TODAY - DAY,
        )
    mother, none = sign_in(A, MOTHER), {"year": None, "years": []}
    assert ok(child(mother, "lan", "observations/")) == {**none, "notes": [], "stages": []}
    assert ok(child(mother, "lan", "attendance/")) == {**none, "days": []}


# --- after leaving -------------------------------------------------------------------------------


def test_only_stages_and_attendance_are_read_after_the_child_has_left(schools, two, child):
    mother = sign_in(A, MOTHER)
    with school_scope(schools[0].pk):
        listed = Collector.objects.get(student=two["bong"])
    photo = f"collectors/{listed.pk}/photo/"
    attended = ok(child(mother, "bong", "attendance/"))
    leave(schools[0], two["bong"], TODAY)  # their last day
    for path in PAGE:
        assert child(mother, "bong", path).status_code == 200, path
    with school_scope(schools[0].pk):
        Enrollment.objects.filter(student=two["bong"]).update(valid_to=TODAY - DAY)
    for path in {*PAGE, photo} - KEPT:
        assert child(mother, "bong", path).status_code == 404, path
    seen = ok(child(mother, "bong", "observations/"))
    assert told(seen) == ([], ["Chủ đề Gia đình"])
    assert ok(child(mother, "bong", "attendance/")) == attended
    assert ok(child(mother, "bong", "today/"))["day_attendance"] is None
    # The brother at the School opens nothing of the one who left, and loses nothing.
    for path, plan in PAGE.items():
        assert fields(ok(child(mother, "cun", path))) == plan, path


def test_a_child_who_left_from_another_level_opens_no_preschool_year_again(
    schools, observed, last_year, two, child
):
    a, mother = schools[0], sign_in(A, MOTHER)
    with school_scope(a.pk):
        observed["3A"] = make_primary_class(a, observed["year"])
    change_class(a, observed, "bong", "3A", TODAY - DAY)
    paths = [
        f"{name}/{year}"
        for name in ("observations", "attendance")
        for year in ("", f"?year={last_year.pk}")
    ]
    for path in paths:
        assert child(mother, "bong", path).status_code == 200, path
    leave(a, observed["bong"])
    for path in paths:
        assert child(mother, "bong", path).status_code == 404, path


def test_nothing_is_written_for_a_child_who_has_left(schools, two, ask):
    mother, bong = sign_in(A, MOTHER), two["bong"].pk
    leave(schools[0], two["bong"])
    for path in ("medicine", "conditions", "collectors", "day-permissions"):
        assert ask(mother, f"portal/children/{bong}/{path}/", {}).status_code == 404, path


def test_the_stages_and_the_attendance_end_with_the_year(schools, observed, last_year, child):
    a = schools[0]
    with school_scope(a.pk):  # Bông left last year for good
        Enrollment.objects.filter(student=observed["bong"], school_year=observed["year"]).delete()
        Enrollment.objects.filter(student=observed["bong"]).update(
            reason_ended=Enrollment.ReasonEnded.TRANSFER_OUT
        )
    for path in PAGE:
        assert child(sign_in(A, MOTHER), "bong", path).status_code == 404, path


# --- queries -------------------------------------------------------------------------------------


def test_the_query_counts_do_not_grow_with_days_children_or_years(
    schools, two, wrote, observe, child, ask, request
):
    a, mother = schools[0], sign_in(A, MOTHER)

    def counts():
        found = {}
        for path in ("", *PAGE):
            with CaptureQueriesContext(connection) as queries:
                if path:
                    ok(child(mother, "bong", path))
                else:
                    ok(ask(mother, "portal/children/"))
            found[path] = len(queries)
        return found

    before = counts()
    with school_scope(a.pk):
        for number in range(1, 5):
            wrote("bong", "BÔNG", number)
        for number in range(3):
            student = make_student(a, f"b{number}")
            enroll(a, student, two["Mầm"])
            GuardianLink.objects.create(
                school=a,
                membership=two["guardian"],
                student=student,
                relation="mother",
                valid_from=TODAY - DAY,
            )
        for kind in ("month", "year_end"):
            stage = observe.stage(kind=kind)
            for domain in ("language", "social"):
                observe.assessment(stage, domain=domain)
            observe.release(stage)
    request.getfixturevalue("last_year")
    assert counts() == before
    assert len(ok(child(mother, "bong", "attendance/"))["years"]) == 2
    assert len(ok(child(mother, "bong", "medicine/"))) == 5
