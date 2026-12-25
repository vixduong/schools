import { onlineManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import "@/components/content/content-editor"; // loaded here, not inside the first test's wait
import { goOffline, ME, type Reply, renderApp } from "./render-app";

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date("2027-03-01T03:30:00Z") });
});
afterEach(() => {
  cleanup();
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
  chapter: "",
  subject: 5,
  subject_name: "Toán",
  grade_number: 7,
  author: 3,
  author_name: "Cô Lan",
  archived: false,
  shared_version: 3 as number | null,
  copies: 0,
  made_at: "2027-02-20T02:00:00Z",
  content: said("Phân số là gì?"),
  can: { edit: true, withdraw: true },
};
const SHARED = {
  id: 7,
  title: "Phân số",
  chapter: "",
  subject: 5,
  subject_name: "Toán",
  grade_number: 7,
  author: 3,
  author_name: "Cô Hoa",
  shared_at: "2027-02-20T18:00:00Z",
  content: said("Phân số là gì?"),
};
const NOTHING = {
  edit: false,
  edit_classes: false,
  submit: false,
  take_back: false,
  review: false,
  publish: false,
  withdraw: false,
  close: false,
  copy: false,
};
const TEST = {
  id: 7,
  title: "Kiểm tra phân số",
  subject: 5,
  subject_name: "Toán",
  grade_number: 7,
  term: 2,
  term_name: "Học kỳ 1",
  kind: "regular",
  status: "draft",
  author: 3,
  author_name: "Cô Lan",
  created_at: "2026-12-20T02:00:00Z",
  classes: [],
  instructions: null,
  minutes: 45,
  attempts: 1,
  shuffle_questions: false,
  shuffle_options: false,
  version: 3,
  items: [
    {
      question_version: 101,
      newest_version: 101,
      question: 11,
      number: 1,
      points: "1.00",
      kind: "written",
      chapter: "",
      difficulty: "know",
      content: said("Câu một"),
      options: [],
      answer: {} as unknown,
      solution: null,
    },
  ],
  steps: [],
  can: NOTHING,
};
const scope = (action: string, access: string) => ({ action, scopes: [{ kind: "s", access }] });
const TEACHER = {
  ...ME,
  role_assignments: [{ role: "subject_teacher" }],
  capabilities: [
    scope("question.author", "write"),
    scope("question.view", "read"),
    scope("tests.author", "write"),
  ],
};
const STUDENT = {
  ...ME,
  role_assignments: [{ role: "student" }],
  capabilities: [
    { action: "lessons.view", scopes: [{ kind: "latest_class", access: "read" }] },
    { action: "tests.take", scopes: [{ kind: "class", access: "write" }] },
  ],
};
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

type Asked = { kind: string; format: string; id: number; version?: number };

/** The API with one lesson, one shared lesson and one test, all of id 7. Its exports are 41, 42, …
 * and all stand at `now`; `post` and `file` answer in place of what is right. */
function school(over: Record<string, unknown> = {}) {
  const server = {
    me: TEACHER as unknown,
    lesson: LESSON as typeof LESSON | null,
    shared: SHARED as typeof SHARED | null,
    test: TEST as typeof TEST | null,
    now: { status: "queued", error: "", letters: "" } as Record<string, unknown>,
    post: (() => undefined) as (nth: number) => Reply | Promise<Reply> | undefined,
    file: (() => undefined) as () => Reply | Promise<Reply | undefined> | undefined,
    read: (() => undefined) as () => Reply | undefined, // of an export
    asked: [] as Asked[],
    reads: 0,
    files: [] as string[],
    export: (id: number, more: Record<string, unknown> = {}) => ({
      ...server.asked[id - 41],
      id,
      asked_at: "2027-03-01T03:30:00Z",
      expires_at: "2027-03-08T03:30:00Z",
      ...server.now,
      ...more,
    }),
    ...over,
  };
  const found = (body: unknown): Reply => (body ? { status: 200, body } : { status: 404 });
  const handler = async (r: Request): Promise<Reply | undefined> => {
    const { pathname } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: server.me };
    if (pathname === "/api/lessons/7/") return found(server.lesson);
    if (pathname === "/api/lessons/7/versions/") {
      const body = (await r.clone().json()) as { title: string };
      server.lesson = { ...LESSON, title: body.title, number: 6, latest: 6 };
      return { status: 201, body: server.lesson };
    }
    if (pathname === "/api/lessons/7/publications/") return { status: 200, body: [] };
    if (pathname === "/api/lessons/library/7/") return found(server.shared);
    if (pathname === "/api/online-tests/tests/7/") return found(server.test);
    if (pathname === "/api/online-tests/subjects/")
      return { status: 200, body: [{ id: 5, name: "Toán", can_author: true }] };
    if (pathname === "/api/online-tests/chapters/") return { status: 200, body: { chapters: [] } };
    if (pathname === "/api/setup/gradebooks/mine/") return { status: 200, body: [] };
    if (pathname === "/api/my-lessons/7/") return { status: 200, body: SHARED };
    if (pathname === "/api/exports/") {
      server.asked.push((await r.clone().json()) as Asked);
      const nth = server.asked.length;
      return (await server.post(nth)) ?? { status: 201, body: server.export(40 + nth) };
    }
    const [, id, file] = /^\/api\/exports\/(\d+)\/(file\/)?$/.exec(pathname) ?? [];
    if (file) {
      server.files.push(id as string);
      const { kind, format, version } = server.asked[Number(id) - 41] as Asked;
      const name = {
        lesson: "lesson-7-v" + (version ?? 3),
        test: "test-7",
        test_with_answers: "test-7-answers",
      }[kind];
      return (
        (await server.file()) ?? {
          status: 200,
          body: "the file",
          headers: {
            "Content-Type": format === "pdf" ? "application/pdf" : DOCX,
            "Content-Disposition": `attachment; filename="${name}.${format}"`,
          },
        }
      );
    }
    if (id) {
      server.reads += 1;
      return server.read() ?? { status: 200, body: server.export(Number(id)) };
    }
  };
  return { server, handler };
}

