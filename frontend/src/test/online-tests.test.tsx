import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import "@/components/content/content-editor"; // loaded here, not inside the first test's wait
import { countDrafts, countTestDrafts, unsavedText } from "@/lib/drafts";
import { ME, type Reply, renderApp, stallReads } from "./render-app";

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const said = (text: string) => ({
  v: 1,
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const item = (version: number, question: number, text: string, points = "1.00") => ({
  question_version: version,
  newest_version: version,
  question,
  number: 1,
  points,
  kind: "single_choice",
  chapter: "Axit",
  difficulty: "know",
  content: said(text),
  options: [
    { id: "a", content: said("Muối của " + text) },
    { id: "b", content: said("Giấm của " + text) },
  ],
  answer: { option: "b" },
  solution: said("Lời giải của " + text),
});
const CAN = {
  edit: true,
  edit_classes: true,
  submit: false,
  take_back: false,
  review: false,
  publish: true,
  withdraw: false,
  close: false,
  copy: true,
};
const NONE = Object.fromEntries(Object.keys(CAN).map((k) => [k, false]));
const WINDOW = {
  school_class: 1,
  school_class_name: "8A",
  opens_at: "2026-12-28T07:00:00.123000+07:00",
  closes_at: "2026-12-28T08:00:00+07:00",
};
const TEST = {
  id: 7,
  title: "Kiểm tra axit",
  subject: 5,
  subject_name: "Hóa học",
  grade_number: 8,
  term: 2,
  term_name: "Học kỳ 1",
  kind: "regular",
  status: "draft",
  author: 3,
  author_name: "Cô Lan",
  created_at: "2026-12-20T02:00:00Z",
  classes: [WINDOW],
  instructions: said("Làm bài nghiêm túc"),
  minutes: 45,
  attempts: 1,
  shuffle_questions: false,
  shuffle_options: false,
  version: 3,
  items: [item(101, 11, "Câu một"), item(102, 12, "Câu hai", "0.50")],
  steps: [] as unknown[],
  can: CAN,
};
type Test = typeof TEST;

const TEACHER = {
  ...ME,
  role_assignments: [{ role: "subject_teacher" }],
  capabilities: [
    { action: "question.author", scopes: [{ kind: "s", access: "write", subjects: [5] }] },
    { action: "question.view", scopes: [{ kind: "s", access: "read", subjects: [5] }] },
    { action: "tests.author", scopes: [{ kind: "s", access: "write" }] },
  ],
};
const HEAD = {
  ...ME,
  role_assignments: [{ role: "subject_group_leader" }],
  capabilities: [
    { action: "question.view", scopes: [{ kind: "s", access: "read", subjects: [5] }] },
    { action: "tests.author", scopes: [{ kind: "s", access: "read" }] },
    { action: "tests.approve_periodic", scopes: [{ kind: "s", access: "write" }] },
  ],
};
const terms = [{ term: 2, term_name: "Học kỳ 1", gradebook: null, status: null, returned: false }];
const pair = (school_class: number, class_name: string, subject = 5) => ({
  subject,
  subject_name: "Hóa học",
  school_class,
  class_name,
  terms,
});
const BANK = {
  id: 13,
  version: 103,
  number: 1,
  subject: 5,
  subject_name: "Hóa học",
  grade_number: 8,
  author: 3,
  author_name: "Cô Lan",
  kind: "written",
  chapter: "Axit",
  difficulty: "know",
  content: said("Câu trong ngân hàng"),
  options: [],
  archived: false,
  made_at: "2026-12-20T02:00:00Z",
};

type Sent = { method: string; path: string; body: Record<string, unknown> };

/** The API with one test; `reply` answers a write, else it is saved with the next version. */
function api({
  me = TEACHER as unknown,
  test: given = TEST as Partial<Test> & Record<string, unknown>,
  attempts = [] as unknown[],
  list = undefined as unknown[] | undefined,
  reply = (() => undefined) as (sent: Sent) => Reply | Promise<Reply> | undefined,
} = {}) {
  let current = { ...TEST, ...given } as Test & Record<string, unknown>;
  const sent: Sent[] = [];
  return {
    sent,
    become: (next: Partial<Test>) => {
      current = { ...current, ...next };
    },
    handler: async (r: Request): Promise<Reply | undefined> => {
      const { pathname, searchParams } = new URL(r.url);
      if (pathname === "/api/auth/me/") return { status: 200, body: me };
      if (pathname === "/api/setup/gradebooks/mine/")
        return { status: 200, body: [pair(1, "8A"), pair(2, "8B"), pair(3, "8C", 6)] };
      if (pathname === "/api/online-tests/subjects/")
        return { status: 200, body: [{ id: 5, name: "Hóa học", can_author: true }] };
      if (pathname === "/api/online-tests/chapters/")
        return { status: 200, body: { chapters: [] } };
      if (r.method !== "GET" && pathname.startsWith("/api/online-tests/")) {
        const text = await r.clone().text();
        const request = { method: r.method, path: pathname, body: text ? JSON.parse(text) : {} };
        sent.push(request);
        const answer = reply(request);
        if (answer) return answer;
        if (pathname === "/api/online-tests/questions/")
          return {
            status: 201,
            body: {
              ...BANK,
              ...request.body,
              id: 14,
              version: 104,
              answer: {},
              solution: null,
              latest: 1,
              can: { edit: true, copy: true },
            },
          };
        current = { ...current, version: current.version + 1 };
        return { status: 200, body: current };
      }
      if (pathname === "/api/online-tests/tests/to-approve/")
        return { status: 200, body: list ?? [] };
      if (pathname === "/api/online-tests/tests/") {
        const status = searchParams.get("status");
        const results = (list ?? [current]).filter((t) => !status || (t as Test).status === status);
        return { status: 200, body: { next: null, previous: null, results } };
      }
      if (pathname === "/api/online-tests/tests/7/") return { status: 200, body: current };
      if (pathname === "/api/online-tests/tests/7/attempts/")
        return { status: 200, body: attempts };
      if (pathname === "/api/online-tests/questions/")
        return {
          status: 200,
          body: {
            next: null,
            previous: null,
            results: [BANK, { ...BANK, id: 11, version: 111, content: said("Câu một đã có") }],
          },
        };
      if (pathname === "/api/online-tests/questions/12/")
        return {
          status: 200,
          body: {
            ...BANK,
            id: 12,
            version: 202,
            content: said("Câu hai bản mới"),
            answer: {},
            solution: null,
            latest: 2,
            can: { edit: true, copy: true },
          },
        };
    },
  };
}

const open = async (options: Parameters<typeof api>[0] = {}) => {
  const server = api(options);
  const app = await renderApp("/tests/7", server.handler);
  await screen.findByRole("heading", { name: "Kiểm tra axit", level: 1 });
  return { ...server, ...app };
};
const press = async (name: string | RegExp) =>
  fireEvent.click(await screen.findByRole("button", { name }));
const enter = async (label: string, value: string) =>
  fireEvent.change(await screen.findByLabelText(label), { target: { value } });
const button = (name: string) => screen.getByRole("button", { name });
const never = () => new Promise<Reply>(() => {});
/** The dialog stays: no close button, and Escape does nothing. */
const cannotClose = () => {
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).queryByRole("button", { name: "Close" })).not.toBeInTheDocument();
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(screen.getByRole("dialog")).toBeInTheDocument();
};
type Box = HTMLElement & { editor: Editor };
const instructions = () =>
  screen.findByRole("textbox", { name: "Lời dặn học sinh" }) as Promise<Box>;
