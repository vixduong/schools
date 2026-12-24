"""Transfer of a report card (docs/slices/1b-slice-8.md, Part A): no package without a consent in
force of a Guardian linked today or of the student from 18, withdrawing against issuing, and
School B, which has the file and nothing else of School A."""

import hashlib
import io
import threading
import zipfile

import pytest
from django.core.files.storage import FileSystemStorage
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import IntegrityError, connection, connections
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from accounts.models import Account, Membership
from audit.models import AuditEvent
from grades.models import TransferIn
from grades.tests.conftest import behind, teach
from report_cards import transfer_views
from report_cards.models import CardEvent, CardFile, TransferConsent, TransferPackage
from report_cards.tests.conftest import BOARD, DAY, HOMEROOM, TODAY
from report_cards.tests.test_card_files import build, pdfs  # noqa: F401
from schools.models import (
    Enrollment,
    GuardianLink,
    SchoolYear,
    Student,
    StudentStatusEvent,
    SubjectLoad,
    Term,
)
from schools.tests.factories import (
    make_class,
    make_membership,
    make_student,
    make_subject,
    make_year,
)
from tenancy.rls import school_scope
from testing import A, B, enroll, make_account, member, sign_in

MOTHER, STUDENT = "0912000009", "an@example.com"  # `guardian_of_an`, `grown_up`
TO = "THCS Kim Đồng"
WITHDRAW = "UPDATE report_cards_transferconsent SET withdrawn_at = now() WHERE id = %s"
REVOKE = """
    INSERT INTO report_cards_cardevent (school_id, card_id, kind, by_id, reason, purpose, recipient)
    VALUES (%s, %s, 'revoked', %s, 'Sai tên', '', '')
"""


def eighteen_years_before(day):
    """The birthday of who turns 18 on `day`."""
    try:
        return day.replace(year=day.year - 18)
    except ValueError:  # 29 February
        return day.replace(year=day.year - 18, day=28)


@pytest.fixture
def consents(r, client_of):
    """`consents(who, "post", {"to_school": ...})`: under the child's `transfer-consents/`."""

    def ask(who=MOTHER, method="get", body=None, student="an", path=""):
        return getattr(client_of(who), method)(
            f"/api/portal/children/{r[student].pk}/transfer-consents/{path}",
            body,
            content_type="application/json",
            HTTP_HOST=A,
        )

    return ask


@pytest.fixture
def give(consents):
    """`give()`: the id of a consent for An, by the mother unless said."""

    def post(who=MOTHER, to_school=TO, student="an"):
        response = consents(who, "post", {"to_school": to_school}, student)
        assert response.status_code == 201, response.content
        return response.json()["id"]

    return post


@pytest.fixture
def withdraw(consents):
    return lambda pk, who=MOTHER, student="an": consents(
        who, "post", {}, student, f"{pk}/withdraw/"
    )


@pytest.fixture
def cards(issued, pdfs, build, guardian_of_an):  # noqa: F811
    """`issued` with the files built, and An's mother."""
    assert build()["failed"] == 0
    return issued


@pytest.fixture
def pack(call, client_of):
    """`pack(card, consent)`: POST a package as the board (the response)."""

    def post(card, consent, who=BOARD):
        body = {"card": card, "consent": consent}
        return call(client_of(who), "post", "transfer-packages/", body)

    return post


@pytest.fixture
def fetch(call, client_of):
    return lambda pk, who=BOARD: call(client_of(who), "get", f"transfer-packages/{pk}/file/")


@pytest.fixture
def asked(call, client_of):
    """`asked()`: the consents in force, as the board reads them."""

    def read(who=BOARD):
        response = call(client_of(who), "get", "transfer-consents/")
        assert response.status_code == 200, response.content
        return response.json()

    return read


@pytest.fixture
def left(schools, files_root):
    """`left()`: (packages, stored ZIPs, `copy_issued` events) of School A."""

    def count():
        with school_scope(schools[0].pk):
            rows = TransferPackage.objects.count()
            events = CardEvent.objects.filter(kind="copy_issued").count()
        return rows, len(list(files_root.rglob("*.zip"))), events

    return count


@pytest.fixture
def guardian(schools, r):
    """`guardian("an", "0912000010", valid_to=...)`: another Guardian's phone."""

    def make(student, phone, **period):
        account = make_account(None, phone, "Người giám hộ khác")
        with school_scope(schools[0].pk):
            GuardianLink.objects.create(
                school=schools[0],
                membership=make_membership(schools[0], account),
                student=r[student],
                relation="father",
                valid_from=TODAY - 30 * DAY,
                **period,
            )
        return phone

    return make


