"""The PDF of a report card (docs/slices/1b-slice-7.md, Part A): names and comments stay text, the
renderer reaches the bundled fonts and nothing else, and the file has its font and text. What
needs Pango or poppler is skipped without them, unless REPORT_CARD_PDF_REQUIRED is set (CI)."""

import logging
import os
import re
import shutil
import subprocess

import pytest

from report_cards import pdf

HOSTILE = (
    '<script>alert(1)</script> <img src="file:///etc/passwd">'
    ' <a rel="attachment" href="/etc/hosts">'
)


def need(what):
    message = f"report card PDF tests need {what} (backend/README.md)"
    if os.environ.get("REPORT_CARD_PDF_REQUIRED"):
        pytest.fail(message)
    pytest.skip(message)


@pytest.fixture
def renderer():
    try:
        return pdf.weasyprint()
    except pdf.Unavailable:
        need("Pango")


@pytest.fixture
def poppler(renderer):
    if not shutil.which("pdftotext") or not shutil.which("pdffonts"):
        need("poppler")


@pytest.fixture
def card(issued, frozen):
    card, signatures = frozen(issued["An"])
    card.snapshot["student"]["full_name"] = "Nguyễn Thị Ánh Tuyết " + HOSTILE
    card.snapshot["semester_2"]["conduct"]["comment"] = (
        "Ngoan, chăm học. ĂÂĐÊÔƠƯ ăâđêôơư ỳỵỷỹ " + HOSTILE
    )
    return card, signatures


def test_names_and_comments_are_text_in_the_template(card):
    html = pdf.html(*card)
    assert "<script" not in html and "<img" not in html and "<a " not in html
    assert "&lt;script&gt;" in html
    assert "Bản thể hiện của học bạ số, không thay thế bản số đã ký" in html
    assert str(card[0].number) in html


@pytest.mark.parametrize(
    "url",
    [
        "http://example.com/x.woff",
        "https://example.com/",
        "file:///etc/passwd",
        "data:text/plain,hello",
        "ftp://example.com/x",
        "font:../pdf.py",
        "font:OFL.txt",
        "font:400/../pdf.py",
        "/etc/passwd",
    ],
)
def test_the_fetcher_refuses_everything_but_the_fonts(renderer, url):
    with pytest.raises(renderer.urls.FatalURLFetchingError):
        pdf.fetcher().fetch(url)


def test_the_fetcher_serves_the_bundled_fonts(renderer):
    for url in ("font:400", "font:700"):
        assert pdf.fetcher().fetch(url).read()[:4] == b"\x00\x01\x00\x00"  # TrueType


def test_an_address_in_the_template_fails_the_pdf(renderer, card, monkeypatch):
    monkeypatch.setattr(pdf, "html", lambda *args: '<img src="file:///etc/passwd">')
    with pytest.raises(pdf.Refused):
        pdf.build(*card)


def run(*args):
    return subprocess.run(args, check=True, capture_output=True, text=True).stdout


def test_the_pdf_has_the_bundled_font_alone_and_says_the_text(poppler, card, tmp_path, caplog):
    path = tmp_path / "card.pdf"
    caplog.set_level(logging.INFO)
    path.write_bytes(pdf.build(*card))
    # The renderer's progress and subsetting lines would say which characters a card has.
    assert not [r for r in caplog.records if r.name.startswith(("weasyprint", "fontTools"))]
    fonts = run("pdffonts", str(path)).splitlines()[2:]
    # name, type, encoding, emb, sub, uni, object id
    ours = r"\+BeVietnamPro(-Bold)?\s.*\syes\s+yes\s+yes\s"
    assert fonts and all(re.search(ours, f) for f in fonts), fonts
    text = " ".join(run("pdftotext", str(path), "-").split())
    for said in (
        "HỌC BẠ",
        "Nguyễn Thị Ánh Tuyết",
        "ĂÂĐÊÔƠƯ ăâđêôơư ỳỵỷỹ",
        "<script>alert(1)</script>",
        "MATH",
        "Được lên lớp",
        str(card[0].number),
        "không thay thế bản số đã ký",
    ):
        assert said in text, said
    assert "root:" not in text and "localhost" not in text
    assert not shutil.which("pdfdetach") or "0 embedded files" in run(
        "pdfdetach", "-list", str(path)
    )
