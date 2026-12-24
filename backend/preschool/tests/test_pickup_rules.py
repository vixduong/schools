"""What the database holds of who collects a child (docs/slices/6-slice-5.md), by direct writes as
the app role."""

from datetime import time

import pytest
from django.core.management import call_command
from django.db import IntegrityError, ProgrammingError, connection
from django.utils import timezone

from accounts.models import Membership, RoleAssignment
from preschool.models import Collector, DayAttendance, DayPermission, HandOver, PickupBar
from schools.models import GuardianLink
from tenancy.rls import school_scope
from testing import owner_role

from .conftest import DAY, TODAY
from .pickup import FATHER, PHONE, present, without_rules_of


@pytest.fixture
def scope(schools):
    return lambda: school_scope(schools[0].pk)


@pytest.fixture
def refused(scope):
    def check(constraint, make):
        with pytest.raises(IntegrityError) as raised, scope():
            make()
        assert raised.value.__cause__.diag.constraint_name == constraint

    return check


def link_of(member, **change):
    GuardianLink.objects.filter(membership=member).update(**change)


# --- who a child is handed to ---------------------------------------------------------------------


def test_a_child_is_handed_to_a_guardian_to_who_is_listed_or_to_who_has_a_permission(
    scope, door, rows
):
    with scope():
        first = rows.hand_over(guardian=door["mother"])
        second = rows.hand_over(collector=rows.collector(), corrects=first)
        rows.hand_over(permission=rows.permission(), corrects=second)
        assert HandOver.objects.count() == 3


def test_a_guardian_collects_only_their_child_while_linked_and_allowed(
    schools, scope, refused, door, rows
):
    for who in ("neighbour", "aunt", "co1"):  # of another child, no longer one, never one
        refused("handover_may_collect", lambda w=who: rows.hand_over(guardian=door[w]))
    with scope():
        link_of(door["father"], may_collect=False)
    refused("handover_may_collect", lambda: rows.hand_over(guardian=door["father"]))
    with scope():
        # Deactivated today: the link's last day is today, the member is no longer one.
        Membership.objects.filter(pk=door["mother"].pk).update(status="inactive")
    refused("handover_may_collect", lambda: rows.hand_over(guardian=door["mother"]))


def test_who_is_on_the_list_of_another_child_or_taken_off_or_not_yet_on_it_does_not_collect(
    scope, refused, door, rows
):
    with scope():
        others = rows.collector(student="cun", added_by=door["neighbour"])
        off = rows.collector(name="Bà Bảy")
        Collector.objects.filter(pk=off.pk).update(ended_on=TODAY, ended_by=door["mother"])
        later = rows.collector(name="Bà Tám", from_on=TODAY + DAY)
    with without_rules_of("collector"), scope():
        ended = {"from_on": TODAY - 9 * DAY, "ended_on": TODAY - DAY, "ended_by": door["mother"]}
        yesterday = rows.collector(name="Bà Chín", **ended)
    for person in (others, off, later, yesterday):
        refused("handover_may_collect", lambda p=person: rows.hand_over(collector=p))


def test_a_permission_is_of_that_day_and_child_and_not_withdrawn(scope, refused, door, rows):
    with scope():
        tomorrow = rows.permission(on=TODAY + DAY)
        others = rows.permission(student="cun", given_by=door["neighbour"])
        withdrawn = rows.permission(name="Chú Năm")
        DayPermission.objects.filter(pk=withdrawn.pk).update(withdrawn_at=timezone.now())
    with without_rules_of("daypermission"), scope():
        yesterday = rows.permission(on=TODAY - DAY)
    for permission in (tomorrow, others, withdrawn, yesterday):
        refused("handover_may_collect", lambda p=permission: rows.hand_over(permission=p))


@pytest.mark.parametrize("change", ["link ended", "may not collect", "barred", "deactivated"])
def test_a_permission_counts_while_its_giver_may_collect(scope, refused, door, rows, change):
    with scope():
        permission = rows.permission()
        if change == "link ended":
            link_of(door["mother"], valid_to=TODAY - DAY)
        elif change == "may not collect":
            link_of(door["mother"], may_collect=False)
        elif change == "barred":
            rows.bar(guardian=door["mother"])
        else:
            Membership.objects.filter(pk=door["mother"].pk).update(status="inactive")
    refused("handover_may_collect", lambda: rows.hand_over(permission=permission))