const write = async (html: string) => {
  const box = await instructions();
  act(() => void box.editor.commands.setContent(html, { emitUpdate: true }));
};
const itemTexts = () =>
  screen.getAllByRole("listitem", { name: /^Câu \d+$/ }).map((li) => li.textContent);

test("the list is in the menu, says each test's state and filters by it", async () => {
  const other = { ...TEST, id: 8, title: "Bài đã ra", status: "published" };
  const { handler } = api({ list: [TEST, other] });
  const { calls, history } = await renderApp("/tests?status=nonsense", handler);
  expect(await screen.findByRole("link", { name: "Kiểm tra axit" })).toHaveAttribute(
    "href",
    "/tests/7",
  );
  expect(screen.getByRole("link", { name: "Bài kiểm tra" })).toBeInTheDocument();
  const row = screen.getByRole("link", { name: "Bài đã ra" }).closest("li") as HTMLElement;
  expect(row).toHaveTextContent("Đã phát hành");
  expect(row).toHaveTextContent("Hóa học · khối 8 · Thường xuyên · Học kỳ 1");
  expect(row).toHaveTextContent("8A");
  await enter("Trạng thái", "published");
  await waitFor(() => expect(history.location.search).toContain("status=published"));
  await waitFor(() =>
    expect(screen.queryByRole("link", { name: "Kiểm tra axit" })).not.toBeInTheDocument(),
  );
  expect(calls.some((r) => r.url.endsWith("/tests/?status=published"))).toBe(true);
});

test("an empty list and a list that cannot be read are told apart", async () => {
  await renderApp("/tests", api({ list: [] }).handler);
  expect(await screen.findByText("Chưa có bài kiểm tra nào.")).toBeInTheDocument();
  cleanup();
  const { handler } = api();
  await renderApp("/tests", (r) =>
    new URL(r.url).pathname === "/api/online-tests/tests/" ? { status: 403 } : handler(r),
  );
  expect(
    await screen.findByText(/^Không tải được bài kiểm tra/, {}, { timeout: 9000 }),
  ).toBeInTheDocument();
  expect(screen.queryByText("Chưa có bài kiểm tra nào.")).not.toBeInTheDocument();
}, 12000);

