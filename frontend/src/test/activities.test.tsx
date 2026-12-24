import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { Activity, Registration } from "@/api/activities";
import { shiftDay } from "@/lib/attendance";
import { schoolClock } from "@/lib/timetable";
import { goOffline, ME, renderApp, stallReads } from "./render-app";

afterEach(() => {
  vi.unstubAllGlobals();
});

const role = (name: string, over = {}) => ({
  id: 1,
  role: name,
  school_year: null,
  school_class: null,
  valid_from: "2026-09-01",
  ...over,
});
const can = (action: string, scope: Record<string, unknown>) => ({
  action,
  scopes: [{ access: "write", once_released: false, ...scope }],
});
const BOARD = {
  ...ME,
  role_assignments: [role("principal_board")],
  capabilities: [can("activity.manage", { kind: "school" })],
};
const HOMEROOM = {
  ...ME,
  role_assignments: [role("homeroom_teacher", { school_year: 3, school_class: 5 })],
  capabilities: [can("activity.manage", { kind: "homeroom_class", school_classes: [5] })],
};
const TEACHER = { ...ME, role_assignments: [role("subject_teacher")] };

const TEXT = "Tôi đồng ý cho con tham gia.";
const ACTIVITY = (over: Partial<Activity> = {}): Activity => ({
  id: 1,
  school_year: 3,
  school_class: null,
  class_name: null as unknown as string,
  title: "Hội trại xuân",
  description: "Mang theo nước uống",
  place: "Sân trường",
  capacity: 20,
  grades: [],
  needs_consent: true,
  consent_text: TEXT,
  off_grounds: false,
  registers_until: "2099-01-05",
  lead: 7,
  lead_name: "Thầy Một",
  status: "open",
  cancel_reason: "",
  sessions: [{ id: 4, on: "2099-01-09", starts_at: "08:00:00", ends_at: "11:00:00" }],
  accepted: 18,
  waiting: 3,
  awaiting_consent: 2,
  can_manage: true,
  own_class_only: false,
  revision: "r1",
  ...over,
});
const ROW = (over: Partial<Registration> = {}): Registration => ({
  id: 21,
  student: 11,
  student_name: "Nguyễn An",
  class_name: "7A",
  left: false,
  status: "accepted",
  consent: "given",
  asked_at: "2099-01-01T01:00:00Z",
  ...over,
});

type Write = { method: string; path: string; body: Record<string, unknown> | undefined };

function staff(
  activities: Activity[],
  {
    me = BOARD as unknown,
    rows = [] as Registration[],
    answer = (() => ({ status: 404 })) as (write: Write) => { status: number; body?: unknown },
  } = {},
) {
  const writes: Write[] = [];
  const handler = async (r: Request) => {
    const { pathname } = new URL(r.url);
    if (r.method !== "GET") {
      const text = await r.clone().text();
      const write = {
        method: r.method,
        path: pathname.replace("/api/setup/", ""),
        body: text ? JSON.parse(text) : undefined,
      };
      writes.push(write);
      return answer(write);
    }
    const one = activities.find((a) => pathname === `/api/setup/activities/${a.id}/`);
    if (one) return { status: 200, body: one };
    const replies: Record<string, unknown> = {
      "/api/auth/me/": me,
      "/api/setup/activities/": activities,
      "/api/setup/activities/leads/": [
        { id: 7, name: "Thầy Một" },
        { id: 8, name: "Cô Hai" },
      ],
      "/api/setup/activities/1/registrations/": rows,
      "/api/setup/school-years/": [
        { id: 2, name: "2020-2021", starts_on: "2020-09-01", ends_on: "2021-05-31" },
        { id: 3, name: "2026-2027", starts_on: "2026-09-01", ends_on: "2099-05-31" },
      ],
      "/api/setup/classes/": [
        { id: 5, school_year: 3, grade: 1, name: "7A", room: null },
        { id: 6, school_year: 2, grade: 1, name: "6A", room: null },
      ],
      "/api/setup/grades/": [
        { id: 1, level: 1, number: 7 },
        { id: 2, level: 1, number: 6 },
      ],
      "/api/setup/notices/audiences/": [
        { audience: "homeroom_guardians", school_class: { id: 5, name: "7A" } },
      ],
      "/api/setup/timetable/mine/": [],
    };
    if (pathname in replies) return { status: 200, body: replies[pathname] };
  };
  return { handler, writes };
}

// --- the list ------------------------------------------------------------------------------------

