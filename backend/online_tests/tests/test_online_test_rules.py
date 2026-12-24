"""What the database holds of an online test, whoever writes: its moves, what is frozen when, and
that its questions and classes fit it (migration 0002)."""

from decimal import Decimal

import pytest
from django.db import IntegrityError, ProgrammingError, connection
from django.db.models import F

from accounts.models import RoleAssignment
from audit.models import AuditEvent
from online_tests.models import OnlineTest, OnlineTestClass, OnlineTestItem, OnlineTestStep
from schools.models import Grade, SchoolClass, SchoolYear, Subject, Term
from schools.tests.factories import make_class
from tenancy.rls import school_scope

from .conftest import DAY, PATHS, PERIODIC, TODAY, add_item, at, give, step, text_document


@pytest.fixture
def refused(world):
    """`refused("name", make)`: `make()` in a scope of its own breaks that constraint."""

    def check(constraint, make):
        with pytest.raises(IntegrityError) as raised, school_scope(world["school"].pk):
            make()
        assert raised.value.__cause__.diag.constraint_name == constraint

    return check


# --- the moves ----------------------------------------------------------------------------------

# (kind, from, to, by, with a comment): every move there is.
MOVES = {
    ("regular", "draft", "published", "chem", False),
    *(
        (kind, *move)
        for kind in ("mid_term", "end_term")
        for move in (
            ("draft", "submitted", "chem", False),
            ("submitted", "draft", "chem", False),  # taken back
            ("submitted", "draft", "gl_science", True),  # returned
            ("submitted", "approved", "gl_science", False),
            ("approved", "draft", "chem", False),
            ("approved", "published", "chem", False),
        )
    ),
    *(
        (kind, "published", "withdrawn", by, True)
        for kind in PATHS
        for by in ("chem", "gl_science")  # whether another may is the view's to say
    ),
}


@pytest.mark.parametrize("kind", PATHS)
def test_a_test_moves_only_along_its_way(world, raw_test, kind):
    """Every status to every other, by the author and by another, with a comment and without."""
    done = set()
    for start in PATHS[kind]:
        for end in PERIODIC:
            for by in ("chem", "gl_science"):
                for comment in ("", "Lý do"):
                    try:
                        with school_scope(world["school"].pk):
                            test = raw_test(kind, start)
                            step(test, end, world[by], comment)
                            test.refresh_from_db()
                            assert test.status == end
                            row = OnlineTestStep.objects.filter(test=test).latest("pk")
                            assert (row.from_status, row.to_status) == (start, end)
                    except IntegrityError:
                        continue
                    done.add((kind, start, end, by, bool(comment)))
    assert done == {move for move in MOVES if move[0] == kind}


@pytest.mark.parametrize("status", ["draft", "submitted"])
@pytest.mark.parametrize("kind", ["mid_term", "end_term"])
def test_a_periodic_test_is_not_published_without_approval(world, refused, raw_test, kind, status):
    refused(
        "onlinetest_lifecycle",
        lambda: step(raw_test(kind, status), "published", world["chem"]),
    )


def test_the_author_never_approves_their_own(world, refused, raw_test):
    """Also a group leader of the subject."""
    refused(
        "onlinetest_own_approval",
        lambda: step(raw_test("end_term", "submitted"), "approved", world["chem"]),
    )


@pytest.mark.parametrize("status", ["draft", "submitted", "published"])
def test_a_status_is_never_written_by_itself(world, refused, raw_test, status):
    with school_scope(world["school"].pk):
        test = raw_test("end_term")
    rows = OnlineTest.objects.filter(pk=test.pk)
    refused("onlinetest_lifecycle", lambda: rows.update(status=status))


@pytest.mark.parametrize(("field", "value"), [("status", "published"), ("version", 2)])
def test_a_test_starts_as_a_draft(refused, raw_test, field, value):
    def make():
        test = raw_test(items=0, classes=())
        test.pk = None
        setattr(test, field, value)
        test.save(force_insert=True)

    refused("onlinetest_lifecycle", make)


@pytest.mark.parametrize(
    ("constraint", "made"),
    [
        ("onlinetest_without_items", {"items": 0}),
        ("onlinetest_without_classes", {"classes": ()}),
    ],
)
def test_what_is_published_has_questions_and_classes(world, refused, raw_test, constraint, made):
    refused(constraint, lambda: step(raw_test(**made), "published", world["chem"]))


def test_a_window_that_is_over_is_not_published(world, refused, raw_test):
    def publish(closes_at):
        test = raw_test(classes=())
        give(test, world["7A"], at(-1), closes_at)
        step(test, "published", world["chem"])

    refused("onlinetest_window_over", lambda: publish(at(-1, 10)))
    with school_scope(world["school"].pk):
        publish(at(1))  # open since yesterday


