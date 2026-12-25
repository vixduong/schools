"""The subject blocks (content/blocks.py): what is not listed is refused."""

import copy
import json
from time import process_time

import pytest

from content.blocks import check_block
from content.schema import InvalidDocument, file_formats, uses, validate

from .test_schema import bullets, callout, cell, code_of, doc, image, item, paragraph, table

SCRIPTS = [
    "<script>alert(1)</script>",
    "<SCRIPT>",
    "<img src=x onerror=alert(1)>",
    "a<b",
    "&lt;script&gt;",
    "&#60;script&#62;",
    "\\x3cscript\\x3e",
    "\N{FULLWIDTH LESS-THAN SIGN}script\N{FULLWIDTH GREATER-THAN SIGN}",
    "\N{SMALL LESS-THAN SIGN}script\N{SMALL GREATER-THAN SIGN}",
    "\N{FULLWIDTH AMPERSAND}lt;",
    "a\nb",
    "a\N{NO-BREAK SPACE}b",
    "a\N{RIGHT-TO-LEFT OVERRIDE}b",
    "a\N{ZERO WIDTH SPACE}b",
    "a\N{HANGUL FILLER}b",
    "x" * 101,
]


def element(kind, pk="", **fields):
    return {"id": pk or kind, "kind": kind, "label": "", "color": "ink", **fields}


def point(pk, x=0, y=0, **fields):
    return element("point", pk, x=x, y=y, **fields)


def slider(pk="a", **fields):
    numbers = {"x1": 0, "y1": 0, "x2": 2, "y2": 0, "min": -5, "start": 1, "max": 5}
    return element("slider", pk, **{**numbers, **fields})


def graph(expression="a*x^2", **fields):
    return element("function", "f", expression=expression, **fields)


POINTS = [point("A"), point("B", 1.5, -2), point("C", 3, 4, label="Đỉnh C′", color="accent")]
ELEMENTS = [
    *POINTS,
    element("line", **{"from": "A", "to": "B"}),
    element("segment", **{"from": "B", "to": "C"}),
    element("vector", **{"from": "A", "to": "C"}),
    element("circle", center="A", through="B"),
    element("polygon", points=["A", "B", "C"]),
    slider(label="a"),
    graph(),
    element("text", x=1, y=1, label="Đồ thị hàm số y = ax²"),
]


def board(*elements, **spec):
    given = {"box": [-5, 5, 5, -5], "axis": True, "grid": False, "elements": list(elements)}
    return {
        "type": "board",
        "attrs": {"v": 1, "spec": {**given, **spec}, "alt": "Hình", "snapshot": 3},
    }


MOLFILE = "\n".join(
    [
        "",
        "  Ketcher 122420260000",
        "",
        "  2  1  0  0  0  0            999 V2000",
        "    0.0000    0.0000    0.0000 C   0  0",
        "    1.0000    0.0000    0.0000 O   0  0",
        "  1  2  1  0  0  0",
        "M  END",
        "",
    ]
)
MOLECULE = {
    "type": "molecule",
    "atoms": [
        {"label": "C", "location": [0, 0, 0], "stereoLabel": "&1"},
        {"label": "O", "location": [1, 0.5, 0], "charge": -1, "alias": "nhóm OH"},
    ],
    "bonds": [{"type": 1, "atoms": [0, 1]}],
    "sgroups": [{"type": "SUP", "atoms": [1], "name": "OH", "expanded": False, "id": 0}],
    "stereoFlagPosition": {"x": 1, "y": 2, "z": 0},
}
ARROW = {
    "type": "arrow",
    "data": {"mode": "open-angle", "pos": [{"x": 0, "y": 0, "z": 0}, {"x": 1, "y": 0, "z": 0}]},
}
KET = {
    "ket_version": "2.0.0",
    "header": {"moleculeName": "Etanol"},
    "root": {
        "nodes": [
            {"$ref": "mol0"},
            {"$ref": "rg1"},
            ARROW,
            {"type": "plus", "location": [1, 0, 0], "prop": {}},
        ]
    },
    "mol0": MOLECULE,
    "rg1": {"type": "rgroup", "rlogic": {"number": 1}, "atoms": MOLECULE["atoms"]},
}


def molecule(**attrs):
    given = {"v": 1, "ket": KET, "molfile": MOLFILE, "alt": "Etanol", "snapshot": 4}
    return {"type": "molecule", "attrs": {**given, **attrs}}


