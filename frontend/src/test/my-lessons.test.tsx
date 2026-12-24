import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { ME, renderApp } from "./render-app";

afterEach(() => vi.unstubAllGlobals());

const text = (value: string) => ({ type: "text", text: value });
const ITEM = {
  id: 7,
  title: "Phân số",
  subject: 5,
  subject_name: "Toán",
  chapter: "Số hữu tỉ",
  visible_from: "2027-03-02",
};
const OTHER = {
  ...ITEM,
  id: 8,
  title: "Lực",
  subject: 6,
  subject_name: "Vật lí",
  chapter: "",
  visible_from: "2027-02-01",
};
const CONTENT = {
  v: 1,
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: { level: 2 },
      content: [
        { ...text("Muối H"), marks: [{ type: "link", attrs: { href: "https://a.vn" } }] },
        { ...text("2"), marks: [{ type: "subscript" }] },
        text("O"),
      ],
    },
    {
      type: "paragraph",
      content: [text("Nội dung"), { type: "mathInline", attrs: { latex: "x" } }],
    },
    { type: "heading", attrs: { level: 3 }, content: [text("Ví dụ")] },
  ],
};
const lessons = (kind: string) => ({ action: "lessons.view", scopes: [{ kind, access: "read" }] });
const STUDENT = { ...ME, capabilities: [lessons("latest_class")] };

const answers =
  ({
    me = STUDENT as unknown,
    list = [ITEM, OTHER] as unknown[],
    content = CONTENT as unknown,
  } = {}) =>
  (r: Request) => {
    const { pathname } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: me };
    if (pathname === "/api/my-lessons/") return { status: 200, body: list };
    if (pathname === "/api/my-lessons/7/") return { status: 200, body: { ...ITEM, content } };
    return undefined;
  };

test("a student finds the lessons of the class in the menu, by subject", async () => {
  await renderApp("/my-lessons", answers());
  const link = await screen.findByRole("link", { name: "Phân số" });
  expect(link).toHaveAttribute("href", "/my-lessons/7");
  expect(link.closest("li")).toHaveTextContent("Toán · Số hữu tỉ");
  expect(link.closest("li")).toHaveTextContent("02/03/2027");
  expect(screen.getByRole("link", { name: "Bài giảng" })).toHaveAttribute("href", "/my-lessons");
  fireEvent.change(screen.getByLabelText("Môn"), { target: { value: "6" } });
  await waitFor(() => expect(screen.queryByRole("link", { name: "Phân số" })).toBeNull());
  expect(screen.getByRole("link", { name: "Lực" })).toBeInTheDocument();
});

test("a subject chosen whose lessons are all gone hides none of the others", async () => {
  let list = [ITEM, OTHER];
  const { queryClient } = await renderApp("/my-lessons", (r) => answers({ list })(r));
  fireEvent.change(await screen.findByLabelText("Môn"), { target: { value: "6" } });
  await waitFor(() => expect(screen.queryByRole("link", { name: "Phân số" })).toBeNull());
  list = [ITEM];
  await queryClient.invalidateQueries();
  expect(await screen.findByRole("link", { name: "Phân số" })).toBeInTheDocument();
});

test.each(["/my-lessons", "/my-lessons/7"])(
  "%s says whom it is for to anyone else, not that the network failed",
  async (path) => {
    await renderApp(path, (r) =>
      new URL(r.url).pathname.startsWith("/api/my-lessons/")
        ? { status: 403 }
        : answers({ me: ME })(r),
    );
    expect(await screen.findByText("Trang này dành cho học sinh có lớp.")).toBeInTheDocument();
    expect(screen.queryByText(/Kiểm tra mạng/)).toBeNull();
  },
);

test("staff and a Guardian have no such entry", async () => {
  const board = {
    ...ME,
    role_assignments: [{ role: "principal_board" }],
    capabilities: [lessons("school")],
  };
  for (const me of [ME, board]) {
    await renderApp("/my-lessons", answers({ me }));
    await screen.findByRole("heading", { name: "Bài giảng", level: 1 });
    expect(screen.queryByRole("link", { name: "Bài giảng" })).toBeNull();
    cleanup();
  }
});

test("no lesson yet and a list that cannot be read are told apart", async () => {
  await renderApp("/my-lessons", answers({ list: [] }));
  expect(await screen.findByText("Chưa có bài giảng nào.")).toBeInTheDocument();
  cleanup();
  await renderApp("/my-lessons", (r) =>
    r.url.endsWith("/my-lessons/") ? { status: 500 } : answers()(r),
  );
  expect(await screen.findByRole("alert", {}, { timeout: 9000 })).toHaveTextContent(
    /^Không tải được bài giảng/,
  );
  expect(screen.queryByText("Chưa có bài giảng nào.")).toBeNull();
}, 12000);

test("a lesson is read under its title, its headings listed to go to", async () => {
  await renderApp("/my-lessons/7", answers());
  await screen.findByRole("heading", { name: "Phân số", level: 1 });
  const outline = screen.getByRole("navigation", { name: "Các phần của bài" });
  const parts = within(outline).getAllByRole("link");
  expect(parts.map((a) => a.textContent)).toEqual(["Muối H2O", "Ví dụ"]);
  const first = document.querySelector(parts[0]?.getAttribute("href") ?? "");
  expect(first).toBe(screen.getByRole("heading", { level: 2 }));
  expect(document.querySelector("main .katex")).toBeInTheDocument();
  expect(screen.queryByRole("textbox")).toBeNull();
});

test("one heading needs no list of them", async () => {
  await renderApp(
    "/my-lessons/7",
    answers({ content: { ...CONTENT, content: CONTENT.content.slice(0, 2) } }),
  );
  await screen.findByRole("heading", { level: 2 });
  expect(screen.queryByRole("navigation", { name: "Các phần của bài" })).toBeNull();
});

test("a lesson no longer the class's is gone, with no word of versions", async () => {
  let gone = false;
  const { queryClient } = await renderApp("/my-lessons/7", (r) =>
    gone && r.url.endsWith("/my-lessons/7/") ? { status: 404 } : answers()(r),
  );
  await screen.findByRole("heading", { name: "Phân số", level: 1 });
  expect(document.querySelector("main")).not.toHaveTextContent(/bản \d|nháp/i);
  gone = true;
  await queryClient.invalidateQueries();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Bài giảng này không có, hoặc không dành cho lớp bạn.",
  );
  expect(screen.queryByText("Phân số")).toBeNull();
  expect(document.querySelector("main")).not.toHaveTextContent(/bản|nháp|thu hồi/i);
});

test("a lesson that cannot be read just now is said as the network's", async () => {
  await renderApp("/my-lessons/7", (r) =>
    r.url.endsWith("/my-lessons/7/") ? { status: 500 } : answers()(r),
  );
  expect(await screen.findByRole("alert", {}, { timeout: 9000 })).toHaveTextContent(
    /^Không tải được bài giảng/,
  );
}, 12000);
