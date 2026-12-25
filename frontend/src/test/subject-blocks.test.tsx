import type { Editor } from "@tiptap/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ContentEditor } from "@/components/content/content-editor";
import { ContentView } from "@/components/content/content-view";
import { type Board, boardFaults, type BoardElement } from "@/lib/blocks";
import {
  type ContentDocument,
  type ContentNode,
  isEmpty,
  isKnown,
  type Profile,
  toDocument,
} from "@/lib/content";
import { documentRefused } from "@/lib/content-failures";
import { blankQuestion, versionBody } from "@/lib/questions";
import {
  BOARD,
  EVERY_BLOCK,
  LABELLED,
  MOLECULE,
  MOLECULE_3D,
  SPEC,
  STRUCTURE,
} from "./block-fixtures";

const drawing = vi.hoisted(() => ({
  drawBoard: vi.fn(),
  boardFigure: vi.fn(),
  drawMolecule: vi.fn(),
  moleculePicture: vi.fn(),
}));
const boardDrawing = () => ({ drawBoard: drawing.drawBoard, boardFigure: drawing.boardFigure });
vi.mock("@/components/content/board-drawing", () => boardDrawing());
vi.mock("@/components/content/molecule-drawing", () => ({
  drawMolecule: drawing.drawMolecule,
  moleculePicture: drawing.moleculePicture,
}));

beforeEach(() => {
  vi.resetAllMocks();
  document.cookie = "csrftoken=t0ken";
});
afterEach(() => vi.unstubAllGlobals());

const paragraph = (text: string): ContentNode => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});
const documentOf = (...content: ContentNode[]): ContentDocument => ({ v: 1, type: "doc", content });
const show = (node: ContentNode, profile: Profile = "lesson") =>
  render(<ContentView profile={profile} document={documentOf(node)} />, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
    ),
  }).container;

// --- kept as it is ------------------------------------------------------------------------------

/** As the database gives an object back: its keys in another order. */
function reordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reordered);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .reverse()
      .map(([key, inner]) => [key, reordered(inner)]),
  );
}

function open(initial: ContentDocument, props: { profile?: Profile; noImages?: boolean } = {}) {
  const said: ContentDocument[] = [];
  render(
    <ContentEditor
      id="content"
      label="Nội dung"
      initial={initial}
      onChange={(document) => said.push(document)}
      {...props}
    />,
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
      ),
    },
  );
  const box = screen.getByRole("textbox", { name: "Nội dung" }) as HTMLElement & { editor: Editor };
  return { box, editor: box.editor, last: () => said.at(-1) };
}

test.each(["question", "lesson"] as const)(
  "every block of a %s is the same after it is opened and the text beside it changed",
  (profile) => {
    const { editor, last } = open(documentOf(paragraph("Trước"), ...EVERY_BLOCK), { profile });
    act(() => void editor.commands.insertContentAt(1, "Chữ "));
    expect(last()).toEqual(documentOf(paragraph("Chữ Trước"), ...EVERY_BLOCK));
  },
);

test("a block cut and pasted elsewhere is the same, and nothing is said to be left out", () => {
  const { box, editor, last } = open(documentOf(paragraph("Trước"), ...EVERY_BLOCK));
  const html = editor.view.serializeForClipboard(
    editor.state.doc.slice(0, editor.state.doc.content.size),
  ).dom.innerHTML;
  act(() => void editor.commands.setContent("<p></p>"));
  fireEvent.paste(box, {
    clipboardData: {
      getData: (type: string) => (type === "text/html" ? html : ""),
      files: [],
      items: [],
      types: ["text/html"],
    },
  });
  expect(last()?.content?.filter((n) => n.type !== "paragraph")).toEqual(EVERY_BLOCK);
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
});

/** Copied from a page that shows it, as the browser puts it on the clipboard. */
function pasteRead(box: HTMLElement, nodes: ContentNode[], profile: Profile) {
  const page = render(<ContentView profile={profile} document={documentOf(...nodes)} />);
  const html = page.container.innerHTML;
  page.unmount();
  fireEvent.paste(box, {
    clipboardData: {
      getData: (type: string) => (type === "text/html" ? html : ""),
      files: [],
      items: [],
      types: ["text/html"],
    },
  });
}