def test_a_barred_guardian_and_who_they_listed_do_not_collect_while_the_bar_is_in_force(
    schools, scope, refused, door, rows
):
    with scope():
        listed = rows.collector(added_by=door["father"])
        bar = rows.bar(guardian=door["father"])
        rows.bar(who="Người lạ", guardian=None)  # in words: shown, held against nobody
    refused("handover_may_collect", lambda: rows.hand_over(guardian=door["father"]))
    refused("handover_may_collect", lambda: rows.hand_over(collector=listed))
    with scope():
        PickupBar.objects.filter(pk=bar.pk).update(ended_on=TODAY)
        rows.bar(guardian=door["father"], from_on=TODAY + DAY)  # not yet
        GuardianLink.objects.create(
            school=schools[0],
            membership=door["father"],
            student=door["gau"],
            relation="other",
            valid_from=TODAY,
        )
        rows.bar(guardian=door["father"], student="gau")  # another child's
        rows.hand_over(collector=listed)


def test_who_was_listed_still_collects_when_the_link_of_who_listed_them_has_ended(
    scope, door, rows
):
    with scope():
        listed = rows.collector()
        link_of(door["mother"], valid_to=TODAY - DAY)
        rows.hand_over(collector=listed)


def test_who_a_guardian_listed_who_may_not_collect_stays_refused_when_the_link_ends(
    scope, refused, door, rows
):
    with scope():
        listed = rows.collector(added_by=door["father"])
        link_of(door["father"], may_collect=False, valid_to=TODAY - DAY)
    refused("handover_may_collect", lambda: rows.hand_over(collector=listed))


@pytest.mark.parametrize("by", ["mother", "co1"])
@pytest.mark.parametrize("how", ["a bar", "the link", "a link that ended"])
def test_a_barred_guardian_does_not_collect_when_somebody_else_names_them(
    scope, refused, door, rows, how, by
):
    """By the phone of their account, whatever the name."""
    named = {"name": "Chú Ba", "phone": FATHER}
    with without_rules_of("collector"), scope():  # a teacher's row of yesterday
        listed = rows.collector(added_by=door[by], **named)
    with scope():
        permission = rows.permission(**named)
        if how == "a bar":
            rows.bar(guardian=door["father"])
        else:
            ended = {"valid_to": TODAY - DAY} if how == "a link that ended" else {}
            link_of(door["father"], may_collect=False, **ended)
    for person in ({"collector": listed}, {"permission": permission}):
        refused("handover_may_collect", lambda who=person: rows.hand_over(**who))
    with scope():
        PickupBar.objects.update(ended_on=TODAY)
        link_of(door["father"], may_collect=True)
        rows.hand_over(collector=listed)


def test_only_a_child_marked_present_today_is_handed_over(schools, scope, refused, door, rows):
    refused(
        "handover_child_is_present",
        lambda: rows.hand_over(student="cun", guardian=door["neighbour"]),
    )
    with scope():
        GuardianLink.objects.create(
            school=schools[0],
            membership=door["father"],
            student=door["ech"],
            relation="father",
            valid_from=TODAY - DAY,
        )
        present(schools[0], door, "bong", on=TODAY - DAY)
    # No mark at all; and only today, however present the child was.
    refused(
        "handover_child_is_present", lambda: rows.hand_over(student="ech", guardian=door["father"])
    )
    for on in (TODAY - DAY, TODAY + DAY):
        refused("handover_is_today", lambda o=on: rows.hand_over(guardian=door["mother"], on=o))


def test_a_hand_over_names_one_person_and_happens_once_a_day(scope, refused, door, rows):
    with scope():
        listed, permission = rows.collector(), rows.permission()
    refused("handover_names_one", lambda: rows.hand_over())
    refused("handover_names_one", lambda: rows.hand_over(collector=listed, permission=permission))
    refused(
        "handover_names_one", lambda: rows.hand_over(collector=listed, guardian=door["neighbour"])
    )
    with scope():
        first = rows.hand_over(permission=permission)
    refused("handover_once_per_child_day", lambda: rows.hand_over(guardian=door["mother"]))
    with scope():
        second = rows.hand_over(collector=listed, corrects=first)
    refused(
        "handover_corrected_once", lambda: rows.hand_over(guardian=door["mother"], corrects=first)
    )
    refused(
        "handover_permission_once",
        lambda: rows.hand_over(permission=permission, corrects=second),
    )


def test_a_correction_is_of_the_same_child_and_day_and_holds_to_the_same_rules(
    scope, refused, door, rows
):
    with without_rules_of("handover"), scope():
        yesterday = rows.hand_over(guardian=door["mother"], on=TODAY - DAY)
        gau = rows.hand_over(student="gau", guardian=door["mother"])
    for wrong in (yesterday, gau):
        refused(
            "handover_corrects_the_days",
            lambda w=wrong: rows.hand_over(guardian=door["mother"], corrects=w),
        )
    with scope():
        first = rows.hand_over(guardian=door["mother"])
    refused(
        "handover_may_collect", lambda: rows.hand_over(guardian=door["neighbour"], corrects=first)
    )


