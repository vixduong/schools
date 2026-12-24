"""Rich content (GLOSSARY "Question version", "Lesson version"; ADR 0005): a Tiptap document as
JSON, never HTML.

An allow-list. One person's content is shown to another, so whatever is not named here is refused:
a node, a mark, an attribute, a key, a node in a place the editor cannot open again. Nothing is
dropped or repaired: what is stored is what was sent, or nothing. The browser renders from the same
list and gives KaTeX `trust: false`; the LaTeX check here is the first of those two locks. A
`Profile` says what a question may hold, and what a lesson may beside it.

    {"v": 1, "type": "doc", "content": [{"type": "paragraph", "content": [...]}, ...]}"""

import json
import re
import unicodedata
from typing import Any, NamedTuple, NewType

VERSION = 1
MAX_DEPTH = 12  # the document is 1
MAX_LATEX_LENGTH = 2000
MAX_LINK_LENGTH = 2000
MAX_ID = 2**63 - 1  # a bigint

# Validated: what `plain_text` and `image_ids` take.
Document = NewType("Document", dict[str, Any])

BLOCKS = {"paragraph", "bulletList", "orderedList", "table", "mathBlock", "image"}
INLINE = {"text", "hardBreak", "mathInline"}  # these take marks
MARKS = {"bold", "italic", "underline", "subscript", "superscript"}
# What each node holds; the others hold nothing. Only a paragraph may be empty.
CHILDREN: dict[str, set[str]] = {
    "doc": BLOCKS,
    "paragraph": INLINE,
    "bulletList": {"listItem"},
    "orderedList": {"listItem"},
    "listItem": BLOCKS,  # a paragraph first
    "table": {"tableRow"},
    "tableRow": {"tableHeader", "tableCell"},
    "tableHeader": BLOCKS,
    "tableCell": BLOCKS,
}
# Every one is required. Of the marks only a link has any.
ATTRIBUTES = {
    "mathInline": {"latex"},
    "mathBlock": {"latex"},
    "image": {"id", "alt"},
    "heading": {"level"},
    "callout": {"tone"},
    "link": {"href"},
}
HEADING_LEVELS = {2, 3}
TONES = {"note", "example", "remember"}


class Profile(NamedTuple):
    """What one use of rich content may hold, and how much."""

    children: dict[str, set[str]]
    marks: set[str]
    max_nodes: int
    max_bytes: int
    max_images: int


PROFILES = {
    "question": Profile(CHILDREN, MARKS, 2000, 100_000, 20),
    # A heading and a callout stand at the top of the document only, so neither is in a callout.
    "lesson": Profile(
        {
            **CHILDREN,
            "doc": BLOCKS | {"heading", "callout"},
            "heading": INLINE,
            "callout": BLOCKS,
        },
        MARKS | {"link"},
        5000,
        300_000,
        50,
    ),
}

# Commands that fetch, define or attach. Found after any backslash, also the second of a line break
# (`\\def`), which asks for a space there: what is one token is KaTeX's to say (`\verb` takes any
# delimiter), and a guess here could be led past a link.
LATEX_COMMAND = re.compile(
    r"\\(?:html[a-zA-Z@]*|(?:href|url|includegraphics|class|cssId|style"
    r"|[gex]?def|let|futurelet|global|long|csname|endcsname|catcode|expandafter"
    r"|(?:new|renew|provide)command|(?:new|renew)environment|DeclareMathOperator"
    r"|input|include|require|usepackage|write|openin|openout|read|special)(?![a-zA-Z@]))"
)
# The host is letters, digits, "-" and "_" between dots, so that a reader is shown the one the
# browser goes to: no user or password before it, nothing escaped in it.
LINK = re.compile(r"https://[^\W_][\w-]*(?:\.[\w-]+)*(?::(?P<port>[0-9]{1,5}))?(?:[/?#].*)?")
# The letters among what Unicode says to show as nothing (Default_Ignorable_Code_Point).
FILLERS = (
    "\N{HANGUL FILLER}\N{HANGUL CHOSEONG FILLER}"
    "\N{HANGUL JUNGSEONG FILLER}\N{HALFWIDTH HANGUL FILLER}"
)
SURROGATE = re.compile("[\U0000d800-\U0000dfff]")


