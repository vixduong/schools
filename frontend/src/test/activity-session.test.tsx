import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { shiftDay } from "@/lib/attendance";
import { countDrafts } from "@/lib/drafts";
import { schoolClock } from "@/lib/timetable";
import { goOffline, ME, type Reply, renderApp, stallReads } from "./render-app";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

const TODAY = schoolClock(new Date()).day;
const LEAD = { ...ME, role_assignments: [{ id: 1, role: "subject_teacher" }] };

type Mark = { id: number; status: string };
type Student = {
  id: number;
  name: string;
  class_name: string | null;
  locked: boolean;
  mark: Mark | null;
};
const student = (id: number, name: string, mark: Mark | null = null, over = {}): Student => ({
  id,
  name,
  class_name: "7A",
  locked: false,
  mark,
  ...over,
});

/** Session 4 of activity 1, held as the server would: a test changes `session.students` behind the
 * page. Session 5 and activity 2 are others, with a student of their own. */
function sessionApi(students: Student[], over: Record<string, unknown> = {}) {
  const session = {
    students,
    over,
    status: "open",
    answer: undefined as (() => Reply) | undefined,
  };
  const saves: { path: string; marks: { student: number; status: string; expected: unknown }[] }[] =
    [];
  let next = 100;
  const sheet = (activity: number, id: number) => ({
    activity,
    title: "Hội trại xuân",
    session: id,
    on: TODAY,
    starts_at: "08:00:00",
    ends_at: "11:00:00",
    can_take: true,
    students: id === 4 && activity === 1 ? session.students : [student(99, "Người khác")],
    ...session.over,
  });
  const handler = async (r: Request): Promise<Reply | undefined> => {
    const { pathname } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: LEAD };
    if (pathname === "/api/setup/activities/1/")
      return { status: 200, body: { id: 1, title: "Hội trại xuân", status: session.status } };
    const found = pathname.match(/activities\/(\d+)\/sessions\/(\d+)\/marks\/$/);
    if (!found) return;
    const [activity, id] = [Number(found[1]), Number(found[2])];
    if (r.method !== "PUT") return { status: 200, body: sheet(activity, id) };
    const { marks } = await r.clone().json();
    saves.push({ path: pathname, marks });
    if (session.answer) return session.answer();
    session.students = session.students.map((s) => {
      const sent = marks.find((m: { student: number }) => m.student === s.id);
      return !sent || sent.status === s.mark?.status
        ? s
        : { ...s, mark: { id: next++, status: sent.status } };
    });
    return { status: 200, body: sheet(activity, id) };
  };
  return { session, saves, handler };
}

const PAGE = "/activities/1/sessions/4";
const MARKS = "/api/setup/activities/1/sessions/4/marks/";
const row = (name: string) => screen.findByRole("group", { name });
const radio = async (name: string, label: string) =>
  within(await row(name)).getByRole("radio", { name: label });
const pick = async (name: string, label: string) => fireEvent.click(await radio(name, label));
const save = () => fireEvent.click(screen.getByRole("button", { name: "Lưu" }));
const settle = () => new Promise((resolve) => setTimeout(resolve, 50)); // time for a save to go out

// --- taking it -----------------------------------------------------------------------------------

test("a session not taken starts present, and saves every student of this session", async () => {
  const { handler, saves } = sessionApi([student(11, "An"), student(12, "Bình")]);
  await renderApp(PAGE, handler);
  expect(await radio("An", "Có mặt")).toBeChecked();
  expect(screen.getByRole("heading", { name: "Điểm danh" })).toBeInTheDocument();
  expect(screen.getByText(/Hội trại xuân/)).toBeInTheDocument();
  expect(screen.getByText(/08:00–11:00/)).toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent("Chưa lưu 2 học sinh.");
  await pick("Bình", "Vắng có phép");
  save();
  expect(await screen.findByText(/^Đã lưu lúc \d\d:\d\d\.$/)).toBeInTheDocument();
  expect(saves).toEqual([
    {
      path: MARKS,
      marks: [
        { student: 11, status: "present", expected: null },
        { student: 12, status: "excused", expected: null },
      ],
    },
  ]);
  expect(screen.getByRole("button", { name: "Lưu" })).toBeDisabled();
  expect(countDrafts(ME.account.id)).toBe(0);
});

