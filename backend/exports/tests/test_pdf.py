"""The PDF of a lesson and of a test: text stays text, the renderer reaches what it is handed and
nothing else, and nothing that answers a test is in it. What needs Pango, Node or poppler is skipped
without them, unless REPORT_CARD_PDF_REQUIRED is set (CI)."""

import re
import shutil
import subprocess
import sys
import unicodedata
from pathlib import Path

import pytest

from exports import formulas, papers, pdf, pictures, programs
from lessons.models import LessonVersion
from online_tests.models import OnlineTest
from report_cards import pdf as card_pdf

from .conftest import SECRET, need, text_document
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
    link,
    paragraph,
    text,
)

NOWHERE = chr(0x378)  # a letter that no font has


@pytest.fixture
def renderer():
    if not card_pdf.available():
        need("Pango", "REPORT_CARD_PDF_REQUIRED")
    if not formulas.node():
        need("Node", "REPORT_CARD_PDF_REQUIRED")
    if not shutil.which("pdftotext"):
        need("poppler", "REPORT_CARD_PDF_REQUIRED")


@pytest.fixture
def lesson_paper(scope, written):
    def make(content, **fields):
        lesson = written(content=content, **fields)["id"]
        with scope():
            return papers.of_lesson(LessonVersion.objects.get(lesson=lesson))

    return make


@pytest.fixture
def saved_to(tmp_path):
    def write(paper):
        path = tmp_path / "made.pdf"
        path.write_bytes(pdf.build(paper))
        return str(path)

    return write


def run(*args):
    return subprocess.run(args, check=True, capture_output=True, text=True).stdout


def words(path):
    return " ".join(run("pdftotext", "-layout", path, "-").split())


def font_names(path):
    return {line.split()[0].split("+")[-1] for line in run("pdffonts", path).splitlines()[2:]}


def test_text_is_text_in_the_page(lesson_paper, stored):
    paper = lesson_paper(every_node(stored()), title=f"Axit {HOSTILE}")
    unread = [None] * len(paper.formulas)
    html = pdf.html(paper, unread, [pdf.Picture(b"", "image/png", 2, 1)] * len(paper.pictures))
    assert "<script" not in html and "&lt;script&gt;" in html
    assert set(re.findall(r'src="(.*?)"', html)) == {"picture:0", "picture:1", "picture:2"}
    assert "file:" not in re.sub(r"&lt;.*?&gt;", "", html)
    assert (
        '<a href="https://example.com/a?b=1">trang <strong>này</strong></a> (example.com)' in html
    )
    for said in ("Ghi nhớ", "1. Nhân", "Bình tam giác", f"Công thức viết chưa đúng: {UNREADABLE}"):
        assert said in html.replace("<code>", "").replace("&#x27;", "'"), said


def test_the_pdf_has_every_block_and_the_vietnamese(renderer, lesson_paper, stored, saved_to):
    path = saved_to(lesson_paper(every_node(stored()), title="Axit và bazơ", chapter="Chương 1"))
    text = words(path)
    for said in (
        "Axit và bazơ",
        "Chương 1",
        "Phần thứ nhất",
        VIETNAMESE,
        "Quãng đường đi được",
        "<script>alert(1)</script>",
        "Mục một",
        "Nước",
        "Điều cần nhớ",
        "1. Nhân",
        UNREADABLE,
    ):
        assert said in text, said
    assert "root:" not in text
    assert "SOX" not in text  # the unseen letter by which mhchem places its small numbers
    fonts = run("pdffonts", path)
    assert "Be-Vietnam-Pro" in fonts and "KaTeX_Math-Italic" in fonts
    assert "Be-Vietnam-Pro-Italic" in fonts
    names = font_names(path)
    assert all(name.startswith(("Be-Vietnam-Pro", "Noto-Sans", "KaTeX")) for name in names), names
    # The image, the two molecules' picture and the labelled one; the board is drawn, not a raster.
    assert len(run("pdfimages", "-list", path).splitlines()) >= 2 + 2
    assert "Title:           Axit và bazơ" in run("pdfinfo", path)
    assert "Author" not in run("pdfinfo", path)


