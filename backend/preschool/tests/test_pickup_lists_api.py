"""Who may collect a child: the list, the permissions for a day and the bars, for the family, the
teachers and the principal board (docs/slices/6-slice-5.md)."""

import io
import unicodedata
from pathlib import Path

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection
from django.test.utils import CaptureQueriesContext
from PIL import Image

from audit.models import AuditEvent
from config.observability import JsonFormatter
from content.tests.pictures import MARKERS, phone_photo, picture
from grades.tests.conftest import behind
from grades.tests.test_save_cells import in_thread
from notices.models import Notice
from preschool.models import Collector, DayPermission, HandOver, PickupBar
from schools.models import Enrollment, GuardianLink
from tenancy.rls import school_scope
from testing import A, B, make_account, member, sign_in

from .conftest import DAY, TODAY
from .pickup import AUNT, FATHER, MOTHER, NEIGHBOUR, PHONE
from .test_day_attendance_api import BOARD, CO1, CO2, CO3
from .test_pickup_api import HAND_OVER_SQL, ok, pickup, refusal  # noqa: F401

PDF = b"%PDF-1.7\n%a court's decision\n"
ASK = {"detail": "ask_the_school"}


@pytest.fixture(autouse=True)
def files(settings, tmp_path):
    """Where the photos and the documents go: `files()` lists them."""
    settings.MEDIA_ROOT = str(tmp_path)
    return lambda: [p for p in Path(tmp_path).rglob("*") if p.is_file()]


@pytest.fixture
def call(door):
    """`call(client, "portal/children/{bong}/collectors/")`: a GET, or with `fields` a POST (a
    form, as a photo needs)."""

    def request(client, path, fields=None, host=A):
        path = "/api/" + path.format(**{k: getattr(v, "pk", v) for k, v in door.items()})
        if fields is None:
            return client.get(path, HTTP_HOST=host)
        return client.post(path, fields, HTTP_HOST=host)

    return request


LIST = "portal/children/{bong}/collectors/"
PERMISSIONS = "portal/children/{bong}/day-permissions/"
HAND_OVERS = "portal/children/{bong}/handovers/"
BY_STAFF = "preschool/students/{bong}/collectors/"
BARS = "preschool/students/{bong}/pickup-bars/"


def person(**fields):
    words = {"name": "Bà Sáu", "relation": "Bà ngoại", "phone": PHONE, "from_on": str(TODAY)}
    return {**words, **fields}


def allowed(**fields):
    return {"name": "Chú Tư", "phone": PHONE, "on": str(TODAY), **fields}


def upload(content, name="ba-sau.jpg"):
    return SimpleUploadedFile(name, content)


def content_of(response):
    assert response.status_code == 200, response.content
    return b"".join(response.streaming_content)


# --- the list -------------------------------------------------------------------------------------


def test_a_guardian_lists_somebody_and_another_takes_them_off(schools, door, call, pickup):  # noqa: F811
    mother, father, co1 = (sign_in(A, who) for who in (MOTHER, FATHER, CO1))
    added = ok(call(mother, LIST, person(phone="+84 987 654 321")), 201)
    assert added == {
        "id": added["id"],
        "name": "Bà Sáu",
        "relation": "Bà ngoại",
        "phone": PHONE,
        "has_photo": False,
        "from_on": str(TODAY),
        "added_by_name": "Mẹ của Bông",
        "added_by": "guardian",
        "ask_the_school": False,
    }
    assert ok(call(father, LIST)) == [added]
    ok(pickup(co1, collector=added["id"]), 201)
    for _ in range(2):  # once is enough
        assert call(father, f"{LIST}{added['id']}/end/", {}).status_code == 204
    assert ok(call(mother, LIST)) == []
    with school_scope(schools[0].pk):
        row = Collector.objects.get()
    assert (row.ended_on, row.ended_by_id) == (TODAY, door["father"].pk)
    ok(call(mother, LIST, person()), 201)  # and on it again, as a new row