test("a new periodic test is sent with one attempt and opens", async () => {
  const { handler, sent } = api({ reply: () => ({ status: 201, body: TEST }) });
  const { history } = await renderApp("/tests", handler);
  await press("Soạn bài mới");
  await screen.findByRole("option", { name: "Học kỳ 1" });
  await enter("Tên bài", "  Giữa kỳ Hóa 8  ");
  await enter("Khối", "8");
  await enter("Học kỳ", "2");
  await enter("Loại bài", "mid_term");
  await enter("Thời gian làm bài (phút)", "60");
  expect(screen.queryByLabelText("Số lần làm")).not.toBeInTheDocument();
  await press("Tạo bài");
  await waitFor(() => expect(history.location.pathname).toBe("/tests/7"));
  expect(sent).toEqual([
    {
      method: "POST",
      path: "/api/online-tests/tests/",
      body: {
        title: "Giữa kỳ Hóa 8",
        subject: 5,
        grade_number: 8,
        term: 2,
        kind: "mid_term",
        minutes: 60,
        attempts: 1,
        shuffle_questions: false,
        shuffle_options: false,
      },
    },
  ]);
});

test("questions move by buttons, points take a comma and the total follows", async () => {
  const { sent } = await open();
  expect(screen.getByText("Tổng điểm: 1,5")).toBeInTheDocument();
  expect(button("Lưu danh sách câu")).toBeDisabled();
  await enter("Điểm câu 2", "0,25");
  expect(screen.getByText("Tổng điểm: 1,25")).toBeInTheDocument();
  await press("Đưa câu 2 lên");
  expect(itemTexts()[0]).toContain("Câu hai");
  // At the top it goes no further, and the keyboard stays on the question.
  expect(button("Đưa câu 1 lên")).toBeDisabled();
  await waitFor(() => expect(button("Đưa câu 1 xuống")).toHaveFocus());
  await press("Lưu danh sách câu");
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toEqual({
    method: "PUT",
    path: "/api/online-tests/tests/7/items/",
    body: {
      expected: 3,
      items: [
        { question_version: 102, points: "0.25" },
        { question_version: 101, points: "1" },
      ],
    },
  });
});

test("after one part is saved the other is saved over the new version", async () => {
  const { sent } = await open();
  await enter("Tên bài", "Tên mới");
  await enter("Điểm câu 1", "2");
  await press("Lưu thông tin");
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ method: "PATCH", body: { expected: 3, title: "Tên mới" } });
  await waitFor(() => expect(button("Lưu danh sách câu")).toBeEnabled());
  expect(screen.queryByText(/vừa được lưu ở nơi khác/)).not.toBeInTheDocument();
  await press("Lưu danh sách câu");
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[1]?.body).toMatchObject({ expected: 4 });
});

test("a save from elsewhere keeps what was typed and asks which to keep", async () => {
  const { sent, become, queryClient } = await open();
  await enter("Điểm câu 1", "2");
  become({ version: 9 });
  await act(() => queryClient.invalidateQueries());
  expect(await screen.findByText(/vừa được lưu ở nơi khác/)).toBeInTheDocument();
  expect(button("Lưu danh sách câu")).toBeDisabled();
  await press("Giữ của tôi, danh sách câu");
  await press("Lưu danh sách câu");
  await waitFor(() => expect(sent[0]?.body).toMatchObject({ expected: 9 }));
});

test("one's own saving does not take a part typed over somebody else's", async () => {
  const { sent, become, queryClient } = await open();
  await enter("Tên bài", "Tên mới");
  await enter("Điểm câu 1", "2");
  become({ version: 9 });
  await act(() => queryClient.invalidateQueries());
  await press("Giữ của tôi, thông tin");
  await press("Lưu thông tin");
  await waitFor(() => expect(sent[0]?.body).toMatchObject({ expected: 9 }));
  await waitFor(() => expect(screen.getByLabelText("Tên bài")).toBeEnabled());
  // The questions were typed over version 3, which was never saved over here.
  expect(screen.getByText(/vừa được lưu ở nơi khác/)).toBeInTheDocument();
  expect(button("Lưu danh sách câu")).toBeDisabled();
});

test.each([
  ["Nộp duyệt", "submit", { ...CAN, submit: true }, "draft"],
  ["Lấy lại để sửa", "take-back", { ...NONE, take_back: true }, "submitted"],
] as const)("%s is sent at once", async (ask, path, can, status) => {
  const { sent } = await open({ test: { status, can: can as typeof CAN } });
  await press(ask);
  await waitFor(() =>
    expect(sent).toEqual([
      { method: "POST", path: `/api/online-tests/tests/7/${path}/`, body: {} },
    ]),
  );
});

test("a copy opens as the new test", async () => {
  const { history } = await open({ reply: () => ({ status: 201, body: { ...TEST, id: 9 } }) });
  await press("Sao chép");
  await waitFor(() => expect(history.location.pathname).toBe("/tests/9"));
});