def test_the_letters_of_science_are_drawn_by_our_fonts(renderer, lesson_paper, upload, saved_to):
    svg = board(SCIENCE).encode()
    ids = {
        "images": upload("chem").json()["id"],
        "figures": upload("chem", svg, what="figures").json()["id"],
        "files": upload("chem", what="files").json()["id"],
    }
    document = every_node(ids)
    document["content"] += [
        paragraph(f"{SCIENCE} chữ thường "),
        paragraph(text(f"{SCIENCE} chữ đậm", "bold")),
        formula(rf"\text{{{SCIENCE} công thức}}"),
    ]
    path = saved_to(lesson_paper(document))
    said = words(path)
    for place in ("chữ thường", "chữ đậm", "công thức", "bảng"):
        assert f"{SCIENCE} {place}" in said, place
    ours = ("Be-Vietnam-Pro", "Noto-Sans", "DejaVu-Sans", "KaTeX")
    assert all(name.startswith(ours) for name in font_names(path)), font_names(path)


@pytest.mark.parametrize("latex", [UNREADABLE, r"\frac{a}{"])
def test_a_formula_that_cannot_be_read_is_printed_as_its_source(
    renderer, lesson_paper, saved_to, latex
):
    document = {"v": 1, "type": "doc", "content": [formula(latex), formula(SCREEN_ONLY)]}
    text = words(saved_to(lesson_paper(document)))
    assert f"Công thức viết chưa đúng: {latex}" in text
    assert SCREEN_ONLY not in text


def test_a_wide_formula_stays_on_the_page(renderer, lesson_paper, saved_to):
    long = "+".join(f"x_{{{n}}}" for n in range(60))
    content = [formula(long), formula(rf"\frac{{{long}}}{{2}}"), formula("y=1")]
    path = saved_to(lesson_paper({"v": 1, "type": "doc", "content": content}))
    boxes = re.findall(r'xMin="([\d.]+)".*?xMax="([\d.]+)"', run("pdftotext", "-bbox", path, "-"))
    assert len(boxes) > 100
    assert all(float(left) >= 40 and float(right) <= 595 - 40 for left, right in boxes)


@pytest.mark.parametrize("with_answers", [False, True])
def test_no_answer_is_in_a_test_alone(renderer, scope, marked_test, saved_to, with_answers):
    with scope():
        paper = papers.of_test(OnlineTest.objects.get(pk=marked_test.pk), with_answers=with_answers)
    path = saved_to(paper)
    told = words(path) + run("pdfinfo", path) + Path(path).read_bytes().decode("latin-1")
    assert "Đề bài 1: nước là gì?" in told and "Câu 4 (0,5 điểm)" in told
    assert (SECRET in told) == with_answers
    images = run("pdfimages", "-list", path).splitlines()[2:]
    assert bool(images) == with_answers


def test_a_blocks_data_is_not_in_the_file(renderer, scope, marked_block, saved_to):
    with scope():
        paper = papers.of_test(OnlineTest.objects.get(pk=marked_block.pk), with_answers=False)
    path = saved_to(paper)
    assert SECRET not in words(path) + Path(path).read_bytes().decode("latin-1")
    assert len(run("pdfimages", "-list", path).splitlines()) == 2 + 1


def test_a_formula_drawn_too_often_is_too_large(monkeypatch):
    """Each place it stands at has all of its HTML."""
    paper = papers._collected(papers.Paper("", "", [formula("x")] * 20))
    monkeypatch.setattr(formulas, "read", lambda asked: [formulas.Formula("x" * 100, "x")])
    monkeypatch.setattr(pictures, "MAX_BYTES", 1000)
    monkeypatch.setattr(pdf, "render", lambda *args: b"made")
    with pytest.raises(programs.Failed, match="too_large"):
        pdf.build(paper)


@pytest.mark.parametrize(
    "address",
    ["file:///etc/passwd", "http://example.com/x.png", "data:text/plain,x", "/etc/passwd", "a.png"],
)
def test_the_renderer_reaches_only_what_it_is_handed(renderer, address):
    with pytest.raises(programs.Failed):
        pdf.render(f'<img src="{address}">', {})
    with pytest.raises(programs.Failed):
        pdf.render(f'<style>@import "{address}";</style>x', {})


def test_a_picture_that_reads_a_file_fails_the_build(renderer):
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" xmlns:x="http://www.w3.org/1999/xlink"'
        ' width="9" height="9"><image x:href="file:///etc/passwd" width="9" height="9"/></svg>'
    )
    with pytest.raises(programs.Failed):
        pdf.render('<img src="picture:0">', {"picture:0": (svg.encode(), "image/svg+xml")})


