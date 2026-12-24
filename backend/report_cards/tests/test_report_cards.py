"""Making, reading and revoking report cards through the API (docs/slices/1b-slice-6.md, Part A).
The snapshot is compared with what the class results screen answers."""

import json
from decimal import Decimal

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext

from audit.models import AuditEvent
from grades.models import CarriedResult, RatingScheme
from grades.tests.conftest import (
    BOARD,
    DAY,
    HOMEROOM,
    MORE,
    SUBJECTS,
    TODAY,
    unteach,
)
from report_cards.models import CardEvent, ReportCard
from report_cards.snapshot import sha256
from schools.models import AssessmentProfileVersion, SchoolClass, Student, Term
from schools.tests.factories import make_student
from tenancy.rls import school_scope
from testing import B, enroll, owner_role, sign_in
from timetable.models import AttendanceMark


def number(average):
    """An average of the results screen as the snapshot writes it: decimals are strings."""
    if average is None:
        return None
    value = average["value"]
    return {
        "value": None if value is None else str(Decimal(str(value))),
        "result": average["result"],
        "carried": average["carried"],
    }


def rating(learning):
    return {key: learning[key] for key in ("state", "reason", "level", "lifted")}


def check_against_results(snapshot, first, last):
    """`first` (or None) and `last`: the student's rows on the results screen of both terms."""
    assert [s["subject"] for s in snapshot["subjects"]] == [a["subject"] for a in last["averages"]]
    before = {a["subject"]: a["semester"] for a in first["averages"]} if first else {}
    for subject, shown in zip(snapshot["subjects"], last["averages"], strict=True):
        assert subject["semester_2"] == number(shown["semester"])
        assert subject["year"] == number(shown["year"])
        if first:
            assert subject["semester_1"] == number(before[subject["subject"]])
    assert snapshot["semester_2"]["learning"] == rating(last["semester"]["learning"])
    assert snapshot["semester_2"]["conduct"]["level"] == last["semester"]["conduct"]
    if first:
        assert snapshot["semester_1"]["learning"] == rating(first["semester"]["learning"])
        assert snapshot["semester_1"]["conduct"]["level"] == first["semester"]["conduct"]
    year = {**last["year"], "learning": rating(last["year"]["learning"])}
    assert snapshot["year"] == year


# --- the snapshot -----------------------------------------------------------------------------


def test_the_snapshot_says_what_the_class_results_say(schools, ready, made, card, rows):
    a = schools[0]
    with school_scope(a.pk):
        Student.objects.filter(pk=ready["an"].pk).update(
            national_id="012345678901", ministry_student_id="7900001"
        )
        RatingScheme.objects.create(
            school=a,
            name="Học bổng mùa xuân",
            period="year",
            levels=[
                {
                    "name": "Hạng vàng",
                    "every_scored_at_least": 1.0,
                    "scored_at_least": None,
                    "comment_subjects_not_passed_max": None,
                    "conduct_min": None,
                }
            ],
            created_by=ready["t1"],
        )
    cards = made()
    assert set(cards) == {"An", "Bao"}
    first, last = rows("hk1", who=BOARD), rows("hk2", who=BOARD)
    assert last["An"]["internal"][0]["level"] == "Hạng vàng"  # the board's answer has them
    for name in cards:
        snapshot = card(cards[name]["id"])["snapshot"]
        check_against_results(snapshot, first[name], last[name])
        text = json.dumps(snapshot, ensure_ascii=False)
        assert "Hạng vàng" not in text and "mùa xuân" not in text and "internal" not in text
    an, bao = (card(cards[name]["id"])["snapshot"] for name in ("An", "Bao"))
    assert an["student"] == {
        "full_name": "An",
        "date_of_birth": "2012-05-01",
        "gender": "male",
        "ministry_student_id": "7900001",
        "national_id": "012345678901",
    }
    assert (an["school_name"], an["school_year"], an["class_name"]) == ("A", "current", "7A")
    assert an["homeroom_teachers"] == ["Alice"]
    math = next(s for s in bao["subjects"] if s["subject"] == ready["math"].pk)
    assert math == {
        "subject": ready["math"].pk,
        "subject_name": "MATH",
        "assessment": "scored",
        "teachers": ["t1@example.com", "t3@example.com"],
        "semester_1": {"value": "8.0", "result": None, "carried": False},
        "semester_2": {"value": "4.9", "result": None, "carried": False},
        "year": {"value": "5.9", "result": None, "carried": False},
    }
    pe = next(s for s in an["subjects"] if s["subject"] == ready["pe"].pk)
    assert pe["semester_1"] == {"value": None, "result": "pass", "carried": False}
    assert bao["semester_2"]["learning"]["lifted"] is True
    assert bao["semester_1"]["conduct"] == {
        "level": "fair",
        "comment": "Chăm ngoan",
        "carried": False,
    }
    assert an["profile_version"]["source"].startswith("Circular 22/2021")