def test_what_is_wrong_with_a_new_name_on_the_list_is_said(schools, door, call, files):
    mother = sign_in(A, MOTHER)
    for fields, body in (
        ({"phone": "hỏi mẹ"}, {"phone": ["invalid_phone"]}),
        ({"phone": "0123456789"}, {"phone": ["invalid_phone"]}),
        ({"from_on": str(TODAY - DAY)}, {"constraint": ["collector_from_today"]}),
        ({"photo": upload(b"<svg/>")}, {"photo": ["unsupported_type"]}),
        ({"photo": upload(b"\0" * (6 * 1024 * 1024))}, {"photo": ["too_large"]}),
    ):
        refusal(call(mother, LIST, person(**fields)), body)
    for word in ("name", "relation", "phone", "from_on"):
        refused = call(mother, LIST, person(**{word: "  "}))
        assert (refused.status_code, list(refused.json())) == (400, [word])
    ok(call(mother, LIST, person()), 201)
    twice = person(photo=upload(picture()))
    refusal(call(mother, LIST, twice), {"constraint": ["collector_once_on_the_list"]})
    same_phone = person(name="Bà Bảy")
    refusal(call(mother, LIST, same_phone), {"constraint": ["collector_once_on_the_list"]})
    assert files() == []  # nothing is left of a refused photo


def test_a_name_is_kept_in_one_spelling(door, call):
    mother = sign_in(A, MOTHER)
    typed = unicodedata.normalize("NFD", "  Bà   Sáu ")
    assert ok(call(mother, LIST, person(name=typed)), 201)["name"] == "Bà Sáu"
    assert ok(call(mother, PERMISSIONS, allowed(name=typed)), 201)["name"] == "Bà Sáu"


def test_the_family_is_told_to_ask_about_somebody_barred_whom_they_name(schools, door, rows, call):
    with school_scope(schools[0].pk):
        rows.bar(guardian=door["father"])
    mother = sign_in(A, MOTHER)
    assert ok(call(mother, LIST, person(phone=FATHER)), 201)["ask_the_school"] is True
    assert ok(call(mother, PERMISSIONS, allowed(phone=FATHER)), 201)["ask_the_school"] is True


def test_the_family_is_told_who_was_listed_by_one_who_no_longer_may(schools, door, rows, call):
    with school_scope(schools[0].pk):
        rows.collector(name="Bà Bảy", added_by=door["father"])
        rows.collector(name="Bà Chín")
        rows.collector(name="Bà Tám", added_by=door["co1"], from_on=TODAY + DAY)
        rows.collector(name="Bà Ba", student="cun", added_by=door["neighbour"])
        GuardianLink.objects.filter(membership=door["father"]).update(valid_to=TODAY - DAY)
    mother = sign_in(A, MOTHER)

    def told():
        return [(c["name"], c["added_by"], c["ask_the_school"]) for c in ok(call(mother, LIST))]

    # Still valid, and said so.
    assert told() == [
        ("Bà Bảy", "former_guardian", False),
        ("Bà Chín", "guardian", False),
        ("Bà Tám", "school", False),
    ]
    with school_scope(schools[0].pk):
        GuardianLink.objects.filter(membership=door["father"]).update(valid_to=None)
        rows.bar(guardian=door["father"])
    # Nothing of a bar, only that the School must be asked.
    assert told()[0] == ("Bà Bảy", "guardian", True)
    with school_scope(schools[0].pk):
        PickupBar.objects.update(ended_on=TODAY)
        GuardianLink.objects.filter(membership=door["father"]).update(
            may_collect=False, valid_to=TODAY - DAY
        )
    assert told()[0] == ("Bà Bảy", "former_guardian", True)


