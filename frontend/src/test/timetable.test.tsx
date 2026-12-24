import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { ME, renderApp } from "./render-app";

afterEach(() => {
  vi.unstubAllGlobals();
});

const PERIOD = {
  id: 1,
  session: "morning",
  number: 1,
  starts_at: "00:00:00",
  ends_at: "23:59:59",
  school_class: 5,
  class_name: "7A",
  subject: 2,
  subject_name: "Toán",
  room: 3,
  room_name: "P101",
};
const LATER = {
  ...PERIOD,
  id: 2,
  number: 2,
  starts_at: "23:59:58",
  ends_at: "23:59:59",
  room_name: null,
};

const ADMIN = {
  ...ME,
  capabilities: [{ action: "school.configure", scopes: [{ kind: "school", access: "write" }] }],
};

function me(r: Request, body: unknown) {
  if (r.url.endsWith("/api/auth/me/")) return { status: 200, body };
}

test("the teacher's home lists today's periods, the current one marked, with no timetable link", async () => {
  await renderApp("/", (r) => {
    if (r.url.endsWith("/api/setup/timetable/mine/")) return { status: 200, body: [PERIOD, LATER] };
    return me(r, ME);
  });
  const list = await screen.findByRole("list", { name: "Các tiết hôm nay" });
  const [first, second] = within(list).getAllByRole("listitem");
  expect(first).toHaveTextContent("7A");
  expect(first).toHaveTextContent("Toán");
  expect(first).toHaveTextContent("P101");
  expect(first).toHaveAttribute("aria-current", "time");
  expect(second).not.toHaveAttribute("aria-current");
  expect(screen.queryByRole("link", { name: "Thời khóa biểu" })).not.toBeInTheDocument();
});

test("a day without periods says so", async () => {
  await renderApp("/", (r) =>
    r.url.endsWith("/api/setup/timetable/mine/") ? { status: 200, body: [] } : me(r, ME),
  );
  expect(await screen.findByText("Hôm nay bạn không có tiết nào.")).toBeInTheDocument();
});

const TOMORROW = new Date(Date.now() + 86_400_000).toLocaleDateString("sv");
const teaches = (id: number, membership: number, valid_from = "2000-01-01") => ({
  id,
  membership,
  role: "subject_teacher",
  school_class: 5,
  subject: 2,
  valid_from,
  valid_to: null,
  status: "active",
});
const SETUP: Record<string, unknown> = {
  "/api/setup/school-years/": [
    { id: 1, name: "2026-2027", starts_on: "2000-01-01", ends_on: "2999-12-31" },
  ],
  "/api/setup/classes/": [
    { id: 5, school_year: 1, grade: 1, name: "7A" },
    { id: 6, school_year: 1, grade: 1, name: "7B" },
  ],
  "/api/setup/grades/": [
    { id: 1, level: 1, number: 7 },
    { id: 2, level: 2, number: 104 },
  ],
  "/api/setup/subjects/": [
    { id: 2, name: "Toán", code: "MATH", is_active: true },
    { id: 3, name: "Âm nhạc", code: "MUS", is_active: true },
  ],
  "/api/setup/rooms/": [{ id: 3, name: "P101", is_active: true }],
  "/api/setup/role-assignments/": [teaches(1, 9), teaches(2, 10), teaches(3, 11, "2999-01-01")],
  "/api/setup/memberships/": [
    { id: 9, display_name: "Cô Hoa", status: "active" },
    { id: 10, display_name: "Thầy Nam", status: "inactive" },
    { id: 11, display_name: "Cô Lan", status: "active" },
  ],
  "/api/setup/bell-periods/": [
    {
      id: 7,
      school_year: 1,
      session: "morning",
      number: 1,
      starts_at: "07:00:00",
      ends_at: "07:45:00",
    },
  ],
  "/api/setup/classes/5/timetable/": [],
  "/api/setup/classes/6/timetable/": [],
};
const TUESDAY = {
  id: 1,
  school_year: 1,
  school_class: 5,
  weekday: 2,
  bell_period: 7,
  subject: 2,
  teacher: 9,
  room: 3,
  valid_from: "2026-09-01",
  valid_to: null,
};

/** The screen for `who`, with `lists` over the setup data; `onSave` answers a saved week. */
function openTimetable(
  who: unknown,
  lists: Record<string, unknown> = {},
  onSave?: (body: unknown) => { status: number; body: unknown },
) {
  return renderApp("/timetable", async (r) => {
    const { pathname, search } = new URL(r.url);
    if (r.method === "POST" && pathname === "/api/setup/classes/5/timetable/")
      return onSave?.(await r.json());
    const all = { ...SETUP, ...lists };
    const key = pathname + search in all ? pathname + search : pathname;
    if (key in all) return { status: 200, body: all[key] };
    return me(r, who);
  });
}

