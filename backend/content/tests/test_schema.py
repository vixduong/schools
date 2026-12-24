"""The allow-list of rich content (content/schema.py): what is not listed is refused."""

import json

import pytest

from content.schema import InvalidDocument, plain_text, uses, validate


def text(value="abc", *marks):
    return {"type": "text", "text": value, "marks": [{"type": m} for m in marks]}


def paragraph(*inline):
    return {"type": "paragraph", "content": list(inline or (text(),))}


def doc(*blocks):
    return {"v": 1, "type": "doc", "content": list(blocks or (paragraph(),))}


def math(latex, kind="mathInline"):
    return {"type": kind, "attrs": {"latex": latex}}


def image(pk=1, alt="Sơ đồ"):
    return {"type": "image", "attrs": {"id": pk, "alt": alt}}


def item(*blocks):
    return {"type": "listItem", "content": list(blocks or (paragraph(),))}


def bullets(*items):
    return {"type": "bulletList", "content": list(items or (item(),))}


def table(*cells):
    return {"type": "table", "content": [{"type": "tableRow", "content": list(cells)}]}


def cell(*blocks, kind="tableCell"):
    return {"type": kind, "content": list(blocks or (paragraph(),))}


def lists_in_lists(count):
    """A list in a list, count times: its deepest node, a text, is at 2 x count + 3."""
    block = bullets()
    for _ in range(count - 1):
        block = bullets(item(paragraph(), block))
    return block


def heading(level=2, *inline):
    return {"type": "heading", "attrs": {"level": level}, "content": list(inline or (text(),))}


def callout(tone="note", *blocks):
    return {"type": "callout", "attrs": {"tone": tone}, "content": list(blocks or (paragraph(),))}


def linked(href="https://example.com/a?b=c#d", *marks):
    link = {"type": "link", "attrs": {"href": href}}
    return paragraph({"type": "text", "text": "xem", "marks": [link, *marks]})


def code_of(document, profile="question"):
    with pytest.raises(InvalidDocument) as refused:
        validate(document, profile)
    return refused.value.code


EVERYTHING = doc(
    paragraph(
        text("H", "bold", "italic", "underline"),
        text("2", "subscript"),
        text("3", "superscript"),
        {"type": "hardBreak", "marks": [{"type": "bold"}]},
        {**math(r"\ce{2H2 + O2 -> 2H2O}"), "marks": [{"type": "bold"}]},
    ),
    {"type": "paragraph"},
    math(r"\frac{a}{b} \text{ với } b \ne 0", "mathBlock"),
    image(7),
    bullets(item(paragraph(), {"type": "orderedList", "content": [item()]})),
    table(cell(kind="tableHeader"), cell(image(8))),
)


def test_every_listed_node_and_mark_is_accepted_and_kept_as_it_is():
    before = json.dumps(EVERYTHING)
    assert json.dumps(validate(EVERYTHING)) == before


@pytest.mark.parametrize(
    "node",
    [
        {"type": "html", "content": [text("<script>")]},
        {"type": "heading", "attrs": {"level": 1}, "content": [text()]},
        {"type": "script"},
        {"type": "iframe", "attrs": {"src": "https://example.com"}},
        {"type": "codeBlock", "content": [text()]},
        {"type": ["paragraph"]},
        {"type": {"paragraph": 1}},
        {"type": None},
        {},
    ],
    ids=str,
)
def test_an_unlisted_node_is_refused(node):
    assert code_of(doc(node)) == "unknown_node"


@pytest.mark.parametrize(
    "document",
    [
        doc(text()),
        doc(math("x")),
        doc(doc()),
        doc(paragraph(paragraph())),
        doc(paragraph(image())),
        doc(item()),
        doc({"type": "tableRow", "content": [cell()]}),
        doc(bullets(paragraph())),
        doc({"type": "table", "content": [cell()]}),
        doc(bullets(item(math("x", "mathBlock")))),
    ],
    ids=str,
)
def test_a_node_in_the_wrong_place_is_refused(document):
    """What the editor could not open again: an inline node among blocks, a list item outside a
    list, an item that does not start with a paragraph."""
    assert code_of(document) == "misplaced_node"