test("the activities are listed by status, with whom they are for and the counts", async () => {
  const { handler } = staff([
    ACTIVITY(),
    ACTIVITY({ id: 2, title: "Bóng đá", status: "draft", class_name: "7A", school_class: 5 }),
    ACTIVITY({
      id: 3,
      title: "Cờ vua",
      grades: [6, 7],
      capacity: null,
      accepted: 4,
      waiting: 0,
      awaiting_consent: 0,
    }),
  ]);
  await renderApp("/activities", handler);
  const open = await screen.findByRole("region", { name: "Đang nhận đăng ký" });
  const [first, second] = within(open).getAllByRole("listitem") as [HTMLElement, HTMLElement];
  expect(first).toHaveTextContent("Hội trại xuân");
  expect(first).toHaveTextContent("Toàn trường");
  expect(first).toHaveTextContent("18/20 chỗ, 3 đang chờ, 2 chờ phụ huynh đồng ý");
  expect(second).toHaveTextContent("Khối 6, 7");
  expect(second).toHaveTextContent("4 học sinh tham gia");
  const draft = screen.getByRole("region", { name: "Bản nháp" });
  expect(within(draft).getByRole("link", { name: "Bóng đá" })).toHaveAttribute(
    "href",
    "/activities/2",
  );
  expect(draft).toHaveTextContent("Lớp 7A");
  expect(screen.queryByRole("region", { name: "Đã hủy" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Thêm hoạt động" })).toBeInTheDocument();
});

test("an empty list, and one that does not load, say so", async () => {
  await renderApp("/activities", staff([]).handler);
  expect(await screen.findByText(/Chưa có hoạt động nào/)).toBeInTheDocument();
  cleanup();
  const { handler } = staff([]);
  const broken = async (r: Request) =>
    r.url.endsWith("/api/setup/activities/") ? { status: 500 } : handler(r);
  await renderApp("/activities", broken);
  expect(await screen.findByRole("alert", {}, { timeout: 9000 })).toHaveTextContent(
    /Không tải được các hoạt động/,
  );
}, 12000);

test("whoever is in charge of one finds it, and makes none", async () => {
  const { handler } = staff([ACTIVITY({ can_manage: false })], { me: TEACHER });
  await renderApp("/activities", handler);
  expect(await screen.findByRole("link", { name: "Hội trại xuân" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Thêm hoạt động" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Hoạt động" })).toBeInTheDocument(); // in the header
});

test("the header has no activities for a teacher without one, nor for a Guardian", async () => {
  await renderApp("/notices", staff([], { me: TEACHER }).handler);
  await screen.findByRole("heading", { name: "Thông báo" });
  expect(screen.queryByRole("link", { name: "Hoạt động" })).not.toBeInTheDocument();
});

// --- making and editing --------------------------------------------------------------------------

const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

async function fillNew() {
  await screen.findByRole("option", { name: "Lớp 7A" });
  type("Tên hoạt động", "Tham quan bảo tàng");
  type("Đăng ký đến hết ngày", "2099-01-05");
  type("Ngày của buổi 1", "2099-01-09");
  type("Bắt đầu buổi 1", "08:00");
  type("Kết thúc buổi 1", "11:00");
  type("Nội dung phụ huynh đồng ý", TEXT);
}

test("the board makes a draft; leaving the grounds always asks for consent", async () => {
  const made = ACTIVITY({ status: "draft" });
  const { handler, writes } = staff([made], { answer: () => ({ status: 201, body: made }) });
  const { history } = await renderApp("/activities/new", handler);
  await fillNew();
  fireEvent.click(screen.getByLabelText(/Cần phụ huynh đồng ý/)); // off
  expect(screen.queryByLabelText("Nội dung phụ huynh đồng ý")).not.toBeInTheDocument();
  fireEvent.click(screen.getByLabelText(/Ra ngoài khuôn viên trường/));
  expect(screen.getByLabelText(/Cần phụ huynh đồng ý/)).toBeChecked();
  expect(screen.getByLabelText(/Cần phụ huynh đồng ý/)).toBeDisabled();
  fireEvent.click(screen.getByLabelText("Khối 7"));
  type("Số chỗ", "30");
  type("Người phụ trách", "8");
  fireEvent.click(screen.getByRole("button", { name: "Lưu bản nháp" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({
    method: "POST",
    path: "activities/",
    body: {
      school_year: 3,
      school_class: null,
      title: "Tham quan bảo tàng",
      description: "",
      place: "",
      capacity: 30,
      grades: [7],
      needs_consent: true,
      consent_text: TEXT,
      off_grounds: true,
      registers_until: "2099-01-05",
      points: 0,
      sessions_needed: null,
      lead: 8,
      sessions: [{ on: "2099-01-09", starts_at: "08:00", ends_at: "11:00" }],
    },
  });
  await waitFor(() => expect(history.location.pathname).toBe("/activities/1"));
});

test("a draft says what taking part is worth, and after how many sessions", async () => {
  const draft = ACTIVITY({ status: "draft", points: 5, sessions_needed: null });
  const { handler, writes } = staff([draft], { answer: () => ({ status: 200, body: draft }) });
  await renderApp("/activities/1", handler);
  expect(await screen.findByText("5 điểm, khi có mặt đủ các buổi")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Sửa" }));
  await screen.findByRole("option", { name: "Cô Hai" });
  expect(screen.getByLabelText("Điểm hoạt động")).toHaveValue("5");
  expect(screen.getByText(/không tự xếp loại rèn luyện/)).toBeInTheDocument();
  type("Điểm hoạt động", "năm");
  fireEvent.click(screen.getByRole("button", { name: "Lưu" }));
  expect(await screen.findByText("Nhập điểm là số nguyên từ 0 đến 10.")).toBeInTheDocument();
  expect(writes).toEqual([]);
  type("Điểm hoạt động", "7");
  type("Số buổi cần có mặt", "1");
  fireEvent.click(screen.getByRole("button", { name: "Lưu" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]?.body).toMatchObject({ points: 7, sessions_needed: 1 });
});

test("an age group is no choice for an activity of the whole School: the server refuses it", async () => {
  const { handler } = staff([]);
  await renderApp("/activities/new", (r) =>
    r.url.endsWith("/api/setup/grades/")
      ? {
          status: 200,
          body: [
            { id: 1, level: 1, number: 7 },
            { id: 2, level: 2, number: 104 },
          ],
        }
      : handler(r),
  );
  const choices = await screen.findByRole("group", { name: "Chỉ các khối" });
  expect(within(choices).getAllByRole("checkbox")).toHaveLength(1);
  expect(within(choices).getByLabelText("Khối 7")).toBeInTheDocument();
});

test("the board does not make one before the Grades are read, which would be for the whole School", async () => {
  const { handler } = staff([]);
  const broken = async (r: Request) =>
    r.url.endsWith("/api/setup/grades/") ? { status: 500 } : handler(r);
  await renderApp("/activities/new", broken);
  await screen.findByText("Đang tải…");
  expect(await screen.findByRole("alert", {}, { timeout: 9000 })).toHaveTextContent(
    /Không tải được dữ liệu để soạn/,
  );
  expect(screen.queryByRole("button", { name: "Lưu bản nháp" })).not.toBeInTheDocument();
}, 12000);

test("a homeroom teacher makes one for the own class, and is in charge unless another is chosen", async () => {
  const made = ACTIVITY({ status: "draft", school_class: 5, class_name: "7A" });
  const { handler, writes } = staff([made], {
    me: HOMEROOM,
    answer: () => ({ status: 201, body: made }),
  });
  await renderApp("/activities/new", handler);
  await fillNew();
  expect(within(screen.getByLabelText("Dành cho")).getAllByRole("option")).toHaveLength(1);
  expect(screen.getByRole("option", { name: "Cô Hai" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Lưu bản nháp" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]?.body).toMatchObject({ school_year: 3, school_class: 5, grades: [] });
  expect(writes[0]?.body).not.toHaveProperty("lead");
});

test("a list that cannot be read again does not take away what was typed", async () => {
  const { handler } = staff([]);
  let down = false;
  const lists = /\/(leads|school-years|classes|grades)\/$/;
  const { queryClient } = await renderApp("/activities/new", (r) =>
    down && lists.test(new URL(r.url).pathname) ? { status: 500 } : handler(r),
  );
  await fillNew();
  const typed = (screen.getByLabelText("Tên hoạt động") as HTMLInputElement).value;
  down = true;
  await queryClient.invalidateQueries();
  expect(queryClient.getQueryState(["activity-leads"])?.status).toBe("error");
  await new Promise((resolve) => setTimeout(resolve, 50)); // the screen hears of it a moment later
  expect(typed).not.toBe("");
  expect(screen.getByLabelText("Tên hoạt động")).toHaveValue(typed);
}, 12000);

test("an open activity is edited without what families agreed to", async () => {
  const activity = ACTIVITY();
  const { handler, writes } = staff([activity], {
    answer: () => ({ status: 200, body: { ...activity, place: "Nhà thi đấu", revision: "r2" } }),
  });
  await renderApp("/activities/1", handler);
  fireEvent.click(await screen.findByRole("button", { name: "Sửa" }));
  expect(document.body).not.toHaveFocus(); // the button is gone, the focus is not
  await screen.findByRole("option", { name: "Cô Hai" });
  expect(screen.queryByLabelText("Dành cho")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Nội dung phụ huynh đồng ý")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Bỏ buổi 1" })).not.toBeInTheDocument();
  type("Địa điểm", "Nhà thi đấu");
  fireEvent.click(screen.getByRole("button", { name: "Lưu" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({
    method: "PATCH",
    path: "activities/1/",
    body: {
      expected: "r1",
      title: "Hội trại xuân",
      description: "Mang theo nước uống",
      place: "Nhà thi đấu",
      capacity: 20,
      registers_until: "2099-01-05",
      lead: 7,
      sessions: [{ id: 4, on: "2099-01-09", starts_at: "08:00:00", ends_at: "11:00:00" }],
    },
  });
  await waitFor(() => expect(screen.queryByLabelText("Địa điểm")).not.toBeInTheDocument());
});

test.each([
  [{ expected: ["changed_meanwhile"] }, /đã được sửa từ lúc bạn mở/, undefined],
  [{ constraint: ["activity_capacity_taken"] }, /không được ít hơn/, "Số chỗ"],
  [{ constraint: ["activity_capacity_1_to_5000"] }, /từ 1 đến 5000/, "Số chỗ"],
  [{ constraint: ["activity_lead_is_staff"] }, /Chọn người khác/, "Người phụ trách"],
  [{ constraint: ["activitysession_ends_after_start"] }, /sau giờ bắt đầu/, undefined],
  [{ constraint: ["activitysession_marked"] }, /đã điểm danh.*không đổi được/, undefined],
  [{ constraint: ["activitysession_semester_open"] }, /Học kỳ đã khóa/, undefined],
])("a refused edit says why: %o", async (body, words, label) => {
  const { handler } = staff([ACTIVITY()], { answer: () => ({ status: 400, body }) });
  await renderApp("/activities/1", handler);
  fireEvent.click(await screen.findByRole("button", { name: "Sửa" }));
  await screen.findByRole("option", { name: "Cô Hai" });
  fireEvent.click(screen.getByRole("button", { name: "Lưu" }));
  expect(await screen.findByText(words)).toBeInTheDocument();
  if (label) expect(screen.getByLabelText(label)).toHaveFocus();
});

test("a failed save is said at once, and the form is held until the activity is read", async () => {
  const { handler } = staff([ACTIVITY()], { answer: () => ({ status: 500 }) });
  await renderApp("/activities/1", handler);
  fireEvent.click(await screen.findByRole("button", { name: "Sửa" }));
  await screen.findByRole("option", { name: "Cô Hai" });
  const release = stallReads();
  type("Địa điểm", "Nhà thi đấu");
  fireEvent.click(screen.getByRole("button", { name: "Lưu" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/Không kết nối/);
  expect(screen.getByRole("button", { name: "Lưu" })).toBeDisabled();
  // It may have been saved: nothing is typed over it, or thrown away, before that is known.
  expect(screen.getByLabelText("Địa điểm")).toBeDisabled();
  expect(screen.getByRole("button", { name: "Hủy" })).toBeDisabled();
  release();
  await waitFor(() => expect(screen.getByRole("button", { name: "Lưu" })).toBeEnabled());
  expect(screen.getByLabelText("Địa điểm")).toHaveValue("Nhà thi đấu");
});

test("offline a new draft fails, saying it may be on the list, and nothing goes later", async () => {
  await renderApp("/activities/new", staff([]).handler);
  await fillNew();
  const tried = goOffline();
  fireEvent.click(screen.getByRole("button", { name: "Lưu bản nháp" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/xem danh sách hoạt động/);
  expect(tried.filter((r) => r.method === "POST").length).toBeLessThanOrEqual(1);
});

// --- its status ----------------------------------------------------------------------------------

test.each([
  ["draft", "Mở đăng ký", "activities/1/open/", "open"],
  ["open", "Đóng đăng ký", "activities/1/close/", "closed"],
] as const)("a %s activity is moved after a question", async (status, name, path, after) => {
  const { handler, writes } = staff([ACTIVITY({ status })], {
    answer: () => ({ status: 200, body: ACTIVITY({ status: after }) }),
  });
  await renderApp("/activities/1", handler);
  fireEvent.click(await screen.findByRole("button", { name }));
  const dialog = await screen.findByRole("dialog");
  expect(writes).toEqual([]);
  fireEvent.click(within(dialog).getByRole("button", { name }));
  await waitFor(() => expect(writes).toEqual([{ method: "POST", path, body: undefined }]));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});

test("cancelling needs a reason, and says that families read it", async () => {
  const { handler, writes } = staff([ACTIVITY()], {
    answer: () => ({
      status: 200,
      body: ACTIVITY({ status: "cancelled", cancel_reason: "Trời mưa" }),
    }),
  });
  await renderApp("/activities/1", handler);
  fireEvent.click(await screen.findByRole("button", { name: "Hủy hoạt động" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent(/phụ huynh.*đọc được lý do/i);
  const send = within(dialog).getByRole("button", { name: "Hủy hoạt động" });
  fireEvent.click(send);
  expect(await within(dialog).findByText("Cần ghi lý do.")).toBeInTheDocument();
  expect(within(dialog).getByLabelText("Lý do")).toHaveFocus();
  expect(writes).toEqual([]);
  fireEvent.change(within(dialog).getByLabelText("Lý do"), { target: { value: " Trời mưa " } });
  fireEvent.click(send);
  await waitFor(() =>
    expect(writes).toEqual([
      { method: "POST", path: "activities/1/cancel/", body: { reason: "Trời mưa" } },
    ]),
  );
});

test("a cancellation whose answer was lost holds its dialog until the activity is read", async () => {
  const { handler } = staff([ACTIVITY()], { answer: () => ({ status: 500 }) });
  await renderApp("/activities/1", handler);
  fireEvent.click(await screen.findByRole("button", { name: "Hủy hoạt động" }));
  const dialog = await screen.findByRole("dialog");
  const release = stallReads();
  fireEvent.change(within(dialog).getByLabelText("Lý do"), { target: { value: "Trời mưa" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Hủy hoạt động" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(/Không kết nối/);
  expect(within(dialog).getByLabelText("Lý do")).toHaveAttribute("readonly");
  expect(within(dialog).getByRole("button", { name: "Quay lại" })).toBeDisabled();
  release();
  await waitFor(() =>
    expect(within(dialog).getByRole("button", { name: "Hủy hoạt động" })).toBeEnabled(),
  );
  expect(within(dialog).getByLabelText("Lý do")).toHaveValue("Trời mưa");
});

test("a cancelled activity shows why, and offers nothing more", async () => {
  const cancelled = ACTIVITY({ status: "cancelled", cancel_reason: "Trời mưa" });
  await renderApp("/activities/1", staff([cancelled], { rows: [ROW()] }).handler);
  expect(await screen.findByText(/Trời mưa/)).toBeInTheDocument();
  await screen.findByText("Nguyễn An");
  for (const name of ["Sửa", "Mở đăng ký", "Đóng đăng ký", "Hủy hoạt động", /^Rút tên/])
    expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
});

test.each([
  ["activity_has_session", /ít nhất một buổi/],
  ["activity_sessions_needed_held", /Số buổi cần có mặt nhiều hơn/],
])("opening an activity that is not ready says what is missing: %s", async (rule, words) => {
  const { handler } = staff([ACTIVITY({ status: "draft", sessions: [] })], {
    answer: () => ({ status: 400, body: { constraint: [rule] } }),
  });
  await renderApp("/activities/1", handler);
  fireEvent.click(await screen.findByRole("button", { name: "Mở đăng ký" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Mở đăng ký" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(words);
});

// --- its participants ----------------------------------------------------------------------------

const ROWS = [
  ROW(),
  ROW({ id: 22, student: 12, student_name: "Trần Bình", consent: "withdrawn" }),
  ROW({ id: 23, student: 13, student_name: "Lê Chi", status: "waiting" }),
  ROW({
    id: 24,
    student: 14,
    student_name: "Phạm Dung",
    status: "awaiting_consent",
    consent: "missing",
  }),
  ROW({ id: 25, student: 15, student_name: "Vũ Em", left: true, class_name: null }),
  ROW({ id: 26, student: 16, student_name: "Đỗ Giang", status: "withdrawn" }),
  // What the queue does with the place of who left.
  ROW({
    id: 27,
    student: 17,
    student_name: "Bùi Hà",
    status: "withdrawn",
    left: true,
    class_name: null,
  }),
];

test("the participants are grouped in words, with the counts above", async () => {
  await renderApp("/activities/1", staff([ACTIVITY()], { rows: ROWS }).handler);
  const list = await screen.findByRole("region", { name: "Học sinh đăng ký" });
  expect(list).toHaveTextContent("18/20 chỗ, 3 đang chờ, 2 chờ phụ huynh đồng ý");
  const group = async (name: RegExp) => within(list).findByRole("list", { name });
  expect(await group(/^Tham gia/)).toHaveTextContent("Nguyễn An");
  expect(await group(/^Tham gia/)).toHaveTextContent(/Trần Bình.*Phụ huynh đã rút lại đồng ý/);
  expect(await group(/^Đang chờ/)).toHaveTextContent("Lê Chi");
  expect(await group(/^Chờ phụ huynh đồng ý/)).toHaveTextContent("Phạm Dung");
  expect(await group(/^Đã rời lớp/)).toHaveTextContent(/Vũ Em.*Bùi Hà/);
  expect(await group(/^Đã rút/)).toHaveTextContent(/^Đỗ Giang[^A-Z]*7A$/);
});

test("a student is taken off with a reason their family reads, and the queue moves", async () => {
  const activities = [ACTIVITY()];
  const { handler, writes } = staff(activities, {
    rows: ROWS,
    answer: () => ({
      status: 200,
      body: [ROW({ status: "removed" }), ROW({ id: 23, student_name: "Lê Chi" })],
    }),
  });
  await renderApp("/activities/1", handler);
  fireEvent.click(await screen.findByRole("button", { name: "Rút tên Nguyễn An" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent(/phụ huynh.*đọc được lý do/i);
  fireEvent.change(within(dialog).getByLabelText("Lý do"), { target: { value: "Trùng lịch" } });
  stallReads();
  fireEvent.click(within(dialog).getByRole("button", { name: "Rút tên" }));
  await waitFor(() =>
    expect(writes).toEqual([
      {
        method: "POST",
        path: "activities/1/registrations/21/remove/",
        body: { reason: "Trùng lịch" },
      },
    ]),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  // From the answer: no read has come back yet.
  const group = (name: RegExp) => screen.getByRole("list", { name });
  expect(group(/^Nhà trường đã rút tên/)).toHaveTextContent("Nguyễn An");
  expect(group(/^Tham gia/)).toHaveTextContent("Lê Chi");
  expect(screen.queryByRole("list", { name: /^Đang chờ/ })).not.toBeInTheDocument();
});

test.each([
  ["with a place", "Nguyễn An", 20, true],
  ["in the queue", "Lê Chi", 20, false],
  ["without a capacity", "Nguyễn An", null, false],
])("taking a student off says who gets the place: %s", async (_, name, capacity, next) => {
  await renderApp("/activities/1", staff([ACTIVITY({ capacity })], { rows: ROWS }).handler);
  fireEvent.click(await screen.findByRole("button", { name: `Rút tên ${name}` }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent(/không tự đăng ký lại được/);
  if (next) expect(dialog).toHaveTextContent(/học sinh tiếp theo/);
  else expect(dialog).not.toHaveTextContent(/học sinh tiếp theo/);
});

test.each([
  [{ status: ["wrong_state"] }, /Học sinh này vừa rút/],
  [{ constraint: ["registration_activity_open"] }, /Hoạt động vừa đổi trạng thái/],
  [{ constraint: ["registration_semester_open"] }, /Học kỳ đã khóa/],
])("a refused removal says why: %o", async (body, words) => {
  const { handler } = staff([ACTIVITY()], {
    rows: ROWS,
    answer: () => ({ status: 400, body }),
  });
  await renderApp("/activities/1", handler);
  fireEvent.click(await screen.findByRole("button", { name: "Rút tên Nguyễn An" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("Lý do"), { target: { value: "Trùng lịch" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Rút tên" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(words);
});

test("whoever only reads it sees the participants, and changes nothing", async () => {
  const activity = ACTIVITY({ can_manage: false, own_class_only: true });
  await renderApp("/activities/1", staff([activity], { me: HOMEROOM, rows: ROWS }).handler);
  expect(await screen.findByText("Nguyễn An")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Sửa" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Rút tên/ })).not.toBeInTheDocument();
  expect(screen.getByText(/chỉ xem được học sinh lớp mình chủ nhiệm/)).toBeInTheDocument();
});

test("a whole list is not called partial, though a student left since it was counted", async () => {
  const activity = ACTIVITY({ can_manage: false });
  await renderApp("/activities/1", staff([activity], { me: TEACHER, rows: ROWS }).handler);
  expect(await screen.findByText("Nguyễn An")).toBeInTheDocument();
  expect(screen.queryByText(/chỉ xem được/)).not.toBeInTheDocument();
});

test("an activity that is not the member's to see says so", async () => {
  await renderApp("/activities/9", staff([ACTIVITY()]).handler);
  expect(await screen.findByRole("alert", {}, { timeout: 9000 })).toHaveTextContent(
    /Không mở được hoạt động/,
  );
}, 12000);

// --- its attendance ------------------------------------------------------------------------------

const TODAY = schoolClock(new Date()).day;
const PAST = [
  { id: 4, on: shiftDay(TODAY, -2), starts_at: "08:00:00", ends_at: "11:00:00" },
  { id: 5, on: TODAY, starts_at: "08:00:00", ends_at: "11:00:00" },
  { id: 6, on: shiftDay(TODAY, 1), starts_at: "08:00:00", ends_at: "11:00:00" },
];

test("whoever takes attendance goes to each session whose day has come", async () => {
  const activity = ACTIVITY({ can_manage: false, sessions: PAST });
  await renderApp("/activities/1", staff([activity], { me: TEACHER }).handler);
  const links = await screen.findAllByRole("link", { name: /^Điểm danh/ });
  expect(links.map((link) => link.getAttribute("href"))).toEqual([
    "/activities/1/sessions/4",
    "/activities/1/sessions/5",
  ]);
});

test("a homeroom teacher who does not run the activity is not sent to its attendance", async () => {
  const activity = ACTIVITY({ can_manage: false, own_class_only: true, sessions: PAST });
  await renderApp("/activities/1", staff([activity], { me: HOMEROOM }).handler);
  await screen.findByText("Chưa có học sinh nào.");
  expect(screen.queryByRole("link", { name: /^Điểm danh/ })).not.toBeInTheDocument();
});

test.each([
  ["a place, once a session's day has come", {}, PAST, true],
  ["a place, before the first session", {}, PAST.slice(2), false],
  ["no place yet", { status: "waiting" as const }, PAST, false],
])("taking a student off says what stops counting: %s", async (_, row, sessions, says) => {
  const { handler } = staff([ACTIVITY({ sessions })], { rows: [ROW(row)] });
  await renderApp("/activities/1", handler);
  fireEvent.click(await screen.findByRole("button", { name: "Rút tên Nguyễn An" }));
  const dialog = await screen.findByRole("dialog");
  const words = "Điểm danh và điểm hoạt động của học sinh ở hoạt động này sẽ không còn được tính.";
  if (says) expect(dialog).toHaveTextContent(words);
  else expect(dialog).not.toHaveTextContent(words);
});

// --- adjusting points ----------------------------------------------------------------------------

/** What the School keeps of An (11) in activity 1: a test changes `has` as a colleague would.
 * Bình (12) has other points of it. No list of a class has either: the term has not begun, say. */
function adjusting({
  me = BOARD as unknown,
  activity = ACTIVITY({ sessions: PAST }),
  answer = (() => ({ status: 404 })) as (write: Write) => { status: number; body?: unknown },
} = {}) {
  const has = { points: 5, sessions_present: 2, sessions_needed: null as number | null };
  const { handler, writes } = staff([activity], {
    me,
    rows: [ROW(), ROW({ id: 22, student: 12, student_name: "Trần Bình" })],
    answer: (write) => answer(write),
  });
  const reads: string[] = [];
  return {
    has,
    writes,
    reads,
    handler: async (r: Request) => {
      const { pathname } = new URL(r.url);
      const row = pathname.match(/activities\/1\/registrations\/(\d+)\/points\/$/)?.[1];
      if (pathname.endsWith("/points/")) reads.push(pathname.replace("/api/setup/", ""));
      if (!row) return handler(r);
      const body =
        row === "22"
          ? { student: 12, sessions_present: 1, sessions_needed: null, points: 3 }
          : { student: 11, ...has };
      return { status: 200, body };
    },
  };
}
const openAdjust = async (name = "Nguyễn An") => {
  fireEvent.click(await screen.findByRole("button", { name: `Sửa điểm ${name}` }));
  return screen.findByRole("dialog");
};
const fillAdjust = async (dialog: HTMLElement, points = "3", reason = "Trưởng nhóm") => {
  fireEvent.change(await within(dialog).findByLabelText("Cộng hoặc trừ"), {
    target: { value: points },
  });
  fireEvent.change(within(dialog).getByLabelText("Lý do"), { target: { value: reason } });
};
const sendAdjust = (dialog: HTMLElement) =>
  within(dialog).getByRole("button", { name: "Lưu điểm" });

test.each([
  ["the board, of the whole School", undefined, ACTIVITY({ sessions: PAST })],
  [
    "a homeroom teacher, of the own class",
    HOMEROOM,
    ACTIVITY({ sessions: PAST, school_class: 5, class_name: "7A" }),
  ],
])(
  "points are added with a reason to the student chosen, over what was shown: %s",
  async (_, me, activity) => {
    const { handler, writes, reads } = adjusting({
      ...(me && { me }),
      activity,
      answer: () => ({ status: 201, body: { student: 11, sessions_present: 2, points: 8 } }),
    });
    await renderApp("/activities/1", handler);
    const dialog = await openAdjust();
    expect(await within(dialog).findByText(/Đang có 5 điểm/)).toBeInTheDocument();
    expect(reads).toEqual(["activities/1/registrations/21/points/"]); // not a class's, by term
    expect(within(dialog).queryByRole("option", { name: "Trừ 6 điểm" })).not.toBeInTheDocument();
    fireEvent.click(sendAdjust(dialog));
    expect(await within(dialog).findByText("Cần chọn số điểm.")).toBeInTheDocument();
    await fillAdjust(dialog, "3", " ");
    fireEvent.click(sendAdjust(dialog));
    expect(await within(dialog).findByText("Cần ghi lý do.")).toBeInTheDocument();
    expect(writes).toEqual([]);
    await fillAdjust(dialog, "3", " Trưởng nhóm ");
    fireEvent.click(sendAdjust(dialog));
    fireEvent.click(sendAdjust(dialog)); // a second press at once
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(writes).toEqual([
      {
        method: "POST",
        path: "activities/1/adjustments/",
        body: { student: 11, points: 3, reason: "Trưởng nhóm", expected: 5 },
      },
    ]);
    expect(screen.getByText("Đã lưu: Nguyễn An có 8 điểm của hoạt động này.")).toBeInTheDocument();
  },
);

test.each([
  ["Primary", null, /có mặt 2 buổi, cần đủ các buổi/],
  ["Preschool", 3, /có mặt 2 buổi, cần ít nhất 3 buổi/],
])(
  "a homeroom teacher of %s adjusts too, and points of 0 say how many sessions are needed",
  async (_, needed, words) => {
    const { handler, has } = adjusting({
      me: HOMEROOM,
      activity: ACTIVITY({ sessions: PAST, school_class: 5, class_name: "1A" }),
    });
    Object.assign(has, { points: 0, sessions_needed: needed });
    await renderApp("/activities/1", (r) =>
      r.url.includes("/api/setup/conduct/") ? { status: 404 } : handler(r),
    );
    const dialog = await openAdjust();
    expect(await within(dialog).findByText(words)).toHaveTextContent("Đang có 0 điểm");
    expect(sendAdjust(dialog)).toBeEnabled();
  },
);

test("another request on its way does not swallow an adjustment", async () => {
  const { handler, writes } = adjusting();
  const { queryClient } = await renderApp("/activities/1", handler);
  const other = { mutationFn: () => new Promise(() => {}) }; // the save of a sheet that was left
  void queryClient.getMutationCache().build(queryClient, other).execute(undefined);
  const dialog = await openAdjust();
  await fillAdjust(dialog);
  fireEvent.click(sendAdjust(dialog));
  await waitFor(() => expect(writes).toHaveLength(1));
});

test("points a colleague changed meanwhile are not adjusted unasked", async () => {
  const api = adjusting({
    answer: () => {
      api.has.points = 7;
      return { status: 400, body: { expected: ["changed_meanwhile"] } };
    },
  });
  await renderApp("/activities/1", api.handler);
  const dialog = await openAdjust();
  await fillAdjust(dialog);
  fireEvent.click(sendAdjust(dialog));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(/Điểm vừa thay đổi/);
  await waitFor(() => expect(within(dialog).getByRole("button", { name: "Đóng" })).toBeEnabled());
  expect(sendAdjust(dialog)).toBeDisabled();
  expect(api.writes).toHaveLength(1);
  expect(screen.queryByText(/^Đã lưu/)).not.toBeInTheDocument();
});

test("points that change under the open dialog stop it: what is sent is over what was shown", async () => {
  const { handler, has, writes } = adjusting();
  const { queryClient } = await renderApp("/activities/1", handler);
  const dialog = await openAdjust();
  await fillAdjust(dialog);
  has.points = 7;
  await queryClient.invalidateQueries();
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(/Điểm vừa thay đổi.*7 điểm/);
  expect(sendAdjust(dialog)).toBeDisabled();
  expect(writes).toEqual([]);
});

test("an adjustment whose answer was lost is not sent twice", async () => {
  const api = adjusting({
    answer: () => {
      api.has.points = 8; // it was saved
      return { status: 502 };
    },
  });
  await renderApp("/activities/1", api.handler);
  const dialog = await openAdjust();
  await fillAdjust(dialog);
  const release = stallReads();
  fireEvent.click(sendAdjust(dialog));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(/Không kết nối/);
  // Until the points are read nobody knows: nothing is sent again, and the dialog stays.
  expect(sendAdjust(dialog)).toBeDisabled();
  expect(within(dialog).getByRole("button", { name: "Đóng" })).toBeDisabled();
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  release();
  await waitFor(() =>
    expect(within(dialog).getByRole("alert")).toHaveTextContent(/Điểm vừa thay đổi.*8 điểm/),
  );
  expect(sendAdjust(dialog)).toBeDisabled();
  expect(api.writes).toHaveLength(1);
  expect(screen.queryByText(/^Đã lưu/)).not.toBeInTheDocument();
});

test("an adjustment that did not arrive is sent again as it was typed", async () => {
  const api = adjusting({ answer: () => ({ status: 503 }) });
  await renderApp("/activities/1", api.handler);
  const dialog = await openAdjust();
  await fillAdjust(dialog);
  fireEvent.click(sendAdjust(dialog));
  await within(dialog).findByRole("alert");
  await waitFor(() => expect(sendAdjust(dialog)).toBeEnabled());
  expect(within(dialog).getByLabelText("Lý do")).toHaveValue("Trưởng nhóm");
  fireEvent.click(sendAdjust(dialog));
  await waitFor(() => expect(api.writes).toHaveLength(2));
  expect(api.writes[1]).toEqual(api.writes[0]);
});

test("the dialog does not close while its request is in flight", async () => {
  let reply!: (answer: { status: number; body: unknown }) => void;
  const api = adjusting();
  const held = new Promise<{ status: number; body: unknown }>((resolve) => (reply = resolve));
  await renderApp("/activities/1", (r) => (r.method === "POST" ? held : api.handler(r)));
  const dialog = await openAdjust();
  await fillAdjust(dialog);
  fireEvent.click(sendAdjust(dialog));
  await waitFor(() => expect(within(dialog).getByRole("button", { name: "Đóng" })).toBeDisabled());
  fireEvent.keyDown(dialog, { key: "Escape" });
  fireEvent.pointerDown(document.body);
  fireEvent.click(within(dialog).getByRole("button", { name: "Đóng" }));
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  reply({ status: 201, body: { student: 11, sessions_present: 2, points: 8 } });
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});

test.each([
  [{ constraint: ["activitypointadjustment_semester_open"] }, /Học kỳ đã khóa/],
  [{ constraint: ["activitypointadjustment_took_part"] }, /chưa có mặt ở buổi nào/],
  [{ constraint: ["activitypointadjustment_not_below_0"] }, /không xuống dưới 0/],
])("a refused adjustment says why: %o", async (body, words) => {
  const { handler } = adjusting({ answer: () => ({ status: 400, body }) });
  await renderApp("/activities/1", handler);
  const dialog = await openAdjust();
  await fillAdjust(dialog);
  fireEvent.click(sendAdjust(dialog));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(words);
});

test("without points, or when they cannot be read, nothing is adjusted", async () => {
  const none = adjusting();
  Object.assign(none.has, { points: 0, sessions_present: 0 });
  await renderApp("/activities/1", none.handler);
  const dialog = await openAdjust();
  expect(await within(dialog).findByText(/chưa có mặt ở buổi nào/)).toBeInTheDocument();
  expect(within(dialog).queryByRole("button", { name: "Lưu điểm" })).not.toBeInTheDocument();
  cleanup();
  const { handler } = adjusting();
  await renderApp("/activities/1", (r) =>
    r.url.includes("/points/") ? { status: 403 } : handler(r),
  );
  const broken = await openAdjust();
  expect(await within(broken).findByRole("alert")).toHaveTextContent(/Không đọc được điểm/);
  expect(within(broken).queryByRole("button", { name: "Lưu điểm" })).not.toBeInTheDocument();
});

test("whoever only takes attendance adjusts no points, and nobody does before the first session", async () => {
  const { handler } = adjusting({ activity: ACTIVITY({ can_manage: false, sessions: PAST }) });
  await renderApp("/activities/1", handler);
  await screen.findByText("Nguyễn An");
  expect(screen.queryByRole("button", { name: /^Sửa điểm/ })).not.toBeInTheDocument();
  cleanup();
  await renderApp("/activities/1", adjusting({ activity: ACTIVITY() }).handler);
  await screen.findByText("Nguyễn An");
  expect(screen.queryByRole("button", { name: /^Sửa điểm/ })).not.toBeInTheDocument();
});
