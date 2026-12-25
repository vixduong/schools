"""Formulas read on the server by the KaTeX of the screen (docs/slices/4-slice-4.md, "The spike on
formulas")."""

import re
import unicodedata
from pathlib import Path

import pytest

from exports import formulas, programs

from .conftest import need
from .samples import FORMULAS, UNREADABLE

FRONTEND = Path(__file__).resolve().parents[3] / "frontend"


@pytest.fixture(autouse=True)
def node():
    if not formulas.node():
        need("Node", "REPORT_CARD_PDF_REQUIRED")


def one(latex, block=False):
    return formulas.read([(latex, block)])[0]


def test_the_katex_is_the_one_of_the_screen():
    """After an upgrade in frontend/, copy its files into exports/katex/ (README there)."""
    ours = re.search(r'version:"([\d.]+)"', (formulas.KATEX / "katex.min.js").read_text())[1]
    assert f"katex@{ours}:" in (FRONTEND / "pnpm-lock.yaml").read_text()


def test_each_is_drawn_in_its_place():
    drawn = formulas.read(
        [(latex, True) for latex in FORMULAS] + [(UNREADABLE, False), ("x", False)]
    )
    assert [formula is None for formula in drawn] == [False] * 5 + [True, False]
    assert "katex-display" in drawn[0].html and "katex-display" not in drawn[-1].html
    assert "sqrt" in drawn[0].html
    assert drawn[0].tex == FORMULAS[0]


def test_none_asks_for_no_program(monkeypatch):
    monkeypatch.setattr(formulas, "node", lambda: None)
    assert formulas.read([]) == []
    with pytest.raises(programs.Failed, match="unavailable"):
        formulas.read([("x", False)])


@pytest.mark.parametrize(
    "latex",
    [
        r"\input{/etc/passwd}",
        r"\include{/etc/passwd}",
        r"\includegraphics{file:///etc/passwd}",
        r"\href{file:///etc/passwd}{x}",
        r"\url{file:///etc/passwd}",
        r"\htmlStyle{background: url(file:///etc/passwd)}{x}",
        r"\def\a{\a\a}\a",
        r"\raisebox{-9999em}{x}",
        "{" * 900 + "x" + "}" * 900,
    ],
)
def test_one_that_reads_a_file_or_runs_on_is_not_drawn(latex):
    """The schema refuses most of them before; these are what is left if it did not."""
    drawn = one(latex)
    assert drawn is None or "passwd" not in drawn.html


@pytest.mark.parametrize("form", ["NFC", "NFD"])
def test_a_vietnamese_letter_is_one_letter(form):
    """KaTeX would draw the accents of "ố" apart, beside where they belong."""
    drawn = one(unicodedata.normalize(form, r"\text{Vận tốc của ĂẤỮ}"))
    assert "Vận tốc của ĂẤỮ" in re.sub(r"<.*?>", "", drawn.html).replace("\xa0", " ")
    assert "accent" not in drawn.html


@pytest.mark.parametrize(
    "latex",
    [
        r"\begin{array}{c|c} a & b \end{array}",
        r"\begin{array}{cc} a & b \\ \hline c & d \end{array}",
        r"\begin{array}{c:c} a & b \end{array}",
    ],
)
def test_lines_that_word_would_leave_out_are_said(latex):
    """Pandoc writes the table without them, and says nothing."""
    assert one(latex).html and one(latex).tex is None
    assert one(r"\begin{array}{cc} a & |b| \end{array}").tex


def test_markup_in_a_formula_stays_text():
    drawn = one(r"\text{<img src=x onerror=alert(1)>}")
    assert "<img" not in drawn.html and "&lt;" in drawn.html


@pytest.mark.parametrize(
    ("latex", "tex"),
    [
        (r"\ce{H2O}", r"{{\mathrm{H}_{{2}}\mathrm{O}}}"),
        (r"\ce{SO4^2-}", r"{{\mathrm{SO}_{{4}}^{2-}}}"),
        (r"a \{ \ce{Fe^{3+}} \}", r"a \{ {{\mathrm{Fe}^{3+}}} \}"),
        (r"\ce{A -> ^{14}_{7}N}", r"{{\mathrm{A}{\longrightarrow}{}^{{14}}_{{{7}}}\mathrm{N}}}"),
        (
            r"\ce{A <=>[x][y] B}",
            r"{{\mathrm{A}\overset{\mathrm{x}}{\underset{{\mathrm{y}}}{\rightleftharpoons}}\mathrm{B}}}",
        ),
        (r"\ce{1/2 O2}", r"{{{\frac{1}{2}}\,\mathrm{O}_{{2}}}}"),
        (r"\pu{25 m/s}", r"{{25~\mathrm{m}/\mathrm{s}}}"),
        (r"x=1 \tag{2}", r"x=1 \qquad\text{(2)}"),
        (r"\frac{a}{b}", r"\frac{a}{b}"),
    ],
)
def test_word_is_given_what_pandoc_can_read(latex, tex):
    assert one(latex, block=True).tex == tex