@pytest.fixture
def grown_up(schools, r):
    """`grown_up(TODAY)`: An signs in, and turns 18 that day."""

    def make(birthday):
        account = make_account(STUDENT, display_name="An")
        with school_scope(schools[0].pk):
            membership = make_membership(schools[0], account)
            Student.objects.filter(pk=r["an"].pk).update(
                membership=membership, date_of_birth=eighteen_years_before(birthday)
            )
        return membership

    return make


@pytest.fixture
def unlink(schools, r):
    """`unlink()`: An's Guardians, up to yesterday."""

    def end():
        with school_scope(schools[0].pk):
            GuardianLink.objects.filter(student=r["an"]).update(valid_to=TODAY - DAY)

    return end


@pytest.fixture
def raw_consent(schools, r):
    """`raw_consent(membership)`: straight in the database (call inside a `school_scope`)."""

    def insert(by, student="an", given_as="guardian", **fields):
        return TransferConsent.objects.create(
            school=schools[0],
            student=r[student],
            given_by=by,
            given_as=given_as,
            **{"to_school": TO, **fields},
        )

    return insert


@pytest.fixture
def raw_package(schools, r):
    def insert(card, consent):
        return TransferPackage.objects.create(
            school=schools[0],
            card_id=card,
            consent_id=consent,
            file="x.zip",
            sha256="0" * 64,
            issued_by=r["t1"],
        )

    return insert


@pytest.fixture
def mother(schools, guardian_of_an):
    with school_scope(schools[0].pk):
        return Membership.objects.get(account__phone=MOTHER)


# --- a consented package ----------------------------------------------------------------------


def test_a_consent_a_package_and_its_download(
    schools, r, cards, give, pack, fetch, asked, call, client_of, left, files_root
):
    consent = give()
    (shown,) = asked()
    assert {key: shown[key] for key in ("id", "student", "student_name", "to_school")} == {
        "id": consent,
        "student": r["an"].pk,
        "student_name": "An",
        "to_school": TO,
    }
    assert (shown["given_as"], shown["given_by_name"]) == ("guardian", "Mẹ của An")
    card = {
        "id": cards["An"],
        "school_year": r["year"].name,
        "class_name": "7A",
        "has_files": True,
        "package": None,
    }
    assert shown["cards"] == [card]

    response = pack(cards["An"], consent)
    assert response.status_code == 201, response.content
    package = response.json()["id"]
    assert asked()[0]["cards"] == [{**card, "package": package}]
    assert left() == (1, 1, 1)

    response = fetch(package)
    assert response.status_code == 200
    content = b"".join(response.streaming_content)
    with school_scope(schools[0].pk):
        record = TransferPackage.objects.select_related("card").get(pk=package)
        files = {f.kind: f.file.name for f in CardFile.objects.filter(card=cards["An"])}
    number = record.card.number
    assert record.file.name.startswith(f"{schools[0].pk}/transfer-packages/")
    assert str(number) not in record.file.name and record.sha256 == (
        hashlib.sha256(content).hexdigest()
    )
    archive = zipfile.ZipFile(io.BytesIO(content))
    assert {name: archive.read(name) for name in archive.namelist()} == {
        f"{number}.{kind}": (files_root / files[kind]).read_bytes() for kind in ("xml", "pdf")
    }
    assert response["Content-Type"] == "application/zip"
    assert response["Content-Disposition"] == f'attachment; filename="{number}.zip"'
    assert response["X-Content-Type-Options"] == "nosniff"
    assert response["Content-Security-Policy"] == "sandbox"
    assert response["Cache-Control"] == "no-store"

    fetch(package)
    events = call(client_of(BOARD), "get", f"report-cards/{cards['An']}/").json()["events"]
    said = [
        (e["kind"], e["purpose"], e["recipient"], e["file_kind"], e["by_name"])
        for e in events
        if e["kind"] in ("copy_issued", "downloaded")
    ]
    downloaded = ("downloaded", "", "", "zip", "Board")
    assert said == [("copy_issued", "chuyển trường", TO, "", "Board"), downloaded, downloaded]


