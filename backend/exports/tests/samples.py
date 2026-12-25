"""What the two builders are tried on: every node of a lesson, Vietnamese, formulas, hostile
text."""

from content.tests.pictures import block_nodes

HOSTILE = '<img src="file:///etc/passwd"> <script>alert(1)</script> \\input{/etc/passwd}'
VIETNAMESE = "Nguyễn Thị Ánh Tuyết: ĂÂĐÊÔƠƯ ăâđêôơư ỳỵỷỹ ẵẫễỗỡữ"
BULLET = chr(0xF0B7)  # as Word copies it
SCIENCE = "Δ → ≤ ₂"  # letters that the font of our text lacks
FORMULAS = [
    r"x=\frac{-b\pm\sqrt{b^2-4ac}}{2a}",
    r"v_{\text{trung bình}}=\frac{\text{Quãng đường đi được}}{\text{Thời gian}}",
    r"\ce{2Fe + 3Cl2 ->[t^o] 2FeCl3}",
    r"\ce{SO4^2-},\ \ce{^{227}_{90}Th+}",
    r"\begin{cases} x\ne 1 \\ x\in\mathbb{R} \end{cases}",
]
UNREADABLE = r"\khongco{x}"
# KaTeX reads it, Pandoc does not.
SCREEN_ONLY = r"\colorbox{yellow}{a}"


def text(words, *marks):
    node = {"type": "text", "text": words}
    return {**node, "marks": [m if isinstance(m, dict) else {"type": m} for m in marks]}


def paragraph(*nodes):
    return {"type": "paragraph", "content": [text(n) if isinstance(n, str) else n for n in nodes]}


def formula(latex, block=True):
    return {"type": "mathBlock" if block else "mathInline", "attrs": {"latex": latex}}


def link(words, *marks):
    return text(words, *marks, {"type": "link", "attrs": {"href": "https://example.com/a?b=1"}})


def board(words):
    """An SVG with a label."""
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100">'
        f'<text x="10" y="60" font-size="12" font-family="Arial">{words} bảng</text></svg>'
    )


def every_node(ids):
    """A lesson's document with each node and mark there is; `ids` as `stored` gives them."""
    inline = formula(FORMULAS[0], block=False)
    cells = [
        {"type": "tableHeader", "content": [paragraph("Chất")]},
        {"type": "tableCell", "content": [paragraph("Nước")]},
    ]
    item = {"type": "listItem", "content": [paragraph("Mục một")]}
    return {
        "v": 1,
        "type": "doc",
        "content": [
            {"type": "heading", "attrs": {"level": 2}, "content": [text("Phần thứ nhất")]},
            {"type": "heading", "attrs": {"level": 3}, "content": [text("Ý nhỏ")]},
            paragraph(VIETNAMESE, {"type": "hardBreak"}, HOSTILE),
            paragraph(
                text("đậm", "bold"),
                text("nghiêng", "italic"),
                text("gạch", "underline"),
                text("dưới", "subscript"),
                text("trên", "superscript"),
                " và ",
                link("trang "),
                link("này", "bold"),
                " cùng ",
                inline,
            ),
            paragraph(),
            {"type": "bulletList", "content": [item, item]},
            {"type": "orderedList", "content": [item]},
            {"type": "table", "content": [{"type": "tableRow", "content": cells}] * 2},
            {
                "type": "callout",
                "attrs": {"tone": "remember"},
                "content": [paragraph("Điều cần nhớ")],
            },
            *map(formula, FORMULAS),
            formula(UNREADABLE),
            {"type": "image", "attrs": {"id": ids["images"], "alt": "Bình tam giác"}},
            *block_nodes(ids["images"], ids["figures"], ids["files"]),
        ],
    }
