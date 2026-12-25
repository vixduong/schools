import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { countDrafts } from "@/lib/drafts";
import { shiftDay } from "@/lib/attendance";
import { schoolClock } from "@/lib/timetable";
import { goOffline, ME, type Reply, renderApp, stallReads } from "./render-app";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

const today = () => schoolClock(new Date()).day;
const TODAY = today();
const URL_OF = (on = TODAY, id = 5) => `/api/preschool/classes/${id}/days/${on}/attendance/`;
const PAGE = `/classes/5/days/${TODAY}`;

type Mark = { status: string; arrived_at: string | null; at: string };
type Student = { id: number; name: string; mark: Mark | null; leave: { id: number } | null };

const homeroom = (school_class: number, level_kind = "preschool") => ({
  id: school_class,
  role: "homeroom_teacher",
  school_class,
  level_kind,
});
const subjectTeacher = (level_kind: string) => ({
  id: 90,
  role: "subject_teacher",
  school_class: 7,
  subject: 2,
  level_kind,
});
const own = (...school_classes: number[]) => [
  { kind: "homeroom_class", access: "write", school_classes },
];
const TEACHER = {
  ...ME,
  role_assignments: [homeroom(5)] as object[],
  capabilities: [
    { action: "day_attendance.take", scopes: own(5) },
    { action: "scores.view", scopes: [{ kind: "school", access: "read" }] },
  ],
};

const mark = (
  status = "present",
  arrived_at: string | null = null,
  at = `${TODAY}T07:40:00.123456+07:00`,
) => ({
  status,
  arrived_at,
  at,
});
const child = (id: number, name: string, m: Mark | null = null, leave = false): Student => ({
  id,
  name,
  mark: m,
  leave: leave ? { id: 1 } : null,
});

/** The day of class 5, held as the server would: a test changes `day.students` behind the page. */
function dayApi(students: Student[], over: Record<string, unknown> = {}, me: unknown = TEACHER) {
  const day = { students, on: TODAY, answer: undefined as (() => Reply) | undefined };
  const saves: {
    student: number;
    status: string;
    arrived_at: string | null;
    expected: string | null;
  }[][] = [];
  const sheet = () => ({
    school_class: 5,
    class_name: "Mầm",
    on: day.on,
    can_take: true,
    students: day.students,
    ...over,
  });
  const handler = async (r: Request): Promise<Reply | undefined> => {
    const { pathname } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: me };
    if (pathname === "/api/setup/timetable/mine/") return { status: 200, body: [] };
    if (pathname !== URL_OF(day.on)) return;
    if (r.method !== "PUT") return { status: 200, body: sheet() };
    const { marks } = await r.clone().json();
    saves.push(marks);
    if (day.answer) return day.answer();
    day.students = day.students.map((s) => {
      const sent = marks.find((m: { student: number }) => m.student === s.id);
      return { ...s, mark: mark(sent.status, sent.arrived_at, `${TODAY}T08:00:00.654321+07:00`) };
    });
    return { status: 200, body: sheet() };
  };
  return { day, saves, handler };
}

const row = (name: string) => screen.findByRole("group", { name });
const pick = async (name: string, label: string) =>
  fireEvent.click(within(await row(name)).getByRole("radio", { name: label }));
const save = () => fireEvent.click(screen.getByRole("button", { name: "Lưu" }));

// --- taking the day ------------------------------------------------------------------------------

test("a day not taken starts present, or with leave where one is approved, and saves every child", async () => {
  const { handler, saves } = dayApi([child(11, "Bông"), child(12, "Cún", null, true)]);
  await renderApp(PAGE, handler);
  expect(within(await row("Bông")).getByRole("radio", { name: "Có mặt" })).toBeChecked();
  const cun = await row("Cún");
  expect(within(cun).getByRole("radio", { name: "Vắng có phép" })).toBeChecked();
  expect(within(cun).getByText("Có đơn")).toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent("Chưa lưu 2 trẻ.");
  save();
  expect(await screen.findByText(/^Đã lưu lúc \d\d:\d\d\.$/)).toBeInTheDocument();
  expect(saves).toEqual([
    [
      { student: 11, status: "present", arrived_at: null, expected: null },
      { student: 12, status: "absent_excused", arrived_at: null, expected: null },
    ],
  ]);
  expect(screen.getByRole("button", { name: "Lưu" })).toBeDisabled();
});

