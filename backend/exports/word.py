"""The Word file of a `Paper`: Pandoc is given its own document tree as JSON, never HTML or LaTeX to
read, and runs with `--sandbox` (it can then read no file and no address). Formulas become Word's
equations; one that Pandoc cannot read is printed as its source with a note."""

import base64
import io
import json
import re
import shutil
import zipfile
from pathlib import Path

from django.conf import settings

from . import formulas, pictures, programs
from .formulas import Formula
from .papers import BAD_FORMULA, TONES, Paper, by_link, check_uses, numbered
from .pdf import FONT_FACES, check_letters, render
from .pictures import CM, Picture

API_VERSION = [1, 23, 1]  # of Pandoc 3's document tree
NOT_IN_WORD = "Word không ghi được công thức này: "
DPI = 200  # of an SVG as pixels
MEMORY = "-M512M"
PDFTOPPM_MEMORY = 1024**3
PLAIN = ["", [], []]  # no id, classes or attributes
MARKS = {
    "bold": "Strong",
    "italic": "Emph",
    "underline": "Underline",
    "subscript": "Subscript",
    "superscript": "Superscript",
}
# As the PDF's page (print.css). Pandoc writes none; LibreOffice then took the American one.
PAGE = (
    '<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134"'
    ' w:left="1134" w:header="567" w:footer="567" w:gutter="0"/>'
)
# In cm: the width of that page within its margins, what is left empty at the sides of a cell (and
# of a picture, by LibreOffice) and before a list, and the narrowest a picture gets.
ROOM, CELL, INDENT, NARROW = 17, 0.8, 1.3, 0.5
# In twentieths of a point: that width, and the one Pandoc divides among the columns of a table.
LINE, PANDOC_LINE = 11906 - 2 * 1134, 7920
BORDERS = "".join(
    f'<w:{side} w:val="single" w:sz="4" w:space="0" w:color="auto"/>'
    for side in ("top", "left", "bottom", "right", "insideH", "insideV")
)


def available() -> bool:
    return bool(shutil.which(settings.PANDOC_PATH) and shutil.which("pdftoppm"))


def _node(kind: str, content=None) -> dict:
    return {"t": kind} if content is None else {"t": kind, "c": content}


def _para(*content: dict) -> dict:
    return _node("Para", list(content))


def document(
    paper: Paper, read: list[Formula | None], printed: list[Picture], unread: set[str]
) -> dict:
    """The tree for `convert`. `unread`: the formulas, as `Formula.tex`, that Pandoc could not
    read."""

    def formula(node):
        latex, found = node["attrs"]["latex"], read[node["attrs"]["formula"]]
        if found is None or found.tex is None or found.tex in unread:
            note = NOT_IN_WORD if found else BAD_FORMULA
            return [_node("Str", note), _node("Code", [PLAIN, latex])]
        kind = "DisplayMath" if node["type"] == "mathBlock" else "InlineMath"
        return [_node("Math", [_node(kind), found.tex])]

    def marked(node):
        match node["type"]:
            case "text":
                shown = [_node("Str", node["text"])]
            case "hardBreak":
                shown = [_node("LineBreak")]
            case _:
                shown = formula(node)
        for mark in node.get("marks", []):
            if name := MARKS.get(mark["type"]):
                shown = [_node(name, shown)]
        return shown

    def inline(content):
        made = []
        for href, host, run in by_link(content):
            words = [shown for node in run for shown in marked(node)]
            if href:
                words = [_node("Link", [PLAIN, words, [href, ""]]), _node("Str", f" ({host})")]
            made += words
        return made

    def picture(attrs, room):
        shown = printed[attrs["picture"]]
        address = f"data:{shown.type};base64,{base64.b64encode(shown.content).decode()}"
        width = min(shown.width, max(room, NARROW))  # what stands out of a cell is cut off
        size = ["", [], [["width", f"{width:.2f}cm"]]]
        yield _para(_node("Image", [size, [_node("Str", attrs["alt"])], [address, ""]]))
        if attrs["labels"]:
            yield _para(_node("Str", numbered(attrs["labels"])))

    def table(rows, room):
        columns = max(len(row["content"]) for row in rows)
        room = room / columns - CELL
        widths = [[_node("AlignDefault"), _node("ColWidth", 1 / columns)]] * columns
        body = [[PLAIN, [cell(node, room) for node in row["content"]]] for row in rows]
        return _node(
            "Table",
            [PLAIN, [None, []], widths, [PLAIN, []], [[PLAIN, 0, [], body]], [PLAIN, []]],
        )

    def cell(node, room):
        held = blocks(node["content"], room)
        if node["type"] == "tableHeader":
            held = [
                _para(_node("Strong", block["c"])) if block["t"] == "Para" else block
                for block in held
            ]
        return [PLAIN, _node("AlignDefault"), 1, 1, held]

    def block(node, room):
        content = node.get("content", [])
        match node["type"]:
            case "paragraph":
                yield _para(*inline(content))
            case "heading":
                yield _node("Header", [node["attrs"]["level"], PLAIN, inline(content)])
            case "mathBlock":
                yield _para(*formula(node))
            case "picture":
                yield from picture(node["attrs"], room)
            case "bulletList":
                yield _node(
                    "BulletList", [blocks(item["content"], room - INDENT) for item in content]
                )
            case "orderedList":
                order = [1, _node("Decimal"), _node("Period")]
                items = [blocks(item["content"], room - INDENT) for item in content]
                yield _node("OrderedList", [order, items])
            case "table":
                yield table(content, room)
            case "callout":
                tone = _para(_node("Strong", [_node("Str", TONES[node["attrs"]["tone"]])]))
                yield _node("BlockQuote", [tone, *blocks(content, room - INDENT)])

    def blocks(content, room):
        return [made for node in content for made in block(node, room)]

    meta = {
        "title": _node("MetaInlines", [_node("Str", paper.title)]),
        "lang": _node("MetaInlines", [_node("Str", "vi-VN")]),  # what Word checks the spelling by
    }
    return {"meta": meta, "blocks": [_para(_node("Str", paper.about)), *blocks(paper.body, ROOM)]}


