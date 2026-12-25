"""Subject blocks (GLOSSARY "Subject block"; docs/slices/4-slice-2.md): a node of a document with
`v`, its source, `alt` and `snapshot` (GLOSSARY "Block snapshot"), the picture that is shown first,
in print, and when its library cannot be. An allow-list, as `content.schema` is: the source is given
to a library that draws it in another person's browser. Pure."""

import json
import re

from . import expressions
from .checks import (
    InvalidDocument,
    check_choice,
    check_filled,
    check_keys,
    check_number,
    check_plain,
    check_row_id,
    check_string,
)
from .files import FORMATS, is_molfile

VERSION = 1
ATTRIBUTES = {
    "board": {"v", "spec", "alt", "snapshot"},
    "molecule": {"v", "molfile", "alt", "snapshot"},
    "molecule3d": {"v", "file", "format", "style", "spin", "alt", "snapshot"},
    "labelledImage": {"v", "image", "labels", "alt"},  # the image is its snapshot
}
# A structure drawn in Ketcher has its source as `ket` too; OpenChemLib gives the molfile alone.
OPTIONAL = {"molecule": frozenset({"ket"})}
# Which attributes are the id of what is stored apart: a `ContentImage`, a `ContentFigure` or a
# `ContentFile`.
USES = {
    "board": {"snapshot": "figure"},
    "molecule": {"snapshot": "image"},
    "molecule3d": {"snapshot": "image", "file": "file"},
    "labelledImage": {"image": "image"},
}

MAX_ELEMENTS = 100
MAX_LABELS = 30
MAX_KET_BYTES = 100_000
MAX_KET_DEPTH = 12
MAX_MOLFILE_LENGTH = 50_000
STYLES = {"stick", "sphere", "cartoon"}

# --- a board --------------------------------------------------------------------------------------

ID = re.compile(r"[A-Za-z][A-Za-z0-9]{0,19}")
COLOURS = {"ink", "muted", "accent", "error", "success"}  # of frontend/src/styles/tokens.css
# What an element has beside `id`, `kind`, `label` and `color`.
NUMBERS = {
    "point": {"x", "y"},
    "slider": {"x1", "y1", "x2", "y2", "min", "start", "max"},
    "text": {"x", "y"},  # its label is the text
}
PARENTS = {
    "line": {"from", "to"},
    "segment": {"from", "to"},
    "vector": {"from", "to"},
    "circle": {"center", "through"},
}
OWN = {**NUMBERS, **PARENTS, "polygon": {"points"}, "function": {"expression"}}


def _check_element(element, kinds: dict[str, str]) -> None:
    """`kinds`: id -> kind of the elements before it, the only ones it may name."""
    if not isinstance(element, dict):
        raise InvalidDocument("malformed")
    kind = element.get("kind")
    check_choice(kind, OWN.keys())
    check_keys(element, {"id", "kind", "label", "color"} | OWN[kind])
    pk = check_string(element["id"])
    if not ID.fullmatch(pk) or pk in expressions.RESERVED or pk in kinds:
        raise InvalidDocument("malformed")
    check_plain(element["label"])
    if kind == "text":
        check_filled(element["label"])
    check_choice(element["color"], COLOURS)
    for name in NUMBERS.get(kind, ()):
        check_number(element[name])
    if kind == "slider":
        ends = (element["x1"], element["y1"]) != (element["x2"], element["y2"])
        low, start, high = element["min"], element["start"], element["max"]
        if not (ends and low <= start <= high and low < high):
            raise InvalidDocument("malformed")
    elif kind == "function":
        sliders = {name for name, of in kinds.items() if of == "slider"}
        expressions.parse(element["expression"], sliders)
    elif kind == "polygon" or kind in PARENTS:
        named = element["points"] if kind == "polygon" else [element[n] for n in PARENTS[kind]]
        if not isinstance(named, list) or (kind == "polygon" and not 3 <= len(named) <= len(kinds)):
            raise InvalidDocument("malformed")
        points = {name for name, of in kinds.items() if of == "point"}
        for parent in named:
            check_choice(parent, points)
        if len(set(named)) != len(named):
            raise InvalidDocument("malformed")
    kinds[pk] = kind


def _check_board(spec) -> None:
    check_keys(spec, {"box", "axis", "grid", "elements"})
    box, elements = spec["box"], spec["elements"]
    if not isinstance(box, list) or len(box) != 4 or not isinstance(elements, list):
        raise InvalidDocument("malformed")
    for number in box:
        check_number(number)
    # The upper left corner, then the lower right one, as JSXGraph takes them.
    if not (box[0] < box[2] and box[1] > box[3]):
        raise InvalidDocument("malformed")
    if type(spec["axis"]) is not bool or type(spec["grid"]) is not bool:
        raise InvalidDocument("malformed")
    if len(elements) > MAX_ELEMENTS:
        raise InvalidDocument("too_many_elements")
    kinds: dict[str, str] = {}
    for element in elements:
        _check_element(element, kinds)


# --- a structure ----------------------------------------------------------------------------------

