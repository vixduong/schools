import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { countMarkDrafts } from "@/lib/drafts";
import {
  button,
  cannotClose,
  enter,
  gradingApi,
  klass,
  later,
  mark,
  paper,
  press,
  type Sent,
} from "./grading-fixtures";
import { type Reply, renderApp } from "./render-app";

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const marksOf = (attempt: number) => `/api/online-tests/tests/7/attempts/${attempt}/marks/`;
const open = async (options: Parameters<typeof gradingApi>[0] = {}, search = "&attempt=51") => {
  const server = gradingApi(options);
  const app = await renderApp(`/tests/7/marking?class=1${search}`, server.handler);
  await screen.findByRole("heading", { name: "Chấm bài", level: 1 });
  return { ...server, ...app };
};
const field = (label: string) => screen.findByLabelText(label) as Promise<HTMLInputElement>;
const save = () => press("Lưu điểm");
const saved = () => screen.findByText("Đã lưu");
const chooseMode = async (name: string) =>
  fireEvent.click(await screen.findByRole("radio", { name }));

test("a paper shows each answer beside its key, and its marks are saved", async () => {
  const { sent } = await open();
  const first = await screen.findByRole("listitem", { name: "Câu 1" });
  expect(first).toHaveTextContent("Đáp án đúng");
  expect(first).toHaveTextContent("Bài làm: A. Muối ăn");
  expect(first).toHaveTextContent("Máy chấm: 0/1 điểm");
  expect(screen.getByRole("listitem", { name: "Câu 2" })).toHaveTextContent("Nguyễn An viết câu 2");
  await enter("Điểm câu 2", "1,5");
  await enter("Nhận xét câu 2", " Thiếu ví dụ ");
  await save();
  await saved();
  expect(sent).toEqual([
    {
      method: "PUT",
      path: marksOf(51),
      query: "",
      body: { marks: [{ item: 102, points: "1.5", comment: "Thiếu ví dụ", expected: null }] },
    },
  ]);
  expect(await field("Điểm câu 2")).toHaveValue("1,5");
  expect(await screen.findByText("Cô Lan chấm")).toBeInTheDocument();
});

test("marks typed on two papers go each to its own student, whichever is on the screen", async () => {
  const { sent } = await open();
  await enter("Điểm câu 2", "1");
  await press("Bài sau");
  await screen.findByRole("heading", { name: "Trần Bình" });
  expect(await field("Điểm câu 2")).toHaveValue("");
  await enter("Điểm câu 3", "2");
  await press("Bài trước");
  expect(await field("Điểm câu 2")).toHaveValue("1");
  expect(await field("Điểm câu 3")).toHaveValue("");
  await save();
  await saved();
  expect(sent.map(({ path, body }) => [path, body.marks])).toEqual([
    [marksOf(51), [{ item: 102, points: "1", comment: "", expected: null }]],
    [marksOf(52), [{ item: 103, points: "2", comment: "", expected: null }]],
  ]);
});

test("a paper that is slow to come leaves no field of the one before", async () => {
  const slow = later();
  const { sent } = await open({
    reply: ({ method, path }) =>
      method === "GET" && path.endsWith("/attempts/52/") ? slow.reply : undefined,
  });
  await field("Điểm câu 2");
  await press("Bài sau");
  await screen.findByRole("heading", { name: "Trần Bình" });
  expect(screen.queryByLabelText("Điểm câu 2")).not.toBeInTheDocument();
  expect(screen.queryByText(/Nguyễn An viết/)).not.toBeInTheDocument();
  slow.answer({ status: 200, body: paper(52, 12, "Trần Bình") });
  await enter("Điểm câu 2", "2");
  await save();
  await waitFor(() => expect(sent.map((s) => s.path)).toEqual([marksOf(52)]));
});

test("a slow reply neither takes what was typed meanwhile nor lands on the next paper", async () => {
  const slow = later();
  let held = true;
  const { sent, state, giveMarks } = await open({
    reply: ({ method }) => (method === "PUT" && held ? slow.reply : undefined),
  });
  await enter("Điểm câu 2", "1");
  await save();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(button("Lưu điểm")).toBeDisabled();
  await enter("Điểm câu 2", "1,5"); // over the mark that is on its way
  await press("Bài sau");
  await enter("Điểm câu 2", "0,5");
  held = false;
  giveMarks(state.papers[0]!, sent[0]!.body.marks);
  slow.answer({ status: 200, body: state.papers[0] });
  await waitFor(() => expect(button("Lưu điểm")).toBeEnabled());
  expect(await field("Điểm câu 2")).toHaveValue("0,5");
  await press("Bài trước");
  expect(await field("Điểm câu 2")).toHaveValue("1,5");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  await save();
  await saved();
  expect(
    sent.slice(1).map(({ path, body }) => [path, body.marks[0].points, body.marks[0].expected]),
  ).toEqual([
    [marksOf(51), "1.5", 901], // over one's own mark, not as somebody else's
    [marksOf(52), "0.5", null],
  ]);
});

