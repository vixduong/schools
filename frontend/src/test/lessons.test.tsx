import type { Editor } from "@tiptap/core";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import "@/components/content/content-editor"; // loaded here, not inside the first test's wait
import { countDrafts, unsavedText } from "@/lib/drafts";
import { ME, type Reply, renderApp, stallReads } from "./render-app";

const NOW = new Date("2027-03-01T18:30:00Z"); // 02/03 at the School, 01/03 in London

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const said = (text: string) => ({
  v: 1,
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const LESSON = {
  id: 7,
  number: 5,
  latest: 5,
  title: "Phân số",
  chapter: "Số hữu tỉ",
  subject: 5,
  subject_name: "Toán",
  grade_number: 7,
  author: 3,
  author_name: "Cô Lan",
  archived: false,
  shared_version: null as number | null,
  copies: 0 as number | null,
  made_at: "2027-02-20T02:00:00Z",
  content: said("Phân số là gì?") as unknown,
  can: { edit: true, withdraw: true },
};
type Lesson = typeof LESSON;
const given = (school_class: number, school_class_name: string, version: number, day: string) => ({
  school_class,
  school_class_name,
  version,
  visible_from: day,
  at: day + "T01:00:00Z",
  withdrawn_at: null as string | null,
});
type Given = ReturnType<typeof given>;
const A = given(1, "7A", 3, "2027-03-02");
const B = given(2, "7B", 4, "2027-03-20");

const scope = (action: string, access: string) => ({
  action,
  scopes: [{ kind: "s", access, subjects: [5] }],
});
const TEACHER = {
  ...ME,
  role_assignments: [{ role: "subject_teacher" }],
  capabilities: [
    scope("question.author", "write"),
    scope("question.view", "read"),
    scope("lessons.author", "write"),
    scope("lessons.view", "read"),
  ],
};
const BOARD = {
  ...ME,
  role_assignments: [{ role: "principal_board" }],
  capabilities: [scope("question.view", "read"), scope("lessons.view", "read")],
};
const pair = (school_class: number, class_name: string, subject = 5) => ({
  subject,
  subject_name: "Toán",
  school_class,
  class_name,
  terms: [1, 2].map((term) => ({
    term,
    term_name: "Học kỳ " + term,
    gradebook: null,
    status: null,
    returned: false,
  })),
});

type Sent = { path: string; body: Record<string, unknown> };

/** The API with one lesson; `reply` answers a write, else it is done. */
function api({
  me = TEACHER as unknown,
  lesson = {} as Partial<Lesson>,
  rows = [A] as Given[],
  pages = undefined as unknown[][] | undefined,
  reply = (() => undefined) as (sent: Sent) => Reply | Promise<Reply> | undefined,
} = {}) {
  let current = { ...LESSON, ...lesson };
  let publications = rows;
  const sent: Sent[] = [];
  return {
    sent,
    become: (next: Partial<Lesson>) => {
      current = { ...current, ...next };
    },
    handler: async (r: Request): Promise<Reply | undefined> => {
      const { pathname, searchParams } = new URL(r.url);
      if (pathname === "/api/auth/me/") return { status: 200, body: me };
      if (pathname === "/api/setup/gradebooks/mine/")
        return { status: 200, body: [pair(1, "7A"), pair(2, "7B"), pair(3, "7C", 6)] };
      if (pathname === "/api/online-tests/subjects/")
        return {
          status: 200,
          body: [
            { id: 5, name: "Toán", can_author: true },
            { id: 6, name: "Vật lí", can_author: true },
          ],
        };
      if (pathname === "/api/online-tests/chapters/")
        return { status: 200, body: { chapters: ["Số hữu tỉ"] } };
      if (r.method === "POST" && pathname.startsWith("/api/lessons/")) {
        const text = await r.clone().text();
        const request = { path: pathname, body: text ? JSON.parse(text) : {} } as Sent;
        sent.push(request);
        const answer = reply(request);
        if (answer) return answer;
        const { body } = request;
        if (pathname.endsWith("/publish/")) {
          const classes = body.classes as number[];
          publications = [
            ...publications.filter((p) => !classes.includes(p.school_class)),
            ...classes.map((id) =>
              given(
                id,
                id === 1 ? "7A" : "7B",
                body.version as number,
                (body.visible_from as string) ?? "2027-03-02",
              ),
            ),
          ].sort((a, b) => a.school_class - b.school_class);
          return { status: 200, body: publications };
        }
        if (pathname.endsWith("/withdraw/")) {
          publications = publications.map((p) =>
            (body.classes as number[]).includes(p.school_class)
              ? { ...p, withdrawn_at: NOW.toISOString() }
              : p,
          );
          return { status: 200, body: publications };
        }
        if (pathname.endsWith("share/")) {
          current = { ...current, shared_version: (body.version as number) ?? null };
          return { status: 200, body: current };
        }
        if (pathname.endsWith("/archive/")) current = { ...current, archived: true };
        else if (pathname.endsWith("/restore/")) current = { ...current, archived: false };
        else {
          const number = pathname === "/api/lessons/" ? 1 : current.latest + 1;
          current = { ...current, ...(body as Partial<Lesson>), number, latest: number };
        }
        return { status: 201, body: current };
      }
      if (pathname === "/api/lessons/7/publications/") return { status: 200, body: publications };
      if (pathname === "/api/lessons/7/") {
        const version = Number(searchParams.get("version"));
        return {
          status: 200,
          body: version
            ? { ...current, number: version, content: said("Nội dung bản " + version) }
            : current,
        };
      }
      if (pathname === "/api/lessons/") {
        const page = Number(searchParams.get("cursor") ?? 0);
        const all = pages ?? [[current]];
        const next = all[page + 1] && "http://a.localhost" + pathname + "?cursor=" + (page + 1);
        return { status: 200, body: { next: next ?? null, previous: null, results: all[page] } };
      }
    },
  };
}

const open = async (options: Parameters<typeof api>[0] = {}) => {
  const server = api(options);
  const app = await renderApp("/lessons/7", server.handler);
  await screen.findByRole("heading", { name: "Phân số", level: 1 });
  await within(classes()).findByText(/Bản đang soạn là|Chưa giao/);
  return { ...server, ...app };
};
const classes = () => screen.getByRole("region", { name: "Các lớp" });
const button = (name: string) => screen.getByRole("button", { name });
const press = async (name: string | RegExp) =>
  fireEvent.click(await screen.findByRole("button", { name }));
const enter = async (label: string, value: string) =>
  fireEvent.change(await screen.findByLabelText(label), { target: { value } });
const check = async (name: string | RegExp) =>
  fireEvent.click(await screen.findByRole("checkbox", { name }));
const editorBox = () =>
  screen.findByRole("textbox", { name: "Nội dung" }) as Promise<HTMLElement & { editor: Editor }>;
const type = async (text: string) => {
  const { editor } = await editorBox();
  act(() => void editor.commands.setContent("<p>" + text + "</p>", { emitUpdate: true }));
};
const never = () => new Promise<Reply>(() => {});
const cannotClose = () => {
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).queryByRole("button", { name: "Close" })).not.toBeInTheDocument();
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(screen.getByRole("dialog")).toBeInTheDocument();
};
const wait = { timeout: 9000 };

