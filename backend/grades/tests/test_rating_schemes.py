"""A School's own rating schemes (docs/slices/1b-slice-5.md, Part A): who defines one, what the
database refuses, and what the class results show beside the official rating."""

import sys

import pytest
from django.db import ProgrammingError, connection
from django.test.utils import CaptureQueriesContext

from audit.models import AuditEvent
from grades.models import ConductException, RatingScheme, SemesterLockStep
from permissions.matrix import MATRIX, NO, Role
from tenancy.rls import school_scope
from testing import B, sign_in

from .conftest import BOARD, HOMEROOM, MORE, unteach

ADMIN = "admin-a@example.com"


def level(name, every=None, at_least=None, comments=None, conduct=None):
    return {
        "name": name,
        "every_scored_at_least": every,
        "scored_at_least": at_least and {"subjects": at_least[0], "score": at_least[1]},
        "comment_subjects_not_passed_max": comments,
        "conduct_min": conduct,
    }


TOP = level("Xuất sắc", every=7.0, at_least=(6, 8.5), comments=0, conduct="good")
SECOND = level("Khá giỏi", every=7.0, conduct="fair")
LEVELS = [TOP, SECOND]
NINES = dict.fromkeys(("math", *MORE[:5]), {"bao": "9.0"})  # six subjects from 8.5 for Bao


@pytest.fixture
def define(call, client_of, admin):
    """`define("Học bổng", "semester", LEVELS)`: the admin's POST (a response)."""

    def post(name="Học bổng", period="semester", levels=LEVELS, who=ADMIN):
        body = {"name": name, "period": period, "levels": levels}
        return call(client_of(who), "post", "rating-schemes/", body)

    return post


@pytest.fixture
def scheme(define):
    """`scheme(...)`: the id of a new scheme."""

    def make(*args, **kwargs):
        response = define(*args, **kwargs)
        assert response.status_code == 201, response.content
        return response.json()["id"]

    return make


def internal(row):
    """{scheme id: (level, state)} of one student of the class results."""
    return {i["scheme"]: (i["level"], i["state"]) for i in row["internal"]}


def test_the_admin_defines_a_scheme_and_the_board_reads_it(
    w, define, call, client_of, board_member
):
    response = define(levels=[TOP, level("Đạt", at_least=(1, 0.0)), level("Sàn", every=10.0)])
    assert response.status_code == 201, response.content
    made = response.json()
    assert (made["name"], made["period"], made["is_active"]) == ("Học bổng", "semester", True)
    assert made["levels"][0] == TOP
    listed = call(client_of(BOARD), "get", "rating-schemes/")
    assert (listed.status_code, listed.json()) == (200, [made])
    assert define(name="Khác", who=BOARD).status_code == 403
    for who in (HOMEROOM, "t1@example.com"):
        assert call(client_of(who), "get", "rating-schemes/").status_code == 403, who
    assert call(client_of(ADMIN), "put", f"rating-schemes/{made['id']}/", {}).status_code == 405


@pytest.mark.parametrize(
    ("levels", "field"),
    [
        ([SECOND, level("A", every=10.5)], "every_scored_at_least"),
        ([SECOND, level("A", every=7.25)], "every_scored_at_least"),
        ([SECOND, level("A", at_least=(0, 8.0))], "scored_at_least"),
        ([SECOND, level("A", at_least=(31, 8.0))], "scored_at_least"),
        ([SECOND, level("A", at_least=(6, -1))], "scored_at_least"),
        ([SECOND, level("A", comments=-1)], "comment_subjects_not_passed_max"),
        ([SECOND, level("A", conduct="great")], "conduct_min"),
        ([SECOND, level(" ", every=7)], "name"),
        ([SECOND, level("A" * 101, every=7)], "name"),
        ([SECOND, level("Khá giỏi", every=5)], "name"),
        ([SECOND, level("KHÁ\xa0  giỏi", every=5)], "name"),
        ([SECOND, level("A")], "non_field_errors"),
        ([SECOND, {"name": "A", "conduct_min": "good"}], "every_scored_at_least"),
    ],
)
def test_refused_levels_name_the_level_and_the_field(w, define, levels, field):
    response = define(levels=levels)
    assert response.status_code == 400, response.content
    errors = response.json()["levels"]
    assert (list(errors), field in errors["1"]) == (["1"], True), errors