test("one tap notes the time of arrival by the School's clock; absent takes it off", async () => {
  // 00:20 on the 13th in Vietnam, still the 12th in UTC.
  vi.useFakeTimers({ now: new Date("2027-01-12T17:20:00Z"), toFake: ["Date"] });
  const { handler, saves, day } = dayApi([child(11, "Bông"), child(12, "Cún")]);
  day.on = "2027-01-13";
  await renderApp("/classes/5/days/2027-01-13", handler);
  const bong = await row("Bông");
  fireEvent.click(within(bong).getByRole("button", { name: "Đến lúc này, Bông" }));
  expect(screen.getByLabelText("Giờ đến, Bông")).toHaveValue("00:20");
  fireEvent.click(within(await row("Cún")).getByRole("button", { name: "Đến lúc này, Cún" }));
  fireEvent.change(screen.getByLabelText("Giờ đến, Cún"), { target: { value: "07:05" } });
  await pick("Bông", "Vắng không phép");
  expect(screen.queryByLabelText("Giờ đến, Bông")).not.toBeInTheDocument();
  save();
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]).toEqual([
    { student: 11, status: "absent_unexcused", arrived_at: null, expected: null },
    { student: 12, status: "present", arrived_at: "07:05", expected: null },
  ]);
});

test("a day before today takes a typed time, not the time now", async () => {
  const yesterday = shiftDay(TODAY, -1);
  const { handler, day } = dayApi([child(11, "Bông")]);
  day.on = yesterday;
  await renderApp(`/classes/5/days/${yesterday}`, handler);
  const bong = await row("Bông");
  expect(within(bong).getByLabelText("Giờ đến, Bông")).toBeInTheDocument();
  expect(within(bong).queryByRole("button")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Ngày sau" })).toHaveAttribute("href", PAGE);
  expect(screen.getByRole("link", { name: "Ngày trước" })).toHaveAttribute(
    "href",
    `/classes/5/days/${shiftDay(TODAY, -2)}`,
  );
});

test("a page left open past midnight is no longer today, and notes no arrival on the day before", async () => {
  vi.useFakeTimers({ now: new Date("2027-01-11T16:50:00Z"), toFake: ["Date"] }); // 23:50 in Vietnam
  const { handler, saves, day } = dayApi([child(11, "Bông")]);
  day.on = "2027-01-11";
  await renderApp("/classes/5/days/2027-01-11", handler);
  const now = within(await row("Bông")).getByRole("button", { name: "Đến lúc này, Bông" });
  expect(screen.getByText(/Hôm nay, /)).toBeInTheDocument();
  vi.setSystemTime(new Date("2027-01-12T00:30:00Z")); // 07:30 the next day
  // Tapped before the page has noticed: the time is asked for, not made up.
  fireEvent.click(now);
  expect(screen.getByLabelText("Giờ đến, Bông")).toHaveValue("");
  fireEvent(document, new Event("visibilitychange"));
  expect(screen.queryByText(/Hôm nay, /)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Đến lúc này, Bông" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Ngày sau" })).toBeInTheDocument();
  save();
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]?.[0]).toMatchObject({ status: "present", arrived_at: null });
});

test("absent by mistake and back to present keeps the time, saved or typed", async () => {
  const { handler } = dayApi([
    child(11, "Bông", mark("present", "07:15:00")),
    child(12, "Cún"),
    child(13, "Dâu", mark("present", "07:20:00")),
  ]);
  await renderApp(PAGE, handler);
  await pick("Bông", "Vắng có phép");
  await pick("Bông", "Có mặt");
  expect(screen.getByLabelText("Giờ đến, Bông")).toHaveValue("07:15");
  fireEvent.click(screen.getByRole("button", { name: "Đến lúc này, Cún" }));
  fireEvent.change(screen.getByLabelText("Giờ đến, Cún"), { target: { value: "07:05" } });
  await pick("Cún", "Vắng không phép");
  await pick("Cún", "Có mặt");
  expect(screen.getByLabelText("Giờ đến, Cún")).toHaveValue("07:05");
  // A time taken off stays off.
  fireEvent.click(screen.getByRole("button", { name: "Bỏ giờ, Dâu" }));
  await pick("Dâu", "Vắng có phép");
  await pick("Dâu", "Có mặt");
  expect(screen.queryByLabelText("Giờ đến, Dâu")).not.toBeInTheDocument();
  // Also when the page was opened again in between.
  await pick("Bông", "Vắng có phép");
  cleanup();
  await renderApp(PAGE, handler);
  fireEvent.click(await screen.findByRole("button", { name: "Khôi phục" }));
  await pick("Bông", "Có mặt");
  expect(screen.getByLabelText("Giờ đến, Bông")).toHaveValue("07:15");
});

