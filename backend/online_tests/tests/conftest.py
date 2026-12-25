"""A School with a Science group (Chemistry, Physics), a Maths group, Art and Music in no group, its
people, and a question's body to send."""

from datetime import datetime, time, timedelta

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from accounts.models import Membership, RoleAssignment
from content.tests.pictures import FIGURE, PDB, block_nodes, picture
from grades.models import Gradebook, GradebookColumn
from grades.tests.conftest import (  # noqa: F401
    behind,
    lock_wait,
    profile_versions,
    second_conn,
)
from online_tests.attempts import end
from online_tests.models import (
    Attempt,
    AttemptAnswer,
    OnlineTest,
    OnlineTestClass,
    OnlineTestItem,
    OnlineTestStep,
    Question,
    QuestionVersion,
)
from schools.models import AssessmentProfileVersion, Enrollment, Student, Term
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


def block_document(ids):
    """Each subject block, over what `stored` gave: two in the text, one in a list, one in a
    table."""
    board, molecule, solid, labelled = block_nodes(ids["images"], ids["figures"], ids["files"])
    (line,) = text_document("Quan sát")["content"]
    row = {"type": "tableRow", "content": [{"type": "tableCell", "content": [labelled]}]}
    nodes = [
        {"type": "bulletList", "content": [{"type": "listItem", "content": [line, solid]}]},
        {"type": "table", "content": [row]},
    ]
    return {"v": 1, "type": "doc", "content": [line, board, molecule, *nodes]}


def blocks_of(document):
    """{kind: attributes} of the subject blocks anywhere in it."""
    found = {document["type"]: document["attrs"]} if document["type"] in BLOCK_KINDS else {}
    for node in document.get("content", []):
        found |= blocks_of(node)
    return found


BLOCK_KINDS = ("board", "molecule", "molecule3d", "labelledImage")


def shown_in(item, place):
    """The blocks of a question that a student is given, at a place of `blocks_in_a_test`."""
    if place in ("content", "solution"):
        return blocks_of(item[place])
    (blocks,) = filter(None, (blocks_of(option["content"]) for option in item["options"]))
    return blocks


def without_source(ids, place):
    """What a student is given of each block there."""
    ids = ids["option" if place == "statement" else place]
    common = {"v": 1, "alt": "Hình"}
    labels = [{"x": 0.5, "y": 0.5, "text": "Nhân"}]
    return {
        "board": {**common, "snapshot": ids["figures"]},
        "molecule": {**common, "snapshot": ids["images"]},
        "molecule3d": {**common, "snapshot": ids["images"]},
        "labelledImage": {**common, "image": ids["images"], "labels": labels},
    }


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
    """`upload("chem")`: POST a picture (the response); `what="figures"` or `"files"`."""

    def send(who, data=None, host=A, name="hinh.png", what="images", **extra):
        samples = {"images": picture(), "figures": FIGURE, "files": PDB}
        file = SimpleUploadedFile(name, samples[what] if data is None else data)
        return client_of(who, host).post(
            f"/api/content/{what}/", {"file": file}, HTTP_HOST=host, **extra
        )

    return send


@pytest.fixture
def see(client_of):
    """`see("chem2", 1)`: GET the image; `what="figures"` or `"files"`."""

    def get(who, pk, host=A, what="images"):
        return client_of(who, host).get(f"/api/content/{what}/{pk}/", HTTP_HOST=host)

    return get


@pytest.fixture
def stored(upload):
    """`stored("chem")`: one of each kind uploaded: {"images": 1, "figures": 1, "files": 1}."""

    def make(who="chem"):
        return {
            what: upload(who, what=what).json()["id"] for what in ("images", "figures", "files")
        }

    return make


@pytest.fixture
def made(call, body):
    """`made(kind="written", ...)`: a question saved by its author; what the API says of it."""

    def save(who="chem", **fields):
        response = call(who, "post", "questions/", body(**fields))
        assert response.status_code == 201, response.content
        return response.json()

    return save


@pytest.fixture
def blocks_in_a_test(world, scope, stored, made, body, open_test):
    """An open test, its second question, of the kind `asked`, with subject blocks in its content,
    in an option (or a statement) and in its solution: (test, {place: what `stored` gave}). Beside
    it one of `kind`."""

    def make(kind="written", asked="single_choice"):
        ids = {place: stored() for place in ("content", "option", "solution")}
        choices = body()["options"]
        choices[2]["content"] = block_document(ids["option"])
        statements = {"statements": dict.fromkeys("abcd", True)}
        keys = {"single_choice": {}, "true_false": {"kind": asked, "answer": statements}}
        question = made(
            content=block_document(ids["content"]),
            options=choices,
            solution=block_document(ids["solution"]),
            **keys[asked],
        )
        with scope():
            test = open_test(kinds=(kind,), status="draft")
            add_item(test, QuestionVersion.objects.get(question=question["id"]), 2)
            step(test, "published", world["chem"])
        return test, ids

    return make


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


@pytest.fixture
def scope(world):
    return lambda: school_scope(world["school"].pk)


@pytest.fixture
def opened(scope, open_test):
    """`opened(attempts=2)`: `open_test` in a scope of its own."""

    def make(**fields):
        with scope():
            return open_test(**fields)

    return make