def test_the_hash_is_of_the_stored_snapshot(schools, ready, made):
    made()
    with school_scope(schools[0].pk):
        for row in ReportCard.objects.all():
            assert row.snapshot_sha256 == sha256(row.snapshot)
        assert sha256({**row.snapshot, "class_name": "7B"}) != row.snapshot_sha256


def test_the_snapshot_stays_as_it_was_made(schools, ready, made, card):
    pk = made()["An"]["id"]
    before = card(pk)["snapshot"]
    with school_scope(schools[0].pk):
        Student.objects.filter(pk=ready["an"].pk).update(full_name="An Nguyen")
        SchoolClass.objects.filter(pk=ready["7A"].pk).update(name="7X")
    assert card(pk)["snapshot"] == before


def test_a_moved_students_first_semester_is_of_the_class_they_ended_it_in(
    schools, r, make_books, rate, lock, move, board_member, make, card, rows
):
    make_books("hk1", math={"an": "7.0"})
    make_books("hk2")
    rate("good", "an", terms=("hk1",))
    move("an", TODAY - 2 * DAY)
    make_books("hk1", "hk2", klass="7B")
    rate("good", "an", terms=("hk2",), klass="7B")
    lock("hk1", "hk2", klass="7B")
    refused = make("7B").json()  # 7A's HK I can still change
    assert refused["cards"] == []
    assert {n["name"]: n["reason"] for n in refused["not_made"]} == {
        "An": "first_semester_open",
        "Binh": "conduct",
    }
    lock("hk1", "hk2")
    (made,) = make("7B").json()["cards"]
    snapshot = card(made["id"])["snapshot"]
    first, last = rows("hk1", who=BOARD)["An"], rows("hk2", klass="7B", who=BOARD)["An"]
    check_against_results(snapshot, first, last)
    math = next(s for s in snapshot["subjects"] if s["subject"] == r["math"].pk)
    assert math["semester_1"]["value"] == "7.0"
    assert snapshot["class_name"] == "7B"


def test_an_arrivals_first_semester_is_the_previous_schools(
    schools, r, make_books, rate, lock, board_member, make, card, rows
):
    with school_scope(schools[0].pk):
        for subject in ("math", *MORE):
            CarriedResult.objects.create(
                school=schools[0],
                student=r["eve"],
                term=r["hk2"],
                subject=r[subject],
                kind="previous_semester_average",
                index=1,
                value=Decimal("9.0"),
                entered_by=r["t1"],
            )
    make_books("hk1", "hk2")
    rate("good", "eve", terms=("hk1",), carried=True)
    rate("good", "eve", terms=("hk2",))
    lock("hk1", "hk2")
    (eve,) = make().json()["cards"]
    snapshot = card(eve["id"])["snapshot"]
    check_against_results(snapshot, None, rows("hk2", who=BOARD)["Eve"])
    math, pe = (
        next(s for s in snapshot["subjects"] if s["subject"] == r[key].pk) for key in ("math", "pe")
    )
    assert math["semester_1"] == {"value": "9.0", "result": None, "carried": True}
    assert (math["year"]["value"], math["year"]["carried"]) == ("8.3", True)
    assert pe["semester_1"] is None
    assert snapshot["semester_1"] == {
        "learning": None,
        "conduct": {"level": "good", "comment": "", "carried": True},
    }


# --- who gets a card --------------------------------------------------------------------------


def test_a_student_without_a_final_year_is_returned_with_the_reason(ready, make):
    body = make().json()
    assert [c["student_name"] for c in body["cards"]] == ["An", "Bao"]  # Dung left
    (eve,) = body["not_made"]
    assert (eve["name"], eve["reason"]) == ("Eve", "learning")
    assert {m["cause"] for m in eve["learning"]["missing"]} == {"missing"}
    assert (eve["conduct"]["state"], eve["conduct"]["reason"]) == ("missing", "no_first")