def test_a_card_without_both_files_is_not_packed(schools, issued, guardian_of_an, give, pack, left):
    consent = give()
    with school_scope(schools[0].pk):
        CardFile.objects.create(
            school=schools[0], card_id=issued["An"], kind="pdf", file="x", sha256="0" * 64
        )
    response = pack(issued["An"], consent)
    assert (response.status_code, response.json()) == (400, {"card": ["no_files"]})
    assert left() == (0, 0, 0)


# --- no package without a consent in force ----------------------------------------------------


def test_no_package_without_a_consent(cards, pack, asked, left):
    assert asked() == []
    assert pack(cards["An"], 0).status_code == 400
    assert pack(cards["An"], None).status_code == 400
    assert left() == (0, 0, 0)


def test_a_withdrawn_consent_gives_no_package_and_no_further_download(
    schools, cards, give, pack, fetch, withdraw, asked, consents, refused, raw_package, left
):
    consent = give()
    package = pack(cards["An"], consent).json()["id"]
    response = withdraw(consent)
    assert response.status_code == 200, response.content
    assert response.json()["withdrawn_at"] and not response.json()["in_force"]
    assert consents().json() == [response.json()]
    assert withdraw(consent).json() == response.json()  # once: the first time stays
    assert asked() == []
    again = pack(cards["An"], consent)
    assert (again.status_code, again.json()) == (400, {"consent": ["not_in_force"]})
    refused("transferpackage_consented", schools[0], lambda: raw_package(cards["An"], consent))
    assert fetch(package).status_code == 404
    assert left() == (1, 1, 1)


def test_another_students_consent_is_not_enough(
    schools, cards, give, pack, refused, raw_package, left
):
    consent = give()
    response = pack(cards["Bao"], consent)
    assert (response.status_code, response.json()) == (400, {"card": ["other_student"]})
    refused("transferpackage_consented", schools[0], lambda: raw_package(cards["Bao"], consent))
    assert left() == (0, 0, 0)


def test_a_card_not_issued_yet_is_not_packed(
    schools, ready, made, guardian_of_an, files_root, give, asked, pack, refused, raw_package, left
):
    card, consent = made()["An"]["id"], give()
    assert asked()[0]["cards"] == []
    response = pack(card, consent)
    assert (response.status_code, response.json()) == (400, {"card": ["not_issued"]})
    refused("transferpackage_consented", schools[0], lambda: raw_package(card, consent))
    assert left() == (0, 0, 0)


def test_a_revoked_card_is_neither_packed_nor_downloaded_again(
    schools, cards, give, pack, fetch, revoke, asked, refused, raw_package, left
):
    consent = give()
    package = pack(cards["An"], consent).json()["id"]
    revoke(cards["An"])
    assert asked()[0]["cards"] == []
    assert pack(cards["An"], consent).json() == {"card": ["not_issued"]}
    refused("transferpackage_consented", schools[0], lambda: raw_package(cards["An"], consent))
    assert fetch(package).status_code == 404
    assert left() == (1, 1, 1)


@pytest.mark.parametrize("closed", ["link ended", "membership inactive", "access over"])
def test_a_consent_whose_giver_may_no_longer_give_it_is_not_in_force(
    schools, r, cards, mother, give, pack, fetch, unlink, asked, refused, raw_package, left, closed
):
    consent = give()
    package = pack(cards["An"], consent).json()["id"]
    if closed == "link ended":
        unlink()
    else:
        with school_scope(schools[0].pk):
            if closed == "membership inactive":
                Membership.objects.filter(pk=mother.pk).update(status="inactive")
            else:  # neither at the School nor a leaver of this year (permissions/actor.py)
                Enrollment.objects.filter(student=r["an"]).update(
                    valid_to=TODAY - DAY, reason_ended=Enrollment.ReasonEnded.CLASS_CHANGE
                )
    assert asked() == []
    assert pack(cards["An"], consent).json() == {"consent": ["not_in_force"]}
    assert fetch(package).status_code == 404
    if closed != "access over":  # the engine's rule alone
        refused("transferpackage_consented", schools[0], lambda: raw_package(cards["An"], consent))
    assert left() == (1, 1, 1)


def test_a_package_the_database_refuses_leaves_no_file(
    cards, give, withdraw, pack, left, monkeypatch
):
    consent = give()
    withdraw(consent)
    monkeypatch.setattr(transfer_views, "in_force", lambda consent: True)
    response = pack(cards["An"], consent)
    assert (response.status_code, response.json()) == (
        400,
        {"constraint": ["transferpackage_consented"]},
    )
    assert left() == (0, 0, 0)


