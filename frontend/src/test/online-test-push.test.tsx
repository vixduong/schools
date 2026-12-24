import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import {
  button,
  cannotClose,
  gradingApi,
  klass,
  later,
  press,
  released,
  type Sent,
} from "./grading-fixtures";
import { type Reply, renderApp } from "./render-app";

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

const PUSH = "/api/online-tests/tests/7/classes/1/push/";
const line = (student: number, student_name: string, over: Record<string, unknown> = {}) => ({
  student,
  student_name,
  result: 8 as number | null,
  entry: null as number | null,
  value: null as number | null,
  carried: false,
  outcome: "write",
  ...over,
});
const LINES = [
  line(11, "Nguyễn An"),
  line(12, "Trần Bình", { result: 7.5, entry: 40, value: 6, outcome: "differs" }),
  line(13, "Lê Chi", { result: 9, value: 5, carried: true, outcome: "differs" }),
  line(14, "Phạm Dung", { result: 6, entry: 41, outcome: "differs" }),
  line(15, "Vũ Em", { entry: 42, value: 8, outcome: "same" }),
  line(16, "Hồ Giang", { result: null, outcome: "no_result" }),
  line(17, "Đỗ Hà", { outcome: "not_in_class" }),
];
const BOOK = {
  id: 30,
  status: "draft",
  semester_locked: false,
  can_enter: true,
  assessment: "scored",
  columns: [
    { id: 8, kind: "regular", index: 1 },
    { id: 9, kind: "regular", index: 2 },
    { id: 10, kind: "mid_term", index: 1 },
  ],
};
type Lines = ReturnType<typeof line>[];

const open = async ({
  lines = LINES,
  book = {} as Partial<typeof BOOK>,
  gradebook = 30 as number | null,
  test = {} as Record<string, unknown>,
  pushes = [] as NonNullable<ReturnType<typeof klass>["grading"]>["pushes"],
  reply = (() => undefined) as (sent: Sent) => Reply | Promise<Reply> | undefined,
} = {}) => {
  const sheet = { lines };
  const preview = (query: string) => ({
    gradebook: 30,
    column: Number(new URLSearchParams(query).get("column") ?? 9),
    kind: "regular",
    index: 2,
    students: sheet.lines,
  });
  const server = gradingApi({
    test,
    classes: [klass(1, "7A", { release: released(), pushes }), klass(2, "7B")],
    reply: (request) => {
      const answer = reply(request);
      if (answer) return answer;
      if (request.path === "/api/setup/gradebooks/mine/")
        return {
          status: 200,
          body: [
            {
              subject: 5,
              subject_name: "Hóa học",
              school_class: 1,
              class_name: "7A",
              terms: [
                { term: 2, term_name: "Học kỳ 1", gradebook, status: "draft", returned: false },
              ],
            },
          ],
        };
      if (request.path === "/api/setup/gradebooks/30/")
        return { status: 200, body: { ...BOOK, ...book } };
      if (request.path === PUSH) return { status: 200, body: preview(request.query) };
    },
  });
  const app = await renderApp("/tests/7/results", server.handler);
  await press("Đưa vào sổ điểm lớp 7A");
  return { ...server, ...app, become: (next: Lines) => (sheet.lines = next) };
};
const choose = async (column: string) => {
  const select = (await screen.findByLabelText("Cột điểm")) as HTMLSelectElement;
  fireEvent.change(select, { target: { value: column } });
};
/** Once the preview is there: before it nothing can be sent. */
const push = async () => {
  await waitFor(() => expect(button("Ghi vào TX2")).toBeEnabled());
  await press("Ghi vào TX2");
};
const row = (name: string) => screen.getByRole("row", { name: new RegExp(name) });
const tick = (name: string) =>
  within(row(name)).getByRole("checkbox", { name: new RegExp(`^Thay điểm của ${name}`) });