@pytest.mark.parametrize(
    "node",
    [
        {**paragraph(), "attrs": {"style": "position:fixed"}},
        {**paragraph(), "attrs": {"class": "x"}},
        {**paragraph(), "onclick": "alert(1)"},
        {**paragraph(), "text": "x"},
        {**paragraph(), "marks": [{"type": "bold"}]},
        {**image(), "content": [text()]},
        {"type": "image", "attrs": {"id": 1, "alt": "x", "src": "https://example.com/a.png"}},
        {"type": "mathBlock", "attrs": {"latex": "x", "display": True}},
        {"type": "orderedList", "attrs": {"start": 3}, "content": [item()]},
        table({**cell(), "attrs": {"colspan": 2}}),
        table({**cell(), "attrs": {"rowspan": 1}}),
        paragraph({**text(), "attrs": {"color": "red"}}),
        paragraph({**text(), "content": []}),
        paragraph({"type": "hardBreak", "text": "x"}),
    ],
    ids=str,
)
def test_an_unlisted_attribute_is_refused_not_dropped(node):
    assert code_of(doc(node)) == "unknown_attribute"


@pytest.mark.parametrize("extra", [{"title": "x"}, {"attrs": {}}, {"marks": []}], ids=str)
def test_the_document_itself_takes_nothing_more(extra):
    assert code_of({**doc(), **extra}) == "unknown_attribute"


@pytest.mark.parametrize(
    "mark",
    [
        {"type": "link"},
        {"type": "link", "attrs": {"href": "javascript:alert(1)"}},
        {"type": "textStyle"},
        {"type": "strike"},
        {"type": "bold", "attrs": {"style": "x"}},
        {"type": "bold", "href": "x"},
        {"type": ["bold"]},
        {"type": None},
        "bold",
        None,
    ],
    ids=str,
)
def test_an_unlisted_mark_is_refused(mark):
    assert code_of(doc(paragraph({"type": "text", "text": "a", "marks": [mark]}))) == "unknown_mark"


@pytest.mark.parametrize(
    "document",
    [
        None,
        "doc",
        1,
        [],
        [doc()],
        {},
        {"v": 1, "type": "doc"},
        {"v": 1, "type": "doc", "content": []},
        {"v": 1, "type": "doc", "content": "abc"},
        {"v": 1, "type": "doc", "content": {"type": "paragraph"}},
        {"v": 1, "type": "doc", "content": None},
        {"v": 1, "type": "paragraph", "content": [text()]},
        {"type": "doc", "content": [paragraph()]},
        {**doc(), "v": 2},
        {**doc(), "v": True},
        {**doc(), "v": 1.0},
        {**doc(), "v": "1"},
        {**doc(), "v": 10**4000},
        doc("abc"),
        doc(None),
        doc([paragraph()]),
        doc({"type": "paragraph", "content": "abc"}),
        doc({"type": "paragraph", "content": None}),
        doc({"type": "bulletList"}),
        doc({"type": "bulletList", "content": []}),
        doc(bullets({"type": "listItem"})),
        doc(table()),
        doc(paragraph({"type": "text"})),
        doc(paragraph(text(""))),
        doc(paragraph(text(["a"]))),
        doc(paragraph(text(1))),
        doc(paragraph({"type": "text", "text": "a", "marks": "bold"})),
        doc(paragraph({"type": "text", "text": "a", "marks": {"type": "bold"}})),
        doc(paragraph(text("a", "bold", "bold"))),
        doc({"type": "image"}),
        doc({"type": "image", "attrs": [1]}),
        doc({"type": "image", "attrs": {"id": 1}}),
        doc({"type": "image", "attrs": {"alt": "x"}}),
        doc(image(alt="")),
        doc(image(alt=" \n ")),
        doc(image(alt=None)),
        doc(image("1")),
        doc(image(True)),
        doc(image(1.0)),
        doc(image(0)),
        doc(image(-1)),
        doc(image(2**63)),
        doc(image(10**4000)),
        doc(image([1])),
        doc({"type": "mathBlock"}),
        doc(math(None, "mathBlock")),
        doc(math(["x"], "mathBlock")),
        doc(math("  ", "mathBlock")),
    ],
    ids=lambda d: repr(d)[:70],
)
def test_a_malformed_document_is_refused(document):
    assert code_of(document) == "malformed"


# --- limits -----------------------------------------------------------------------------------


