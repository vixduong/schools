import { render, screen } from "@testing-library/react";
import { ContentView } from "@/components/content/content-view";
import { formulaHtml } from "@/components/content/formula";
import type { ContentNode } from "@/lib/content";

afterEach(() => vi.restoreAllMocks());

const show = (...content: ContentNode[]) =>
  render(<ContentView document={{ v: 1, type: "doc", content }} />).container;
const text = (value: string, ...marks: string[]): ContentNode => ({
  type: "text",
  text: value,
  ...(marks.length && { marks: marks.map((type) => ({ type })) }),
});
const paragraph = (...content: ContentNode[]): ContentNode => ({ type: "paragraph", content });
const math = (latex: string, type = "mathInline"): ContentNode => ({ type, attrs: { latex } });

const showLesson = (...content: ContentNode[]) =>
  render(<ContentView profile="lesson" document={{ v: 1, type: "doc", content }} />).container;
const link = (value: string, href: string, ...marks: string[]): ContentNode => ({
  type: "text",
  text: value,
  marks: [...marks.map((type) => ({ type })), { type: "link", attrs: { href } }],
});
const heading = (level: number, ...content: ContentNode[]): ContentNode => ({
  type: "heading",
  attrs: { level },
  content,
});

const UNREADABLE = "Nội dung này không hiển thị được. Tải lại trang để thử lại.";
const BAD_FORMULA = "Công thức viết chưa đúng:";

test("each node and mark of the list is rendered as its own element", () => {
  const cell = (type: string, value: string) => ({ type, content: [paragraph(text(value))] });
  const root = show(
    paragraph(
      text("đậm", "bold"),
      text("nghiêng", "italic"),
      text("gạch", "underline"),
      text("2", "subscript"),
      text("3", "superscript", "bold"),
      { type: "hardBreak" },
      math("x^2"),
    ),
    { type: "bulletList", content: [{ type: "listItem", content: [paragraph(text("chấm"))] }] },
    { type: "orderedList", content: [{ type: "listItem", content: [paragraph(text("số"))] }] },
    {
      type: "table",
      content: [
        { type: "tableRow", content: [cell("tableHeader", "Chất")] },
        { type: "tableRow", content: [cell("tableCell", "Muối")] },
      ],
    },
    math("\\frac{1}{2}", "mathBlock"),
    { type: "image", attrs: { id: 7, alt: "Bình tam giác" } },
  );
  for (const [selector, words] of Object.entries({
    strong: "đậm",
    em: "nghiêng",
    u: "gạch",
    sub: "2",
    "sup strong, strong sup": "3",
    "ul > li": "chấm",
    "ol > li": "số",
    th: "Chất",
    td: "Muối",
  }))
    expect([...root.querySelectorAll(selector)].map((e) => e.textContent)).toContain(words);
  expect(root.querySelector("p br")).toBeInTheDocument();
  expect(root.querySelector("p .katex")).toBeInTheDocument();
  expect(root.querySelector(".katex-display")).toBeInTheDocument();
  expect(screen.getByRole("img", { name: "Bình tam giác" })).toHaveAttribute(
    "src",
    "/api/content/images/7/",
  );
});

test("text and a description that look like markup stay text", () => {
  const root = show(paragraph(text("<img src=x onerror=alert(1)>")), {
    type: "image",
    attrs: { id: 7, alt: '"><script>' },
  });
  expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeInTheDocument();
  expect(root.querySelectorAll("img")).toHaveLength(1);
  expect(root.querySelector("script")).toBeNull();
});

test.each([
  ["node", { type: "html", content: [text("Chào")] }],
  ["mark", paragraph(text("Chào", "link"))],
  ["place without its attributes", { type: "image" }],
])("a document with an unknown %s shows a plain message and none of it", (_, unknown) => {
  const root = show(paragraph(text("Trước")), unknown);
  expect(root).toHaveTextContent(UNREADABLE);
  expect(root).not.toHaveTextContent("Trước");
  expect(root).not.toHaveTextContent("Chào");
});

test.each([
  "\\href{javascript:alert(1)}{x}",
  "\\url{https://a.vn}",
  "\\includegraphics{https://a.vn/a.png}",
  "\\htmlStyle{position:fixed}{x}",
])("%s renders no link or picture and is said in words", (latex) => {
  const root = show(paragraph(math(latex)));
  expect(root).toHaveTextContent(BAD_FORMULA);
  expect(root).toHaveTextContent(latex);
  expect(root.querySelector("a, img, [style]")).toBeNull();
});

test.each([
  ["an open brace", "\\frac{a"],
  ["an unknown command", "\\khongco x"],
  ["a macro without end", "\\def\\a{\\a}\\a"],
])("a formula with %s is said in our words, never in KaTeX's", (_, latex) => {
  const root = show(paragraph(text("Tính"), math(latex)));
  expect(root).toHaveTextContent("Tính");
  expect(root).toHaveTextContent(BAD_FORMULA + " " + latex);
  expect(root.innerHTML).not.toContain("KaTeX");
});

test("a formula says Vietnamese and chemistry, and its sizes are capped", () => {
  const root = show(paragraph(math("\\text{điện phân} \\ce{H2SO4}")));
  expect(root).toHaveTextContent("điện phân");
  expect(root).not.toHaveTextContent(BAD_FORMULA);
  expect(formulaHtml("\\rule{900em}{900em}", false)).toContain("width:20em");
  expect(formulaHtml("\\rule{900em}{900em}", false)).not.toContain("width:900em");
});