@pytest.mark.parametrize("saved", [True, False], ids=["not removed", "not written"])
def test_a_file_that_may_be_left_in_storage_is_logged_without_names(
    cards, give, withdraw, pack, monkeypatch, caplog, saved
):
    consent = give()
    if saved:  # the database refuses, and the storage does not take the file back
        withdraw(consent)
        monkeypatch.setattr(transfer_views, "in_force", lambda consent: True)

    def fails(self, *args):
        raise OSError("SECRET")

    monkeypatch.setattr(FileSystemStorage, "delete" if saved else "_save", fails)
    if saved:
        assert pack(cards["An"], consent).json() == {"constraint": ["transferpackage_consented"]}
    else:
        with pytest.raises(OSError):
            pack(cards["An"], consent)
    ours = [r.getMessage() for r in caplog.records if r.name.startswith("report_cards")]
    assert ours == [
        f"report card {cards['An']}: a transfer package may be left in storage (OSError)"
    ]


# --- who consents -----------------------------------------------------------------------------


@pytest.mark.parametrize("days, may", [(1, False), (0, True), (-1, True)])
def test_the_student_consents_from_the_day_they_turn_18(
    schools, cards, grown_up, consents, pack, refused, raw_consent, days, may
):
    student = grown_up(TODAY + days * DAY)
    response = consents(STUDENT, "post", {"to_school": TO})
    assert response.status_code == (201 if may else 403), response.content
    assert consents(STUDENT).status_code == (200 if may else 403)
    if may:
        assert response.json()["given_as"] == "self"
        assert pack(cards["An"], response.json()["id"]).status_code == 201
    else:
        refused(
            "transferconsent_giver_may", schools[0], lambda: raw_consent(student, given_as="self")
        )


def test_only_a_guardian_linked_today_consents_for_the_student(
    schools, r, issued, guardian_of_an, guardian, admin_a, consents, refused, raw_consent
):
    ended = guardian("an", "0912000010", valid_to=TODAY - DAY)
    other = guardian("bao", "0912000011")
    for who in (ended, other, HOMEROOM, BOARD, "admin-a@example.com"):
        for method in ("get", "post"):
            assert consents(who, method, {"to_school": TO}).status_code == 404, (who, method)
    with school_scope(schools[0].pk):
        members = {
            key: m
            for m in Membership.objects.select_related("account")
            for key in (m.account.phone, m.account.email)
        }
    for who in (ended, other, HOMEROOM, BOARD):
        for given_as in ("guardian", "self"):
            refused(
                "transferconsent_giver_may",
                schools[0],
                lambda by=members[who], how=given_as: raw_consent(by, given_as=how),
            )
    refused(
        "transferconsent_giver_may",
        schools[0],
        lambda: raw_consent(members[MOTHER], given_as="self"),
    )
    with school_scope(schools[0].pk):
        Membership.objects.filter(pk=members[MOTHER].pk).update(status="inactive")
    refused("transferconsent_giver_may", schools[0], lambda: raw_consent(members[MOTHER]))


def test_every_guardian_of_the_child_sees_and_withdraws_a_consent(
    schools, issued, guardian_of_an, guardian, give, consents, withdraw
):
    consent = give()
    father = guardian("an", "0912000010")
    other = guardian("bao", "0912000011")
    assert withdraw(consent, other).status_code == 404
    assert withdraw(consent, other, "bao").status_code == 404
    (seen,) = consents(father).json()
    assert (seen["id"], seen["in_force"]) == (consent, True)
    assert "Mẹ" not in str(seen)
    with school_scope(schools[0].pk):  # the mother's link ends; hers still blocks the same name
        GuardianLink.objects.filter(membership__account__phone=MOTHER).update(valid_to=TODAY - DAY)
    assert consents(father).json()[0]["in_force"] is False
    assert consents(father, "post", {"to_school": TO}).json() == {
        "constraint": ["transferconsent_one_in_force"]
    }
    assert withdraw(consent, father).status_code == 200
    assert give(father) != consent


def test_one_consent_in_force_for_a_school_and_the_name_is_checked(
    r, issued, guardian_of_an, give, consents, withdraw
):
    first = give()
    assert give(to_school="Trường khác") != first
    response = consents(MOTHER, "post", {"to_school": f"  {TO} "})
    assert (response.status_code, response.json()) == (
        400,
        {"constraint": ["transferconsent_one_in_force"]},
    )
    withdraw(first)
    assert give() != first
    for name in ("", "   ", None, "x" * 201):
        response = consents(MOTHER, "post", {"to_school": name})
        assert response.status_code == 400 and set(response.json()) == {"to_school"}, name