test("the preview says of each student what will happen, and replaces no one unasked", async () => {
  const { sent } = await open();
  const options = await screen.findByLabelText("Cột điểm");
  expect(
    within(options)
      .getAllByRole("option")
      .map((o) => o.textContent),
  ).toEqual(["Chọn cột", "TX1", "TX2"]);
  await choose("9");
  await screen.findByRole("row", { name: /Nguyễn An/ });
  expect(row("Nguyễn An")).toHaveTextContent("Ghi mới");
  expect(row("Trần Bình")).toHaveTextContent("6,0");
  expect(row("Lê Chi")).toHaveTextContent("5,0 (từ trường cũ)");
  expect(row("Phạm Dung")).toHaveTextContent("Đã xóa trong sổ");
  expect(row("Vũ Em")).toHaveTextContent("Đã giống");
  expect(row("Hồ Giang")).toHaveTextContent("Chưa có kết quả");
  expect(row("Đỗ Hà")).toHaveTextContent("Không còn trong lớp");
  for (const box of screen.getAllByRole("checkbox")) expect(box).not.toBeChecked();
  expect(screen.getAllByRole("checkbox")).toHaveLength(3); // one a student, none for all
  tick("Lê Chi").click();
  await push();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({
    path: PUSH,
    body: {
      gradebook: 30,
      column: 9,
      replace: [13],
      expected: LINES.map(({ student, entry, result }) => ({ student, entry, result })),
    },
  });
});

test("a tick counts only for the figures it was put on", async () => {
  const { become, queryClient, sent } = await open();
  await choose("9");
  await screen.findByRole("row", { name: /Trần Bình/ });
  tick("Trần Bình").click();
  tick("Lê Chi").click();
  await waitFor(() => expect(tick("Trần Bình")).toBeChecked());
  become(LINES.map((l) => (l.student === 12 ? { ...l, entry: 50, value: 9.5 } : l)));
  await act(() => queryClient.invalidateQueries());
  await waitFor(() => expect(row("Trần Bình")).toHaveTextContent("9,5"));
  expect(tick("Trần Bình")).not.toBeChecked();
  expect(tick("Lê Chi")).toBeChecked();
  await push();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]!.body.replace).toEqual([13]);
});

test("a tick put on in one column is not on in another that holds the same figures", async () => {
  const { sent } = await open();
  await choose("8");
  await screen.findByRole("row", { name: /Lê Chi/ });
  tick("Lê Chi").click(); // a result of the previous School: it has no entry of its own
  await waitFor(() => expect(tick("Lê Chi")).toBeChecked());
  await choose("9");
  await screen.findByRole("row", { name: /Lê Chi/ });
  expect(tick("Lê Chi")).not.toBeChecked();
  await push();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]!.body.replace).toEqual([]);
});

const CONFLICT = {
  status: 400,
  body: {
    cells: [
      {
        column: 9,
        student: 11,
        code: "conflict",
        current: {
          entry: 60,
          value: 4,
          result: null,
          by_name: "Cô Lan",
          at: "2026-12-24T05:00:00Z",
        },
      },
    ],
  },
};

test("after a conflict the new figures are shown before anything can be sent again", async () => {
  const slow = later();
  let refused = false;
  const { sent, become } = await open({
    reply: ({ method, path }) => {
      if (method === "POST") {
        refused = true;
        return CONFLICT;
      }
      return path === PUSH && refused ? slow.reply : undefined;
    },
  });
  await choose("9");
  await push();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Chưa ghi gì: sổ điểm hoặc kết quả vừa đổi",
  );
  expect(screen.queryByRole("button", { name: "Ghi vào TX2" })).toBeDisabled();
  expect(screen.queryByRole("row", { name: /Nguyễn An/ })).not.toBeInTheDocument();
  expect(sent).toHaveLength(1);
  const next = LINES.map((l) =>
    l.student === 11 ? { ...l, entry: 60, value: 4, outcome: "differs" } : l,
  );
  become(next);
  slow.answer({
    status: 200,
    body: { gradebook: 30, column: 9, kind: "regular", index: 2, students: next },
  });
  await waitFor(() => expect(row("Nguyễn An")).toHaveTextContent("4,0"));
  expect(row("Nguyễn An")).toHaveTextContent("Vừa đổi");
  expect(tick("Nguyễn An")).not.toBeChecked();
  expect(button("Ghi vào TX2")).toBeEnabled();
});