test.each([
  "\\raisebox{-9999em}{x}",
  "\\rule[-9999em]{1em}{1em}",
  "\\smash{\\raisebox{-9999em}{x}}", // the strut says nothing of it
  "a\\\\[-9999em]b", // nor of the space between lines
  "\\raisebox{-9999999999999999999999999em}{x}", // written as 1e+25em
  "a\\\\[20em]".repeat(10) + "a", // each within the cap, piled up
])("%s would draw a box pages high and is not drawn", (latex) => {
  const root = show(paragraph(math(latex)));
  expect(root).toHaveTextContent(BAD_FORMULA);
  expect(formulaHtml(latex, true)).toBeNull();
});

test.each([
  "\\begin{pmatrix}" + Array(30).fill("1&2").join("\\\\") + "\\end{pmatrix}",
  "\\sqrt{\\frac{a}{b}} \\xrightarrow{t^\\circ} c",
  Array(200).fill("a").join("+"),
])("a tall or long formula is still drawn: %#", (latex) => {
  expect(formulaHtml(latex, false)).not.toBeNull();
  expect(formulaHtml(latex, true)).not.toBeNull();
});

test("a lesson's headings and callouts are shown, each callout named in words", () => {
  const root = showLesson(
    heading(2, text("Phần một")),
    heading(3, text("Mục nhỏ")),
    ...["note", "example", "remember"].map((tone) => ({
      type: "callout",
      attrs: { tone },
      content: [paragraph(text("Trong khung " + tone))],
    })),
  );
  expect(root).not.toHaveTextContent(UNREADABLE);
  expect(screen.getByRole("heading", { level: 2, name: "Phần một" })).toHaveAttribute("id");
  expect(screen.getByRole("heading", { level: 3, name: "Mục nhỏ" })).toBeInTheDocument();
  for (const [name, tone] of [
    ["Ghi chú", "note"],
    ["Ví dụ", "example"],
    ["Ghi nhớ", "remember"],
  ])
    expect(screen.getByRole("note", { name })).toHaveTextContent("Trong khung " + tone);
});

test("a link opens apart, safely, and says its host once however its words are marked", () => {
  const href = "https://thuvien.edu.vn/bai-1";
  const root = showLesson(
    paragraph(
      text("Xem "),
      link("bài ", href),
      link("đọc thêm", href, "bold"),
      text(" và "),
      link("trang khác", "https://tiếng-việt.vn:8443/a?b#c"),
    ),
  );
  expect(root).toHaveTextContent(
    "Xem bài đọc thêm (thuvien.edu.vn) và trang khác (tiếng-việt.vn:8443)",
  );
  const links = screen.getAllByRole("link");
  expect(links.map((a) => a.getAttribute("href"))).toEqual([
    href,
    "https://tiếng-việt.vn:8443/a?b#c",
  ]);
  for (const a of links) {
    expect(a).toHaveAttribute("rel", "noopener noreferrer nofollow");
    expect(a).toHaveAttribute("target", "_blank");
  }
  expect(root.querySelector("a strong")).toHaveTextContent("đọc thêm");
});

test.each([
  "javascript:alert(1)",
  "http://a.vn",
  "https://user:pass@a.vn",
  "https://a.vn\\@b.vn",
  "https://a.vn/\nx",
  "https://a.vn/\u{202e}gpj",
  "https://a.vn/\u{3164}",
  "https:///x",
  "https://[::1]/",
  "https://a%2Evn/",
  "https://a.vn:70000/",
  "https://a.vn/" + "x".repeat(2000),
])("unsafe address %# is text, never a link", (href) => {
  const root = showLesson(paragraph(link("bấm đây", href)));
  expect(root).toHaveTextContent("bấm đây");
  expect(root.querySelector("a")).toBeNull();
});

test.each([
  ["heading", heading(2, text("Đề mục"))],
  ["callout", { type: "callout", attrs: { tone: "note" }, content: [paragraph(text("Khung"))] }],
  ["link", paragraph(link("Chữ", "https://a.vn"))],
])("a question with a %s is not shown", (_, node) => {
  expect(show(node)).toHaveTextContent(UNREADABLE);
});

test.each([
  ["a heading of another level", heading(1, text("Đề mục"))],
  ["a callout of another tone", { type: "callout", attrs: { tone: "x" }, content: [paragraph()] }],
])("a lesson with %s is not shown", (_, node) => {
  expect(showLesson(node)).toHaveTextContent(UNREADABLE);
});

const WIDE: ContentNode[] = [
  paragraph(text("Chữ")),
  paragraph(text("Tính "), math("x^2")),
  math("x^2", "mathBlock"),
  {
    type: "table",
    content: [
      { type: "tableRow", content: [{ type: "tableCell", content: [paragraph(text("Muối"))] }] },
    ],
  },
];
const wider = () => vi.spyOn(Element.prototype, "scrollWidth", "get").mockReturnValue(900);

test("what is wider than the page is on the keyboard's way, and nothing else", () => {
  expect(show(...WIDE).querySelector("[tabindex]")).toBeNull();
  wider();
  const [words, formula, block, table] = show(...WIDE).firstElementChild?.children ?? [];
  expect(words).not.toHaveAttribute("tabindex");
  for (const box of [formula, block, table]) expect(box).toHaveAttribute("tabindex", "0");
  expect(table).toHaveClass("tableWrapper"); // which scrolls (`content.css`)
});

test("an option's own content takes no press from its radio", () => {
  wider();
  const { container } = render(
    <label>
      <input type="radio" />
      <ContentView document={{ v: 1, type: "doc", content: WIDE }} />
    </label>,
  );
  expect(container.querySelector("[tabindex]")).toBeNull();
});