def test_a_second_consent_for_a_school_never_reaches_the_database(
    schools, issued, mother, consents, give, raw_consent, refused
):
    """Its log would quote the refused statement: where the child goes, beside who they are."""
    give()
    with CaptureQueriesContext(connection) as queries:
        response = consents(MOTHER, "post", {"to_school": TO})
    assert response.json() == {"constraint": ["transferconsent_one_in_force"]}
    assert not [q for q in queries if q["sql"].startswith('INSERT INTO "report_cards_')]
    refused("transferconsent_one_in_force", schools[0], lambda: raw_consent(mother))  # at once


def test_a_guardian_of_a_student_who_left_still_consents(schools, r, cards, give, pack, asked):
    with school_scope(schools[0].pk):
        Enrollment.objects.filter(student=r["an"]).update(
            valid_to=TODAY - DAY, reason_ended=Enrollment.ReasonEnded.TRANSFER_OUT
        )
    consent = give()
    assert [c["id"] for c in asked()] == [consent]
    assert pack(cards["An"], consent).status_code == 201


def test_consents_that_no_longer_count_cost_the_list_no_query(
    schools, r, cards, mother, give, raw_consent, asked
):
    a, consent = schools[0], give()

    def ask():
        with CaptureQueriesContext(connection) as queries:
            assert [c["id"] for c in asked()] == [consent]
        return len(queries)

    before = ask()
    ended = ("link", "membership", "sign-in", "left", "left in summer")
    accounts = {why: make_account(None, f"09120001{n:02}", why) for n, why in enumerate(ended)}
    with school_scope(a.pk):
        starts_on = r["year"].starts_on
        last = SchoolYear.objects.create(
            school=a, name="last", starts_on=starts_on - 400 * DAY, ends_on=starts_on - 40 * DAY
        )
        for why, account in accounts.items():
            left = why.startswith("left")
            by, student = make_membership(a, account), make_student(a, why)
            r[why] = student
            period = Enrollment.objects.create(
                school=a,
                student=student,
                school_year=last if left else r["year"],
                school_class=make_class(a, last, "7L") if left else r["7A"],
                valid_from=last.starts_on if left else starts_on,
                reason_started=Enrollment.ReasonStarted.NEW_YEAR,
            )
            if why == "sign-in":
                student.membership, student.date_of_birth = by, eighteen_years_before(TODAY)
                student.save()
            else:
                link = GuardianLink.objects.create(
                    school=a,
                    membership=by,
                    student=student,
                    relation="father",
                    valid_from=TODAY - 30 * DAY,
                )
            raw_consent(by, why, "self" if why == "sign-in" else "guardian")
            # And now it no longer counts.
            if why == "sign-in":
                student.membership = None
                student.save()
            elif why == "link":
                link.valid_to = TODAY - DAY
                link.save()
            elif why == "membership":
                by.status = "inactive"
                by.save()
            else:
                summer = why == "left in summer"
                period.valid_to = last.ends_on
                period.reason_ended = "year_end" if summer else "transfer_out"
                period.save()
                StudentStatusEvent.objects.create(
                    school=a,
                    student=student,
                    status=Student.Status.TRANSFERRED_OUT,
                    on=last.ends_on + 5 * DAY if summer else last.ends_on,
                    recorded_by=mother,
                )
    assert ask() == before


@pytest.mark.parametrize("leaving", [False, True], ids=["stays", "leaves today"])
def test_a_consent_counts_between_two_school_years(
    schools, r, board_member, mother, guardian, raw_consent, asked, leaving
):
    a = schools[0]
    with school_scope(a.pk):
        year = SchoolYear.objects.create(
            school=a,
            name="ended",
            starts_on=r["year"].starts_on - 300 * DAY,
            ends_on=r["year"].starts_on - DAY,
        )
        r["dao"] = make_student(a, "Dao")
        Enrollment.objects.create(
            school=a,
            student=r["dao"],
            school_year=year,
            school_class=make_class(a, year, "7E"),
            valid_from=year.starts_on,
            valid_to=year.ends_on,
            reason_started=Enrollment.ReasonStarted.NEW_YEAR,
            reason_ended=Enrollment.ReasonEnded.YEAR_END,
        )
        if leaving:
            StudentStatusEvent.objects.create(
                school=a,
                student=r["dao"],
                status=Student.Status.TRANSFERRED_OUT,
                on=TODAY,
                recorded_by=mother,
            )
    phone = guardian("dao", "0912000010")
    with school_scope(a.pk):
        consent = raw_consent(Membership.objects.get(account__phone=phone), "dao").pk
    assert [c["id"] for c in asked()] == [consent]