test("untouched times go back exactly as received, a typed one is School time", async () => {
  vi.stubEnv("TZ", "America/New_York");
  const { sent } = await open();
  expect(screen.getByLabelText("Mở lúc, lớp 8A")).toHaveValue("2026-12-28T07:00");
  expect(button("Lưu lớp và giờ")).toBeDisabled();
  await enter("Đóng lúc, lớp 8A", "2026-12-28T09:30");
  // Typed back to what it was: nothing to save.
  await enter("Đóng lúc, lớp 8A", "2026-12-28T08:00");
  expect(button("Lưu lớp và giờ")).toBeDisabled();
  await enter("Đóng lúc, lớp 8A", "2026-12-28T09:30");
  await enter("Thêm lớp", "2");
  expect(screen.queryByRole("option", { name: "8C" })).not.toBeInTheDocument();
  await enter("Mở lúc, lớp 8B", "2026-12-29T13:00");
  await enter("Đóng lúc, lớp 8B", "2026-12-29T14:00");
  await press("Lưu lớp và giờ");
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.body).toEqual({
    expected: 3,
    classes: [
      { school_class: 1, opens_at: WINDOW.opens_at, closes_at: "2026-12-28T09:30:00+07:00" },
      {
        school_class: 2,
        opens_at: "2026-12-29T13:00:00+07:00",
        closes_at: "2026-12-29T14:00:00+07:00",
      },
    ],
  });
});

test("a published test allows only a later end", async () => {
  await open({
    test: { status: "published", can: { ...NONE, edit_classes: true, copy: true } as typeof CAN },
  });
  expect(screen.getByLabelText("Mở lúc, lớp 8A")).toBeDisabled();
  expect(screen.getByLabelText("Đóng lúc, lớp 8A")).toBeEnabled();
  expect(screen.queryByLabelText("Thêm lớp")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Bỏ lớp/ })).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Tên bài")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Điểm câu 1")).not.toBeInTheDocument();
  expect(screen.getByText("Lời giải của Câu một")).toBeInTheDocument();
});

test("an approved test says that saving fields or questions loses the approval", async () => {
  await open({ test: { status: "approved", kind: "mid_term" } });
  expect(screen.getAllByText(/sẽ bỏ phê duyệt/)).toHaveLength(2);
  const classes = screen.getByRole("region", { name: "Các lớp" });
  expect(classes).not.toHaveTextContent("sẽ bỏ phê duyệt");
});

test.each([
  ["Duyệt", "Duyệt bài", "approve", { ...NONE, review: true }, "submitted", HEAD],
  ["Phát hành", "Phát hành ngay", "publish", CAN, "draft", TEACHER],
] as const)(
  "%s sends the version that was on screen when it was asked",
  async (ask, confirm, path, can, status, me) => {
    const { sent, become, queryClient } = await open({
      me,
      test: { status, can: can as typeof CAN },
    });
    await press(ask);
    become({ version: 9 });
    await act(() => queryClient.invalidateQueries());
    await press(confirm);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      method: "POST",
      path: `/api/online-tests/tests/7/${path}/`,
      body: { expected: 3 },
    });
  },
);

test("publishing says what it does, and is refused in words", async () => {
  await open({
    reply: () => ({ status: 400, body: { constraint: ["onlinetest_window_over"] } }),
  });
  await press("Phát hành");
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent("Học sinh của lớp 8A sẽ thấy bài");
  await press("Phát hành ngay");
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Có lớp đã hết giờ làm");
});

test("submitting and publishing wait for unsaved edits and an offered draft", async () => {
  const { history } = await open({
    test: { kind: "mid_term", can: { ...CAN, submit: true } },
  });
  expect(button("Nộp duyệt")).toBeEnabled();
  expect(button("Phát hành")).toBeEnabled();
  await enter("Tên bài", "Tên chưa lưu");
  expect(button("Nộp duyệt")).toBeDisabled();
  expect(button("Phát hành")).toBeDisabled();
  expect(screen.getByText("Lưu các thay đổi trước khi nộp hoặc phát hành.")).toBeInTheDocument();
  expect(countTestDrafts(ME.account.id)).toEqual({ parts: 1, tests: 1 });
  expect(countDrafts(ME.account.id)).toBe(1);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  act(() => history.push("/tests"));
  await screen.findByRole("heading", { name: "Bài kiểm tra", level: 1 });
  act(() => history.push("/tests/7"));
  await screen.findByRole("button", { name: "Khôi phục" });
  expect(button("Nộp duyệt")).toBeDisabled();
  await press("Khôi phục");
  expect(screen.getByLabelText("Tên bài")).toHaveValue("Tên chưa lưu");
});

test("seen as a student the test shows no answers", async () => {
  await open();
  await press("Xem như học sinh");
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent("Làm bài nghiêm túc");
  expect(dialog).toHaveTextContent("Giấm của Câu một");
  expect(dialog).not.toHaveTextContent("Đáp án");
  expect(dialog).not.toHaveTextContent("Lời giải");
});

test("a newer version of a question is offered and taken on demand", async () => {
  const items = [TEST.items[0]!, { ...TEST.items[1]!, newest_version: 202 }];
  const { sent } = await open({ test: { items } });
  expect(screen.getByText("Có bản mới của câu này")).toBeInTheDocument();
  await press("Dùng bản mới, câu 2");
  expect(await screen.findByText("Câu hai bản mới")).toBeInTheDocument();
  await press("Lưu danh sách câu");
  await waitFor(() =>
    expect(sent[0]?.body.items).toEqual([
      { question_version: 101, points: "1" },
      { question_version: 202, points: "0.5" },
    ]),
  );
});

