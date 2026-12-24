"""What the database holds of the question bank, whatever a view does."""

import pytest
from django.db import IntegrityError, ProgrammingError, connection
from django.utils import timezone

from audit.models import AuditEvent
from content.models import ContentImage
from online_tests.models import Question, QuestionVersion, QuestionVersionImage
from schools.models import Subject
from tenancy.rls import school_scope

from .conftest import text_document

IDS = ("aaaaaaa1", "aaaaaaa2", "aaaaaaa3", "aaaaaaa4", "aaaaaaa5", "aaaaaaa6", "aaaaaaa7")
FITS = "questionversion_answer_fits"


def options(count):
    return [{"id": pk, "content": text_document(pk)} for pk in IDS[:count]]


def statements(count, value=True):
    return {"statements": dict.fromkeys(IDS[:count], value)}


def accepted(*answers, match_case=False):
    return {"accepted": list(answers), "match_case": match_case}


@pytest.fixture
def refused(world):
    def check(constraint, make):
        with pytest.raises(IntegrityError) as raised, school_scope(world["school"].pk):
            make()
        assert raised.value.__cause__.diag.constraint_name == constraint

    return check


GOOD = [
    ("single_choice", options(2), {"option": IDS[0]}),
    ("single_choice", options(6), {"option": IDS[5]}),
    ("true_false", options(4), statements(4)),
    ("true_false", options(4), {"statements": dict(zip(IDS, (True, False) * 2, strict=False))}),
    ("short_answer", [], accepted("2,5")),
    ("short_answer", [], accepted(*["x" * 100] * 10, match_case=True)),
    ("written", [], {}),
]


@pytest.mark.parametrize(("kind", "given", "answer"), GOOD, ids=lambda v: str(v)[:30])
def test_an_answer_of_each_kind_is_kept(world, raw_question, raw_version, kind, given, answer):
    with school_scope(world["school"].pk):
        raw_version(raw_question(), kind=kind, options=given, answer=answer)


@pytest.mark.parametrize(
    ("kind", "given", "answer"),
    [
        ("single_choice", options(1), {"option": IDS[0]}),
        ("single_choice", options(7), {"option": IDS[0]}),
        ("single_choice", options(4), {}),
        ("single_choice", options(4), {"option": None}),
        ("single_choice", options(4), {"option": IDS[4]}),  # another question's option
        ("single_choice", options(4), {"option": [IDS[0]]}),
        ("single_choice", options(4), {"option": IDS[0], "more": 1}),
        ("single_choice", options(4), statements(4)),
        ("single_choice", options(4), []),
        ("single_choice", options(4), IDS[0]),
        ("single_choice", [options(1)[0]] * 2, {"option": IDS[0]}),  # the same id twice
        ("single_choice", [*options(1), {"id": "b", "content": {}}], {"option": IDS[0]}),
        ("single_choice", [*options(1), {"id": IDS[1]}], {"option": IDS[0]}),
        ("single_choice", [*options(1), {"id": IDS[1], "content": "x"}], {"option": IDS[0]}),
        ("single_choice", [*options(1), {**options(2)[1], "right": True}], {"option": IDS[0]}),
        ("single_choice", [*options(1), IDS[1]], {"option": IDS[0]}),
        ("single_choice", {}, {"option": IDS[0]}),
        ("single_choice", "abc", {"option": "abc"}),
        ("true_false", options(3), statements(3)),
        ("true_false", options(5), statements(5)),
        ("true_false", options(4), statements(3)),
        ("true_false", options(4), statements(5)),
        ("true_false", options(4), statements(4, None)),
        ("true_false", options(4), statements(4, "true")),
        ("true_false", options(4), {"statements": [True] * 4}),
        ("true_false", options(4), {}),
        ("short_answer", options(2), accepted("x")),
        ("short_answer", [], accepted()),
        ("short_answer", [], accepted(*"abcdefghijk")),
        ("short_answer", [], accepted("x" * 101)),
        ("short_answer", [], accepted(" ")),
        ("short_answer", [], accepted(2.5)),
        ("short_answer", [], accepted("x", match_case="yes")),
        ("short_answer", [], {"accepted": ["x"]}),
        ("short_answer", [], {"accepted": "x", "match_case": False}),
        ("written", options(2), {}),
        ("written", [], {"option": IDS[0]}),
    ],
    ids=lambda v: str(v)[:40],
)
def test_an_answer_that_does_not_fit_is_refused(
    refused, raw_question, raw_version, kind, given, answer
):
    refused(FITS, lambda: raw_version(raw_question(), kind=kind, options=given, answer=answer))


@pytest.mark.parametrize(
    ("constraint", "fields"),
    [
        ("questionversion_kind_is_known", {"kind": "essay"}),
        ("questionversion_difficulty_is_known", {"difficulty": "hard"}),
        ("questionversion_number_from_1", {"number": 0}),
    ],
)
def test_a_version_is_checked(refused, raw_question, raw_version, constraint, fields):
    refused(constraint, lambda: raw_version(raw_question(), **fields))


def test_a_number_is_used_once(refused, raw_question, raw_version):
    def twice():
        question = raw_question()
        raw_version(question)
        raw_version(question)

    refused("questionversion_number_key", twice)