/** What a press saves: the names the browser was given. */
function saved() {
  const names: string[] = [];
  URL.createObjectURL = vi.fn(() => "blob:file");
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    if (this.hasAttribute("download")) names.push(this.download);
  });
  return names;
}

const PAGES = { lesson: "/lessons/7", library: "/lessons/library/7", test: "/tests/7" };
const open = async (page: keyof typeof PAGES, over: Record<string, unknown> = {}) => {
  const { server, handler } = school(over);
  const names = saved();
  const app = await renderApp(PAGES[page], handler);
  await screen.findByRole("region", { name: "Tải về" });
  return { server, names, ...app };
};
const downloads = () => within(screen.getByRole("region", { name: "Tải về" }));
const button = (name: string) => downloads().getByRole("button", { name });
const press = (name: string) => fireEvent.click(button(name));
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const POLL = 5000;
const MINUTE = 60_000;
/** Every export stands so from now on, and the page has had the time to read it. */
const become = async (
  server: { now: Record<string, unknown> },
  status: string,
  more: Record<string, unknown> = {},
) => {
  server.now = { status, error: "", letters: "", ...more };
  await pass(POLL + 100);
};

/** To another page, which has files of its own, and back. */
const leave = async (history: { push: (path: string) => void }) => {
  act(() => history.push("/lessons/library/7"));
  await screen.findByRole("link", { name: "Bài giảng của tổ" });
};
const comeBack = async (history: { push: (path: string) => void }, page: keyof typeof PAGES) => {
  act(() => history.push(PAGES[page]));
  await screen.findByRole("heading", { name: "Kiểm tra phân số", level: 1 });
  await pass(100);
};
/** A test whose build had begun ten minutes before the press. */
const beganEarlier = async () => {
  const opened = await open("test");
  const { server } = opened;
  const early = (id: number) => server.export(id, { asked_at: "2027-03-01T03:20:00Z" });
  server.now = { status: "building", error: "", letters: "" };
  server.post = (nth) => (nth === 1 ? { status: 200, body: early(41) } : undefined);
  server.read = () => ({ status: 200, body: early(41) });
  press("Tải đề (PDF)");
  await downloads().findByText(/^Đề \(PDF\): đang tạo tệp/);
  return opened;
};

// --- one file, from the press to the saving ------------------------------------------------------

test("a lesson: the version on the page is asked for, followed and saved under the server's name", async () => {
  const { server, names } = await open("lesson");
  press("Tải PDF");
  await waitFor(() =>
    expect(server.asked).toEqual([{ kind: "lesson", format: "pdf", id: 7, version: 5 }]),
  );
  expect(await downloads().findByText(/^PDF bản 5: đang chờ đến lượt/)).toBeInTheDocument();
  expect(button("Tải PDF")).toHaveAttribute("aria-disabled", "true");
  await become(server, "building");
  expect(downloads().getByText(/^PDF bản 5: đang tạo tệp/)).toBeInTheDocument();
  expect(names).toEqual([]);
  expect(downloads().queryByRole("button", { name: "Lưu PDF" })).not.toBeInTheDocument();
  await become(server, "ready");
  expect(downloads().getByText(/^PDF bản 5: đã xong/)).toBeInTheDocument();
  expect(server.files).toEqual([]); // nothing is fetched before it is pressed
  press("Lưu PDF");
  await waitFor(() => expect(names).toEqual(["lesson-7-v5.pdf"]));
  const reads = server.reads;
  await pass(4 * POLL);
  expect(server.reads).toBe(reads); // done: not asked again
});

test("the button pressed stays, with the keyboard on it, until the file is saved", async () => {
  const { server } = await open("lesson");
  const pressed = button("Tải Word");
  pressed.focus();
  fireEvent.click(pressed);
  await become(server, "ready");
  expect(button("Lưu Word")).toBe(pressed);
  expect(pressed).toHaveFocus();
});

