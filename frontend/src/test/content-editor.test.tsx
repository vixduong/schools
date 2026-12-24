import type { Editor } from "@tiptap/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ContentEditor } from "@/components/content/content-editor";
import { type ContentDocument, type ContentNode, plainText } from "@/lib/content";

afterEach(() => {
  vi.unstubAllGlobals();
});

const paragraph = (text: string): ContentNode => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});
const documentOf = (...content: ContentNode[]): ContentDocument => ({ v: 1, type: "doc", content });

/** The editor on "Nội dung"; what it said last, and Tiptap's own handle for typing. */
function open(initial = documentOf(paragraph("Cân bằng")), props: { compact?: boolean } = {}) {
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
  return { box, editor: box.editor, last: () => said.at(-1), said };
}

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const paste = (box: HTMLElement, html: string, files: File[] = []) =>
  fireEvent.paste(box, {
    clipboardData: {
      getData: (type: string) => (type === "text/html" ? html : ""),
      files,
      items: [],
      types: ["text/html"],
    },
  });

test("what it gives has the server's attributes only, and no empty line at the end", () => {
  const { editor, last } = open();
  act(() => {
    editor.commands.setContent(
      '<ol start="3"><li>một</li></ol><table><tr><th colspan="2" align="right">A</th></tr>' +
        "<tr><td>B</td><td>C</td></tr></table>",
      { emitUpdate: true },
    );
  });
  const cell = (type: string, text: string) => ({ type, content: [paragraph(text)] });
  expect(last()).toEqual(
    documentOf(
      { type: "orderedList", content: [{ type: "listItem", content: [paragraph("một")] }] },
      {
        type: "table",
        content: [
          { type: "tableRow", content: expect.arrayContaining([cell("tableHeader", "A")]) },
          { type: "tableRow", content: [cell("tableCell", "B"), cell("tableCell", "C")] },
        ],
      },
    ),
  );
  expect(JSON.stringify(last())).not.toMatch(/start|span|colwidth|align/);
});

test("a paste from Word is reduced to the schema and says what was left out", () => {
  const { box, last } = open(documentOf({ type: "paragraph" }));
  paste(
    box,
    '<html><body><!--StartFragment--><h1 style="color:red">Bài 1</h1>' +
      '<p class="MsoNormal"><b>Axit</b> <a href="https://a.vn">nguồn</a>' +
      '<img src="file:///C:/a.png"><script>alert(1)</script></p><!--EndFragment--></body></html>',
  );
  expect(last()).toEqual(
    documentOf(paragraph("Bài 1"), {
      type: "paragraph",
      content: [
        { type: "text", text: "Axit", marks: [{ type: "bold" }] },
        { type: "text", text: " nguồn" },
      ],
    }),
  );
  expect(screen.getByRole("status")).toHaveTextContent(
    "Khi dán đã bỏ: hình, liên kết, cỡ chữ của đề mục. Thêm hình bằng nút Hình ảnh.",
  );
});

test("a pasted table with merged cells keeps every text in its own column", () => {
  const { box, last } = open(documentOf({ type: "paragraph" }));
  paste(
    box,
    '<table><tr><th rowspan="2">Chất</th><th colspan="2">Muối</th><th>Màu</th></tr>' +
      "<tr><th>Tan</th><th>Không tan</th><th>Nền</th></tr></table>",
  );
  const table = last()?.content?.find((node) => node.type === "table");
  expect(table?.content?.map((row) => row.content?.map((cell) => plainText(cell)))).toEqual([
    ["Chất", "Muối", "", "Màu"],
    ["", "Tan", "Không tan", "Nền"],
  ]);
  expect(screen.getByRole("status")).toHaveTextContent("ô gộp");
});

test("a paste that loses nothing says nothing, and a picture alone is said", () => {
  const { box } = open(documentOf({ type: "paragraph" }));
  paste(box, '<p style="font-family:Arial;mso-fareast-language:EN-US">Muối <sub>2</sub></p>');
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
  fireEvent.paste(box, {
    clipboardData: { getData: () => "", files: [new File(["x"], "a.png")], items: [], types: [] },
  });
  expect(screen.getByRole("status")).toHaveTextContent("Khi dán đã bỏ: hình.");
});

test("the toolbar is one tab stop, walked with the arrow keys, and every button has a name", async () => {
  const { box, last } = open();
  const toolbar = screen.getByRole("toolbar", { name: "Định dạng: Nội dung" });
  const buttons = within(toolbar).getAllByRole("button");
  expect(buttons.map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual([
    "Chữ đậm",
    "Chữ nghiêng",
    "Gạch chân",
    "Chỉ số dưới",
    "Chỉ số trên",
    "Danh sách chấm",
    "Danh sách số",
    "Bảng",
    "Công thức",
    "Hình ảnh",
  ]);
  const first = buttons[0] as HTMLElement;
  act(() => first.focus());
  fireEvent.keyDown(first, { key: "ArrowRight" });
  await waitFor(() => expect(buttons[1]).toHaveFocus());
  expect(buttons.filter((b) => b.tabIndex === 0)).toHaveLength(1);
  press("Danh sách chấm");
  expect(last()?.content?.[0]?.type).toBe("bulletList");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Danh sách chấm" })).toHaveAttribute(
      "aria-pressed",
      "true",
    ),
  );
  expect(box).toHaveAttribute("aria-multiline", "true");
});

