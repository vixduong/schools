"""The database's rules of a report card (docs/slices/1b-slice-6.md, Part A), each tried by a direct
write as the app role."""

import pytest
from django.db import DatabaseError, IntegrityError, ProgrammingError, connection, transaction

from grades.tests.conftest import DAY, TODAY, behind
from report_cards.models import CardEvent, ReportCard
from tenancy.rls import school_scope
from testing import owner_role

SIGNING = ("signing_subjects", "signing_homeroom", "signing_principal", "signing_school")
STATUSES = (*SIGNING, "issued", "revoked")


@pytest.fixture
def live(schools, ready, raw_card):
    """An's card, straight in the database: its id."""
    with school_scope(schools[0].pk):
        return raw_card("an").pk


def status_of(school, pk):
    with school_scope(school.pk):
        return ReportCard.objects.get(pk=pk).status


# --- making -----------------------------------------------------------------------------------


def test_a_card_waits_for_the_lock_of_the_years_last_term(
    schools, r, make_books, lock, raw_card, refused
):
    make_books("hk1", "hk2")
    refused("reportcard_semesters_locked", schools[0], raw_card)
    lock("hk1")
    refused("reportcard_semesters_locked", schools[0], raw_card)
    lock("hk2")
    with school_scope(schools[0].pk):
        assert raw_card().status == "signing_subjects"


@pytest.mark.parametrize("student", ["binh", "dung"])
def test_a_card_is_of_a_student_in_the_class_at_the_end(schools, ready, raw_card, refused, student):
    refused("reportcard_student_in_class", schools[0], lambda: raw_card(student))


@pytest.mark.parametrize("status", STATUSES[1:])
def test_a_card_starts_at_the_first_signature(schools, ready, raw_card, refused, status):
    refused("reportcard_starts_signing", schools[0], lambda: raw_card(status=status))


def test_a_student_has_one_card_of_a_year_that_is_not_revoked(schools, live, raw_card, refused):
    refused("reportcard_one_live_per_student_year", schools[0], raw_card)


def test_a_new_card_names_the_revoked_one_it_replaces(schools, live, raw_card, raw_event, refused):
    a = schools[0]
    refused("reportcard_replaces_revoked", a, lambda: raw_card("bao", replaces_id=live))
    with school_scope(a.pk):
        raw_event(live, "revoked", reason="x")
    refused("reportcard_replaces_revoked", a, raw_card)
    refused("reportcard_replaces_revoked", a, lambda: raw_card("bao", replaces_id=live))
    with school_scope(a.pk):
        second = raw_card(replaces_id=live).pk
        raw_event(second, "revoked", reason="x")
    refused("reportcard_replaces_revoked", a, lambda: raw_card(replaces_id=live))
    with school_scope(a.pk):
        assert raw_card(replaces_id=second).replaces_id == second


# --- what changes afterwards ------------------------------------------------------------------


@pytest.mark.parametrize("status", STATUSES)
def test_the_status_moves_only_with_an_event(schools, live, refused, status):
    change = lambda: ReportCard.objects.filter(pk=live).update(status=status)  # noqa: E731
    refused("reportcard_lifecycle", schools[0], change)
    assert status_of(schools[0], live) == "signing_subjects"


@pytest.mark.parametrize("start", STATUSES[:-1])
def test_a_card_is_revoked_from_every_status_once_and_for_good(
    schools, live, raw_event, refused, start
):
    a = schools[0]
    with owner_role(), school_scope(a.pk), connection.cursor() as cursor:
        # no signature exists yet to bring a card to the later statuses
        cursor.execute("ALTER TABLE report_cards_reportcard DISABLE TRIGGER USER")
        cursor.execute("UPDATE report_cards_reportcard SET status = %s", [start])
        cursor.execute("ALTER TABLE report_cards_reportcard ENABLE TRIGGER USER")
    with school_scope(a.pk):
        raw_event(live, "revoked", reason="x")
    assert status_of(a, live) == "revoked"
    refused("cardevent_once_per_card", a, lambda: raw_event(live, "revoked", reason="x"))
    for status in STATUSES:
        change = lambda to=status: ReportCard.objects.filter(pk=live).update(status=to)  # noqa: E731
        refused("reportcard_lifecycle", a, change)


