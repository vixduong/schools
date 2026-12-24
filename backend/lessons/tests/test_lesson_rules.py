"""What the database holds of a lesson, whatever a view does (migrations 0001 and 0003)."""

import pytest
from django.db import IntegrityError, ProgrammingError, connection
from django.utils import timezone

from accounts.models import Membership, RoleAssignment
from audit.models import AuditEvent
from content.models import ContentImage
from lessons.models import (
    Lesson,
    LessonPublication,
    LessonShare,
    LessonVersion,
    LessonVersionImage,
)
from schools.models import Grade, SchoolClass, SchoolYear, Subject
from tenancy.rls import school_scope

from .conftest import DAY, TODAY, Role, assign, text_document


@pytest.fixture
def refused(scope):
    """`refused("name", make)`: `make()` in a scope of its own breaks that constraint."""

    def check(constraint, make):
        with pytest.raises(IntegrityError) as raised, scope():
            make()
        assert raised.value.__cause__.diag.constraint_name == constraint

    return check


def make_image(school, uploaded_by):
    return ContentImage.objects.create(
        school=school,
        content_type="image/png",
        sha256="0" * 64,
        width=1,
        height=1,
        uploaded_by=uploaded_by,
    )


# --- a lesson and its versions --------------------------------------------------------------------


@pytest.mark.parametrize("grade", [5, 13])
def test_the_grade_is_secondary(refused, raw_lesson, grade):
    refused("lesson_grade_6_to_12", lambda: raw_lesson(grade_number=grade))


def test_the_subject_is_active_when_it_is_written(world, scope, refused, raw_lesson):
    with scope():
        rows = Lesson.objects.filter(pk=raw_lesson().pk)
        Subject.objects.filter(pk=world["CHEM"].pk).update(is_active=False)
        assert rows.update(archived_at=timezone.now()) == 1  # one that exists stays as it is
    refused("lesson_subject_is_active", raw_lesson)


@pytest.mark.parametrize(
    ("column", "value"),
    [
        ("subject", "PHYS"),
        ("author", "chem2"),
        ("grade_number", 8),
        ("created_at", timezone.now()),
    ],
)
def test_a_lesson_changes_only_by_being_archived(world, scope, refused, raw_lesson, column, value):
    """As the owner, who may update every column."""
    with scope():
        rows = Lesson.objects.filter(pk=raw_lesson().pk)
        assert rows.update(archived_at=timezone.now()) == 1
        assert rows.update(archived_at=None) == 1
    refused("lesson_frozen", lambda: rows.update(**{column: world.get(value, value)}))


@pytest.mark.parametrize(
    ("constraint", "fields"),
    [
        ("lessonversion_number_from_1", {"number": 0}),
        ("lessonversion_title_not_blank", {"title": " \n"}),
    ],
)
def test_a_version_is_checked(refused, raw_lesson, raw_version, constraint, fields):
    refused(constraint, lambda: raw_version(raw_lesson(), **fields))


def test_a_number_is_used_once_in_a_lesson(scope, refused, raw_lesson, raw_version):
    with scope():
        lesson = raw_lesson()
        raw_version(lesson)
        raw_version(raw_lesson())
    refused("lessonversion_number_key", lambda: raw_version(lesson))


def test_rows_point_only_at_their_own_schools(world, refused, raw_lesson, raw_version):
    other = world["other"]
    with school_scope(other["school"].pk):
        image = make_image(other["school"], other["chem"])
    world["theirs"] = other["chem"]
    refused("lessons_lesson_author_id_same_school", lambda: raw_lesson(author="theirs"))
    refused(
        "lessons_lessonversionimage_image_id_same_school",
        lambda: LessonVersionImage.objects.create(
            school=world["school"], version=raw_version(raw_lesson()), image=image
        ),
    )


# --- giving one to a class ------------------------------------------------------------------------


def a_class(world, grade=7, starts=None):
    """Another class: of that Grade, in the current School year or in one that starts so many days
    from now and lasts 300."""
    school, year = world["school"], world["7A"].school_year
    if starts is not None:
        year = SchoolYear.objects.create(
            school=school,
            name="another",
            starts_on=TODAY + starts * DAY,
            ends_on=TODAY + (starts + 300) * DAY,
        )
    level = world["7A"].grade.level
    grade = Grade.objects.get_or_create(school=school, number=grade, defaults={"level": level})[0]
    return SchoolClass.objects.create(school=school, school_year=year, grade=grade, name="X")


