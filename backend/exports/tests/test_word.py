"""The Word file of a lesson and of a test, opened as the ZIP it is: equations Word can edit, every
block, and nothing that answers a test in any part of it. Pandoc is not on every machine: skipped
without it, unless PANDOC_REQUIRED is set (CI; README.md says how to run these in a container)."""

import io
import re
import sys
import tempfile
import zipfile
from xml.etree import ElementTree

import pytest
from PIL import Image

from exports import formulas, papers, pictures, programs, word
from lessons.models import LessonVersion
from online_tests.models import OnlineTest
from report_cards import pdf as card_pdf

from .conftest import SECRET, need
from .samples import (
    FORMULAS,
    HOSTILE,
    SCIENCE,
    SCREEN_ONLY,
    UNREADABLE,
    VIETNAMESE,
    board,
    every_node,
    formula,
    paragraph,
)

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


@pytest.fixture
def pandoc():
    if not (word.available() and formulas.node() and card_pdf.available()):
        need("Pandoc (PANDOC_PATH), poppler, Node and Pango", "PANDOC_REQUIRED")


@pytest.fixture
def lesson_paper(scope, written):
    def make(content, **fields):
        lesson = written(content=content, **fields)["id"]
        with scope():
            return papers.of_lesson(LessonVersion.objects.get(lesson=lesson))

    return make


def parts(content):
    with zipfile.ZipFile(io.BytesIO(content)) as archive:
        assert archive.testzip() is None
        return {name: archive.read(name) for name in archive.namelist()}


def words(xml):
    """The text of each paragraph, an equation's too."""
    lines = re.findall(r"<w:p[ >].*?</w:p>", xml, re.DOTALL)
    return ["".join(re.findall(r"<[wm]:t(?: [^>]*)?>([^<]*)</[wm]:t>", line)) for line in lines]


def test_what_pandoc_is_given_is_text_and_our_pictures(lesson_paper, stored):
    paper = lesson_paper(every_node(stored()), title=HOSTILE)
    unread = [None] * len(paper.formulas)
    given = word.document(paper, unread, [word.Picture(b"x", "image/png", 2, 1)] * 3, set())
    kinds = set(re.findall(r"'t': '(\w+)'", str(given)))
    assert not kinds & {"RawBlock", "RawInline", "Cite", "Note"}
    images = re.findall(r"\[\['', \[\], \[\['width'.*?\], \['(.*?)', ''\]\]", str(given))
    assert len(images) == 5 and set(images) == {"data:image/png;base64,eA=="}


def test_the_file_has_equations_and_every_block(pandoc, lesson_paper, stored):
    content = every_node(stored())
    content["content"].append(formula(SCREEN_ONLY))
    made = parts(word.build(lesson_paper(content, title="Axit và bazơ", chapter="Chương 1")))
    xml = made["word/document.xml"].decode()
    lines = words(xml)
    assert xml.count("<m:oMath>") == 1 + len(FORMULAS)
    assert "<m:f>" in xml and "<m:rad>" in xml
    equations = "".join(re.findall(r"<m:t[^>]*>([^<]*)</m:t>", xml))
    assert "Quãng đường đi được" in equations and "≠" in equations and "FeCl" in equations
    assert "vphantom" not in xml and "smash" not in xml
    said = " ".join(lines).replace("&lt;", "<").replace("&gt;", ">")
    for expected in (
        "Axit và bazơ",
        "Chương 1",
        "Phần thứ nhất",
        VIETNAMESE,
        "<script>alert(1)</script>",
        "Mục một",
        "Nước",
        "Ghi nhớ",
        "Điều cần nhớ",
        "1. Nhân",
        "(example.com)",
        f"Công thức viết chưa đúng: {UNREADABLE}",
        f"Word không ghi được công thức này: {SCREEN_ONLY}",
    ):
        assert expected in said, expected
    assert "<w:tblBorders>" in made["word/styles.xml"].decode()
    pictures = {n: d for n, d in made.items() if n.startswith("word/media/")}
    assert len(pictures) == 3
    assert {Image.open(io.BytesIO(data)).format for data in pictures.values()} == {"PNG"}
    assert xml.count("<pic:pic") == 5
    assert xml.count('descr="Hình"') == 4 and 'descr="Bình tam giác"' in xml
    assert "data:" not in xml


