"""What is stored of an uploaded SVG (content/figures.py): shapes and words, written anew."""

import re
from time import process_time
from xml.etree import ElementTree

import pytest

from content import figures
from content.figures import RefusedFigure, reduce

SVG = 'xmlns="http://www.w3.org/2000/svg"'
XLINK = 'xmlns:xlink="http://www.w3.org/1999/xlink"'
PATH = '<path d="M0 0L9 9"/>'


def svg(inside=PATH, attributes='viewBox="0 0 10 10"', before=""):
    return f"{before}<svg {SVG} {attributes}>{inside}</svg>".encode()


def reduced(*args, **kwargs):
    return reduce(svg(*args, **kwargs)).decode()


def code_of(data):
    with pytest.raises(RefusedFigure) as refused:
        reduce(data)
    return refused.value.code


# Everything the output may be made of, said again here and apart from the code.
TAGS = "svg g path line polyline polygon rect circle ellipse text tspan defs clipPath title".split()
SAFE_VALUE = re.compile(r"[\w#%.,+\-() ]*|url\(#c[0-9]+\)|http://www\.w3\.org/2000/svg")


def check_safe(output: str):
    """No script, handler, address, foreign, animated or nested element, style, entity."""
    root = ElementTree.fromstring(output)
    for element in root.iter():
        namespace, _, name = element.tag.rpartition("}")
        assert (namespace, name in TAGS) == ("{http://www.w3.org/2000/svg", True), element.tag
        assert name != "svg" or element is root
        for attribute, value in element.attrib.items():
            assert re.fullmatch(r"[a-zA-Z][a-zA-Z0-9-]*", attribute), attribute
            assert not attribute.lower().startswith("on"), attribute
            assert attribute.lower() not in ("style", "href", "src", "class", "begin"), attribute
            assert SAFE_VALUE.fullmatch(value), (attribute, value)
            assert "url" not in value or attribute == "clip-path"
    assert "<!" not in output and "<?" not in output
    assert output.count("xmlns") == 1


FIGURE = (
    '<title>Tam giác ABC</title><defs><clipPath id="khung"><rect x="0" y="0" width="9" height="9"/>'
    '</clipPath></defs><g clip-path="url(#khung)" transform="translate(1, 2) rotate(-30)">'
    '<line x1="0" y1="0" x2="9.5" y2="1e1" stroke="#1a2b3c" stroke-width="2px"/>'
    '<polyline points="0,0 1,1 2,0" fill="none" stroke="rgb(1, 2, 3)" stroke-linecap="round"/>'
    '<polygon points="0,0 1,1 2,0" fill="red" fill-opacity="0.5" fill-rule="evenodd"/>'
    '<circle cx="5" cy="5" r="2"/><ellipse cx="5" cy="5" rx="2" ry="1" opacity=".5"/>'
    '<path d="M 0,0 C 1 1 2-2 3e0 3 z" vector-effect="non-scaling-stroke" visibility="hidden"/>'
    '<text x="1" y="2" font-size="12" font-family="Arial, sans-serif" font-weight="bold"'
    ' text-anchor="middle">Đỉnh <tspan dy="-3">A′</tspan> &lt; 90°</text></g>'
)


def test_a_plain_figure_is_kept():
    output = reduced(FIGURE, 'viewBox="0 0 10 10" width="100" height="100%"')
    expected = FIGURE.replace('id="khung"', 'id="c1"').replace("#khung", "#c1")
    expected = f'<svg {SVG} viewBox="0 0 10 10" width="100" height="100%">{expected}</svg>'
    assert ElementTree.canonicalize(output) == ElementTree.canonicalize(expected)
    check_safe(output)


def test_reducing_again_changes_nothing():
    once = reduce(svg(FIGURE))
    assert reduce(once) == once