test("pressed twice at once it is asked for once, and pressed again when ready it is not built again", async () => {
  const { server, names } = await open("lesson");
  const pdf = button("Tải PDF");
  fireEvent.click(pdf);
  fireEvent.click(pdf); // before the page is drawn again
  await pass(100);
  fireEvent.click(pdf);
  await become(server, "ready");
  press("Lưu PDF");
  await waitFor(() => expect(names).toHaveLength(1));
  await pass(100);
  press("Lưu PDF");
  await waitFor(() => expect(names).toHaveLength(2));
  expect(server.asked).toHaveLength(1);
  expect(server.files).toEqual(["41", "41"]);
});

// --- with and without the answers ----------------------------------------------------------------

test("Đề and Đề kèm đáp án are told apart in the button, the request, the words and the file", async () => {
  const { server, names } = await open("test");
  expect(
    downloads()
      .getAllByRole("button")
      .map((b) => b.textContent),
  ).toEqual([
    "Tải đề (PDF)",
    "Tải đề (Word)",
    "Tải đề kèm đáp án (PDF)",
    "Tải đề kèm đáp án (Word)",
  ]);
  press("Tải đề (PDF)");
  await waitFor(() => expect(server.asked).toEqual([{ kind: "test", format: "pdf", id: 7 }]));
  await become(server, "ready");
  expect(downloads().getByText(/^Đề \(PDF\): đã xong/)).toBeInTheDocument();
  // The other three are not ready with it.
  expect(downloads().getAllByRole("button", { name: /^Lưu/ })).toHaveLength(1);
  press("Tải đề kèm đáp án (PDF)");
  await waitFor(() =>
    expect(server.asked[1]).toEqual({ kind: "test_with_answers", format: "pdf", id: 7 }),
  );
  await pass(POLL);
  expect(await downloads().findByText(/^Đề kèm đáp án \(PDF\): đã xong/)).toBeInTheDocument();
  press("Lưu đề (PDF)");
  await waitFor(() => expect(names).toEqual(["test-7.pdf"]));
  press("Lưu đề kèm đáp án (PDF)");
  await waitFor(() => expect(names).toEqual(["test-7.pdf", "test-7-answers.pdf"]));
  expect(server.files).toEqual(["41", "42"]);
});

test.each([
  ["may not read its answers", [{ ...TEST.items[0], answer: null }]],
  ["has no question to print", []],
])("a test whose reader %s offers no file", async (_, items) => {
  await renderApp("/tests/7", school({ test: { ...TEST, items } }).handler);
  await screen.findByRole("heading", { name: "Kiểm tra phân số", level: 1 });
  expect(screen.queryByRole("region", { name: "Tải về" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Tải/ })).not.toBeInTheDocument();
});

test.each(["/my-lessons/7", "/lessons/7", "/lessons/library/7", "/tests/7"])(
  "a student is offered no file at %s",
  async (path) => {
    const { handler, server } = school({ me: STUDENT, lesson: null, shared: null, test: null });
    await renderApp(path, handler);
    await screen.findByText(
      path === "/my-lessons/7" ? "Phân số là gì?" : /^Không mở được|^Bài giảng này không có/,
      {},
      { timeout: 9000 },
    );
    expect(screen.queryByRole("button", { name: /Tải|Lưu/ })).not.toBeInTheDocument();
    expect(server.asked).toEqual([]);
  },
  12_000,
);

// --- the version on the page ---------------------------------------------------------------------

test("with something typed and not saved nothing is asked for, and the page says why", async () => {
  const { server } = await open("lesson");
  const why = /^Lưu các thay đổi trước khi tải: tệp chỉ có nội dung đã lưu/;
  expect(downloads().queryByText(why)).not.toBeInTheDocument();
  fireEvent.change(await screen.findByLabelText("Tên bài"), { target: { value: "Phân số mới" } });
  expect(downloads().getByText(why)).toBeInTheDocument();
  expect(button("Tải PDF")).toHaveAttribute("aria-disabled", "true");
  press("Tải PDF");
  await pass(100);
  expect(server.asked).toEqual([]);
});

test("the file of an earlier version is not offered once a later one is saved", async () => {
  const { server, names } = await open("lesson");
  press("Tải PDF");
  await become(server, "ready");
  fireEvent.change(await screen.findByLabelText("Tên bài"), { target: { value: "Phân số mới" } });
  fireEvent.click(screen.getByRole("button", { name: "Lưu bài giảng" }));
  expect(await downloads().findByText(/^PDF: bài đã đổi sau khi bấm tải/)).toBeInTheDocument();
  expect(downloads().queryByText(/bản 5/)).not.toBeInTheDocument();
  press("Tải PDF");
  await waitFor(() =>
    expect(server.asked[1]).toEqual({ kind: "lesson", format: "pdf", id: 7, version: 6 }),
  );
  await pass(POLL);
  press("Lưu PDF");
  await waitFor(() => expect(names).toEqual(["lesson-7-v6.pdf"]));
});