// --- the list -------------------------------------------------------------------------------------

test("the list is in the menu, says what each lesson is and goes on by the cursor", async () => {
  const older = { ...LESSON, id: 8, title: "Số nguyên", chapter: "" };
  await renderApp("/lessons", api({ pages: [[LESSON], [older]] }).handler);
  const link = await screen.findByRole("link", { name: "Phân số" });
  expect(link).toHaveAttribute("href", "/lessons/7");
  expect(link.closest("li")).toHaveTextContent("Toán · khối 7 · Số hữu tỉ");
  expect(link.closest("li")).toHaveTextContent("Cô Lan");
  expect(screen.getByRole("link", { name: "Bài giảng" })).toHaveAttribute("href", "/lessons");
  expect(screen.getByRole("link", { name: "Soạn bài giảng" })).toHaveAttribute(
    "href",
    "/lessons/new",
  );
  await press("Xem thêm");
  expect(await screen.findByRole("link", { name: "Số nguyên" })).toBeInTheDocument();
});

test("filters go into the address and into what is asked; blank words are not sent", async () => {
  const { calls, history } = await renderApp("/lessons?grade=99&subject=5", api().handler);
  const asked = () =>
    calls
      .map((r) => new URL(r.url))
      .filter((u) => u.pathname === "/api/lessons/")
      .map((u) => u.search);
  await screen.findByRole("link", { name: "Phân số" });
  expect(asked()).toEqual(["?subject=5"]);
  await enter("Khối", "7");
  const words = screen.getByLabelText("Tìm trong tên và nội dung");
  await enter("Tìm trong tên và nội dung", "  phan so ");
  await press("Tìm");
  await waitFor(() => expect(asked().at(-1)).toBe("?subject=5&grade=7&q=phan%20so"));
  expect(history.location.href).toContain("grade=7");
  expect(screen.getByLabelText("Tìm trong tên và nội dung")).toBe(words); // which keeps the focus
  expect(words).toHaveValue("phan so");
  await enter("Tìm trong tên và nội dung", "   ");
  await press("Tìm");
  await check("Đã cất");
  await waitFor(() => expect(asked().at(-1)).toBe("?subject=5&grade=7&archived=true"));
});