@pytest.fixture
def mates(world):
    """Two more students who sign in: `mate` of 7A and `binh` of 7B."""
    school = world["school"]
    for name, klass in (("mate", "7A"), ("binh", "7B")):
        account = make_account(f"{name}@example.com", display_name=name.title())
        with school_scope(school.pk):
            world[name] = Membership.objects.create(school=school, account=account)
            pupil = make_student(school, name.title())
            enroll(school, pupil, world[klass])
            Student.objects.filter(pk=pupil.pk).update(membership=world[name])
    return world


@pytest.fixture
def start(call):
    """`start(test)`: the student starts it; what the API gives."""

    def post(test, who="student", code=201):
        response = call(who, "post", f"my-tests/{test.pk}/attempts/")
        assert response.status_code == code, response.content
        return response.json()

    return post


@pytest.fixture
def put(call):
    """`put(attempt, {"written": "Bài làm"}, seq=2)`: saves answers by the question's kind, from a
    device that has the answer before (`base`)."""

    def save(attempt, answers, seq=1, who="student", base=None):
        ids = {item["kind"]: item["id"] for item in attempt["items"]}
        rest = {"seq": seq, "base": seq - 1 if base is None else base}
        body = [{"item": ids[kind], "answer": a, **rest} for kind, a in answers.items()]
        return call(who, "put", f"my-attempts/{attempt['id']}/answers/", {"answers": body})

    return save


@pytest.fixture
def submit(call):
    def post(attempt, who="student", **body):
        return call(who, "post", f"my-attempts/{attempt['id']}/submit/", body)

    return post


@pytest.fixture
def move(world, scope):
    """`move()`: the student is in 7B from today."""

    def change():
        with scope():
            pupil = pupil_of(world)
            rows = Enrollment.objects.filter(student=pupil)
            rows.update(valid_to=TODAY - DAY, reason_ended="class_change")
            Enrollment.objects.create(
                school=world["school"],
                student=pupil,
                school_year=world["7B"].school_year,
                school_class=world["7B"],
                valid_from=TODAY,
                reason_started="class_change",
            )

    return change


@pytest.fixture
def queries_of(call):
    """`queries_of("chem", "get", path)`: how many queries the request takes."""

    def count(*request, **query):
        with CaptureQueriesContext(connection) as queries:
            response = call(*request, **query)
        assert response.status_code == 200, response.content
        return len(queries)

    return count


# --- marking, release and push --------------------------------------------------------------------


def sit(test, klass, student, answers):
    """A finished attempt with these answers by the question's kind, marked by the app. In a
    scope."""
    attempt = begin(test, klass, student)
    items = test.onlinetestitem_set.select_related("question_version")
    AttemptAnswer.objects.bulk_create(
        AttemptAnswer(
            school=test.school,
            attempt=attempt,
            item=item,
            answer=answers[item.question_version.kind],
            seq=1,
        )
        for item in items
        if item.question_version.kind in answers
    )
    end([attempt.pk], "student")
    attempt.refresh_from_db()
    return attempt


def _windows(test, opens_at, closes_at):
    with school_scope(test.school_id):
        windows = list(test.onlinetestclass_set.all())
    for window in windows:
        as_if(window, opens_at=timezone.now() + opens_at, closes_at=timezone.now() + closes_at)


def over(test):
    """Every window of the test is over."""
    _windows(test, -3 * HOUR, -HOUR)


def reopened(test):
    """And open again, as if it were earlier."""
    _windows(test, -HOUR, 3 * HOUR)


@pytest.fixture
def mark(call):
    """`mark(attempt, {"written": "2.5"}, comment="Tốt")`: a teacher marks questions of an attempt
    by their kind, from what the page shows unless `expected` is given."""

    def put(attempt, points, who="chem", comment="", **expected):
        page = f"tests/{attempt.test_id}/attempts/{attempt.pk}/"
        items = {item["kind"]: item for item in call("chem", "get", page).json()["items"]}
        marks = [
            {
                "item": items[kind]["id"],
                "points": value,
                "comment": comment,
                "expected": items[kind]["mark"] and items[kind]["mark"]["id"],
                **expected,
            }
            for kind, value in points.items()
        ]
        return call(who, "put", f"{page}marks/", {"marks": marks})

    return put


@pytest.fixture
def release(world, call):
    """`release(test, "7B", show_answers=True)`; `undo=True` withdraws it."""

    def post(test, klass="7A", who="chem", undo=False, show_answers=False, **query):
        path = f"tests/{test.pk}/classes/{world[klass].pk}/"
        path += "withdraw-release/" if undo else "release/"
        return call(who, "post", path, {} if undo else {"show_answers": show_answers}, **query)

    return post


@pytest.fixture
def chem_book(world, profile_versions, scope):  # noqa: F811
    """`chem_book(klass="7B", term="HK II")`: a draft gradebook as bare rows; its columns by (kind,
    index)."""

    def make(klass="7A", subject="CHEM", term="HK I"):
        school, klass = world["school"], world[klass]
        year = klass.school_year
        with scope():
            days = {"starts_on": year.ends_on - DAY, "ends_on": year.ends_on}
            book = Gradebook.objects.create(
                school=school,
                school_year=year,
                term=Term.objects.get_or_create(
                    school=school, school_year=year, name=term, defaults=days
                )[0],
                subject=world[subject],
                school_class=klass,
                profile_version=AssessmentProfileVersion.objects.get(level_kind="lower_secondary"),
                opened_by=world["chem"],
            )
            kinds = [("regular", 1), ("regular", 2), ("mid_term", 1), ("end_term", 1)]
            return {
                (kind, index): GradebookColumn.objects.create(
                    school=school, gradebook=book, kind=kind, index=index
                )
                for kind, index in kinds
            }

    return make