def test_a_class_with_too_few_scored_subjects_gets_no_card(
    schools, r, make_books, rate, lock, board_member, make
):
    for subject in ("s6", "s7"):
        unteach(schools[0], r, subject)
    make_books("hk1", "hk2", but={"s6", "s7"})
    rate("good", "an")
    lock("hk1", "hk2")
    body = make().json()
    assert body["cards"] == []
    an = next(n for n in body["not_made"] if n["name"] == "An")
    assert (an["reason"], an["learning"]["reason"]) == ("learning", "few_scored")


@pytest.mark.parametrize("key", ["promotion", "awards"])
def test_rules_that_give_no_promotion_or_award_make_no_card(ready, make, key):
    with owner_role():
        version = AssessmentProfileVersion.objects.get(level_kind="lower_secondary")
        version.rules.pop(key)
        version.save(update_fields=["rules"])
    body = make().json()
    assert body["cards"] == []
    assert {n["name"]: n["reason"] for n in body["not_made"]} == {
        "An": "rules",
        "Bao": "rules",
        "Eve": "learning",
    }


def test_a_pending_year_still_gets_a_card(r, make_books, rate, lock, board_member, make, card):
    make_books("hk1", "hk2")
    rate("fail", "an")
    lock("hk1", "hk2")
    (an,) = make().json()["cards"]
    assert card(an["id"])["snapshot"]["year"]["promotion"] == {
        "result": "pending",
        "reasons": ["conduct"],
    }


def test_no_card_before_the_last_term_is_locked(
    schools, r, make_books, rate, lock, board_member, make
):
    make_books("hk1", "hk2")
    rate("good", "an")
    lock("hk1")
    response = make()
    assert (response.status_code, response.json()) == (400, {"status": ["semester_open"]})
    with school_scope(schools[0].pk):
        assert not ReportCard.objects.exists()
        r["3A"] = SchoolClass.objects.get(name="3A")
    assert make("3A").json() == {"school_class": ["not_secondary"]}


def test_making_again_makes_only_what_is_missing(schools, ready, made):
    first = made()
    assert made() == first
    with school_scope(schools[0].pk):
        assert ReportCard.objects.count() == 2


def test_no_card_before_the_last_day_of_the_years_last_term(schools, ready, make, call, client_of):
    with school_scope(schools[0].pk):
        Term.objects.filter(pk=ready["hk2"].pk).update(ends_on=TODAY + DAY)
    response = make()
    assert (response.status_code, response.json()) == (400, {"status": ["term_running"]})
    path = f"report-cards/?school_class={ready['7A'].pk}"
    assert call(client_of(BOARD), "get", path).json()["can"] == ["revoke", "download_xml"]


def test_a_card_of_the_class_a_student_was_moved_out_of_is_named(
    r, ready, made, move, make_books, lock, make, reviewers, call, client_of
):
    made()
    move("an", TODAY - 2 * DAY)  # the class change is dated back before the card
    make_books("hk1", "hk2", klass="7B")
    lock("hk1", "hk2", klass="7B")
    body = make("7B").json()
    assert body["cards"] == []
    found = {n["name"]: (n["reason"], n.get("card_class")) for n in body["not_made"]}
    assert found["An"] == ("card_in_other_class", "7A")
    assert found["Binh"] == ("conduct", None)

    boss = client_of("boss@example.com")
    unlock = lambda klass: call(  # noqa: E731
        boss,
        "post",
        "semester-locks/unlock/",
        {"term": r["hk2"].pk, "school_class": r[klass].pk, "reason": "x"},
    )
    response = unlock("7B")
    assert (response.status_code, response.json()) == (
        400,
        {
            "status": ["card_in_other_class"],
            "students": [{"id": r["an"].pk, "name": "An", "card_class": "7A"}],
        },
    )
    assert unlock("7A").json() == {"status": ["report_cards_live"]}  # its own cards


# --- what a live card keeps as it was ---------------------------------------------------------


def test_a_sheet_that_would_change_a_cards_absences_is_refused_whole(
    schools, r, ready, made, periods, raw_mark, call, client_of
):
    a, day = schools[0], TODAY - 7 * DAY
    with school_scope(a.pk):
        raw_mark("an", day, "absent_excused")
    made()  # An and Bao; Dung, on that day's list, has none
    teacher = client_of("t1@example.com")

    def save(period=1, **statuses):
        marks = [
            {"student": r[name].pk, "status": status, "note": ""}
            for name, status in statuses.items()
        ]
        path = f"attendance/{periods[period - 1].pk}/{day}/"
        return call(teacher, "put", path, {"marks": marks})

    response = save(an="present", bao="absent_unexcused", dung="present")
    assert (response.status_code, response.json()) == (
        400,
        {
            "constraint": ["attendancemark_report_card_open"],
            "students": {"report_card": sorted([r["an"].pk, r["bao"].pk])},
        },
    )
    with school_scope(a.pk):
        assert [m.status for m in AttendanceMark.objects.all()] == ["absent_excused"]
    response = save(an="absent_unexcused", bao="late", dung="absent_excused")
    assert response.status_code == 200, response.content
    # present in the next period beside that absence: the half-day would no longer count
    response = save(period=2, an="present", bao="present", dung="present")
    assert response.json()["students"] == {"report_card": [r["an"].pk]}