def test_a_teacher_lists_somebody_from_tomorrow_on(schools, door, call):
    co1 = sign_in(A, CO1)
    refusal(
        call(co1, BY_STAFF, person()), {"constraint": ["collector_by_the_school_from_tomorrow"]}
    )
    tomorrow = person(from_on=str(TODAY + DAY))
    added = ok(call(co1, BY_STAFF, tomorrow), 201)
    assert (added["added_by"], added["added_by_name"]) == ("school", CO1)
    end = f"preschool/collectors/{added['id']}/end/"
    board = sign_in(A, BOARD)
    for who in (CO3, "alice@example.com", MOTHER):
        client = sign_in(A, who)
        assert call(client, BY_STAFF, tomorrow).status_code == 403, who
        assert call(client, end, {}).status_code == 403, who
    assert call(board, BY_STAFF, tomorrow).status_code == 403
    assert call(board, end, {}).status_code == 403
    assert call(sign_in(A, CO2), end, {}).status_code == 204
    # Of a child who is not in a Preschool class: alice leads 7A.
    alice = sign_in(A, "alice@example.com")
    refusal(
        call(alice, "preschool/students/{an}/collectors/", tomorrow),
        {"constraint": ["collector_preschool_child"]},
    )


# --- who reaches what -----------------------------------------------------------------------------


@pytest.fixture
def made(schools, door, rows):
    """The mother's row on the list, with a photo, and a permission of hers."""
    with school_scope(schools[0].pk):
        row = rows.collector(photo="")
        row.photo.save("1/collectors/x.png", io.BytesIO(picture()), save=False)
        with_photo = rows.collector(name="Bà Bảy", photo=row.photo.name)
        permission = rows.permission()
    return {"collector": with_photo.pk, "without": row.pk, "permission": permission.pk}


def portal(made):
    return (
        (LIST, None),
        (LIST, person(name="Bà Chín", phone=NUMBER)),
        (f"{LIST}{made['collector']}/end/", {}),
        (f"{LIST}{made['collector']}/photo/", None),
        (PERMISSIONS, None),
        (PERMISSIONS, allowed(name="Chú Năm", phone=NUMBER)),
        (f"{PERMISSIONS}{made['permission']}/withdraw/", {}),
        (HAND_OVERS, None),
    )


def test_only_the_childs_guardians_reach_the_portals_pages(schools, door, made, call, admin_b):
    others = (AUNT, NEIGHBOUR, CO1, BOARD, "alice@example.com")
    for client, host in (
        *((sign_in(A, who), A) for who in others),
        (sign_in(B, "admin-b@example.com"), B),
    ):
        for path, fields in portal(made):
            assert call(client, path, fields, host).status_code == 404, path
    # The mother's own child, and somebody of another one.
    neighbour = sign_in(A, NEIGHBOUR)
    for path in (
        f"portal/children/{{cun}}/collectors/{made['collector']}/end/",
        f"portal/children/{{cun}}/day-permissions/{made['permission']}/withdraw/",
    ):
        assert call(neighbour, path, {}).status_code == 404
    path = f"portal/children/{{cun}}/collectors/{made['collector']}/photo/"
    assert call(neighbour, path).status_code == 404
    with school_scope(schools[0].pk):
        assert Collector.objects.filter(ended_on=None).count() == 2
        assert DayPermission.objects.filter(withdrawn_at=None).count() == 1


@pytest.mark.parametrize("how", ["a bar", "the link"])
def test_a_barred_guardian_is_told_to_ask_the_school_and_nothing_else(
    schools, door, rows, made, call, how
):
    with school_scope(schools[0].pk):
        if how == "a bar":
            rows.bar(guardian=door["mother"])
        else:
            GuardianLink.objects.filter(membership=door["mother"]).update(may_collect=False)
    mother = sign_in(A, MOTHER)
    for path, fields in portal(made):
        answer = call(mother, path, fields)
        assert (answer.status_code, answer.json()) == (403, ASK), path
    ok(call(sign_in(A, FATHER), LIST))
    with school_scope(schools[0].pk):
        assert Collector.objects.filter(ended_on=None).count() == 2