def test_the_author_teaches_every_class_when_it_is_published(world, refused, raw_test):
    refused(
        "onlinetestclass_taught",
        lambda: step(raw_test(classes=("7A", "7B")), "published", world["chem"]),
    )
    with school_scope(world["school"].pk):
        RoleAssignment.objects.filter(membership=world["chem"]).update(valid_to=TODAY - DAY)
    refused("onlinetestclass_taught", lambda: step(raw_test(), "published", world["chem"]))


def test_a_test_is_of_an_active_subject(world, refused, raw_test):
    """When it is written or moved to another subject; one that exists stays as it is."""
    with school_scope(world["school"].pk):
        test = raw_test(items=0)
        Subject.objects.filter(pk__in=[world["CHEM"].pk, world["PHYS"].pk]).update(is_active=False)
        rows = OnlineTest.objects.filter(pk=test.pk)
        assert rows.update(title="Khác") == 1
    refused("onlinetest_subject_is_active", lambda: raw_test(items=0, classes=()))
    refused("onlinetest_subject_is_active", lambda: rows.update(subject=world["PHYS"]))


# --- what is frozen when ------------------------------------------------------------------------

FIELDS = {
    "title": "Khác",
    "grade_number": 8,
    "kind": "mid_term",
    "instructions": text_document("Khác"),
    "minutes": 30,
    "shuffle_questions": True,
    "shuffle_options": True,
}


@pytest.mark.parametrize("status", PERIODIC)
@pytest.mark.parametrize("field", FIELDS)
def test_a_field_changes_only_in_a_draft(world, refused, raw_test, field, status):
    with school_scope(world["school"].pk):
        test = raw_test("end_term", status, **({"classes": ()} if status == "draft" else {}))
    rows = OnlineTest.objects.filter(pk=test.pk)

    def change():
        assert rows.update(**{field: FIELDS[field]}) == 1

    if status == "draft":
        with school_scope(world["school"].pk):
            change()
    else:
        refused("onlinetest_frozen", change)


def test_the_author_never_changes(world, refused, raw_test):
    with school_scope(world["school"].pk):
        rows = OnlineTest.objects.filter(pk=raw_test().pk)
    refused("onlinetest_frozen", lambda: rows.update(author=world["chem2"]))
    refused("onlinetest_frozen", lambda: rows.update(created_at=at(-3)))


@pytest.mark.parametrize("status", PERIODIC)
def test_the_version_counts_edits(world, refused, raw_test, status):
    """Up by one, and not while someone reads it to approve."""
    with school_scope(world["school"].pk):
        rows = OnlineTest.objects.filter(pk=raw_test("end_term", status).pk)
    refused("onlinetest_frozen", lambda: rows.update(version=F("version") + 2))
    if status in ("submitted", "withdrawn"):
        refused("onlinetest_frozen", lambda: rows.update(version=F("version") + 1))
    else:
        with school_scope(world["school"].pk):
            assert rows.update(version=F("version") + 1) == 1


@pytest.mark.parametrize("status", PERIODIC[1:])
def test_the_questions_change_only_in_a_draft(
    world, refused, raw_test, raw_question, raw_version, status
):
    with school_scope(world["school"].pk):
        test, version = raw_test("end_term", status), raw_version(raw_question())
    refused("onlinetest_frozen", lambda: add_item(test, version, 2))
    refused("onlinetest_frozen", lambda: OnlineTestItem.objects.filter(test=test).delete())
    refused("onlinetest_frozen", lambda: OnlineTestItem.objects.filter(test=test).update(points=2))


def test_a_question_of_a_test_is_replaced_never_edited(world, refused, raw_test):
    with school_scope(world["school"].pk):
        rows = OnlineTestItem.objects.filter(test=raw_test())
    refused("onlinetest_frozen", lambda: rows.update(points=2))
    with school_scope(world["school"].pk):
        assert rows.delete()[0] == 1


@pytest.mark.parametrize("status", PERIODIC)
def test_the_classes_change_until_it_is_published(world, refused, raw_test, status):
    with school_scope(world["school"].pk):
        test = raw_test("end_term", status)
    rows = OnlineTestClass.objects.filter(test=test, school_class=world["7A"])
    changes = [
        lambda: give(test, world["7B"]),
        lambda: rows.update(closes_at=at(1, 9)),  # earlier
        lambda: rows.delete(),
    ]
    for change in changes:
        if status in ("draft", "approved"):
            with school_scope(world["school"].pk):
                change()
        else:
            refused("onlinetest_frozen", change)