test.each(["question", "lesson"] as const)(
  "every block copied from a %s that is read is pasted whole",
  (profile) => {
    const { box, last } = open(documentOf(paragraph("Trước")), { profile });
    pasteRead(box, EVERY_BLOCK, profile);
    expect(last()?.content?.filter((n) => n.type !== "paragraph")).toEqual(EVERY_BLOCK);
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  },
);

test("a block that came without its source is not pasted, and it is said", () => {
  const { box, last } = open(documentOf(paragraph("Trước")));
  pasteRead(box, [paragraph("Sau"), ...ASKED.slice(0, 4)], "question");
  expect(last()).toEqual(documentOf(paragraph("SauTrước")));
  expect(screen.getByRole("status")).toHaveTextContent("Khi dán đã bỏ: hình vẽ.");
});

test.each([
  ["another version", { ...BOARD.attrs, v: 2 }],
  ["an element of a kind not known", { ...BOARD.attrs, spec: { ...SPEC, elements: [{}] } }],
])("a question with a board of %s is not shown as if it could be edited", (_, attrs) => {
  render(
    <ContentEditor
      id="content"
      label="Nội dung"
      initial={documentOf({ type: "board", attrs })}
      onChange={() => {}}
    />,
  );
  expect(screen.getByText(/^Nội dung này không hiển thị được/)).toBeVisible();
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
});

test.each(["div", "figure"])("text in a %s that another editor calls a block is pasted", (tag) => {
  const { box, last } = open(documentOf(paragraph("Trước")));
  fireEvent.paste(box, {
    clipboardData: {
      getData: (type: string) =>
        type === "text/html"
          ? `<${tag} data-block="true">Muối<img src="https://a.vn/a.png"></${tag}>`
          : "",
      files: [],
      items: [],
      types: ["text/html"],
    },
  });
  expect(last()).toEqual(documentOf(paragraph("MuốiTrước")));
  expect(screen.getByRole("status")).toHaveTextContent(/^Khi dán đã bỏ: hình\./);
});

test("what stands beside the checked source of a pasted block does not replace it", () => {
  const { box, last } = open(documentOf(paragraph("Trước")));
  const figure = document.createElement("figure");
  figure.dataset.block = "board";
  figure.dataset.attrs = JSON.stringify(BOARD.attrs);
  for (const [name, value] of Object.entries({ v: "2", spec: "{}", alt: "Khác", snapshot: "9" }))
    figure.setAttribute(name, value);
  fireEvent.paste(box, {
    clipboardData: {
      getData: (type: string) => (type === "text/html" ? figure.outerHTML : ""),
      files: [],
      items: [],
      types: ["text/html"],
    },
  });
  expect(last()?.content).toContainEqual(BOARD);
});

test.each([
  ["no source", "{}"],
  ["another version", JSON.stringify({ ...BOARD.attrs, v: 2 })],
  ["a source that is no board", JSON.stringify({ ...BOARD.attrs, spec: { elements: [null] } })],
  ["no JSON", "{"],
])("a pasted board with %s is not taken", (_, attrs) => {
  const { box, last } = open(documentOf(paragraph("Trước")));
  const figure = document.createElement("figure");
  figure.dataset.block = "board";
  figure.dataset.attrs = attrs;
  fireEvent.paste(box, {
    clipboardData: {
      getData: (type: string) => (type === "text/html" ? `<p>Sau</p>${figure.outerHTML}` : ""),
      files: [],
      items: [],
      types: ["text/html"],
    },
  });
  expect(JSON.stringify(last())).toContain("Sau");
  expect(JSON.stringify(last())).not.toContain('"board"');
});

test("a block is written in one order, whatever order the database gave it in", () => {
  for (const node of EVERY_BLOCK)
    expect(JSON.stringify(toDocument(documentOf(reordered(node) as ContentNode)))).toBe(
      JSON.stringify(toDocument(documentOf(node))),
    );
});

test.each(EVERY_BLOCK.map((node) => [node.type, node] as const))(
  "a solution of a %s alone is not empty, and is sent",
  (_, node) => {
    expect(isEmpty(documentOf(node))).toBe(false);
    expect(versionBody({ ...blankQuestion(), solution: documentOf(node) }).solution).toEqual(
      documentOf(node),
    );
  },
);

