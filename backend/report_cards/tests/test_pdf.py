"""The PDF of a report card (docs/slices/1b-slice-7.md, Part A): names and comments stay text, the
renderer reaches the bundled fonts and nothing else, and the file has its font and text. What
needs Pango or poppler is skipped without them, unless REPORT_CARD_PDF_REQUIRED is set (CI)."""

import io
import logging
import os
import re
import shutil
import subprocess

import pytest
from fontTools.ttLib import TTFont

from accounts.models import Account
from content.images import RefusedImage, re_encode
from content.tests.pictures import picture
from report_cards import pdf
from report_cards.tests.conftest import BOARD
from report_cards.tests.test_xml import cases, with_snapshot
from testing import owner_role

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


def test_loading_the_renderer_leaves_cut_pictures_refused(renderer):
    """WeasyPrint makes Pillow take cut pictures, for the whole process: an upload would pass."""
    with pytest.raises(RefusedImage):
        re_encode(io.BytesIO(picture("PNG")[:60]))


@pytest.fixture
def poppler(renderer):
    if not shutil.which("pdftotext") or not shutil.which("pdffonts"):
        need("poppler")


@pytest.fixture
def card_as_read(call, client_of):
    """`card_as_read(id)`: the card's JSON as the board reads it (`card` here is another)."""
    return lambda pk: call(client_of(BOARD), "get", f"report-cards/{pk}/").json()


@pytest.fixture
def card(issued, frozen):
    card, signatures = frozen(issued["An"])
    # In bold and in regular: letters of Be Vietnam Pro, and of the fallback font.
    card.snapshot["student"]["full_name"] = "Nguyễn Thị Ánh Tuyết Čač ŎĔĬŬɃ Krŏĕĭŭƀng " + HOSTILE
    card.snapshot["semester_2"]["conduct"]["comment"] = (
        "Ngoan, chăm học. ĂÂĐÊÔƠƯ ăâđêôơư ỳỵỷỹ Y Bŏĕĭŭƀp ĔĬŬɃŎ " + HOSTILE
    )
    return card, signatures


def test_a_signature_line_names_who_signed(card):
    """Of MATH's two teachers in the snapshot, one signed."""
    signed = pdf.html(*card).split('<table class="signed">')[1]
    named = dict(re.findall(r"<tr><td>(.*?)</td><td>(.*?)</td>", signed))
    assert named["Giáo viên bộ môn: MATH"] == "t1@example.com"
    assert named["Giáo viên chủ nhiệm"] == "Alice"
    assert named["Hiệu trưởng hoặc người được ủy quyền"] == "Principal"
    assert named["Chữ ký số của trường"] == "Principal"
    assert "t3@example.com" not in signed


@pytest.mark.parametrize(
    "source, said",
    [
        ("Circular 22/2021/TT-BGDĐT (20 Jul 2021)", "Thông tư 22/2021/TT-BGDĐT (20/07/2021)"),
        (
            "Circular 27/2020/TT-BGDĐT, amended by 89/2026",
            "Thông tư 27/2020/TT-BGDĐT, sửa đổi bởi 89/2026",
        ),
    ],
)
def test_the_rules_are_named_as_the_screens_name_them(card, source, said):
    card[0].snapshot["profile_version"]["source"] = source
    html = pdf.html(*card)
    assert said in html and "Circular" not in html


def test_a_renamed_account_changes_no_signers_name(issued, frozen, card_as_read):
    with owner_role():
        Account.objects.all().update(display_name="Renamed")
    said = card_as_read(issued["An"])["signatures"]
    assert {line["signer_name"] for line in said} >= {"Alice", "Principal"}
    assert "Renamed" not in str(said) + pdf.html(*frozen(issued["An"]))


def test_every_case_of_a_snapshot_is_worded(issued, frozen):
    card, signatures = frozen(issued["An"])
    html = pdf.html(with_snapshot(card, cases), signatures)
    for said in (
        "từ trường cũ",
        "đã điều chỉnh lên một mức (Điều 9.3)",
        "(sau rèn luyện hè)",
        "Chờ xét lại",
        "Kết quả học tập chưa đạt",
        "Nghỉ học quá số buổi cho phép",
        "Học sinh Xuất sắc",
    ):
        assert said in html, said


@pytest.mark.parametrize("weight", [400, 700])
def test_the_font_has_the_letter_of_minority_names_the_family_has(weight):
    letters = TTFont(io.BytesIO(pdf.font(weight))).getBestCmap()
    assert {ord("č"), ord("Č")} <= set(letters)


@pytest.mark.parametrize("weight", [400, 700])
def test_the_fallback_font_has_the_letters_of_minority_names_the_family_lacks(weight):
    lacking = {ord(letter) for letter in "ŏĕĭŭƀŎĔĬŬɃ"}
    assert not lacking & set(TTFont(io.BytesIO(pdf.font(weight))).getBestCmap())
    assert lacking <= set(TTFont(io.BytesIO(pdf.font(weight, "noto-sans"))).getBestCmap())


def test_names_and_comments_are_text_in_the_template(card):
    card[1][0].signer_name = HOSTILE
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
    for url in ("font:400", "font:700", "fallback:400", "fallback:700"):
        assert pdf.fetcher().fetch(url).read()[:4] == b"\x00\x01\x00\x00"  # TrueType


def test_an_address_in_the_template_fails_the_pdf(renderer, card, monkeypatch):
    monkeypatch.setattr(pdf, "html", lambda *args: '<img src="file:///etc/passwd">')
    with pytest.raises(pdf.Refused):
        pdf.build(*card)


def run(*args):
    return subprocess.run(args, check=True, capture_output=True, text=True).stdout


def test_the_pdf_has_the_bundled_fonts_alone_and_says_the_text(poppler, card, tmp_path, caplog):
    path = tmp_path / "card.pdf"
    caplog.set_level(logging.INFO)
    path.write_bytes(pdf.build(*card))
    # The renderer's progress and subsetting lines would say which characters a card has.
    assert not [r for r in caplog.records if r.name.startswith(("weasyprint", "fontTools"))]
    fonts = run("pdffonts", str(path)).splitlines()[2:]
    # name, type, encoding, emb, sub, uni, object id
    ours = r"\+((?:BeVietnamPro|NotoSans)(?:-Bold)?)\s.*\syes\s+yes\s+yes\s"
    named = [re.search(ours, f) for f in fonts]
    assert all(named), fonts
    assert {n[1] for n in named} == {
        "BeVietnamPro",
        "BeVietnamPro-Bold",
        "NotoSans",
        "NotoSans-Bold",
    }
    text = " ".join(run("pdftotext", str(path), "-").split())
    for said in (
        "HỌC BẠ",
        "Nguyễn Thị Ánh Tuyết Čač ŎĔĬŬɃ Krŏĕĭŭƀng",
        "ĂÂĐÊÔƠƯ ăâđêôơư ỳỵỷỹ Y Bŏĕĭŭƀp ĔĬŬɃŎ",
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