HOSTILE = [
    "<script>alert(1)</script>",
    '<script href="https://evil.example/a.js"/>',
    "<ScRiPt>alert(1)</ScRiPt>",
    "<script><![CDATA[alert(1)]]></script>",
    '<x:script xmlns:x="http://www.w3.org/2000/svg">alert(1)</x:script>',
    '<h:script xmlns:h="http://www.w3.org/1999/xhtml">alert(1)</h:script>',
    '<g xmlns="http://www.w3.org/1999/xhtml"><path d="M0 0"/></g>',
    '<path xmlns="" d="evil"/>',
    "<foreignObject><body xmlns='http://www.w3.org/1999/xhtml'>evil</body></foreignObject>",
    "<foreignobject>evil</foreignobject>",
    '<iframe src="https://evil.example"/>',
    '<image href="https://evil.example/a.png" width="1" height="1"/>',
    f'<image {XLINK} xlink:href="data:image/svg+xml;base64,PHN2Zy8+"/>',
    '<feImage href="https://evil.example/a.png"/>',
    f'<use {XLINK} xlink:href="#a"/>',
    '<use href="https://evil.example/a.svg#a"/>',
    f'<a {XLINK} xlink:href="javascript:alert(1)"><path d="M0 0evil"/></a>',
    '<a href="&#106;avascript:alert(1)"><text>evil</text></a>',
    '<style>@import "https://evil.example/a.css";</style>',
    "<style><![CDATA[* { fill: url(https://evil.example) }]]></style>",
    '<animate attributeName="href" to="javascript:alert(1)"/>',
    '<set attributeName="onmouseover" to="alert(1)"/>',
    '<animateTransform attributeName="transform" to="evil"/>',
    '<animateMotion path="M0 0"/>',
    '<handler type="text/javascript">alert(1)</handler>',
    '<svg><path d="evil"/></svg>',
    '<symbol id="a"><path d="M0 0"/></symbol>',
    '<filter id="a"><feFlood/></filter>',
    '<pattern id="a"><path d="M0 0"/></pattern>',
    '<mask id="a"/><marker id="b"/><linearGradient id="c"/>',
    "<metadata>evil</metadata><desc>evil</desc>",
    "<!-- evil -->",
    '<?xml-stylesheet href="https://evil.example/a.css"?>',
    "<?php evil ?>",
    "evil<g>evil</g>",
    "<g><![CDATA[<script>evil</script>]]></g>",
]


@pytest.mark.parametrize("inside", HOSTILE, ids=lambda v: v[:50])
def test_an_element_that_is_not_listed_is_gone_with_all_in_it(inside):
    output = reduced(PATH + inside)
    check_safe(output)
    for word in ("script", "evil", "alert", "base64", "import"):
        assert word not in output.lower(), word
    assert PATH.replace("/>", " />") in output


def test_each_clip_path_has_an_id_of_its_own():
    clips = "".join(f'<clipPath id="{name}">{PATH}</clipPath>' for name in ("a", "a", "b"))
    output = reduced(clips + '<g clip-path="url(#b)">' + PATH + "</g>")
    assert [f'id="c{n}"' in output for n in (1, 2, 3)] == [True] * 3
    assert 'clip-path="url(#c3)"' in output


def test_a_listed_name_of_another_namespace_is_not_listed():
    output = reduced(
        PATH + '<path xmlns="http://www.w3.org/1999/xhtml" d="M7 7"/><path xmlns="" d="M8 8"/>'
    )
    assert output.count("<path") == 1 and PATH.replace("/>", " />") in output


@pytest.mark.parametrize(
    "attribute",
    [
        'onload="alert(1)"',
        'ONLOAD="alert(1)"',
        'oNcLiCk="alert(1)"',
        'onbegin="alert(1)"',
        'href="https://evil.example"',
        'src="https://evil.example"',
        f'{XLINK} xlink:href="https://evil.example"',
        'xmlns:x="http://www.w3.org/1999/xlink" x:href="javascript:alert(1)"',
        'xmlns:e="http://www.w3.org/2001/xml-events" e:event="click"',
        'xml:base="https://evil.example/"',
        'xml:space="preserve"',
        'style="fill: url(https://evil.example/a.svg#b)"',
        'style="background: u\\72l(https://evil.example)"',
        'STYLE="fill: red"',
        'class="fixed inset-0"',
        'data-x="evil"',
        'tabindex="0"',
        'id="evil"',
        'filter="url(#a)"',
        'mask="url(#a)"',
        'marker-end="url(#a)"',
        'cursor="url(https://evil.example/a.cur), auto"',
        'fill="url(https://evil.example/a.svg#b)"',
        'fill="URL(//evil.example)"',
        'fill="url(#a)"',
        'fill="u&#114;l(https://evil.example)"',
        'fill="u\\72 l(https://evil.example)"',
        'fill="url&#40;https://evil.example&#41;"',
        'fill="javascript:alert(1)"',
        'fill="var(--evil)"',
        'fill="image-set(evil)"',
        'fill="red;evil"',
        'stroke="red /* evil */"',
        'stroke="expression(alert(1))"',
        'stroke-width="calc(1px + evil)"',
        'transform="evil(1)"',
        'transform="rotate(1) url(evil)"',
        'font-family="url(evil)"',
        'font-size="12;evil"',
        'opacity="attr(evil)"',
        'clip-path="url(#evil)"',
        'clip-path="url(https://evil.example/a.svg#a)"',
        'clip-path="path(evil)"',
        'width="\N{FULLWIDTH DIGIT ONE}"',
        'width="\N{ARABIC-INDIC DIGIT THREE}"',
        'fill="r\N{LATIN SMALL LETTER DOTLESS I}d"',
    ],
    ids=ascii,
)
@pytest.mark.parametrize("tag", ["svg", "g", "path", "text"])
def test_an_attribute_that_is_not_listed_or_has_another_value_is_gone(attribute, tag):
    if tag == "svg":
        output = reduced(PATH, attribute)
        assert output == f"<svg {SVG}>{PATH.replace('/>', ' />')}</svg>"
    else:
        output = reduced(f"{PATH}<{tag} {attribute}/>")
        assert f"<{tag} />" in output
    check_safe(output)