test.each([
  ["another version", { ...BOARD, attrs: { ...BOARD.attrs, v: 2 } }],
  ["no snapshot", { ...BOARD, attrs: { ...BOARD.attrs, snapshot: undefined } }],
  [
    "an element of a kind not known",
    { ...BOARD, attrs: { ...BOARD.attrs, spec: { ...SPEC, elements: [{ kind: "angle" }] } } },
  ],
  ["a style not known", { ...MOLECULE_3D, attrs: { ...MOLECULE_3D.attrs, style: "ribbon" } }],
  ["a source that is no object", { ...MOLECULE, attrs: { ...MOLECULE.attrs, ket: "{}" } }],
  ["labels that are none", { ...LABELLED, attrs: { ...LABELLED.attrs, labels: [{ x: 1 }] } }],
])("a block with %s is not known, so it is never saved without it", (_, node) => {
  expect(isKnown(documentOf(BOARD))).toBe(true);
  expect(isKnown(documentOf(node as ContentNode))).toBe(false);
});

/** What is there to be seen: without the source a figure carries for an editor to paste. */
function shownIn(root: HTMLElement) {
  for (const figure of root.querySelectorAll("[data-attrs]")) figure.removeAttribute("data-attrs");
  return root.innerHTML;
}

// --- read ---------------------------------------------------------------------------------------

test.each([
  [BOARD, "Tam giác ABC vuông tại A", "/api/content/figures/11/"],
  [MOLECULE, "Công thức cấu tạo của một rượu", "/api/content/images/12/"],
  [STRUCTURE, "Công thức cấu tạo của etanol", "/api/content/images/16/"],
  [MOLECULE_3D, "Phân tử nước", "/api/content/images/14/"],
  [LABELLED, "Tế bào động vật", "/api/content/images/15/"],
] as const)("%# a block shows its picture with its description", (node, alt, src) => {
  show(node);
  expect(screen.getByRole("img", { name: alt })).toHaveAttribute("src", src);
  expect(drawing.drawBoard).not.toHaveBeenCalled();
});

test("the labels of an image are in the list under it, numbered as on it", () => {
  const root = show(LABELLED);
  const items = within(screen.getByRole("list")).getAllByRole("listitem");
  expect(items.map((li) => li.textContent)).toEqual(["Nhân", "Màng"]);
  const marks = [...root.querySelectorAll<HTMLElement>(".block-mark")];
  expect(marks.map((mark) => [mark.textContent, mark.style.left, mark.style.top])).toEqual([
    ["1", "25%", "50%"],
    ["2", "75%", "10%"],
  ]);
});

test.each(EVERY_BLOCK.map((node) => [node.type, node] as const))(
  "a question's %s is its picture only: nothing to open, nothing of its source is shown",
  (_, node) => {
    const root = show(node, "question");
    expect(screen.getByRole("img", { name: String(node.attrs?.alt) })).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    for (const hidden of ["a*x^2-2", "Dap an", "ethanol", "sdf", "stick"])
      expect(shownIn(root)).not.toContain(hidden);
  },
);

const without = (node: ContentNode, ...source: string[]): ContentNode => ({
  ...node,
  attrs: Object.fromEntries(
    Object.entries(node.attrs ?? {}).filter(([name]) => !source.includes(name)),
  ),
});
/** As the server gives them to a student with a question. */
const ASKED = [
  without(BOARD, "spec"),
  without(MOLECULE, "ket", "molfile"),
  without(STRUCTURE, "molfile"),
  without(MOLECULE_3D, "file", "format", "style", "spin"),
  LABELLED,
];

test.each(ASKED.map((node, i) => [node.type, node, EVERY_BLOCK[i] as ContentNode] as const))(
  "a %s that comes without its source is shown in a question as the whole one is",
  (_, asked, whole) => {
    const shown = shownIn(show(asked, "question"));
    expect(shown).toContain(String(whole.attrs?.alt));
    expect(shown).toBe(shownIn(show(whole, "question")));
  },
);

test.each(ASKED.slice(0, 4).map((node) => [node.type, node] as const))(
  "a %s without its source is not opened in a lesson, nor to be edited",
  (_, node) => {
    expect(show(node).textContent).toMatch(/^Nội dung này không hiển thị được/);
    expect(isKnown(documentOf(node))).toBe(false);
  },
);