test("a time typed by half is shown again, not saved as no time", async () => {
  const { handler, saves } = dayApi([child(11, "Bông"), child(12, "Cún")]);
  await renderApp(PAGE, handler);
  await row("Cún");
  fireEvent.click(screen.getByRole("button", { name: "Đến lúc này, Cún" }));
  const time = screen.getByLabelText<HTMLInputElement>("Giờ đến, Cún");
  fireEvent.change(time, { target: { value: "" } });
  // What a browser says of "07:--", which jsdom cannot hold.
  const validity = vi.spyOn(time, "validity", "get");
  validity.mockReturnValue({ ...time.validity, badInput: true });
  save();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(saves).toHaveLength(0);
  expect(time).toHaveFocus();
  validity.mockRestore();
  save();
  await waitFor(() => expect(saves).toHaveLength(1));
});

test("a correction sends the marks nobody touched as they were read", async () => {
  const at = `${TODAY}T07:41:09.000001+07:00`;
  const { handler, saves } = dayApi([
    child(11, "Bông", mark("present", "07:15:30", at)),
    child(12, "Cún", mark()),
  ]);
  await renderApp(PAGE, handler);
  await row("Bông");
  expect(screen.getByRole("status")).toHaveTextContent("Đã điểm danh.");
  expect(screen.getByRole("button", { name: "Lưu" })).toBeDisabled();
  await pick("Cún", "Vắng có phép");
  expect(screen.getByRole("status")).toHaveTextContent("Chưa lưu 1 trẻ.");
  save();
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]).toEqual([
    { student: 11, status: "present", arrived_at: "07:15:30", expected: at },
    { student: 12, status: "absent_excused", arrived_at: null, expected: mark().at },
  ]);
});

// --- two teachers --------------------------------------------------------------------------------

test("another teacher's mark, read before the save, is not saved over without a choice", async () => {
  const { handler, saves, day } = dayApi([child(11, "Bông"), child(12, "Cún")]);
  const { queryClient } = await renderApp(PAGE, handler);
  await pick("Bông", "Vắng không phép");
  day.students = [
    child(11, "Bông", mark("present", "07:10:00")),
    child(12, "Cún", mark("absent_excused")),
  ];
  await queryClient.invalidateQueries();
  // Cún was not touched: it follows the server. Bông asks.
  expect(within(await row("Cún")).getByRole("radio", { name: "Vắng có phép" })).toBeChecked();
  expect(await screen.findByText(/Người khác đã lưu: Có mặt, đến lúc 07:10/)).toBeInTheDocument();
  save();
  await new Promise((resolve) => setTimeout(resolve, 50)); // long enough for a save to go out
  expect(saves).toHaveLength(0);
  expect(screen.getByRole("status")).toHaveTextContent("1 trẻ cần xem lại.");
  const keep = screen.getByRole("button", { name: "Giữ của tôi, Bông" });
  keep.focus();
  fireEvent.click(keep);
  expect(within(await row("Bông")).getByRole("radio", { name: "Vắng không phép" })).toHaveFocus();
  save();
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]?.[0]).toEqual({
    student: 11,
    status: "absent_unexcused",
    arrived_at: null,
    expected: mark().at,
  });
  expect(saves).toHaveLength(1);
});

