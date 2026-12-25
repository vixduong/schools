"""The PDF of a `Paper`: HTML of our own tags with every word escaped, drawn by WeasyPrint in a
process of its own that can reach our fonts and this document's pictures and nothing else."""

import base64
import functools
import io
import json
import re
import sys
import unicodedata
from html import escape, unescape
from pathlib import Path
from xml.etree import ElementTree

from content.figures import NAMESPACE
from report_cards import pdf as card_pdf

from . import formulas, pictures, programs
from .formulas import Formula
from .papers import BAD_FORMULA, TONES, Paper, by_link, check_uses, numbered
from .pictures import Picture

HERE = Path(__file__).parent
FONT_FACES = (HERE / "fonts.css").read_text()
MEMORY = 2 * 1024**3
MAX_LETTERS = 10
TAGS = {
    "bold": "strong",
    "italic": "em",
    "underline": "u",
    "subscript": "sub",
    "superscript": "sup",
}
BLOCKS = {
    "bulletList": "ul",
    "orderedList": "ol",
    "listItem": "li",
    "table": "table",
    "tableRow": "tr",
    "tableHeader": "th",
    "tableCell": "td",
}


def html(paper: Paper, read: list[Formula | None], printed: list[Picture]) -> str:
    def formula(node):
        latex, number = node["attrs"]["latex"], node["attrs"]["formula"]
        found = read[number]
        shown = found.html if found else f"{BAD_FORMULA}<code>{escape(latex)}</code>"
        # KaTeX gives its display a block of its own.
        return f"<p>{shown}</p>" if node["type"] == "mathBlock" and not found else shown

    def inline(content):
        for href, host, run in by_link(content):
            words = "".join(map(marked, run))
            if href:
                words = f'<a href="{escape(href)}">{words}</a> ({escape(host)})'
            yield words

    def marked(node):
        match node["type"]:
            case "text":
                shown = escape(node["text"])
            case "hardBreak":
                shown = "<br>"
            case _:
                shown = formula(node)
        for mark in node.get("marks", []):
            if tag := TAGS.get(mark["type"]):
                shown = f"<{tag}>{shown}</{tag}>"
        return shown

    def picture(attrs):
        width = printed[attrs["picture"]].width
        alt, labels = escape(attrs["alt"]), escape(numbered(attrs["labels"]))
        image = f'<img src="picture:{attrs["picture"]}" alt="{alt}" style="width:{width:.2f}cm">'
        return f'<div class="picture">{image}{labels and f"<p>{labels}</p>"}</div>'

    def block(node):
        kind, content = node["type"], node.get("content", [])
        match kind:
            case "paragraph":
                return f"<p>{''.join(inline(content)) or '<br>'}</p>"
            case "heading":
                level = node["attrs"]["level"]
                return f"<h{level}>{''.join(inline(content))}</h{level}>"
            case "mathBlock":
                return formula(node)
            case "picture":
                return picture(node["attrs"])
        inside = "".join(map(block, content))
        if kind == "callout":
            tone = TONES[node["attrs"]["tone"]]
            return f'<div class="callout"><p><strong>{tone}</strong></p>{inside}</div>'
        return f"<{BLOCKS[kind]}>{inside}</{BLOCKS[kind]}>"

    title = escape(paper.title)
    return (
        f'<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>{title}</title>'
        f"<style>{_style()}</style></head><body><h1>{title}</h1>"
        f'<p class="about">{escape(paper.about)}</p>{"".join(map(block, paper.body))}</body></html>'
    )


def _style() -> str:
    katex = (formulas.KATEX / "katex.min.css").read_text()
    return katex.replace("url(fonts/", "url(katex:") + FONT_FACES + (HERE / "print.css").read_text()


def _fonts() -> dict[str, tuple[bytes, str]]:
    ours = {name: (card_pdf.font(*of), "font/ttf") for name, of in card_pdf.FONTS.items()}
    for weight in (400, 700):
        ours[f"italic:{weight}"] = (card_pdf.font(weight, style="italic"), "font/ttf")
        signs = HERE / "fonts" / f"dejavu-sans-latin-{weight}-normal.woff2"
        ours[f"signs:{weight}"] = (signs.read_bytes(), "font/woff2")
    for path in (formulas.KATEX / "fonts").iterdir():
        ours[f"katex:{path.name}"] = (path.read_bytes(), "font/woff2")
    return ours


@functools.cache
def _letters(formula: bool = False) -> frozenset[int]:
    """The numbers of the letters that our fonts have; KaTeX's draw in a formula alone."""
    from fontTools.ttLib import TTFont  # weasyprint's own dependency

    return frozenset().union(
        *(
            TTFont(io.BytesIO(content)).getBestCmap()
            for name, (content, _) in _fonts().items()
            if formula or not name.startswith("katex:")
        )
    )


def _words(page: str) -> str:
    return unescape(re.sub(r"<[^>]*>", "", page))


def check_letters(printed: list[Picture], page: str = "", drawn: str = "") -> None:
    """`Failed` with the letters that none of our fonts has: of the boards, of `page` and of the
    formulas `drawn`, both HTML. A font of the machine is not asked: another would print a box."""
    boards = "".join(
        words
        for picture in printed
        if picture.type == "image/svg+xml"
        for label in ElementTree.fromstring(picture.content).iter(f"{{{NAMESPACE}}}text")
        for words in label.itertext()
    )
    missing = {}
    for said, known in (
        (_words(page), _letters()),
        (_words(drawn), _letters(formula=True)),
        (boards, _letters()),
    ):
        for letter in unicodedata.normalize("NFC", said):
            # A format character is never seen, nor the whitespace that a page folds.
            seen = unicodedata.category(letter) != "Cf" and letter not in "\t\n\r"
            if seen and ord(letter) not in known:
                missing[letter] = None
    if missing:
        raise programs.Failed("letters_not_printed", "".join(missing)[:MAX_LETTERS])


def render(page: str, files: dict[str, tuple[bytes, str]]) -> bytes:
    """`files`: what the page may show, by the address it uses, with its type."""
    if not card_pdf.available():
        raise programs.Failed("unavailable")
    given = {
        name: (base64.b64encode(content).decode(), kind)
        for name, (content, kind) in (_fonts() | files).items()
    }
    command = [sys.executable, "-I", str(HERE / "render.py")]
    asked = json.dumps({"html": page, "files": given}).encode()
    with programs.folder() as here:
        return programs.run(command, asked, here, memory=MEMORY)


def build(paper: Paper) -> bytes:
    read = formulas.read(paper.formulas)
    check_uses(paper, "formula", [len(found.html) if found else 0 for found in read])
    printed = pictures.all_printed(paper.pictures)
    around = html(paper, [found and found._replace(html="") for found in read], printed)
    drawn = "".join(found.html for found in read if found)
    check_letters(printed, around.partition("<body>")[2], drawn)
    files = {f"picture:{n}": (made.content, made.type) for n, made in enumerate(printed)}
    return render(html(paper, read, printed), files)