def test_nothing_but_the_status_of_a_card_changes(schools, live, refused):
    changes = {
        "snapshot": {"x": "changed"},
        "snapshot_sha256": "1" * 64,
        "number": "00000000-0000-4000-8000-000000000000",
    }
    for column, value in changes.items():
        change = lambda c=column, v=value: ReportCard.objects.filter(pk=live).update(**{c: v})  # noqa: E731
        with pytest.raises(ProgrammingError, match="permission denied"):
            with school_scope(schools[0].pk):
                change()
        with owner_role():
            refused("reportcard_frozen", schools[0], change)


def test_cards_and_events_are_never_deleted_and_events_never_change(schools, live):
    for write in (
        lambda: ReportCard.objects.filter(pk=live)._raw_delete("default"),
        lambda: CardEvent.objects.filter(card=live)._raw_delete("default"),
        lambda: CardEvent.objects.filter(card=live).update(kind="viewed"),
    ):
        with pytest.raises(ProgrammingError, match="permission denied"):
            with school_scope(schools[0].pk):
                write()


def test_the_log_says_who_made_a_card_and_takes_no_false_event(
    schools, r, live, raw_event, refused
):
    a = schools[0]
    with school_scope(a.pk):
        (event,) = CardEvent.objects.filter(card=live)
        assert (event.kind, event.by_id) == ("made", r["t1"].pk)
    for constraint, kind, fields in (
        ("cardevent_once_per_card", "made", {}),
        ("cardevent_card_is_issued", "issued", {}),
        ("cardevent_reason_when_needed", "revoked", {"reason": " "}),
        ("cardevent_reason_when_needed", "viewed", {"reason": "x"}),
        ("cardevent_copy_says_why_and_to_whom", "copy_issued", {"purpose": "x"}),
        ("cardevent_copy_says_why_and_to_whom", "viewed", {"recipient": "x"}),
        ("cardevent_kind_is_known", "printed", {}),
    ):
        refused(constraint, a, lambda k=kind, f=fields: raw_event(live, k, **f))


# --- what a live card holds -------------------------------------------------------------------


def test_the_semesters_of_a_live_card_stay_locked(schools, live, lock, raw_event, refused):
    a = schools[0]
    with pytest.raises(Exception, match="report card") as raised:
        lock("hk2", action="unlock")
    assert raised.value.__cause__.diag.constraint_name == "semesterlockstep_report_cards_open"
    with school_scope(a.pk):
        raw_event(live, "revoked", reason="x")
    lock("hk2", "hk1", action="unlock")


def test_a_moved_students_card_holds_the_first_semester_of_the_class_they_left(
    schools, r, make_books, lock, move, raw_card, raw_event, refused
):
    a = schools[0]
    make_books("hk1", "hk2")
    move("an", TODAY - 2 * DAY)
    make_books("hk1", "hk2", klass="7B")
    lock("hk1", "hk2", klass="7B")
    card = lambda: raw_card("an", klass="7B")  # noqa: E731
    refused("reportcard_semesters_locked", a, card)  # 7A's HK I can still change
    lock("hk1", "hk2")
    with school_scope(a.pk):
        pk = card().pk
    lock("hk2", action="unlock")  # nothing on the card comes from 7A's HK II
    with pytest.raises(Exception, match="report card"):
        lock("hk1", action="unlock")
    with school_scope(a.pk):
        raw_event(pk, "revoked", reason="x")
    lock("hk1", action="unlock")