test("the old mark typed back while another is on its way is kept, and is still to be saved", async () => {
  const slow = later();
  let held = false;
  const { sent, state, giveMarks } = await open({
    reply: ({ method }) => (method === "PUT" && held ? slow.reply : undefined),
  });
  await enter("Điểm câu 2", "2");
  await save();
  await saved();
  held = true;
  await enter("Điểm câu 2", "1");
  await save();
  await waitFor(() => expect(sent).toHaveLength(2));
  await enter("Điểm câu 2", "2");
  held = false;
  giveMarks(state.papers[0]!, sent[1]!.body.marks);
  slow.answer({ status: 200, body: state.papers[0] });
  await waitFor(() => expect(button("Lưu điểm")).toBeEnabled());
  expect(await field("Điểm câu 2")).toHaveValue("2");
  expect(screen.getByText("Chưa lưu 1 điểm")).toBeInTheDocument();
  await save();
  await saved();
  expect(sent[2]!.body.marks).toEqual([{ item: 102, points: "2", comment: "", expected: 902 }]);
});

/** A colleague marks question 2 of Nguyễn An while this page is open. */
const colleague = (server: ReturnType<typeof gradingApi>) =>
  server.giveMarks(
    server.state.papers[0]!,
    [{ item: 102, points: "2", comment: "Đủ ý" }],
    "Thầy Nam",
  );
const refuseOnce = (current: unknown) => {
  let refused = false;
  return ({ method }: Sent): Reply | undefined => {
    if (method !== "PUT" || refused) return undefined;
    refused = true;
    return {
      status: 400,
      body: { marks: [{ item: 102, code: "changed_meanwhile", current }] },
    };
  };
};

test("a colleague's mark is shown and goes only when one's own is chosen", async () => {
  const server = await open({ reply: refuseOnce(mark(901, "2.0000", "Đủ ý", "Thầy Nam")) });
  await enter("Điểm câu 2", "1");
  colleague(server);
  await save();
  expect(await screen.findByText(/^Thầy Nam vừa chấm 2\/2 điểm: “Đủ ý”/)).toBeInTheDocument();
  expect(await field("Điểm câu 2")).toHaveValue("1");
  expect(server.sent).toHaveLength(1);
  await press("Giữ của tôi, câu 2");
  expect(screen.queryByText(/^Thầy Nam vừa chấm/)).not.toBeInTheDocument();
  await save();
  await saved();
  expect(server.sent[1]!.body.marks).toEqual([
    { item: 102, points: "1", comment: "", expected: 901 },
  ]);
});

test("a colleague's mark that comes with a later reading is a conflict too, and can be taken", async () => {
  const server = await open();
  await enter("Điểm câu 2", "1");
  colleague(server);
  await act(() => server.queryClient.invalidateQueries());
  await screen.findByText(/^Thầy Nam vừa chấm/);
  await press("Lấy điểm kia, câu 2");
  expect(await field("Điểm câu 2")).toHaveValue("2");
  expect(await field("Nhận xét câu 2")).toHaveValue("Đủ ý");
  expect(button("Lưu điểm")).toBeDisabled();
  expect(server.sent).toHaveLength(0);
});

test("typing on after a colleague's mark has come does not take it over unasked", async () => {
  const server = await open();
  await enter("Điểm câu 2", "1");
  colleague(server);
  await act(() => server.queryClient.invalidateQueries());
  await screen.findByText(/^Thầy Nam vừa chấm/);
  await enter("Điểm câu 2", "1,5");
  expect(screen.getByText(/^Thầy Nam vừa chấm/)).toBeInTheDocument();
  await save();
  await waitFor(() => expect(server.sent).toHaveLength(1));
  expect(server.sent[0]!.body.marks[0].expected).toBeNull(); // the server refuses it
});

test("of two papers sent together the one that is not saved keeps its mark", async () => {
  const { sent } = await open({
    reply: ({ method, path }) =>
      method === "PUT" && path === marksOf(52) && sent.length < 3 ? { status: 500 } : undefined,
  });
  await enter("Điểm câu 2", "1");
  await press("Bài sau");
  await enter("Điểm câu 2", "0,5");
  await save();
  await screen.findByText(/^Chưa lưu 1 điểm/);
  expect(await field("Điểm câu 2")).toHaveValue("0,5");
  await waitFor(() => expect(button("Lưu điểm")).toBeEnabled());
  await save();
  await saved();
  expect(sent.map(({ path }) => path)).toEqual([marksOf(51), marksOf(52), marksOf(52)]);
});