def test_a_lesson_goes_to_a_class_its_author_teaches(
    world, scope, raw_lesson, raw_version, raw_publication
):
    with scope():
        given = raw_publication(raw_version(raw_lesson()))
        given.refresh_from_db()
        assert (given.withdrawn_at, given.withdrawn_by) == (None, None)
        assert given.at is not None


@pytest.mark.parametrize(
    "where", [{"grade": 8}, {"starts": 301}, {"starts": -331}], ids=["Grade", "next", "last"]
)
def test_the_class_is_of_the_lessons_grade_and_of_this_year(
    world, scope, refused, raw_lesson, raw_version, raw_publication, where
):
    with scope():
        klass, version = a_class(world, **where), raw_version(raw_lesson())
    refused("lessonpublication_fits", lambda: raw_publication(version, klass))


def test_a_class_the_author_does_not_teach_is_refused(
    world, scope, refused, raw_lesson, raw_version, raw_publication
):
    taught = "lessonpublication_taught"
    with scope():
        version = raw_version(raw_lesson())
        # Physics in 7B is not Chemistry in 7B.
        assign(
            world["school"],
            world["chem"],
            Role.SUBJECT_TEACHER,
            subject=world["PHYS"],
            school_class=world["7B"],
        )
    refused(taught, lambda: raw_publication(version, "7B"))
    # Not the lesson's author, though she teaches it there.
    refused(taught, lambda: raw_publication(version, "7B", by=world["chem2"]))
    rows = RoleAssignment.objects.filter(membership=world["chem"])
    with scope():
        rows.update(valid_to=TODAY)
        raw_publication(version)
        rows.update(valid_to=TODAY - DAY)
    refused(taught, lambda: raw_publication(version))


def test_a_member_who_is_no_longer_active_gives_nothing(
    world, scope, refused, raw_lesson, raw_version, raw_publication
):
    with scope():
        version = raw_version(raw_lesson())
        Membership.objects.filter(pk=world["chem"].pk).update(status="inactive")
    refused("lessonpublication_taught", lambda: raw_publication(version))


def test_the_version_is_one_of_the_lesson(scope, refused, raw_lesson, raw_version, raw_publication):
    with scope():
        mine, another = raw_lesson(), raw_version(raw_lesson())
    refused(
        "lessons_lessonpublication_version_id_same_lesson",
        lambda: raw_publication(another, lesson=mine),
    )


def test_a_publication_is_only_withdrawn_and_once(
    world, scope, refused, raw_lesson, raw_version, raw_publication
):
    frozen = "lessonpublication_frozen"
    now = timezone.now()
    withdrawn = {"withdrawn_at": now, "withdrawn_by": world["chem"]}
    with scope():
        version = raw_version(raw_lesson())
        later = raw_version(version.lesson, 2)
        rows = LessonPublication.objects.filter(pk=raw_publication(version).pk)
    refused(frozen, lambda: raw_publication(version, **withdrawn))
    for change in (
        {"version": later},
        {"school_class": world["7B"]},
        {"visible_from": TODAY + DAY},
        {"by": world["chem2"]},
        {"at": now},
    ):
        refused(frozen, lambda change=change: rows.update(**change))
        refused(frozen, lambda change=change: rows.update(**withdrawn, **change))
    refused("lessonpublication_withdrawn_when_and_by", lambda: rows.update(withdrawn_at=now))
    with scope():
        assert rows.update(**withdrawn) == 1
    refused(frozen, lambda: rows.update(withdrawn_at=None, withdrawn_by=None))
    refused(frozen, lambda: rows.update(withdrawn_by=world["board"]))


# --- sharing and copying one ----------------------------------------------------------------------


def test_one_version_of_a_lesson_is_shared_at_a_time(
    scope, refused, raw_lesson, raw_version, raw_share
):
    with scope():
        first = raw_version(raw_lesson())
        second = raw_version(first.lesson, 2)
        raw_share(raw_version(raw_lesson()))
        share = raw_share(first)
    refused("lessonshare_one_in_force", lambda: raw_share(second))
    with scope():
        LessonShare.objects.filter(pk=share.pk).update(ended_at=timezone.now())
        raw_share(second)