test("a test saved elsewhere while its file is built: the file is not offered as the one on the page", async () => {
  const { server } = await open("test");
  press("Tải đề (PDF)");
  await become(server, "building");
  server.test = { ...TEST, version: 4 };
  await become(server, "ready");
  expect(downloads().getByText(/^Đề \(PDF\): bài đã đổi sau khi bấm tải/)).toBeInTheDocument();
  expect(downloads().queryByRole("button", { name: /^Lưu/ })).not.toBeInTheDocument();
  press("Tải đề (PDF)");
  await waitFor(() => expect(server.asked).toHaveLength(2));
});

test("a ready file is not offered before the page is known to be up to date", async () => {
  const { server, handler } = school();
  let down = false;
  await renderApp("/tests/7", (r) =>
    down && new URL(r.url).pathname === "/api/online-tests/tests/7/" ? { status: 502 } : handler(r),
  );
  await screen.findByRole("region", { name: "Tải về" });
  press("Tải đề (PDF)");
  await pass(100);
  down = true;
  await become(server, "ready");
  expect(downloads().queryByRole("button", { name: /^Lưu/ })).not.toBeInTheDocument();
  down = false;
  await pass(4 * POLL);
  expect(button("Lưu đề (PDF)")).toBeInTheDocument();
});

test("a build of the test that began before the press says so, and a new one can be asked for", async () => {
  const { server } = await open("test", { now: { status: "building", error: "" } });
  server.post = (nth) =>
    nth === 1
      ? { status: 200, body: server.export(41, { asked_at: "2027-03-01T03:20:00Z" }) }
      : undefined;
  server.read = () => ({
    status: 200,
    body: server.export(server.asked.length + 40, { asked_at: "2027-03-01T03:20:00Z" }),
  });
  press("Tải đề (PDF)");
  await downloads().findByText(/^Đề \(PDF\): đang tạo tệp/);
  await become(server, "ready");
  expect(downloads().getByText(/được yêu cầu từ trước, lúc 10:20/)).toBeInTheDocument();
  expect(button("Lưu đề (PDF)")).toBeInTheDocument();
  press("Tạo tệp mới: đề (PDF)");
  await waitFor(() => expect(server.asked).toHaveLength(2));
  await waitFor(() => expect(button("Lưu đề (PDF)")).toHaveFocus());
  expect(downloads().queryByText(/được yêu cầu từ trước/)).not.toBeInTheDocument();
});

test("a colleague's lesson: the version shared, which the page does not number", async () => {
  const { server, names, calls } = await open("library", { lesson: null });
  expect(calls.some((r) => new URL(r.url).pathname === "/api/lessons/7/")).toBe(false);
  press("Tải Word");
  await waitFor(() => expect(server.asked).toEqual([{ kind: "lesson", format: "docx", id: 7 }]));
  await become(server, "ready");
  expect(downloads().getByText(/^Word: đã xong/)).toBeInTheDocument();
  expect(screen.getByRole("main")).not.toHaveTextContent(/bản \d/);
  press("Lưu Word");
  await waitFor(() => expect(names).toEqual(["lesson-7-v3.docx"]));
});

test("who also reads the later versions is given the shared one on the page, not the latest", async () => {
  const { server } = await open("library"); // version 3 is shared, 5 is the latest
  press("Tải PDF");
  await waitFor(() =>
    expect(server.asked).toEqual([{ kind: "lesson", format: "pdf", id: 7, version: 3 }]),
  );
});

test("a lesson no longer shared at the press is not taken for its latest version", async () => {
  const { server } = await open("library", { lesson: { ...LESSON, shared_version: null } });
  press("Tải PDF");
  expect(await downloads().findByRole("alert")).toHaveTextContent(
    "PDF: bài này không còn, hoặc bạn không còn quyền xem. Tải lại trang để xem.",
  );
  expect(server.asked).toEqual([]);
});

test("another version shared while the file is built: the file is not offered as the one read", async () => {
  const { server } = await open("library", { lesson: null });
  press("Tải PDF");
  await waitFor(() => expect(server.asked).toHaveLength(1));
  server.shared = { ...SHARED, shared_at: "2027-03-01T03:30:01Z", content: said("Bản sau") };
  server.read = () => ({ status: 404 }); // a colleague is given only what is shared now
  await pass(POLL + 100);
  expect(downloads().getByText(/^PDF: bài đã đổi sau khi bấm tải/)).toBeInTheDocument();
  expect(downloads().queryByRole("button", { name: /^Lưu/ })).not.toBeInTheDocument();
  expect(downloads().queryByRole("alert")).not.toBeInTheDocument();
});

test("another version shared once the file is ready: the saving says that the lesson has changed", async () => {
  const { server, names } = await open("library", { lesson: null });
  press("Tải PDF");
  await become(server, "ready");
  server.shared = { ...SHARED, shared_at: "2027-03-01T03:30:01Z", content: said("Bản sau") };
  server.file = () => ({ status: 404 });
  press("Lưu PDF");
  expect(await downloads().findByText(/^PDF: bài đã đổi sau khi bấm tải/)).toBeInTheDocument();
  expect(downloads().queryByRole("alert")).not.toBeInTheDocument();
  expect(names).toEqual([]);
  expect(button("Tải PDF")).not.toHaveAttribute("aria-disabled");
});

