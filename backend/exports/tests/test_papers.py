"""What a builder is given (docs/slices/4-slice-4.md): for `test` nothing that answers it, not even
read from the database."""

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext

from exports import papers, pictures, programs
from lessons.models import LessonVersion
from online_tests.models import OnlineTest

from .conftest import SECRET, text_document
from .samples import BULLET, board, every_node, formula, paragraph


@pytest.fixture
def read(scope):
    """`read(test, with_answers=True)`: the paper, and the SQL it took."""

    def make(test, **options):
        with scope(), CaptureQueriesContext(connection) as ran:
            paper = papers.of_test(OnlineTest.objects.get(pk=test.pk), **options)
        return paper, " ".join(query["sql"] for query in ran.captured_queries)

    return make


def said(paper):
    return " ".join(
        node["text"] for block in paper.body for node in papers.nodes(block) if "text" in node
    )


def test_a_test_alone_has_nothing_of_its_answers(marked_test, read):
    paper, sql = read(marked_test, with_answers=False)
    for asked in ("Đề bài 1", "Đề bài 4", "Phương án aaaaaaaa", "Không dùng tài liệu."):
        assert asked in said(paper), asked
    assert SECRET not in repr(paper)
    assert not {"Đáp án", "Lời giải", "Đúng", "Sai"} & set(said(paper).replace(":", " ").split())
    assert "Đáp án" not in said(paper) and "Lời giải" not in said(paper)
    assert paper.pictures == []
    for column in ("answer", "solution", "chapter", "reason", "comment"):
        assert f'"{column}"' not in sql, column


def test_with_the_answers_it_has_the_key_in_force(marked_test, read):
    paper, _ = read(marked_test, with_answers=True)
    text = said(paper)
    assert "Đáp án:  C" in text  # as corrected; the version's own key is B
    assert "a) Đúng, b) Sai, c) Đúng, d) Sai" in text
    assert f"{SECRET} 1,5 (không phân biệt chữ hoa, chữ thường)" in text
    assert text.count(f"{SECRET} lời giải") == 4
    assert [row.pk for row, _ in paper.pictures] == [marked_test.secret_picture]
    assert f"{SECRET} lý do" not in text


def test_the_options_are_lettered_and_the_points_said(marked_test, read):
    text = said(read(marked_test, with_answers=False)[0])
    assert "Câu 1 (0,5 điểm)" in text and "Câu 4 (0,5 điểm)" in text
    assert "B.  Phương án bbbbbbbb" in text and "d)  Phương án hhhhhhhh" in text


def test_a_lesson_is_read_whole(scope, written, stored):
    lesson = written(content=every_node(stored()), title="Axit", chapter="Chương 1")["id"]
    with scope():
        paper = papers.of_lesson(LessonVersion.objects.get(lesson=lesson))
    assert paper.title == "Axit" and "Chương 1" in paper.about
    # The image, the board, both molecules' picture (the same image) and the labelled one.
    assert len(paper.pictures) == 3
    assert sum(len(labels) for _, labels in paper.pictures) == 1
    assert len(paper.formulas) == 7
    # Of a block only its picture and its words are left.
    assert "metan" not in repr(paper) and "molfile" not in repr(paper)


def test_a_block_is_its_picture_and_nothing_of_its_data(scope, marked_block, read):
    with scope():
        content = marked_block.onlinetestitem_set.get().question_version.content
    assert str(content).count(SECRET) == 2
    paper, _ = read(marked_block, with_answers=False)
    assert len(paper.pictures) == 1 and "Hình" in repr(paper)
    assert SECRET not in repr(paper)


def test_the_bullet_pasted_from_word_is_one_of_ours(scope, written, upload):
    """Word has it at a number of its own Symbol font."""
    ids = {
        "images": upload("chem").json()["id"],
        "figures": upload("chem", board(BULLET).encode(), what="figures").json()["id"],
        "files": upload("chem", what="files").json()["id"],
    }
    content = every_node(ids)
    content["content"] += [paragraph(f"{BULLET} Nước"), formula(rf"\text{{{BULLET}}}")]
    lesson = written(content=content, title=f"{BULLET} Axit", chapter=BULLET)["id"]
    with scope():
        paper = papers.of_lesson(LessonVersion.objects.get(lesson=lesson))
        drawn = pictures.all_printed(paper.pictures)
    assert BULLET not in f"{paper}{[picture.content.decode('latin-1') for picture in drawn]}"
    assert paper.title == "• Axit" and "•" in paper.about
    assert "• Nước" in str(paper.body) and (r"\text{•}", True) in paper.formulas
    assert any("• bảng".encode() in picture.content for picture in drawn)


@pytest.mark.parametrize("limit", ["MAX_NODES", "MAX_PICTURES"])
def test_a_source_that_is_too_large_is_refused(monkeypatch, scope, written, stored, limit):
    monkeypatch.setattr(papers, limit, 2)
    lesson = written(content=every_node(stored()))["id"]
    with scope(), pytest.raises(programs.Failed, match="too_large"):
        papers.of_lesson(LessonVersion.objects.get(lesson=lesson))


def test_a_test_without_questions_is_only_its_heading(scope, raw_test, read):
    with scope():
        test = raw_test(items=0, instructions=text_document("Chưa có câu hỏi"))
    assert "Chưa có câu hỏi" in said(read(test, with_answers=True)[0])