test("typing again does not move the mark a change is against: the conflict stays", async () => {
  const first = `${TODAY}T07:01:00.000001+07:00`;
  const { handler, saves, day } = dayApi([child(11, "Bông", mark("present", null, first))]);
  const { queryClient } = await renderApp(PAGE, handler);
  await pick("Bông", "Vắng không phép");
  day.students = [child(11, "Bông", mark("absent_excused"))];
  await queryClient.invalidateQueries();
  await screen.findByText(/Người khác đã lưu: Vắng có phép/);
  // Changed again, it is still typed against the first mark: the conflict stays.
  await pick("Bông", "Có mặt");
  expect(screen.getByText(/Người khác đã lưu: Vắng có phép/)).toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent("1 trẻ cần xem lại.");
  save();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(saves).toHaveLength(0);
});

test("a save another teacher was ahead of is refused, names the child and offers theirs", async () => {
  const { handler, saves, day } = dayApi([child(11, "Bông"), child(12, "Cún")]);
  await renderApp(PAGE, handler);
  await pick("Bông", "Vắng không phép");
  day.answer = () => {
    day.students = [child(11, "Bông", mark("absent_excused")), child(12, "Cún", mark())];
    return { status: 400, body: { marks: [{ student: 11, code: "changed_meanwhile" }] } };
  };
  save();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Chưa lưu: người khác vừa điểm danh Bông.",
  );
  await screen.findByRole("button", { name: "Dùng điểm danh đang có, Bông" });
  await waitFor(async () =>
    expect(within(await row("Bông")).getByRole("radio", { name: "Vắng không phép" })).toHaveFocus(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Dùng điểm danh đang có, Bông" }));
  expect(within(await row("Bông")).getByRole("radio", { name: "Vắng có phép" })).toBeChecked();
  expect(within(await row("Bông")).getByRole("radio", { name: "Vắng có phép" })).toHaveFocus();
  expect(screen.getByRole("status")).toHaveTextContent("Đã điểm danh.");
  expect(saves).toHaveLength(1);
});

// --- failures ------------------------------------------------------------------------------------

test("a failed save is said at once, and the form is held until the day is read again", async () => {
  const { handler, day } = dayApi([child(11, "Bông"), child(12, "Cún")]);
  await renderApp(PAGE, handler);
  await pick("Bông", "Vắng không phép");
  day.answer = () => ({ status: 503 });
  const release = stallReads();
  save();
  expect(await screen.findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  expect(screen.getByRole("button", { name: "Lưu" })).toBeDisabled();
  expect(within(await row("Bông")).getByRole("radio", { name: "Có mặt" })).toBeDisabled();
  expect(screen.queryByText(/Đã lưu|Đã điểm danh/)).not.toBeInTheDocument();
  release();
  await waitFor(() => expect(screen.getByRole("button", { name: "Lưu" })).toBeEnabled());
  expect(within(await row("Bông")).getByRole("radio", { name: "Vắng không phép" })).toBeChecked();
  expect(screen.getByRole("alert")).toBeInTheDocument();
});

test("after a failed save only the first reading holds the form, not every later one", async () => {
  const { handler, day } = dayApi([child(11, "Bông")]);
  const { queryClient } = await renderApp(PAGE, handler);
  await pick("Bông", "Vắng không phép");
  day.answer = () => ({ status: 503 });
  save();
  await screen.findByRole("alert");
  await waitFor(() => expect(screen.getByRole("button", { name: "Lưu" })).toBeEnabled());
  const release = stallReads();
  void queryClient.invalidateQueries({ queryKey: ["preschool", "day"] }); // as every 5 minutes
  await waitFor(() => expect(queryClient.isFetching({ queryKey: ["preschool", "day"] })).toBe(1));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.getByRole("button", { name: "Lưu" })).toBeEnabled();
  release();
});

test("a save whose answer was lost reads as saved once the day is read again", async () => {
  const { handler, day } = dayApi([child(11, "Bông"), child(12, "Cún")]);
  await renderApp(PAGE, handler);
  await pick("Bông", "Vắng không phép");
  day.answer = () => {
    day.students = [child(11, "Bông", mark("absent_unexcused")), child(12, "Cún", mark())];
    return { status: 502 };
  };
  save();
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Đã điểm danh."));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(countDrafts(ME.account.id)).toBe(0);
});

test("offline a save fails at once; what was typed is offered on the next visit", async () => {
  const { handler, saves } = dayApi([child(11, "Bông"), child(12, "Cún")]);
  await renderApp(PAGE, handler);
  await pick("Bông", "Vắng không phép");
  goOffline();
  save();
  expect(await screen.findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  // The read is paused: it does not hold the form.
  await waitFor(() => expect(screen.getByRole("button", { name: "Lưu" })).toBeEnabled());
  cleanup();

  const { onlineManager } = await import("@tanstack/react-query");
  onlineManager.setOnline(true);
  await renderApp(PAGE, handler);
  const draft = await screen.findByRole("region", { name: "Bản nháp chưa lưu" });
  expect(draft).toHaveTextContent("Còn 1 trẻ chưa lưu từ lần trước");
  // Saving now would record the child as present: the draft is answered first.
  expect(screen.getByRole("button", { name: "Lưu" })).toBeDisabled();
  fireEvent.click(within(draft).getByRole("button", { name: "Khôi phục" }));
  expect(within(await row("Bông")).getByRole("radio", { name: "Vắng không phép" })).toBeChecked();
  save();
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]?.[0]).toMatchObject({ student: 11, status: "absent_unexcused" });
});

