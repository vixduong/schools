import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { ME, type Reply, renderApp, stallReads } from "./render-app";

afterEach(() => {
  vi.unstubAllGlobals();
});

const member = (...actions: string[]) => ({
  ...ME,
  capabilities: actions.map((action) => ({
    action,
    scopes: [{ kind: "school", access: "write" }],
  })),
});
const BOARD = member("semester.lock", "semester.unlock");

const TERM = (id: number, name: string, starts_on: string, ends_on: string) => ({
  id,
  school_year: 1,
  name,
  starts_on,
  ends_on,
});
const TERMS = [
  TERM(1, "HK I", "2000-01-01", "2000-06-30"),
  TERM(2, "HK II", "2000-07-01", "2099-12-31"),
];

const SUBJECT = (
  subject: number,
  subject_name: string,
  state: string,
  gradebook: number | null,
) => ({
  subject,
  subject_name,
  state,
  gradebook,
});

const STEP = (action: "lock" | "unlock", reason = "") => ({
  action,
  by_name: "Thầy Hiệu",
  at: "2026-12-20T03:00:00Z",
  reason,
});

function ENTRY(over: Record<string, unknown> = {}) {
  return {
    school_class: 5,
    class_name: "7A",
    locked: false,
    steps: [],
    subjects: [
      SUBJECT(1, "Âm nhạc", "not_taught", null),
      SUBJECT(2, "Toán", "approved", 7),
      SUBJECT(3, "Văn", "submitted", 8),
      SUBJECT(4, "Vật lý", "not_opened", null),
      SUBJECT(5, "Tin học", "no_load", null),
      SUBJECT(6, "Mỹ thuật", "unused", 9),
      SUBJECT(7, "Sử", "draft", 10),
    ],
    can: ["lock"],
    closed: false,
    unrated: 0,
    ...over,
  };
}

const LOCKED = () => ENTRY({ locked: true, steps: [STEP("lock")], can: ["unlock"] });

/** `/semester-locks` for `me`: the list is `server.entry`; each step POST is kept and answered by
 * `reply`, and a 200 moves the list to its body. */
async function openLocks({
  me = BOARD,
  entry = ENTRY(),
  terms = TERMS,
  reply = () => ({ status: 200, body: LOCKED() }),
}: {
  me?: typeof BOARD;
  entry?: Record<string, unknown> | null;
  terms?: typeof TERMS;
  reply?: () => Reply | Promise<Reply>;
} = {}) {
  const posts: Request[] = [];
  const server = { entry };
  const app = await renderApp("/semester-locks", async (r) => {
    const { pathname } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: me };
    if (pathname === "/api/setup/terms/") return { status: 200, body: terms };
    if (pathname === "/api/setup/school-years/")
      return {
        status: 200,
        body: [{ id: 1, name: "2026-2027", starts_on: "2000-01-01", ends_on: "2099-12-31" }],
      };
    if (pathname === "/api/setup/semester-locks/")
      return { status: 200, body: server.entry ? [server.entry] : [] };
    if (r.method === "POST" && pathname.startsWith("/api/setup/semester-locks/")) {
      posts.push(r.clone());
      const answer = await reply();
      if (answer.status === 200) server.entry = answer.body as Record<string, unknown>;
      return answer;
    }
  });
  return { ...app, posts };
}

const listed = (calls: Request[]) =>
  calls
    .map((r) => new URL(r.url))
    .filter((url) => url.pathname === "/api/setup/semester-locks/")
    .map((url) => url.searchParams.get("term"));

test("the list opens on today's term and reads each class's count and state", async () => {
  const { calls } = await openLocks();
  const row = (await screen.findByRole("button", { name: "Lớp 7A" })).closest("tr") as HTMLElement;
  expect(screen.getByRole("combobox", { name: "Học kỳ" })).toHaveDisplayValue("HK II · 2026-2027");
  expect(listed(calls)).toEqual(["2"]);
  // Approved over the subjects that count: not_taught, no_load and unused do not.
  expect(row).toHaveTextContent("1/4 sổ đã duyệt");
  expect(row).toHaveTextContent("Chưa khóa");
  fireEvent.change(screen.getByRole("combobox", { name: "Học kỳ" }), { target: { value: "1" } });
  await waitFor(() => expect(listed(calls)).toEqual(["2", "1"]));
});