def test_who_sees_a_photo(schools, door, made, call, admin_a):
    staff = f"preschool/collectors/{made['collector']}/photo/"
    family = f"{LIST}{made['collector']}/photo/"
    for who, path in ((CO1, staff), (CO2, staff), (BOARD, staff), (MOTHER, family)):
        assert content_of(call(sign_in(A, who), path)) == picture(), who
    for who in (CO3, "alice@example.com", "admin-a@example.com", MOTHER, NEIGHBOUR):
        assert call(sign_in(A, who), staff).status_code == 403, who
    co1 = sign_in(A, CO1)
    assert call(co1, f"preschool/collectors/{made['without']}/photo/").status_code == 404
    assert call(co1, f"preschool/collectors/{made['collector']}/end/", {}).status_code == 204
    # Off the list, the photo is nobody's to see.
    assert call(co1, staff).status_code == 404
    assert call(sign_in(A, MOTHER), family).status_code == 404


def test_a_photo_is_stored_as_its_pixels_alone(schools, door, call, files):
    mother = sign_in(A, MOTHER)
    added = ok(call(mother, LIST, person(photo=upload(phone_photo()))), 201)
    assert added["has_photo"] is True
    [stored] = files()
    assert "ba-sau" not in str(stored)
    assert stored.parent.name == "collectors"
    response = call(mother, f"{LIST}{added['id']}/photo/")
    content = content_of(response)
    assert [m for m in MARKERS if m in content] == []
    assert Image.open(io.BytesIO(content)).size == (40, 60)
    assert response["Content-Type"] == "image/jpeg"
    assert response["Content-Disposition"] == f'inline; filename="collector-{added["id"]}.jpg"'
    assert response["X-Content-Type-Options"] == "nosniff"
    assert response["Content-Security-Policy"] == "sandbox"
    assert response["Cache-Control"] == "no-store"


# --- the permission for a day ---------------------------------------------------------------------


def test_a_guardian_lets_somebody_collect_on_one_day_until_it_is_used(
    schools,
    door,
    call,
    pickup,  # noqa: F811
):
    mother, father, co1 = (sign_in(A, who) for who in (MOTHER, FATHER, CO1))
    given = ok(call(mother, PERMISSIONS, allowed()), 201)
    assert given == {
        "id": given["id"],
        "on": str(TODAY),
        "name": "Chú Tư",
        "phone": PHONE,
        "given_by_name": "Mẹ của Bông",
        "used": False,
        "ask_the_school": False,
    }
    later = ok(call(father, PERMISSIONS, allowed(on=str(TODAY + 14 * DAY))), 201)
    assert ok(call(father, PERMISSIONS)) == [given, later]
    refusal(call(mother, PERMISSIONS, allowed()), {"constraint": ["daypermission_not_given_twice"]})
    for on in (TODAY - DAY, TODAY + 15 * DAY):
        refusal(
            call(mother, PERMISSIONS, allowed(on=str(on))),
            {"constraint": ["daypermission_within_14_days"]},
        )
    refusal(call(mother, PERMISSIONS, allowed(phone="0")), {"phone": ["invalid_phone"]})
    for _ in range(2):
        assert call(mother, f"{PERMISSIONS}{later['id']}/withdraw/", {}).status_code == 204
    ok(pickup(co1, permission=given["id"]), 201)
    assert ok(call(mother, PERMISSIONS)) == [{**given, "used": True}]
    refusal(
        call(mother, f"{PERMISSIONS}{given['id']}/withdraw/", {}),
        {"constraint": ["daypermission_not_used"]},
    )
    first = ok(call(father, HAND_OVERS))
    assert [(h["kind"], h["name"], h["by_name"]) for h in first] == [("permission", "Chú Tư", CO1)]
    ok(pickup(co1, guardian=door["mother"].pk, corrects=first[0]["id"]), 201)
    # The family sees the correction and what it corrects.
    shown = [(h["name"], h["corrects"]) for h in ok(call(father, HAND_OVERS))]
    assert shown == [("Mẹ của Bông", first[0]["id"]), ("Chú Tư", None)]
    refusal(
        pickup(co1, permission=given["id"], corrects=ok(call(father, HAND_OVERS))[0]["id"]),
        {"constraint": ["handover_permission_once"]},
    )