def ket(**keys):
    return molecule(ket={**KET, **keys})


def drawn(**attrs):
    """A structure as OpenChemLib gives it: its molfile alone."""
    given = {"v": 1, "molfile": MOLFILE, "alt": "Etanol", "snapshot": 4}
    return {"type": "molecule", "attrs": {**given, **attrs}}


def molecule3d(**attrs):
    given = {"file": 5, "format": "pdb", "style": "stick", "spin": False}
    return {
        "type": "molecule3d",
        "attrs": {"v": 1, **given, "alt": "Phân tử nước", "snapshot": 6, **attrs},
    }


def label(x=0.5, y=0.5, text="Nhân tế bào"):
    return {"x": x, "y": y, "text": text}


def labelled(*labels, **attrs):
    given = {"v": 1, "image": 7, "labels": list(labels or (label(),)), "alt": "Tế bào"}
    return {"type": "labelledImage", "attrs": {**given, **attrs}}


BLOCKS = [
    board(*ELEMENTS),
    molecule(),
    drawn(),
    molecule3d(),
    labelled(label(0, 1), label(1, 0.25)),
]


@pytest.mark.parametrize("profile", ["question", "lesson"])
@pytest.mark.parametrize("block", BLOCKS, ids=lambda b: b["type"])
def test_a_block_is_accepted_in_a_question_and_a_lesson_and_kept_as_it_is(block, profile):
    document = doc(block, bullets(item(paragraph(), block)), table(cell(block)))
    before = json.dumps(document)
    assert json.dumps(validate(document, profile)) == before


def test_a_callout_holds_blocks():
    validate(doc(callout("example", *BLOCKS)), "lesson")


def test_what_a_document_uses_is_found_at_any_depth():
    document = doc(image(9), table(cell(*BLOCKS)))
    assert uses(document) == {"image": {4, 6, 7, 9}, "figure": {3}, "file": {5}}
    assert file_formats(document) == {(5, "pdb")}
    assert uses(doc()) == {"image": set(), "figure": set(), "file": set()}


def test_the_blocks_count_with_the_images():
    validate(doc(*[image()] * 10, *[labelled()] * 10))
    assert code_of(doc(*[image()] * 10, *[labelled()] * 11)) == "too_many_images"
    assert code_of(doc(*[board()] * 21)) == "too_many_images"


# --- the node -------------------------------------------------------------------------------------


@pytest.mark.parametrize("block", BLOCKS, ids=lambda b: b["type"])
def test_a_block_has_its_attributes_and_no_other(block):
    for name in block["attrs"].keys() - {"ket"}:  # a structure drawn in OpenChemLib has none
        attrs = {k: v for k, v in block["attrs"].items() if k != name}
        assert code_of(doc({**block, "attrs": attrs})) == "malformed", name
    for extra in ("html", "onload", "src", "class", "__proto__"):
        attrs = {**block["attrs"], extra: "x"}
        assert code_of(doc({**block, "attrs": attrs})) == "unknown_attribute", extra
    assert code_of(doc({**block, "onclick": "x"})) == "unknown_attribute"
    assert code_of(doc({**block, "content": [paragraph()]})) == "unknown_attribute"
    assert code_of(doc({**block, "marks": []})) == "unknown_attribute"
    assert code_of(doc(paragraph(block))) == "misplaced_node"


@pytest.mark.parametrize("block", BLOCKS, ids=lambda b: b["type"])
@pytest.mark.parametrize("version", [0, 2, True, 1.0, "1", None])
def test_a_block_is_of_version_1(block, version):
    assert code_of(doc({**block, "attrs": {**block["attrs"], "v": version}})) == "malformed"


@pytest.mark.parametrize("block", BLOCKS, ids=lambda b: b["type"])
def test_a_block_has_a_description_and_real_ids(block):
    for alt, code in (("", "malformed"), (" \n", "malformed"), (1, "malformed")):
        assert code_of(doc({**block, "attrs": {**block["attrs"], "alt": alt}})) == code
    bad = {**block, "attrs": {**block["attrs"], "alt": "a\x00"}}
    assert code_of(doc(bad)) == "bad_character"
    for name in {"snapshot", "file", "image"} & block["attrs"].keys():
        for pk in (0, -1, True, 1.0, "1", None, [1], {"figure": 1}, 2**63, 10**4000):
            attrs = {**block["attrs"], name: pk}
            assert code_of(doc({**block, "attrs": attrs})) == "malformed", (name, str(pk)[:9])