test("a mark of the app is changed with a reason only", async () => {
  const { sent } = await open({
    reply: ({ method, body }) =>
      method === "PUT" && !body.marks[0].comment
        ? {
            status: 400,
            body: { marks: [{ item: 101, code: "comment_required", current: null }] },
          }
        : undefined,
  });
  await field("Điểm câu 2");
  expect(screen.queryByLabelText("Điểm câu 1")).not.toBeInTheDocument();
  await press("Sửa điểm câu 1");
  await enter("Điểm câu 1", "1");
  await save();
  expect(await screen.findByText("Cần ghi lý do sửa điểm máy chấm.")).toBeInTheDocument();
  await waitFor(() => expect(screen.getByLabelText("Điểm câu 1")).toHaveFocus());
  await enter("Nhận xét câu 1", "Đề in sai");
  await save();
  await saved();
  expect(sent.at(-1)!.body.marks).toEqual([
    { item: 101, points: "1", comment: "Đề in sai", expected: 510 },
  ]);
});

test("points that are no number are not sent, and too many are refused by name", async () => {
  const { sent } = await open({
    reply: ({ method }) =>
      method === "PUT"
        ? { status: 400, body: { marks: [{ item: 103, code: "too_many_points", current: null }] } }
        : undefined,
  });
  await enter("Điểm câu 2", "0,333");
  await save();
  expect(await screen.findByText("Nhập điểm bằng số, tối đa 2 số lẻ.")).toBeInTheDocument();
  expect(sent).toHaveLength(0);
  await enter("Điểm câu 2", "");
  await enter("Điểm câu 3", "9");
  await save();
  expect(await screen.findByText("Điểm quá điểm của câu.")).toBeInTheDocument();
  expect(await field("Điểm câu 3")).toHaveValue("9");
});

test("what a lost reply leaves is kept, and offered when the page is opened again", async () => {
  const options = {
    reply: ({ method }: Sent) => (method === "PUT" ? { status: 502 } : undefined),
  };
  await open(options);
  await enter("Điểm câu 2", "1,5");
  await enter("Nhận xét câu 2", "Khá");
  await save();
  expect(await screen.findByText(/^Không kết nối được máy chủ/)).toBeInTheDocument();
  expect(await field("Điểm câu 2")).toHaveValue("1,5");
  expect(countMarkDrafts(1)).toBe(1);
  cleanup();
  const { sent } = await open();
  await press("Khôi phục");
  expect(await field("Điểm câu 2")).toHaveValue("1,5");
  expect(await field("Nhận xét câu 2")).toHaveValue("Khá");
  await save();
  await saved();
  expect(sent[0]!.body.marks[0]).toMatchObject({ points: "1.5", comment: "Khá" });
  expect(countMarkDrafts(1)).toBe(0);
});

test("leaving and signing out ask while a mark is not saved; the next paper does not", async () => {
  const { history } = await open();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  await enter("Điểm câu 2", "1");
  await press("Bài sau");
  await screen.findByRole("heading", { name: "Trần Bình" });
  expect(confirm).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("link", { name: "Về kết quả" }));
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  expect(history.location.pathname).toBe("/tests/7/marking");
  await press("Đăng xuất");
  expect(confirm.mock.lastCall?.[0]).toContain("Còn 1 điểm chấm bài chưa lưu");
});

test("the paper on the screen stays after its last mark, and names those not saved elsewhere", async () => {
  const { state } = await open({}, "");
  await screen.findByRole("heading", { name: "Nguyễn An" });
  await enter("Điểm câu 2", "1");
  await enter("Điểm câu 3", "1");
  state.classes = [klass(1, "7A"), klass(2, "7B")].map((k) => ({
    ...k,
    students: k.students.map((s) => ({
      ...s,
      grading: s.grading && {
        ...s.grading,
        unmarked: 0,
        attempts: s.grading.attempts.map((a) => ({ ...a, unmarked: a.id === 51 ? 0 : 2 })),
      },
    })),
  }));
  await save();
  await saved();
  await waitFor(() => expect(screen.queryByText(/chờ chấm 2 câu/)).toBeInTheDocument());
  expect(screen.getByRole("heading", { name: "Nguyễn An" })).toBeInTheDocument();
  await enter("Điểm câu 2", "2");
  await press("Bài sau");
  await press("Mở chỗ chưa lưu: Nguyễn An");
  expect(await field("Điểm câu 2")).toHaveValue("2");
});