def test_a_hand_over_is_taken_back_once_and_a_real_one_asks_what_a_first_one_does(
    scope, refused, door, rows
):
    mother = door["mother"]
    with scope():
        permission = rows.permission()
        first = rows.hand_over(permission=permission)
    takes_back = {"was_handed_over": False}
    refused("handover_takes_one_back", lambda: rows.hand_over(**takes_back))
    refused(
        "handover_names_one", lambda: rows.hand_over(guardian=mother, corrects=first, **takes_back)
    )
    with scope():
        back = rows.hand_over(corrects=first, **takes_back)
    refused("handover_takes_one_back", lambda: rows.hand_over(corrects=back, **takes_back))
    refused("handover_corrected_once", lambda: rows.hand_over(corrects=first, **takes_back))
    refused("handover_once_per_child_day", lambda: rows.hand_over(guardian=mother))
    refused(
        "handover_may_collect", lambda: rows.hand_over(guardian=door["neighbour"], corrects=back)
    )
    with scope():  # the permission was not used after all
        real = rows.hand_over(permission=permission, corrects=back)
    refused(
        "handover_permission_once", lambda: rows.hand_over(permission=permission, corrects=real)
    )


def test_a_hand_over_is_taken_back_today_also_of_a_child_marked_absent_since(
    scope, refused, door, rows
):
    with without_rules_of("handover"), scope():
        yesterday = rows.hand_over(guardian=door["mother"], on=TODAY - DAY)
    refused(
        "handover_is_today",
        lambda: rows.hand_over(was_handed_over=False, corrects=yesterday, on=TODAY - DAY),
    )
    with scope():
        first = rows.hand_over(guardian=door["mother"])
        DayAttendance.objects.filter(student=door["bong"], on=TODAY).update(status="absent_excused")
        back = rows.hand_over(was_handed_over=False, corrects=first)
    refused(
        "handover_child_is_present", lambda: rows.hand_over(guardian=door["mother"], corrects=back)
    )


def test_a_permission_is_withdrawn_when_its_hand_over_was_taken_back(scope, refused, door, rows):
    with scope():
        permission = rows.permission()
        first = rows.hand_over(permission=permission)
        found = DayPermission.objects.filter(pk=permission.pk)
    refused("daypermission_not_used", lambda: found.update(withdrawn_at=timezone.now()))
    with scope():
        back = rows.hand_over(was_handed_over=False, corrects=first)
        found.update(withdrawn_at=timezone.now())
    refused("handover_may_collect", lambda: rows.hand_over(permission=permission, corrects=back))


def test_the_time_is_the_schools_clock_whatever_is_sent(scope, door, rows):
    with scope():
        with connection.cursor() as cursor:
            cursor.execute("SELECT set_config('TimeZone', 'Etc/GMT+12', true)")
        row = rows.hand_over(guardian=door["mother"], time=time(3, 33, 33))
        row.refresh_from_db()
        with connection.cursor() as cursor:
            cursor.execute("SELECT (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::time(0)")
            assert row.time == cursor.fetchone()[0]


# --- the list, the bars and the permissions -------------------------------------------------------


def test_who_puts_somebody_on_the_list(schools, scope, refused, door, rows):
    with scope():
        rows.collector(added_by=door["father"])
        # A teacher of the class, on a Guardian's word: nobody gets on the list at the door.
        rows.collector(added_by=door["co2"], name="Bà Bảy", from_on=TODAY + DAY)
    refused("collector_by_the_school_from_tomorrow", lambda: rows.collector(added_by=door["co1"]))
    refused("collector_from_today", lambda: rows.collector(from_on=TODAY - DAY))
    with scope():
        RoleAssignment.objects.filter(membership=door["co2"]).update(valid_to=TODAY - DAY)
        rows.bar(guardian=door["father"])
    for who in ("aunt", "neighbour", "father", "co2", "co3"):
        refused(
            "collector_adder_may",
            lambda w=who: rows.collector(added_by=door[w], from_on=TODAY + DAY, name="Bà Chín"),
        )
    refused(
        "collector_preschool_child",
        lambda: rows.collector(student="ech", added_by=door["co1"], from_on=TODAY + DAY),
    )


def test_the_list_is_only_added_to_and_ended_once(scope, refused, door, rows):
    with scope():
        found = Collector.objects.filter(pk=rows.collector().pk)
    refused("collector_once_on_the_list", lambda: rows.collector())
    refused("collector_once_on_the_list", lambda: rows.collector(name="Bà Sau", phone=PHONE))
    refused("collector_ended_by_whom", lambda: found.update(ended_on=TODAY))
    refused(
        "collector_ended_once",
        lambda: rows.collector(name="Bà Bảy", ended_on=TODAY, ended_by=door["mother"]),
    )
    with scope():  # whatever day is sent, it is today
        found.update(ended_on=TODAY + 9 * DAY, ended_by=door["father"])
        assert found.get().ended_on == TODAY
        rows.collector()  # and back on the list, by a new row
    refused("collector_ended_once", lambda: found.update(ended_on=None, ended_by=None))
    for change in ({"phone": "0911111111"}, {"name": "Ai đó"}, {"from_on": TODAY}):
        with pytest.raises(ProgrammingError, match="permission denied"), scope():
            found.update(**change)