@pytest.mark.parametrize("levels", [[], [level(f"L{n}", every=5) for n in range(11)]])
def test_a_scheme_has_one_to_ten_levels(w, define, levels):
    response = define(levels=levels)
    assert (response.status_code, list(response.json())) == (400, ["levels"])


@pytest.fixture
def raw_scheme(schools, w):
    """`raw_scheme(levels)`: a scheme made straight in the database."""

    def make(levels, name="Thô", period="year"):
        return RatingScheme.objects.create(
            school=schools[0], name=name, period=period, levels=levels, created_by=w["t1"]
        )

    return make


def bad(**changed):
    return [{**SECOND, **changed}]


@pytest.mark.parametrize(
    "levels",
    [
        {},
        [],
        [level(f"L{n}", every=5) for n in range(11)],
        ["A"],
        [{key: value for key, value in SECOND.items() if key != "conduct_min"}],
        bad(otherwise=True),  # `ratings.level_index` would take it for the catch-all level
        bad(name=""),
        bad(name=" "),
        bad(name=7),
        bad(name="A" * 101),
        [SECOND, SECOND],
        [SECOND, {**SECOND, "name": " KHÁ\xa0  giỏi "}],
        bad(every_scored_at_least=None, conduct_min=None),
        bad(every_scored_at_least=10.1),
        bad(every_scored_at_least=-0.1),
        bad(every_scored_at_least=7.25),
        bad(every_scored_at_least="7"),
        bad(scored_at_least={"subjects": 6}),
        bad(scored_at_least={"subjects": 0, "score": 8}),
        bad(scored_at_least={"subjects": 31, "score": 8}),
        bad(scored_at_least={"subjects": 1.5, "score": 8}),
        bad(scored_at_least={"subjects": 6, "score": 11}),
        bad(scored_at_least={"subjects": 6, "score": 8, "extra": 1}),
        bad(scored_at_least=6),
        bad(comment_subjects_not_passed_max=-1),
        bad(comment_subjects_not_passed_max=31),
        bad(comment_subjects_not_passed_max=0.5),
        bad(conduct_min="great"),
    ],
)
def test_the_database_refuses_a_badly_shaped_scheme(schools, raw_scheme, refused, levels):
    refused("ratingscheme_levels_valid", schools[0], lambda: raw_scheme(levels))


@pytest.mark.parametrize(
    ("constraint", "wrong"),
    [
        ("ratingscheme_name_not_blank", {"name": " \t "}),
        ("ratingscheme_period_is_known", {"period": "term"}),
    ],
)
def test_the_database_refuses_a_blank_name_or_an_unknown_period(
    schools, raw_scheme, refused, constraint, wrong
):
    refused(constraint, schools[0], lambda: raw_scheme(LEVELS, **wrong))


def test_the_database_compares_scheme_names_as_they_look(schools, raw_scheme, refused):
    with school_scope(schools[0].pk):
        raw_scheme(LEVELS, name="Học bổng")
    refused(
        "ratingscheme_active_name_key",
        schools[0],
        lambda: raw_scheme(LEVELS, name=" HỌC\xa0  bổng "),
    )


def test_the_database_collapses_the_whitespace_python_does(schools):
    spaces = [chr(n) for n in range(sys.maxunicode + 1) if chr(n).isspace()]
    with school_scope(schools[0].pk), connection.cursor() as cursor:
        cursor.execute(
            "SELECT ratingscheme_name_key('A' || s || s || 'b' || s) FROM unnest(%s::text[]) s",
            [spaces],
        )
        assert {key for (key,) in cursor.fetchall()} == {"a b"}