test("questions are picked from the bank of the test's subject and Grade", async () => {
  const { calls } = await open();
  await press("Chọn từ ngân hàng");
  const bank = screen.getByRole("region", { name: "Chọn câu từ ngân hàng" });
  expect(await within(bank).findByText("Câu trong ngân hàng")).toBeInTheDocument();
  expect(calls.some((r) => r.url.endsWith("/questions/?subject=5&grade=8"))).toBe(true);
  expect(within(bank).queryByLabelText("Môn")).not.toBeInTheDocument();
  // Question 11 is in the test, in an earlier version.
  expect(within(bank).getByRole("button", { name: /Câu một đã có/ })).toBeDisabled();
  fireEvent.click(within(bank).getByRole("button", { name: /Câu trong ngân hàng/ }));
  expect(itemTexts()).toHaveLength(3);
  expect(within(bank).getByRole("button", { name: /Câu trong ngân hàng/ })).toBeDisabled();
});

test("a question written from the test keeps its subject and Grade and joins the list", async () => {
  const { sent, history } = await open();
  await press("Viết câu mới");
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).queryByLabelText("Môn")).not.toBeInTheDocument();
  expect(within(dialog).queryByLabelText("Khối")).not.toBeInTheDocument();
  fireEvent.change(within(dialog).getByLabelText("Dạng"), { target: { value: "written" } });
  const editor = (await within(dialog).findByRole("textbox", {
    name: "Nội dung",
  })) as HTMLElement & {
    editor: Editor;
  };
  act(() => void editor.editor.commands.setContent("<p>Câu viết mới</p>", { emitUpdate: true }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Lưu câu hỏi" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(sent[0]?.body).toMatchObject({ subject: 5, grade_number: 8, kind: "written" });
  expect(history.location.pathname).toBe("/tests/7");
  expect(itemTexts()).toHaveLength(3);
  expect(button("Lưu danh sách câu")).toBeEnabled();
});

test("a failed save is said at once and holds the form until the test is read again", async () => {
  await open({ reply: () => ({ status: 500 }) });
  await enter("Tên bài", "Tên mới");
  const release = stallReads();
  await press("Lưu thông tin");
  expect(await screen.findByRole("alert")).toHaveTextContent(/^Không kết nối được máy chủ/);
  expect(screen.getByLabelText("Tên bài")).toBeDisabled();
  expect(button("Lưu thông tin")).toBeDisabled();
  act(() => release());
  await waitFor(() => expect(button("Lưu thông tin")).toBeEnabled());
  expect(screen.getByLabelText("Tên bài")).toHaveValue("Tên mới");
});

test.each([
  ["Trả lại", "Cần sửa gì", "Gửi trả lại", "return", "comment", "review", HEAD],
  ["Rút bài", "Lý do rút bài", "Rút bài kiểm tra", "withdraw", "reason", "withdraw", TEACHER],
] as const)("%s needs its words", async (ask, label, confirm, path, key, can, me) => {
  const { sent } = await open({
    me,
    test: {
      status: can === "review" ? "submitted" : "published",
      can: { ...NONE, [can]: true } as typeof CAN,
    },
  });
  await press(ask);
  await press(confirm);
  expect(screen.getByLabelText(label)).toHaveAttribute("aria-invalid", "true");
  expect(sent).toHaveLength(0);
  await enter(label, " Thiếu câu vận dụng ");
  await press(confirm);
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toEqual({
    method: "POST",
    path: `/api/online-tests/tests/7/${path}/`,
    body: { [key]: "Thiếu câu vận dụng" },
  });
});

test("the home of an approver holds the tests that wait", async () => {
  const waiting = { ...TEST, status: "submitted", kind: "mid_term" };
  await renderApp("/", api({ me: HEAD, list: [waiting] }).handler);
  const link = await screen.findByRole("link", { name: "Xem bài Kiểm tra axit" });
  expect(link).toHaveAttribute("href", "/tests/7");
  expect(link.closest("article")).toHaveTextContent("Bài chờ duyệt");
});

test("the sign-out question counts unsaved tests as tests", () => {
  expect(unsavedText(0, 0, 0, 0, 2)).toBe("2 bài kiểm tra");
});

test("the picker closes where scrolling answers with a promise, as in Chrome", async () => {
  Element.prototype.scrollIntoView = () => Promise.resolve();
  try {
    await open();
    await press("Chọn từ ngân hàng");
    await press("Đóng ngân hàng");
    expect(screen.queryByRole("region", { name: "Chọn câu từ ngân hàng" })).not.toBeInTheDocument();
    expect(button("Chọn từ ngân hàng")).toBeInTheDocument();
  } finally {
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  }
});

test("a year being typed stays in the field and is sent as School time", async () => {
  const { sent } = await open();
  // What Chrome gives after the first digit of the year.
  await enter("Đóng lúc, lớp 8A", "0002-12-28T09:00");
  expect(screen.getByLabelText("Đóng lúc, lớp 8A")).toHaveValue("0002-12-28T09:00");
  await enter("Đóng lúc, lớp 8A", "2027-01-02T09:00");
  await press("Lưu lớp và giờ");
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.body.classes).toEqual([
    { school_class: 1, opens_at: WINDOW.opens_at, closes_at: "2027-01-02T09:00:00+07:00" },
  ]);
});

