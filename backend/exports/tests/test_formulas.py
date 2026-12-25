"""Formulas read on the server by the KaTeX of the screen (docs/slices/4-slice-4.md, "The spike on
formulas")."""

import hashlib
import re
import unicodedata
from pathlib import Path

import pytest

from exports import formulas, programs

from .conftest import need
from .samples import FORMULAS, UNREADABLE

FRONTEND = Path(__file__).resolve().parents[3] / "frontend"
# The version of KaTeX and what `copied` makes of its files.
COPIED = ("0.19.1", "cfb04dda0d8afc0d559d426df50e0b21eeb358d13d269f36edb057ffbea81ff4")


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


def test_every_copied_file_is_of_that_katex():
    """mhchem and the fonts name no version: after an upgrade copy them all, then set `COPIED`."""
    names = ["katex.min.js", "katex.min.css", "mhchem.min.js"]
    fonts = sorted((formulas.KATEX / "fonts").iterdir())
    copied = hashlib.sha256()
    for path in [*(formulas.KATEX / name for name in names), *fonts]:
        copied.update(path.name.encode() + path.read_bytes())
    ours = re.search(r'version:"([\d.]+)"', (formulas.KATEX / "katex.min.js").read_text())[1]
    assert f'content:"{ours}"' in (formulas.KATEX / "katex.min.css").read_text()
    assert (ours, copied.hexdigest()) == COPIED


def test_the_licences_stand_beside_the_copies():
    assert "MIT License" in (formulas.KATEX / "LICENSE").read_text()
    mhchem = (formulas.KATEX / "LICENSE-mhchem.txt").read_text()
    assert "Martin Hensel" in mhchem and "Version 2.0, January 2004" in mhchem
    assert "END OF TERMS AND CONDITIONS" in mhchem


@pytest.fixture
def instead(monkeypatch, tmp_path):
    """Another script in the place of ours, run as ours is; what it says."""

    def run(script):
        (tmp_path / "formulas.cjs").write_text(script)
        monkeypatch.setattr(formulas, "KATEX", tmp_path)
        return one("x").html

    return run


def test_node_reads_and_starts_nothing(instead):
    said = instead(
        f"""
        const refused = (act) => {{ try {{ act(); return "done" }} catch (e) {{ return e.code }} }};
        const html = [
          refused(() => require("fs").readFileSync({str(Path(__file__))!r})),
          refused(() => require("fs").writeFileSync("written", "x")),
          refused(() => require("child_process").spawnSync("id")),
        ].join();
        console.log(JSON.stringify([{{ html, tex: null }}]));
        """
    )
    assert said == ",".join(["ERR_ACCESS_DENIED"] * 3)


def test_nodes_memory_is_limited(instead):
    said = instead(
        """
        const html = require("v8").getHeapStatistics().heap_size_limit;
        console.log(JSON.stringify([{ html, tex: null }]));
        """
    )
    assert said < 1024**3  # what the other parts of the heap are given comes on top of ours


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


def test_one_higher_than_the_screen_shows_is_not_drawn():
    rows = r"\\".join([r"\rule{1em}{19em}"] * 6)
    assert one(rf"\begin{{matrix}}{rows}\end{{matrix}}", block=True) is None
    assert one(r"\rule{1em}{19em}", block=True)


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


@pytest.mark.parametrize("latex", [r"\ce[a]{b}", r"\ce H", r"\pu 5", r"\tag[a]{b}", r"\tag1"])
def test_an_argument_that_word_would_read_otherwise_is_said(latex):
    """KaTeX takes "[" or the next letter as the whole argument."""
    drawn = one(f"x {latex}", block=True)
    assert drawn.html and drawn.tex is None


def test_a_new_line_before_a_word_is_no_command():
    assert one(r"\begin{matrix} a \\ce \end{matrix}").tex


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