def convert(tree: dict) -> tuple[bytes, set[str]]:
    """The DOCX, and the formulas that Pandoc could not read."""
    asked = json.dumps({"pandoc-api-version": API_VERSION, **tree}).encode()
    command = [settings.PANDOC_PATH, "+RTS", MEMORY, "-RTS", "--sandbox"]
    with programs.folder() as here:
        made = programs.run(
            [*command, "--from=json", "--to=docx", "--log=log.json", "--output=-"], asked, here
        )
        said = json.loads((Path(here) / "log.json").read_bytes())
    warned = [entry for entry in said if entry["verbosity"] == "WARNING"]
    unread = {e["contents"] for e in warned if e["type"] == "CouldNotConvertTeXMath"}
    if any(entry["type"] != "CouldNotConvertTeXMath" for entry in warned):
        raise programs.Failed("failed")  # a picture left out, say
    return made, unread


def _finished(made: bytes) -> bytes:
    """Pandoc writes the whole of a picture a second time, as the description of where it was, its
    tables have no lines and are as wide as a page of its own, and its page has no size."""

    def column(found):
        return b'<w:gridCol w:w="%d"' % (int(found[1]) * LINE // PANDOC_LINE)

    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(made)) as before, zipfile.ZipFile(out, "w") as after:
        for part in before.infolist():
            data = before.read(part)
            if part.filename == "word/document.xml":
                data = re.sub(rb'descr="data:[^"]*"', b'descr=""', data)
                data = re.sub(rb'<w:gridCol w:w="(\d+)"', column, data)
                data = data.replace(b"</w:sectPr>", f"{PAGE}</w:sectPr>".encode())
            if part.filename == "word/styles.xml":
                head, table, tail = data.partition(b'w:styleId="Table"')
                lines = f"<w:tblBorders>{BORDERS}</w:tblBorders><w:tblCellMar>".encode()
                data = head + table + tail.replace(b"<w:tblCellMar>", lines, 1)
            after.writestr(part, data, zipfile.ZIP_DEFLATED)
    return out.getvalue()


def _as_pixels(printed: list[Picture]) -> list[Picture]:
    """Each SVG as a PNG: older Words do not open one. Drawn by the renderer of the PDFs, a page
    each."""
    drawn = [n for n, picture in enumerate(printed) if picture.type == "image/svg+xml"]
    if not drawn:
        return printed
    # The fonts of an SVG are those of the page.
    page = f"<style>{FONT_FACES} body {{ margin: 0 }} img {{ display: block }}"
    for n in drawn:
        width, height = printed[n].width * CM + 1, printed[n].height * CM + 1
        page += f"@page p{n} {{ size: {width:.2f}px {height:.2f}px; margin: 0 }}"
        page += f"#p{n} {{ page: p{n} }}"
    page += "</style>" + "".join(f'<div id="p{n}"><img src="picture:{n}"></div>' for n in drawn)
    pages = render(page, {f"picture:{n}": (printed[n].content, printed[n].type) for n in drawn})
    with programs.folder() as here:
        programs.run(
            ["pdftoppm", "-r", str(DPI), "-png", "-", "p"], pages, here, memory=PDFTOPPM_MEMORY
        )
        made = [path.read_bytes() for path in sorted(Path(here).glob("p-*.png"))]
    if len(made) != len(drawn):
        raise programs.Failed("failed")
    pixels = dict(zip(drawn, made, strict=True))
    return [
        picture._replace(content=pixels[n], type="image/png") if n in pixels else picture
        for n, picture in enumerate(printed)
    ]


def build(paper: Paper) -> bytes:
    read = formulas.read(paper.formulas)
    printed = pictures.all_printed(paper.pictures)
    check_letters(printed)  # the words are drawn by the fonts of who opens the file
    printed = _as_pixels(printed)
    check_uses(paper, "picture", [len(picture.content) for picture in printed])
    made, unread = convert(document(paper, read, printed, set()))
    if unread:
        made, unread = convert(document(paper, read, printed, unread))
    if unread:  # it would stand there as bare LaTeX, without a note
        raise programs.Failed("failed")
    return _finished(made)