# --- a board --------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("spec", "code"),
    [
        ({"box": [0, 1, 1]}, "malformed"),
        ({"box": [0, 1, 1, 0, 0]}, "malformed"),
        ({"box": "0,1,1,0"}, "malformed"),
        ({"box": [1, 1, 1, 0]}, "malformed"),  # no width
        ({"box": [0, 0, 1, 1]}, "malformed"),  # upside down
        ({"box": [0, 1, "1", 0]}, "malformed"),
        ({"box": [0, float("inf"), 1, 0]}, "malformed"),
        ({"box": [0, 1_000_001, 1, 0]}, "malformed"),
        ({"axis": 1}, "malformed"),
        ({"axis": None}, "malformed"),
        ({"grid": "true"}, "malformed"),
        ({"elements": {}}, "malformed"),
        ({"elements": None}, "malformed"),
        ({"renderer": "canvas"}, "unknown_attribute"),
        ({"script": "alert(1)"}, "unknown_attribute"),
    ],
    ids=str,
)
def test_a_spec_out_of_shape_is_refused(spec, code):
    assert code_of(doc(board(**spec))) == code


@pytest.mark.parametrize("spec", [None, [], "board", '{"box": []}'])
def test_a_spec_is_an_object(spec):
    given = board()
    given["attrs"]["spec"] = spec
    assert code_of(doc(given)) == "malformed"


@pytest.mark.parametrize("name", ["box", "axis", "grid", "elements"])
def test_a_spec_has_every_key(name):
    given = board()
    del given["attrs"]["spec"][name]
    assert code_of(doc(given)) == "malformed"


def test_a_board_holds_one_hundred_elements():
    validate(doc(board()))
    validate(doc(board(*[point(f"P{n}") for n in range(100)])))
    assert code_of(doc(board(*[point(f"P{n}") for n in range(101)]))) == "too_many_elements"


def test_too_many_elements_are_not_looked_at():
    assert code_of(doc(board(*["x"] * 101))) == "too_many_elements"


@pytest.mark.parametrize("given", ELEMENTS, ids=lambda e: e["id"])
def test_an_element_has_the_keys_of_its_kind_and_no_other(given):
    before = [e for e in (*POINTS, slider()) if e["id"] != given["id"]]
    validate(doc(board(*before, given)))
    for name in given:
        less = {k: v for k, v in given.items() if k != name}
        assert code_of(doc(board(*before, less))) == "malformed", name
    for extra in ("onclick", "display", "parse", "html", "name", "visible", "__proto__"):
        more = {**given, extra: "x"}
        assert code_of(doc(board(*before, more))) == "unknown_attribute", extra
    for name, value in given.items():
        for bad in (None, True, {}, {"a": 1}, [None], ["A"], "nope()", 1e7):
            if name in ("id", "label") and bad == "nope()":
                bad = "<b>"
            with pytest.raises(InvalidDocument):
                check_block("board", board(*before, {**given, name: bad})["attrs"])
        assert given[name] is value


@pytest.mark.parametrize(
    "kind",
    ["image", "html", "foreignobject", "curve", "Point", "button", "input", "", None, ["point"]],
)
def test_another_kind_of_element_is_refused(kind):
    assert code_of(doc(board({**point("A"), "kind": kind}))) == "malformed"


@pytest.mark.parametrize("given", [None, "point", 1, ["point"], [["id", "A"]]])
def test_an_element_is_an_object(given):
    assert code_of(doc(board(given))) == "malformed"


@pytest.mark.parametrize(
    "number",
    [1_000_000.5, -1_000_001, float("inf"), float("-inf"), float("nan"), 10**4000],
    ids=lambda n: str(n)[:12],
)
def test_a_number_is_finite_and_within_a_million(number):
    validate(doc(board(point("A", 1_000_000, -1e6))))
    assert code_of(doc(board(point("A", number)))) == "malformed"
    assert code_of(doc(board(point("A", y=number)))) == "malformed"
    for name in ("x1", "y1", "x2", "y2", "min", "start", "max"):
        assert code_of(doc(board(slider(**{name: number})))) == "malformed", name


