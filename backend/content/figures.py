"""An uploaded SVG becomes a figure of ours: written anew from the shapes and the words that are
listed here, each attribute with a value of a listed form. It is shown in another person's browser,
so what is not listed is not in what is stored: no script, handler, address, style, foreign,
animated or nested element. Pure."""

import re
from xml.etree.ElementTree import Element, ParseError, SubElement, tostring

from defusedxml import DefusedXmlException
from defusedxml.ElementTree import XMLParser

MAX_FIGURE_BYTES = 500_000
MAX_DEPTH = 32  # the svg is 1
MAX_ELEMENTS = 5000
MAX_CLIP_ELEMENTS = 50

NAMESPACE = "http://www.w3.org/2000/svg"
SHAPES = {"path", "line", "polyline", "polygon", "rect", "circle", "ellipse", "text"}
WORDS = {"text", "tspan", "title"}
ELEMENTS = SHAPES | WORDS | {"g", "defs", "clipPath"}

# None of these holds a backslash, a quote or an address; only `clip-path` has a "url(", and we
# write that ourselves.
_NUMBERS = r"[0-9eE+\-., ]+"
_LENGTH = r"[+-]?[0-9.]+(?:[eE][+-]?[0-9]+)?(?:px|pt|em|ex|cm|mm|in|%)?"
_WORD = r"[a-zA-Z-]{1,30}"
_COLOUR = r"#[0-9a-fA-F]{3,8}|[a-zA-Z]{1,30}|rgba?\([0-9., %]+\)"
VALUES = {
    name: re.compile(form)
    for names, form in (
        ("viewBox points", _NUMBERS),
        ("d", r"[MmLlHhVvCcSsQqTtAaZz0-9eE+\-., ]+"),
        (
            "width height x y x1 y1 x2 y2 dx dy cx cy r rx ry font-size stroke-width"
            " stroke-dashoffset stroke-miterlimit opacity fill-opacity stroke-opacity",
            f"{_LENGTH}|{_NUMBERS}",
        ),
        ("stroke-dasharray", f"none|{_NUMBERS}"),
        ("fill stroke", _COLOUR),
        (
            "transform",
            r"(?:(?:matrix|translate|scale|rotate|skewX|skewY) ?\([0-9eE+\-., ]+\)[ ,]*)+",
        ),
        (
            "fill-rule clip-rule clipPathUnits stroke-linecap stroke-linejoin text-anchor"
            " dominant-baseline font-style vector-effect display visibility",
            _WORD,
        ),
        ("font-weight", r"[a-z]{1,10}|[0-9]{1,4}"),
        ("font-family", r"[a-zA-Z0-9 ,-]{1,200}"),
        ("preserveAspectRatio", r"[a-zA-Z ]{1,30}"),
    )
    for name in names.split()
}
CLIP = re.compile(r"""url\((["']?)#([^"'()]{1,200})\1\)""")


class RefusedFigure(Exception):
    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


class _Reducer:
    """What the parser calls as it reads: only what is kept is ever made, and a file that is too
    deep or too long is left where it passes the limit."""

    def __init__(self):
        self.root: Element | None = None
        self.open: list[Element] = []
        self.depth = self.count = 0
        self.left_out = 0  # how many elements deep we are in one that is not listed
        self.pieces: list[str] = []
        self.clip_paths = self.clip_size = 0
        self.clips: dict[str, str] = {}  # the id a clipPath came with -> ours
        self.clipped: list[tuple[Element, str]] = []

    def start(self, tag: str, attributes: dict[str, str]) -> None:
        self.depth += 1
        self.count += 1
        if self.depth > MAX_DEPTH or self.count > MAX_ELEMENTS:
            raise RefusedFigure("too_complex")
        namespace, _, name = tag.rpartition("}")
        if self.root is None:
            if tag != f"{{{NAMESPACE}}}svg":
                raise RefusedFigure("unsupported_type")
            self.root = element = Element("svg", xmlns=NAMESPACE)
        elif self.left_out or namespace != f"{{{NAMESPACE}" or name not in ELEMENTS:
            self.left_out += 1
            return
        else:
            # Only here: beside what is left out the words would be copied again for each element.
            self.write_words()
            element = SubElement(self.open[-1], name)
        # What is clipped draws all that is in the clip, however deep.
        in_clip = any(parent.tag == "clipPath" for parent in self.open)
        self.clip_size = self.clip_size + 1 if in_clip else 0
        if self.clip_size > MAX_CLIP_ELEMENTS:
            raise RefusedFigure("too_complex")
        self.open.append(element)
        # An attribute of another namespace has it in its name, and is on no list.
        for attribute, value in attributes.items():
            form = VALUES.get(attribute)
            if form and form.fullmatch(value):
                element.set(attribute, value)
        if name == "clipPath":
            self.clip_paths += 1
            ours = f"c{self.clip_paths}"
            element.set("id", ours)
            self.clips.setdefault(attributes.get("id", ours), ours)
        # A clip drawn through others multiplies them for whoever looks at it.
        clip = CLIP.fullmatch(attributes.get("clip-path", ""))
        if clip and not in_clip and name != "clipPath":
            self.clipped.append((element, clip[2]))

    def data(self, text: str) -> None:
        if not self.left_out:
            self.pieces.append(text)

    def write_words(self) -> None:
        """The pieces since the last kept tag, if they are of an element that shows words."""
        if self.pieces and self.open and self.open[-1].tag in WORDS:
            element, words = self.open[-1], "".join(self.pieces)
            if len(element):
                element[-1].tail = words
            else:
                element.text = words
        self.pieces = []

    def end(self, tag: str) -> None:
        self.depth -= 1
        if self.left_out:
            self.left_out -= 1
            return
        self.write_words()
        self.open.pop()

    def close(self) -> Element:
        for element, named in self.clipped:
            if named in self.clips:
                element.set("clip-path", f"url(#{self.clips[named]})")
        return self.root


def reduce(data: bytes) -> bytes:
    """The figure, in UTF-8; `RefusedFigure` for what is no whole SVG, has a document type (and so
    any entity of its own), is too large or draws nothing."""
    if len(data) > MAX_FIGURE_BYTES:
        raise RefusedFigure("too_large")
    parser = XMLParser(target=_Reducer(), forbid_dtd=True)
    try:
        # As text: the parser then takes no encoding that the file claims.
        text = data.decode("utf-8-sig")
        if "\x00" in text:  # but it would still take these for UTF-16
            raise RefusedFigure("unsupported_type")
        parser.feed(text)
        root = parser.close()
    except (UnicodeDecodeError, ParseError, DefusedXmlException) as error:
        raise RefusedFigure("unsupported_type") from error
    if not any(element.tag in SHAPES for element in root.iter()):
        raise RefusedFigure("empty")
    figure = tostring(root, encoding="utf-8")
    if len(figure) > MAX_FIGURE_BYTES:  # a ">" is written as four characters
        raise RefusedFigure("too_large")
    return figure