def test_a_term_of_a_live_cards_year_is_not_moved_through_the_api(
    ready, made, revoke, admin_a, call, client_of
):
    pk = [c["id"] for c in made().values()]
    admin = client_of("admin-a@example.com")
    path = f"terms/{ready['hk1'].pk}/"
    moved = {"ends_on": str(TODAY - 11 * DAY)}
    response = call(admin, "patch", path, moved)
    assert (response.status_code, response.json()) == (
        400,
        {"constraint": ["term_report_cards_live"]},
    )
    assert call(admin, "patch", path, {"name": "Học kỳ I"}).status_code == 200
    for card in pk:
        revoke(card)
    assert call(admin, "patch", path, moved).status_code == 200


# --- revoke and re-issue ----------------------------------------------------------------------


def test_a_correction_is_a_new_card_and_the_old_one_stays_readable(
    schools, r, make_books, rate, lock, reviewers, made, card, revoke, call, client_of, board_member
):
    make_books("hk1", "hk2")
    rate("good", "an", terms=("hk1",))
    rate("fail", "an", terms=("hk2",))
    lock("hk1", "hk2")
    exception = {
        "school_class": r["7A"].pk,
        "student": r["an"].pk,
        "level": "pass",
        "reason": "Đã rèn luyện hè",
    }
    post = lambda path, body, who=BOARD: call(client_of(who), "post", path, body)  # noqa: E731
    old = made()["An"]
    before = card(old["id"])["snapshot"]
    response = post("conduct/exceptions/", exception)
    assert (response.status_code, response.json()) == (
        400,
        {"constraint": ["conductexception_report_card_open"]},
    )
    unlock = {"term": r["hk2"].pk, "school_class": r["7A"].pk, "reason": "x"}
    response = post("semester-locks/unlock/", unlock, "boss@example.com")
    assert (response.status_code, response.json()) == (400, {"status": ["report_cards_live"]})

    response = revoke(old["id"])
    assert (response.status_code, response.json()["status"]) == (200, "revoked")
    response = revoke(old["id"])
    assert (response.status_code, response.json()) == (400, {"status": ["wrong_state"]})
    assert post("conduct/exceptions/", exception).status_code == 201

    new = made()["An"]
    assert (new["replaces"], new["status"]) == (old["id"], "signing_subjects")
    assert new["number"] != old["number"]
    year = card(new["id"])["snapshot"]["year"]
    assert (year["conduct"]["level"], year["conduct"]["excepted"]) == ("pass", True)
    assert (year["promotion"]["result"], year["award"]) == ("promoted", None)
    assert "rèn luyện hè" not in json.dumps(card(new["id"])["snapshot"], ensure_ascii=False)
    kept = card(old["id"])
    assert (kept["status"], kept["snapshot"]) == ("revoked", before)
    assert before["year"]["promotion"]["result"] == "pending"
    assert revoke(new["id"]).status_code == 200
    assert post("semester-locks/unlock/", unlock, "boss@example.com").status_code == 200


@pytest.mark.parametrize(
    "reason, code", [(None, "required"), (" ", "required"), ("x" * 501, "too_long")]
)
def test_a_revocation_needs_a_reason(ready, made, revoke, reason, code):
    response = revoke(made()["An"]["id"], reason=reason)
    assert (response.status_code, response.json()) == (400, {"reason": [code]})


# --- reading ----------------------------------------------------------------------------------


def test_reading_a_card_is_logged_and_the_board_reads_the_log(ready, made, card, revoke):
    pk = made()["An"]["id"]
    revoke(pk)
    assert "events" not in card(pk, who=HOMEROOM)
    events = card(pk)["events"]
    assert [(e["kind"], e["by_name"], e["reason"]) for e in events] == [
        ("made", "Board", ""),
        ("revoked", "Board", "Sai ngày sinh"),
        ("viewed", "Alice", ""),
        ("viewed", "Board", ""),
    ]