@pytest.mark.parametrize("with_answers", [False, True])
def test_no_answer_is_in_any_part_of_a_test_alone(pandoc, scope, marked_test, with_answers):
    with scope():
        paper = papers.of_test(OnlineTest.objects.get(pk=marked_test.pk), with_answers=with_answers)
    made = parts(word.build(paper))
    told = [name for name, data in made.items() if SECRET.encode() in data or SECRET in name]
    assert told == (["word/document.xml"] if with_answers else [])
    media = [name for name in made if name.startswith("word/media/")]
    assert len(media) == (1 if with_answers else 0)
    assert any(
        "Đề bài 1: nước là gì?" in line for line in words(made["word/document.xml"].decode())
    )
    core = made["docProps/core.xml"].decode()
    assert "Kiểm tra 45 phút" in core and "Chem" not in core
    assert "<dc:creator></dc:creator>" in core


def test_a_blocks_data_is_in_no_part_of_the_file(pandoc, scope, marked_block):
    with scope():
        paper = papers.of_test(OnlineTest.objects.get(pk=marked_block.pk), with_answers=False)
    made = parts(word.build(paper))
    assert len([name for name in made if name.startswith("word/media/")]) == 1
    assert not [name for name, data in made.items() if SECRET.encode() in data]


def test_a_picture_shown_too_often_is_too_large(monkeypatch):
    """Word is given it anew at each place."""
    shown = {"type": "picture", "attrs": {"alt": "", "labels": [], "picture": 0}}
    paper = papers.Paper("", "", [shown] * 20)
    made = [word.Picture(bytes(100), "image/png", 1, 1)]
    monkeypatch.setattr(pictures, "all_printed", lambda asked: made)
    monkeypatch.setattr(pictures, "MAX_BYTES", 1000)
    monkeypatch.setattr(word, "convert", lambda tree: (b"", set()))
    monkeypatch.setattr(word, "_finished", lambda made: made)
    with pytest.raises(programs.Failed, match="too_large"):
        word.build(paper)


def test_a_picture_in_a_table_is_no_wider_than_its_cell():
    """What stands out of it is cut off; the page is 17 cm within its margins."""
    shown = {"type": "picture", "attrs": {"alt": "", "labels": [], "picture": 0}}
    listed = {"type": "bulletList", "content": [{"type": "listItem", "content": [shown]}]}
    cell = {"type": "tableCell", "content": [shown, listed]}
    large, small = (word.Picture(b"x", "image/png", width, 1) for width in (16, 3))

    def widths(picture, cells):
        table = {"type": "table", "content": [{"type": "tableRow", "content": cells}]}
        given = str(word.document(papers.Paper("", "", [shown, table]), [], [picture], set()))
        return [float(width) for width in re.findall(r"'width', '([\d.]+)cm'", given)]

    body, *cells = widths(large, [cell, cell])
    assert body == 16 and len(cells) == 4
    assert cells[0] < 8.5 and cells[1] < cells[0] - 1  # a list is indented
    assert widths(small, [cell, cell]) == [3] * 5
    # Nine columns leave a list in a cell no room: Word opens no picture of no width.
    narrow = widths(large, [cell] * 9)[1:]
    assert len(narrow) == 18 and min(narrow) >= 0.5


def test_the_page_is_a4_and_the_language_vietnamese(pandoc):
    """As the PDF's page; Pandoc names no size, and English as what the spelling is checked by."""
    cell = {"type": "tableCell", "content": [papers.paragraph(papers.text("Nước"))]}
    table = {"type": "table", "content": [{"type": "tableRow", "content": [cell] * 3}]}
    made = parts(word.build(papers.Paper("Đề", "Hoá học", [table])))
    document = ElementTree.fromstring(made["word/document.xml"])
    (page,) = document.iter(f"{W}sectPr")
    # In the order of the schema: Word may refuse a file with another.
    order = ("footnotePr", "pgSz", "pgMar", "cols", "docGrid")
    names = [child.tag.removeprefix(W) for child in page]
    assert names == [name for name in order if name in names] and {"pgSz", "pgMar"} <= {*names}
    size, margins = page.find(f"{W}pgSz"), page.find(f"{W}pgMar")
    assert (size.get(f"{W}w"), size.get(f"{W}h")) == ("11906", "16838")  # twentieths of a point
    assert {margins.get(f"{W}{side}") for side in ("top", "right", "bottom", "left")} == {"1134"}
    columns = [int(column.get(f"{W}w")) for column in document.iter(f"{W}gridCol")]
    assert len(columns) == 3 and abs(sum(columns) - (11906 - 2 * 1134)) <= 3
    assert re.findall(r'<w:lang w:val="([^"]*)"', made["word/styles.xml"].decode()) == ["vi-VN"]