def test_the_database_accepts_the_limits(schools, raw_scheme):
    edges = level("A" * 100, every=10.0, at_least=(30, 0.0), comments=30, conduct="fail")
    with school_scope(schools[0].pk):
        raw_scheme([edges, *(level(f"L{n}", comments=0) for n in range(9))])


def test_the_app_role_changes_nothing_of_a_scheme_but_is_active(schools, raw_scheme):
    a = schools[0]
    with school_scope(a.pk):
        pk = raw_scheme(LEVELS).pk
    for change in ({"name": "Khác"}, {"period": "semester"}, {"levels": [SECOND]}):
        with pytest.raises(ProgrammingError, match="permission denied"), school_scope(a.pk):
            RatingScheme.objects.filter(pk=pk).update(**change)
    with pytest.raises(ProgrammingError, match="permission denied"), school_scope(a.pk):
        RatingScheme.objects.filter(pk=pk).delete()
    with school_scope(a.pk):
        assert RatingScheme.objects.filter(pk=pk).update(is_active=False) == 1


def test_schemes_are_audited_whole(schools, scheme, call, client_of):
    pk = scheme()
    call(client_of(ADMIN), "patch", f"rating-schemes/{pk}/", {"is_active": False})
    with school_scope(schools[0].pk):
        made, stopped = AuditEvent.objects.filter(target_table="grades_ratingscheme").order_by("id")
    assert (made.action, made.target_id) == ("insert", pk)
    assert (made.details["name"], made.details["levels"]) == ("Học bổng", LEVELS)
    assert (stopped.action, stopped.details) == ("update", {"is_active": [True, False]})


def test_only_is_active_of_a_scheme_can_change(w, scheme, call, client_of):
    pk = scheme()
    admin = client_of(ADMIN)
    for body in ({"name": "Khác"}, {"period": "year"}, {"levels": [SECOND]}):
        response = call(admin, "patch", f"rating-schemes/{pk}/", body)
        assert (response.status_code, response.json()) == (400, {k: ["immutable"] for k in body})
    response = call(admin, "patch", f"rating-schemes/{pk}/", {"is_active": False})
    assert response.status_code == 200, response.content
    assert (response.json()["is_active"], response.json()["levels"]) == (False, LEVELS)


def test_a_scheme_sent_back_whole_is_accepted(w, define, call, client_of):
    """As other setup rows: an immutable field with its stored value is no change."""
    made = define(levels=[level("A", every=7.1, at_least=(6, 8.0))]).json()
    admin, path = client_of(ADMIN), f"rating-schemes/{made['id']}/"
    # as a browser writes it: 8.0 is `8`, and keys come in any order
    retyped = {**made["levels"][0], "scored_at_least": {"score": 8, "subjects": 6}}
    for levels in (made["levels"], [dict(reversed(retyped.items()))]):
        response = call(admin, "patch", path, {**made, "levels": levels, "is_active": False})
        assert response.status_code == 200, response.content
    changed = [{**made["levels"][0], "every_scored_at_least": 7.2}]
    response = call(admin, "patch", path, {"levels": changed})
    assert (response.status_code, response.json()) == (400, {"levels": ["immutable"]})


def test_a_scheme_name_has_one_active_scheme(w, scheme, define, call, client_of):
    old = scheme()
    refused = {"constraint": ["ratingscheme_active_name_key"]}
    for name in ("Học bổng", " HỌC\xa0  bổng "):
        response = define(name=name)
        assert (response.status_code, response.json()) == (400, refused), name
    admin = client_of(ADMIN)
    call(admin, "patch", f"rating-schemes/{old}/", {"is_active": False})
    assert define(name="học  BỔNG").status_code == 201
    response = call(admin, "patch", f"rating-schemes/{old}/", {"is_active": True})
    assert (response.status_code, response.json()) == (400, refused)