def test_a_withdrawal_that_waited_behind_the_hand_over_is_too_late(
    schools, door, made, call, app_conn, lock_wait
):
    a = schools[0]
    row = [a.pk, door["bong"].pk, TODAY, None, made["permission"], door["co1"].pk, None]
    mother = sign_in(A, MOTHER)
    path = f"{PERMISSIONS}{made['permission']}/withdraw/"
    answer = behind(app_conn, lock_wait, a, HAND_OVER_SQL, row, lambda: call(mother, path, {}))
    refusal(answer, {"constraint": ["daypermission_not_used"]})
    with school_scope(a.pk):
        assert HandOver.objects.filter(permission__withdrawn_at=None).count() == 1


@pytest.mark.parametrize(
    ("path", "fields"), [(LIST, person(name="Bà Chín")), (PERMISSIONS, allowed(name="Chú Năm"))]
)
def test_who_was_barred_a_moment_before_says_nobody_else(
    schools, door, made, call, app_conn, lock_wait, path, fields
):
    bar = """INSERT INTO preschool_pickupbar
      (school_id, student_id, who, guardian_id, document, from_on)
      VALUES (%s, %s, 'x', %s, '', %s)"""
    row = [schools[0].pk, door["bong"].pk, door["mother"].pk, TODAY]
    mother = sign_in(A, MOTHER)
    answer = behind(app_conn, lock_wait, schools[0], bar, row, lambda: call(mother, path, fields))
    rule = "collector_adder_may" if path == LIST else "daypermission_giver_may"
    refusal(answer, {"constraint": [rule]})


@pytest.mark.parametrize(
    ("first", "then", "mode"),
    [
        ("schools_student", "schools_enrollment", "UPDATE"),
        ("schools_student", "accounts_membership", "UPDATE"),
        ("accounts_membership", "schools_guardianlink", "UPDATE"),
    ],
    ids=["the student import", "a student's invitation", "the deactivation of a member"],
)
@pytest.mark.parametrize("write", ["list", "permission", "bar"])
def test_no_change_of_who_may_collect_deadlocks_with(
    schools, door, call, app_conn, lock_wait, first, then, mode, write
):
    """As `test_day_attendance_api.test_a_save_never_deadlocks_with`. A class change holds the
    enrollment and then takes the student: these writes take no enrollment."""
    with school_scope(schools[0].pk):
        held = {
            "schools_student": door["bong"].pk,
            "schools_enrollment": Enrollment.objects.get(student=door["bong"]).pk,
            "accounts_membership": door["mother"].pk,
            "schools_guardianlink": GuardianLink.objects.get(membership=door["mother"]).pk,
        }
    who, path, fields = {
        "list": (MOTHER, LIST, person()),
        "permission": (MOTHER, PERMISSIONS, allowed()),
        "bar": (
            BOARD,
            BARS,
            {"who": "Mẹ", "guardian": door["mother"].pk, "from_on": str(TODAY)},
        ),
    }[write]
    client = sign_in(A, who)
    app_conn.execute("BEGIN")
    app_conn.execute("SELECT set_config('app.school_id', %s, true)", [str(schools[0].pk)])
    app_conn.execute(f"SELECT 1 FROM {first} WHERE id = %s FOR UPDATE", [held[first]])
    results = {}
    thread = in_thread(lambda: call(client, path, fields), results, "write")
    try:
        lock_wait()
        app_conn.execute(f"SELECT 1 FROM {then} WHERE id = %s FOR {mode} NOWAIT", [held[then]])
    finally:
        app_conn.execute("ROLLBACK")
        thread.join(10)
    assert results["write"].status_code == 201