test("signing out with a day not saved says so", async () => {
  const { handler } = dayApi([child(11, "Bông"), child(12, "Cún")]);
  await renderApp(PAGE, handler);
  await pick("Bông", "Vắng không phép");
  const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.click(screen.getByRole("button", { name: "Đăng xuất" }));
  expect(ask.mock.calls[0]?.[0]).toContain("Còn điểm danh của 1 trẻ chưa lưu");
});

test.each([
  [400, { students: { missing: [13], extra: [] } }, "Chưa lưu: danh sách lớp vừa thay đổi."],
  [400, { on: ["more_than_7_days_ago"] }, "Chưa lưu: chỉ điểm danh được đến hết 7 ngày sau"],
  [400, { constraint: ["dayattendance_rules"] }, "Chưa lưu được điểm danh."],
  [403, { detail: "You do not have permission to perform this action." }, "Bạn không còn quyền"],
])("a refusal %i %j is said in words", async (status, body, words) => {
  const { handler, day } = dayApi([child(11, "Bông")]);
  await renderApp(PAGE, handler);
  await row("Bông");
  day.answer = () => ({ status, body });
  save();
  expect(await screen.findByRole("alert")).toHaveTextContent(words);
});

// --- reading -------------------------------------------------------------------------------------

test("whoever may not save reads the marks, and a child without one is not shown as present", async () => {
  const { handler } = dayApi([child(11, "Bông", mark("present", "07:15:00")), child(12, "Cún")], {
    can_take: false,
  });
  await renderApp(PAGE, handler);
  const list = await screen.findByRole("list", { name: "Trẻ trong lớp" });
  const [bong, cun] = within(list).getAllByRole("listitem");
  expect(bong).toHaveTextContent("Có mặt, đến lúc 07:15");
  expect(cun).toHaveTextContent("Chưa điểm danh");
  expect(screen.queryByRole("radio")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Lưu" })).not.toBeInTheDocument();
  expect(screen.getByText("Bạn chỉ xem được bảng điểm danh này.")).toBeInTheDocument();
});

test.each([
  [{ status: 200, body: undefined }, "Lớp chưa có trẻ nào vào ngày này."],
  [{ status: 400, body: { school_class: ["not_preschool"] } }, "Lớp này điểm danh theo từng tiết."],
  [{ status: 400, body: { on: ["outside_school_year"] } }, "Ngày này nằm ngoài năm học của lớp."],
  [{ status: 403 }, "Không mở được bảng điểm danh."],
])("a page without a sheet says why (%#)", async (reply, words) => {
  const { handler } = dayApi([]);
  await renderApp(PAGE, (r) =>
    reply.status !== 200 && new URL(r.url).pathname === URL_OF() ? reply : handler(r),
  );
  expect(await screen.findByText(new RegExp(words))).toBeInTheDocument();
});

// --- the home and the header ---------------------------------------------------------------------

const menu = () => screen.getByRole("navigation", { name: "Chính" });

test("the home of a Preschool teacher is the class of the day, without periods or scores", async () => {
  const { handler } = dayApi([child(11, "Bông"), child(12, "Cún")]);
  const { calls } = await renderApp("/", handler);
  const take = await screen.findByRole("link", { name: "Điểm danh lớp Mầm" });
  expect(take).toHaveAttribute("href", PAGE);
  expect(screen.getByText("Chưa điểm danh")).toBeInTheDocument();
  expect(within(menu()).queryByRole("link", { name: "Sổ điểm" })).not.toBeInTheDocument();
  expect(screen.queryByText("Hôm nay bạn không có tiết nào.")).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: /chủ nhiệm/ })).not.toBeInTheDocument();
  // Neither is asked: both refuse a Preschool class.
  expect(calls.some((r) => /conduct|traits/.test(r.url))).toBe(false);
});