def test_a_school_sees_only_its_own_schemes(w, scheme, admin_b):
    pk = scheme()
    other = sign_in(B, "admin-b@example.com")
    assert other.get("/api/setup/rating-schemes/", HTTP_HOST=B).json() == []
    response = other.patch(
        f"/api/setup/rating-schemes/{pk}/",
        {"is_active": False},
        content_type="application/json",
        HTTP_HOST=B,
    )
    assert response.status_code == 404


def test_the_admin_who_defines_schemes_reads_no_result(r, scheme, results):
    scheme()
    assert results(who=ADMIN).status_code == 403


def test_each_student_has_the_first_level_they_meet_beside_the_official_rating(
    r, make_books, rate, rows, results, scheme
):
    make_books("hk1", "hk2", math={"bao": "9.0", "eve": "6.0"}, **{k: NINES[k] for k in MORE[:5]})
    rate("good", "an", "bao")
    rate("good", "eve", terms=("hk2",))
    term, year = scheme("Học kỳ", "semester"), scheme("Cả năm", "year")
    body = results().json()
    assert body["schemes"] == [
        {"id": year, "name": "Cả năm", "period": "year"},
        {"id": term, "name": "Học kỳ", "period": "semester"},
    ]
    found = rows()
    assert internal(found["An"]) == {term: ("Khá giỏi", "final"), year: ("Khá giỏi", "final")}
    assert internal(found["Bao"]) == {term: ("Xuất sắc", "final"), year: ("Xuất sắc", "final")}
    assert internal(found["Eve"])[term] == (None, "final")  # 6.0 is under every level
    assert found["An"]["semester"]["learning"]["level"] == "good"


def test_an_earlier_term_shows_no_year_scheme(r, make_books, rate, results, scheme):
    make_books("hk1")
    rate("good", "an", terms=("hk1",))
    term = scheme("Học kỳ", "semester")
    scheme("Cả năm", "year")
    body = results("hk1").json()
    assert [s["id"] for s in body["schemes"]] == [term]
    an = next(row for row in body["students"] if row["name"] == "An")
    assert internal(an) == {term: ("Khá giỏi", "final")}


def test_the_official_results_are_the_same_with_and_without_schemes(
    r, make_books, rate, results, scheme
):
    make_books("hk1", "hk2", s2={"bao": "4.0"})  # Bao is lifted; Eve arrived, so no year
    rate("good", "an", "bao")
    rate("good", "eve", terms=("hk2",))

    def official():
        body = results().json()
        body.pop("schemes")
        return {**body, "students": [{**s, "internal": None} for s in body["students"]]}

    before = official()
    found = {row["name"]: row for row in before["students"]}
    assert found["Bao"]["year"]["learning"]["lifted"]
    assert found["Eve"]["year"]["learning"]["state"] == "insufficient"
    scheme("Học kỳ", "semester")
    scheme("Cả năm", "year")
    assert results().json()["schemes"]
    assert official() == before


def test_a_year_scheme_uses_the_averages_and_state_of_the_year(r, make_books, rows, scheme):
    scored = ("math", *MORE)  # Bao: 6.0 then 9.0, a year average of 8.0
    low, high = ({subject: {"bao": score} for subject in scored} for score in ("6.0", "9.0"))
    make_books("hk1", **low)
    make_books("hk2", **high)
    levels = [level("Cao", every=8.5), level("Khá", every=7.5)]
    term = scheme("Học kỳ", "semester", levels=levels)
    year = scheme("Cả năm", "year", levels=levels)
    found = rows()
    assert internal(found["Bao"]) == {term: ("Cao", "final"), year: ("Khá", "final")}
    # Eve arrived in HK II: she has the semester and no year
    assert internal(found["Eve"]) == {term: ("Khá", "final"), year: (None, "insufficient")}