@pytest.mark.parametrize(
    "value",
    [
        "0 0 1 1 url(evil)",
        "evil",
        "0 0 1 1;",
        "0\\30",
        "0&#0010;0 1 1<",
        "\N{FULLWIDTH DIGIT ONE} 0 1 1",
    ],
    ids=ascii,
)
def test_a_list_of_numbers_is_numbers(value):
    value = value.replace("<", "&lt;")
    output = reduced(f'{PATH}<polygon points="{value}"/><path d="{value}"/>', f'viewBox="{value}"')
    assert output == f"<svg {SVG}>{PATH.replace('/>', ' />')}<polygon /><path /></svg>"


# --- clipping -------------------------------------------------------------------------------------


def test_an_id_is_ours_and_only_a_clip_path_has_one():
    inside = (
        '<g clip-path="url(#sau)"><path id="p" d="M0 0"/></g>'  # named before it comes
        '<clipPath id="sau"><rect width="1" height="1"/></clipPath>'
        '<clipPath id="sau"><rect width="2" height="2"/></clipPath>'
        '<g clip-path="url(&quot;#sau&quot;)"/><g clip-path="url(#p)"/><g clip-path="url(#c2)"/>'
    )
    output = reduced(inside)
    check_safe(output)
    assert re.findall(r' id="(.*?)"', output) == ["c1", "c2"]
    assert re.findall(r'clip-path="(.*?)"', output) == ["url(#c1)", "url(#c1)"]


def test_a_clip_path_holds_50_elements():
    """A reader's browser draws them again for each element that is clipped."""

    def clips(*sizes):
        return svg(PATH + "".join(f"<clipPath>{PATH * size}</clipPath>" for size in sizes))

    reduce(clips(50, 50))
    assert code_of(clips(51)) == "too_complex"
    nested = f"<clipPath>{PATH * 30}<clipPath>{PATH * 5}</clipPath>{PATH * 30}</clipPath>"
    assert code_of(svg(nested)) == "too_complex"


def test_clips_do_not_multiply():
    """Each of twenty clips drawn through the next ten times: 10^20 for the browser of a reader."""
    inside = "".join(
        f'<clipPath id="k{n}" clip-path="url(#k{n + 1})">'
        + f'<rect width="1" height="1" clip-path="url(#k{n + 1})"/>' * 10
        + "</clipPath>"
        for n in range(20)
    )
    output = reduced(inside + '<g clip-path="url(#k0)"><path d="M0 0"/></g>')
    assert output.count("clip-path") == 1


# --- before anything is made of it ----------------------------------------------------------------

LAUGHS = (
    '<!DOCTYPE svg [<!ENTITY a "ha">'
    + "".join(
        f'<!ENTITY {b} "{f"&{a};" * 10}">' for a, b in zip("abcdefgh", "bcdefghi", strict=True)
    )
    + "]>"
)


@pytest.mark.parametrize(
    "before",
    [
        LAUGHS,
        "<!DOCTYPE svg>",
        '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "https://evil.example/svg11.dtd">',
        '<!DOCTYPE svg [<!ENTITY a SYSTEM "file:///etc/passwd">]>',
        '<!DOCTYPE svg [<!ENTITY % a SYSTEM "https://evil.example/a.dtd"> %a;]>',
        '<!DOCTYPE svg [<!ATTLIST svg onload CDATA "alert(1)">]>',
    ],
    ids=lambda v: v[:45],
)
def test_a_document_type_is_refused(before):
    assert code_of(svg("<text>&i;</text>", before=before)) == "unsupported_type"
    assert code_of(svg(before=before)) == "unsupported_type"