@pytest.mark.parametrize(
    "fields",
    [
        {"min": 2, "start": 1},
        {"max": 0, "start": 1},
        {"min": 1, "start": 1, "max": 1},
        {"x2": 0},  # no length
    ],
    ids=str,
)
def test_a_slider_starts_between_its_ends(fields):
    assert code_of(doc(board(slider(**fields)))) == "malformed"


@pytest.mark.parametrize(
    "elements",
    [
        [element("line", **{"from": "A", "to": "B"}), point("A"), point("B")],
        [point("A"), element("line", **{"from": "A", "to": "B"}), point("B")],
        [point("A"), element("line", "l", **{"from": "A", "to": "l"})],
        [point("A"), element("line", **{"from": "A", "to": "A"})],
        [point("A"), slider("a"), element("line", **{"from": "A", "to": "a"})],
        [point("A"), element("circle", center="A", through="Z")],
        [*POINTS, element("polygon", points=["A", "B"])],
        [*POINTS, element("polygon", points=["A", "B", "A"])],
        [*POINTS, element("polygon", points=["A", "B", "D"])],
        [*POINTS, element("polygon", points="ABC")],
        [*POINTS, element("polygon", points=["A", "B", ["C"]])],
        [point("A"), point("A")],
        [point("A"), element("line", **{"from": "A", "to": {"x": 1}})],
    ],
    ids=lambda e: " ".join(str(one["id"]) for one in e),
)
def test_a_parent_is_an_earlier_point_and_an_id_is_used_once(elements):
    """So there is no cycle."""
    assert code_of(doc(board(*elements))) == "malformed"


def test_a_polygon_of_more_points_than_there_are_takes_no_time():
    points = [point(f"P{n}") for n in range(99)]
    started = process_time()
    with pytest.raises(InvalidDocument, match="malformed"):
        check_block("board", board(*points, element("polygon", points=["P1"] * 500_000))["attrs"])
    assert process_time() - started < 0.5


@pytest.mark.parametrize(
    "pk",
    ["", "x", "sin", "log", "1a", "a b", "a-b", "a_b", "a.b", "đ", "\N{CYRILLIC SMALL LETTER A}"]
    + ["__proto__", "a\n", "a" * 21, 1, None, ["a"]],
    ids=ascii,
)
def test_an_id_is_a_short_plain_name_that_the_grammar_does_not_use(pk):
    assert code_of(doc(board({**point("A"), "id": pk}))) == "malformed"


def test_a_function_uses_the_sliders_before_it_only():
    validate(doc(board(slider("k"), graph("k*x"))))
    for elements in (
        [graph("k*x"), slider("k")],
        [point("k"), graph("k*x")],
        [slider("k"), graph("k*z")],
        [graph("f")],
    ):
        assert code_of(doc(board(*elements))) == "bad_expression"


@pytest.mark.parametrize(
    "text",
    [
        "alert(1)",
        "constructor",
        "x;alert(1)",
        "x[0]",
        "\N{FULLWIDTH LATIN SMALL LETTER X}",
        "\N{CYRILLIC SMALL LETTER HA}",
        "x\N{MINUS SIGN}1",
        "function(x){return x}",
        "x" * 201,
    ],
    ids=ascii,
)
def test_a_function_is_of_the_grammar(text):
    assert code_of(doc(board(graph(text)))) == "bad_expression"


@pytest.mark.parametrize("text", SCRIPTS, ids=ascii)
def test_a_label_is_plain_text(text):
    for given in (*ELEMENTS[:4], slider(), element("text", x=1, y=1)):
        before = [e for e in POINTS if e["id"] != given["id"]]
        assert code_of(doc(board(*before, {**given, "label": text}))) == "bad_text"


def test_a_label_holds_one_hundred_characters_of_any_language_and_a_text_is_not_empty():
    for text in ("x" * 100, "Đường tròn (O; 3 cm) ⟂ ∠ABC ≤ 90°", "A′ + B² = 5 €"):
        validate(doc(board(point("A", label=text))))
    assert code_of(doc(board(element("text", x=1, y=1, label=" ")))) == "malformed"


@pytest.mark.parametrize(
    "color", ["red", "#ff0000", "url(#a)", "INK", "", "ink ", None, 1, ["ink"]]
)
def test_a_colour_is_one_of_the_palette_by_name(color):
    for name in ("ink", "muted", "accent", "error", "success"):
        validate(doc(board(point("A", color=name))))
    assert code_of(doc(board(point("A", color=color)))) == "malformed"