test.each([
  ["Phát hành", "Phát hành ngay", { ...CAN }, "draft", TEACHER],
  ["Duyệt", "Duyệt bài", { ...NONE, review: true }, "submitted", HEAD],
  ["Rút bài", "Rút bài kiểm tra", { ...NONE, withdraw: true }, "published", TEACHER],
] as const)("%s cannot be closed while it goes through", async (ask, confirm, can, status, me) => {
  await open({ me, test: { status, can: can as typeof CAN }, reply: never });
  await press(ask);
  const words = screen.queryByLabelText("Lý do rút bài");
  if (words) fireEvent.change(words, { target: { value: "Sai đề" } });
  await press(confirm);
  await waitFor(() => expect(button("Huỷ")).toBeDisabled());
  cannotClose();
});

test("a teacher with no question bank is offered no tests", async () => {
  const primary = { ...TEACHER, capabilities: [TEACHER.capabilities[2]] };
  await renderApp("/tests", api({ me: primary, list: [] }).handler);
  expect(await screen.findByText("Chưa có bài kiểm tra nào.")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Bài kiểm tra" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Soạn bài mới" })).not.toBeInTheDocument();
});

test("after refused points the keyboard is on them, with saving off until the test is read", async () => {
  await open({ reply: () => ({ status: 400, body: { items: [{ points: ["no"] }, {}] } }) });
  await enter("Điểm câu 1", "200");
  const release = stallReads();
  await press("Lưu danh sách câu");
  await waitFor(() => expect(screen.getByLabelText("Điểm câu 1")).toHaveFocus());
  // jsdom focuses a field of a disabled fieldset; a browser does not.
  expect(screen.getByLabelText("Điểm câu 1")).toBeEnabled();
  expect(button("Lưu danh sách câu")).toBeDisabled();
  act(() => release());
  await waitFor(() => expect(button("Lưu danh sách câu")).toBeEnabled());
});