def test_a_formula_that_pandoc_still_cannot_read_fails_the_build(monkeypatch):
    monkeypatch.setattr(word, "convert", lambda tree: (b"", {"x"}))
    monkeypatch.setattr(word, "_finished", lambda made: made)
    with pytest.raises(programs.Failed, match="failed"):
        word.build(papers.Paper("", ""))


def test_each_board_is_in_its_own_place(pandoc):
    def board(width, colour):
        svg = (
            f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} 100">'
            f'<rect width="{width}" height="100" fill="{colour}"/></svg>'
        )
        return word.Picture(svg.encode(), "image/svg+xml", width / 40, 2.5)

    given = [board(400, "red"), word.Picture(b"as it was", "image/png", 1, 1), board(100, "blue")]
    made = word._as_pixels(given)
    assert made[1] == given[1]
    wide, square = (Image.open(io.BytesIO(made[n].content)).convert("RGB") for n in (0, 2))
    assert round(wide.width / wide.height) == 4 and round(square.width / square.height) == 1
    assert wide.getpixel((20, 20)) == (255, 0, 0) and square.getpixel((20, 20)) == (0, 0, 255)


def test_a_boards_picture_shows_its_words(pandoc, lesson_paper, upload):
    """An SVG drawn as pixels with our fonts: dark where the letters are."""
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100">'
        '<text x="10" y="60" font-size="40" font-family="Arial">Đỉnh Ặ</text></svg>'
    ).encode()
    figure = upload("chem", svg, what="figures").json()["id"]
    image = upload("chem").json()["id"]
    ids = {"images": image, "figures": figure, "files": upload("chem", what="files").json()["id"]}
    made = parts(word.build(lesson_paper(every_node(ids))))
    drawn = [Image.open(io.BytesIO(d)) for n, d in made.items() if n.startswith("word/media/")]
    (board,) = [image for image in drawn if round(image.width / image.height, 1) == 2.0]
    dark = board.convert("L").point(lambda v: v < 128 and 255)
    left, _, right, _ = dark.getbbox()
    assert left / board.width < 0.15 and right / board.width > 0.6


def test_a_boards_letters_of_science_are_drawn(pandoc):
    """Each its own shape: a letter that the fonts lack is the same empty box."""

    def label(letter):
        svg = (
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">'
            f'<text x="10" y="80" font-size="80">{letter}</text></svg>'
        )
        return pictures._figure(svg.encode())

    letters = SCIENCE.split()
    made = word._as_pixels([label(letter) for letter in letters])
    assert len({picture.content for picture in made}) == len(letters)


def test_only_a_boards_letters_are_ours_to_print(pandoc, lesson_paper, upload):
    """The words are drawn by the fonts of who opens the file."""

    def paper(label):
        ids = {
            "images": upload("chem").json()["id"],
            "figures": upload("chem", board(label).encode(), what="figures").json()["id"],
            "files": upload("chem", what="files").json()["id"],
        }
        content = every_node(ids)
        content["content"] += [paragraph("✅ 水"), formula(r"\text{水}")]
        return lesson_paper(content)

    made = parts(word.build(paper("a")))
    assert "✅ 水" in " ".join(words(made["word/document.xml"].decode()))
    with pytest.raises(programs.Failed, match="letters_not_printed") as failed:
        word.build(paper("火 a 火"))
    assert failed.value.letters == "火"


def test_the_letters_of_science_are_in_the_text(pandoc, lesson_paper):
    content = [paragraph(SCIENCE), formula(rf"\text{{{SCIENCE}}}")]
    made = parts(word.build(lesson_paper({"v": 1, "type": "doc", "content": content})))
    said = " ".join(words(made["word/document.xml"].decode())).replace("\xa0", " ")
    assert said.count(SCIENCE) == 2