def test_twelve_levels_are_accepted_and_thirteen_refused():
    # the document, four lists with their items, a list item's paragraph: 10; its text: 11
    validate(doc(lists_in_lists(4)))
    formula = math("x", "mathBlock")
    validate(doc(table(cell(lists_in_lists(3)))))  # 3 + 7 and the document: a text at 12
    assert code_of(doc(lists_in_lists(5))) == "too_deep"  # a text at 13
    assert code_of(doc(table(cell(lists_in_lists(4))), formula)) == "too_deep"


def test_a_very_deep_document_is_refused_without_a_stack_overflow():
    assert code_of(doc(lists_in_lists(50_000))) == "too_deep"


def test_two_thousand_nodes_are_accepted_and_one_more_refused():
    # the document and 1,999 paragraphs
    validate(doc(*[{"type": "paragraph"}] * 1999))
    assert code_of(doc(*[{"type": "paragraph"}] * 2000)) == "too_many_nodes"


def test_one_hundred_kilobytes_are_accepted_and_one_more_byte_refused():
    empty = len(json.dumps(doc(paragraph(text("x"))), separators=(",", ":"))) - 1
    validate(doc(paragraph(text("x" * (100_000 - empty)))))
    assert code_of(doc(paragraph(text("x" * (100_001 - empty))))) == "too_large"
    # bytes, not characters: "ế" is three
    assert code_of(doc(paragraph(text("ế" * 34_000)))) == "too_large"


def test_twenty_images_are_accepted_and_one_more_refused():
    validate(doc(*[image(n + 1) for n in range(20)]))
    assert code_of(doc(*[image(n + 1) for n in range(21)])) == "too_many_images"


def test_a_formula_holds_two_thousand_characters():
    validate(doc(math("x" * 2000, "mathBlock")))
    assert code_of(doc(math("x" * 2001, "mathBlock"))) == "latex_too_long"
    assert code_of(doc(paragraph(math("x" * 2001)))) == "latex_too_long"


@pytest.mark.parametrize("code_point", [0, 0xD800, 0xDFFF], ids=["nul", "high", "low"])
def test_a_character_the_database_cannot_hold_is_refused(code_point):
    bad = f"a{chr(code_point)}b"
    for document in (
        doc(paragraph(text(bad))),
        doc(math(bad, "mathBlock")),
        doc(image(alt=bad)),
    ):
        assert code_of(document) == "bad_character"


# --- LaTeX ------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "latex",
    [
        r"\href{javascript:alert(1)}{x}",
        r"\url{https://example.com}",
        r"\includegraphics{https://example.com/a.png}",
        r"\htmlClass{x}{y}",
        r"\htmlId{x}{y}",
        r"\htmlStyle{position:fixed}{y}",
        r"\htmlData{a=b}{y}",
        r"\html@mathml{x}{y}",
        r"\def\a{b}",
        r"\gdef\a{b}",
        r"\edef\a{b}",
        r"\xdef\a{b}",
        r"\let\frac\href",
        r"\futurelet\a\b\c",
        r"\global\let\a\b",
        r"\long\def\a{b}",
        r"\newcommand{\a}{b}",
        r"\renewcommand{\frac}{b}",
        r"\providecommand{\a}{b}",
        r"\newenvironment{a}{b}{c}",
        r"\renewenvironment{a}{b}{c}",
        r"\DeclareMathOperator{\a}{b}",
        r"\csname href\endcsname{x}{y}",
        r"\catcode37=12",
        r"\expandafter\a",
        r"\input{/etc/passwd}",
        r"\include{x}",
        r"\require{html}",
        r"\usepackage{x}",
        r"\write18{ls}",
        r"\class{x}{y}",
        r"\cssId{x}{y}",
        r"\style{x}{y}",
        r"\frac{1}{\text{\href{x}{y}}}",
        "x % note\n\\href{x}{y}",
        # KaTeX reads \verb\a\ as one piece here, and then a link
        r"\verb\a\\href{x}{y}",
    ],
)
@pytest.mark.parametrize("kind", ["mathInline", "mathBlock"])
def test_a_latex_command_that_fetches_defines_or_attaches_is_refused(latex, kind):
    node = math(latex, kind)
    assert code_of(doc(paragraph(node) if kind == "mathInline" else node)) == "latex_command"


