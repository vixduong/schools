"""What the database holds of figures and files, and of which version uses which."""

import pytest
from django.db import IntegrityError, ProgrammingError, connection

from content.models import STORED, ContentFigure, ContentFile
from lessons.models import USED as USED_BY_LESSONS
from lessons.models import Lesson, LessonVersion
from online_tests.models import USED as USED_BY_QUESTIONS
from online_tests.models import Question, QuestionVersion
from online_tests.tests.conftest import text_document
from tenancy.rls import school_scope

NEW = ("figure", "file")
FIELDS = {"figure": {}, "file": {"format": "pdb"}}
TABLES = [
    STORED[kind]._meta.db_table if of is None else of[kind]._meta.db_table
    for kind in NEW
    for of in (None, USED_BY_QUESTIONS, USED_BY_LESSONS)
]


def make_stored(kind, school, by, **fields):
    given = {"file": "x", "sha256": "0" * 64, **FIELDS[kind], **fields}
    return STORED[kind].objects.create(school=school, uploaded_by=by, **given)


@pytest.fixture
def versions(world):
    """A version of a question and one of a lesson, with the tables of what each uses. In a
    scope."""

    def make():
        of = {"school": world["school"], "subject": world["CHEM"], "author": world["chem"]}
        question = Question.objects.create(grade_number=7, **of)
        lesson = Lesson.objects.create(grade_number=7, **of)
        said = {"school": world["school"], "number": 1, "made_by": world["chem"]}
        said["content"] = text_document("Axit")
        asked = QuestionVersion.objects.create(
            question=question, kind="written", difficulty="know", **said
        )
        return [
            (USED_BY_QUESTIONS, asked),
            (USED_BY_LESSONS, LessonVersion.objects.create(lesson=lesson, title="Axit", **said)),
        ]

    return make


@pytest.fixture
def rows(world, versions):
    """One row in each of the tables."""
    school = world["school"]
    with school_scope(school.pk):
        for kind in NEW:
            stored = make_stored(kind, school, world["chem"])
            for used, version in versions():
                used[kind].objects.create(school=school, version=version, **{kind: stored})


def refused_by(constraint, make, school):
    with pytest.raises(IntegrityError) as raised, school_scope(school.pk):
        make()
    assert raised.value.__cause__.diag.constraint_name == constraint


@pytest.mark.parametrize("kind", NEW)
def test_rows_point_only_at_their_own_schools(world, versions, kind):
    school, other = world["school"], world["other"]
    table = STORED[kind]._meta.db_table
    refused_by(
        f"{table}_uploaded_by_id_same_school",
        lambda: make_stored(kind, school, other["chem"]),
        school,
    )
    with school_scope(other["school"].pk):
        theirs = make_stored(kind, other["school"], other["chem"])
    with school_scope(school.pk):
        made = versions()
        mine = make_stored(kind, school, world["chem"])
        for used, version in made:
            used[kind].objects.create(school=school, version=version, **{kind: mine})
    for used, version in made:
        table = used[kind]._meta.db_table
        refused_by(
            f"{table}_{kind}_id_same_school",
            lambda used=used, version=version: used[kind].objects.create(
                school=school, version=version, **{kind: theirs}
            ),
            school,
        )
        refused_by(
            f"{table}_version_id_same_school",
            lambda used=used: used[kind].objects.create(
                school=school, version_id=2**40, **{kind: mine}
            ),
            school,
        )
        refused_by(
            used[kind]._meta.constraints[1].name,
            lambda used=used, version=version: used[kind].objects.create(
                school=school, version=version, **{kind: mine}
            ),
            school,
        )


def test_a_file_is_of_a_known_format(world):
    school = world["school"]
    refused_by(
        "contentfile_format_is_known",
        lambda: make_stored("file", school, world["chem"], format="cif"),
        school,
    )


@pytest.mark.usefixtures("as_app_role")
class TestAsTheAppRole:
    @pytest.mark.parametrize("table", TABLES)
    @pytest.mark.parametrize("change", ["UPDATE {} SET id = id", "DELETE FROM {}"])
    def test_nothing_is_edited_or_deleted(self, world, rows, table, change):
        with pytest.raises(ProgrammingError, match="permission denied"):
            with school_scope(world["school"].pk):
                connection.cursor().execute(change.format(table))

    def test_a_school_sees_nothing_of_anothers(self, world, rows):
        def counts(school):
            with school_scope(school.pk), connection.cursor() as cursor:
                found = []
                for table in TABLES:
                    cursor.execute(f"SELECT count(*) FROM {table}")
                    found += cursor.fetchone()
                return found

        assert counts(world["school"]) == [1] * 6
        assert counts(world["other"]["school"]) == [0] * 6

    def test_none_is_written_for_another_school(self, world):
        other = world["other"]
        for model in (ContentFigure, ContentFile):
            with (
                pytest.raises(ProgrammingError, match="row-level security"),
                school_scope(world["school"].pk),
            ):
                model.objects.create(
                    school=other["school"], uploaded_by=other["chem"], sha256="0" * 64
                )