# --- the bars -------------------------------------------------------------------------------------


def test_the_board_bars_a_guardian_and_ends_it(schools, door, call, pickup, files):  # noqa: F811
    board, co1, father = (sign_in(A, who) for who in (BOARD, CO1, FATHER))
    fields = {"who": "Bố của bé", "guardian": door["father"].pk, "from_on": str(TODAY)}
    bar = ok(call(board, BARS, {**fields, "document": upload(PDF, "toa-an.pdf")}), 201)
    assert bar == {**fields, "id": bar["id"], "has_document": True}
    [stored] = files()
    assert "toa-an" not in str(stored)
    bong = {"guardian": door["father"].pk}
    refusal(pickup(co1, **bong), {"constraint": ["handover_may_collect"]})
    document = f"preschool/pickup-bars/{bar['id']}/document/"
    for client in (board, co1):
        response = call(client, document)
        assert content_of(response) == PDF
        assert response["Cache-Control"] == "no-store"
        assert response["Content-Type"] == "application/pdf"
    end = f"preschool/pickup-bars/{bar['id']}/end/"
    for who in (CO1, CO3, MOTHER, "alice@example.com"):
        client = sign_in(A, who)
        assert call(client, BARS, fields).status_code == 403, who
        assert call(client, end, {}).status_code == 403, who
    for client in (father, sign_in(A, MOTHER), sign_in(A, CO3)):
        assert call(client, document).status_code == 403
    for _ in range(2):
        assert call(board, end, {}).status_code == 204
    ok(pickup(co1, **bong), 201)


def test_a_bar_names_no_id_a_row_cannot_have(door, call):
    bar = {"who": "Bố của bé", "guardian": 2**63, "from_on": str(TODAY)}
    refused = call(sign_in(A, BOARD), BARS, bar)
    assert (refused.status_code, list(refused.json())) == (400, ["guardian"])


def test_a_bar_in_words_and_what_is_wrong_with_one(schools, door, call, files):
    board = sign_in(A, BOARD)
    bar = ok(call(board, BARS, {"who": "Người lạ", "from_on": str(TODAY)}), 201)
    assert (bar["guardian"], bar["has_document"]) == (None, False)
    assert call(board, f"preschool/pickup-bars/{bar['id']}/document/").status_code == 404
    refusal(
        call(
            board,
            BARS,
            {
                "who": "x",
                "guardian": door["neighbour"].pk,
                "from_on": str(TODAY),
                "document": upload(PDF),
            },
        ),
        {"constraint": ["pickupbar_guardian_is_linked"]},
    )
    for content in (b"<html>", b"PK\x03\x04zip"):
        refusal(
            call(board, BARS, {"who": "x", "from_on": str(TODAY), "document": upload(content)}),
            {"document": ["unsupported_type"]},
        )
    assert files() == []


def test_the_school_admin_has_no_right_on_any_of_it(schools, door, made, call, admin):
    for path, fields in (
        (BY_STAFF, person()),
        (BARS, {"who": "x", "from_on": str(TODAY)}),
        (f"preschool/collectors/{made['collector']}/photo/", None),
        (f"preschool/collectors/{made['collector']}/end/", {}),
    ):
        assert call(admin, path, fields).status_code == 403, path


# --- School B, and what is told to nobody ---------------------------------------------------------