def test_a_published_window_only_closes_later(world, refused, raw_test):
    with school_scope(world["school"].pk):
        rows = OnlineTestClass.objects.filter(test=raw_test(status="published"))
        assert rows.update(closes_at=at(1, 11)) == 1
    refused("onlinetest_frozen", lambda: rows.update(closes_at=at(1, 10)))
    refused("onlinetest_frozen", lambda: rows.update(opens_at=at(1, 7)))
    refused("onlinetestclass_outside_term", lambda: rows.update(closes_at=at(61)))


# --- what fits ------------------------------------------------------------------------------------


def test_a_question_is_of_the_tests_subject(world, refused, raw_test, raw_question, raw_version):
    refused(
        "onlinetestitem_fits",
        lambda: add_item(raw_test(), raw_version(raw_question("physics", "PHYS")), 2),
    )


def test_a_question_is_once_in_a_test_in_one_version(
    world, refused, raw_test, raw_question, raw_version
):
    def twice(*numbers):
        question, test = raw_question(), raw_test(items=0)
        versions = {n: raw_version(question, n) for n in set(numbers)}
        for position, number in enumerate(numbers, 1):
            add_item(test, versions[number], position)

    refused("onlinetestitem_question_once", lambda: twice(1, 1))
    refused("onlinetestitem_question_once", lambda: twice(1, 2))


@pytest.mark.parametrize(
    ("constraint", "fields"),
    [
        ("onlinetestitem_points", {"points": Decimal("0.04")}),
        ("onlinetestitem_points", {"points": Decimal("100.01")}),
        ("onlinetestitem_position_from_1", {"position": 0}),
        ("onlinetestitem_position_key", {"position": 1}),
    ],
    ids=str,
)
def test_an_item_is_checked(refused, raw_test, raw_question, raw_version, constraint, fields):
    given = {"position": 2, **fields}
    refused(constraint, lambda: add_item(raw_test(), raw_version(raw_question()), **given))


def another_grade(world):
    level = world["7A"].grade.level
    grade = Grade.objects.create(school=world["school"], level=level, number=8)
    return SchoolClass.objects.create(
        school=world["school"], school_year=world["7A"].school_year, grade=grade, name="8A"
    )


def another_year(world):
    year = SchoolYear.objects.create(
        school=world["school"],
        name="next",
        starts_on=TODAY + 301 * DAY,
        ends_on=TODAY + 600 * DAY,
    )
    return make_class(world["school"], year, "7A")


@pytest.mark.parametrize("klass", [another_grade, another_year])
def test_a_class_is_of_the_tests_grade_and_year(world, refused, raw_test, klass):
    refused("onlinetestclass_fits", lambda: give(raw_test(), klass(world)))


@pytest.mark.parametrize(
    ("opens_at", "closes_at", "constraint"),
    [
        (at(1, 8), at(1, 8, 45), None),  # exactly its 45 minutes
        (at(1, 23), at(2, 1), None),  # across midnight
        (at(-30, 0), at(60, 23, 59), None),  # the whole term, by the School's clock
        (at(1, 8), at(1, 8, 44), "onlinetestclass_too_short"),
        (at(1, 8), at(1, 8), "onlinetestclass_closes_after_opens"),
        (at(1, 8), at(1, 7), "onlinetestclass_closes_after_opens"),
        (at(-31, 23, 59), at(1), "onlinetestclass_outside_term"),  # already the 30th in UTC + 7
        (at(1), at(61, 0), "onlinetestclass_outside_term"),  # still the 60th in UTC
    ],
    ids=str,
)
def test_a_window(world, refused, raw_test, opens_at, closes_at, constraint):
    def make():
        give(raw_test(classes=()), world["7A"], opens_at, closes_at)

    if constraint:
        refused(constraint, make)
    else:
        with school_scope(world["school"].pk):
            make()


def test_a_class_has_one_window(world, refused, raw_test):
    refused("onlinetestclass_once", lambda: give(raw_test(), world["7A"], at(2), at(3)))