test("a build that began before the press, and a test changed after it: the file is not offered", async () => {
  const { server } = await beganEarlier();
  server.test = { ...TEST, version: 4 };
  await become(server, "ready");
  expect(downloads().getByText(/^Đề \(PDF\): bài đã đổi sau khi bấm tải/)).toBeInTheDocument();
  expect(downloads().queryByRole("button", { name: /^Lưu|^Tạo/ })).not.toBeInTheDocument();
});

test("a build asked for again after the test changed is still the one of the first press", async () => {
  const { server, queryClient } = await open("test");
  press("Tải đề (PDF)");
  await become(server, "building");
  server.test = { ...TEST, version: 4 };
  await act(() => queryClient.refetchQueries());
  await pass(100);
  expect(
    downloads().getByText(/bài đã đổi.*Đợi tệp của bản trước xong rồi bấm tải lại/),
  ).toBeInTheDocument();
  await pass(15 * MINUTE);
  server.post = () => ({ status: 200, body: server.export(41) });
  press("Tải đề (PDF)");
  await waitFor(() => expect(server.asked).toHaveLength(2));
  await become(server, "ready");
  expect(downloads().getByText(/^Đề \(PDF\): bài đã đổi sau khi bấm tải/)).toBeInTheDocument();
  expect(downloads().queryByRole("button", { name: /^Lưu/ })).not.toBeInTheDocument();
}, 20_000);

test("a build that was only waiting its turn reads the test as it is: nothing about an earlier press", async () => {
  const { server } = await open("test");
  server.post = () => ({ status: 200, body: server.export(41) });
  press("Tải đề (PDF)");
  await become(server, "ready");
  expect(downloads().getByText(/^Đề \(PDF\): đã xong\. Bấm/)).toBeInTheDocument();
  expect(downloads().queryByRole("button", { name: /^Tạo/ })).not.toBeInTheDocument();
});

test("a build of a lesson that began before the press is of the version asked for: no word of it", async () => {
  const { server } = await open("lesson");
  server.now = { status: "building", error: "", letters: "" };
  server.post = () => ({ status: 200, body: server.export(41) });
  press("Tải PDF");
  await downloads().findByText(/^PDF bản 5: đang tạo tệp/);
  await become(server, "ready");
  expect(downloads().getByText(/^PDF bản 5: đã xong\. Bấm/)).toBeInTheDocument();
  expect(downloads().queryByRole("button", { name: /^Tạo/ })).not.toBeInTheDocument();
});

test("a finished file is saved also while something typed is not", async () => {
  const { server, names } = await open("lesson");
  press("Tải PDF");
  await become(server, "ready");
  fireEvent.change(await screen.findByLabelText("Tên bài"), { target: { value: "Phân số mới" } });
  expect(button("Lưu PDF")).not.toHaveAttribute("aria-disabled");
  press("Lưu PDF");
  await waitFor(() => expect(names).toEqual(["lesson-7-v5.pdf"]));
});

test("a build of an earlier version that failed says that the lesson has changed", async () => {
  const { server } = await open("lesson");
  press("Tải PDF");
  await become(server, "building");
  fireEvent.change(await screen.findByLabelText("Tên bài"), { target: { value: "Phân số mới" } });
  fireEvent.click(screen.getByRole("button", { name: "Lưu bài giảng" }));
  await become(server, "failed", { error: "too_large" });
  expect(
    downloads().getByText("PDF: bài đã đổi sau khi bấm tải. Bấm tải để tạo tệp mới."),
  ).toBeInTheDocument();
  expect(downloads().queryByRole("alert")).not.toBeInTheDocument();
});

test("a new file that is refused leaves the ready one on offer", async () => {
  const { server, names } = await beganEarlier();
  await become(server, "ready");
  server.post = () => ({ status: 409, body: { status: ["too_many_exports"] } });
  press("Tạo tệp mới: đề (PDF)");
  expect(await downloads().findByRole("alert")).toHaveTextContent(
    "Đề (PDF): bạn đang có ba tệp chưa tạo xong. Đợi một tệp xong rồi bấm lại.",
  );
  expect(downloads().getByText(/được yêu cầu từ trước, lúc 10:20/)).toBeInTheDocument();
  press("Lưu đề (PDF)");
  await waitFor(() => expect(names).toEqual(["test-7.pdf"]));
  expect(server.files).toEqual(["41"]);
});