def test_the_list_says_what_this_member_may_do(ready, made, lock, revoke, call, client_of):
    path = f"report-cards/?school_class={ready['7A'].pk}"
    empty = call(client_of(BOARD), "get", path).json()
    assert (empty["class_name"], empty["locked"], empty["cards"]) == ("7A", True, [])
    cards = made()
    for card in cards.values():
        revoke(card["id"])
    lock("hk2", action="unlock")
    board = call(client_of(BOARD), "get", path).json()
    assert [(c["student_name"], c["status"]) for c in board["cards"]] == [
        ("An", "revoked"),
        ("Bao", "revoked"),
    ]
    assert (empty["can"], board["can"]) == (
        ["make", "revoke", "download_xml"],
        ["revoke", "download_xml"],
    )
    assert board["locked"] is False
    assert call(client_of(HOMEROOM), "get", path).json()["can"] == []


def test_the_board_manages_and_the_classs_homeroom_teacher_only_reads(
    schools, ready, made, make, revoke, homeroom_7b, guardian_of_an, admin_a, call, client_of
):
    pk = made()["An"]["id"]
    listed, one = f"report-cards/?school_class={ready['7A'].pk}", f"report-cards/{pk}/"
    for path in (listed, one):
        for who in (BOARD, HOMEROOM):
            assert call(client_of(who), "get", path).status_code == 200, (who, path)
        for who in (homeroom_7b, "t1@example.com", "admin-a@example.com", guardian_of_an):
            assert call(client_of(who), "get", path).status_code == 403, (who, path)
    for who in (HOMEROOM, homeroom_7b, "t1@example.com", "admin-a@example.com", guardian_of_an):
        assert make(who=who).status_code == 403, who
        assert revoke(pk, who=who).status_code == 403, who
    with school_scope(schools[0].pk):
        # a refused read leaves no event
        assert CardEvent.objects.filter(card=pk, kind="viewed").count() == 2


def test_another_school_finds_no_card(schools, ready, made, admin_b):
    pk = made()["An"]["id"]
    client = sign_in(B, "admin-b@example.com")
    assert client.get(f"/api/setup/report-cards/{pk}/", HTTP_HOST=B).status_code == 404
    listed = f"/api/setup/report-cards/?school_class={ready['7A'].pk}"
    response = client.get(listed, HTTP_HOST=B)
    assert (response.status_code, list(response.json())) == (400, ["school_class"])


def test_the_audit_log_holds_no_snapshot_and_no_free_text(schools, ready, made, revoke, raw_event):
    pk = made()["Bao"]["id"]
    revoke(pk)
    with school_scope(schools[0].pk):
        raw_event(pk, "copy_issued", purpose="Chuyển trường", recipient="THCS Kim Đồng")
        events = AuditEvent.objects.filter(target_table__startswith="report_cards_")
        found = {(e.target_table.removeprefix("report_cards_"), e.action) for e in events}
        details = [e.details for e in events]
    assert found == {
        ("reportcard", "insert"),
        ("reportcard", "update"),
        ("cardevent", "insert"),
    }
    keys = {key for d in details for key in d}
    assert not keys & {"snapshot", "snapshot_sha256", "reason", "purpose", "recipient"}
    assert {"kind", "card_id", "status", "student_id"} <= keys


# --- cost -------------------------------------------------------------------------------------


def test_the_query_counts_do_not_grow_with_the_students(
    schools, r, make_books, rate, lock, board_member, make, revoke, call, client_of
):
    a = schools[0]
    names = ["an", "bao"]
    with school_scope(a.pk):
        for n in range(8):
            r[f"n{n}"] = make_student(a, f"New {n}")
            enroll(a, r[f"n{n}"], r["7A"])
            names.append(f"n{n}")
    make_books("hk1", "hk2")
    rate("good", *names)
    lock("hk1", "hk2")

    def count(request):
        with CaptureQueriesContext(connection) as queries:
            response = request()
        assert response.status_code == 200, response.content
        return len(queries), response.json()

    client = client_of(BOARD)
    path = f"report-cards/?school_class={r['7A'].pk}"
    listing = lambda: call(client, "get", path)  # noqa: E731
    none, _ = count(listing)
    many, body = count(make)
    assert len(body["cards"]) == 10
    assert count(listing)[0] == none
    assert revoke(body["cards"][0]["id"]).status_code == 200
    one, body = count(make)
    assert len(body["cards"]) == 11
    assert one == many
    assert len(SUBJECTS) == 8  # what the counts do grow with