@pytest.mark.parametrize("grade", [5, 13])
def test_the_grade_is_secondary(refused, raw_question, grade):
    refused("question_grade_6_to_12", lambda: raw_question(grade_number=grade))


def test_the_subject_is_active(world, refused, raw_question):
    with school_scope(world["school"].pk):
        Subject.objects.filter(pk=world["CHEM"].pk).update(is_active=False)
    refused("question_subject_is_active", raw_question)


@pytest.mark.parametrize(
    ("column", "value"),
    [
        ("subject", "PHYS"),
        ("author", "chem2"),
        ("grade_number", 9),
        ("created_at", timezone.now()),
    ],
)
def test_a_question_changes_only_by_being_archived(world, refused, raw_question, column, value):
    """As the owner, who may update every column."""
    with school_scope(world["school"].pk):
        rows = Question.objects.filter(pk=raw_question().pk)
        assert rows.update(archived_at=timezone.now()) == 1
        assert rows.update(archived_at=None) == 1
    refused("question_frozen", lambda: rows.update(**{column: world.get(value, value)}))


def test_rows_point_only_at_their_own_schools(world, refused, raw_question, raw_version):
    other = world["other"]
    with school_scope(other["school"].pk):
        image = ContentImage.objects.create(
            school=other["school"],
            content_type="image/png",
            sha256="0" * 64,
            width=1,
            height=1,
            uploaded_by=other["chem"],
        )
    world["theirs"] = other["chem"]
    refused("online_tests_question_author_id_same_school", lambda: raw_question(author="theirs"))
    refused(
        "online_tests_questionversionimage_image_id_same_school",
        lambda: QuestionVersionImage.objects.create(
            school=world["school"], version=raw_version(raw_question()), image=image
        ),
    )


@pytest.mark.parametrize(
    ("constraint", "fields"),
    [
        ("contentimage_type_is_known", {"content_type": "image/svg+xml"}),
        ("contentimage_size", {"width": 0}),
        ("contentimage_size", {"width": 5001, "height": 4000}),
    ],
)
def test_an_image_is_checked(world, refused, constraint, fields):
    given = {"content_type": "image/png", "width": 1, "height": 1, **fields}
    refused(
        constraint,
        lambda: ContentImage.objects.create(
            school=world["school"], sha256="0" * 64, uploaded_by=world["chem"], **given
        ),
    )


@pytest.mark.usefixtures("as_app_role")
class TestAsTheAppRole:
    @pytest.fixture
    def rows(self, world, raw_question, raw_version):
        with school_scope(world["school"].pk):
            version = raw_version(raw_question())
            image = ContentImage.objects.create(
                school=world["school"],
                content_type="image/png",
                sha256="0" * 64,
                width=1,
                height=1,
                uploaded_by=world["chem"],
            )
            QuestionVersionImage.objects.create(
                school=world["school"], version=version, image=image
            )

    @pytest.mark.parametrize(
        "sql",
        [
            "UPDATE online_tests_question SET grade_number = grade_number",
            "UPDATE online_tests_question SET author_id = author_id",
            "DELETE FROM online_tests_question",
            "UPDATE online_tests_questionversion SET answer = answer",
            "DELETE FROM online_tests_questionversion",
            "UPDATE online_tests_questionversionimage SET image_id = image_id",
            "DELETE FROM online_tests_questionversionimage",
            "UPDATE content_contentimage SET file = file",
            "DELETE FROM content_contentimage",
        ],
    )
    def test_nothing_is_edited_or_deleted(self, world, rows, sql):
        with pytest.raises(ProgrammingError, match="permission denied"):
            with school_scope(world["school"].pk):
                connection.cursor().execute(sql)

    def test_a_school_sees_nothing_of_anothers_bank(self, world, rows):
        models = (Question, QuestionVersion, QuestionVersionImage, ContentImage)
        with school_scope(world["school"].pk):
            assert [model.objects.count() for model in models] == [1, 1, 1, 1]
        with school_scope(world["other"]["school"].pk):
            assert [model.objects.count() for model in models] == [0, 0, 0, 0]


def test_the_audit_log_says_who_wrote_and_not_what(world, raw_question, raw_version):
    with school_scope(world["school"].pk):
        question = raw_question()
        version = raw_version(
            question,
            kind="short_answer",
            answer=accepted("Bí mật đáp án"),
            solution=text_document("Bí mật lời giải"),
            search_text="bi mat",
        )
        Question.objects.filter(pk=question.pk).update(archived_at=timezone.now())
        events = AuditEvent.objects.filter(target_table__startswith="online_tests_").order_by("id")
        made, written, archived = events
    assert (made.action, made.target_id) == ("insert", question.pk)
    assert made.details["author_id"] == world["chem"].pk
    assert made.details["subject_id"] == world["CHEM"].pk
    assert (written.action, written.target_id) == ("insert", version.pk)
    assert written.details["kind"] == "short_answer"
    assert not {"content", "options", "answer", "solution", "search_text"} & written.details.keys()
    assert "mật" not in str(written.details) and "bi mat" not in str(written.details)
    assert (archived.action, list(archived.details)) == ("update", ["archived_at"])