test("a question is marked across the class by keyboard, each mark to its own paper", async () => {
  const { sent } = await open();
  await chooseMode("Theo câu");
  const first = await field("Điểm của Nguyễn An");
  expect(screen.getAllByText("Nêu tính chất của axit")).toHaveLength(1);
  first.focus();
  fireEvent.change(first, { target: { value: "2" } });
  fireEvent.keyDown(first, { key: "Enter" });
  const second = await field("Điểm của Trần Bình");
  expect(second).toHaveFocus();
  fireEvent.change(second, { target: { value: "0,25" } });
  fireEvent.keyDown(second, { key: "Enter" });
  expect(button("Lưu điểm")).toHaveFocus();
  await save();
  await saved();
  expect(sent.map(({ path, query, body }) => [path, query, body.marks[0].points])).toEqual([
    [marksOf(51), "", "2"],
    [marksOf(52), "", "0.25"],
  ]);
  await press("Câu sau");
  await screen.findByText("Viết phương trình");
  expect(await field("Điểm của Nguyễn An")).toHaveValue("");
});

test("with the names hidden nothing on the page and no reply names a student", async () => {
  const replies: string[] = [];
  const { sent } = await open({}, "");
  await chooseMode("Theo câu");
  await field("Điểm của Nguyễn An");
  const plain = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo) => {
    const response = await plain(input);
    if ((input as Request).url.match(/marks|marking/)) replies.push(await response.clone().text());
    return response;
  });
  fireEvent.click(screen.getByRole("checkbox", { name: "Ẩn tên học sinh" }));
  await enter("Điểm của bài 2", "1");
  await save();
  await saved();
  expect(sent[0]).toMatchObject({ path: marksOf(52), query: "?hide_names=true" });
  await press("Câu sau");
  await screen.findByText("Viết phương trình");
  await enter("Điểm của bài 1", "x");
  await press("Câu trước");
  await screen.findByRole("button", { name: "Mở chỗ chưa lưu: câu 3" });
  // What the students wrote holds their names in these fixtures.
  const page = document.body.textContent!.replaceAll(/(Nguyễn An|Trần Bình) viết/g, "");
  expect(page).not.toMatch(/Nguyễn An|Trần Bình/);
  expect(replies.length).toBeGreaterThan(1);
  for (const reply of replies) expect(JSON.parse(reply).student_name ?? null).toBeNull();
});

test("a paper sat in a class the member does not mark says so", async () => {
  await open({
    reply: ({ path }) => (path.endsWith("/attempts/51/") ? { status: 403 } : undefined),
  });
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Bài này làm ở lớp khác, bạn không chấm lớp đó.",
  );
});

const KEY = "/api/online-tests/items/101/correct-key/";
const correctKey = async () => {
  await press("Sửa đáp án câu 1");
  const dialog = screen.getByRole("dialog");
  fireEvent.click(within(dialog).getByRole("radio", { name: /Muối ăn/ }));
  await enter("Lý do sửa", "Đề in nhầm");
};

test("a corrected key says what changed and which papers are left to look at", async () => {
  const slow = later();
  const { sent } = await open({
    reply: ({ path }) => (path === KEY ? slow.reply : undefined),
  });
  await correctKey();
  await press("Sửa đáp án");
  await waitFor(() => expect(sent).toHaveLength(1));
  cannotClose();
  expect(sent[0]).toMatchObject({
    path: KEY,
    body: { answer: { option: "a" }, reason: "Đề in nhầm", expected: null },
  });
  slow.answer({
    status: 200,
    body: { item: 101, correction: 4, answer: { option: "a" }, changed: 12, person_differs: 2 },
  });
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  const status = screen.getByText(/^Đã sửa đáp án câu 1/).closest('[role="status"]');
  expect(status).toHaveTextContent("12 bài đổi điểm câu này");
  expect(status).toHaveTextContent("2 bài do người chấm có điểm câu 1 khác đáp án mới");
});

test("a key corrected elsewhere meanwhile is not corrected over, and a reason is asked for", async () => {
  const { sent } = await open({
    reply: ({ path }) =>
      path === KEY ? { status: 400, body: { expected: ["changed_meanwhile"] } } : undefined,
  });
  await press("Sửa đáp án câu 1");
  await press("Sửa đáp án");
  expect(await screen.findByText("Cần ghi lý do sửa đáp án.")).toBeInTheDocument();
  expect(sent).toHaveLength(0);
  await enter("Lý do sửa", "Đề in nhầm");
  await press("Sửa đáp án");
  expect(await screen.findByText(/^Đáp án câu này vừa được sửa ở nơi khác/)).toBeInTheDocument();
});

test("only the author is offered the key", async () => {
  await open({
    test: { can: { ...(await import("./grading-fixtures")).TEST.can, edit_classes: false } },
  });
  await field("Điểm câu 2");
  expect(screen.queryByRole("button", { name: /^Sửa đáp án/ })).not.toBeInTheDocument();
});
