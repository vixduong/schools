"""A School with a Science group (Chemistry, Physics), a Maths group, Art and Music in no group, its
people, and a question's body to send."""

from datetime import datetime, time, timedelta

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection
from django.utils import timezone

from accounts.models import Membership, RoleAssignment
from content.tests.pictures import picture
from grades.tests.conftest import behind, lock_wait, second_conn  # noqa: F401
from online_tests.models import (
    Attempt,
    OnlineTest,
    OnlineTestClass,
    OnlineTestItem,
    OnlineTestStep,
    Question,
    QuestionVersion,
)
from schools.models import Student, Term
from schools.tests.factories import (
    make_class,
    make_group,
    make_primary_class,
    make_student,
    make_subject,
    make_year,
)
from tenancy.rls import school_scope
from testing import A, B, enroll, make_account, owner_role, sign_in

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
        term = Term.objects.create(
            school=a,
            school_year=year,
            name="HK I",
            starts_on=TODAY - 30 * DAY,
            ends_on=TODAY + 60 * DAY,
        )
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
        k7a_b = make_class(b)
        assign(b, chem_b, Role.SUBJECT_TEACHER, subject=subject_b, school_class=k7a_b)
    return {
        "school": a,
        "other": {"school": b, "chem": chem_b, "CHEM": subject_b, "7A": k7a_b},
        "7A": k7a,
        "7B": k7b,
        "term": term,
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
        send = getattr(client, method)
        return send(url, body or {}, content_type="application/json", HTTP_HOST=host)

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


# --- online tests -----------------------------------------------------------------------------


def at(days, hour=8, minute=0):
    """That hour of the School's clock, so many days from today."""
    return datetime.combine(TODAY + days * DAY, time(hour, minute), timezone.get_current_timezone())


@pytest.fixture
def raw_test(world, raw_question, raw_version):
    """A test as bare rows, brought to `status` by its steps: a draft of Chemistry for Grade 7 with
    one question, given to 7A tomorrow from 8 to 10. In a scope."""

    def make(kind="regular", status="draft", items=1, classes=("7A",), **fields):
        test = OnlineTest.objects.create(
            school=world["school"],
            **{
                "title": "Bài 1",
                "subject": world["CHEM"],
                "grade_number": 7,
                "term": world["term"],
                "kind": kind,
                "author": world["chem"],
                "minutes": 45,
                "attempts": 1,
                **fields,
            },
        )
        for position in range(1, items + 1):
            add_item(test, raw_version(raw_question()), position)
        for name in classes:
            give(test, world[name])
        path = PATHS.get(kind, ["draft"])
        for reached in path[1 : path.index(status) + 1]:
            by = world["gl_science" if reached == "approved" else "chem"]
            step(test, reached, by, "Lý do" if reached == "withdrawn" else "")
        test.refresh_from_db()
        return test

    return make


PERIODIC = ["draft", "submitted", "approved", "published", "withdrawn"]
PATHS = {
    "regular": ["draft", "published", "withdrawn"],
    "mid_term": PERIODIC,
    "end_term": PERIODIC,
}


def add_item(test, version, position=1, points="1"):
    return OnlineTestItem.objects.create(
        school=test.school, test=test, question_version=version, position=position, points=points
    )


def give(test, klass, opens_at=None, closes_at=None):
    return OnlineTestClass.objects.create(
        school=test.school,
        test=test,
        school_class=klass,
        opens_at=opens_at or at(1, 8),
        closes_at=closes_at or at(1, 10),
    )


def step(test, status, by, comment=""):
    return OnlineTestStep.objects.create(
        school=test.school, test=test, to_status=status, by=by, comment=comment
    )


# --- attempts ---------------------------------------------------------------------------------

SECOND = timedelta(seconds=1)
MINUTE = timedelta(minutes=1)
HOUR = timedelta(hours=1)


def options(*ids):
    return [{"id": pk, "content": text_document(f"Phương án {pk}")} for pk in ids]


# One question of each kind, with ids and a key of our own; no key and no solution may reach a
# student, and each holds the word BIMAT.
CHOICE = ("aaaaaaaa", "bbbbbbbb", "cccccccc", "dddddddd")
STATEMENTS = ("eeeeeeee", "ffffffff", "gggggggg", "hhhhhhhh")
KINDS = {
    "single_choice": {"options": options(*CHOICE), "answer": {"option": "bbbbbbbb"}},
    "true_false": {
        "options": options(*STATEMENTS),
        "answer": {"statements": dict(zip(STATEMENTS, (True, False, True, False), strict=True))},
    },
    "short_answer": {"answer": {"accepted": ["BIMAT 1,5"], "match_case": False}},
    "written": {},
}
POINTS = {"single_choice": "0.05", "true_false": "2", "short_answer": "1.5", "written": "3"}


@pytest.fixture
def open_test(world, raw_test, raw_question, raw_version):
    """A published test of one question of each kind, open to 7A since an hour and for three more.
    In a scope."""

    def make(classes=("7A",), kinds=tuple(KINDS), status="published", window=None, **fields):
        test = raw_test(items=0, classes=(), **fields)
        for position, kind in enumerate(kinds, 1):
            content = text_document(f"Câu {kind}")
            solution = text_document("BIMAT lời giải")
            version = raw_version(
                raw_question(), kind=kind, content=content, solution=solution, **KINDS[kind]
            )
            add_item(test, version, position, POINTS[kind])
        now = timezone.now()
        for name in classes:
            if name == "7B":  # the author teaches it too, from now on
                assign(
                    world["school"],
                    world["chem"],
                    Role.SUBJECT_TEACHER,
                    subject=world["CHEM"],
                    school_class=world["7B"],
                )
            give(test, world[name], *(window or (now - HOUR, now + 3 * HOUR)))
        if status != "draft":
            step(test, "published", world["chem"])
        if status == "withdrawn":
            step(test, "withdrawn", world["chem"], "Lý do")
        test.refresh_from_db()
        return test

    return make


def pupil_of(world, name="student"):
    return Student.objects.get(membership=world[name])


def begin(test, klass, student, **fields):
    """An attempt as a bare row, past the views. In a scope."""
    layout = [
        {"item": item.pk, "options": [o["id"] for o in item.question_version.options]}
        for item in test.onlinetestitem_set.order_by("position")
    ]
    attempt = Attempt.objects.create(
        school=test.school,
        test=test,
        school_class=klass,
        student=student,
        **{"layout": layout, **fields},
    )
    attempt.refresh_from_db()
    return attempt


def item_of(test, kind):
    return test.onlinetestitem_set.get(question_version__kind=kind)


def as_if(row, **fields):
    """The clock cannot be moved, so the row is: its times are written with the triggers off, as
    the owner of the tables."""
    table = row._meta.db_table
    with owner_role(), school_scope(row.school_id), connection.cursor() as cursor:
        cursor.execute(f"ALTER TABLE {table} DISABLE TRIGGER USER")
        assert type(row).objects.filter(pk=row.pk).update(**fields) == 1
        cursor.execute(f"ALTER TABLE {table} ENABLE TRIGGER USER")
    for name, value in fields.items():
        setattr(row, name, value)


def past_deadline(attempt, seconds):
    """That attempt, so many seconds past its deadline."""
    deadline = timezone.now() - seconds * SECOND
    as_if(attempt, started_at=deadline - 45 * MINUTE, deadline=deadline)