def test_only_its_author_shares_a_lesson(world, scope, refused, raw_lesson, raw_version, raw_share):
    with scope():
        version = raw_version(raw_lesson())
    for who in ("chem2", "gl_science"):
        refused("lessonshare_by_author", lambda who=who: raw_share(version, by=world[who]))


def test_the_shared_version_is_one_of_the_lesson(
    scope, refused, raw_lesson, raw_version, raw_share
):
    with scope():
        mine, another = raw_lesson(), raw_version(raw_lesson())
    refused("lessons_lessonshare_version_id_same_lesson", lambda: raw_share(another, lesson=mine))


def test_a_share_is_only_ended_and_once(world, scope, refused, raw_lesson, raw_version, raw_share):
    frozen, now = "lessonshare_frozen", timezone.now()
    with scope():
        version = raw_version(raw_lesson())
        later = raw_version(version.lesson, 2)
        rows = LessonShare.objects.filter(pk=raw_share(version).pk)
    refused(frozen, lambda: raw_share(raw_version(raw_lesson()), ended_at=now))
    for change in ({"version": later}, {"by": world["chem2"]}, {"at": now}):
        refused(frozen, lambda change=change: rows.update(**change))
        refused(frozen, lambda change=change: rows.update(ended_at=now, **change))
    with scope():
        assert rows.update(ended_at=now) == 1
    refused(frozen, lambda: rows.update(ended_at=None))
    refused(frozen, lambda: rows.update(ended_at=timezone.now()))


def test_a_lesson_is_copied_from_what_is_shared_then(
    scope, refused, raw_lesson, raw_version, raw_share
):
    def copy(version):
        return raw_lesson(author="chem2", copied_from=version)

    with scope():
        version = raw_version(raw_lesson())
        later = raw_version(version.lesson, 2)
    refused("lesson_copied_from_shared", lambda: copy(version))
    with scope():
        share = raw_share(version)
        made = copy(version)
    refused("lesson_copied_from_shared", lambda: copy(later))
    with scope():
        LessonShare.objects.filter(pk=share.pk).update(ended_at=timezone.now())
    refused("lesson_copied_from_shared", lambda: copy(version))
    rows = Lesson.objects.filter(pk=made.pk)
    with scope():
        assert rows.update(archived_at=timezone.now()) == 1  # a copy that exists stays as it is
    refused("lesson_frozen", lambda: rows.update(copied_from=None))


def test_shares_and_copies_point_only_at_their_own_school(
    world, refused, raw_lesson, raw_version, raw_share
):
    other = world["other"]
    with school_scope(other["school"].pk):
        lesson = Lesson.objects.create(
            school=other["school"], subject=other["CHEM"], author=other["chem"], grade_number=7
        )
        theirs = LessonVersion.objects.create(
            school=other["school"],
            lesson=lesson,
            number=1,
            title="Axit",
            content=text_document("a"),
            made_by=other["chem"],
        )
        LessonShare.objects.create(
            school=other["school"], lesson=lesson, version=theirs, by=other["chem"]
        )
    refused("lesson_copied_from_shared", lambda: raw_lesson(copied_from=theirs))
    refused(
        "lessonshare_by_author",
        lambda: raw_share(raw_version(raw_lesson()), by=other["chem"]),
    )


# --- the app role and the log ---------------------------------------------------------------------