def test_a_live_card_takes_no_new_conduct_exception(
    schools, r, make_books, rate, lock, raw_card, raw_event, raw_exception, refused
):
    a = schools[0]
    make_books("hk1", "hk2")
    rate("fail", "an", "bao")
    lock("hk1", "hk2")
    with school_scope(a.pk):
        pk = raw_card("an").pk
        raw_exception("bao")  # his year holds no card
    insert = lambda: raw_exception("an")  # noqa: E731
    refused("conductexception_report_card_open", a, insert)
    with school_scope(a.pk):
        raw_event(pk, "revoked", reason="x")
        insert()


# --- two writers ------------------------------------------------------------------------------

INSERT_CARD = """
INSERT INTO report_cards_reportcard (number, school_id, school_year_id, school_class_id,
    student_id, made_by_id, snapshot, snapshot_sha256, status)
VALUES (gen_random_uuid(), %s, %s, %s, %s, %s, '{}', repeat('0', 64), 'signing_subjects')
"""
UNLOCK = """
INSERT INTO grades_semesterlockstep (school_id, school_year_id, term_id, school_class_id, by_id,
    action, reason) VALUES (%s, %s, %s, %s, %s, 'unlock', 'x')
"""


@pytest.fixture
def card_ids(schools, r):
    return [schools[0].pk, *(r[key].pk for key in ("year", "7A", "an", "t1"))]


def test_two_makes_at_once_give_one_card(schools, ready, make, card_ids, app_conn, lock_wait):
    response = behind(app_conn, lock_wait, schools[0], INSERT_CARD, card_ids, make)
    assert response.status_code == 200, response.content
    assert [c["student_name"] for c in response.json()["cards"]] == ["An", "Bao"]
    with school_scope(schools[0].pk):
        assert ReportCard.objects.filter(student=ready["an"]).count() == 1


def test_a_make_that_waited_behind_an_unlock_is_refused(schools, ready, make, app_conn, lock_wait):
    ids = [schools[0].pk, *(ready[key].pk for key in ("year", "hk2", "7A", "t1"))]
    response = behind(app_conn, lock_wait, schools[0], UNLOCK, ids, make)
    assert (response.status_code, response.json()) == (400, {"status": ["semester_open"]})


def test_an_unlock_that_waited_behind_a_card_is_refused(
    schools, ready, reviewers, card_ids, call, client_of, app_conn, lock_wait
):
    client = client_of("boss@example.com")
    body = {"term": ready["hk2"].pk, "school_class": ready["7A"].pk, "reason": "x"}
    unlock = lambda: call(client, "post", "semester-locks/unlock/", body)  # noqa: E731
    response = behind(app_conn, lock_wait, schools[0], INSERT_CARD, card_ids, unlock)
    assert (response.status_code, response.json()) == (400, {"status": ["report_cards_live"]})


def test_an_unlock_step_waits_for_a_card_in_progress(
    schools, ready, lock, card_ids, app_conn, lock_wait
):
    def unlock():
        with pytest.raises(IntegrityError) as raised:
            lock("hk2", action="unlock")
        return raised.value.__cause__.diag.constraint_name

    found = behind(app_conn, lock_wait, schools[0], INSERT_CARD, card_ids, unlock)
    assert found == "semesterlockstep_report_cards_open"


def test_an_exception_that_waited_behind_a_card_is_refused(
    schools, r, make_books, rate, lock, raw_exception, card_ids, app_conn, lock_wait, refused
):
    make_books("hk1", "hk2")
    rate("fail", "an")
    lock("hk1", "hk2")
    insert = lambda: refused(  # noqa: E731
        "conductexception_report_card_open", schools[0], lambda: raw_exception("an")
    )
    behind(app_conn, lock_wait, schools[0], INSERT_CARD, card_ids, insert)


def test_another_school_sees_no_card_and_makes_none_here(schools, live, raw_card):
    with school_scope(schools[1].pk):
        assert not ReportCard.objects.exists()
        assert not CardEvent.objects.exists()
        with pytest.raises(DatabaseError), transaction.atomic():
            raw_card("bao")