test("a formula that cannot be read is refused in words; an example is put in and shown", async () => {
  const { last, said } = open();
  press("Công thức");
  const field = await screen.findByLabelText("Công thức (LaTeX)");
  fireEvent.change(field, { target: { value: "\\frac{a" } });
  press("Chèn");
  expect(await screen.findByText(/^Công thức viết chưa đúng\. Kiểm tra dấu ngoặc/)).toBeVisible();
  expect(field).toHaveAttribute("aria-invalid", "true");
  expect(field).toHaveFocus();
  expect(said).toEqual([]);
  fireEvent.change(field, { target: { value: "" } });
  press("Hóa học");
  expect(field).toHaveValue("\\ce{H2SO4}");
  expect(screen.getByRole("dialog").querySelector("math")?.textContent).toContain("H");
  press("Chèn");
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(JSON.stringify(last())).toContain(
    JSON.stringify({ type: "mathInline", attrs: { latex: "\\ce{H2SO4}" } }),
  );
});

test("Enter on a chosen formula opens it to change, on its own line too", async () => {
  const { box, editor, last } = open(
    documentOf({ type: "paragraph", content: [{ type: "mathInline", attrs: { latex: "x" } }] }),
  );
  act(() => void editor.commands.setNodeSelection(1));
  fireEvent.keyDown(box, { key: "Enter" });
  const field = await screen.findByLabelText("Công thức (LaTeX)");
  expect(field).toHaveValue("x");
  fireEvent.change(field, { target: { value: "y^2" } });
  fireEvent.click(screen.getByRole("checkbox", { name: "Đặt riêng một dòng" }));
  press("Sửa");
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  const kinds = last()?.content?.filter((n) => n.type !== "paragraph");
  expect(kinds).toEqual([{ type: "mathBlock", attrs: { latex: "y^2" } }]);
  expect(JSON.stringify(last())).not.toContain("mathInline");
});

test("a picture asks for its description, and a refused one is said under its field", async () => {
  const sent: Request[] = [];
  let reply = { status: 400, body: { file: ["unsupported_type"] } as unknown };
  document.cookie = "csrftoken=t0ken";
  vi.stubGlobal("fetch", async (request: Request) => {
    sent.push(request);
    return Response.json(reply.body, { status: reply.status });
  });
  const { editor, last } = open();
  act(() => void editor.commands.setTextSelection(editor.state.doc.content.size));
  press("Hình ảnh");
  const file = await screen.findByLabelText("Tệp hình (PNG, JPEG hoặc WebP, tối đa 5 MB)");
  press("Chèn");
  expect(await screen.findByText("Cần mô tả hình.")).toBeVisible();
  expect(screen.getByText("Chọn một tệp hình.")).toBeVisible();
  expect(sent).toHaveLength(0);

  fireEvent.change(file, { target: { files: [new File(["x"], "a.png", { type: "image/png" })] } });
  fireEvent.change(screen.getByLabelText("Mô tả hình"), { target: { value: " Bình tam giác " } });
  press("Chèn");
  expect(await screen.findByText(/^Tệp này không phải hình/)).toBeVisible();
  reply = { status: 201, body: { id: 7, width: 4, height: 3 } };
  press("Chèn");
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(sent.at(-1)?.headers.get("Content-Type")).toMatch(/^multipart\/form-data/);
  const picture = { type: "image", attrs: { id: 7, alt: "Bình tam giác" } };
  expect(last()?.content).toContainEqual(picture);
  // What is typed next goes after the picture, not over it.
  act(() => editor.view.dispatch(editor.state.tr.insertText("Tiếp")));
  expect(last()?.content?.slice(-2)).toEqual([picture, paragraph("Tiếp")]);
});

test("a document it cannot show whole is not opened to type in", () => {
  render(
    <ContentEditor
      id="content"
      label="Nội dung"
      initial={documentOf({ type: "video" })}
      onChange={() => {}}
    />,
  );
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(screen.getByText(/^Nội dung này không hiển thị được/)).toBeInTheDocument();
});

test("a table's own buttons come before the text, where Shift+Tab reaches them", async () => {
  const cell = { type: "tableCell", content: [paragraph("A")] };
  const { box, editor } = open(
    documentOf({ type: "table", content: [{ type: "tableRow", content: [cell] }] }),
  );
  act(() => void editor.commands.setTextSelection(4));
  const tools = await screen.findByRole("toolbar", { name: "Bảng: Nội dung" });
  expect(tools.compareDocumentPosition(box)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

test("a table's buttons are there before the caret is, so nothing moves under a pressed mouse", () => {
  const cell = { type: "tableCell", content: [paragraph("A")] };
  const table = { type: "table", content: [{ type: "tableRow", content: [cell] }] };
  const item = { type: "listItem", content: [paragraph("một"), table] };
  const { editor } = open(documentOf(paragraph("Trước"), { type: "bulletList", content: [item] }));
  act(() => void editor.commands.setTextSelection(1));
  expect(screen.getByRole("button", { name: "Thêm hàng" })).toBeDisabled();
});