def pictured(address):
    image = {"t": "Image", "c": [["", [], []], [{"t": "Str", "c": "hình"}], [address, ""]]}
    return {"meta": {}, "blocks": [{"t": "Para", "c": [image]}]}


@pytest.mark.parametrize("address", ["{}", "file://{}", "../real.png", "http://localhost:1/x.png"])
def test_pandoc_reads_no_file_and_no_address(pandoc, tmp_path, monkeypatch, address):
    """Were an address of ours ever another's. The picture is there and is one: only the sandbox
    keeps it out, and a picture left out fails the build."""
    real = tmp_path / "real.png"
    Image.new("RGB", (9, 9), "red").save(real)
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    with pytest.raises(programs.Failed, match="failed"):
        word.convert(pictured(address.format(real)))


def test_pandocs_memory_is_limited(pandoc, monkeypatch):
    tree = {"meta": {}, "blocks": [{"t": "Para", "c": [{"t": "Str", "c": "x"}]}]}
    assert word.convert(tree)
    monkeypatch.setattr(word, "MEMORY", "-M8M")
    with pytest.raises(programs.Failed):
        word.convert(tree)


@pytest.mark.skipif(sys.platform != "linux", reason="only Linux holds a process to its memory")
def test_popplers_memory_is_limited(pandoc, monkeypatch):
    square = b'<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>'
    given = [word.Picture(square, "image/svg+xml", 1, 1)]
    assert word._as_pixels(given)
    monkeypatch.setattr(word, "PDFTOPPM_MEMORY", 10 * 1024**2)
    with pytest.raises(programs.Failed):
        word._as_pixels(given)


@pytest.mark.parametrize(
    "latex",
    [r"\input{/etc/passwd}", r"\includegraphics{/etc/passwd}", r"\def\a{\a\a}\a", "{" * 900],
)
def test_a_formula_reads_no_file_and_does_not_run_on(pandoc, latex):
    math = {"t": "Math", "c": [{"t": "InlineMath"}, latex]}
    made, unread = word.convert({"meta": {}, "blocks": [{"t": "Para", "c": [math]}]})
    assert unread == {latex}
    assert b"root:" not in b"".join(parts(made).values())


def test_pandoc_reads_the_chemistry_of_a_school(pandoc):
    asked = [
        r"\ce{N2 + 3H2 <=>[t^o, xt, p] 2NH3 ^}",
        r"\ce{^{235}_{92}U + ^{1}_{0}n -> ^{141}_{56}Ba + 3 ^{1}_{0}n}",
        r"\ce{A ->[xúc tác][t^o] B}, \ce{A <-> B}, \ce{A <--> B}, \ce{A <- B}",
        r"\ce{CuSO4.5H2O}, \ce{1/2 O2 v}, \ce{[Ag(NH3)2]+}, \ce{Fe^{II}Fe^{III}2O4 (r)}",
        r"\pu{1,2e3 kJ/mol}, \pu{5 cm^2}, \pu{37 °C}",
    ]
    read = formulas.read([(latex, True) for latex in asked])
    math = [{"t": "Math", "c": [{"t": "DisplayMath"}, formula.tex]} for formula in read]
    made, unread = word.convert({"meta": {}, "blocks": [{"t": "Para", "c": math}]})
    assert unread == set()
    equations = re.findall(r"<m:oMath>.*?</m:oMath>", parts(made)["word/document.xml"].decode())
    said = ["".join(re.findall(r"<m:t[^>]*>([^<]*)</m:t>", equation)) for equation in equations]
    assert "⇌" in said[0] and said[1].count("n") == 2 and "xúc" in said[2] and "tác" in said[2]


def test_a_build_that_runs_on_is_stopped(pandoc, monkeypatch, lesson_paper):
    paper = lesson_paper({"v": 1, "type": "doc", "content": [paragraph("x")]})
    monkeypatch.setattr(programs, "TIME_LIMIT", 0.01)
    with pytest.raises(programs.Failed, match="too_long"):
        word.build(paper)


@pytest.mark.parametrize("path", ["", "/nowhere/pandoc", "/etc/passwd"])
def test_it_is_not_there_without_the_program(settings, path):
    settings.PANDOC_PATH = path
    assert not word.available()
