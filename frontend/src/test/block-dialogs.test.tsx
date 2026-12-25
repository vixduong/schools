import type { Editor } from "@tiptap/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ContentEditor } from "@/components/content/content-editor";
import type { Board } from "@/lib/blocks";
import type { ContentDocument, ContentNode } from "@/lib/content";
import { FormFailure } from "@/lib/messages";
import { BOARD, LABELLED, MOLECULE, MOLECULE_3D, SPEC, STRUCTURE } from "./block-fixtures";

const drawing = vi.hoisted(() => ({
  boardFigure: vi.fn(),
  moleculePicture: vi.fn(),
  editStructure: vi.fn(),
  structurePicture: vi.fn(),
}));
// Watched and not replaced: of two imports at the same time Vitest replaces one only.
vi.mock("@/components/content/board-drawing", { spy: true });
vi.mock("@/components/content/molecule-drawing", () => ({
  moleculePicture: drawing.moleculePicture,
}));
const structureDrawing = () => ({
  editStructure: drawing.editStructure,
  structurePicture: drawing.structurePicture,
});
vi.mock("@/components/content/structure-drawing", () => structureDrawing());

beforeAll(async () => {
  drawing.boardFigure = vi.mocked((await import("@/components/content/board-drawing")).boardFigure);
});

/** The library's drawing: what is in it, and how it tells that a person changed it. */
type Canvas = {
  listener: { onChange: () => void; onPaste: (text: string) => void };
  drawn: string;
  /** A letter typed over an atom, of which the library tells nothing yet. */
  typed?: string;
  freed: boolean;
};
let canvas: Canvas;
const refuseStructure = (words: string): never => {
  throw new FormFailure(undefined, { "structure-text": words });
};
/** A person draws. */
const draw = (molfile: string) =>
  act(() => {
    canvas.drawn = molfile;
    canvas.listener.onChange();
  });