# --- a structure ----------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("keys", "code"),
    [
        ({"script": "x"}, "unknown_attribute"),
        ({"mol": MOLECULE}, "unknown_attribute"),
        ({"mol0\n": MOLECULE}, "unknown_attribute"),
        ({"mol0x": MOLECULE}, "unknown_attribute"),
        ({"MOL0": MOLECULE}, "unknown_attribute"),
        ({"rg0": KET["rg1"]}, "unknown_attribute"),
        ({"monomerTemplate-A": {}}, "unknown_attribute"),
        ({"__proto__": {}}, "unknown_attribute"),
        ({"root": None}, "malformed"),
        ({"root": {}}, "malformed"),
        ({"root": {"nodes": []}}, "malformed"),
        ({"root": {"nodes": {"0": {"$ref": "mol0"}}}}, "malformed"),
        ({"root": {"nodes": ["mol0"]}}, "malformed"),
        ({"root": {"nodes": [{"$ref": "mol0"}], "connections": []}}, "unknown_attribute"),
        ({"root": {"nodes": [{"$ref": "mol7"}]}}, "malformed"),
        ({"root": {"nodes": [{"$ref": "root"}]}}, "malformed"),
        ({"root": {"nodes": [{"$ref": ["mol0"]}]}}, "malformed"),
        ({"root": {"nodes": [{"$ref": "mol0", "type": "image"}]}}, "unknown_attribute"),
        ({"ket_version": {"a": 1}}, "malformed"),
        ({"header": "x"}, "malformed"),
        ({"mol0": {**MOLECULE, "type": "image"}}, "malformed"),
        ({"mol0": {"atoms": []}}, "malformed"),
        ({"mol0": []}, "malformed"),
        ({"rg1": MOLECULE}, "malformed"),
        ({"mol0": {**MOLECULE, "onload": "x"}}, "unknown_attribute"),
        ({"mol0": {**MOLECULE, "__proto__": {}}}, "unknown_attribute"),
        ({"mol0": {**MOLECULE, "atoms": [{"label": "C", "href": "x"}]}}, "unknown_attribute"),
        ({"mol0": {**MOLECULE, "atoms": [{"label": "C", "charge": 1e7}]}}, "malformed"),
        ({"mol0": {**MOLECULE, "atoms": [{"label": "C", "charge": float("nan")}]}}, "malformed"),
        ({"mol0": {**MOLECULE, "atoms": [{"label": "C", "charge": 10**4000}]}}, "malformed"),
        ({"mol0": {**MOLECULE, "atoms": [{"label": "a\x00"}]}}, "bad_character"),
    ],
    ids=lambda v: str(v)[:60],
)
def test_a_ket_holds_what_is_listed(keys, code):
    assert code_of(doc(ket(**keys))) == code


@pytest.mark.parametrize(
    "node",
    [
        # Ketcher's own image node: a whole SVG, encoded.
        {"type": "image", "format": "image/svg+xml", "data": "PHN2Zy8+" * 20, "boundingBox": {}},
        {"type": "text", "data": {"content": '{"blocks": []}', "position": {"x": 0, "y": 0}}},
        {"type": "text", "boundingBox": {}, "paragraphs": []},
        {"type": "monomer"},
        {"type": "Arrow", "data": {}},
        {"type": ["arrow"]},
        {"type": None},
        {},
    ],
    ids=lambda n: str(n)[:50],
)
def test_a_ket_holds_no_image_and_no_document(node):
    assert code_of(doc(ket(root={"nodes": [node]}))) in ("malformed", "unknown_attribute")


@pytest.mark.parametrize("text", [*SCRIPTS, "&1;", "&#1"], ids=ascii)
def test_every_text_in_a_ket_is_plain(text):
    atom = {"label": "C", "location": [0, 0, 0]}
    for keys in (
        {"mol0": {**MOLECULE, "atoms": [{**atom, "alias": text}]}},
        {"mol0": {**MOLECULE, "atoms": [{**atom, "label": text}]}},
        {"mol0": {**MOLECULE, "sgroups": [{"type": "DAT", "atoms": [0], "fieldData": text}]}},
        {"header": {"moleculeName": text}},
        {"ket_version": text},
        {"root": {"nodes": [{"$ref": "mol0"}, {"type": "arrow", "data": {"mode": text}}]}},
    ):
        assert code_of(doc(ket(**keys))) == "bad_text"


