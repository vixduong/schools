"""A picture of rich content as it is printed: no larger than a page, of a kind Word opens, the
labels of a labelled image numbered on it."""

import io
import math
from typing import NamedTuple
from xml.etree import ElementTree

from PIL import Image, ImageDraw, ImageFont

from content.figures import NAMESPACE
from content.models import ContentFigure, ContentImage
from report_cards.pdf import font

from .programs import Failed

CM = 96 / 2.54  # CSS pixels in a centimetre
MAX_WIDTH, MAX_HEIGHT = (
    16,
    18,
)  # cm: an A4 page within its margins, with room for what is said of it
MAX_SIDE = 1600  # pixels: 250 dpi over the width of a page
MAX_BYTES = 50 * 1024 * 1024  # all of a document's together
MARK = 0.28 * CM  # the radius of a label's number
FONT_FAMILY = "Be Vietnam Pro,Noto Sans,DejaVu Sans"  # WeasyPrint's SVG wants no space here
UNSIZED = (400.0, 300.0)
# The bullet copied from Word (a number of its own Symbol font), and the breaks of a line and of a
# paragraph copied from a web page: Pango draws a box for one, WeasyPrint stops at the other.
PRINTED_AS = {0xF0B7: "•", 0x2028: " ", 0x2029: " "}

ElementTree.register_namespace("", NAMESPACE)


class Picture(NamedTuple):
    content: bytes
    type: str
    width: float  # cm
    height: float


def printed(row: ContentImage | ContentFigure, labels: list[dict]) -> Picture:
    with row.file.open("rb") as stored:
        data = stored.read()
    if isinstance(row, ContentFigure):
        return _figure(data)
    return _image(data, row.content_type, labels)


def all_printed(pictures: list[tuple[ContentImage | ContentFigure, list[dict]]]) -> list[Picture]:
    made, size = [], 0
    for row, labels in pictures:
        made.append(printed(row, labels))
        size += len(made[-1].content)
        if size > MAX_BYTES:
            raise Failed("too_large")
    return made


def _on_page(width: float, height: float) -> tuple[float, float]:
    """In cm, from CSS pixels, with the same proportions within what a page has."""
    width, height = width / CM, height / CM
    scale = min(1, MAX_WIDTH / width, MAX_HEIGHT / height)
    return width * scale, max(height * scale, 0.01)


def _image(data: bytes, content_type: str, labels: list[dict]) -> Picture:
    image = Image.open(io.BytesIO(data))
    size = _on_page(*image.size)
    if content_type != "image/webp" and max(image.size) <= MAX_SIDE and not labels:
        return Picture(data, content_type, *size)
    clear = image.has_transparency_data
    image = image.convert("RGBA" if clear else "RGB")
    image.thumbnail((MAX_SIDE, MAX_SIDE))
    if labels:
        _number(image, labels, image.width / (size[0] * CM))
    kind = "png" if clear or content_type == "image/png" else "jpeg"
    out = io.BytesIO()
    image.save(out, kind, **({"quality": 88} if kind == "jpeg" else {}))
    return Picture(out.getvalue(), f"image/{kind}", *size)


def _number(image: Image.Image, labels: list[dict], scale: float) -> None:
    """The first label is 1, as in the list under the picture; `scale` is pixels in a CSS pixel."""
    draw = ImageDraw.Draw(image)
    radius = min(MARK * scale, min(image.size) / 4)
    letters = ImageFont.truetype(io.BytesIO(font(700)), max(radius * 1.2, 1))
    for number, label in enumerate(labels, 1):
        # Whole on the picture, also when the point is at its edge.
        x = min(max(label["x"] * image.width, radius), image.width - radius)
        y = min(max(label["y"] * image.height, radius), image.height - radius)
        box = (x - radius, y - radius, x + radius, y + radius)
        draw.ellipse(box, fill="black", outline="white", width=max(round(radius / 8), 1))
        draw.text((x, y), str(number), fill="white", font=letters, anchor="mm")


def _length(value: str | None) -> float | None:
    try:
        length = float((value or "").removesuffix("px"))
    except ValueError:
        return None
    return length if 0 < length < math.inf else None


def _figure(data: bytes) -> Picture:
    """With a size, a viewBox and our font, whatever it came with (`content.figures` wrote it)."""
    root = ElementTree.fromstring(data)
    try:
        box = [float(n) for n in root.get("viewBox", "").replace(",", " ").split()]
    except ValueError:
        box = []
    if len(box) != 4 or not (0 < box[2] < math.inf and 0 < box[3] < math.inf):
        box = []
    width = _length(root.get("width")) or (box[2] if box else UNSIZED[0])
    height = _length(root.get("height")) or (box[3] if box else UNSIZED[1])
    size = _on_page(width, height)
    root.set("viewBox", " ".join(map(str, box or (0, 0, width, height))))
    root.set("width", f"{size[0] * CM:.2f}")
    root.set("height", f"{size[1] * CM:.2f}")
    for element in root.iter():
        element.attrib.pop("font-family", None)
    root.set("font-family", FONT_FAMILY)
    drawn = ElementTree.tostring(root, encoding="unicode").translate(PRINTED_AS)
    return Picture(drawn.encode(), "image/svg+xml", *size)