test("no new file is asked for while the ready one is being saved", async () => {
  const { server, names } = await beganEarlier();
  await become(server, "ready");
  let give!: () => void;
  server.file = () => new Promise((resolve) => (give = () => resolve(undefined)));
  press("Lưu đề (PDF)");
  await waitFor(() => expect(server.files).toHaveLength(1));
  expect(button("Tạo tệp mới: đề (PDF)")).toHaveAttribute("aria-disabled", "true");
  press("Tạo tệp mới: đề (PDF)");
  await pass(100);
  expect(server.asked).toHaveLength(1);
  give();
  await waitFor(() => expect(names).toEqual(["test-7.pdf"]));
  await waitFor(() => expect(button("Tạo tệp mới: đề (PDF)")).not.toHaveAttribute("aria-disabled"));
});

// --- waiting ---------------------------------------------------------------------------------------

test("a build that takes minutes, or that no worker takes, says so and what to do", async () => {
  const { server } = await open("lesson");
  press("Tải PDF");
  await pass(MINUTE);
  expect(downloads().queryByText(/lâu hơn thường lệ/)).not.toBeInTheDocument();
  await pass(1.5 * MINUTE);
  expect(downloads().getByText(/lâu hơn thường lệ.*báo quản trị trường/)).toBeInTheDocument();
  expect(button("Tải PDF")).toHaveAttribute("aria-disabled", "true");
  await pass(13 * MINUTE);
  expect(downloads().getByText(/sau 15 phút vẫn chưa xong/)).toBeInTheDocument();
  expect(button("Tải PDF")).not.toHaveAttribute("aria-disabled");
  server.post = () => ({ status: 200, body: server.export(41) });
  press("Tải PDF");
  await waitFor(() => expect(server.asked).toHaveLength(2));
  await become(server, "ready");
  expect(button("Lưu PDF")).toBeInTheDocument();
}, 20_000);