# --- withdrawing against issuing --------------------------------------------------------------


def test_a_package_waits_for_a_withdrawal_and_is_then_refused(
    schools, cards, give, pack, app_conn, lock_wait, left
):
    consent = give()
    response = behind(
        app_conn, lock_wait, schools[0], WITHDRAW, [consent], lambda: pack(cards["An"], consent)
    )
    assert (response.status_code, response.json()) == (400, {"consent": ["not_in_force"]})
    assert left() == (0, 0, 0)


def test_the_database_alone_makes_a_package_wait_for_a_withdrawal(
    schools, cards, give, raw_package, app_conn, lock_wait, left
):
    consent = give()

    def insert():
        try:
            with school_scope(schools[0].pk):
                raw_package(cards["An"], consent)
        except Exception as error:
            return error.__cause__.diag.constraint_name

    refusal = behind(app_conn, lock_wait, schools[0], WITHDRAW, [consent], insert)
    assert refusal == "transferpackage_consented"
    assert left() == (0, 0, 0)


@pytest.mark.parametrize(
    "end",
    [
        "UPDATE schools_guardianlink SET valid_to = current_date - 1 WHERE membership_id = %s",
        "UPDATE accounts_membership SET status = 'inactive' WHERE id = %s",
    ],
    ids=["link", "membership"],
)
def test_a_package_waits_for_the_end_of_its_givers_link_or_membership(
    schools, cards, mother, give, pack, app_conn, lock_wait, left, end
):
    consent = give()
    response = behind(
        app_conn, lock_wait, schools[0], end, [mother.pk], lambda: pack(cards["An"], consent)
    )
    assert (response.status_code, response.json()) == (
        400,
        {"constraint": ["transferpackage_consented"]},
    )
    assert left() == (0, 0, 0)


def test_a_package_waits_for_a_revocation_and_is_then_refused(
    schools, r, cards, give, pack, app_conn, lock_wait, left
):
    a, consent = schools[0], give()
    revoked = [a.pk, cards["An"], r["t1"].pk]
    response = behind(app_conn, lock_wait, a, REVOKE, revoked, lambda: pack(cards["An"], consent))
    assert (response.status_code, response.json()) == (400, {"card": ["not_issued"]})
    assert left() == (0, 0, 0)


def test_the_database_alone_makes_a_package_wait_for_a_revocation(
    schools, r, cards, give, raw_package, app_conn, lock_wait, left
):
    a, consent = schools[0], give()

    def insert():
        try:
            with school_scope(a.pk):
                raw_package(cards["An"], consent)
        except IntegrityError as error:
            return error.__cause__.diag.constraint_name

    revoked = [a.pk, cards["An"], r["t1"].pk]
    refusal = behind(app_conn, lock_wait, a, REVOKE, revoked, insert)
    assert refusal == "transferpackage_consented"
    assert left() == (0, 0, 0)


@pytest.mark.parametrize("asked_for", ["consent", "package"])
def test_a_grown_students_consent_and_a_change_of_the_student_never_deadlock(
    schools, r, cards, grown_up, consents, give, pack, app_conn, lock_wait, asked_for
):
    """A change of the student's record holds the student, then the sign-in it names (schools
    migration 0008)."""
    by = grown_up(TODAY)
    consent = give(STUDENT) if asked_for == "package" else None
    response = behind(
        app_conn,
        lock_wait,
        schools[0],
        "UPDATE schools_student SET full_name = 'An B' WHERE id = %s",
        [r["an"].pk],
        lambda: (
            pack(cards["An"], consent) if consent else consents(STUDENT, "post", {"to_school": TO})
        ),
        then=(
            "UPDATE schools_student SET membership_id = %s WHERE id = %s",
            [by.pk, r["an"].pk],
        ),
    )
    assert response.status_code == 201, response.content