test("no lesson, none that match and a list that cannot be read are told apart", async () => {
  await renderApp("/lessons", api({ pages: [[]] }).handler);
  expect(await screen.findByText("Chưa có bài giảng nào.")).toBeInTheDocument();
  cleanup();
  await renderApp("/lessons?grade=7", api({ pages: [[]] }).handler);
  expect(await screen.findByText(/^Không có bài giảng nào khớp/)).toBeInTheDocument();
  cleanup();
  const { handler } = api();
  await renderApp("/lessons", (r) =>
    new URL(r.url).pathname === "/api/lessons/" ? { status: 403 } : handler(r),
  );
  expect(await screen.findByText(/^Không tải được bài giảng/, {}, wait)).toBeInTheDocument();
  expect(screen.queryByText("Chưa có bài giảng nào.")).not.toBeInTheDocument();
}, 12000);

test("a teacher of Primary, whom the matrix gives lessons, is offered none", async () => {
  const primary = { ...TEACHER, capabilities: TEACHER.capabilities.slice(2) };
  const { calls } = await renderApp("/lessons", api({ me: primary }).handler);
  expect(await screen.findByText("Bạn không có quyền xem bài giảng.")).toBeInTheDocument();
  expect(calls.some((r) => new URL(r.url).pathname === "/api/lessons/")).toBe(false);
  expect(screen.queryByRole("link", { name: "Bài giảng" })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Soạn bài giảng" })).not.toBeInTheDocument();
  cleanup();
  await renderApp("/lessons/new", api({ me: primary }).handler);
  expect(await screen.findByText("Bạn không có quyền soạn bài giảng.")).toBeInTheDocument();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
});

// --- writing --------------------------------------------------------------------------------------

test("a new lesson is sent and opens as saved, without a leave prompt", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const { handler, sent } = api({ rows: [] });
  const { history } = await renderApp("/lessons/new", handler);
  await screen.findByRole("option", { name: "Toán" });
  await enter("Môn", "5");
  await enter("Khối", "7");
  await enter("Tên bài", "  Phân số  ");
  await enter("Chương", "Số hữu tỉ");
  const { editor } = await editorBox();
  act(
    () =>
      void editor.commands.setContent('<h2>Mở đầu</h2><p><a href="https://a.vn">x</a></p>', {
        emitUpdate: true,
      }),
  );
  await press("Lưu bài giảng");
  await waitFor(() => expect(history.location.pathname).toBe("/lessons/7"));
  expect(confirm).not.toHaveBeenCalled();
  expect(sent).toEqual([
    {
      path: "/api/lessons/",
      body: {
        subject: 5,
        grade_number: 7,
        title: "Phân số",
        chapter: "Số hữu tỉ",
        content: {
          v: 1,
          type: "doc",
          content: [
            { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Mở đầu" }] },
            {
              type: "paragraph",
              content: [
                {
                  type: "text",
                  text: "x",
                  marks: [{ type: "link", attrs: { href: "https://a.vn" } }],
                },
              ],
            },
          ],
        },
      },
    },
  ]);
  expect(countDrafts(ME.account.id)).toBe(0);
});

test("a change is saved as the next version and the classes keep theirs", async () => {
  const { sent } = await open();
  expect(button("Lưu bài giảng")).toBeDisabled();
  await type("Viết lại");
  await press("Lưu bài giảng");
  await waitFor(() =>
    expect(sent).toEqual([
      {
        path: "/api/lessons/7/versions/",
        body: {
          expected: 5,
          title: "Phân số",
          chapter: "Số hữu tỉ",
          content: said("Viết lại"),
        },
      },
    ]),
  );
  expect(await within(classes()).findByText("Bản đang soạn là 6.")).toBeInTheDocument();
  expect(classes()).toHaveTextContent("7A: bản 3, từ 02/03");
  expect(countDrafts(ME.account.id)).toBe(0);
});

test("one's own saving leaves the editor as it is; a version from elsewhere opens anew", async () => {
  const { become, queryClient } = await open();
  const { editor } = await editorBox();
  for (const [text, number] of [
    ["Lần một", 6],
    ["Lần hai", 7],
  ] as const) {
    await type(text);
    await press("Lưu bài giảng");
    await within(classes()).findByText("Bản đang soạn là " + number + ".");
    expect((await editorBox()).editor).toBe(editor); // with its caret, scroll and undo
  }
  become({ number: 8, latest: 8, content: said("Từ máy khác") });
  await act(() => queryClient.invalidateQueries());
  await waitFor(async () => expect(await editorBox()).toHaveTextContent("Từ máy khác"));
});

test("a new lesson just saved takes no more typing while its page opens", async () => {
  const { handler, sent } = api({ rows: [] });
  const { history } = await renderApp("/lessons/new", handler);
  await enter("Tên bài", "Phân số");
  vi.spyOn(history, "replace").mockImplementation(() => {}); // the page to come is slow
  await press("Lưu bài giảng");
  expect(await screen.findByText("Đã lưu")).toBeInTheDocument();
  expect(button("Lưu bài giảng")).toBeDisabled();
  expect((await editorBox()).closest("[inert]")).not.toBeNull();
  expect(sent).toHaveLength(1);
});

test("a new lesson whose answer is lost is not saved twice unseen", async () => {
  let lost = true;
  const { handler, sent } = api({ reply: () => (lost ? { status: 502 } : undefined) });
  const { history } = await renderApp("/lessons/new", handler);
  await enter("Tên bài", "Phân số");
  await press("Lưu bài giảng");
  expect(await screen.findByRole("alert")).toHaveTextContent(/^Không rõ bài giảng đã lưu chưa/);
  expect(screen.getByRole("link", { name: "Xem danh sách ở thẻ mới" })).toHaveAttribute(
    "href",
    "/lessons",
  );
  expect(button("Lưu bài giảng")).toBeDisabled();
  expect((await editorBox()).closest("[inert]")).not.toBeNull();
  await press("Chưa có, viết tiếp");
  await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  expect(screen.getByLabelText("Tên bài")).toHaveValue("Phân số");
  lost = false;
  await press("Lưu bài giảng");
  await waitFor(() => expect(history.location.pathname).toBe("/lessons/7"));
  expect(sent).toHaveLength(2);
});

test("what the server refuses is said under its field", async () => {
  await open({
    reply: () => ({ status: 400, body: { title: ["blank"], content: ["too_many_images"] } }),
  });
  await enter("Tên bài", " ");
  await press("Lưu bài giảng");
  expect(await screen.findByText("Nhập tên bài, tối đa 200 ký tự.")).toBeInTheDocument();
  expect(screen.getByText("Bài giảng chỉ có tối đa 50 hình.")).toBeInTheDocument();
  await waitFor(() => expect(screen.getByLabelText("Tên bài")).toHaveFocus());
});

test("saved elsewhere meanwhile: what was typed stays and goes over it only when told", async () => {
  const { sent, become } = await open({
    reply: ({ body }) =>
      body.expected === 5 ? { status: 400, body: { expected: ["changed_meanwhile"] } } : undefined,
  });
  await type("Của tôi");
  become({ number: 6, latest: 6, content: said("Từ máy khác") });
  await press("Lưu bài giảng");
  await press("Giữ của tôi, bài giảng");
  expect(await editorBox()).toHaveTextContent("Của tôi");
  await press("Lưu bài giảng");
  await waitFor(() =>
    expect(sent.at(-1)?.body).toMatchObject({ expected: 6, content: said("Của tôi") }),
  );
});

test("after a lost answer nothing is typed or saved until the lesson is read again", async () => {
  await open({ reply: () => ({ status: 500 }) });
  await type("Của tôi");
  const release = stallReads();
  await press("Lưu bài giảng");
  expect(await screen.findByText(/^Không kết nối được máy chủ/)).toBeInTheDocument();
  expect(button("Lưu bài giảng")).toBeDisabled();
  expect((await editorBox()).closest("[inert]")).not.toBeNull();
  act(() => release());
  await waitFor(() => expect(button("Lưu bài giảng")).toBeEnabled());
  expect(await editorBox()).toHaveTextContent("Của tôi");
});

test("what is typed is kept on this device, asked about on leaving and offered again", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  const { history } = await open();
  await type("Chưa xong");
  await waitFor(() => expect(countDrafts(ME.account.id)).toBe(1));
  act(() => history.push("/notices"));
  await waitFor(() => expect(confirm.mock.calls[0]?.[0]).toMatch(/^Bài giảng chưa lưu\./));
  await screen.findByRole("heading", { name: "Thông báo" });
  act(() => history.push("/lessons/7"));
  // Offered: nothing is given to a class before it is taken or dropped.
  const offered = await screen.findByRole("button", { name: "Khôi phục" });
  expect(button("Giao cho lớp")).toBeDisabled();
  fireEvent.click(offered);
  expect(await editorBox()).toHaveTextContent("Chưa xong");
});