test("the new question cannot be closed while it saves", async () => {
  await open({ reply: never });
  await press("Viết câu mới");
  const dialog = screen.getByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("Dạng"), { target: { value: "written" } });
  const editor = (await within(dialog).findByRole("textbox", { name: "Nội dung" })) as Box;
  act(() => void editor.editor.commands.setContent("<p>Câu viết mới</p>", { emitUpdate: true }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Lưu câu hỏi" }));
  await within(dialog).findByText("Đang lưu…");
  cannotClose();
});

test("one saving holds the other parts", async () => {
  await open({ reply: never });
  await enter("Tên bài", "Tên mới");
  await enter("Điểm câu 1", "2");
  await press("Lưu thông tin");
  await waitFor(() => expect(screen.getByLabelText("Điểm câu 1")).toBeDisabled());
  expect(button("Lưu danh sách câu")).toBeDisabled();
  expect(screen.getByLabelText("Đóng lúc, lớp 8A")).toBeDisabled();
});

const fillNewTest = async () => {
  await press("Soạn bài mới");
  await screen.findByRole("option", { name: "Học kỳ 1" });
  await enter("Tên bài", "Bài mới");
  await enter("Khối", "8");
  await enter("Học kỳ", "2");
};

test("the new test cannot be closed while it is made", async () => {
  await renderApp("/tests", api({ reply: never }).handler);
  await fillNewTest();
  await press("Tạo bài");
  await waitFor(() => expect(button("Huỷ")).toBeDisabled());
  cannotClose();
});

test("after a lost answer the new test is held until the list is read again", async () => {
  await renderApp("/tests", api({ reply: () => ({ status: 500 }) }).handler);
  await fillNewTest();
  const release = stallReads();
  await press("Tạo bài");
  expect(await screen.findByRole("alert")).toHaveTextContent(/^Không kết nối được máy chủ/);
  expect(screen.getByLabelText("Tên bài")).toBeDisabled();
  expect(button("Tạo bài")).toBeDisabled();
  act(() => release());
  await waitFor(() => expect(button("Tạo bài")).toBeEnabled());
});

test("the new test says when the subjects or the terms cannot be read", async () => {
  const { handler } = api();
  await renderApp("/tests", (r) =>
    /gradebooks\/mine|online-tests\/subjects/.test(r.url) ? { status: 403 } : handler(r),
  );
  await press("Soạn bài mới");
  const dialog = screen.getByRole("dialog");
  const wait = { timeout: 9000 };
  expect(
    await within(dialog).findByText("Không tải được các môn bạn dạy. Tải lại trang.", {}, wait),
  ).toBeInTheDocument();
  expect(
    await within(dialog).findByText("Không tải được học kỳ. Tải lại trang.", {}, wait),
  ).toBeInTheDocument();
}, 12000);

test("approving says what would need approving again", async () => {
  await open({
    me: HEAD,
    test: { status: "submitted", can: { ...NONE, review: true } as typeof CAN },
  });
  await press("Duyệt");
  expect(screen.getByRole("dialog")).toHaveTextContent(
    "Sửa thông tin hoặc câu hỏi thì phải duyệt lại; lớp và giờ thì không.",
  );
});

test("an earlier end on a published test is refused with which way it moves", async () => {
  await open({
    test: { status: "published", can: { ...NONE, edit_classes: true } as typeof CAN },
    reply: () => ({ status: 400, body: { constraint: ["onlinetest_frozen"] } }),
  });
  await enter("Đóng lúc, lớp 8A", "2026-12-28T07:50");
  await press("Lưu lớp và giờ");
  expect(await screen.findByRole("alert")).toHaveTextContent("chỉ dời được giờ đóng muộn hơn");
});

test("a copy of last year's test says to change and save its term first", async () => {
  await open({ test: { term: 9, term_name: "Học kỳ 1 năm trước", classes: [] } });
  expect(
    await screen.findByText(/Đổi Học kỳ ở phần Thông tin rồi lưu trước khi thêm lớp/),
  ).toBeInTheDocument();
});

test("the preview shows the fields as on the screen, and no points that are no number", async () => {
  await open();
  await enter("Tên bài", "Tên mới");
  await enter("Thời gian làm bài (phút)", "30");
  await enter("Điểm câu 1", "x");
  await press("Xem như học sinh");
  const dialog = screen.getByRole("dialog", { name: "Tên mới" });
  expect(dialog).toHaveTextContent("30 phút");
  expect(dialog).not.toHaveTextContent("NaN");
  expect(dialog).toHaveTextContent("Câu 2 · 0,5 điểm");
});

test("edits of a part that closed do not hold the page", async () => {
  const { become, queryClient, history } = await open();
  await enter("Tên bài", "Tên mới");
  become({ status: "published", can: { ...NONE, edit_classes: true } as typeof CAN });
  await act(() => queryClient.invalidateQueries());
  await waitFor(() => expect(screen.queryByLabelText("Tên bài")).not.toBeInTheDocument());
  const asked = vi.spyOn(window, "confirm").mockReturnValue(false);
  act(() => history.push("/tests"));
  await screen.findByRole("heading", { name: "Bài kiểm tra", level: 1 });
  expect(asked).not.toHaveBeenCalled();
});

test("the instructions are written, seen as a student and saved with the fields", async () => {
  const { sent } = await open();
  const box = await instructions();
  expect(box).toHaveTextContent("Làm bài nghiêm túc");
  const fields = screen.getByRole("region", { name: "Thông tin" });
  // The server takes no image in them.
  expect(within(fields).queryByRole("button", { name: "Hình ảnh" })).not.toBeInTheDocument();
  await write("<p>Mang máy tính</p>");
  await press("Xem như học sinh");
  expect(screen.getByRole("dialog")).toHaveTextContent("Mang máy tính");
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await press("Lưu thông tin");
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.body).toMatchObject({ expected: 3, instructions: said("Mang máy tính") });
  await waitFor(async () => expect(await instructions()).toHaveTextContent("Làm bài nghiêm túc"));
  await write("");
  await press("Lưu thông tin");
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[1]?.body).toMatchObject({ instructions: null });
});

test("instructions nobody touched are not sent, and typed back they are no edit", async () => {
  const { sent } = await open();
  await write("<p>Khác</p>");
  expect(button("Lưu thông tin")).toBeEnabled();
  await write("<p>Làm bài nghiêm túc</p>");
  expect(button("Lưu thông tin")).toBeDisabled();
  await enter("Tên bài", "Tên mới");
  await press("Lưu thông tin");
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.body).not.toHaveProperty("instructions");
});

test("a restored draft shows its instructions", async () => {
  const { history } = await open();
  await write("<p>Mang máy tính</p>");
  vi.spyOn(window, "confirm").mockReturnValue(true);
  act(() => history.push("/tests"));
  await screen.findByRole("heading", { name: "Bài kiểm tra", level: 1 });
  act(() => history.push("/tests/7"));
  await press("Khôi phục");
  await waitFor(async () => expect(await instructions()).toHaveTextContent("Mang máy tính"));
});

test("refused instructions are said by them, with the keyboard there", async () => {
  await open({
    reply: () => ({ status: 400, body: { instructions: ["image_not_allowed"] } }),
  });
  await write("<p>Mang máy tính</p>");
  await press("Lưu thông tin");
  expect(await screen.findByText(/Lời dặn không thêm được hình/)).toBeInTheDocument();
  await waitFor(async () => expect(await instructions()).toHaveFocus());
});

const sat = (student: number, student_name: string, state: string, attempts_used = 1) => ({
  student,
  student_name,
  state,
  attempts_used,
  submitted_at: state === "submitted" ? "2026-12-28T07:40:00+07:00" : null,
});
const PUBLISHED = { status: "published", can: { ...NONE, close: true } as typeof CAN };
const OTHER_CLASS = { ...WINDOW, school_class: 2, school_class_name: "8B" };

