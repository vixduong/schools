import { screen, waitFor, within } from "@testing-library/react";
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
import { renderApp, stallReads } from "./render-app";

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

const RELEASE = "/api/online-tests/tests/7/classes/1/release/";
const open = async (options: Parameters<typeof gradingApi>[0] = {}) => {
  const server = gradingApi(options);
  const app = await renderApp("/tests/7/results", server.handler);
  const section = await screen.findByRole("region", { name: "Lớp 7A" });
  return { ...server, ...app, section };
};
const row = (name: string) => screen.getByRole("row", { name: new RegExp(name) });

test("each class says who sat it, the results and what waits for a mark", async () => {
  const { section } = await open({ classes: [klass(1, "7A"), klass(2, "7B", null)] });
  expect(section).toHaveTextContent("2 đã nộp · 0 đang làm · 1 chưa làm · 2 câu chờ chấm");
  expect(row("Nguyễn An")).toHaveTextContent("Chờ chấm 2 câu");
  expect(row("Trần Bình")).toHaveTextContent("7,5");
  expect(row("Lê Chi")).toHaveTextContent("Chưa làm");
  expect(
    within(row("Nguyễn An")).getByRole("link", { name: "Xem bài của Nguyễn An" }),
  ).toHaveAttribute("href", "/tests/7/marking?class=1&attempt=51");
  const other = screen.getByRole("region", { name: "Lớp 7B" });
  expect(other).toHaveTextContent("Bạn không chấm lớp này nên không xem được kết quả.");
  expect(within(other).queryByRole("button")).not.toBeInTheDocument();
});

test("a release goes out without the answers unless they are asked for", async () => {
  const { sent, state } = await open();
  await press("Trả bài lớp 7A");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  state.classes = [klass(1, "7A", { release: released() }), klass(2, "7B")];
  await press("Trả bài");
  await screen.findByText(/^Đã trả bài lúc/);
  expect(sent).toMatchObject([{ method: "POST", path: RELEASE, body: { show_answers: false } }]);
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.getByText(/^Đã trả bài lúc/)).toHaveTextContent("không kèm đáp án");
});

test("the answers given to one class are warned of for every class not released yet", async () => {
  const { sent } = await open({
    classes: [
      klass(1, "7A"),
      klass(2, "7B"),
      klass(3, "7C", null),
      klass(4, "7D", { release: released() }),
    ],
  });
  await press("Trả bài lớp 7A");
  const dialog = screen.getByRole("dialog");
  within(dialog)
    .getByRole("checkbox", { name: /đáp án và lời giải/ })
    .click();
  const alert = await within(dialog).findByRole("alert");
  expect(alert).toHaveTextContent("7B (đóng lúc 10:00 30/12/26)");
  expect(alert).toHaveTextContent("7C (đóng lúc 10:00 30/12/26) chưa rõ đã trả bài chưa");
  expect(alert).toHaveTextContent("7B (đóng lúc 10:00 30/12/26) chưa trả bài");
  expect(alert).not.toHaveTextContent("7D");
  await press("Trả bài");
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]!.body).toEqual({ show_answers: true });
});

test.each([
  ["Trả bài lớp 7A", "Trả bài", RELEASE, null],
  [
    "Thu hồi kết quả lớp 7A",
    "Thu hồi",
    "/api/online-tests/tests/7/classes/1/withdraw-release/",
    released(),
  ],
])("while it is sent the dialog of %s does not close", async (opener, confirm, path, release) => {
  const { reply, answer } = later();
  const { sent } = await open({
    classes: [klass(1, "7A", { release }), klass(2, "7B")],
    reply: ({ method }) => (method === "POST" ? reply : undefined),
  });
  await press(opener);
  await press(confirm);
  await waitFor(() => expect(sent.map((s) => s.path)).toEqual([path]));
  expect(button(confirm)).toBeDisabled();
  cannotClose();
  answer({ status: 200, body: klass(1, "7A") });
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});

test.each([
  ["window_open", "Lớp chưa hết giờ làm bài"],
  ["attempt_running", "Còn học sinh đang làm bài"],
  ["unmarked", "Còn câu chưa có điểm"],
])("a release refused for %s says why and stays open", async (rule, words) => {
  await open({
    reply: ({ method }) =>
      method === "POST"
        ? { status: 400, body: { constraint: [`onlinetestrelease_${rule}`] } }
        : undefined,
  });
  await press("Trả bài lớp 7A");
  await press("Trả bài");
  expect(await screen.findByRole("alert")).toHaveTextContent(words);
  expect(screen.getByRole("dialog")).toBeInTheDocument();
});

test("a release whose answer is lost is not sent again before the class is read again", async () => {
  const { sent } = await open({
    reply: ({ method }: Sent) => (method === "POST" ? { status: 502 } : undefined),
  });
  await press("Trả bài lớp 7A");
  const read = stallReads();
  await press("Trả bài");
  expect(await screen.findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ");
  expect(button("Trả bài")).toBeDisabled();
  read();
  await waitFor(() => expect(button("Trả bài")).toBeEnabled());
  expect(sent).toHaveLength(1);
});

test("a status that cannot be read again is said to be old", async () => {
  let status = 200;
  const { queryClient, section } = await open({
    reply: ({ path }) =>
      path.endsWith("/tests/7/attempts/") && status !== 200 ? { status } : undefined,
  });
  expect(section).toHaveTextContent("Chưa trả bài");
  expect(section).not.toHaveTextContent("có thể đã cũ");
  status = 502;
  void queryClient.invalidateQueries();
  expect(await screen.findByRole("alert", {}, { timeout: 9000 })).toHaveTextContent(
    "Không đọc lại được kết quả của các lớp",
  );
  expect(section).toHaveTextContent(/Có thể đã cũ: Chưa trả bài/);
}, 12000);

test("the class says what changed since the release and since the push", async () => {
  const { section } = await open({
    classes: [
      klass(1, "7A", {
        release: released({ show_answers: true, changed_after: true }),
        pushes: [
          {
            column: 9,
            kind: "regular",
            index: 2,
            at: "2026-12-24T06:00:00Z",
            by_name: "Cô Lan",
            changed: [12, 99],
          },
        ],
      }),
      klass(2, "7B"),
    ],
  });
  expect(section).toHaveTextContent("kèm đáp án và lời giải");
  expect(section).toHaveTextContent("Đã sửa sau khi trả bài");
  expect(section).toHaveTextContent("Đã đưa vào TX2 lúc 13:00 24/12/26");
  expect(section).toHaveTextContent("Trần Bình, 1 học sinh khác");
  expect(button("Đổi cách trả bài lớp 7A")).toBeInTheDocument();
});

test("the results are reached from the page of a published test", async () => {
  await renderApp("/tests/7", gradingApi().handler);
  expect(await screen.findByRole("link", { name: "Kết quả và chấm bài" })).toHaveAttribute(
    "href",
    "/tests/7/results",
  );
});