test("between two terms the list opens on the last one started", async () => {
  await openLocks({
    terms: [
      TERM(1, "HK I", "2000-01-01", "2000-06-30"),
      TERM(2, "HK II", "2000-07-01", "2000-12-31"),
      TERM(3, "HK III", "2099-01-01", "2099-12-31"),
    ],
  });
  await screen.findByRole("button", { name: "Lớp 7A" });
  expect(screen.getByRole("combobox", { name: "Học kỳ" })).toHaveDisplayValue("HK II · 2026-2027");
});

test("a class opens to its subjects: the blocking first, the ones that do not count last", async () => {
  await openLocks();
  const toggle = await screen.findByRole("button", { name: "Lớp 7A" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  const counted = screen.getByRole("list", { name: "Các môn lớp 7A" });
  expect(
    within(counted)
      .getAllByRole("listitem")
      .map((li) => li.textContent),
  ).toEqual(["VănChờ duyệt", "Vật lýChưa mở sổ", "SửĐang nhập", "ToánĐã duyệt"]);
  expect(within(counted).getByRole("link", { name: "Văn" })).toHaveAttribute(
    "href",
    "/gradebook/8",
  );
  expect(within(counted).queryByRole("link", { name: "Vật lý" })).not.toBeInTheDocument();
  const others = screen.getByRole("list", { name: "Môn không tính của lớp 7A" });
  expect(
    within(others)
      .getAllByRole("listitem")
      .map((li) => li.textContent),
  ).toEqual(["Âm nhạcKhông có giáo viên dạy", "Tin họcChưa nhập số tiết", "Mỹ thuậtSổ trống"]);
  expect(screen.getByText(/không tính khi khóa/)).toBeInTheDocument();
});

test("Khóa asks first, sends the term and class, then shows who locked and when", async () => {
  const { posts } = await openLocks();
  fireEvent.click(await screen.findByRole("button", { name: "Khóa lớp 7A" }));
  const dialog = await screen.findByRole("dialog", { name: "Khóa HK II của lớp 7A?" });
  expect(dialog).toHaveTextContent("không mở sổ điểm mới và không sửa được sổ điểm nào");
  expect(dialog).toHaveTextContent("phải ghi lý do");
  expect(posts).toHaveLength(0);
  fireEvent.click(within(dialog).getByRole("button", { name: "Khóa học kỳ" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(new URL(posts[0]?.url ?? "").pathname).toBe("/api/setup/semester-locks/lock/");
  expect(await posts[0]?.json()).toEqual({ term: 2, school_class: 5 });
  const row = screen.getByRole("button", { name: "Lớp 7A" }).closest("tr") as HTMLElement;
  expect(row).toHaveTextContent("Đã khóa");
  expect(row).toHaveTextContent("Thầy Hiệu");
  expect(row).toHaveTextContent("20/12/2026");
  await waitFor(() => expect(screen.getByRole("button", { name: "Mở khóa lớp 7A" })).toHaveFocus());
});

test("after a lock the member cannot undo, the focus stays on the class", async () => {
  await openLocks({ reply: () => ({ status: 200, body: { ...LOCKED(), can: [] } }) });
  const button = await screen.findByRole("button", { name: "Khóa lớp 7A" });
  button.focus();
  fireEvent.click(button);
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Khóa học kỳ" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Lớp 7A" })).toHaveFocus());
});

test("a refused lock names the subjects in the dialog", async () => {
  await openLocks({
    reply: () => ({
      status: 400,
      body: {
        subjects: [SUBJECT(3, "Văn", "submitted", 8), SUBJECT(4, "Vật lý", "not_opened", null)],
      },
    }),
  });
  fireEvent.click(await screen.findByRole("button", { name: "Khóa lớp 7A" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Khóa học kỳ" }));
  const alert = await within(dialog).findByRole("alert");
  expect(alert).toHaveTextContent("Văn: Chờ duyệt");
  expect(alert).toHaveTextContent("Vật lý: Chưa mở sổ");
});

test.each([
  [400, { status: ["wrong_state"] }, /vừa đổi/],
  [400, { status: ["earlier_term_open"] }, /Khóa học kỳ đó trước/],
  [400, { status: ["later_term_locked"] }, /Mở khóa học kỳ đó trước/],
  [400, { status: ["no_gradebook"] }, /chưa có sổ điểm nào được duyệt/],
  [400, { constraint: ["semesterlockstep_rules"] }, /quy định của hệ thống/],
  [403, { detail: "You do not have permission to perform this action." }, /không còn quyền/],
  [500, undefined, /Không kết nối được máy chủ/],
])("a lock refused with %i %j says it in words", async (status, body, words) => {
  await openLocks({ reply: () => ({ status, body }) });
  fireEvent.click(await screen.findByRole("button", { name: "Khóa lớp 7A" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Khóa học kỳ" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(words);
});

test("a failed lock is said before the list is read again", async () => {
  await openLocks({ reply: () => ({ status: 500 }) });
  fireEvent.click(await screen.findByRole("button", { name: "Khóa lớp 7A" }));
  const dialog = await screen.findByRole("dialog");
  stallReads();
  fireEvent.click(within(dialog).getByRole("button", { name: "Khóa học kỳ" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ");
});

test("Mở khóa needs a reason, and sends it", async () => {
  const { posts } = await openLocks({
    entry: LOCKED(),
    reply: () => ({ status: 200, body: ENTRY() }),
  });
  fireEvent.click(await screen.findByRole("button", { name: "Mở khóa lớp 7A" }));
  const dialog = await screen.findByRole("dialog", { name: "Mở khóa HK II của lớp 7A?" });
  const confirm = within(dialog).getByRole("button", { name: "Mở khóa" });
  fireEvent.click(confirm);
  const field = within(dialog).getByRole("textbox", { name: "Lý do mở khóa" });
  expect(field).toHaveAttribute("aria-invalid", "true");
  expect(field).toHaveFocus();
  expect(within(dialog).getByText("Cần ghi lý do mở khóa.")).toBeInTheDocument();
  expect(posts).toHaveLength(0);
  fireEvent.change(field, { target: { value: " Nhập nhầm điểm " } });
  fireEvent.click(confirm);
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(new URL(posts[0]?.url ?? "").pathname).toBe("/api/setup/semester-locks/unlock/");
  expect(await posts[0]?.json()).toEqual({ term: 2, school_class: 5, reason: "Nhập nhầm điểm" });
  expect(screen.getByRole("button", { name: "Khóa lớp 7A" })).toBeInTheDocument();
});

test("Hủy and Esc do not pretend to cancel a request in flight", async () => {
  let finish!: (reply: Reply) => void;
  const answer = new Promise<Reply>((resolve) => {
    finish = resolve;
  });
  await openLocks({ reply: () => answer });
  fireEvent.click(await screen.findByRole("button", { name: "Khóa lớp 7A" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Khóa học kỳ" }));
  await waitFor(() => expect(within(dialog).getByRole("button", { name: "Hủy" })).toBeDisabled());
  expect(within(dialog).queryByRole("button", { name: "Close" })).not.toBeInTheDocument();
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  finish({ status: 200, body: LOCKED() });
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});

test("an opened class shows who locked and unlocked it, when, and an unlock's reason", async () => {
  await openLocks({
    entry: ENTRY({ steps: [STEP("lock"), STEP("unlock", "Nhập nhầm điểm")] }),
  });
  fireEvent.click(await screen.findByRole("button", { name: "Lớp 7A" }));
  const history = screen.getByRole("list", { name: "Lịch sử khóa lớp 7A" });
  const [lock, unlock] = within(history).getAllByRole("listitem");
  expect(lock).toHaveTextContent(/^Khóa · Thầy Hiệu, .*20\/12\/2026$/);
  expect(unlock).toHaveTextContent(/^Mở khóa · Thầy Hiệu, .*20\/12\/2026Nhập nhầm điểm$/);
});

test("a class never locked shows no history", async () => {
  await openLocks();
  fireEvent.click(await screen.findByRole("button", { name: "Lớp 7A" }));
  expect(screen.queryByRole("list", { name: "Lịch sử khóa lớp 7A" })).not.toBeInTheDocument();
});

test("a locked class offers nothing to a member who may not unlock it", async () => {
  await openLocks({ entry: { ...LOCKED(), can: [] } });
  await screen.findByRole("button", { name: "Lớp 7A" });
  expect(screen.queryByRole("button", { name: /khóa lớp 7A/i })).not.toBeInTheDocument();
});

const PRIMARY = (over: Record<string, unknown> = {}) =>
  ENTRY({ class_name: "4A", level_kind: "primary", ...over });

test("a Primary class leads to its qualities, results and report cards, not to conduct", async () => {
  await openLocks({
    me: member("semester.lock", "conduct.rate", "traits.rate", "report_card.view"),
    entry: PRIMARY(),
  });
  expect(await screen.findByRole("link", { name: "Phẩm chất và năng lực lớp 4A" })).toHaveAttribute(
    "href",
    "/classes/5/traits?term=2&checkpoint=end_term",
  );
  expect(screen.getByRole("link", { name: "Kết quả lớp 4A" })).toHaveAttribute(
    "href",
    "/classes/5/results?term=2",
  );
  expect(screen.getByRole("link", { name: "Học bạ lớp 4A" })).toHaveAttribute(
    "href",
    "/classes/5/report-cards",
  );
  expect(screen.queryByRole("link", { name: "Rèn luyện lớp 4A" })).not.toBeInTheDocument();
});

test("a Secondary class has no qualities link", async () => {
  await openLocks({
    me: member("semester.lock", "conduct.rate", "traits.rate"),
    entry: ENTRY({ level_kind: "lower_secondary" }),
  });
  await screen.findByRole("link", { name: "Rèn luyện lớp 7A" });
  expect(screen.queryByRole("link", { name: /Phẩm chất/ })).not.toBeInTheDocument();
});

test("the lock dialog warns a Primary class in its own words", async () => {
  await openLocks({ entry: PRIMARY({ unrated: 2 }) });
  fireEvent.click(await screen.findByRole("button", { name: "Khóa lớp 4A" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent(
    "Còn 2 học sinh chưa được đánh giá đủ phẩm chất và năng lực cuối học kỳ.",
  );
  expect(dialog).not.toHaveTextContent("rèn luyện");
});

test("a Primary class's results link needs both rating actions", async () => {
  await openLocks({
    me: member("semester.lock", "traits.rate"),
    entry: ENTRY({ class_name: "4A", level_kind: "primary" }),
  });
  expect(
    await screen.findByRole("link", { name: "Phẩm chất và năng lực lớp 4A" }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Kết quả lớp 4A" })).not.toBeInTheDocument();
});

test("a year with no secondary class says so", async () => {
  await openLocks({ entry: null });
  expect(await screen.findByText(/Chưa có lớp Trung học nào/)).toBeInTheDocument();
});

test("a School with no term says so", async () => {
  await openLocks({ terms: [] });
  expect(await screen.findByText("Chưa có học kỳ nào.")).toBeInTheDocument();
});

test("a list that does not load says so", async () => {
  await renderApp("/semester-locks", (r) => {
    const { pathname } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: BOARD };
    if (pathname === "/api/setup/terms/") return { status: 200, body: TERMS };
    if (pathname === "/api/setup/school-years/") return { status: 200, body: [] };
    if (pathname === "/api/setup/semester-locks/") return { status: 500 };
  });
  // The query retries before it gives up.
  expect(await screen.findByRole("alert", {}, { timeout: 10_000 })).toHaveTextContent(
    "Không tải được",
  );
}, 15_000);

test("the nav leads to the locks only for a member who may lock", async () => {
  await openLocks();
  const nav = await screen.findByRole("navigation", { name: "Chính" });
  expect(within(nav).getByRole("link", { name: "Khóa học kỳ" })).toHaveAttribute(
    "href",
    "/semester-locks",
  );
});

test("without the action there is no nav link and no list is asked for", async () => {
  const { calls } = await openLocks({ me: member("school.configure") });
  expect(await screen.findByText("Bạn không có quyền khóa học kỳ.")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Khóa học kỳ" })).not.toBeInTheDocument();
  expect(listed(calls)).toEqual([]);
});

test("a term closed by a later term's lock says so and offers no Khóa", async () => {
  await openLocks({ entry: ENTRY({ closed: true, can: [] }) });
  const row = (await screen.findByRole("button", { name: "Lớp 7A" })).closest("tr") as HTMLElement;
  expect(row).toHaveTextContent("Đã khóa theo học kỳ sau");
  expect(row).not.toHaveTextContent("Chưa khóa");
  expect(screen.queryByRole("button", { name: "Khóa lớp 7A" })).not.toBeInTheDocument();
});

test("the lock dialog warns of students without a conduct rating", async () => {
  await openLocks({ entry: ENTRY({ unrated: 3 }) });
  fireEvent.click(await screen.findByRole("button", { name: "Khóa lớp 7A" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent("Còn 3 học sinh chưa xếp loại rèn luyện");
  expect(within(dialog).getByRole("button", { name: "Khóa học kỳ" })).toBeEnabled();
});

test("no warning when everyone is rated", async () => {
  await openLocks();
  fireEvent.click(await screen.findByRole("button", { name: "Khóa lớp 7A" }));
  expect(await screen.findByRole("dialog")).not.toHaveTextContent("rèn luyện");
});

test("each class leads to its conduct sheet of the term for a member who may read it", async () => {
  await openLocks({ me: member("semester.lock", "conduct.rate") });
  expect(await screen.findByRole("link", { name: "Rèn luyện lớp 7A" })).toHaveAttribute(
    "href",
    "/classes/5/conduct?term=2",
  );
});