test("a published test says per class who has sat it, and a draft asks nothing", async () => {
  const { calls } = await open({
    test: { ...PUBLISHED, attempts: 2 },
    attempts: [
      {
        ...WINDOW,
        students: [
          sat(1, "An", "submitted", 2),
          sat(2, "Bình", "running"),
          sat(3, "Chi", "not_started", 0),
        ],
      },
      { ...OTHER_CLASS, students: [] },
    ],
  });
  const part = await screen.findByRole("region", { name: "Học sinh làm bài" });
  const table = await within(part).findByRole("table", { name: "Lớp 8A" });
  expect(within(table).getByRole("row", { name: /An/ })).toHaveTextContent(
    /Đã nộp.*2 lần.*0?7:40 28\/12\/26/,
  );
  expect(within(table).getByRole("row", { name: /Bình/ })).toHaveTextContent("Đang làm");
  expect(within(table).getByRole("row", { name: /Chi/ })).toHaveTextContent("Chưa làm");
  expect(part).toHaveTextContent("1 đã nộp · 1 đang làm · 1 chưa làm");
  expect(part).toHaveTextContent("Lớp chưa có học sinh nào.");
  expect(calls.some((r) => r.url.endsWith("/tests/7/attempts/"))).toBe(true);
  cleanup();
  const draft = await open();
  expect(screen.queryByRole("region", { name: "Học sinh làm bài" })).not.toBeInTheDocument();
  expect(draft.calls.some((r) => r.url.endsWith("/attempts/"))).toBe(false);
});

test("who has sat it that cannot be read says so", async () => {
  const { handler } = api({ test: PUBLISHED });
  await renderApp("/tests/7", (r) => (r.url.endsWith("/attempts/") ? { status: 500 } : handler(r)));
  expect(
    await screen.findByText(/^Không tải được danh sách học sinh làm bài/, {}, { timeout: 9000 }),
  ).toBeInTheDocument();
}, 12000);

test("closing a class early asks first, names the class and sends the version read", async () => {
  const { sent, become } = await open({
    test: { ...PUBLISHED, classes: [WINDOW, OTHER_CLASS] },
    reply: () => undefined,
  });
  await press("Đóng sớm lớp 8B");
  expect(screen.getByRole("dialog")).toHaveTextContent("8B");
  expect(sent).toEqual([]);
  become({ version: 9 });
  await press("Đóng bài");
  await waitFor(() =>
    expect(sent).toEqual([
      {
        method: "POST",
        path: "/api/online-tests/tests/7/close/",
        body: { expected: 3, school_class: 2 },
      },
    ]),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});

test("a class that is not open is refused in words; without the right there is no closing", async () => {
  await open({
    test: PUBLISHED,
    reply: () => ({ status: 400, body: { school_class: ["not_open"] } }),
  });
  await press("Đóng sớm lớp 8A");
  await press("Đóng bài");
  expect(await screen.findByRole("alert")).toHaveTextContent("chưa mở hoặc đã đóng rồi");
  cleanup();
  await open({ test: { status: "published", can: NONE as typeof CAN } });
  expect(screen.queryByRole("button", { name: /^Đóng sớm/ })).not.toBeInTheDocument();
});

test("a class cannot be closed over unsaved changes, nor the dialog while it is sent", async () => {
  const can = { ...NONE, close: true, edit_classes: true } as typeof CAN;
  await open({ test: { status: "published", can }, reply: never });
  await enter("Đóng lúc, lớp 8A", "2026-12-28T09:00");
  expect(button("Đóng sớm lớp 8A")).toBeDisabled();
  await enter("Đóng lúc, lớp 8A", "2026-12-28T08:00");
  await press("Đóng sớm lớp 8A");
  await press("Đóng bài");
  await waitFor(() => expect(button("Huỷ")).toBeDisabled());
  cannotClose();
});

test("a published test and who sits it are read again each minute; a failed reading takes nothing away", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  onTestFinished(() => void vi.useRealTimers());
  const minute = () => act(() => vi.advanceTimersByTimeAsync(70_000));
  const attempts = [{ ...WINDOW, students: [sat(1, "An", "running")] }];
  const server = api({ test: PUBLISHED, attempts });
  let refused = 0;
  let broken = false;
  await renderApp("/tests/7", (r) => {
    if (!broken || !r.url.endsWith("/attempts/")) return server.handler(r);
    refused++;
    return { status: 500 };
  });
  expect(await screen.findByRole("row", { name: /An/ })).toHaveTextContent("Đang làm");
  expect(button("Đóng sớm lớp 8A")).toBeInTheDocument();
  attempts[0] = { ...WINDOW, students: [sat(1, "An", "submitted")] };
  server.become({ can: NONE as typeof CAN }); // every window is over
  await minute();
  expect(screen.getByRole("row", { name: /An/ })).toHaveTextContent("Đã nộp");
  expect(screen.queryByRole("button", { name: /^Đóng sớm/ })).not.toBeInTheDocument();
  broken = true;
  await minute();
  expect(refused).toBeGreaterThan(2); // the retries are over
  expect(screen.getByRole("row", { name: /An/ })).toHaveTextContent("Đã nộp");
});