@pytest.mark.usefixtures("as_app_role")
class TestAsTheAppRole:
    @pytest.fixture
    def rows(self, world, scope, raw_lesson, raw_version, raw_publication, raw_share):
        with scope():
            version = raw_version(raw_lesson())
            image = make_image(world["school"], world["chem"])
            LessonVersionImage.objects.create(school=world["school"], version=version, image=image)
            raw_publication(version)
            raw_share(version)

    @pytest.mark.parametrize(
        "sql",
        [
            "UPDATE lessons_lesson SET grade_number = grade_number",
            "UPDATE lessons_lesson SET author_id = author_id",
            "DELETE FROM lessons_lesson",
            "UPDATE lessons_lessonversion SET content = content",
            "DELETE FROM lessons_lessonversion",
            "UPDATE lessons_lessonversionimage SET image_id = image_id",
            "DELETE FROM lessons_lessonversionimage",
            "UPDATE lessons_lessonpublication SET version_id = version_id",
            "UPDATE lessons_lessonpublication SET visible_from = visible_from",
            "DELETE FROM lessons_lessonpublication",
            "UPDATE lessons_lesson SET copied_from_id = copied_from_id",
            "UPDATE lessons_lessonshare SET version_id = version_id",
            "DELETE FROM lessons_lessonshare",
        ],
    )
    def test_nothing_is_edited_or_deleted(self, scope, rows, sql):
        with pytest.raises(ProgrammingError, match="permission denied"), scope():
            connection.cursor().execute(sql)

    def test_a_school_sees_nothing_of_anothers_lessons(self, world, rows):
        models = (Lesson, LessonVersion, LessonVersionImage, LessonPublication, LessonShare)
        with school_scope(world["school"].pk):
            assert [model.objects.count() for model in models] == [1, 1, 1, 1, 1]
        with school_scope(world["other"]["school"].pk):
            assert [model.objects.count() for model in models] == [0, 0, 0, 0, 0]


def test_the_audit_log_says_who_wrote_and_gave_and_not_what(
    world, scope, raw_lesson, raw_version, raw_publication
):
    with scope():
        lesson = raw_lesson()
        version = raw_version(lesson, content=text_document("Bí mật"), search_text="bi mat")
        given = raw_publication(version)
        LessonPublication.objects.filter(pk=given.pk).update(
            withdrawn_at=timezone.now(), withdrawn_by=world["board"]
        )
        Lesson.objects.filter(pk=lesson.pk).update(archived_at=timezone.now())
        events = AuditEvent.objects.filter(target_table__startswith="lessons_").order_by("id")
        seen = [(e.target_table, e.action, e.target_id) for e in events]
        details = [e.details for e in events]
    assert seen == [
        ("lessons_lesson", "insert", lesson.pk),
        ("lessons_lessonversion", "insert", version.pk),
        ("lessons_lessonpublication", "insert", given.pk),
        ("lessons_lessonpublication", "update", given.pk),
        ("lessons_lesson", "update", lesson.pk),
    ]
    assert (details[0]["author_id"], details[1]["made_by_id"]) == (world["chem"].pk,) * 2
    assert not {"title", "chapter", "content", "search_text"} & details[1].keys()
    assert not [word for word in ("mật", "bi mat", "Axit") if word in str(details)]
    assert details[2]["school_class_id"] == world["7A"].pk
    assert set(details[3]) == {"withdrawn_at", "withdrawn_by_id"}
    assert set(details[4]) == {"archived_at"}


def test_the_audit_log_says_who_shared_and_not_who_copied(
    world, scope, raw_lesson, raw_version, raw_share
):
    with scope():
        version = raw_version(raw_lesson())
        share = raw_share(version)
        copy = raw_lesson(author="chem2", copied_from=version)
        written = raw_version(copy, chapter="Chương 1", made_by=world["chem2"])
        LessonShare.objects.filter(pk=share.pk).update(ended_at=timezone.now())
        events = AuditEvent.objects.filter(target_table="lessons_lessonshare").order_by("id")
        shares = [(e.action, e.target_id, e.details) for e in events]
        made = AuditEvent.objects.get(target_table="lessons_lesson", target_id=copy.pk).details
        said = AuditEvent.objects.get(target_table="lessons_lessonversion", target_id=written.pk)
    assert [(action, pk) for action, pk, _ in shares] == [
        ("insert", share.pk),
        ("update", share.pk),
    ]
    assert (shares[0][2]["by_id"], shares[0][2]["version_id"]) == (world["chem"].pk, version.pk)
    assert set(shares[1][2]) == {"ended_at"}
    assert made["author_id"] == world["chem2"].pk
    assert "copied_from_id" not in made
    # The same title and chapter in two lessons would say it too.
    assert (said.details["lesson_id"], said.details["number"]) == (copy.pk, 1)
    assert not {"title", "chapter"} & said.details.keys()