@pytest.mark.parametrize(
    "latex",
    [
        r"\ce{H2SO4 + 2NaOH -> Na2SO4 + 2H2O}",
        r"\pu{25 cm3}",
        r"\sqrt[3]{x^2} \leq \left( \frac{a}{b} \right)",
        r"\begin{cases} x + y = 1 \\ x - y = 0 \end{cases}",
        r"\text{Tính } \vec{F} \cdot \overrightarrow{AB}",
        r"\letters \defn \hrefs \classical",  # a longer name is another command
        "href{x}",
    ],
)
def test_ordinary_latex_is_accepted(latex):
    validate(doc(math(latex, "mathBlock")))


# --- a lesson ---------------------------------------------------------------------------------

ONLY_IN_A_LESSON = [
    (heading(2), "unknown_node"),
    (heading(3, math("x"), text("a", "bold")), "unknown_node"),
    (callout("note"), "unknown_node"),
    (callout("example", bullets(), image(), math("x", "mathBlock")), "unknown_node"),
    (callout("remember", table(cell())), "unknown_node"),
    (linked(), "unknown_mark"),
    (linked("https://example.com", {"type": "bold"}), "unknown_mark"),
]


@pytest.mark.parametrize(("block", "code"), ONLY_IN_A_LESSON, ids=lambda v: str(v)[:60])
def test_what_only_a_lesson_holds_is_accepted_there_and_refused_in_a_question(block, code):
    document = doc(block)
    before = json.dumps(document)
    assert json.dumps(validate(document, "lesson")) == before
    assert code_of(document) == code
    assert code_of(document, "question") == code


def test_a_lesson_holds_what_a_question_holds():
    assert validate(EVERYTHING, "lesson") == EVERYTHING


@pytest.mark.parametrize(
    ("block", "code"),
    [
        *((heading(level), "malformed") for level in (0, 1, 4, 2.0, True, "2", None, [2])),
        *((callout(tone), "malformed") for tone in ("danger", "", None, 1, ["note"], {"a": 1})),
        ({"type": "heading", "content": [text()]}, "malformed"),
        ({"type": "heading", "attrs": {"level": 2}}, "malformed"),
        ({"type": "callout", "attrs": {"tone": "note"}, "content": []}, "malformed"),
        ({**heading(), "attrs": {"level": 2, "id": "x"}}, "unknown_attribute"),
        ({**callout(), "attrs": {"tone": "note", "class": "x"}}, "unknown_attribute"),
        (heading(2, paragraph()), "misplaced_node"),
        (heading(2, image()), "misplaced_node"),
        (bullets(item(paragraph(), heading())), "misplaced_node"),
        (table(cell(heading())), "misplaced_node"),
        (callout("note", heading()), "misplaced_node"),
        (callout("note", callout()), "misplaced_node"),
        (callout("note", bullets(item(paragraph(), callout()))), "misplaced_node"),
        (table(cell(callout())), "misplaced_node"),
        (callout("note", text()), "misplaced_node"),
        ({"type": "html"}, "unknown_node"),
        (paragraph(text("a", "strike")), "unknown_mark"),
    ],
    ids=lambda v: str(v)[:70],
)
def test_a_heading_or_a_callout_out_of_shape_or_place_is_refused(block, code):
    assert code_of(doc(block), "lesson") == code


@pytest.mark.parametrize(
    "href",
    [
        "https://example.com",
        "https://example.com:8443/a/b?c=d&e=%20f#g",
        "https://medium.com/@someone",
        "https://vi.wikipedia.org/wiki/Axít",
        "https://tiếng-việt.vn/bài",  # as it was sent
        "https://1.1.1.1/",
        "https://a.vn/" + "x" * 1987,
    ],
    ids=lambda v: v[:40],
)
def test_a_plain_https_link_is_kept_as_it_was_sent(href):
    document = doc(linked(href))
    assert validate(document, "lesson")["content"][0]["content"][0]["marks"][0]["attrs"] == {
        "href": href
    }