test.each([
  ["another version", { ...BOARD.attrs, v: 2 }],
  ["no picture", { v: 1, alt: "Hình" }],
  ["no description", { v: 1, snapshot: 11 }],
])("a question's board with %s is not shown", (_, attrs) => {
  expect(show({ type: "board", attrs }, "question").textContent).toMatch(/^Nội dung này không/);
});

test.each([MOLECULE, STRUCTURE])("%# a lesson's structure shows nothing of its source", (node) => {
  expect(shownIn(show(node))).not.toMatch(/Dap an|ethanol/);
  expect(screen.getByRole("img")).toBeInTheDocument();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

test("a structure drawn here is sent without the source it does not have", () => {
  const { editor, last } = open(documentOf(paragraph("Trước"), STRUCTURE));
  act(() => void editor.commands.insertContentAt(1, "Chữ "));
  expect(Object.keys(last()?.content?.[1]?.attrs ?? {})).toEqual([
    "v",
    "molfile",
    "alt",
    "snapshot",
  ]);
});

const openIt = () => fireEvent.click(screen.getByRole("button", { name: "Mở hình tương tác" }));

test("a lesson's board is drawn when it is asked for, and put away again", async () => {
  const free = vi.fn();
  drawing.drawBoard.mockReturnValue(free);
  show(BOARD);
  openIt();
  await waitFor(() => expect(drawing.drawBoard).toHaveBeenCalledOnce());
  expect(drawing.drawBoard.mock.calls[0]?.slice(1)).toEqual([SPEC, "Tam giác ABC vuông tại A"]);
  const close = await screen.findByRole("button", { name: "Đóng hình tương tác" });
  expect(screen.queryByRole("img", { name: "Tam giác ABC vuông tại A" })).not.toBeInTheDocument();
  fireEvent.click(close);
  expect(free).toHaveBeenCalledOnce();
  expect(screen.getByRole("img", { name: "Tam giác ABC vuông tại A" })).toBeVisible();
});

test("a board that cannot be drawn leaves the picture, and it is said", async () => {
  drawing.drawBoard.mockImplementation(() => {
    throw new Error("no SVG here");
  });
  show(BOARD);
  openIt();
  expect(await screen.findByRole("alert")).toHaveTextContent(/^Không mở được hình tương tác/);
  expect(screen.getByRole("img", { name: "Tam giác ABC vuông tại A" })).toBeVisible();
});

test("a library that is not loaded leaves the picture, and it is said", async () => {
  vi.doMock("@/components/content/board-drawing", () => {
    throw new Error("Failed to fetch dynamically imported module");
  });
  show(BOARD);
  openIt();
  expect(await screen.findByRole("alert")).toHaveTextContent(/^Không mở được hình tương tác/);
  expect(screen.getByRole("img", { name: "Tam giác ABC vuông tại A" })).toBeVisible();
  vi.doMock("@/components/content/board-drawing", boardDrawing);
});

test("a molecule is drawn from its file, and the picture stays when that is not to be had", async () => {
  let status = 404;
  const sent: string[] = [];
  vi.stubGlobal("fetch", async (request: Request) => {
    sent.push(new URL(request.url).pathname);
    return new Response("nước", { status });
  });
  drawing.drawMolecule.mockReturnValue({ free() {}, turn() {}, zoom() {}, spin() {} });
  show(MOLECULE_3D);
  openIt();
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(screen.getByRole("img", { name: "Phân tử nước" })).toBeVisible();
  expect(drawing.drawMolecule).not.toHaveBeenCalled();
  status = 200;
  openIt();
  // Without a mouse it is turned with buttons.
  expect(await screen.findByRole("button", { name: "Xoay sang trái" })).toBeEnabled();
  // The picture is gone, its description is not.
  expect(screen.getByRole("img", { name: "Phân tử nước" }).tagName).toBe("DIV");
  expect(sent).toEqual(["/api/content/files/13/", "/api/content/files/13/"]);
  expect(drawing.drawMolecule.mock.calls[0]?.slice(1, 4)).toEqual(["nước", "sdf", "stick"]);
});

test("a molecule that the graphics card lets go of gives its picture back, and it is said", async () => {
  vi.stubGlobal("fetch", async () => new Response("nước"));
  const free = vi.fn();
  drawing.drawMolecule.mockReturnValue({ free, turn() {}, zoom() {}, spin() {} });
  show(MOLECULE_3D);
  openIt();
  await screen.findByRole("button", { name: "Xoay sang trái" });
  const lost = drawing.drawMolecule.mock.calls[0]?.[4];
  expect(lost).toBeTypeOf("function");
  act(() => lost());
  expect(screen.getByRole("alert")).toHaveTextContent(/^Không mở được hình tương tác/);
  expect(screen.getByRole("alert")).not.toHaveTextContent(/mạng/);
  expect(screen.getByRole("img", { name: "Phân tử nước" }).tagName).toBe("IMG");
  expect(free).toHaveBeenCalledOnce();
});

// --- a board that is right ----------------------------------------------------------------------

const point = (id: string): BoardElement => ({ ...SPEC.elements[0], id }) as BoardElement;
const board = (...elements: unknown[]): Board => ({
  ...SPEC,
  elements: elements as BoardElement[],
});
const slider = SPEC.elements[3] as BoardElement;
const graph = (expression: string) => ({ ...SPEC.elements[9], id: "f", expression });

test.each([
  ["bad_text", /Chữ trên hình/],
  ["bad_expression", /công thức hàm số/],
  ["too_many_elements", /quá nhiều phần/],
  ["figure_not_found", /hình vẽ không dùng được/],
  ["file_not_found", /phân tử 3D không dùng được/],
])("a document refused for %s says what to change", (code, words) => {
  expect(documentRefused([code])).toMatch(words);
});

test("a board of every kind is right", () => expect(boardFaults(SPEC)).toEqual({}));

test("a slider that ends before it begins is said once, and not of its start too", () =>
  expect(boardFaults(board({ ...slider, min: 5 }))).toEqual({
    "a-max": "Số lớn nhất phải lớn hơn số nhỏ nhất.",
  }));

test.each([
  ["a number left out", board({ ...point("A"), x: Number.NaN }), "A-x"],
  ["a number too far", board({ ...point("A"), y: 1e7 }), "A-y"],
  ["a label read as code", board({ ...point("A"), label: "<value>1</value>" }), "A-label"],
  ["the same in wide letters", board({ ...point("A"), label: "\u{ff1c}b\u{ff1e}" }), "A-label"],
  ["a label with a line break", board({ ...point("A"), label: "a\nb" }), "A-label"],
  ["a label of 101 letters", board({ ...point("A"), label: "x".repeat(101) }), "A-label"],
  ["a text of nothing", board({ ...point("t"), kind: "text", label: " " }), "t-label"],
  ["a segment to itself", board(point("A"), { ...SPEC.elements[5], from: "A", to: "A" }), "d2-to"],
  ["a segment to no point", board(point("A"), { ...SPEC.elements[5], from: "A", to: "" }), "d2-to"],
  [
    "a circle round a slider",
    board(point("A"), slider, { ...SPEC.elements[7], center: "a", through: "A" }),
    "d4-center",
  ],
  [
    "a polygon of two",
    board(point("A"), point("B"), { ...SPEC.elements[8], points: ["A", "B"] }),
    "d5-points",
  ],
  [
    "a point used twice",
    board(point("A"), point("B"), { ...SPEC.elements[8], points: ["A", "B", "A"] }),
    "d5-points",
  ],
  ["a function that is code", board(graph("alert(1)")), "f-expression"],
  ["a function of a slider after it", board(graph("a*x"), slider), "f-expression"],
  ["a function of a point", board(point("A"), graph("A*x")), "f-expression"],
  ["a slider that ends before it begins", board({ ...slider, min: 5 }), "a-max"],
  ["a slider that starts outside", board({ ...slider, start: 9 }), "a-start"],
  ["a slider without a length", board({ ...slider, x2: -4 }), "a-x2"],
  ["a box upside down", { ...board(), box: [-5, -5, 5, 5] }, "box"],
] as [string, Board, string][])("%s is said where it is", (_, spec, place) => {
  expect(Object.keys(boardFaults(spec))).toContain(place);
});