test("a new lesson left unsaved is offered to the next one", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  await renderApp("/lessons/new", api().handler);
  await enter("Tên bài", "Còn dở");
  await waitFor(() => expect(countDrafts(ME.account.id)).toBe(1));
  cleanup();
  await renderApp("/lessons/new", api().handler);
  await press("Khôi phục");
  expect(await screen.findByLabelText("Tên bài")).toHaveValue("Còn dở");
});

test("the sign-out question counts unsaved lessons as lessons", async () => {
  expect(unsavedText(0, 0, 0, 0, 0, 0, 2)).toBe("2 bài giảng");
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  await open();
  await type("Chưa xong");
  await press("Đăng xuất");
  expect(confirm.mock.calls[0]?.[0]).toMatch(/^Còn 1 bài giảng chưa lưu/);
});

test("a lesson with a part this page cannot read is not saved over", async () => {
  await open({ lesson: { content: { v: 1, type: "doc", content: [{ type: "board" }] } } });
  await enter("Tên bài", "Tên khác");
  expect(await screen.findByText(/có phần trang chưa đọc được/)).toBeInTheDocument();
  expect(button("Lưu bài giảng")).toBeDisabled();
});

test("the author puts a lesson away, told that its classes keep it, and takes it back", async () => {
  await open();
  await press("Cất đi");
  expect(await screen.findByText(/^Bài giảng đã cất.*Các lớp đã giao vẫn đọc được/)).toBeVisible();
  await press("Lấy lại");
  expect(await screen.findByRole("button", { name: "Cất đi" })).toBeInTheDocument();
});