test("in a hidden tab and on another page nothing is asked; coming back takes the file up again", async () => {
  const { server, history } = await open("lesson");
  press("Tải PDF");
  await pass(POLL);
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  act(() => void document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
  await pass(1000);
  const hidden = server.reads;
  await pass(4 * POLL);
  expect(server.reads).toBe(hidden);
  visibility.mockReturnValue("visible");
  act(() => void document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
  await pass(1000);
  expect(server.reads).toBeGreaterThan(hidden);
  act(() => history.push("/lessons/library/7"));
  await screen.findByRole("link", { name: "Bài giảng của tổ" });
  await pass(1000);
  // The page of the version shared has files of its own.
  expect(downloads().queryByText(/PDF/, { selector: "p" })).not.toBeInTheDocument();
  const left = server.reads;
  await pass(4 * POLL);
  expect(server.reads).toBe(left);
  server.now = { status: "ready", error: "" };
  act(() => history.push("/lessons/7"));
  await waitFor(() => expect(button("Lưu PDF")).toBeInTheDocument());
  expect(server.asked).toHaveLength(1);
});

test("a state that cannot be read is said, asked for again and never taken for ready", async () => {
  const { server } = await open("lesson");
  press("Tải PDF");
  await pass(100);
  server.now = { status: "ready", error: "" };
  server.read = () => ({ status: 502 });
  await pass(6 * POLL);
  expect(downloads().getByRole("alert")).toHaveTextContent(
    "PDF bản 5: chưa đọc được tệp đã xong chưa. Kiểm tra mạng; trang tự thử lại.",
  );
  expect(downloads().queryByRole("button", { name: "Lưu PDF" })).not.toBeInTheDocument();
  server.read = () => undefined;
  await pass(4 * POLL);
  expect(button("Lưu PDF")).toBeInTheDocument();
  expect(downloads().queryByRole("alert")).not.toBeInTheDocument();
});

test("a state that was never read: said without a break, and after 15 minutes it can be asked for again", async () => {
  const { server } = await open("lesson", { read: () => ({ status: 502 }) });
  press("Tải PDF");
  expect(
    await downloads().findByText(/chưa đọc được tệp đã xong chưa/, {}, { timeout: 9000 }),
  ).toBeInTheDocument();
  const reads = server.reads;
  for (let i = 0; i < 40; i++) {
    await pass(500);
    expect(downloads().getByRole("alert")).toHaveTextContent(/chưa đọc được tệp đã xong chưa/);
  }
  expect(server.reads).toBeGreaterThan(reads + 4); // read again meanwhile, more than once
  expect(button("Tải PDF")).toHaveAttribute("aria-disabled", "true");
  await pass(15 * MINUTE);
  expect(downloads().getByText(/sau 15 phút vẫn chưa xong/)).toBeInTheDocument();
  expect(button("Tải PDF")).not.toHaveAttribute("aria-disabled");
}, 20_000);

test("a request refused while the page was left is said on coming back", async () => {
  let refuse!: (reply: Reply) => void;
  const { server, history } = await open("test", {
    post: () => new Promise<Reply>((resolve) => (refuse = resolve)),
  });
  press("Tải đề (PDF)");
  await waitFor(() => expect(server.asked).toHaveLength(1));
  await leave(history);
  refuse({ status: 409, body: { status: ["too_many_exports"] } });
  await comeBack(history, "test");
  expect(downloads().getByRole("alert")).toHaveTextContent(
    /^Đề \(PDF\): bạn đang có ba tệp chưa tạo xong/,
  );
});

test("a lost answer is said and nothing is sent by itself; pressed again, the build under way is used", async () => {
  const { server } = await open("lesson", {
    post: (nth: number) => (nth === 1 ? { status: 502 } : undefined),
  });
  press("Tải PDF");
  expect(await downloads().findByRole("alert")).toHaveTextContent(
    /^PDF: chưa rõ máy chủ đã nhận yêu cầu chưa\. Kiểm tra mạng rồi bấm lại/,
  );
  await pass(MINUTE);
  expect(server.asked).toHaveLength(1);
  server.post = () => ({ status: 200, body: server.export(41) });
  press("Tải PDF");
  await become(server, "ready");
  expect(downloads().queryByRole("alert")).not.toBeInTheDocument();
  press("Lưu PDF");
  await waitFor(() => expect(server.files).toEqual(["41"]));
});

// --- what fails -------------------------------------------------------------------------------------

test("a server without Word: the button goes, its place says so, on every page", async () => {
  const { server, history } = await open("test", {
    post: () => ({ status: 409, body: { status: ["no_word_export"] } }),
  });
  button("Tải đề (Word)").focus();
  press("Tải đề (Word)");
  expect(
    await downloads().findByText("Hệ thống chưa tạo được tệp Word. Tải PDF để thay thế."),
  ).toBeInTheDocument();
  expect(downloads().queryByRole("button", { name: /Word/ })).not.toBeInTheDocument();
  expect(button("Tải đề (PDF)")).toHaveFocus();
  act(() => history.push("/lessons/7"));
  await waitFor(() => expect(button("Tải PDF")).toBeInTheDocument());
  expect(downloads().queryByRole("button", { name: /Word/ })).not.toBeInTheDocument();
  expect(downloads().getByText(/^Hệ thống chưa tạo được tệp Word/)).toBeInTheDocument();
  expect(server.asked).toHaveLength(1);
});

test.each([
  [
    409,
    { status: ["too_many_exports"] },
    /^PDF: bạn đang có ba tệp chưa tạo xong\. Đợi một tệp xong rồi bấm lại/,
  ],
  [404, undefined, /^PDF: bài này không còn.*quyền xem\. Tải lại trang/],
  [
    403,
    { detail: "You do not have permission to perform this action." },
    /^PDF: bài này không còn.*quyền xem\. Tải lại trang/,
  ],
  [403, { detail: "CSRF Failed" }, /^PDF: chưa rõ máy chủ đã nhận yêu cầu chưa/],
])("a refusal says what to do next (%i, %j)", async (status, body, words) => {
  await open("lesson", { post: () => ({ status, body }) });
  press("Tải PDF");
  expect(await downloads().findByRole("alert")).toHaveTextContent(words);
  expect(button("Tải PDF")).not.toHaveAttribute("aria-disabled");
});

test.each([
  ["source_not_found", /không còn quyền xem\. Tải lại trang/],
  ["too_long", /mất quá nhiều thời gian.*Cần bớt/],
  ["too_large", /quá dài hoặc có quá nhiều hình.*Cần bớt hình hoặc tách/],
  ["unavailable", /Báo quản trị trường/],
  ["interrupted", /bị dừng giữa chừng\. Bấm tải lại/],
  ["failed", /Bấm tải lại; nếu vẫn lỗi, báo quản trị trường/],
  ["a_later_code", /Bấm tải lại; nếu vẫn lỗi, báo quản trị trường/],
  ["letters_not_printed", /không in được các chữ: 漢, 字\. Cần thay các chữ đó trong bài/],
])(
  "a build that ended with %s says what to do next and can be asked for again",
  async (error, words) => {
    const { server } = await open("lesson");
    press("Tải PDF");
    await become(server, "failed", {
      error,
      ...(error === "letters_not_printed" && { letters: "漢字" }),
    });
    expect(downloads().getByRole("alert")).toHaveTextContent(words);
    expect(downloads().queryByRole("button", { name: "Lưu PDF" })).not.toBeInTheDocument();
    press("Tải PDF");
    await waitFor(() => expect(server.asked).toHaveLength(2));
  },
);

test.each([
  [404, undefined, /tệp không còn/],
  [409, { status: ["key_corrected"] }, /đáp án vừa được sửa/],
])(
  "a file refused at the saving (%i) is offered no more, and a new one can be asked for",
  async (status, body, words) => {
    const { server, names } = await open("test");
    press("Tải đề kèm đáp án (PDF)");
    await become(server, "ready");
    server.file = () => ({ status, body });
    press("Lưu đề kèm đáp án (PDF)");
    const alert = await downloads().findByRole("alert");
    expect(alert).toHaveTextContent(words);
    expect(alert).toHaveTextContent(/Bấm tải để tạo tệp mới/);
    expect(names).toEqual([]);
    press("Tải đề kèm đáp án (PDF)");
    await waitFor(() => expect(server.asked).toHaveLength(2));
    await waitFor(() => expect(downloads().queryByRole("alert")).not.toBeInTheDocument());
  },
);

test("a file refused stays refused when the page is opened again", async () => {
  const { server, history } = await open("test");
  press("Tải đề kèm đáp án (PDF)");
  await become(server, "ready");
  server.file = () => ({ status: 409, body: { status: ["key_corrected"] } });
  press("Lưu đề kèm đáp án (PDF)");
  await downloads().findByRole("alert");
  await leave(history);
  await pass(6 * MINUTE); // longer than what no page shows is kept
  await comeBack(history, "test");
  expect(downloads().getByRole("alert")).toHaveTextContent(
    /^Đề kèm đáp án \(PDF\): đáp án vừa được sửa/,
  );
  expect(downloads().queryByRole("button", { name: /^Lưu/ })).not.toBeInTheDocument();
});

test("an export that is gone is said also when the lesson cannot be read again", async () => {
  const { server, handler } = school({ read: () => ({ status: 404 }) });
  let down = false;
  await renderApp("/lessons/7", (r) =>
    down && new URL(r.url).pathname === "/api/lessons/7/" ? { status: 502 } : handler(r),
  );
  await screen.findByRole("region", { name: "Tải về" });
  down = true;
  press("Tải PDF");
  await pass(3 * POLL);
  expect(downloads().getByRole("alert")).toHaveTextContent(/^PDF: tệp không còn/);
  expect(server.reads).toBe(1);
});

test("an export that is gone while it is followed is said, and following it ends", async () => {
  const { server } = await open("lesson", { read: () => ({ status: 404 }) });
  press("Tải PDF");
  expect(await downloads().findByRole("alert")).toHaveTextContent(/tệp không còn/);
  const reads = server.reads;
  await pass(4 * POLL);
  expect(server.reads).toBe(reads);
  expect(button("Tải PDF")).not.toHaveAttribute("aria-disabled");
});

test("a saving that fails for the network keeps the file on offer", async () => {
  const { server, names } = await open("lesson");
  press("Tải PDF");
  await become(server, "ready");
  goOffline();
  press("Lưu PDF");
  expect(await downloads().findByRole("alert")).toHaveTextContent(/^Không kết nối được máy chủ/);
  expect(button("Lưu PDF")).toBeInTheDocument();
  expect(names).toEqual([]);
});

test("a file that comes once the page is left is not saved: someone else may be at the screen", async () => {
  let give!: () => void;
  const { server, names, history } = await open("lesson");
  press("Tải PDF");
  await become(server, "ready");
  const answer = globalThis.fetch;
  const held = new Promise<void>((resolve) => (give = resolve));
  vi.stubGlobal("fetch", async (input: RequestInfo, init?: RequestInit) => {
    if (input instanceof Request && input.url.endsWith("/file/")) await held;
    return answer(input, init);
  });
  press("Lưu PDF");
  await pass(100);
  act(() => history.push("/lessons/library/7"));
  await screen.findByRole("link", { name: "Bài giảng của tổ" });
  give();
  await pass(1000);
  expect(server.files).toEqual(["41"]);
  expect(names).toEqual([]);
});

test("letters that do not print are named one by one, one that shows nothing in words", async () => {
  const { server } = await open("lesson");
  press("Tải PDF");
  await become(server, "failed", {
    error: "letters_not_printed",
    letters: "漢\u{7}😀\u{200b}",
  });
  expect(downloads().getByRole("alert")).toHaveTextContent(
    "PDF: không in được các chữ: 漢, một ký tự ẩn, 😀. Cần thay các chữ đó trong bài rồi tải lại, hoặc thử tải Word.",
  );
  press("Tải Word");
  await pass(POLL);
  // The Word file has no other way out, and neither has a PDF where there is no Word.
  expect(downloads().getByText(/^Word: không in được/)).not.toHaveTextContent(/thử tải Word/);
  server.post = () => ({ status: 409, body: { status: ["no_word_export"] } });
  press("Tải Word");
  await waitFor(() =>
    expect(downloads().queryByRole("button", { name: "Tải Word" })).not.toBeInTheDocument(),
  );
  expect(downloads().getByRole("alert")).not.toHaveTextContent(/thử tải Word/);
});

test("offline while a build is followed: the page says so and goes on when the network is back", async () => {
  const { server } = await open("lesson");
  press("Tải PDF");
  await become(server, "building");
  const answer = globalThis.fetch;
  goOffline();
  await pass(POLL + 100);
  expect(downloads().getByRole("alert")).toHaveTextContent(
    "PDF bản 5: chưa đọc được tệp đã xong chưa. Kiểm tra mạng; trang tự thử lại.",
  );
  vi.stubGlobal("fetch", answer);
  act(() => onlineManager.setOnline(true));
  await become(server, "ready");
  expect(button("Lưu PDF")).toBeInTheDocument();
  expect(downloads().queryByRole("alert")).not.toBeInTheDocument();
});