@pytest.mark.parametrize(
    ("constraint", "fields"),
    [
        ("onlinetestitem_fits", {"subject": "PHYS"}),
        ("onlinetestclass_fits", {"grade_number": 8}),
        ("onlinetestclass_outside_term", {"term": "later"}),
        ("onlinetestclass_too_short", {"minutes": 121}),
    ],
    ids=str,
)
def test_a_draft_keeps_fitting_its_questions_and_classes(
    world, refused, raw_test, constraint, fields
):
    with school_scope(world["school"].pk):
        world["later"] = Term.objects.create(
            school=world["school"],
            school_year=world["7A"].school_year,
            name="HK II",
            starts_on=TODAY + 61 * DAY,
            ends_on=TODAY + 200 * DAY,
        )
        test, empty = raw_test(), raw_test(items=0, classes=())
    given = {name: world.get(value, value) for name, value in fields.items()}
    refused(constraint, lambda: OnlineTest.objects.filter(pk=test.pk).update(**given))
    with school_scope(world["school"].pk):
        assert OnlineTest.objects.filter(pk=empty.pk).update(**given) == 1


def test_a_term_that_moved_is_seen_when_it_is_published(world, refused, raw_test):
    with school_scope(world["school"].pk):
        test = raw_test()
        Term.objects.filter(pk=world["term"].pk).update(ends_on=TODAY)
    refused("onlinetestclass_outside_term", lambda: step(test, "published", world["chem"]))


@pytest.mark.parametrize(
    ("constraint", "fields"),
    [
        ("onlinetest_grade_6_to_12", {"grade_number": 5}),
        ("onlinetest_grade_6_to_12", {"grade_number": 13}),
        ("onlinetest_minutes_1_to_180", {"minutes": 0}),
        ("onlinetest_minutes_1_to_180", {"minutes": 181}),
        ("onlinetest_attempts_1_to_5", {"attempts": 0}),
        ("onlinetest_attempts_1_to_5", {"attempts": 6}),
        ("onlinetest_periodic_once", {"attempts": 2, "kind": "end_term"}),
        ("onlinetest_kind_is_known", {"kind": "quiz"}),
        ("onlinetest_title_not_blank", {"title": " "}),
    ],
    ids=str,
)
def test_a_test_is_checked(refused, raw_test, constraint, fields):
    refused(constraint, lambda: raw_test(items=0, classes=(), **fields))


# --- as the app role ------------------------------------------------------------------------------

TABLES = (OnlineTest, OnlineTestItem, OnlineTestClass, OnlineTestStep)


@pytest.mark.usefixtures("as_app_role")
class TestAsTheAppRole:
    @pytest.mark.parametrize(
        "sql",
        [
            "UPDATE online_tests_onlinetest SET author_id = author_id",
            "UPDATE online_tests_onlinetest SET created_at = created_at",
            "DELETE FROM online_tests_onlinetest",
            "UPDATE online_tests_onlinetestitem SET points = points",
            "UPDATE online_tests_onlinetestclass SET opens_at = opens_at",
            "UPDATE online_tests_onlineteststep SET comment = comment",
            "DELETE FROM online_tests_onlineteststep",
        ],
    )
    def test_what_never_changes_is_not_granted(self, world, raw_test, sql):
        with school_scope(world["school"].pk):
            raw_test()
        with pytest.raises(ProgrammingError, match="permission denied"):
            with school_scope(world["school"].pk):
                connection.cursor().execute(sql)

    def test_a_school_sees_nothing_of_anothers_tests(self, world, raw_test):
        with school_scope(world["school"].pk):
            raw_test(status="published")
            assert [model.objects.count() for model in TABLES] == [1, 1, 1, 1]
        with school_scope(world["other"]["school"].pk):
            assert [model.objects.count() for model in TABLES] == [0, 0, 0, 0]


def test_rows_point_only_at_their_own_schools(world, refused, raw_test):
    refused(
        "online_tests_onlinetest_author_id_same_school",
        lambda: raw_test(author=world["other"]["chem"], items=0, classes=()),
    )
    refused(  # before the foreign key's own refusal
        "onlinetest_subject_is_active",
        lambda: raw_test(subject=world["other"]["CHEM"], items=0, classes=()),
    )


def test_the_audit_log_keeps_the_title_and_no_words_about_it(world, raw_test):
    with school_scope(world["school"].pk):
        test = raw_test(status="withdrawn", instructions=text_document("Bí mật dặn dò"))
        events = AuditEvent.objects.filter(target_table__startswith="online_tests_onlinetest")
        made = events.get(target_table="online_tests_onlinetest", action="insert")
        steps = [e.details for e in events.filter(target_table="online_tests_onlineteststep")]
        assert (made.target_id, made.details["title"]) == (test.pk, "Bài 1")
        assert "instructions" not in made.details
        assert [s["to_status"] for s in steps] == ["published", "withdrawn"]
        assert not any("comment" in s for s in steps)
        tables = {e.target_table for e in events}
        assert tables == {model._meta.db_table for model in TABLES}
        assert "mật" not in str([e.details for e in events])
        assert "Lý do" not in str([e.details for e in events])