test("a correction goes against the marks as they were read", async () => {
  const { handler, saves } = sessionApi([
    student(11, "An", { id: 7, status: "present" }),
    student(12, "Bình", { id: 8, status: "excused" }),
  ]);
  await renderApp(PAGE, handler);
  await pick("An", "Vắng không phép");
  expect(screen.getByRole("status")).toHaveTextContent("Chưa lưu 1 học sinh.");
  save();
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]?.marks).toEqual([
    { student: 11, status: "absent", expected: 7 },
    { student: 12, status: "excused", expected: 8 },
  ]);
});

test("two presses of Lưu at once send one save", async () => {
  const { handler, saves } = sessionApi([student(11, "An")]);
  await renderApp(PAGE, handler);
  await row("An");
  save();
  save();
  await screen.findByText(/^Đã lưu lúc/);
  expect(saves).toHaveLength(1);
});

test("a session is saved while the save of another is still on its way", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const { handler, saves } = sessionApi([student(11, "An")]);
  const tried: string[] = [];
  const { history } = await renderApp(PAGE, (r) => {
    const { pathname } = new URL(r.url);
    if (r.method === "PUT") tried.push(pathname);
    return r.method === "PUT" && pathname === MARKS ? new Promise(() => {}) : handler(r);
  });
  await row("An");
  save();
  await screen.findByText("Đang lưu…");
  history.push("/activities/1/sessions/5");
  await row("Người khác");
  save();
  await waitFor(() => expect(tried).toHaveLength(2));
  expect(tried[1]).toBe("/api/setup/activities/1/sessions/5/marks/");
  expect(saves[0]?.marks).toEqual([{ student: 99, status: "present", expected: null }]);
});

test("another session starts from its own students: nothing chosen here goes there", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const { handler, saves } = sessionApi([student(11, "An")]);
  const { history } = await renderApp(PAGE, handler);
  await pick("An", "Vắng không phép");
  history.push("/activities/1/sessions/5");
  await row("Người khác");
  expect(screen.queryByRole("group", { name: "An" })).not.toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Bản nháp chưa lưu" })).not.toBeInTheDocument();
  save();
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]).toEqual({
    path: "/api/setup/activities/1/sessions/5/marks/",
    marks: [{ student: 99, status: "present", expected: null }],
  });
});

test("what was chosen for a student does not follow them to a session read before", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const { handler, saves } = sessionApi([], { students: [student(11, "An")] }); // in both sessions
  const { history } = await renderApp("/activities/1/sessions/5", handler);
  await row("An");
  history.push(PAGE);
  await screen.findByRole("status");
  await waitFor(() => expect(history.location.pathname).toBe(PAGE));
  await pick("An", "Vắng không phép");
  history.push("/activities/1/sessions/5");
  await waitFor(async () => expect(await radio("An", "Có mặt")).toBeChecked());
  save();
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]).toEqual({
    path: "/api/setup/activities/1/sessions/5/marks/",
    marks: [{ student: 11, status: "present", expected: null }],
  });
});

test("a save that arrives after the page was left leaves no draft to save again", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const { handler, saves } = sessionApi([student(11, "An")]);
  let arrive = () => {};
  const held = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  const { history } = await renderApp(PAGE, async (r) => {
    if (r.method === "PUT") await held;
    return handler(r);
  });
  await pick("An", "Vắng không phép");
  save();
  await screen.findByText("Đang lưu…");
  history.push("/activities/1/sessions/5");
  await row("Người khác");
  expect(countDrafts(ME.account.id)).toBe(1);
  arrive();
  await waitFor(() => expect(countDrafts(ME.account.id)).toBe(0));
  expect(saves).toHaveLength(1);
});