type Sent = { path: string; file?: string };
let sent: Sent[];
/** What each address answers; an upload gives the next id. */
let answers: Record<string, () => Response | Promise<Response>>;
beforeEach(() => {
  vi.resetAllMocks();
  drawing.boardFigure.mockImplementation((spec: Board) => `<svg>${JSON.stringify(spec)}</svg>`);
  drawing.moleculePicture.mockImplementation(
    async (...source: string[]) => new Blob([source.join("|")], { type: "image/png" }),
  );
  drawing.structurePicture.mockImplementation(
    async (molfile: string) => new Blob([`picture of ${molfile}`], { type: "image/png" }),
  );
  drawing.editStructure.mockImplementation((_host, _label, listener: Canvas["listener"]) => {
    canvas = { listener, drawn: "", freed: false };
    return {
      put: (text: string) => {
        if (text.startsWith("bad")) refuseStructure("Chưa đọc được.");
        canvas.drawn = text;
        return `formula of ${text}`;
      },
      // The library tells of it only later.
      settle: () => {
        canvas.drawn = canvas.typed ?? canvas.drawn;
        return canvas.typed !== undefined;
      },
      read: () => canvas.drawn || refuseStructure("Chưa có hình."),
      free: () => void (canvas.freed = true),
    };
  });
  URL.createObjectURL = () => "blob:picture";
  URL.revokeObjectURL = () => {};
  document.cookie = "csrftoken=t0ken";
  sent = [];
  let id = 100;
  const made = () => Response.json({ id: ++id }, { status: 201 });
  answers = {
    "/api/content/figures/": made,
    "/api/content/images/": made,
    "/api/content/files/": () => Response.json({ id: ++id, format: "pdb" }, { status: 201 }),
    "/api/content/files/13/": () => new Response("tệp nước"),
  };
  // The request of Node cannot read what jsdom's form holds.
  const append = vi.spyOn(FormData.prototype, "append");
  vi.stubGlobal("fetch", async (request: Request) => {
    const path = new URL(request.url).pathname;
    const file = request.method === "POST" ? append.mock.lastCall?.[1] : null;
    sent.push({ path, ...(file instanceof Blob && { file: await file.text() }) });
    return answers[path]?.() ?? new Response(null, { status: 404 });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const documentOf = (...content: ContentNode[]): ContentDocument => ({ v: 1, type: "doc", content });
function open(
  initial = documentOf({ type: "paragraph" }),
  props: { compact?: boolean; noImages?: boolean } = {},
) {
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
  const last = () => said.at(-1)?.content?.filter((node) => node.type !== "paragraph");
  return { box, editor: box.editor, said, last };
}
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
/** A new block by its name in the menu. */
async function insert(name: string) {
  press("Chèn hình");
  fireEvent.click(await screen.findByRole("button", { name }));
  return screen.findByRole("dialog", { name });
}
/** The block that is in the text, with the keyboard. */
async function change(node: ContentNode) {
  const opened = open(documentOf(node));
  act(() => void opened.editor.commands.setNodeSelection(0));
  fireEvent.keyDown(opened.box, { key: "Enter" });
  await screen.findByRole("dialog");
  return opened;
}
/** What the last picture that was sent is of. */
const pictured = () => JSON.parse((sent.at(-1)?.file ?? "").replace(/<\/?svg>/g, ""));
/** Everything the editor said is the document it was opened with. */
const unchanged = (said: ContentDocument[], node: ContentNode) => {
  for (const document of said) expect(document).toEqual(documentOf(node));
};
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

// --- which there are ----------------------------------------------------------------------------

test("the menu has the blocks that can be made here", async () => {
  open();
  press("Chèn hình");
  const menu = await screen.findByRole("dialog", { name: "Chèn hình" });
  expect(
    within(menu)
      .getAllByRole("button")
      .map((b) => b.textContent),
  ).toEqual(["Hình học và đồ thị", "Công thức cấu tạo", "Phân tử 3D", "Hình có chú thích"]);
  // The first is on the way at once, without a mouse.
  await waitFor(() => expect(within(menu).getAllByRole("button")[0]).toHaveFocus());
});

test.each(["Hình học và đồ thị", "Công thức cấu tạo", "Phân tử 3D", "Hình có chú thích"])(
  "%s: who writes the description is told that students read it during the test",
  async (name) => {
    open();
    await insert(name);
    expect(screen.getByLabelText("Mô tả hình")).toHaveAccessibleDescription(
      "Học sinh đọc được mô tả này khi làm bài kiểm tra.",
    );
  },
);

test("there is no block where the server takes no picture", () => {
  open(undefined, { noImages: true });
  expect(screen.getByRole("button", { name: "Công thức" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Chèn hình" })).not.toBeInTheDocument();
});

// --- a board ------------------------------------------------------------------------------------

test("a board is made of elements, each with a form, and saved with the picture of just that", async () => {
  const { last } = open();
  await insert("Hình học và đồ thị");
  const add = (kind: string) => {
    type("Loại hình", kind);
    press("Thêm");
  };
  // A segment needs two points first.
  expect(screen.getByRole("option", { name: "Đoạn thẳng (cần 2 điểm)" })).toBeDisabled();
  add("point");
  type("x", "-1,5");
  add("point");
  add("segment");
  add("slider");
  add("function");
  type(/^Công thức hàm số/, "a*x^2");
  type("Mô tả hình", " Đoạn AB và parabol ");
  press("Chèn");
  await closed();

  const [board] = last() ?? [];
  const spec = board?.attrs?.spec as Board;
  expect(board?.attrs).toMatchObject({ v: 1, alt: "Đoạn AB và parabol", snapshot: 101 });
  expect(spec.elements.map((e) => e.kind)).toEqual([
    "point",
    "point",
    "slider",
    "segment",
    "function",
  ]);
  expect(spec.elements[0]).toMatchObject({ id: "A", label: "A", x: -1.5 });
  expect(spec.elements[3]).toMatchObject({ from: "A", to: "B" });
  expect(spec.elements[4]).toMatchObject({ expression: "a*x^2" });
  // The very spec that is saved is the one in the picture.
  expect(pictured()).toEqual(spec);
});

test("a changed board gets a new picture", async () => {
  const { last } = await change(BOARD);
  type("Mô tả hình", "Hình khác");
  fireEvent.click(screen.getByText("Điểm A"));
  type("x", "1");
  press("Sửa");
  await closed();
  const [board] = last() ?? [];
  const spec = board?.attrs?.spec as Board;
  expect(board?.attrs).toMatchObject({ alt: "Hình khác", snapshot: 101 });
  expect(spec.elements[0]).toMatchObject({ id: "A", x: 1 });
  expect(pictured()).toEqual(spec);
});

test.each([
  ["is refused", () => Response.json({ file: ["too_complex"] }, { status: 400 }), /quá nhiều nét/],
  ["is lost", () => Promise.reject(new TypeError("network")), /Không kết nối được máy chủ/],
])("a board whose picture %s is not saved, and it is said", async (_, answer, words) => {
  const { said } = await change(BOARD);
  answers["/api/content/figures/"] = answer;
  type("Mô tả hình", "Hình khác");
  press("Sửa");
  expect(await screen.findByRole("alert")).toHaveTextContent(words);
  expect(screen.getByLabelText("Mô tả hình")).toHaveValue("Hình khác"); // nothing typed is lost
  unchanged(said, BOARD);
});

test("a board that cannot be drawn is not saved", async () => {
  drawing.boardFigure.mockImplementation(() => {
    throw new Error("no SVG here");
  });
  const { said } = await change(BOARD);
  press("Sửa");
  expect(await screen.findByRole("alert")).toHaveTextContent(/Chưa vẽ được hình/);
  expect(sent).toEqual([]);
  unchanged(said, BOARD);
});

test("while a picture is on its way nothing of the board can be changed", async () => {
  let answer: (response: Response) => void = () => {};
  const { last } = await change(BOARD);
  answers["/api/content/figures/"] = () => new Promise((resolve) => void (answer = resolve));
  press("Sửa");
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(screen.getByLabelText("Mô tả hình")).toBeDisabled();
  expect(screen.getByRole("button", { name: "Đang lưu hình…" })).toBeDisabled();
  await act(async () => answer(Response.json({ id: 7 }, { status: 201 })));
  await closed();
  expect(last()?.[0]?.attrs).toEqual({ ...BOARD.attrs, snapshot: 7 });
});

test("what is wrong is said in its own field, opened and with the focus on it", async () => {
  open();
  await insert("Hình học và đồ thị");
  type("Loại hình", "function");
  press("Thêm");
  type(/^Công thức hàm số/, "alert(1)");
  press(/^Đồ thị/);
  press("Chèn");
  const field = await screen.findByLabelText(/^Công thức hàm số/);
  expect(field).toHaveAccessibleDescription(/Chưa đọc được công thức/);
  await waitFor(() => expect(field).toHaveFocus());
  expect(screen.getByLabelText("Mô tả hình")).toHaveAccessibleDescription("Cần mô tả hình.");
  expect(sent).toEqual([]);
  type(/^Công thức hàm số/, "x");
  expect(field).not.toHaveAttribute("aria-invalid");
});

test.each([
  ["10.000", "Viết 10000 hoặc 10,000."],
  ["1.125", "Viết 1125 hoặc 1,125."],
  ["-1.125", "Viết -1125 hoặc -1,125."],
])("%s could be read in two ways, so it is asked which", async (text, words) => {
  const { said } = await change(BOARD);
  press("Điểm A");
  type("x", text);
  expect(screen.getByLabelText("x")).toHaveAccessibleDescription(
    new RegExp(`${words.replaceAll(".", "\\.")}$`),
  );
  press("Sửa");
  await waitFor(() => expect(screen.getByLabelText("x")).toHaveFocus());
  expect(sent).toEqual([]);
  unchanged(said, BOARD);
});

test.each([
  ["0.125", 0.125],
  ["1.5", 1.5],
  ["1.1255", 1.1255],
  ["10000", 10000],
])("%s is read as it is written", async (text, number) => {
  const { last } = await change(BOARD);
  press("Điểm A");
  type("x", text);
  press("Sửa");
  await closed();
  const spec = last()?.[0]?.attrs?.spec as Board;
  expect(spec.elements[0]).toMatchObject({ x: number });
});

test("a limit is written as a number can be typed", async () => {
  await change(BOARD);
  press("Điểm A");
  type("x", "2000000");
  press("Sửa");
  await waitFor(() =>
    expect(screen.getByLabelText("x")).toHaveAccessibleDescription(
      "Nhập một số từ −1000000 đến 1000000.",
    ),
  );
});

test("an element that another is made of is not removed under it", async () => {
  await change(BOARD);
  press("Xóa Điểm A");
  expect(screen.getByRole("alert")).toHaveTextContent(/đang dùng/);
  expect(screen.getByText("Điểm A")).toBeInTheDocument();
  press("Xóa Đồ thị (P)");
  press("Xóa Thanh trượt a");
  expect(screen.queryByText("Thanh trượt a")).not.toBeInTheDocument();
  expect(SPEC.elements).toHaveLength(11); // the document's own is not touched before the saving
});

// --- every block --------------------------------------------------------------------------------

test.each([
  ["board", BOARD],
  ["structure", STRUCTURE],
  ["molecule", MOLECULE_3D],
  ["labelled image", LABELLED],
])("a %s without a description is not saved", async (_, node) => {
  const { said } = await change(node);
  type("Mô tả hình", "  ");
  press("Sửa");
  expect(await screen.findByText("Cần mô tả hình.")).toBeVisible();
  expect(sent).toEqual([]);
  unchanged(said, node);
});

test("a molecule or a labelled image whose picture does not arrive is not saved", async () => {
  answers["/api/content/images/"] = () => Promise.reject(new TypeError("network"));
  const molecule = await change(MOLECULE_3D);
  type("Kiểu vẽ", "sphere");
  press("Sửa");
  expect(await screen.findByRole("alert")).toHaveTextContent(/Không kết nối được máy chủ/);
  unchanged(molecule.said, MOLECULE_3D);
  cleanup();
  const image = await change(LABELLED);
  const file = new File(["x"], "a.png", { type: "image/png" });
  fireEvent.change(screen.getByLabelText(/^Tệp hình/), { target: { files: [file] } });
  press("Sửa");
  expect(await screen.findByRole("alert")).toHaveTextContent(/Không kết nối được máy chủ/);
  unchanged(image.said, LABELLED);
});

// --- a structure --------------------------------------------------------------------------------

const structure = (attrs: Record<string, unknown> = {}): ContentNode => ({
  type: "molecule",
  attrs: { ...STRUCTURE.attrs, ...attrs },
});
const opening = () => waitFor(() => expect(drawing.editStructure).toHaveBeenCalled());
/** The stored structure in its dialog, its drawing there. */
async function changeStructure(node = STRUCTURE) {
  const opened = await change(node);
  await opening();
  await waitFor(() => expect(canvas.drawn).toBe(node.attrs?.molfile));
  return opened;
}
const TEXT = "SMILES hoặc molfile";

test("a structure that is drawn is saved with the picture of just that", async () => {
  const { last } = open();
  await insert("Công thức cấu tạo");
  await opening();
  draw("methane");
  draw("methanol");
  type("Mô tả hình", " Metanol ");
  press("Chèn");
  await closed();
  expect(last()).toEqual([
    { type: "molecule", attrs: { v: 1, molfile: "methanol", alt: "Metanol", snapshot: 101 } },
  ]);
  expect(sent).toEqual([{ path: "/api/content/images/", file: "picture of methanol" }]);
  expect(canvas.freed).toBe(true);
});

test("without a pointer a SMILES is put in the drawing, and said", async () => {
  const { last } = open();
  await insert("Công thức cấu tạo");
  await opening();
  type(TEXT, "CCO");
  press("Đưa vào khung vẽ");
  expect(screen.getByRole("status")).toHaveTextContent("Đã đưa vào khung vẽ: formula of CCO.");
  expect(screen.getByLabelText(TEXT)).toHaveValue("");
  type("Mô tả hình", "Etanol");
  press("Chèn");
  await closed();
  expect(last()?.[0]?.attrs).toMatchObject({ molfile: "CCO", snapshot: 101 });
});

test("a text that is typed and not yet in the drawing is what is saved, not the drawing before it", async () => {
  const { last } = await changeStructure();
  type(TEXT, "CCO");
  press("Sửa");
  await closed();
  expect(last()?.[0]?.attrs).toMatchObject({ molfile: "CCO", snapshot: 101 });
  expect(sent[0]?.file).toBe("picture of CCO");
});

test("a letter typed over an atom of a stored structure is saved, though nothing was told of it", async () => {
  const { last } = await changeStructure();
  canvas.typed = "methylamine";
  press("Sửa");
  await closed();
  expect(last()?.[0]?.attrs).toMatchObject({ molfile: "methylamine", snapshot: 101 });
  expect(sent[0]?.file).toBe("picture of methylamine");
});

test("a molfile is opened, and one pasted on the drawing is read the same way", async () => {
  open();
  await insert("Công thức cấu tạo");
  await opening();
  const file = new File(["from a file"], "a.mol");
  fireEvent.change(screen.getByLabelText(/^Hoặc mở tệp/), { target: { files: [file] } });
  await waitFor(() => expect(canvas.drawn).toBe("from a file"));
  act(() => canvas.listener.onPaste("pasted"));
  expect(canvas.drawn).toBe("pasted");
  act(() => canvas.listener.onPaste("bad"));
  expect(screen.getByLabelText(TEXT)).toHaveAccessibleDescription(/Chưa đọc được/);
  expect(canvas.drawn).toBe("pasted");
});

test("a file too large to be a structure is not read", async () => {
  open();
  await insert("Công thức cấu tạo");
  await opening();
  const file = new File(["x".repeat(50_001)], "a.sdf");
  const read = vi.spyOn(file, "text");
  fireEvent.change(screen.getByLabelText(/^Hoặc mở tệp/), { target: { files: [file] } });
  expect(await screen.findByText(/lớn quá 50 kB/)).toBeVisible();
  expect(read).not.toHaveBeenCalled();
});

test.each(["Đưa vào khung vẽ", "Sửa"])(
  "a text that is no structure is said under its field, and nothing is saved (%s)",
  async (button) => {
    const { said } = await changeStructure();
    type(TEXT, "bad");
    press(button);
    const field = screen.getByLabelText(TEXT);
    await waitFor(() => expect(field).toHaveAccessibleDescription(/Chưa đọc được/));
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveValue("bad");
    expect(sent).toEqual([]);
    unchanged(said, STRUCTURE);
    type(TEXT, "CCO");
    press("Đưa vào khung vẽ");
    expect(field).not.toHaveAttribute("aria-invalid");
  },
);

test("an empty drawing is not saved, new or in place of another", async () => {
  open();
  await insert("Công thức cấu tạo");
  await opening();
  type("Mô tả hình", "Etanol");
  press("Chèn");
  expect(await screen.findByText(/Chưa có hình/)).toBeVisible();
  cleanup();
  const { said } = await changeStructure();
  draw("");
  press("Sửa");
  expect(await screen.findByText(/Chưa có hình/)).toBeVisible();
  expect(sent).toEqual([]);
  unchanged(said, STRUCTURE);
});

test.each([
  ["drawn here", STRUCTURE],
  ["drawn in Ketcher", MOLECULE],
])(
  "a structure %s that is opened and closed, or described anew, keeps its source",
  async (_, node) => {
    const closedAgain = await changeStructure(node);
    press("Huỷ");
    await closed();
    unchanged(closedAgain.said, node);
    cleanup();
    const { last } = await changeStructure(node);
    type("Mô tả hình", "Một rượu");
    press("Sửa");
    await closed();
    expect(last()?.[0]?.attrs).toEqual({ ...node.attrs, alt: "Một rượu" });
    expect(sent).toEqual([]);
  },
);

test("a structure of Ketcher that is drawn anew has no source of the drawing before", async () => {
  const { last } = await changeStructure(MOLECULE);
  draw("methanol");
  press("Sửa");
  await closed();
  expect(last()?.[0]?.attrs).toEqual({
    v: 1,
    molfile: "methanol",
    alt: MOLECULE.attrs?.alt,
    snapshot: 101,
  });
});

test("of two structures the one that is opened is changed", async () => {
  const { box, editor, last } = open(
    documentOf(STRUCTURE, structure({ alt: "Hai", snapshot: 17 })),
  );
  act(() => void editor.commands.setNodeSelection(1));
  fireEvent.keyDown(box, { key: "Enter" });
  await opening();
  draw("methanol");
  press("Sửa");
  await closed();
  expect(last()).toEqual([
    STRUCTURE,
    structure({ alt: "Hai", molfile: "methanol", snapshot: 101 }),
  ]);
});

test.each([
  ["is lost", () => Promise.reject(new TypeError("network")), /Không kết nối được máy chủ/],
  ["is refused", () => Response.json({ file: ["too_large"] }, { status: 400 }), /lớn hơn 5 MB/],
])("a structure whose picture %s is not saved, and it is said", async (_, answer, words) => {
  answers["/api/content/images/"] = answer;
  const { said } = await changeStructure();
  draw("methanol");
  press("Sửa");
  expect(await screen.findByRole("alert")).toHaveTextContent(words);
  expect(canvas.drawn).toBe("methanol");
  unchanged(said, STRUCTURE);
});

test("a structure whose picture cannot be made is not saved, and it is said", async () => {
  drawing.structurePicture.mockRejectedValue(new Error("no canvas"));
  const { said } = await changeStructure();
  draw("methanol");
  press("Sửa");
  expect(await screen.findByRole("alert")).toHaveTextContent(/Chưa vẽ được hình/);
  expect(sent).toEqual([]);
  unchanged(said, STRUCTURE);
});

test("while the picture is on its way the drawing cannot be changed", async () => {
  let answer: (response: Response) => void = () => {};
  answers["/api/content/images/"] = () => new Promise((resolve) => void (answer = resolve));
  const { last } = await changeStructure();
  const host = drawing.editStructure.mock.calls[0]?.[0] as HTMLElement;
  expect(host).not.toHaveAttribute("inert");
  draw("methanol");
  press("Sửa");
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(host).toHaveAttribute("inert");
  expect(screen.getByLabelText(TEXT)).toBeDisabled();
  await act(async () => answer(Response.json({ id: 7 }, { status: 201 })));
  await closed();
  expect(last()?.[0]?.attrs).toEqual({ ...STRUCTURE.attrs, molfile: "methanol", snapshot: 7 });
});

test("a stored structure that the library cannot read keeps its picture, and it is said", async () => {
  const node = structure({ molfile: "bad" });
  const { last } = await change(node);
  expect(await screen.findByText(/^Không đọc được hình đã lưu/)).toBeVisible();
  expect(screen.getAllByRole("img", { name: String(node.attrs?.alt) }).length).toBeGreaterThan(0);
  type("Mô tả hình", "Etanol");
  press("Sửa");
  await closed();
  expect(last()?.[0]?.attrs).toEqual({ ...node.attrs, alt: "Etanol" });
});

test("where the library is not loaded it is said, the picture stays and its description can change", async () => {
  vi.doMock("@/components/content/structure-drawing", () => {
    throw new Error("Failed to fetch dynamically imported module");
  });
  open();
  await insert("Công thức cấu tạo");
  expect(await screen.findByText(/^Không mở được khung vẽ/)).toBeVisible();
  type("Mô tả hình", "Etanol");
  type(TEXT, "CCO");
  press("Chèn");
  expect(await screen.findByText(/Chưa vẽ được hình/)).toBeVisible();
  cleanup();
  const { last } = await change(STRUCTURE);
  const dialog = await screen.findByRole("dialog");
  expect(await screen.findByText(/^Không mở được khung vẽ/)).toBeVisible();
  expect(within(dialog).getByRole("img", { name: String(STRUCTURE.attrs?.alt) })).toHaveAttribute(
    "src",
    "/api/content/images/16/",
  );
  type("Mô tả hình", "Etanol");
  press("Sửa");
  await closed();
  expect(last()?.[0]?.attrs).toEqual({ ...STRUCTURE.attrs, alt: "Etanol" });
  expect(sent).toEqual([]);
  vi.doMock("@/components/content/structure-drawing", structureDrawing);
});

// --- a molecule ---------------------------------------------------------------------------------

test("a molecule is stored, drawn in the format the server found, and its picture stored", async () => {
  const { last } = open();
  await insert("Phân tử 3D");
  press("Chèn");
  expect(await screen.findByText(/^Chọn một tệp phân tử/)).toBeVisible();
  expect(sent).toEqual([]);
  type(/^Hoặc dán nội dung của tệp/, "HEADER    NUOC");
  type("Kiểu vẽ", "sphere");
  type("Mô tả hình", "Phân tử nước");
  press("Chèn");
  await closed();
  expect(last()).toEqual([
    {
      type: "molecule3d",
      attrs: {
        v: 1,
        file: 101,
        format: "pdb",
        style: "sphere",
        spin: false,
        alt: "Phân tử nước",
        snapshot: 102,
      },
    },
  ]);
  expect(sent.map((one) => one.file)).toEqual(["HEADER    NUOC", "HEADER    NUOC|pdb|sphere"]);
});

test("a stored molecule in another style is the same file with a new picture", async () => {
  const { last } = await change(MOLECULE_3D);
  type("Kiểu vẽ", "sphere");
  press("Sửa");
  await closed();
  expect(last()?.[0]?.attrs).toEqual({ ...MOLECULE_3D.attrs, style: "sphere", snapshot: 101 });
  expect(sent.filter((one) => one.file).map((one) => one.file)).toEqual(["tệp nước|sdf|sphere"]);
});

test("a molecule of the same file and style keeps its picture", async () => {
  const { last } = await change(MOLECULE_3D);
  type("Mô tả hình", "Nước");
  press("Sửa");
  await closed();
  expect(last()?.[0]?.attrs).toEqual({ ...MOLECULE_3D.attrs, alt: "Nước" });
  expect(sent).toEqual([]);
});

test("a molecule whose picture is refused is not saved, and it is said", async () => {
  answers["/api/content/images/"] = () => Response.json({ file: ["too_large"] }, { status: 400 });
  const { said } = await change(MOLECULE_3D);
  type("Kiểu vẽ", "sphere");
  press("Sửa");
  expect(await screen.findByRole("alert")).toHaveTextContent(/lớn hơn 5 MB/);
  unchanged(said, MOLECULE_3D);
});

test("a browser that draws no molecule is not told to look at its network", async () => {
  drawing.moleculePicture.mockRejectedValue(new Error("nothing to draw in"));
  const { said } = await change(MOLECULE_3D);
  type("Kiểu vẽ", "sphere");
  press("Sửa");
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(/^Trình duyệt này không vẽ được hình 3D/);
  expect(alert).not.toHaveTextContent(/mạng/);
  unchanged(said, MOLECULE_3D);
});

test("a style that draws nothing is said, and no blank picture is stored", async () => {
  drawing.moleculePicture.mockResolvedValue(null);
  const { said } = await change(MOLECULE_3D);
  type("Kiểu vẽ", "cartoon");
  press("Sửa");
  const field = screen.getByLabelText("Kiểu vẽ");
  await waitFor(() => expect(field).toHaveAccessibleDescription(/không vẽ được gì/));
  expect(sent.some((one) => one.path === "/api/content/images/")).toBe(false);
  unchanged(said, MOLECULE_3D);
});

test("a file that is no molecule is said under its field", async () => {
  open();
  answers["/api/content/files/"] = () =>
    Response.json({ file: ["unsupported_type"] }, { status: 400 });
  await insert("Phân tử 3D");
  const file = new File(["%PDF"], "a.pdb");
  fireEvent.change(screen.getByLabelText(/^Tệp phân tử/), { target: { files: [file] } });
  type("Mô tả hình", "Nước");
  press("Chèn");
  await waitFor(() =>
    expect(screen.getByLabelText(/^Tệp phân tử/)).toHaveAccessibleDescription(/không phải tệp PDB/),
  );
});

// --- a labelled image ---------------------------------------------------------------------------

test("labels are put on a picture, by press or without a mouse, and named", async () => {
  const { last } = open();
  await insert("Hình có chú thích");
  press("Chèn");
  expect(await screen.findByText("Chọn một tệp hình.")).toBeVisible();
  const file = new File(["x"], "a.png", { type: "image/png" });
  fireEvent.change(screen.getByLabelText(/^Tệp hình/), { target: { files: [file] } });
  type("Mô tả hình", "Tế bào");
  press("Chèn");
  expect(await screen.findByText(/^Thêm ít nhất một chú thích/)).toBeVisible();

  const picture = await screen.findByRole("button", { name: "Thêm chú thích vào hình" });
  vi.spyOn(picture, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 20, 200, 100));
  fireEvent.click(picture, { detail: 1, clientX: 60, clientY: 95 });
  await waitFor(() => expect(screen.getByLabelText("Chú thích 1")).toHaveFocus());
  type("Chú thích 1", "Nhân");
  press("Thêm chú thích");
  press("Chèn");
  await waitFor(() =>
    expect(screen.getByLabelText("Chú thích 2")).toHaveAccessibleDescription("Cần nhập chữ."),
  );
  type("Chú thích 2", "Màng");
  type("Ngang 2 (%)", "12,5");
  press("Chèn");
  await closed();
  expect(last()).toEqual([
    {
      type: "labelledImage",
      attrs: {
        v: 1,
        image: 101,
        labels: [
          { x: 0.25, y: 0.75, text: "Nhân" },
          { x: 0.125, y: 0.5, text: "Màng" },
        ],
        alt: "Tế bào",
      },
    },
  ]);
});

test("the stored picture is back when the chosen file is taken away", async () => {
  const { said } = await change(LABELLED);
  const src = () =>
    screen.getByRole("button", { name: "Thêm chú thích vào hình" }).querySelector("img")?.src;
  const stored = src();
  expect(stored).toMatch(/\/api\/content\/images\/15\/$/);
  const files = screen.getByLabelText(/^Tệp hình/);
  const file = new File(["x"], "a.png", { type: "image/png" });
  fireEvent.change(files, { target: { files: [file] } });
  expect(src()).toBe("blob:picture");
  fireEvent.change(files, { target: { files: [] } });
  expect(src()).toBe(stored);
  unchanged(said, LABELLED);
});

test("a label moved or removed keeps the picture, which is not sent again", async () => {
  const { last } = await change(LABELLED);
  press("Xóa chú thích 1");
  type("Dọc 1 (%)", "101");
  press("Sửa");
  await waitFor(() =>
    expect(screen.getByLabelText("Dọc 1 (%)")).toHaveAccessibleDescription(
      "Nhập một số từ 0 đến 100.",
    ),
  );
  type("Dọc 1 (%)", "20");
  press("Sửa");
  await closed();
  expect(last()?.[0]?.attrs).toEqual({
    ...LABELLED.attrs,
    labels: [{ x: 0.75, y: 0.2, text: "Màng" }],
  });
  expect(sent).toEqual([]);
});