def test_words_are_not_blank_and_phones_are_numbers(refused, rows):
    refused("collector_words_not_blank", lambda: rows.collector(name="  "))
    refused("collector_words_not_blank", lambda: rows.collector(relation=""))
    refused("collector_phone_is_normalized", lambda: rows.collector(phone="hỏi mẹ"))
    refused("daypermission_name_not_blank", lambda: rows.permission(name=" "))
    refused("daypermission_phone_is_normalized", lambda: rows.permission(phone=""))
    refused("pickupbar_who_not_blank", lambda: rows.bar(who=" "))


def test_a_bar_names_a_guardian_of_the_child_and_ends_once(scope, refused, door, rows):
    refused("pickupbar_guardian_is_linked", lambda: rows.bar(guardian=door["neighbour"]))
    refused("pickupbar_preschool_child", lambda: rows.bar(student="an"))
    with scope():
        found = PickupBar.objects.filter(pk=rows.bar(guardian=door["father"]).pk)
        found.update(ended_on=TODAY - 9 * DAY)
        assert found.get().ended_on == TODAY
        rows.bar(guardian=door["aunt"])  # whose link has ended
    refused("pickupbar_ended_once", lambda: found.update(ended_on=None))
    with pytest.raises(ProgrammingError, match="permission denied"), scope():
        found.update(guardian=None)


def test_a_guardian_who_may_collect_gives_a_permission_for_at_most_14_days_ahead(
    scope, refused, door, rows
):
    with scope():
        rows.permission()
        rows.permission(on=TODAY + 14 * DAY)
    refused("daypermission_within_14_days", lambda: rows.permission(on=TODAY + 15 * DAY))
    refused("daypermission_within_14_days", lambda: rows.permission(on=TODAY - DAY))
    refused("daypermission_not_given_twice", lambda: rows.permission())
    refused("daypermission_not_given_twice", lambda: rows.permission(name="Tư", phone=PHONE))
    with scope():
        rows.bar(guardian=door["father"])
    for who in ("aunt", "neighbour", "father", "co1"):
        refused(
            "daypermission_giver_may",
            lambda w=who: rows.permission(given_by=door[w], name="Chú Năm"),
        )


def test_a_permission_is_withdrawn_once_and_not_after_its_use(scope, refused, door, rows):
    now = timezone.now()
    with scope():
        open_, used = (
            DayPermission.objects.filter(pk=rows.permission(name=name).pk)
            for name in ("Chú Tư", "Chú Năm")
        )
        rows.hand_over(permission=used.get())
        open_.update(withdrawn_at=now)
    refused("daypermission_not_used", lambda: used.update(withdrawn_at=now))
    refused("daypermission_withdrawn_once", lambda: open_.update(withdrawn_at=None))
    refused("daypermission_withdrawn_once", lambda: rows.permission(withdrawn_at=now))
    with pytest.raises(ProgrammingError, match="permission denied"), scope():
        open_.update(phone=PHONE)


def test_a_hand_over_is_never_changed_or_deleted(scope, door, rows):
    with scope():
        found = HandOver.objects.filter(pk=rows.hand_over(guardian=door["mother"]).pk)
        rows.collector(), rows.permission(), rows.bar()
    with pytest.raises(ProgrammingError, match="permission denied"), scope():
        found.update(guardian=door["father"])
    for model in (HandOver, Collector, DayPermission, PickupBar):
        with pytest.raises(ProgrammingError, match="permission denied"), scope():
            model.objects.all().delete()


def test_going_back_stops_before_a_rule_is_undone_or_a_hand_over_dropped(
    scope, refused, door, rows
):
    with scope():
        kept = rows.hand_over(guardian=door["mother"])
        listed = rows.collector(name="Chú Ba", phone=FATHER)
        rows.bar(guardian=door["father"])
    with owner_role(), pytest.raises(IntegrityError, match="grade_number_in_1_to_12"):
        call_command("migrate", "schools", "0018", verbosity=0)
    try:
        refused("handover_may_collect", lambda: rows.hand_over(collector=listed, corrects=kept))
    finally:
        with owner_role():
            call_command("migrate", verbosity=0)
    with scope():
        assert HandOver.objects.filter(pk=kept.pk).exists()
        assert DayAttendance.objects.exists()