@pytest.mark.parametrize(
    "data",
    [
        b"",
        b"\x89PNG\r\n\x1a\n",
        b"<html><script>alert(1)</script></html>",
        b"<svg/>",
        b'<svg xmlns="http://www.w3.org/1999/xhtml"/>',
        f"<g {SVG}>{PATH}</g>".encode(),
        f"<SVG {SVG}>{PATH}</SVG>".encode(),
        svg()[:-3],
        svg() + b"<script/>",
        svg() + svg(),
        svg("<text>&nbsp;</text>"),
        svg("<text>\x00</text>"),
        svg("<text>&#0;</text>"),
        svg("<x:path/>"),
        svg('<path d="M0 0" d="M1 1"/>'),
        svg().decode().encode("utf-16"),
        b"\xef\xbb\xbf" + svg().decode().encode("utf-16-le"),
        svg("<text>é</text>").decode().encode("latin-1"),
    ],
    ids=lambda d: repr(d[:40]),
)
def test_what_is_no_whole_svg_in_utf_8_is_refused(data):
    assert code_of(data) == "unsupported_type"


def test_the_encoding_a_file_claims_is_not_believed():
    """In UTF-7 this is a script."""
    said = '<?xml version="1.0" encoding="UTF-7"?>'
    output = reduced("<text>+ADw-script+AD4-</text>", before=said)
    assert "+ADw-script+AD4-" in output and "UTF-7" not in output
    assert reduce(b"\xef\xbb\xbf" + svg()) == reduce(svg())


def test_words_are_words():
    output = reduced("<text>&lt;script&gt;<![CDATA[<b onclick='x'>]]>&#60;/script></text>")
    check_safe(output)
    assert "&lt;script&gt;&lt;b onclick='x'&gt;&lt;/script&gt;" in output


def test_a_figure_draws_something():
    for inside in ("", "<g/>", "<title>x</title>", "<image/>", "<defs/>"):
        assert code_of(svg(inside)) == "empty"


def test_five_hundred_kilobytes_are_accepted_and_one_more_byte_refused(monkeypatch):
    room = figures.MAX_FIGURE_BYTES - len(svg("<text></text>"))
    assert figures.MAX_FIGURE_BYTES == 500_000
    reduce(svg(f"<text>{'x' * room}</text>"))
    # What grows as it is written is measured again.
    assert code_of(svg(f"<text>{'>' * room}</text>")) == "too_large"
    monkeypatch.setattr(figures, "XMLParser", None)  # nothing reads it
    assert code_of(svg(f"<text>{'x' * (room + 1)}</text>")) == "too_large"


def test_a_deep_or_a_long_figure_is_refused_where_it_passes_the_limit(monkeypatch):
    deep = figures.MAX_DEPTH - 2  # the svg and the path
    reduce(svg("<g>" * deep + PATH + "</g>" * deep))
    assert code_of(svg("<g>" * (deep + 1) + PATH + "</g>" * (deep + 1))) == "too_complex"
    many = figures.MAX_ELEMENTS - 1
    reduce(svg(PATH * many))
    assert code_of(svg(PATH * (many + 1))) == "too_complex"
    # What is left out counts too, and it stops there: the rest is not even whole.
    assert code_of(svg("<x>" * 100_000)[:-6]) == "too_complex"
    assert code_of(svg("<x/>" * 100_000)[:-6]) == "too_complex"


def test_many_small_pieces_of_text_take_no_time():
    """Each line end is a piece of its own."""
    assert reduce(svg("<text>" + "\n" * 490_000 + "</text>")).count(b"\n") == 490_000


def test_words_among_elements_that_are_left_out_are_copied_once():
    """An "x" takes four bytes beside the triangle: 9 GB in all if each `<a/>` copies them."""
    triangle = "\N{MATHEMATICAL BOLD SMALL A}"
    figure = svg("<text>" + triangle + "x" * 470_000 + "<a/>y" * 4900 + "</text>")
    started = process_time()
    assert f"{triangle}{'x' * 470_000}{'y' * 4900}</text>" in reduce(figure).decode()
    assert process_time() - started < 0.1  # 0.003, and 0.3 when they were copied each time


@pytest.mark.parametrize(
    "value",
    ["1" * 400_000 + "x", "1 " * 200_000 + "x", "rotate(1)" * 40_000 + "x", "(" * 400_000],
    ids=lambda v: v[:12],
)
def test_a_long_value_takes_no_time(value):
    for name in ("transform", "points", "x", "fill", "font-size", "font-family", "clip-path"):
        assert "<text />" in reduced(f'<text {name}="{value}"/>')
