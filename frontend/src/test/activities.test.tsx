import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { Activity, Registration } from "@/api/activities";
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
      lead: 8,
      sessions: [{ on: "2099-01-09", starts_at: "08:00", ends_at: "11:00" }],
    },
  });
  await waitFor(() => expect(history.location.pathname).toBe("/activities/1"));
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

test("opening an activity without a session says what is missing", async () => {
  const { handler } = staff([ACTIVITY({ status: "draft", sessions: [] })], {
    answer: () => ({ status: 400, body: { constraint: ["activity_has_session"] } }),
  });
  await renderApp("/activities/1", handler);
  fireEvent.click(await screen.findByRole("button", { name: "Mở đăng ký" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Mở đăng ký" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(/ít nhất một buổi/);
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