test("put away with the answer lost: the button waits for what the server says", async () => {
  const { become } = await open({ reply: () => ({ status: 502 }) });
  become({ archived: true });
  const release = stallReads();
  await press("Cất đi");
  expect(await screen.findByText(/^Không kết nối được máy chủ/)).toBeInTheDocument();
  expect(button("Cất đi")).toBeDisabled();
  act(() => release());
  await waitFor(() => expect(button("Lấy lại")).toBeEnabled());
});

test("a lesson that is not there says so", async () => {
  await renderApp("/lessons/99", api().handler);
  expect(await screen.findByRole("alert", {}, wait)).toHaveTextContent(/^Không mở được bài giảng/);
}, 12000);

// --- the classes ----------------------------------------------------------------------------------

test("beside the lesson stands what each class sees today, by the School's day", async () => {
  await open({
    rows: [A, B, { ...given(4, "7D", 2, "2026-12-01"), withdrawn_at: "2027-02-10T18:00:00Z" }],
  });
  const lines = within(classes())
    .getAllByRole("listitem")
    .map((li) => li.textContent);
  expect(lines[0]).toContain("7A: bản 3, từ 02/03");
  expect(lines[1]).toContain("7B: chưa thấy bài; bản 4 từ 20/03");
  expect(lines[2]).toContain("7D: không thấy bài, đã thu hồi ngày 11/02");
  expect(classes()).toHaveTextContent("Bản đang soạn là 5.");
});

test("the version a class reads opens to look at", async () => {
  await open();
  await press("Xem bản 3");
  const dialog = screen.getByRole("dialog");
  expect(await within(dialog).findByText("Nội dung bản 3")).toBeInTheDocument();
});

test("the lesson goes to the chosen classes of its subject, today by the School's clock", async () => {
  const { sent } = await open();
  await press("Giao cho lớp");
  const dialog = screen.getByRole("dialog");
  expect(await within(dialog).findAllByRole("checkbox")).toHaveLength(2); // not 7C, of another subject
  expect(screen.getByLabelText("Cho đọc từ ngày")).toHaveValue("2027-03-02");
  expect(screen.getByLabelText("Bản")).toHaveValue("5");
  await press("Giao bài");
  expect(await within(dialog).findByText("Chọn ít nhất một lớp.")).toBeInTheDocument();
  expect(sent).toHaveLength(0);
  await check(/^7A/);
  await check(/^7B/);
  expect(dialog).toHaveTextContent("Học sinh lớp 7A và 7B đọc được bản 5 ngay khi giao.");
  await press("Giao bài");
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  // The day is left to the server: this computer's clock may be wrong.
  expect(sent).toEqual([
    { path: "/api/lessons/7/publish/", body: { classes: [1, 2], version: 5 } },
  ]);
  expect(classes()).toHaveTextContent("7B: bản 5, từ 02/03");
});

test("a later day says beforehand which class stops seeing the lesson until then", async () => {
  const { sent } = await open({ rows: [A, B] });
  await press("Giao cho lớp");
  const dialog = screen.getByRole("dialog");
  await check(/^7A/);
  await check(/^7B/);
  expect(dialog).not.toHaveTextContent("sẽ không thấy");
  await enter("Cho đọc từ ngày", "2027-03-10");
  await enter("Bản", "4");
  expect(dialog).toHaveTextContent("Học sinh lớp 7A và 7B đọc được bản 4 từ 10/03.");
  // 7B reads nothing now, so it loses nothing.
  expect(dialog).toHaveTextContent("Lớp 7A đang đọc bài sẽ không thấy bài nữa cho đến ngày đó.");
  await press("Giao bài");
  await waitFor(() =>
    expect(sent[0]?.body).toEqual({ classes: [1, 2], version: 4, visible_from: "2027-03-10" }),
  );
});

test("a day half typed is no day: nothing goes out today by mistake", async () => {
  const { sent } = await open();
  await press("Giao cho lớp");
  await check(/^7A/);
  await enter("Cho đọc từ ngày", "");
  await press("Giao bài");
  expect(await screen.findByText("Chọn ngày.")).toBeInTheDocument();
  expect(sent).toHaveLength(0);
});

