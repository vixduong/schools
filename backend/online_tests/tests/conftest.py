"""A School with a Science group (Chemistry, Physics), a Maths group, Art and Music in no group, its
people, and a question's body to send."""

from datetime import timedelta

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from django.utils import timezone

from accounts.models import Membership, RoleAssignment
from content.tests.pictures import picture
from grades.tests.conftest import behind, lock_wait, second_conn  # noqa: F401
from online_tests.models import Question, QuestionVersion
from schools.models import Student
from schools.tests.factories import (
    make_class,
    make_group,
    make_primary_class,
    make_student,
    make_subject,
    make_year,
)
from tenancy.rls import school_scope
from testing import A, B, enroll, make_account, sign_in

Role = RoleAssignment.Role
TODAY = timezone.localdate()
DAY = timedelta(days=1)
NAMES = (
    "admin",
    "board",
    "gl_science",
    "gl_maths",
    "homeroom",
    "chem",
    "chem2",
    "physics",
    "maths",
    "art",
    "art2",
    "primary",
    "student",
    "nobody",
)


def assign(school, membership, role, **scope):
    klass = scope.get("school_class")
    return RoleAssignment.objects.create(
        school=school,
        membership=membership,
        role=role,
        school_year=klass.school_year if klass else None,
        valid_from=TODAY - 30 * DAY,
        **scope,
    )


def text_document(*lines):
    return {
        "v": 1,
        "type": "doc",
        "content": [
            {"type": "paragraph", "content": [{"type": "text", "text": line}]} for line in lines
        ],
    }


def image_document(*ids, line="Quan sát hình"):
    images = [{"type": "image", "attrs": {"id": pk, "alt": "Bình tam giác"}} for pk in ids]
    return {"v": 1, "type": "doc", "content": [*text_document(line)["content"], *images]}


@pytest.fixture(autouse=True)
def _files(settings, tmp_path):
    """The files of this test, apart from the developer's own."""
    settings.MEDIA_ROOT = str(tmp_path)


@pytest.fixture
def world(schools):
    """`world["chem"]` is a Membership, `world["CHEM"]` a Subject, `world["7A"]` a class; `other` is
    the same of School B (a Chemistry teacher of its own)."""
    a, b = schools
    accounts = {n: make_account(f"{n}@example.com", display_name=n.title()) for n in NAMES}
    account_b = make_account("chem@b.example.com", display_name="Chem B")
    with school_scope(a.pk):
        m = {n: Membership.objects.create(school=a, account=accounts[n]) for n in NAMES}
        year = make_year(a)
        k7a, k7b = make_class(a, year, "7A"), make_class(a, year, "7B")
        k3a = make_primary_class(a, year)
        science, maths_group = make_group(a, "Khoa học"), make_group(a, "Toán")
        subjects = {
            "CHEM": make_subject(a, "CHEM", science),
            "PHYS": make_subject(a, "PHYS", science),
            "MATH": make_subject(a, "MATH", maths_group),
            "ART": make_subject(a, "ART"),
            "MUSIC": make_subject(a, "MUSIC"),
        }
        assign(a, m["admin"], Role.SCHOOL_ADMIN)
        assign(a, m["board"], Role.PRINCIPAL_BOARD)
        assign(a, m["gl_science"], Role.GROUP_LEADER, subject_group=science)
        assign(a, m["gl_maths"], Role.GROUP_LEADER, subject_group=maths_group)
        assign(a, m["homeroom"], Role.HOMEROOM_TEACHER, school_class=k7a)
        for name, code, klass in (
            ("chem", "CHEM", k7a),
            ("chem2", "CHEM", k7b),
            ("physics", "PHYS", k7a),
            ("maths", "MATH", k7a),
            ("art", "ART", k7a),
            ("art2", "MUSIC", k7a),
            ("primary", "CHEM", k3a),
        ):
            assign(a, m[name], Role.SUBJECT_TEACHER, subject=subjects[code], school_class=klass)
        pupil = make_student(a)
        enroll(a, pupil, k7a)
        Student.objects.filter(pk=pupil.pk).update(membership=m["student"])
    with school_scope(b.pk):
        chem_b = Membership.objects.create(school=b, account=account_b)
        subject_b = make_subject(b, "CHEM", make_group(b, "Khoa học"))
        assign(b, chem_b, Role.SUBJECT_TEACHER, subject=subject_b, school_class=make_class(b))
    return {
        "school": a,
        "other": {"school": b, "chem": chem_b, "CHEM": subject_b},
        "7A": k7a,
        **subjects,
        **m,
    }


@pytest.fixture
def client_of(world):
    """`client_of("chem")`, signed in once; `client_of("chem", B)` is School B's teacher."""
    signed_in = {}

    def get(name, host=A):
        if (name, host) not in signed_in:
            domain = "b.example.com" if host == B else "example.com"
            signed_in[name, host] = sign_in(host, f"{name}@{domain}")
        return signed_in[name, host]

    return get


@pytest.fixture
def call(client_of):
    """`call("chem", "get", "questions/", subject=1)`: under /api/online-tests/."""

    def request(who, method, path, body=None, host=A, **query):
        client = client_of(who, host)
        url = f"/api/online-tests/{path}"
        if method == "get":
            return client.get(url, query, HTTP_HOST=host)
        return client.post(url, body or {}, content_type="application/json", HTTP_HOST=host)

    return request


@pytest.fixture
def upload(client_of):
    """`upload("chem")`: POST a picture (the response)."""

    def send(who, data=None, host=A, name="hinh.png", **extra):
        file = SimpleUploadedFile(name, picture() if data is None else data)
        return client_of(who, host).post(
            "/api/content/images/", {"file": file}, HTTP_HOST=host, **extra
        )

    return send


@pytest.fixture
def see(client_of):
    """`see("chem2", 1)`: GET the image."""

    def get(who, pk, host=A):
        return client_of(who, host).get(f"/api/content/images/{pk}/", HTTP_HOST=host)

    return get


@pytest.fixture
def made(call, body):
    """`made(kind="written", ...)`: a question saved by its author; what the API says of it."""

    def save(who="chem", **fields):
        response = call(who, "post", "questions/", body(**fields))
        assert response.status_code == 201, response.content
        return response.json()

    return save


@pytest.fixture
def body(world):
    """A Chemistry question of four options, the second right, with any field replaced."""

    def make(**fields):
        return {
            "subject": world["CHEM"].pk,
            "grade_number": 8,
            "kind": "single_choice",
            "chapter": "Axit",
            "difficulty": "know",
            "content": text_document("Chất nào là axit?"),
            "options": [{"id": n, "content": text_document(f"Chất {n}")} for n in "abcd"],
            "answer": {"option": "b"},
            "solution": text_document("Vì có ion H+"),
            **fields,
        }

    return make


@pytest.fixture
def raw_question(world):
    """A question as a bare row, with one version: `raw_question(archived_at=...)`. In a scope."""

    def make(author="chem", subject="CHEM", **fields):
        question = Question.objects.create(
            school=world["school"],
            subject=world[subject],
            author=world[author],
            **{"grade_number": 8, **fields},
        )
        return question

    return make


@pytest.fixture
def raw_version(world):
    """A version as a bare row, past the views. In a scope."""

    def make(question, number=1, **fields):
        return QuestionVersion.objects.create(
            school=world["school"],
            question=question,
            **{
                "number": number,
                "kind": "written",
                "difficulty": "know",
                "content": text_document("Bí mật đề"),
                "made_by": world["chem"],
                **fields,
            },
        )

    return make