def test_a_withdrawal_waits_for_a_package_and_then_stops_its_download(
    schools, cards, give, withdraw, pack, fetch, lock_wait, left, monkeypatch
):
    """The request that issues holds the consent from its look on, while the ZIP is made."""
    consent, zipped = give(), transfer_views.zipped
    inside, release, done = threading.Event(), threading.Event(), {}

    def held(*args):
        inside.set()
        assert release.wait(20)
        return zipped(*args)

    def run(key, request):
        try:
            done[key] = request()
        finally:
            connections.close_all()

    monkeypatch.setattr(transfer_views, "zipped", held)
    issuing = threading.Thread(target=run, args=("pack", lambda: pack(cards["An"], consent)))
    withdrawing = threading.Thread(target=run, args=("withdraw", lambda: withdraw(consent)))
    issuing.start()
    assert inside.wait(20)
    withdrawing.start()
    lock_wait()
    assert "withdraw" not in done
    release.set()
    issuing.join(20)
    withdrawing.join(20)
    assert (done["pack"].status_code, done["withdraw"].status_code) == (201, 200)
    assert left() == (1, 1, 1)
    assert fetch(done["pack"].json()["id"]).status_code == 404


def test_a_download_waits_for_a_withdrawal_and_is_then_refused(
    schools, cards, give, pack, fetch, app_conn, lock_wait
):
    consent = give()
    package = pack(cards["An"], consent).json()["id"]
    response = behind(app_conn, lock_wait, schools[0], WITHDRAW, [consent], lambda: fetch(package))
    assert response.status_code == 404
    with school_scope(schools[0].pk):
        assert not CardEvent.objects.filter(kind="downloaded").exists()


# --- roles and Schools ------------------------------------------------------------------------


def test_only_the_principal_board_reads_the_consents_and_issues(
    schools, r, cards, admin_a, give, pack, fetch, call, client_of, left
):
    consent = give()
    package = pack(cards["An"], consent).json()["id"]
    for who in ("admin-a@example.com", HOMEROOM, "t1@example.com", MOTHER):
        assert call(client_of(who), "get", "transfer-consents/").status_code == 403, who
        assert pack(cards["An"], consent, who).status_code == 403, who
        assert fetch(package, who).status_code == 403, who
    assert left() == (1, 1, 1)


@pytest.fixture
def school_b(schools):
    """School B: 7A with its homeroom teacher, MATH and its teacher, a term around today, and An,
    who arrived there today."""
    b = schools[1]
    member(b, make_account("head-b@example.com"))  # the homeroom teacher of 7A
    teacher = make_account("t-b@example.com")
    with school_scope(b.pk):
        year, klass, math = make_year(b), make_class(b), make_subject(b)
        term = Term.objects.create(
            school=b,
            school_year=year,
            name="HK I",
            starts_on=year.starts_on,
            ends_on=TODAY + 60 * DAY,
        )
        SubjectLoad.objects.create(
            school=b, school_year=year, grade=klass.grade, subject=math, periods_per_year=70
        )
        teach(b, make_membership(b, teacher), math, klass)
        an = make_student(b, "An")
        Enrollment.objects.create(
            school=b,
            student=an,
            school_year=year,
            school_class=klass,
            valid_from=TODAY,
            reason_started=Enrollment.ReasonStarted.TRANSFER_IN,
        )
    return {"term": term, "7A": klass, "math": math, "an": an}


def test_a_package_of_school_a_is_attached_at_school_b_and_b_reads_nothing_else(
    schools, r, cards, give, pack, fetch, school_b
):
    consent = give()
    package = pack(cards["An"], consent).json()["id"]
    content = b"".join(fetch(package).streaming_content)  # handed over outside the app

    teacher, head = sign_in(B, "t-b@example.com"), sign_in(B, "head-b@example.com")
    body = {"term": school_b["term"].pk, "subject": school_b["math"].pk}
    book = teacher.post(
        "/api/setup/gradebooks/",
        {**body, "school_class": school_b["7A"].pk},
        content_type="application/json",
        HTTP_HOST=B,
    )
    assert book.status_code == 201, book.content
    transfer = f"/api/setup/gradebooks/{book.json()['id']}/students/{school_b['an'].pk}/transfer/"
    sent = head.post(
        transfer,
        {"source_school": "A", "document": SimpleUploadedFile("hoc-ba.zip", content)},
        HTTP_HOST=B,
    )
    assert sent.status_code == 201, sent.content
    read = head.get(f"{transfer}document/", HTTP_HOST=B)
    assert b"".join(read.streaming_content) == content
    assert read["Content-Type"] == "application/zip"
    assert read["Content-Disposition"].startswith("attachment")

    # Nothing of School A by its ids, for anyone of School B, its principal board included.
    member(schools[1], make_account("board-b@example.com"), "principal_board")
    board = sign_in(B, "board-b@example.com")
    assert board.get("/api/setup/transfer-consents/", HTTP_HOST=B).json() == []
    refused = board.post(
        "/api/setup/transfer-packages/",
        {"card": cards["An"], "consent": consent},
        content_type="application/json",
        HTTP_HOST=B,
    )
    assert (refused.status_code, set(refused.json())) == (400, {"card", "consent"})
    for path in (
        f"transfer-packages/{package}/file/",
        f"report-cards/{cards['An']}/",
        f"report-cards/{cards['An']}/files/xml/",
    ):
        assert board.get(f"/api/setup/{path}", HTTP_HOST=B).status_code == 404, path
        assert head.get(f"/api/setup/{path}", HTTP_HOST=B).status_code in (403, 404), path
        assert board.get(f"/api/setup/{path}", HTTP_HOST=A).status_code in (401, 403), path
    with school_scope(schools[1].pk):
        assert TransferIn.objects.count() == 1
        for model in (TransferConsent, TransferPackage, CardEvent, CardFile):
            assert not model.objects.exists(), model
    with school_scope(schools[0].pk):
        assert not TransferIn.objects.exists()