test("the week reads as text, and who may not edit gets no controls in it", async () => {
  const reader = {
    ...ME,
    capabilities: [{ action: "school.configure", scopes: [{ kind: "school", access: "read" }] }],
  };
  await openTimetable(reader, { "/api/setup/classes/5/timetable/": [TUESDAY] });
  const week = await screen.findByRole("table", { name: "Lớp 7A" });
  const [monday, tuesday] = within(week).getAllByRole("cell");
  expect(monday).toHaveTextContent(/^$/);
  expect(tuesday).toHaveTextContent("Toán");
  expect(tuesday).toHaveTextContent("Cô Hoa");
  expect(tuesday).toHaveTextContent("P101");
  expect(within(week).queryByRole("button")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Lưu" })).not.toBeInTheDocument();
});

test("a Preschool class has no timetable: it is not offered, and a year of them alone says so", async () => {
  const nursery = { id: 8, school_year: 1, grade: 2, name: "Mầm" };
  await openTimetable(ADMIN, {
    "/api/setup/classes/": [nursery, ...(SETUP["/api/setup/classes/"] as unknown[])],
  });
  const classes = await screen.findByRole("combobox", { name: "Lớp" });
  await screen.findByRole("table", { name: "Lớp 7A" });
  expect(within(classes).queryByRole("option", { name: "Mầm" })).not.toBeInTheDocument();
  cleanup();
  await openTimetable(ADMIN, { "/api/setup/classes/": [nursery] });
  expect(
    await screen.findByText("Năm học này chỉ có lớp mầm non, không học theo tiết."),
  ).toBeInTheDocument();
});

test("the admin fills a period, and a clash names the other entry and marks the period", async () => {
  const posts: unknown[] = [];
  await openTimetable(ADMIN, { "/api/setup/classes/5/timetable/": [TUESDAY] }, (body) => {
    posts.push(body);
    return {
      status: 400,
      body: {
        constraint: ["timetableentry_teacher_clash"],
        clash: { weekday: 1, bell_period: 7, class: 6, subject: 2, teacher: 9, room: null },
      },
    };
  });

  fireEvent.click(await screen.findByRole("button", { name: "Thứ 2, Sáng 1: trống" }));
  // A subject nobody teaches in this class cannot be saved, so it is named and not offered.
  expect(screen.queryByRole("radio", { name: /Âm nhạc/ })).not.toBeInTheDocument();
  expect(screen.getByText(/Chưa có giáo viên ở lớp này từ .*: Âm nhạc/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("radio", { name: /^Toán/ }));

  // Only active members, and only those whose role has started on the day the week applies from.
  const picker = screen.getByLabelText("Giáo viên");
  const offered = () =>
    within(picker)
      .getAllByRole("option")
      .map((o) => o.textContent);
  expect(offered()).toEqual(["Chọn giáo viên", "Cô Hoa"]);
  expect(picker).toHaveValue("9"); // the only one
  expect(screen.getByLabelText("Phòng")).toHaveValue("3"); // where the class usually sits
  const from = screen.getByLabelText("Áp dụng từ ngày");
  expect(from).toHaveValue(TOMORROW); // never today
  fireEvent.change(from, { target: { value: "2999-06-01" } });
  expect(offered()).toEqual(["Chọn giáo viên", "Cô Hoa", "Cô Lan"]);
  fireEvent.change(from, { target: { value: TOMORROW } });
  expect(screen.getByText("1 tiết đã đổi, chưa lưu.")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Lưu" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Giáo viên đã có tiết vào Thứ 2, Sáng 1: lớp 7B, môn Toán, Cô Hoa.",
  );
  const slot = { bell_period: 7, subject: 2, teacher: 9, room: 3 };
  expect(posts).toEqual([
    {
      valid_from: TOMORROW,
      entries: expect.arrayContaining([
        { weekday: 1, ...slot },
        { weekday: 2, ...slot },
      ]),
    },
  ]);
  const marked = screen.getByRole("button", {
    name: "Thứ 2, Sáng 1: Toán, Cô Hoa, P101, đã đổi, cần sửa",
  });
  expect(marked).toHaveAttribute("aria-invalid", "true");
});

test("two teachers of a subject are not guessed between, and saving asks for the choice", async () => {
  const posts: unknown[] = [];
  await openTimetable(
    ADMIN,
    { "/api/setup/role-assignments/": [teaches(1, 9), teaches(3, 11)] },
    (body) => {
      posts.push(body);
      return { status: 201, body: [] };
    },
  );
  fireEvent.click(await screen.findByRole("button", { name: "Thứ 3, Sáng 1: trống" }));
  fireEvent.click(screen.getByRole("radio", { name: /^Toán/ }));
  expect(screen.getByLabelText("Giáo viên")).toHaveValue("");
  fireEvent.click(screen.getByRole("button", { name: "Lưu" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Chọn giáo viên cho các tiết");
  expect(posts).toHaveLength(0);

  fireEvent.change(screen.getByLabelText("Giáo viên"), { target: { value: "11" } });
  fireEvent.click(screen.getByRole("button", { name: "Lưu" }));
  expect(await screen.findByText(/Đã lưu thời khóa biểu/)).toBeInTheDocument();
  expect(posts).toHaveLength(1);

  fireEvent.click(screen.getByRole("button", { name: "Bỏ tiết này" }));
  expect(screen.getByRole("button", { name: "Thứ 3, Sáng 1: trống, đã đổi" })).toBeInTheDocument();
  expect(screen.getByText("1 tiết đã đổi, chưa lưu.")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Lưu" }));
  await waitFor(() => expect(posts).toHaveLength(2));
  expect(posts[1]).toEqual({ valid_from: TOMORROW, entries: [] });
});

test("changing class asks before dropping unsaved periods", async () => {
  const confirm = vi.fn(() => false);
  vi.stubGlobal("confirm", confirm);
  await openTimetable(ADMIN);
  fireEvent.click(await screen.findByRole("button", { name: "Thứ 2, Sáng 1: trống" }));
  fireEvent.click(screen.getByRole("radio", { name: /^Toán/ }));
  const schoolClass = screen.getByLabelText("Lớp");
  fireEvent.change(schoolClass, { target: { value: "6" } });
  expect(confirm).toHaveBeenCalledOnce();
  expect(schoolClass).toHaveValue("5");
  confirm.mockReturnValue(true);
  fireEvent.change(schoolClass, { target: { value: "6" } });
  expect(await screen.findByRole("table", { name: "Lớp 7B" })).toBeInTheDocument();
});

test("a week that cannot be loaded is said, not left blank", async () => {
  await openTimetable(ADMIN, { "/api/setup/classes/5/timetable/": undefined });
  expect(await screen.findByRole("alert", {}, { timeout: 15_000 })).toHaveTextContent(
    "Không tải được dữ liệu.",
  );
}, 20_000);

test("a week planned for later is the one edited, from its own day", async () => {
  await openTimetable(ADMIN, {
    "/api/setup/classes/5/timetable/?on=2999-12-31": [{ ...TUESDAY, valid_from: "2999-01-05" }],
  });
  expect(
    await screen.findByRole("button", { name: "Thứ 3, Sáng 1: Toán, Cô Hoa, P101" }),
  ).toBeInTheDocument();
  expect(screen.getByLabelText("Áp dụng từ ngày")).toHaveValue("2999-01-05");
  expect(screen.getByText("1 tiết một tuần, áp dụng từ 05/01/2999")).toBeInTheDocument();
});

test("a year that has not started is set up from its first day", async () => {
  await openTimetable(ADMIN, {
    "/api/setup/school-years/": [
      { id: 1, name: "2999-3000", starts_on: "2999-09-01", ends_on: "3000-05-31" },
    ],
    "/api/setup/role-assignments/": [teaches(1, 9, "2999-09-01")],
  });
  expect(await screen.findByLabelText("Áp dụng từ ngày")).toHaveValue("2999-09-01");
  fireEvent.click(screen.getByRole("button", { name: "Thứ 2, Sáng 1: trống" }));
  expect(screen.getByRole("radio", { name: /^Toán/ })).toBeInTheDocument();
});

test("a teacher who no longer teaches the subject has their periods marked", async () => {
  await openTimetable(
    ADMIN,
    {
      "/api/setup/classes/5/timetable/": [TUESDAY],
      "/api/setup/role-assignments/": [teaches(3, 11)],
    },
    () => ({ status: 400, body: { constraint: ["timetableentry_teacher_teaches"] } }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Lưu" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("chưa được phân công");
  expect(
    screen.getByRole("button", { name: "Thứ 3, Sáng 1: Toán, Cô Hoa, P101, cần sửa" }),
  ).toHaveAttribute("aria-invalid", "true");
});

test("with periods refused on two days, a phone shows the day of the one that gets the focus", async () => {
  const [first] = SETUP["/api/setup/bell-periods/"] as object[];
  await openTimetable(ADMIN, {
    "/api/setup/bell-periods/": [
      first,
      { ...first, id: 8, number: 2, starts_at: "07:50:00", ends_at: "08:35:00" },
    ],
    "/api/setup/role-assignments/": [teaches(1, 9), teaches(3, 11)],
  });
  for (const slot of ["Thứ 4, Sáng 2", "Thứ 2, Sáng 1"]) {
    fireEvent.click(await screen.findByRole("button", { name: `${slot}: trống` }));
    const form = await screen.findByRole("dialog", { name: slot });
    fireEvent.click(within(form).getByRole("radio", { name: /^Toán/ }));
    fireEvent.keyDown(form, { key: "Escape" });
    await waitFor(() => expect(form).not.toBeInTheDocument());
  }
  fireEvent.click(screen.getByRole("button", { name: "Lưu" }));
  await screen.findByRole("alert");
  await waitFor(() => expect(document.activeElement).toHaveAccessibleName(/^Thứ 2, Sáng 1/));
  expect(screen.getByRole("button", { name: "Thứ 2" })).toHaveAttribute("aria-pressed", "true");
});

test("leaving the page asks before dropping unsaved periods", async () => {
  const confirm = vi.fn(() => false);
  vi.stubGlobal("confirm", confirm);
  const { history } = await openTimetable(ADMIN);
  fireEvent.click(await screen.findByRole("button", { name: "Thứ 2, Sáng 1: trống" }));
  fireEvent.click(screen.getByRole("radio", { name: /^Toán/ }));
  history.push("/");
  await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
  expect(history.location.pathname).toBe("/timetable");
});
