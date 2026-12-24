import { act, screen, waitFor } from "@testing-library/react";
import { ME, renderApp, type Reply } from "./render-app";

afterEach(() => vi.unstubAllGlobals());

const said = (text: string) => ({
  v: 1,
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const STUDENT = {
  ...ME,
  account: { id: 1, display_name: "An" },
  capabilities: [{ action: "tests.take", scopes: [{ kind: "class", access: "write" }] }],
};
const hidden = { content: null, options: null, given: null, key: null, solution: null };
const RESULT = {
  id: 7,
  title: "Kiểm tra axit",
  subject_name: "Hóa học",
  number: 1,
  submitted_at: "2026-12-23T02:00:00Z",
  result: 8,
  show_answers: false,
  items: [
    { kind: "single_choice", points: "1.00", earned: "0.0000", comment: "", ...hidden },
    { kind: "written", points: "2.00", earned: "1.5000", comment: "Thiếu ví dụ", ...hidden },
  ] as unknown[],
};
const OPEN = {
  ...RESULT,
  show_answers: true,
  items: [
    {
      kind: "single_choice",
      points: "1.00",
      earned: "0.0000",
      comment: "",
      content: said("Chất nào là axit?"),
      options: [
        { id: "a", content: said("Muối ăn") },
        { id: "b", content: said("Giấm") },
      ],
      given: "a",
      key: { option: "b" },
      solution: said("Giấm có axit axetic"),
    },
  ],
};
const MY_TEST = {
  id: 7,
  title: "Kiểm tra axit",
  subject_name: "Hóa học",
  kind: "regular",
  instructions: null,
  minutes: 45,
  attempts: 1,
  attempts_used: 1,
  opens_at: "2026-12-23T01:00:00Z",
  closes_at: "2026-12-23T03:00:00Z",
  state: "done",
  running: null,
  released: true,
};
const open = async (path: string, result: () => Reply, list: unknown[] = [MY_TEST]) =>
  renderApp(path, (r) => {
    const { pathname } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: STUDENT };
    if (pathname === "/api/online-tests/my-tests/") return { status: 200, body: list };
    if (pathname === "/api/online-tests/my-tests/7/result/") return result();
  });
const NONE = "Bài này chưa có kết quả để xem";

test("the list leads to a released result, and to no other", async () => {
  await open("/my-tests", () => ({ status: 404 }), [
    MY_TEST,
    { ...MY_TEST, id: 8, title: "Chưa trả", released: false },
  ]);
  const links = await screen.findAllByRole("link", { name: /^Xem kết quả/ });
  expect(links.map((l) => [l.getAttribute("href"), l.getAttribute("aria-label")])).toEqual([
    ["/my-tests/7", "Xem kết quả, Kiểm tra axit"],
  ]);
});

test("without the answers a result has the points and the comments only", async () => {
  await open("/my-tests/7", () => ({ status: 200, body: RESULT }));
  expect(await screen.findByText("8,0")).toBeInTheDocument();
  const items = screen.getAllByRole("listitem", { name: /^Câu/ });
  expect(items[0]).toHaveTextContent("Câu 1 · Chọn một phương án: 0/1 điểm");
  expect(items[1]).toHaveTextContent("1,5/2 điểm");
  expect(items[1]).toHaveTextContent("Nhận xét: Thiếu ví dụ");
  expect(screen.getByText(/không kèm đề và đáp án/)).toBeInTheDocument();
});

test("with the answers each question is there with one's own answer and the solution", async () => {
  await open("/my-tests/7", () => ({ status: 200, body: OPEN }));
  const item = await screen.findByRole("listitem", { name: "Câu 1" });
  expect(item).toHaveTextContent("Chất nào là axit?");
  expect(item).toHaveTextContent("Bạn trả lời: A. Muối ăn");
  expect(item).toHaveTextContent("Đáp án đúng");
  expect(item).toHaveTextContent("Giấm có axit axetic");
});

test("a result not released is not there", async () => {
  await open("/my-tests/7", () => ({ status: 404 }));
  expect(await screen.findByText(new RegExp(NONE))).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test.each([
  ["withdrawn", 404, NONE],
  ["that cannot be read again", 403, "Không tải được kết quả"],
])(
  "a result %s leaves the screen, whatever was read before",
  async (_, status, words) => {
    let reply: Reply = { status: 200, body: OPEN };
    const { queryClient } = await open("/my-tests/7", () => reply);
    await screen.findByText("8,0");
    reply = { status };
    act(() => void queryClient.invalidateQueries());
    await waitFor(() => expect(screen.getByText(new RegExp(words))).toBeInTheDocument(), {
      timeout: 9000,
    });
    expect(screen.queryByText("8,0")).not.toBeInTheDocument();
    expect(screen.queryByText("Giấm có axit axetic")).not.toBeInTheDocument();
  },
  12000,
);

test("one who signs in after another never sees the other's result", async () => {
  let me = STUDENT;
  let answered = 0;
  const { queryClient } = await renderApp("/my-tests/7", (r) => {
    const { pathname } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: me };
    if (pathname === "/api/online-tests/my-tests/7/result/") {
      answered++;
      return me === STUDENT ? { status: 200, body: RESULT } : new Promise<Reply>(() => {});
    }
  });
  await screen.findByText("8,0");
  me = { ...STUDENT, account: { id: 2, display_name: "Bình" } };
  await act(() => queryClient.invalidateQueries({ queryKey: ["me"] }));
  await screen.findByText("Đang tải kết quả…");
  expect(screen.queryByText("8,0")).not.toBeInTheDocument();
  expect(answered).toBe(2);
});