def test_a_ket_is_an_object_of_its_keys():
    for given in (None, [], json.dumps(KET), {}, {"root": KET["root"]}):
        assert code_of(doc(molecule(ket=given))) == "malformed"


def test_a_ket_is_bounded_in_size_and_depth():
    atoms = [{"label": "C", "location": [0.123456789, 0, 0]}] * 2400
    big = {**KET, "mol0": {**MOLECULE, "atoms": atoms}}
    assert len(json.dumps(big, separators=(",", ":"))) > 100_000
    with pytest.raises(InvalidDocument, match="too_large"):
        check_block("molecule", molecule(ket=big)["attrs"])
    big["mol0"]["atoms"] = atoms[:1000]
    check_block("molecule", molecule(ket=big)["attrs"])
    nested = []
    for _ in range(50_000):
        nested = [nested]
    assert code_of(doc(ket(mol0={**MOLECULE, "atoms": nested}))) == "too_deep"
    nested = []
    for _ in range(10):
        nested = [nested]
    check_block("molecule", ket(mol0={**MOLECULE, "atoms": nested})["attrs"])
    with pytest.raises(InvalidDocument, match="too_deep"):
        check_block("molecule", ket(mol0={**MOLECULE, "atoms": [nested]})["attrs"])


@pytest.mark.parametrize(
    ("molfile", "code"),
    [
        ("", "malformed"),
        (None, "malformed"),
        ({"a": 1}, "malformed"),
        ("<svg onload=alert(1)>", "malformed"),
        (MOLFILE.replace("Ketcher", "<script>"), "malformed"),
        (MOLFILE.replace("Ketcher", "&lt;"), "malformed"),
        (MOLFILE.replace("Ketcher", "Kétcher"), "malformed"),
        (MOLFILE.replace("Ketcher", "\x1b[0m"), "malformed"),
        (MOLFILE.replace("Ketcher", "\x00"), "bad_character"),
        (MOLFILE.replace("V2000", "V9000"), "malformed"),
        (MOLFILE.replace("M  END", ""), "malformed"),
        (MOLFILE + " " * 50_000, "too_large"),
    ],
    ids=lambda v: str(v)[:40],
)
def test_a_molfile_is_a_printable_molfile(molfile, code):
    assert code_of(doc(molecule(molfile=molfile))) == code


def test_a_molfile_of_either_version_and_line_end_is_accepted():
    validate(doc(molecule(molfile=MOLFILE.replace("V2000", "V3000"))))
    validate(doc(molecule(molfile=MOLFILE.replace("\n", "\r\n"))))


# --- a molecule and a labelled image --------------------------------------------------------------


@pytest.mark.parametrize(
    "attrs",
    [
        {"format": "cif"},
        {"format": "PDB"},
        {"format": None},
        {"format": ["pdb"]},
        {"style": "surface"},
        {"style": {"stick": {}}},
        {"spin": 1},
        {"spin": "x"},
        {"spin": None},
    ],
    ids=str,
)
def test_a_molecule_has_a_known_format_and_style(attrs):
    assert code_of(doc(molecule3d(**attrs))) == "malformed"


def test_a_molecule_is_shown_in_each_style():
    for style in ("stick", "sphere", "cartoon"):
        validate(doc(molecule3d(style=style, format="sdf", spin=True)))


@pytest.mark.parametrize(
    ("labels", "code"),
    [
        ([], "malformed"),
        ({}, "malformed"),
        (["x"], "malformed"),
        ([{"x": 0, "y": 0}], "malformed"),
        ([{**label(), "href": "x"}], "unknown_attribute"),
        ([label(x=1.01)], "malformed"),
        ([label(y=-0.01)], "malformed"),
        ([label(x=True)], "malformed"),
        ([label(x="0.5")], "malformed"),
        ([label(y=float("nan"))], "malformed"),
        ([label(text="")], "malformed"),
        ([label(text=None)], "malformed"),
        ([label()] * 31, "too_many_elements"),
        *(([label(text=text)], "bad_text") for text in SCRIPTS),
    ],
    ids=lambda v: ascii(v)[:50],
)
def test_the_labels_of_an_image_are_bounded(labels, code):
    validate(doc(labelled(*[label()] * 30)))
    assert code_of(doc(labelled(labels=labels))) == code


def test_checking_changes_nothing():
    given = copy.deepcopy(BLOCKS)
    for block in given:
        check_block(block["type"], block["attrs"])
    assert given == BLOCKS