def page(words="a", label=None):
    """A page of ours with those words, and a board with that label."""
    shown = {"type": "picture", "attrs": {"alt": "", "labels": [], "picture": 0}}
    drawn = pictures._figure(board(label).encode()) if label else None
    body = [shown] if drawn else []
    html = pdf.html(papers.Paper("a", words, body), [], [drawn])
    return html, {"picture:0": (drawn.content, drawn.type)} if drawn else {}


@pytest.mark.skipif(sys.platform == "darwin", reason="macOS draws every letter: .LastResort")
def test_a_letter_that_no_font_has_fails_the_build(renderer):
    """It would be an empty box in a file said to be ready."""
    assert pdf.render(*page(SCIENCE, SCIENCE))
    for asked in (page(NOWHERE), page(label=NOWHERE)):
        with pytest.raises(programs.Failed):
            pdf.render(*asked)


@pytest.fixture
def not_printed(renderer, monkeypatch):
    """The letters for which that is not built: found without the renderer."""

    def build(builder, title="a", body=(), label="a"):
        shown = {"type": "picture", "attrs": {"alt": "水", "labels": [], "picture": 0}}
        paper = papers._collected(papers.Paper(title, "", list(body)))
        paper.body.append(shown)
        monkeypatch.setattr(
            pictures, "all_printed", lambda _: [pictures._figure(board(label).encode())]
        )
        monkeypatch.setattr(programs, "run", formulas_only(programs.run))
        with pytest.raises(programs.Failed, match="letters_not_printed") as failed:
            builder(paper)
        return failed.value.letters

    return build


def formulas_only(run):
    def checked(command, *args, **options):
        assert command[-1].endswith("formulas.cjs")
        return run(command, *args, **options)

    return checked


@pytest.mark.parametrize(
    "asked",
    [
        {"title": "水"},
        {"body": [paragraph("a水b")]},
        {"body": [paragraph(link("水"))]},
        {"body": [formula(r"\text{水}")]},
        {"body": [formula(r"\char`水")]},
        {"body": [formula(r"\khongco 水")]},
        {"label": "水"},
    ],
)
def test_a_letter_of_no_font_of_ours_is_named(not_printed, asked):
    assert not_printed(pdf.build, **asked) == "水"


def test_ten_letters_are_named_each_once(not_printed):
    letters = "水火木金土日月山川田人"
    assert (
        not_printed(pdf.build, body=[paragraph("✅ a ✅"), paragraph(letters)])
        == "✅水火木金土日月山川"
    )


def test_every_letter_that_is_let_through_is_printed(renderer):
    """Whole and in bold: what the check knows is what the renderer does. The unseen ones, and an
    accent apart from its letter, are no boxes."""
    letters = "".join(f"{chr(code)} " for code in sorted(pdf._letters()) if code > 0x20)
    unseen = "".join(map(chr, (0x200B, 0x200D, 0xFEFF, 0xAD, 0x2060, 0x2062, 0x9)))
    apart = unicodedata.normalize("NFD", VIETNAMESE)
    said = [paragraph(letters), paragraph(text(letters, "bold")), paragraph(f"a{unseen}b{apart}")]
    assert pdf.build(papers._collected(papers.Paper("a", "", said)))


def test_a_font_that_cannot_be_loaded_fails_the_build(renderer):
    html, _ = page()
    face = '@font-face { font-family: "Ours"; src: url(picture:0) }'
    with pytest.raises(programs.Failed):
        pdf.render(html.replace("</style>", f"{face}</style>"), {"picture:0": (b"x", "font/ttf")})


@pytest.mark.skipif(sys.platform != "linux", reason="only Linux holds a process to its memory")
def test_the_renderers_memory_is_limited(renderer, monkeypatch):
    assert pdf.render(*page())
    monkeypatch.setattr(pdf, "MEMORY", 50 * 1024**2)
    with pytest.raises(programs.Failed):
        pdf.render(*page())


def test_a_page_that_runs_on_is_stopped(renderer, monkeypatch, lesson_paper):
    monkeypatch.setattr(programs, "TIME_LIMIT", 0.05)
    with pytest.raises(programs.Failed, match="too_long"):
        pdf.build(lesson_paper(text_document(*["Dài"] * 100)))


def test_the_formulas_are_those_of_the_paper(renderer, lesson_paper):
    content = [formula(latex) for latex in FORMULAS]
    paper = lesson_paper({"v": 1, "type": "doc", "content": content})
    html = pdf.html(paper, formulas.read(paper.formulas), [])
    assert html.count('class="katex-display"') == len(FORMULAS)