test.each([
  ["lessonpublication_fits", "lớp 7A không thuộc khối 7 hoặc không thuộc năm học này"],
  ["lessonpublication_taught", "hôm nay bạn không dạy Toán ở lớp 7A"],
])("%s is said with the class and why", async (rule, words) => {
  await open({ reply: () => ({ status: 400, body: { constraint: [rule] } }) });
  await press("Giao cho lớp");
  await check(/^7A/);
  await press("Giao bài");
  expect(await screen.findByText(/^Chưa giao được/)).toHaveTextContent(words);
});

test("of several classes refused together none is given, and none is accused", async () => {
  await open({
    reply: () => ({ status: 400, body: { constraint: ["lessonpublication_taught"] } }),
  });
  await press("Giao cho lớp");
  await check(/^7A/);
  await check(/^7B/);
  await press("Giao bài");
  expect(await screen.findByText(/^Chưa giao cho lớp nào/)).toHaveTextContent(
    "có lớp hôm nay bạn không dạy Toán",
  );
});

test("unsaved work is saved before it is given", async () => {
  const { sent } = await open();
  await type("Mới");
  expect(button("Giao cho lớp")).toBeDisabled();
  expect(classes()).toHaveTextContent("Lưu bài trước khi giao.");
  await press("Lưu bài giảng");
  await waitFor(() => expect(button("Giao cho lớp")).toBeEnabled());
  await press("Giao cho lớp");
  await check(/^7A/);
  await press("Giao bài");
  await waitFor(() => expect(sent.at(-1)?.body).toEqual({ classes: [1], version: 6 }));
});

test.each([
  ["Giao cho lớp", "Huỷ"],
  ["Thu hồi", "Huỷ"],
  ["Xem bản 3", "Close"],
])("%s closed gives the keyboard back to the classes", async (ask, close) => {
  await open();
  await press(ask);
  await press(close);
  await waitFor(() => expect(within(classes()).getByRole("heading")).toHaveFocus());
});

test("the last class taken back leaves the keyboard at the classes, its button being off", async () => {
  await open();
  await press("Thu hồi");
  await check(/^7A/);
  await press("Thu hồi bài");
  await waitFor(() => expect(button("Thu hồi")).toBeDisabled());
  await waitFor(() => expect(within(classes()).getByRole("heading")).toHaveFocus());
});

test("the lesson is taken back from the classes that have it", async () => {
  const { sent } = await open({
    rows: [A, B, { ...given(4, "7D", 2, "2026-12-01"), withdrawn_at: "2027-02-10T18:00:00Z" }],
  });
  await press("Thu hồi");
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getAllByRole("checkbox")).toHaveLength(2);
  expect(dialog).toHaveTextContent("không trở lại bản đã giao trước đó");
  await press("Thu hồi bài");
  expect(await within(dialog).findByText("Chọn ít nhất một lớp.")).toBeInTheDocument();
  await check(/^7A/);
  await press("Thu hồi bài");
  await waitFor(() =>
    expect(sent).toEqual([{ path: "/api/lessons/7/withdraw/", body: { classes: [1] } }]),
  );
  await waitFor(() => expect(classes()).toHaveTextContent("7A: không thấy bài, đã thu hồi"));
});

test("a class taken back elsewhere meanwhile is not asked for again", async () => {
  const gone = { ...A, withdrawn_at: "2027-03-01T18:00:00Z" };
  let rows = [A, B];
  const { handler, sent } = api({
    rows,
    reply: ({ body }) => {
      if (!(body.classes as number[]).includes(1)) return undefined;
      rows = [gone, B];
      return { status: 400, body: { classes: ["not_published"] } };
    },
  });
  await renderApp("/lessons/7", (r) =>
    r.url.endsWith("/publications/") ? { status: 200, body: rows } : handler(r),
  );
  await waitFor(() => expect(button("Thu hồi")).toBeEnabled());
  await press("Thu hồi");
  await check(/^7A/);
  await check(/^7B/);
  await press("Thu hồi bài");
  expect(await screen.findByText(/^Chưa thu hồi lớp nào/)).toBeInTheDocument();
  await waitFor(() => expect(screen.getAllByRole("checkbox")).toHaveLength(1));
  await waitFor(() => expect(button("Thu hồi bài")).toBeEnabled());
  await press("Thu hồi bài");
  await waitFor(() => expect(sent.map((s) => s.body.classes)).toEqual([[1, 2], [2]]));
});

test.each([
  ["Giao cho lớp", "Giao bài"],
  ["Thu hồi", "Thu hồi bài"],
])("%s cannot be closed while it goes through", async (ask, confirm) => {
  await open({ reply: never });
  await press(ask);
  await check(/^7A/);
  await press(confirm);
  await waitFor(() => expect(button("Huỷ")).toBeDisabled());
  cannotClose();
});