KET_PART = re.compile(r"mol[0-9]{1,4}|rg[1-9][0-9]{0,3}")
# Not `image`, which holds a whole SVG, and not `text`, which holds a document of its own.
KET_NODES = {"arrow", "multi-tailed-arrow", "plus", "simpleObject"}
# What Ketcher 3.18 writes of a structure (its schema.json and toKet/), at any depth.
KET_KEYS = set(
    "type data mode pos height x y z location prop selected head spine tails position"
    " atoms bonds sgroups stereoFlagPosition properties key value rlogic number range resth ifthen"
    " fragments label alias charge explicitValence isotope radical attachmentPoints cip mapping"
    " elements notList stereoLabel stereoParity ringBondCount substitutionCount unsaturatedAtom"
    " hCount implicitHCount invRet exactChangeFlag queryProperties aromaticity ringMembership"
    " ringSize connectivity chirality customQuery $refs stereo topology center mul subscript"
    " subtype name expanded id class attachmentAtom leavingAtom attachmentId placement display"
    " context fieldName fieldData".split()
)
STEREO_GROUP = re.compile(r"&[0-9]{1,3}")  # Ketcher's name for one: the one "&" there is


def _check_ket_value(value, depth: int) -> None:
    if depth > MAX_KET_DEPTH:
        raise InvalidDocument("too_deep")
    if isinstance(value, dict):
        if value.keys() - KET_KEYS:
            raise InvalidDocument("unknown_attribute")
        for child in value.values():
            _check_ket_value(child, depth + 1)
    elif isinstance(value, list):
        for child in value:
            _check_ket_value(child, depth + 1)
    elif isinstance(value, str):
        if not STEREO_GROUP.fullmatch(value):
            check_plain(value)
    elif value is not None and type(value) is not bool:
        check_number(value)


def _check_ket(ket) -> None:
    if not isinstance(ket, dict):
        raise InvalidDocument("malformed")
    parts = {name for name in ket if KET_PART.fullmatch(name)}
    if ket.keys() - parts - {"ket_version", "header", "root"}:
        raise InvalidDocument("unknown_attribute")
    check_plain(ket.get("ket_version", ""))
    if "header" in ket:
        check_keys(ket["header"], {"moleculeName"})
        check_plain(ket["header"]["moleculeName"])
    for name in parts:
        # Ketcher reads what a node refers to by the type it says it has.
        kind = "molecule" if name.startswith("mol") else "rgroup"
        if not isinstance(ket[name], dict) or ket[name].get("type") != kind:
            raise InvalidDocument("malformed")
        _check_ket_value(ket[name], 1)
    root = ket.get("root")
    check_keys(root, {"nodes"})
    if not isinstance(root["nodes"], list) or not root["nodes"]:
        raise InvalidDocument("malformed")
    for node in root["nodes"]:
        if not isinstance(node, dict):
            raise InvalidDocument("malformed")
        if "$ref" in node:
            check_keys(node, {"$ref"})
            check_choice(node["$ref"], parts)
        else:
            check_choice(node.get("type"), KET_NODES)
            _check_ket_value(node, 1)
    # Last: only now is it known to be shallow and made of what can be encoded.
    size = len(json.dumps(ket, ensure_ascii=False, separators=(",", ":")).encode())
    if size > MAX_KET_BYTES:
        raise InvalidDocument("too_large")


def _check_molfile(molfile) -> None:
    if len(check_string(molfile)) > MAX_MOLFILE_LENGTH:
        raise InvalidDocument("too_large")
    # Printable ASCII without "<", ">" and "&".
    if not re.fullmatch(r"[\r\n !-%'-;=?-~]+", molfile) or not is_molfile(molfile.splitlines()):
        raise InvalidDocument("malformed")


# --- a labelled image -----------------------------------------------------------------------------


def _check_labels(labels) -> None:
    if not isinstance(labels, list) or not labels:
        raise InvalidDocument("malformed")
    if len(labels) > MAX_LABELS:
        raise InvalidDocument("too_many_elements")
    for label in labels:
        check_keys(label, {"x", "y", "text"})
        for name in ("x", "y"):
            check_number(label[name])
            if not 0 <= label[name] <= 1:
                raise InvalidDocument("malformed")
        check_plain(check_filled(label["text"]))


def check_block(kind: str, attrs: dict) -> None:
    """`InvalidDocument` if these are not the attributes of a block of this kind. That it has them
    all and no other is known (`ATTRIBUTES`)."""
    if type(attrs["v"]) is not int or attrs["v"] != VERSION:
        raise InvalidDocument("malformed")
    check_filled(attrs["alt"])
    for name in USES[kind]:
        check_row_id(attrs[name])
    if kind == "board":
        _check_board(attrs["spec"])
    elif kind == "molecule":
        if "ket" in attrs:
            _check_ket(attrs["ket"])
        _check_molfile(attrs["molfile"])
    elif kind == "molecule3d":
        check_choice(attrs["format"], set(FORMATS))
        check_choice(attrs["style"], STYLES)
        if type(attrs["spin"]) is not bool:
            raise InvalidDocument("malformed")
    else:
        _check_labels(attrs["labels"])