test("the home says the result of a day taken, and who is still without a mark", async () => {
  const { handler, day } = dayApi([
    child(11, "Bông", mark()),
    child(12, "Cún", mark("absent_excused")),
  ]);
  const { queryClient } = await renderApp("/", handler);
  expect(await screen.findByText("Vắng 1")).toBeInTheDocument();
  day.students = [...day.students, child(13, "Dâu")];
  await queryClient.invalidateQueries();
  expect(await screen.findByText("Còn 1 trẻ chưa điểm danh")).toBeInTheDocument();
});

test("outside the School year the home says so", async () => {
  const { handler } = dayApi([]);
  await renderApp("/", (r) =>
    new URL(r.url).pathname === URL_OF()
      ? { status: 400, body: { on: ["outside_school_year"] } }
      : handler(r),
  );
  expect(
    await screen.findByText("Hôm nay nằm ngoài năm học của lớp chủ nhiệm."),
  ).toBeInTheDocument();
});

test("a teacher of music in Preschool classes alone sees no gradebook either", async () => {
  const me = {
    ...TEACHER,
    role_assignments: [subjectTeacher("preschool")],
    capabilities: [
      { action: "scores.enter", scopes: [{ kind: "teaching_pair", access: "write" }] },
    ],
  };
  const { handler } = dayApi([], {}, me);
  const { calls } = await renderApp("/", handler);
  // Who leads no class has nothing else to see here.
  expect(await screen.findByText("Hôm nay bạn không có tiết nào.")).toBeInTheDocument();
  expect(within(menu()).queryByRole("link", { name: "Sổ điểm" })).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Hồ sơ khác của cô" })).not.toBeInTheDocument();
  expect(calls.some((r) => r.url.includes("/gradebooks/mine/"))).toBe(false);
});

test.each([
  ["a second homeroom class of another Level", [homeroom(5), homeroom(6, "primary")]],
  ["a subject in a class of another Level", [homeroom(5), subjectTeacher("lower_secondary")]],
  ["another role", [homeroom(5), { id: 91, role: "subject_group_leader", level_kind: null }]],
])("the gradebook stays for a Preschool teacher with %s", async (_, role_assignments) => {
  const { handler } = dayApi([child(11, "Bông")], {}, { ...TEACHER, role_assignments });
  await renderApp("/", handler);
  await screen.findByRole("link", { name: "Điểm danh lớp Mầm" });
  expect(await screen.findByText("Hôm nay bạn không có tiết nào.")).toBeInTheDocument();
  expect(within(menu()).getByRole("link", { name: "Sổ điểm" })).toBeInTheDocument();
});

test("a homeroom class of another Level is not asked for its day", async () => {
  const { handler } = dayApi([], {}, { ...TEACHER, role_assignments: [homeroom(6, "primary")] });
  const { calls } = await renderApp("/", handler);
  expect(await screen.findByRole("link", { name: "Chuyên cần lớp chủ nhiệm" })).toBeInTheDocument();
  expect(calls.some((r) => r.url.includes("/api/preschool/"))).toBe(false);
});

test("a day the home cannot read is said, without the pages of another Level", async () => {
  const { handler } = dayApi([]);
  await renderApp("/", (r) =>
    new URL(r.url).pathname === URL_OF() ? { status: 500 } : handler(r),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Không tải được điểm danh lớp chủ nhiệm.",
  );
  expect(screen.queryByRole("link", { name: /chủ nhiệm/ })).not.toBeInTheDocument();
});
