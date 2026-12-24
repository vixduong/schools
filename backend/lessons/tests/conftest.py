"""The question bank's School and people, with four more students, and lessons as bare rows."""

import pytest

from accounts.models import Membership, RoleAssignment
from grades.tests.conftest import lock_wait, second_conn  # noqa: F401
from lessons.models import Lesson, LessonPublication, LessonShare, LessonVersion
from online_tests.tests.conftest import (  # noqa: F401
    DAY,
    TODAY,
    Role,
    _files,
    assign,
    client_of,
    see,
    stored,
    text_document,
    upload,
    world,
)
from schools.models import Enrollment, GuardianLink, Student
from schools.tests.factories import make_student
from tenancy.rls import school_scope
from testing import A, enroll, make_account


def told(response):
    return response.status_code, response.json()


def ids(response):
    assert response.status_code == 200, response.content
    found = response.json()
    return [row["id"] for row in (found["results"] if isinstance(found, dict) else found)]


def end_teaching(world, name="chem"):  # noqa: F811
    with school_scope(world["school"].pk):
        RoleAssignment.objects.filter(membership=world[name]).update(valid_to=TODAY - DAY)


@pytest.fixture
def pupils(world):  # noqa: F811
    """Beside `student` of 7A: `binh` of 7B; `moved`, from 7A to 7B today; `left`, out of 7A and the
    School since yesterday; `resting`, whose year in 7A ended yesterday with no other begun; and
    `guardian` of the student."""
    school, yesterday = world["school"], TODAY - DAY
    for name in ("binh", "moved", "left", "resting", "guardian"):
        account = make_account(f"{name}@example.com", display_name=name.title())
        with school_scope(school.pk):
            world[name] = Membership.objects.create(school=school, account=account)
    with school_scope(school.pk):
        for name, klass, ended in (
            ("binh", "7B", None),
            ("moved", "7A", "class_change"),
            ("left", "7A", "transfer_out"),
            ("resting", "7A", "year_end"),
        ):
            pupil = make_student(school, name.title())
            period = enroll(school, pupil, world[klass])
            Student.objects.filter(pk=pupil.pk).update(membership=world[name])
            if ended:
                Enrollment.objects.filter(pk=period.pk).update(
                    valid_to=yesterday, reason_ended=ended
                )
            if name == "moved":
                Enrollment.objects.create(
                    school=school,
                    student=pupil,
                    school_year=world["7B"].school_year,
                    school_class=world["7B"],
                    valid_from=TODAY,
                    reason_started="class_change",
                )
        GuardianLink.objects.create(
            school=school,
            membership=world["guardian"],
            student=Student.objects.get(membership=world["student"]),
            relation=GuardianLink.Relation.MOTHER,
            valid_from=TODAY - 30 * DAY,
        )
    return world


@pytest.fixture
def call(client_of):  # noqa: F811
    """`call("chem", "get", "lessons/", subject=1)`: under /api/."""

    def request(who, method, path, body=None, host=A, **query):
        client = client_of(who, host)
        if method == "get":
            return client.get(f"/api/{path}", query, HTTP_HOST=host)
        send = getattr(client, method)
        return send(f"/api/{path}", body or {}, content_type="application/json", HTTP_HOST=host)

    return request


@pytest.fixture
def body(world):  # noqa: F811
    """A Chemistry lesson for Grade 7, with any field replaced."""

    def make(**fields):
        return {
            "subject": world["CHEM"].pk,
            "grade_number": 7,
            "title": "Axit và bazơ",
            "chapter": "Chương 1",
            "content": text_document("Axit làm quỳ tím hoá đỏ."),
            **fields,
        }

    return make


@pytest.fixture
def scope(world):  # noqa: F811
    return lambda: school_scope(world["school"].pk)


@pytest.fixture
def written(call, body):
    """`written(title="...")`: a lesson saved by its author; what the API says of it."""

    def save(who="chem", **fields):
        response = call(who, "post", "lessons/", body(**fields))
        assert response.status_code == 201, response.content
        return response.json()

    return save


@pytest.fixture
def saved(call, body):
    """`saved(lesson, expected=1, title="...")`: the author's next version."""

    def save(lesson, expected=1, who="chem", **fields):
        sent = body(expected=expected, **fields)
        response = call(who, "post", f"lessons/{lesson['id']}/versions/", sent)
        assert response.status_code == 201, response.content
        return response.json()

    return save


@pytest.fixture
def publish(world, call):  # noqa: F811
    """`publish(lesson, version=2, classes=("7A",))`: the response."""

    def send(lesson, version=1, classes=("7A",), who="chem", **fields):
        sent = {"classes": [world[name].pk for name in classes], "version": version, **fields}
        return call(who, "post", f"lessons/{lesson['id']}/publish/", sent)

    return send


@pytest.fixture
def withdraw(world, call):  # noqa: F811
    def send(lesson, classes=("7A",), who="chem"):
        sent = {"classes": [world[name].pk for name in classes]}
        return call(who, "post", f"lessons/{lesson['id']}/withdraw/", sent)

    return send


@pytest.fixture
def raw_lesson(world):  # noqa: F811
    """A lesson as a bare row: `raw_lesson(archived_at=...)`. In a scope."""

    def make(author="chem", subject="CHEM", **fields):
        return Lesson.objects.create(
            school=world["school"],
            subject=world[subject],
            author=world[author],
            **{"grade_number": 7, **fields},
        )

    return make


@pytest.fixture
def raw_version(world):  # noqa: F811
    """A version as a bare row, past the views. In a scope."""

    def make(lesson, number=1, **fields):
        return LessonVersion.objects.create(
            school=world["school"],
            lesson=lesson,
            **{
                "number": number,
                "title": "Axit",
                "content": text_document("Bí mật bài"),
                "made_by": world["chem"],
                **fields,
            },
        )

    return make


@pytest.fixture
def raw_publication(world):  # noqa: F811
    """A version given to a class as a bare row, by the lesson's author from today on. In a
    scope."""

    def make(version, klass="7A", **fields):
        return LessonPublication.objects.create(
            school=world["school"],
            **{
                "lesson": version.lesson,
                "version": version,
                "school_class": world[klass] if isinstance(klass, str) else klass,
                "visible_from": TODAY,
                "by": version.lesson.author,
                **fields,
            },
        )

    return make


@pytest.fixture
def raw_share(world):  # noqa: F811
    """A version shared as a bare row, by the lesson's author. In a scope."""

    def make(version, **fields):
        return LessonShare.objects.create(
            school=world["school"],
            **{
                "lesson": version.lesson,
                "version": version,
                "by": version.lesson.author,
                **fields,
            },
        )

    return make