@pytest.mark.parametrize(
    "href",
    [
        "javascript:alert(1)",
        "JaVaScRiPt:alert(1)",
        " javascript:alert(1)",
        "java\nscript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "vbscript:x",
        "http://example.com",
        "ftp://example.com",
        "mailto:a@example.com",
        "//example.com",
        "/lessons",
        "example.com",
        "",
        "https:",
        "https://",
        "https:///a",
        "https:example.com",
        "https:/example.com",
        "https://?a",
        "https://#a",
        "https://:443/",
        "https://.",
        "https://user:pass@example.com",
        "https://user@example.com",
        "https://@example.com",
        "https://example.com:443@evil.example",
        "https://example.com\\@evil.example",
        "https://evil.example\\.example.com",
        "https:\\\\example.com",
        "https://exam\nple.com",
        "https://example.com\n",
        "https://example.com/a\nb",
        "https://example.com/a\tb",
        "https://example.com/a b",
        "https://example.com\r",
        "https://example.com/\x7f",
        "https://example.com/\x85",
        "https://example.com/\N{RIGHT-TO-LEFT OVERRIDE}gnp.exe",  # the rest runs backwards
        "https://example\N{ZERO WIDTH SPACE}.com",
        "https://example.com\N{FULLWIDTH SOLIDUS}a",
        # Letters to Unicode, and nothing to see.
        "https://example\N{HANGUL FILLER}.com",
        "https://example\N{HANGUL CHOSEONG FILLER}.com",
        "https://example\N{HANGUL JUNGSEONG FILLER}.com",
        "https://example\N{HALFWIDTH HANGUL FILLER}.com",
        "https://example.com/\N{HANGUL FILLER}",
        "https://exa%6dple.com",
        "https://example.com:x",
        "https://example.com:99999",
        "https://[",
        "https://[::1]",
        "https://a.vn/" + "x" * 1988,
    ],
    ids=lambda v: ascii(v)[:50],
)
def test_a_link_that_is_not_plain_https_is_refused(href):
    assert code_of(doc(linked(href)), "lesson") == "bad_link"


@pytest.mark.parametrize(
    ("mark", "code"),
    [
        ({"type": "link"}, "malformed"),
        ({"type": "link", "attrs": {}}, "malformed"),
        ({"type": "link", "attrs": "https://example.com"}, "malformed"),
        ({"type": "link", "attrs": {"href": None}}, "malformed"),
        ({"type": "link", "attrs": {"href": ["https://example.com"]}}, "malformed"),
        ({"type": "link", "attrs": {"href": "https://a.vn", "rel": "x"}}, "unknown_attribute"),
        ({"type": "link", "attrs": {"href": "https://a.vn"}, "title": "x"}, "unknown_mark"),
        ({"type": "bold", "attrs": {"href": "https://a.vn"}}, "unknown_mark"),
    ],
    ids=str,
)
def test_a_link_holds_its_address_and_nothing_else(mark, code):
    given = doc(paragraph({"type": "text", "text": "a", "marks": [mark]}))
    assert code_of(given, "lesson") == code


def test_a_text_has_one_link():
    link = {"type": "link", "attrs": {"href": "https://a.vn"}}
    assert code_of(doc(linked("https://b.vn", link)), "lesson") == "malformed"


def test_the_limits_of_a_lesson():
    validate(doc(*[{"type": "paragraph"}] * 4999), "lesson")
    assert code_of(doc(*[{"type": "paragraph"}] * 5000), "lesson") == "too_many_nodes"
    validate(doc(*[image(n + 1) for n in range(50)]), "lesson")
    assert code_of(doc(*[image(n + 1) for n in range(51)]), "lesson") == "too_many_images"
    empty = len(json.dumps(doc(paragraph(text("x"))), separators=(",", ":"))) - 1
    validate(doc(paragraph(text("x" * (300_000 - empty)))), "lesson")
    assert code_of(doc(paragraph(text("x" * (300_001 - empty)))), "lesson") == "too_large"
    assert code_of(doc(lists_in_lists(5)), "lesson") == "too_deep"


# --- reading ----------------------------------------------------------------------------------


def test_plain_text_is_the_words_and_the_latex_in_order():
    document = doc(
        paragraph(text("Cho "), text("axit ", "bold"), math(r"\ce{H2SO4}"), text(" loãng")),
        table(cell(paragraph(text("một"))), cell(paragraph(text("hai")))),
        image(3, alt="Bình tam giác"),
    )
    assert plain_text(document) == r"Cho axit \ce{H2SO4} loãng một hai"


def test_image_ids_are_found_at_any_depth():
    assert uses(EVERYTHING)["image"] == {7, 8}
    assert uses(doc())["image"] == set()