def test_a_year_scheme_uses_the_conduct_after_the_exception(
    schools, r, make_books, rate, rows, scheme
):
    make_books("hk1", "hk2")
    rate("fail", "an")
    year = scheme("Cả năm", "year")
    assert internal(rows()["An"]) == {year: (None, "final")}
    with school_scope(schools[0].pk):
        for term in ("hk1", "hk2"):  # an exception follows the lock of the year's last term
            SemesterLockStep.objects.create(
                school=schools[0],
                school_year=r["year"],
                term=r[term],
                school_class=r["7A"],
                action="lock",
                by=r["t1"],
            )
        ConductException.objects.create(
            school=schools[0],
            school_year=r["year"],
            school_class=r["7A"],
            student=r["an"],
            level="fair",
            reason="summer training",
            entered_by=r["t1"],
        )
    an = rows()["An"]
    assert an["year"]["conduct"]["excepted"]
    assert internal(an) == {year: ("Khá giỏi", "final")}


def test_a_scheme_waits_for_the_official_rating(r, make_book, make_books, rate, rows, scheme):
    make_books("hk1", "hk2", but={"math"})
    make_book("math", "hk1")
    make_book("math", "hk2", status="submitted")
    rate("good", "an")
    term, year = scheme("Học kỳ", "semester"), scheme("Cả năm", "year")
    found = internal(rows()["An"])
    assert found == {term: (None, "insufficient"), year: (None, "insufficient")}
    assert internal(rows()["Dung"]) == {term: (None, "left")}


def test_too_few_scored_subjects_hold_a_scheme_too(schools, r, make_books, rate, rows, scheme):
    for subject in ("s6", "s7"):
        unteach(schools[0], r, subject)
    make_books("hk1", "hk2", but={"s6", "s7"})
    rate("good", "an")
    term = scheme(levels=[level("Một", at_least=(1, 5.0))])
    an = rows()["An"]
    assert an["semester"]["learning"]["reason"] == "few_scored"
    assert internal(an) == {term: (None, "insufficient")}


def test_a_scheme_that_names_conduct_waits_for_it(r, make_books, rows, scheme):
    make_books("hk1", "hk2")
    with_conduct = scheme("Có rèn luyện")
    without = scheme("Chỉ điểm", levels=[level("Đủ", every=8.0)])
    assert internal(rows()["An"]) == {
        with_conduct: (None, "insufficient"),
        without: ("Đủ", "final"),
    }


def test_a_scheme_naming_more_subjects_than_are_counted_is_not_met(r, make_books, rows, scheme):
    make_books("hk1", "hk2")
    pk = scheme(levels=[level("Tám", at_least=(8, 0.0)), level("Bảy", at_least=(7, 0.0))])
    assert internal(rows()["An"]) == {pk: ("Bảy", "final")}


def test_a_stopped_scheme_is_not_shown(r, make_books, results, scheme, call, client_of):
    make_books("hk1", "hk2")
    pk = scheme()
    call(client_of(ADMIN), "patch", f"rating-schemes/{pk}/", {"is_active": False})
    body = results().json()
    assert body["schemes"] == []
    assert all(row["internal"] == [] for row in body["students"])


def test_without_internal_ratings_view_the_class_results_show_no_scheme(
    r, make_books, results, scheme, monkeypatch
):
    make_books("hk1", "hk2")
    scheme()
    cells = MATRIX["internal_ratings_view"].cells
    monkeypatch.setitem(cells, Role.HOMEROOM_TEACHER, NO)
    body = results().json()
    assert "schemes" not in body
    assert all("internal" not in row for row in body["students"])


def test_the_query_count_does_not_grow_with_the_schemes(r, make_books, rate, results, scheme):
    make_books("hk1", "hk2")
    rate("good", "an")
    scheme("Một")

    def count():
        with CaptureQueriesContext(connection) as queries:
            response = results()
        assert response.status_code == 200, response.content
        return len(queries), len(response.json()["schemes"])

    one, _ = count()
    for name in ("Hai", "Ba", "Bốn"):
        scheme(name, "year")
    many, shown = count()
    assert (shown, many) == (4, one)