test("the board reads the lesson and takes it back only where it may", async () => {
  await open({ me: BOARD, lesson: { copies: null, can: { edit: false, withdraw: false } } });
  expect(screen.getByText("Phân số là gì?")).toBeInTheDocument();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  for (const name of ["Giao cho lớp", "Thu hồi", "Cất đi", "Lưu bài giảng"])
    expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
  cleanup();
  await open({ me: BOARD, lesson: { copies: null, can: { edit: false, withdraw: true } } });
  expect(button("Thu hồi")).toBeEnabled();
});

test("a class list that cannot be read is said, and nothing is given blindly", async () => {
  const { handler } = api();
  await renderApp("/lessons/7", (r) =>
    r.url.endsWith("/publications/") ? { status: 500 } : handler(r),
  );
  expect(await screen.findByText(/^Không tải được các lớp đã giao/, {}, wait)).toBeInTheDocument();
  expect(button("Giao cho lớp")).toBeDisabled();
}, 12000);

// --- the group ------------------------------------------------------------------------------------

// Hidden from the reader while a dialog is open.
const group = () => screen.getByRole("region", { name: "Tổ chuyên môn", hidden: true });

test("the version on the page is shared, by its number, and the group's version is said", async () => {
  const { sent } = await open();
  expect(group()).toHaveTextContent("Chưa chia sẻ. Giáo viên khác trong tổ chưa thấy bài này.");
  await press("Chia sẻ với tổ");
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent("đọc và chép được bản 5");
  expect(dialog).toHaveTextContent("Bản lưu sau này tổ chưa thấy");
  expect(sent).toHaveLength(0);
  await press("Chia sẻ bản 5");
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(sent).toEqual([{ path: "/api/lessons/7/share/", body: { version: 5 } }]);
  expect(group()).toHaveTextContent("Tổ đang thấy bản 5, bản mới nhất.");
  expect(screen.queryByRole("button", { name: /^Chia sẻ với tổ|^Cho tổ thấy/ })).toBeNull();
  await waitFor(() => expect(within(group()).getByRole("heading")).toHaveFocus());
});

test("the group's version stays behind the one being written until it is moved on", async () => {
  const { sent } = await open({ lesson: { shared_version: 2, copies: 3 } });
  expect(group()).toHaveTextContent("Tổ đang thấy bản 2. Bản đang soạn là 5.");
  expect(group()).toHaveTextContent("Đồng nghiệp đã chép 3 lần.");
  await press("Cho tổ thấy bản 5");
  expect(screen.getByRole("dialog")).toHaveTextContent("thay cho bản 2");
  await press("Chia sẻ bản 5");
  await waitFor(() => expect(group()).toHaveTextContent("Tổ đang thấy bản 5, bản mới nhất."));
  expect(sent.map((s) => s.body)).toEqual([{ version: 5 }]);
});

test("what is typed and not saved is not shared, and is not said to be", async () => {
  const { sent } = await open({ lesson: { shared_version: 5 } });
  await type("Mới");
  expect(group()).toHaveTextContent("Phần chưa lưu thì tổ chưa thấy. Lưu bài trước khi chia sẻ.");
  await press("Lưu bài giảng");
  await waitFor(() => expect(group()).toHaveTextContent("Tổ đang thấy bản 5. Bản đang soạn là 6."));
  await type("Mới nữa");
  expect(button("Cho tổ thấy bản 6")).toBeDisabled();
  await press("Lưu bài giảng");
  await press("Cho tổ thấy bản 7");
  await press("Chia sẻ bản 7");
  await waitFor(() => expect(sent.at(-1)?.body).toEqual({ version: 7 }));
});

test("a draft on offer is not shared either", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const { history } = await open();
  await type("Chưa xong");
  await waitFor(() => expect(countDrafts(ME.account.id)).toBe(1));
  act(() => history.push("/notices"));
  await screen.findByRole("heading", { name: "Thông báo" });
  act(() => history.push("/lessons/7"));
  await screen.findByRole("button", { name: "Khôi phục" });
  expect(button("Chia sẻ với tổ")).toBeDisabled();
});

test("saved elsewhere while the question is open: the version it names is the one shared", async () => {
  const { sent, become, queryClient } = await open();
  await press("Chia sẻ với tổ");
  become({ number: 6, latest: 6, content: said("Từ máy khác") });
  await act(() => queryClient.invalidateQueries());
  expect(await screen.findByText("Bản đang soạn là 6.")).toBeInTheDocument();
  expect(screen.getByRole("dialog")).toHaveTextContent("bản 5");
  await press("Chia sẻ bản 5");
  await waitFor(() => expect(group()).toHaveTextContent("Tổ đang thấy bản 5. Bản đang soạn là 6."));
  expect(sent.map((s) => s.body)).toEqual([{ version: 5 }]);
});

