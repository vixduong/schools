"""The bank's and the lessons' world, a test whose every secret has a mark of its own, and exports
as the API and the worker make them."""

import os

import pytest
from django.core.management import call_command

from exports.models import Export
from lessons.tests.conftest import (  # noqa: F401
    _files,
    body,
    call,
    client_of,
    end_teaching,
    publish,
    pupils,
    saved,
    scope,
    see,
    stored,
    text_document,
    upload,
    world,
    written,
)
from online_tests.models import KeyCorrection
from online_tests.tests.conftest import (  # noqa: F401
    CHOICE,
    KINDS,
    add_item,
    image_document,
    raw_question,
    raw_test,
    raw_version,
    step,
)

# What only who asks for the answers may be given. Every one holds this.
SECRET = "BIMAT"


def need(what, variable):
    """Skip without it, but fail where it must be there (CI, the container of the README)."""
    message = f"these tests need {what} (backend/README.md)"
    if os.environ.get(variable):
        pytest.fail(message)
    pytest.skip(message)


@pytest.fixture
def marked_test(world, scope, stored, raw_test, raw_question, raw_version):  # noqa: F811
    """A published test of each kind of question. Its keys, solutions, a corrected key, that
    correction's reason, and what stands beside a question in the bank hold `SECRET`."""
    secret_picture = stored()["images"]
    solution = image_document(secret_picture, line=f"{SECRET} lời giải")
    solution["content"][-1]["attrs"]["alt"] = f"{SECRET} hình của lời giải"
    with scope():
        test = raw_test(
            items=0,
            title="Kiểm tra 45 phút",
            instructions=text_document("Không dùng tài liệu."),
        )
        for position, (kind, fields) in enumerate(KINDS.items(), 1):
            version = raw_version(
                raw_question(),
                kind=kind,
                chapter=f"{SECRET} chương",
                content=text_document(f"Đề bài {position}: nước là gì?"),
                solution=solution,
                **fields,
            )
            add_item(test, version, position, "0.5")
        step(test, "published", world["chem"])
        KeyCorrection.objects.create(
            school=test.school,
            item=test.onlinetestitem_set.get(question_version__kind="single_choice"),
            answer={"option": CHOICE[2]},
            reason=f"{SECRET} lý do",
            by=world["chem"],
        )
        test.refresh_from_db()
    test.secret_picture = secret_picture
    return test


@pytest.fixture
def ask(call):  # noqa: F811
    """`ask("chem", "lesson", 1, "docx")`: the response."""

    def post(who, kind, pk, form="pdf", **fields):
        return call(who, "post", "exports/", {"kind": kind, "format": form, "id": pk, **fields})

    return post


@pytest.fixture
def row(scope):  # noqa: F811
    """`row(1)`: the export as it is stored now."""

    def read(pk):
        with scope():
            return Export.objects.select_related("lesson_version").get(pk=pk)

    return read


def work():
    """The real worker, over everything queued."""
    call_command("db_worker", batch=True, reload=False, startup_delay=False, interval=0)


def body_of(response):
    return b"".join(response.streaming_content)