class InvalidDocument(Exception):
    """A document that is not on the list; `code` says why."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def check_characters(value: str) -> None:
    """Postgres stores neither a NUL nor half of a surrogate pair."""
    if "\x00" in value or SURROGATE.search(value):
        raise InvalidDocument("bad_character")


def _string(value) -> str:
    if not isinstance(value, str):
        raise InvalidDocument("malformed")
    check_characters(value)
    return value


def _check_link(href: str) -> None:
    # Controls, spaces and what turns text around (Unicode's C and Z); a browser reads "\" as "/".
    hidden = any(c == "\\" or c in FILLERS or unicodedata.category(c)[0] in "CZ" for c in href)
    found = LINK.fullmatch(href)
    if hidden or len(href) > MAX_LINK_LENGTH or not found or int(found["port"] or 0) > 65535:
        raise InvalidDocument("bad_link")


def _check_attributes(kind: str, attrs) -> None:
    if not isinstance(attrs, dict):
        raise InvalidDocument("malformed")
    if attrs.keys() - ATTRIBUTES[kind]:
        raise InvalidDocument("unknown_attribute")
    if attrs.keys() != ATTRIBUTES[kind]:
        raise InvalidDocument("malformed")
    if kind == "image":
        # `type`, not `isinstance`: True is an int.
        if type(attrs["id"]) is not int or not 1 <= attrs["id"] <= MAX_ID:
            raise InvalidDocument("malformed")
        if not _string(attrs["alt"]).strip():
            raise InvalidDocument("malformed")
        return
    if kind == "heading":
        if type(attrs["level"]) is not int or attrs["level"] not in HEADING_LEVELS:
            raise InvalidDocument("malformed")
        return
    if kind == "callout":
        if _string(attrs["tone"]) not in TONES:
            raise InvalidDocument("malformed")
        return
    if kind == "link":
        _check_link(_string(attrs["href"]))
        return
    latex = _string(attrs["latex"])
    if not latex.strip():
        raise InvalidDocument("malformed")
    if len(latex) > MAX_LATEX_LENGTH:
        raise InvalidDocument("latex_too_long")
    if LATEX_COMMAND.search(latex):
        raise InvalidDocument("latex_command")


def _check_marks(marks, allowed: set[str]) -> None:
    if not isinstance(marks, list):
        raise InvalidDocument("malformed")
    for mark in marks:
        kind = mark.get("type") if isinstance(mark, dict) else None
        if not isinstance(kind, str) or kind not in allowed:
            raise InvalidDocument("unknown_mark")
        if mark.keys() - ({"type", "attrs"} if kind in ATTRIBUTES else {"type"}):
            raise InvalidDocument("unknown_mark")
        if kind in ATTRIBUTES:
            _check_attributes(kind, mark.get("attrs"))
    if len({mark["type"] for mark in marks}) != len(marks):
        raise InvalidDocument("malformed")


def _check_node(
    node, allowed: set[str], depth: int, count: dict[str, int], profile: Profile
) -> None:
    if depth > MAX_DEPTH:
        raise InvalidDocument("too_deep")
    if not isinstance(node, dict):
        raise InvalidDocument("malformed")
    kind = node.get("type")
    if not isinstance(kind, str) or not (
        kind in profile.children or kind in BLOCKS or kind in INLINE
    ):
        raise InvalidDocument("unknown_node")
    if kind not in allowed:
        raise InvalidDocument("misplaced_node")
    count["nodes"] += 1
    if count["nodes"] > profile.max_nodes:
        raise InvalidDocument("too_many_nodes")
    count["images"] += kind == "image"
    if count["images"] > profile.max_images:
        raise InvalidDocument("too_many_images")

    keys = {"type"}
    if kind in ATTRIBUTES:
        keys.add("attrs")
        _check_attributes(kind, node.get("attrs"))
    if kind in INLINE:
        keys.add("marks")
        _check_marks(node.get("marks", []), profile.marks)
    if kind == "text":
        keys.add("text")
        if not _string(node.get("text")):
            raise InvalidDocument("malformed")
    if kind in profile.children:
        keys.add("content")
    if kind == "doc":
        keys.add("v")
    if node.keys() - keys:
        raise InvalidDocument("unknown_attribute")
    if kind in profile.children:
        children = node.get("content", [])
        if not isinstance(children, list) or (not children and kind != "paragraph"):
            raise InvalidDocument("malformed")
        for position, child in enumerate(children):
            first = kind == "listItem" and position == 0
            held = {"paragraph"} if first else profile.children[kind]
            _check_node(child, held, depth + 1, count, profile)


def validate(document, profile: str = "question") -> Document:
    """The same document, or `InvalidDocument`; `profile` is a key of `PROFILES`. Pure: whether its
    images may be used is asked where it is saved."""
    allowed = PROFILES[profile]
    if (
        not isinstance(document, dict)
        or document.get("type") != "doc"
        or type(document.get("v")) is not int
        or document["v"] != VERSION
    ):
        raise InvalidDocument("malformed")
    _check_node(document, {"doc"}, 1, {"nodes": 0, "images": 0}, allowed)
    # Last: only now is it known to be shallow and made of what can be encoded.
    size = len(json.dumps(document, ensure_ascii=False, separators=(",", ":")).encode())
    if size > allowed.max_bytes:
        raise InvalidDocument("too_large")
    return Document(document)


def _nodes(node):
    yield node
    for child in node.get("content", []):
        yield from _nodes(child)


def plain_text(document: Document) -> str:
    """The text and the LaTeX, in order, on one line."""
    pieces = (
        node.get("text") or node.get("attrs", {}).get("latex") or " " for node in _nodes(document)
    )
    return " ".join("".join(pieces).split())


def image_ids(document: Document) -> set[int]:
    return {node["attrs"]["id"] for node in _nodes(document) if node["type"] == "image"}