def test_a_member_of_both_schools_reaches_no_consent_of_the_other(schools, r, cards, give):
    consent = give()
    b = schools[1]
    with school_scope(b.pk):
        membership = make_membership(b, Account.objects.get(phone=MOTHER))
        sibling = make_student(b, "Em của An")
        enroll(b, sibling, make_class(b))
        GuardianLink.objects.create(
            school=b,
            membership=membership,
            student=sibling,
            relation="mother",
            valid_from=TODAY - DAY,
        )
    client = sign_in(B, MOTHER)
    own = f"/api/portal/children/{sibling.pk}/transfer-consents/"
    other = f"/api/portal/children/{r['an'].pk}/transfer-consents/"
    assert client.get(own, HTTP_HOST=B).json() == []
    assert client.get(other, HTTP_HOST=B).status_code == 404
    for path in (own, other):
        assert client.post(f"{path}{consent}/withdraw/", HTTP_HOST=B).status_code == 404
    with school_scope(schools[0].pk):
        assert TransferConsent.objects.get().withdrawn_at is None


# --- the database's own rules -----------------------------------------------------------------


def test_a_consent_is_only_withdrawn_and_once(schools, issued, mother, raw_consent, refused):
    a = schools[0]
    with school_scope(a.pk):
        consent = raw_consent(mother)
    rows = TransferConsent.objects.filter(pk=consent.pk)
    for change in (
        lambda: rows.update(to_school="y"),
        lambda: rows.update(given_by=mother),
        rows.delete,
    ):
        with pytest.raises(Exception, match="permission denied"), school_scope(a.pk):
            change()
    rule = "transferconsent_withdrawn_once"
    with school_scope(a.pk):
        rows.update(withdrawn_at=timezone.now())
    refused(rule, a, lambda: rows.update(withdrawn_at=None))
    refused(rule, a, lambda: rows.update(withdrawn_at=timezone.now()))
    refused(rule, a, lambda: raw_consent(mother, withdrawn_at=timezone.now()))
    refused("transferconsent_to_school_not_blank", a, lambda: raw_consent(mother, to_school=" "))


def test_a_package_cannot_be_changed_or_removed(schools, cards, give, raw_package):
    consent = give()
    with school_scope(schools[0].pk):
        raw_package(cards["An"], consent)
    packages = TransferPackage.objects.all()
    for change in (lambda: packages.update(sha256="1" * 64), packages.delete):
        with pytest.raises(Exception, match="permission denied"), school_scope(schools[0].pk):
            change()


def test_the_audit_log_names_no_school_and_no_file(schools, cards, give, pack, fetch, withdraw):
    consent = give()
    package = pack(cards["An"], consent).json()["id"]
    fetch(package)
    withdraw(consent)
    with school_scope(schools[0].pk):
        events = list(AuditEvent.objects.order_by("id"))
    ours = [
        (e.target_table, e.action) for e in events if e.target_table.startswith("report_cards_tr")
    ]
    assert ours == [
        ("report_cards_transferconsent", "insert"),
        ("report_cards_transferpackage", "insert"),
        ("report_cards_transferconsent", "update"),
    ]
    said = str([e.details for e in events])
    assert TO not in said and "transfer-packages" not in said
    assert not any("sha256" in e.details for e in events if "transferpackage" in e.target_table)