test("a later version shared elsewhere meanwhile is said before an older one takes its place", async () => {
  const { become, queryClient } = await open({ lesson: { shared_version: 2 } });
  await press("Cho tổ thấy bản 5");
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent("thay cho bản 2");
  expect(dialog).not.toHaveTextContent("mới hơn");
  become({ number: 6, latest: 6, shared_version: 6 });
  await act(() => queryClient.invalidateQueries());
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Tổ đang thấy bản 6, mới hơn. Chia sẻ thì tổ trở lại bản 5.",
  );
  expect(dialog).toHaveTextContent("thay cho bản 6");
});

test("ending it says that colleagues' copies stay as they are", async () => {
  const { sent } = await open({ lesson: { shared_version: 5, copies: 3 } });
  await press("Ngừng chia sẻ");
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent("3 bài đồng nghiệp đã chép vẫn còn và không đổi.");
  expect(dialog).toHaveTextContent("Các lớp đã giao vẫn đọc được.");
  expect(dialog).not.toHaveTextContent(/xo[áa]|thu hồi/i);
  await press("Ngừng chia sẻ bài");
  await waitFor(() => expect(group()).toHaveTextContent(/^Tổ chuyên mônChưa chia sẻ\./));
  expect(sent).toEqual([{ path: "/api/lessons/7/unshare/", body: {} }]);
  expect(group()).toHaveTextContent("Đồng nghiệp đã chép 3 lần.");
});

test.each([
  ["Cho tổ thấy bản 5", "Chia sẻ bản 5"],
  ["Ngừng chia sẻ", "Ngừng chia sẻ bài"],
])("%s cannot be closed while it goes through", async (ask, confirm) => {
  const { sent } = await open({ lesson: { shared_version: 2 }, reply: never });
  await press(ask);
  await press(confirm);
  await waitFor(() => expect(button("Huỷ")).toBeDisabled());
  expect(button(confirm)).toBeDisabled();
  cannotClose();
  expect(sent).toHaveLength(1);
});

test("ended with the answer lost: nothing more is pressed before the lesson is read again", async () => {
  const { become } = await open({
    lesson: { shared_version: 5 },
    reply: () => ({ status: 502 }),
  });
  become({ shared_version: null });
  const release = stallReads();
  await press("Ngừng chia sẻ");
  await press("Ngừng chia sẻ bài");
  expect(await screen.findByText(/^Không kết nối được máy chủ/)).toBeInTheDocument();
  expect(group()).toHaveTextContent("Tổ đang thấy bản 5"); // until the server says otherwise
  expect(button("Ngừng chia sẻ bài")).toBeDisabled();
  act(() => release());
  await waitFor(() => expect(group()).toHaveTextContent("Chưa chia sẻ."));
});

test("an answer older than the last saving does not take the page back to that version", async () => {
  await open({
    lesson: { shared_version: 5 },
    // Made while the saving went through.
    reply: ({ path }) =>
      path.endsWith("/unshare/") ? { status: 200, body: { ...LESSON, latest: 5 } } : undefined,
  });
  await type("Mới");
  await press("Lưu bài giảng");
  await waitFor(() => expect(group()).toHaveTextContent("Bản đang soạn là 6."));
  const release = stallReads();
  await press("Ngừng chia sẻ");
  await press("Ngừng chia sẻ bài");
  await waitFor(() => expect(group()).toHaveTextContent("Chưa chia sẻ."));
  expect(classes()).toHaveTextContent("Bản đang soạn là 6.");
  act(() => release());
});

test("a lesson put away is not seen by the group, and is again when taken back", async () => {
  await open({ lesson: { shared_version: 2, archived: true } });
  expect(group()).toHaveTextContent(
    "Bài đã cất nên tổ không thấy. Lấy lại bài thì tổ lại thấy bản 2.",
  );
  expect(group()).not.toHaveTextContent("Tổ đang thấy");
  expect(screen.queryByRole("button", { name: /^Cho tổ thấy/ })).not.toBeInTheDocument();
  expect(button("Ngừng chia sẻ")).toBeEnabled();
});

test("who no longer teaches the subject ends the sharing and starts none", async () => {
  await open({ lesson: { shared_version: 2, can: { edit: false, withdraw: false } } });
  expect(button("Ngừng chia sẻ")).toBeEnabled();
  expect(screen.queryByRole("button", { name: /^Cho tổ thấy/ })).not.toBeInTheDocument();
});

test("the board is told which version the group sees, and is offered nothing", async () => {
  await open({
    me: BOARD,
    lesson: { shared_version: 2, copies: null, can: { edit: false, withdraw: false } },
  });
  expect(group()).toHaveTextContent("Tổ đang thấy bản 2.");
  expect(group()).not.toHaveTextContent("đã chép");
  expect(within(group()).queryByRole("button")).not.toBeInTheDocument();
  expect(screen.getByText("Toán · khối 7 · Số hữu tỉ · Cô Lan")).toBeInTheDocument();
});

test("one's own lesson is said to be one's own", async () => {
  await open();
  expect(screen.getByText("Toán · khối 7 · Số hữu tỉ · bài của bạn")).toBeInTheDocument();
});
