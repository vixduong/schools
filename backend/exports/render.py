"""One HTML page to one PDF, run as a program of its own (`pdf.render`) so that a page that runs on
can be stopped. Reads {"html", "files": {address: [base64, type]}} on stdin: those files are all the
renderer can reach. Django is not loaded here."""

import base64
import json
import logging
import sys

import weasyprint
from weasyprint.text.fonts import FontConfiguration

FORMULA_SIZE = 1.21  # em: `.katex` in KaTeX's own CSS

asked = json.load(sys.stdin)
broken = []


# Warnings that are failures here: an empty box for a letter, and a font of ours not used.
UNDRAWN = (".notdef glyph", "cannot be loaded")


class Broken(logging.Handler):
    """WeasyPrint leaves out a picture, a letter or a font it cannot draw, and only its log says
    so."""

    def emit(self, record):
        said = record.getMessage()
        if record.levelno >= logging.ERROR or any(undrawn in said for undrawn in UNDRAWN):
            broken.append(record.levelno)


logging.getLogger("weasyprint").addHandler(Broken())


class Given(weasyprint.urls.URLFetcher):
    def fetch(self, url, headers=None):
        # Never `super().fetch`: that reads files and the network.
        if url not in asked["files"]:
            raise weasyprint.urls.FatalURLFetchingError("not a file of this document")
        content, kind = asked["files"][url]
        return weasyprint.urls.URLFetcherResponse(
            url, base64.b64decode(content), {"Content-Type": kind}
        )


def right(box):
    return max([box.position_x + box.width, *map(right, getattr(box, "children", ()))])


def too_wide(box, found, room=0, formula=None):
    """Adds to `found` each formula with a part that cannot be broken and is wider than its page or
    cell: element -> how many times."""
    classes = box.element.get("class", "").split() if box.element is not None else []
    if box.element_tag in ("body", "td", "th"):
        room = box.width
    if "katex" in classes:
        formula = box.element
    if formula is not None and "katex-base" in classes:  # its own width stops at the page's
        times = (right(box) - box.position_x) / room
        if times > 1:
            found[formula] = max(times, found.get(formula, 1))
    for child in getattr(box, "children", ()):
        too_wide(child, found, room, formula)


# Relative addresses become file:///..., and are refused as every other one.
page = weasyprint.HTML(string=asked["html"], base_url="file:///", url_fetcher=Given())
fonts = FontConfiguration()
document = page.render(font_config=fonts)
found = {}
for sheet in document.pages:
    too_wide(sheet._page_box, found)
if found:  # nothing is cut off: such a formula is written smaller
    for formula, times in found.items():
        formula.set("style", f"font-size: {FORMULA_SIZE / times * 0.98:.4f}em")
    document = page.render(font_config=fonts)
document.write_pdf(sys.stdout.buffer)
sys.exit(1 if broken else 0)