test("a student of a locked semester is read, not sent, and never shown as present unmarked", async () => {
  const { handler, saves } = sessionApi([
    student(11, "An", null, { locked: true }),
    student(12, "Bình", { id: 8, status: "absent" }, { locked: true }),
    student(13, "Chi"),
  ]);
  await renderApp(PAGE, handler);
  await row("Chi");
  const list = screen.getByRole("list", { name: "Học sinh của buổi" });
  const [an, binh] = within(list).getAllByRole("listitem");
  expect(an).toHaveTextContent(/Chưa điểm danh.*Học kỳ đã khóa/);
  expect(binh).toHaveTextContent(/Vắng không phép.*Học kỳ đã khóa/);
  expect(within(an as HTMLElement).queryByRole("radio")).not.toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent("Chưa lưu 1 học sinh.");
  save();
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]?.marks).toEqual([{ student: 13, status: "present", expected: null }]);
  expect(await screen.findByText(/^Đã lưu lúc/)).toBeInTheDocument();
});

// --- two people ----------------------------------------------------------------------------------

test("a colleague's mark, read before the save, is not saved over without a choice", async () => {
  const { handler, saves, session } = sessionApi([student(11, "An"), student(12, "Bình")]);
  const { queryClient } = await renderApp(PAGE, handler);
  await pick("An", "Vắng không phép");
  session.students = [
    student(11, "An", { id: 31, status: "excused" }),
    student(12, "Bình", { id: 32, status: "excused" }),
  ];
  await queryClient.invalidateQueries();
  // Bình was not touched: the row follows the server. An asks.
  await waitFor(async () => expect(await radio("Bình", "Vắng có phép")).toBeChecked());
  expect(await screen.findByText("Người khác đã lưu: Vắng có phép.")).toBeInTheDocument();
  save();
  await settle();
  expect(saves).toHaveLength(0);
  expect(screen.getByRole("status")).toHaveTextContent("1 học sinh cần xem lại.");
  fireEvent.click(screen.getByRole("button", { name: "Giữ của tôi, An" }));
  expect(await radio("An", "Vắng không phép")).toHaveFocus();
  save();
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]?.marks[0]).toEqual({ student: 11, status: "absent", expected: 31 });
});

test("choosing again does not move the mark a change is against", async () => {
  const { handler, saves, session } = sessionApi([student(11, "An", { id: 7, status: "present" })]);
  const { queryClient } = await renderApp(PAGE, handler);
  await pick("An", "Vắng không phép");
  session.students = [student(11, "An", { id: 31, status: "excused" })];
  await queryClient.invalidateQueries();
  await screen.findByText(/Người khác đã lưu/);
  await pick("An", "Có mặt");
  expect(screen.getByText(/Người khác đã lưu/)).toBeInTheDocument();
  save();
  await settle();
  expect(saves).toHaveLength(0);
});

test("a save a colleague was ahead of is refused, names the student and offers theirs", async () => {
  const { handler, saves, session } = sessionApi([student(11, "An"), student(12, "Bình")]);
  await renderApp(PAGE, handler);
  await pick("An", "Vắng không phép");
  session.answer = () => {
    session.students = [
      student(11, "An", { id: 31, status: "excused" }),
      student(12, "Bình", { id: 32, status: "present" }),
    ];
    return { status: 400, body: { marks: [{ student: 11, code: "changed_meanwhile" }] } };
  };
  save();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Chưa lưu: người khác vừa điểm danh An.",
  );
  fireEvent.click(await screen.findByRole("button", { name: "Dùng điểm danh đang có, An" }));
  expect(await radio("An", "Vắng có phép")).toBeChecked();
  expect(await radio("An", "Vắng có phép")).toHaveFocus();
  expect(screen.getByRole("status")).toHaveTextContent("Đã điểm danh.");
  expect(saves).toHaveLength(1);
});