test("when the new figures cannot be read nothing can be sent", async () => {
  let refused = false;
  const { sent } = await open({
    reply: ({ method, path }) => {
      if (method === "POST") {
        refused = true;
        return { status: 502 };
      }
      return path === PUSH && refused ? { status: 502 } : undefined;
    },
  });
  await choose("9");
  await push();
  expect(
    await screen.findByText(/^Không tải được bảng xem trước/, {}, { timeout: 9000 }),
  ).toBeInTheDocument();
  expect(button("Ghi vào TX2")).toBeDisabled();
  expect(sent).toHaveLength(1);
}, 12000);

test("while the scores are sent the dialog does not close; then the class says what was kept", async () => {
  const slow = later();
  const { sent, become } = await open({
    reply: ({ method }) => (method === "POST" ? slow.reply : undefined),
  });
  await choose("9");
  await screen.findByRole("row", { name: /Lê Chi/ });
  tick("Lê Chi").click();
  await push();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(button("Ghi vào TX2")).toBeDisabled();
  expect(screen.getByLabelText("Cột điểm")).toBeDisabled();
  cannotClose();
  const after = LINES.map((l) =>
    [11, 13].includes(l.student)
      ? { ...l, entry: 70, value: l.result, carried: false, outcome: "same" }
      : l,
  );
  become(after);
  slow.answer({
    status: 200,
    body: { gradebook: 30, column: 9, kind: "regular", index: 2, students: after },
  });
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.getByText(/^Đã ghi vào TX2/).closest('[role="status"]')).toHaveTextContent(
    "Giữ điểm đang có trong sổ của: Trần Bình, Phạm Dung.",
  );
});

test.each([
  [{ gradebook: null }, "Lớp chưa mở sổ điểm môn Hóa học của Học kỳ 1"],
  [{ book: { status: "submitted" } }, "Sổ điểm đã nộp hoặc đã khóa"],
  [{ book: { semester_locked: true } }, "Sổ điểm đã nộp hoặc đã khóa"],
  [{ book: { assessment: "comment_only" } }, "Môn này đánh giá bằng nhận xét"],
])("a gradebook that takes no scores is said: %o", async (options, words) => {
  await open(options);
  expect(await screen.findByText(new RegExp(words))).toBeInTheDocument();
  expect(screen.queryByLabelText("Cột điểm")).not.toBeInTheDocument();
  expect(button("Ghi vào sổ")).toBeDisabled();
});

test("a book submitted meanwhile refuses in words", async () => {
  await open({
    reply: ({ method }) =>
      method === "POST" ? { status: 400, body: { gradebook: ["not_draft"] } } : undefined,
  });
  await choose("9");
  await push();
  expect(await screen.findByRole("alert")).toHaveTextContent("Sổ điểm đã nộp hoặc đã khóa");
});

test("a mid-term test goes into its one column, a pushed one into the column it is in", async () => {
  await open({ test: { kind: "mid_term" } });
  await waitFor(() => expect(screen.getByLabelText("Cột điểm")).toHaveValue("10"));
  cleanup();
  await open({
    pushes: [
      {
        column: 8,
        kind: "regular",
        index: 1,
        at: "2026-12-24T06:00:00Z",
        by_name: "Cô Lan",
        changed: [],
      },
    ],
  });
  await waitFor(() => expect(screen.getByLabelText("Cột điểm")).toHaveValue("8"));
  await choose("9");
  expect(await screen.findByText(/^Bài này đã được đưa vào TX1/)).toBeInTheDocument();
});

test("only released results can be pushed", async () => {
  await renderApp("/tests/7/results", gradingApi().handler);
  await screen.findByRole("button", { name: "Trả bài lớp 7A" });
  expect(screen.queryByRole("button", { name: /^Đưa vào sổ điểm/ })).not.toBeInTheDocument();
});