def test_nothing_of_school_a_is_there_for_school_b(schools, door, rows, made, call):
    b = schools[1]
    member(b, make_account("board-b@example.com", display_name="Board B"), "principal_board")
    with school_scope(schools[0].pk):
        bar = rows.bar().pk
    board = sign_in(B, "board-b@example.com")
    for path, fields in (
        (BARS, {"who": "x", "from_on": str(TODAY)}),
        (BY_STAFF, person()),
        (f"preschool/pickup-bars/{bar}/end/", {}),
        (f"preschool/pickup-bars/{bar}/document/", None),
        (f"preschool/collectors/{made['collector']}/photo/", None),
        (f"preschool/collectors/{made['collector']}/end/", {}),
    ):
        assert call(board, path, fields, B).status_code == 404, path


SECRET = "Bí mật gia đình"
NUMBER = "0911222333"


def test_no_name_phone_or_word_reaches_the_audit_log_a_notice_a_log_line_or_a_refused_statement(
    schools,
    door,
    call,
    pickup,  # noqa: F811
    caplog,
):
    mother, co1, board = (sign_in(A, who) for who in (MOTHER, CO1, BOARD))
    who = {"name": SECRET, "phone": NUMBER}
    with CaptureQueriesContext(connection) as refused:
        for client, path, fields in (
            (mother, LIST, person(**who, from_on=str(TODAY - DAY))),
            (co1, BY_STAFF, person(**who)),
            (mother, PERMISSIONS, allowed(**who, on=str(TODAY - DAY))),
            (
                board,
                BARS,
                {"who": SECRET, "guardian": door["neighbour"].pk, "from_on": str(TODAY)},
            ),
        ):
            answer = call(client, path, fields)
            assert (answer.status_code, SECRET in answer.content.decode()) == (400, False), path
    # Refused before it is sent: only what looks for the same words again carries them.
    assert not [q for q in refused.captured_queries if SECRET in q["sql"] and "INSERT" in q["sql"]]
    listed = ok(call(mother, LIST, person(**who, relation=SECRET)), 201)
    given = ok(call(mother, PERMISSIONS, allowed(**who)), 201)
    with CaptureQueriesContext(connection) as twice:
        for path, fields in ((LIST, person(**who)), (PERMISSIONS, allowed(**who))):
            assert call(mother, path, fields).status_code == 400
    assert not [q for q in twice.captured_queries if "INSERT" in q["sql"]]
    bar = ok(
        call(
            board,
            BARS,
            {
                "who": SECRET,
                "guardian": door["father"].pk,
                "from_on": str(TODAY),
                "document": upload(PDF),
            },
        ),
        201,
    )
    ok(pickup(co1, permission=given["id"]), 201)
    content_of(call(board, f"preschool/pickup-bars/{bar['id']}/document/"))
    assert call(mother, f"{LIST}{listed['id']}/end/", {}).status_code == 204
    assert call(board, f"preschool/pickup-bars/{bar['id']}/end/", {}).status_code == 204
    with school_scope(schools[0].pk):
        events = list(AuditEvent.objects.order_by("id"))
        assert not Notice.objects.exists()
        assert PickupBar.objects.get().who == SECRET
    written = [
        (e.target_table, e.action)
        for e in events
        if e.target_table.startswith("preschool_") and "." not in e.action
    ]
    assert written == [
        ("preschool_collector", "insert"),
        ("preschool_daypermission", "insert"),
        ("preschool_pickupbar", "insert"),
        ("preschool_handover", "insert"),
        ("preschool_collector", "update"),
        ("preschool_pickupbar", "update"),
    ]
    [read] = [e for e in events if e.action == "pickup_bar.document"]
    assert (read.target_id, read.details) == (bar["id"], {})
    for event in events:
        told = str(event.details)
        assert SECRET not in told and NUMBER not in told, event.target_table
        if event.target_table.startswith("preschool_"):
            hidden = {"name", "relation", "phone", "photo", "who", "document"}
            assert not hidden & set(event.details), event.details
            who = {"guardian_id", "collector_id", "permission_id"}
            assert not who & set(event.details), event.details
    lines = [JsonFormatter().format(record) for record in caplog.records]
    assert not [line for line in lines if SECRET in line or NUMBER in line]