test("a semester locked meanwhile drops what was chosen for the student, and says so", async () => {
  const { handler, session } = sessionApi([student(11, "An"), student(12, "Bình")]);
  await renderApp(PAGE, handler);
  await pick("An", "Vắng không phép");
  session.answer = () => {
    session.students = [student(11, "An", null, { locked: true }), student(12, "Bình")];
    return { status: 400, body: { marks: [{ student: 11, code: "semester_locked" }] } };
  };
  save();
  expect(await screen.findByText(/Chưa lưu: học kỳ đã khóa với An/)).toBeInTheDocument();
  expect(
    await screen.findByText(/Không điểm danh được nữa ở buổi này nên chưa lưu: An\./),
  ).toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent("Chưa lưu 1 học sinh.");
  expect(countDrafts(ME.account.id)).toBe(0);
});

// --- failures ------------------------------------------------------------------------------------

test("a failed save is said at once, and the form is held until the sheet is read again", async () => {
  const { handler, session } = sessionApi([student(11, "An"), student(12, "Bình")]);
  await renderApp(PAGE, handler);
  await pick("An", "Vắng không phép");
  session.answer = () => ({ status: 503 });
  const release = stallReads();
  save();
  expect(await screen.findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  expect(screen.getByRole("button", { name: "Lưu" })).toBeDisabled();
  expect(await radio("An", "Có mặt")).toBeDisabled();
  expect(screen.queryByText(/Đã lưu|Đã điểm danh/)).not.toBeInTheDocument();
  release();
  await waitFor(() => expect(screen.getByRole("button", { name: "Lưu" })).toBeEnabled());
  expect(await radio("An", "Vắng không phép")).toBeChecked();
});

test("a save whose answer was lost reads as saved once the sheet is read again", async () => {
  const { handler, session } = sessionApi([student(11, "An"), student(12, "Bình")]);
  await renderApp(PAGE, handler);
  await pick("An", "Vắng không phép");
  session.answer = () => {
    session.students = [
      student(11, "An", { id: 31, status: "absent" }),
      student(12, "Bình", { id: 32, status: "present" }),
    ];
    return { status: 502 };
  };
  save();
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Đã điểm danh."));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(countDrafts(ME.account.id)).toBe(0);
});

test("offline a save fails at once; what was chosen is offered on the next visit", async () => {
  const { handler, saves } = sessionApi([student(11, "An"), student(12, "Bình")]);
  await renderApp(PAGE, handler);
  await pick("An", "Vắng không phép");
  goOffline();
  save();
  expect(await screen.findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  await waitFor(() => expect(screen.getByRole("button", { name: "Lưu" })).toBeEnabled());
  cleanup();

  const { onlineManager } = await import("@tanstack/react-query");
  onlineManager.setOnline(true);
  await renderApp(PAGE, handler);
  const draft = await screen.findByRole("region", { name: "Bản nháp chưa lưu" });
  expect(draft).toHaveTextContent("Còn 1 học sinh chưa lưu từ lần trước");
  // Saving now would record the student as present: the draft is answered first.
  expect(screen.getByRole("button", { name: "Lưu" })).toBeDisabled();
  fireEvent.click(within(draft).getByRole("button", { name: "Khôi phục" }));
  expect(await radio("An", "Vắng không phép")).toBeChecked();
  save();
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]?.marks[0]).toEqual({ student: 11, status: "absent", expected: null });
});

test("signing out with a session not saved says so", async () => {
  const { handler } = sessionApi([student(11, "An"), student(12, "Bình")]);
  await renderApp(PAGE, handler);
  await pick("An", "Vắng không phép");
  const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.click(screen.getByRole("button", { name: "Đăng xuất" }));
  expect(ask.mock.calls[0]?.[0]).toContain(
    "Còn điểm danh hoạt động của 1 học sinh chưa lưu trên máy này",
  );
});

test.each([
  [400, { students: { missing: [13], extra: [] } }, "Chưa lưu: danh sách của buổi vừa thay đổi."],
  [400, { constraint: ["activitymark_open_for_14_days"] }, "Chưa lưu: chỉ điểm danh được đến hết"],
  [400, { constraint: ["activitymark_day_has_come"] }, "Chưa lưu: buổi này chưa đến ngày."],
  [400, { constraint: ["activitymark_activity_live"] }, "Chưa lưu: hoạt động đã hủy."],
  [400, { constraint: ["something_else"] }, "Chưa lưu được điểm danh."],
  [403, { detail: "You do not have permission to perform this action." }, "Bạn không còn quyền"],
  [404, { detail: "Not found." }, "Bạn không còn quyền"],
])("a refusal %i %j is said in words", async (status, body, words) => {
  const { handler, session } = sessionApi([student(11, "An")]);
  await renderApp(PAGE, handler);
  await row("An");
  session.answer = () => ({ status, body });
  save();
  expect(await screen.findByRole("alert")).toHaveTextContent(words);
  expect(screen.queryByText(/^Đã lưu/)).not.toBeInTheDocument();
});

// --- reading -------------------------------------------------------------------------------------

test.each([
  ["a day to come", shiftDay(TODAY, 1), "Buổi này chưa đến ngày nên chưa điểm danh được."],
  ["past 14 days", shiftDay(TODAY, -15), "Đã quá 14 ngày nên chỉ xem được."],
  ["a cancelled activity", TODAY, "Hoạt động đã hủy nên chỉ xem được."],
  ["a cancelled one to come", shiftDay(TODAY, 1), "Hoạt động đã hủy nên chỉ xem được."],
  ["for what the page does not know", TODAY, "Buổi này chỉ xem được."],
])("a sheet that takes no marks says why: %s", async (name, on, words) => {
  const { handler, session } = sessionApi(
    [student(11, "An", { id: 7, status: "excused" }), student(12, "Bình")],
    { can_take: false, on },
  );
  if (name.includes("cancelled")) session.status = "cancelled";
  await renderApp(PAGE, handler);
  expect(await screen.findByText(words)).toBeInTheDocument();
  const [an, binh] = within(screen.getByRole("list", { name: "Học sinh của buổi" })).getAllByRole(
    "listitem",
  );
  expect(an).toHaveTextContent("Vắng có phép");
  expect(binh).toHaveTextContent("Chưa điểm danh");
  expect(screen.queryByRole("radio")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Lưu" })).not.toBeInTheDocument();
});

test("a page open before the day reads the sheet again once it comes, and calls nothing cancelled", async () => {
  vi.useFakeTimers({ now: new Date("2027-01-11T16:50:00Z"), toFake: ["Date"] }); // 23:50 in Vietnam
  const { handler, session } = sessionApi([student(11, "An")], {
    can_take: false,
    on: "2027-01-12",
  });
  await renderApp(PAGE, handler);
  await screen.findByText("Buổi này chưa đến ngày nên chưa điểm danh được.");
  session.over = { can_take: true, on: "2027-01-12" };
  const release = stallReads();
  vi.setSystemTime(new Date("2027-01-11T17:01:00Z")); // 00:01 the next day
  fireEvent(document, new Event("visibilitychange"));
  expect(await screen.findByText("Buổi này chỉ xem được.")).toBeInTheDocument();
  expect(screen.queryByText(/đã hủy/)).not.toBeInTheDocument();
  release();
  expect(await radio("An", "Có mặt")).toBeChecked();
  expect(screen.getByRole("button", { name: "Lưu" })).toBeEnabled();
});

test("a session nobody had a place in, and one that is not the member's, say so", async () => {
  await renderApp(PAGE, sessionApi([]).handler);
  expect(await screen.findByText("Buổi này không có học sinh nào có chỗ.")).toBeInTheDocument();
  cleanup();
  const { handler } = sessionApi([]);
  await renderApp(PAGE, (r) => (r.url.includes("/marks/") ? { status: 403 } : handler(r)));
  expect(await screen.findByRole("alert")).toHaveTextContent("Không mở được bảng điểm danh.");
});
