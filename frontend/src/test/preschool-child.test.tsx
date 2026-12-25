import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { ChildMedicine, DayPermission } from "@/api/portal";
import type { HandOver, HealthNote } from "@/api/preschool";
import { mondayOf, shiftDay, viDate } from "@/lib/attendance";
import { BLANK, healthNote, TODAY } from "./class-day-fixtures";
import { chooseChild, goOffline, ME, type Reply, renderApp } from "./render-app";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

type Kid = { id: number; name: string; form: string; class_name: string | null; left: boolean };
const kid = (id: number, name: string, over: Partial<Kid> = {}): Kid => ({
  id,
  name,
  form: "preschool",
  class_name: "Mầm",
  left: false,
  ...over,
});
const BONG = kid(11, "Bông");
const CUN = kid(12, "Cún");
const TI = kid(13, "Tí", { form: "primary", class_name: "2A" });
const linked = (action: string) => ({
  action,
  scopes: [{ kind: "linked", access: "write", students: [11, 12, 13] }],
});
const GUARDIAN = {
  ...ME,
  capabilities: ["medicine.request", "pickup.manage", "child_health.propose"].map(linked),
};
const MONDAY = mondayOf(TODAY);
const request = (over: Partial<ChildMedicine> = {}): ChildMedicine => ({
  id: 40,
  from_on: TODAY,
  to_on: TODAY,
  medicine: "Siro ho",
  dose: "5 ml",
  when_to_give: "Sau bữa trưa",
  status: "open",
  withdrawn_at: null,
  in_force: true,
  given: [],
  ...over,
});
const giving = (was_given: boolean) => ({
  id: 60,
  on: TODAY,
  time: "11:30:00",
  was_given,
  note: "",
  corrects: was_given ? null : 59,
  corrected: !was_given,
  by_name: "Cô Mai",
});
const handed = (over: Partial<HandOver> = {}): HandOver => ({
  id: 80,
  on: TODAY,
  time: "16:05:00",
  kind: "collector",
  name: "Bà Sáu",
  by_name: "Cô Mai",
  was_handed_over: true,
  corrects: null,
  ...over,
});
const permission = (over: Partial<DayPermission> = {}): DayPermission => ({
  id: 61,
  on: TODAY,
  name: "Chú Tư",
  phone: "0987654322",
  given_by_name: "Chị Hoa",
  used: false,
  ask_the_school: false,
  ...over,
});
const activity = (over: Record<string, unknown> = {}, left = false) => ({
  id: 1,
  title: "Hội trại",
  description: "",
  place: "",
  class_name: null,
  status: "open",
  cancel_reason: "",
  capacity: null,
  places_left: null,
  registers_until: "2099-01-05",
  needs_consent: true,
  consent_text: "Đồng ý",
  consent_text_sha256: "sha",
  sessions: [{ id: 1, on: "2099-01-09", starts_at: "08:00:00", ends_at: "11:00:00" }],
  registration: {
    status: "awaiting_consent",
    reason: "",
    queue_place: null,
    consent: null,
    left,
    sessions_present: 0,
    points: 0,
  },
  ...over,
});
const YEARS = [
  { id: 2, name: "2026-2027" },
  { id: 1, name: "2025-2026" },
];

/** The portal of a Guardian. Every answer about a child names them, so that one shown for another
 * is seen; a test changes `home` behind the page. */
function homeApi(children: Kid[] = [BONG, CUN]) {
  const home = {
    medicine: {} as Record<number, ChildMedicine[]>,
    notes: {} as Record<number, HealthNote[]>,
    handovers: {} as Record<number, HandOver[]>,
    permissions: {} as Record<number, DayPermission[]>,
    activities: {} as Record<number, unknown[]>,
    notices: [] as unknown[],
    years: { 11: YEARS, 12: YEARS } as Record<number, typeof YEARS>,
    on: TODAY,
    mark: { status: "present", arrived_at: null } as unknown,
    menu: { [MONDAY]: "Cháo gà" } as Record<string, string>, // by its Monday
    answer: undefined as
      | ((path: string, method: string) => Reply | undefined | Promise<Reply | undefined>)
      | undefined,
  };
  const handler = async (r: Request): Promise<Reply | undefined> => {
    const { pathname: path, searchParams } = new URL(r.url);
    const reply = await home.answer?.(path + new URL(r.url).search, r.method);
    if (reply) return reply;
    if (path === "/api/auth/me/") return { status: 200, body: GUARDIAN };
    if (path === "/api/portal/children/") return { status: 200, body: children };
    if (path === "/api/setup/leave-requests/children/")
      return { status: 200, body: children.filter((c) => !c.left) };
    if (path === "/api/setup/leave-requests/") return { status: 200, body: [] };
    if (path === "/api/setup/notices/") return { status: 200, body: home.notices };
    const id = Number(path.split("/")[4]);
    const name = children.find((c) => c.id === id)?.name;
    const by_name = "Cô Mai";
    const list = (body: unknown[]) => ({ status: 200, body });
    if (path.endsWith("/today/"))
      return { status: 200, body: { on: home.on, periods: [], day_attendance: home.mark } };
    if (path.endsWith("/activities/")) return list(home.activities[id] ?? []);
    if (path.endsWith("/medicine/")) return list(home.medicine[id] ?? []);
    if (path.endsWith("/handovers/")) return list(home.handovers[id] ?? []);
    if (path.endsWith("/day-permissions/")) return list(home.permissions[id] ?? []);
    if (path.endsWith("/collectors/"))
      return list([
        {
          id: 50 + id,
          name: `Bà của ${name}`,
          relation: "Bà",
          phone: "0987654321",
          has_photo: false,
          from_on: TODAY,
          added_by_name: "Chị Hoa",
          added_by: "guardian",
          ask_the_school: false,
        },
      ]);
    if (path.endsWith("/days/")) {
      const log = {
        ...BLANK,
        at: `${TODAY}T09:00:00Z`,
        by_name,
        corrected: false,
        note: `Nhật ký của ${name}`,
      };
      const day = { on: TODAY, log, health_notes: home.notes[id] ?? [] };
      return { status: 200, body: { month: TODAY.slice(0, 7), days: [day] } };
    }
    if (path.endsWith("/health/")) {
      const condition = {
        id: 20,
        kind: "allergy",
        what: `trứng của ${name}`,
        what_to_do: "",
        from_on: TODAY,
        proposed: false,
        ended_on: null,
      };
      return { status: 200, body: { conditions: [condition], growth: [] } };
    }
    const years = home.years[id] ?? [];
    const year = Number(searchParams.get("year")) || (years[0]?.id ?? null);
    if (path.endsWith("/observations/")) {
      const assessments = [{ domain: "language", text: "Nói rõ", mark: null, by_name }];
      const stage = {
        kind: "theme",
        name: `Giai đoạn năm ${year} của ${name}`,
        from_on: TODAY,
        to_on: TODAY,
        assessments,
      };
      return { status: 200, body: { year, years, notes: [], stages: year ? [stage] : [] } };
    }
    if (path.endsWith("/attendance/")) {
      const days = year
        ? [
            { on: `202${year}-10-05`, status: "present", arrived_at: "07:15:00" },
            { on: `202${year}-10-02`, status: "absent_excused", arrived_at: null },
          ]
        : [];
      return { status: 200, body: { year, years, days } };
    }
    if (path.endsWith("/menu/")) {
      const from_on = searchParams.get("week") ?? MONDAY;
      const text = home.menu[from_on];
      return {
        status: 200,
        body: {
          from_on,
          to_on: shiftDay(from_on, 6),
          meals: text ? [{ on: from_on, meal: "lunch", text }] : [],
        },
      };
    }
  };
  return { home, handler };
}
const tab = (name: string) => screen.findByRole("tab", { name });
const open = async (name: string) => {
  // Radix opens a tab on the press, not on the click.
  fireEvent.mouseDown(await tab(name), { button: 0 });
  await waitFor(async () => expect(await tab(name)).toHaveAttribute("aria-selected", "true"));
};
const asked = (calls: Request[], path: string) =>
  calls.filter((r) => new URL(r.url).pathname.endsWith(path));

// --- the form --------------------------------------------------------------------------------------

test("the form decides the page, also when the day cannot be read", async () => {
  const { home, handler } = homeApi([BONG, TI]);
  home.answer = (path) => (path.endsWith("/today/") ? { status: 500 } : undefined);
  const { calls } = await renderApp("/guardian", handler);
  for (const name of ["Hôm nay", "Đánh giá", "Sức khỏe", "Đón trẻ", "Thực đơn", "Thông báo"])
    expect(await tab(name)).toBeInTheDocument();
  expect(await screen.findByRole("region", { name: "Nhờ trường cho thuốc" })).toBeInTheDocument();
  expect(asked(calls, "/scores/")).toHaveLength(0);
  expect(screen.queryByRole("region", { name: "Điểm mới" })).not.toBeInTheDocument();
  await chooseChild("Tí");
  expect(await screen.findByRole("region", { name: "Điểm mới" })).toBeInTheDocument();
  expect(screen.queryByRole("tab")).not.toBeInTheDocument();
  expect(asked(calls, "/children/13/medicine/")).toHaveLength(0);
});

test("the attendance of today that cannot be read is said, not shown as not taken", async () => {
  const { home, handler } = homeApi();
  home.answer = (path) => (path.endsWith("/today/") ? { status: 500 } : undefined);
  await renderApp("/guardian", handler);
  const today = await screen.findByRole("region", { name: "Hôm nay" });
  expect(await within(today).findByRole("alert", undefined, { timeout: 9000 })).toHaveTextContent(
    "Không tải được điểm danh hôm nay.",
  );
  expect(today).not.toHaveTextContent("Chưa điểm danh");
}, 12000);

test("the attendance of the day before is not today's: it is read again, and said when it cannot be", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date(`${TODAY}T05:00:00Z`) });
  const { home, handler } = homeApi();
  home.on = shiftDay(TODAY, -1);
  home.mark = null;
  const { queryClient } = await renderApp("/guardian", handler);
  await screen.findByText("Nhật ký của Bông");
  const today = await screen.findByRole("region", { name: "Hôm nay" });
  expect(await within(today).findByText("Đang tải…")).toBeInTheDocument();
  expect(today).not.toHaveTextContent("không học ở lớp nào");
  expect(await signs()).toHaveTextContent("Đang xem hôm nay có gì cần báo…");
  home.on = TODAY;
  home.mark = { status: "present", arrived_at: "07:15:00" };
  await vi.advanceTimersByTimeAsync(31_000);
  expect(await within(today).findByText("Có mặt, đến lúc 07:15")).toBeInTheDocument();
  home.on = shiftDay(TODAY, -1);
  await queryClient.invalidateQueries({ queryKey: ["portal", "today"] });
  goOffline();
  void queryClient.invalidateQueries({ queryKey: ["portal", "today"] });
  expect(await within(today).findByRole("alert")).toHaveTextContent(
    "Không tải được điểm danh hôm nay.",
  );
  expect(today).not.toHaveTextContent("Có mặt");
  expect(await signs()).toHaveTextContent("Không tải được điểm danh hôm nay.");
  vi.useRealTimers();
});

test("a child between two school years has no periods to be told of", async () => {
  const { home, handler } = homeApi([kid(11, "Bông", { class_name: null })]);
  home.mark = null;
  await renderApp("/guardian", handler);
  const today = await screen.findByRole("region", { name: "Hôm nay" });
  expect(await within(today).findByText("Hôm nay trẻ không học ở lớp nào.")).toBeInTheDocument();
  expect(today).not.toHaveTextContent("tiết học");
});

// --- the parts -------------------------------------------------------------------------------------

test("what matters today is read first, the other parts when they are opened", async () => {
  const { handler } = homeApi();
  const { calls, history } = await renderApp("/guardian", handler);
  await screen.findByText("Nhật ký của Bông");
  const later = ["/observations/", "/attendance/", "/health/", "/collectors/", "/menu/"];
  for (const path of [...later, "/leave-requests/", "/channels/"])
    expect(asked(calls, path)).toHaveLength(0);
  await waitFor(() => expect(screen.queryByText(/Đang/)).not.toBeInTheDocument());
  const first = ["today", "days", "medicine", "handovers", "day-permissions", "activities"];
  expect(
    calls
      .map((r) => new URL(r.url).pathname)
      .filter((path) => !path.startsWith("/api/auth/"))
      .sort(),
  ).toEqual(
    [
      "/api/portal/children/",
      "/api/setup/notices/",
      ...first.map((part) => `/api/portal/children/11/${part}/`),
    ].sort(),
  );
  await open("Sức khỏe");
  expect(await screen.findByText(/trứng của Bông/)).toBeInTheDocument();
  expect(history.location.search).toBe("?child=11&part=health");
  expect(asked(calls, "/collectors/")).toHaveLength(0);
});

test("the address opens the part of the child it names, and an unknown one opens today", async () => {
  const { handler } = homeApi();
  const { history } = await renderApp("/guardian?child=12&part=health", handler);
  expect(await screen.findByText(/trứng của Cún/)).toBeInTheDocument();
  expect(screen.getByRole("radio", { name: "Cún" })).toBeChecked();
  history.push("/guardian?child=99&part=scores");
  expect(await screen.findByText("Nhật ký của Bông")).toBeInTheDocument();
  expect(await tab("Hôm nay")).toHaveAttribute("aria-selected", "true");
});

test.each([
  ["Hôm nay", "Nhật ký của"],
  ["Đánh giá", "Giai đoạn năm 2 của"],
  ["Sức khỏe", "trứng của"],
  ["Đón trẻ", "Bà của"],
])("%s of one child is not shown for another", async (part, words) => {
  const { home, handler } = homeApi();
  const { history } = await renderApp("/guardian", handler);
  for (const name of ["Cún", "Bông"]) {
    await chooseChild(name);
    await open(part);
    await screen.findByText(new RegExp(`${words} ${name}`)); // read once: no loading hides a mistake
  }
  let answer = () => {};
  const held = new Promise<undefined>((resolve) => (answer = () => resolve(undefined)));
  home.answer = () => held; // no answer comes yet to put a mistake right
  history.push(
    `/guardian?child=12&part=${new URLSearchParams(history.location.search).get("part")}`,
  );
  await screen.findByRole("heading", { level: 1, name: "Cún" });
  expect(document.body).not.toHaveTextContent(`${words} Bông`);
  answer();
  expect(await screen.findByText(new RegExp(`${words} Cún`))).toBeInTheDocument();
  expect(document.body).not.toHaveTextContent(`${words} Bông`);
});

test("typed text stays on changing part without a question, and goes with no other child", async () => {
  const { handler } = homeApi();
  const { history } = await renderApp("/guardian", handler);
  const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.change(await screen.findByLabelText("Tên thuốc"), { target: { value: "Hạ sốt" } });
  await open("Xin nghỉ");
  fireEvent.change(await screen.findByLabelText("Lý do"), { target: { value: "Con sốt" } });
  await open("Thực đơn");
  await open("Hôm nay");
  expect(screen.getByLabelText("Tên thuốc")).toHaveValue("Hạ sốt");
  history.back();
  await waitFor(async () => expect(await tab("Thực đơn")).toHaveAttribute("aria-selected", "true"));
  await open("Xin nghỉ");
  expect(screen.getByLabelText("Lý do")).toHaveValue("Con sốt");
  expect(ask).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("radio", { name: "Cún" }));
  await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Bông");
  ask.mockReturnValue(true);
  await chooseChild("Cún");
  expect(ask.mock.calls.slice(1).flat().sort()).toEqual([
    "Yêu cầu cho thuốc chưa gửi. Bỏ những gì đã nhập?",
    "Đơn xin nghỉ chưa gửi. Bỏ những gì đã nhập?",
  ]);
  expect(await screen.findByLabelText("Tên thuốc")).toHaveValue("");
  await open("Xin nghỉ");
  expect(await screen.findByLabelText("Lý do")).toHaveValue("");
});

test.each([
  ["Sức khỏe", "Báo dị ứng, bệnh hoặc chế độ ăn", "Cụ thể là gì"],
  ["Đón trẻ", "Cho người khác đón một ngày", "Họ tên"],
  ["Đón trẻ", "Thêm người đón", "Họ tên"],
])("leaving %s asks before what is typed in “%s” goes", async (part, button, label) => {
  const { handler } = homeApi();
  const { history } = await renderApp("/guardian", handler);
  await open(part);
  fireEvent.click(await screen.findByRole("button", { name: button }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText(label), { target: { value: "sữa bò" } });
  const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
  // The dialog covers the tabs: this is the browser's Back. (The history of the tests blocks a push alone.)
  history.push("/guardian?child=11");
  await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
  expect(within(dialog).getByLabelText(label)).toHaveValue("sữa bò");
  expect(history.location.search).toContain("part=");
  ask.mockReturnValue(true);
  history.push("/guardian?child=11");
  expect(await screen.findByText("Nhật ký của Bông")).toBeVisible();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("a typed leave request asks before it goes, on the page of another Level too", async () => {
  const { handler } = homeApi([TI, CUN]);
  const { history } = await renderApp("/guardian", handler);
  fireEvent.change(await screen.findByLabelText("Lý do"), { target: { value: "Con sốt" } });
  const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.click(screen.getByRole("radio", { name: "Cún" }));
  await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
  history.push("/notices");
  await waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
  history.push("/guardian?child=13"); // the same child, by name now
  await waitFor(() => expect(history.location.search).toBe("?child=13"));
  expect(ask).toHaveBeenCalledTimes(2);
  expect(screen.getByLabelText("Lý do")).toHaveValue("Con sốt");
});

test("typed text stays when the children cannot be read again", async () => {
  const { home, handler } = homeApi();
  const { queryClient } = await renderApp("/guardian", handler);
  fireEvent.change(await screen.findByLabelText("Tên thuốc"), { target: { value: "Hạ sốt" } });
  await open("Xin nghỉ");
  fireEvent.change(await screen.findByLabelText("Lý do"), { target: { value: "Con sốt" } });
  home.answer = (path) => (path.endsWith("/children/") ? { status: 500 } : undefined);
  await Promise.all(
    ["portal", "leave-requests"].map((key) =>
      queryClient.invalidateQueries({ queryKey: [key, "children"] }),
    ),
  );
  expect(queryClient.getQueryState(["portal", "children"])?.status).toBe("error");
  expect(queryClient.getQueryState(["leave-requests", "children"])?.status).toBe("error");
  expect(await screen.findByLabelText("Lý do")).toHaveValue("Con sốt");
  await open("Hôm nay");
  expect(screen.getByLabelText("Tên thuốc")).toHaveValue("Hạ sốt");
}, 15000);

test("the leave request says that it loads, or that it cannot be read, never nothing", async () => {
  const { home, handler } = homeApi();
  let release!: () => void;
  const held = new Promise<undefined>((resolve) => (release = () => resolve(undefined)));
  home.answer = (path) => (path.includes("/leave-requests/children/") ? held : undefined);
  await renderApp("/guardian?part=leave", handler);
  const panel = await screen.findByRole("tabpanel", { name: "Xin nghỉ" });
  expect(panel).toHaveTextContent("Đang tải…");
  release();
  expect(await within(panel).findByLabelText("Lý do")).toBeInTheDocument();
  cleanup();
  home.answer = undefined;
  await renderApp("/guardian", handler);
  await screen.findByText("Nhật ký của Bông");
  goOffline();
  await open("Xin nghỉ");
  expect(await screen.findByText(/Không tải được danh sách con/)).toHaveAttribute("role", "alert");
});

test("the question to withdraw a medicine goes with its part, but not before its answer", async () => {
  const { home, handler } = homeApi();
  home.medicine[11] = [request()];
  const { history } = await renderApp("/guardian", handler);
  const ask = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "Rút yêu cầu: Siro ho" }));
    return screen.findByRole("dialog");
  };
  await ask();
  history.push("/guardian?child=11&part=menu");
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  history.push("/guardian?child=11");
  const dialog = await ask();
  let refuse!: () => void;
  const held = new Promise<Reply>((resolve) => (refuse = () => resolve({ status: 500 })));
  home.answer = (path) => (path.endsWith("/withdraw/") ? held : undefined);
  fireEvent.click(within(dialog).getByRole("button", { name: "Rút yêu cầu" }));
  history.push("/guardian?child=11&part=menu");
  await screen.findByText("Cháo gà");
  refuse();
  expect(await within(dialog).findByRole("alert")).toBeInTheDocument(); // told, not lost
});

test.each([
  ["Hôm nay", "Tên thuốc", "Gửi yêu cầu cho Bông", "Yêu cầu cho thuốc gửi bị lỗi. Mở ra xem lại."],
  ["Xin nghỉ", "Lý do", "Gửi đơn", "Đơn xin nghỉ gửi bị lỗi. Mở ra xem lại."],
])(
  "one sent from %s and refused after a change of part is told",
  async (part, label, send, words) => {
    const { home, handler } = homeApi();
    await renderApp("/guardian", handler);
    await open(part);
    for (const field of part === "Hôm nay" ? [label, "Liều mỗi lần", "Khi nào cho"] : [label])
      fireEvent.change(await screen.findByLabelText(field), { target: { value: "Hạ sốt" } });
    let refuse!: () => void;
    const held = new Promise<Reply>(
      (resolve) => (refuse = () => resolve({ status: 400, body: {} })),
    );
    home.answer = (_, method) => (method === "POST" ? held : undefined);
    fireEvent.click(screen.getByRole("button", { name: send }));
    await open("Thực đơn");
    refuse();
    expect(await within(await signs()).findByText(words)).toBeInTheDocument();
    await open(part);
    expect(screen.queryByText(words)).not.toBeInTheDocument(); // the form says it
    expect(screen.getByLabelText(label)).toHaveValue("Hạ sốt");
  },
);

// --- what needs the family today -------------------------------------------------------------------

const signs = () => screen.findByRole("region", { name: "Cần xem hôm nay" });

test.each(["today", "observations", "health", "pickup", "menu", "notices", "leave", "activities"])(
  "what needs the family today is said above the part %s",
  async (part) => {
    const { home, handler } = homeApi();
    home.medicine[11] = [request()];
    home.notes[11] = [healthNote()];
    home.handovers[11] = [
      handed({ id: 81, was_handed_over: false, kind: null, name: null, corrects: 80 }),
      handed(),
    ];
    home.permissions[11] = [permission()];
    await renderApp(`/guardian?part=${part}`, handler);
    for (const words of [
      "Siro ho: hôm nay chưa ghi là đã cho.",
      "Giáo viên có ghi về sức khỏe của trẻ hôm nay.",
      "Lần ghi đón trẻ hôm nay đã được sửa lại.",
      "Chú Tư được phép đón hôm nay.",
    ])
      expect(await within(await signs()).findByText(words)).toBeInTheDocument();
  },
);

test("a sign leads to its part", async () => {
  const { home, handler } = homeApi();
  home.permissions[11] = [permission({ ask_the_school: true })];
  await renderApp("/guardian", handler);
  expect(
    await within(await signs()).findByText("Chú Tư chưa đón được. Hãy hỏi nhà trường."),
  ).toBeInTheDocument();
  fireEvent.click(within(await signs()).getByRole("link", { name: "Mở Đón trẻ" }));
  await waitFor(async () => expect(await tab("Đón trẻ")).toHaveAttribute("aria-selected", "true"));
  // The link is gone by now: the reader is at the parts, not at the top of the page.
  expect(document.getElementById("child-parts")).toHaveFocus();
});

test("opening a part does not send the page back to its top", async () => {
  const { handler } = homeApi();
  await renderApp("/guardian", handler);
  await tab("Hôm nay");
  const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  await open("Thực đơn");
  await screen.findByRole("heading", { name: "Thực đơn" });
  expect(scroll).not.toHaveBeenCalled();
});

test("a medicine recorded as given by mistake is not given; one given, or not of today, is no sign", async () => {
  const { home, handler } = homeApi();
  const [before, after] = [shiftDay(TODAY, -1), shiftDay(TODAY, 1)];
  home.medicine[11] = [
    request({ given: [giving(false)] }),
    request({ id: 41, medicine: "Men tiêu hóa", given: [giving(true)] }),
    request({ id: 42, medicine: "Vitamin", from_on: after, to_on: after }),
    request({ id: 43, medicine: "Kẽm", from_on: before, to_on: before }),
    request({ id: 44, medicine: "Hạ sốt", status: "withdrawn", in_force: false }),
  ];
  home.permissions[11] = [permission({ used: true }), permission({ id: 62, on: after })];
  await renderApp("/guardian", handler);
  const region = await signs();
  await within(region).findByText("Siro ho: hôm nay chưa ghi là đã cho.");
  expect(within(region).getAllByRole("listitem")).toHaveLength(1);
});

test("a medicine of today the School gives no more is told, one withdrawn is not", async () => {
  const { home, handler } = homeApi();
  home.medicine[11] = [
    request({ in_force: false }),
    request({ id: 41, medicine: "Hạ sốt", status: "withdrawn", in_force: false }),
    request({ id: 42, medicine: "Kẽm", in_force: false, to_on: shiftDay(TODAY, -1) }),
  ];
  await renderApp("/guardian?part=menu", handler);
  const region = await signs();
  await within(region).findByText("Siro ho: trường không cho nữa. Nếu vẫn cần, gửi yêu cầu mới.");
  expect(within(region).getAllByRole("listitem")).toHaveLength(1);
});

test("an activity nobody can agree to any more is no sign", async () => {
  const { home, handler } = homeApi();
  home.activities[11] = [
    activity({ registers_until: shiftDay(TODAY, -1) }),
    activity({ id: 2, status: "closed" }),
    activity({ id: 3, status: "cancelled" }),
    activity({ id: 4 }, true),
    activity({ id: 5, title: "Hội chợ" }),
  ];
  await renderApp("/guardian", handler);
  const region = await signs();
  await within(region).findByText("Hoạt động “Hội chợ” đang chờ phụ huynh đồng ý.");
  expect(within(region).getAllByRole("listitem")).toHaveLength(1);
});

test("the sign of an unread notice leads to it, behind newer ones that were read", async () => {
  const { home, handler } = homeApi();
  const notice = { sent_at: "2026-11-20T01:00:00Z", sender_name: "Cô" };
  home.notices = [1, 2, 3, 4].map((id) => ({
    ...notice,
    id,
    title: `Tin ${id}`,
    read_at: id === 4 ? null : "2026-11-21T01:00:00Z",
  }));
  await renderApp("/guardian", handler);
  await within(await signs()).findByText("1 thông báo chưa đọc.");
  fireEvent.click(within(await signs()).getByRole("link", { name: "Mở Thông báo" }));
  const block = await screen.findByRole("region", { name: "Thông báo" });
  expect(within(block).getAllByRole("listitem")[0]).toHaveTextContent("Tin 4 (chưa đọc)");
});

test("what waits in the other parts is told too: notices not read, an activity to agree to", async () => {
  const { home, handler } = homeApi();
  const notice = { id: 1, title: "Họp", sent_at: "2026-11-20T01:00:00Z", sender_name: "Cô" };
  home.notices = [
    { ...notice, read_at: null },
    { ...notice, id: 2, read_at: "2026-11-21T01:00:00Z" },
  ];
  home.activities[11] = [activity()];
  await renderApp("/guardian", handler);
  const region = await signs();
  expect(await within(region).findByText("1 thông báo chưa đọc.")).toBeInTheDocument();
  expect(
    await within(region).findByText("Hoạt động “Hội trại” đang chờ phụ huynh đồng ý."),
  ).toBeInTheDocument();
});

test.each([
  ["/today/", "Không tải được điểm danh hôm nay."],
  ["/medicine/", "Không tải được các yêu cầu cho thuốc."],
  ["/days/", "Không tải được ghi chú sức khỏe."],
  ["/handovers/", "Không tải được việc đón trẻ."],
  ["/day-permissions/", "Không tải được việc đón trẻ."],
  ["/activities/", "Không tải được các hoạt động."],
  ["/notices/", "Không tải được thông báo."],
])(
  "a sign that cannot be known is said, not left out: %s",
  async (path, words) => {
    const { home, handler } = homeApi();
    home.answer = (of) => (of.includes(path) ? { status: 500 } : undefined);
    await renderApp("/guardian?part=menu", handler);
    expect(
      await within(await signs()).findByText(words, undefined, { timeout: 9000 }),
    ).toBeInTheDocument();
  },
  12000,
);

test("a sign that waits for a connection is said to be unknown", async () => {
  const { handler } = homeApi();
  const { queryClient } = await renderApp("/guardian?part=menu", handler);
  await screen.findByText("Cháo gà");
  goOffline();
  void queryClient.invalidateQueries({ queryKey: ["portal", "medicine"] });
  expect(
    await within(await signs()).findByText("Không tải được các yêu cầu cho thuốc."),
  ).toBeInTheDocument();
});

test("while the signs are read the page says so, and then nothing when there is none", async () => {
  const { home, handler } = homeApi();
  let release!: () => void;
  const held = new Promise<undefined>((resolve) => (release = () => resolve(undefined)));
  home.answer = (path) => (path.includes("/medicine/") ? (held as unknown as Reply) : undefined);
  await renderApp("/guardian?part=menu", handler);
  await screen.findByText("Cháo gà");
  expect(await signs()).toHaveTextContent("Đang xem hôm nay có gì cần báo…");
  release();
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Cần xem hôm nay" })).not.toBeInTheDocument(),
  );
});

test("who collected the child today is on the first screen, and what was a mistake", async () => {
  const { home, handler } = homeApi();
  home.handovers[11] = [handed({ id: 81, name: "Mẹ Hoa", corrects: 80 }), handed()];
  await renderApp("/guardian", handler);
  const today = await screen.findByRole("region", { name: "Hôm nay" });
  expect(await within(today).findByText(/Mẹ Hoa .* đã đón/)).toBeInTheDocument();
  expect(today).toHaveTextContent("(Bà Sáu đón) là ghi nhầm");
});

test("a Guardian who may not collect the child is sent to the School, on the first screen too", async () => {
  const { home, handler } = homeApi();
  home.answer = (path) =>
    /handovers|day-permissions|collectors/.test(path)
      ? { status: 403, body: { detail: "ask_the_school" } }
      : undefined;
  await renderApp("/guardian", handler);
  const today = await screen.findByRole("region", { name: "Hôm nay" });
  expect(await within(today).findByText("Việc đón trẻ: hãy hỏi nhà trường.")).toBeInTheDocument();
  expect(screen.queryByText(/Không tải được/)).not.toBeInTheDocument();
});

// --- the years in the Preschool --------------------------------------------------------------------

test("the assessments and the attendance are of the year chosen", async () => {
  const { handler } = homeApi();
  await renderApp("/guardian?part=observations", handler);
  expect(await screen.findByText("Giai đoạn năm 2 của Bông")).toBeInTheDocument();
  expect(await screen.findByText(/05\/10\/2022/)).toHaveTextContent("Có mặt, đến lúc 07:15");
  expect(screen.getByText("Có mặt 1 ngày · Vắng có phép 1 ngày")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Năm học"), { target: { value: "1" } });
  expect(await screen.findByText("Giai đoạn năm 1 của Bông")).toBeInTheDocument();
  expect(await screen.findByText(/05\/10\/2021/)).toBeInTheDocument();
  expect(screen.queryByText("Giai đoạn năm 2 của Bông")).not.toBeInTheDocument();
  expect(screen.queryByText(/05\/10\/2022/)).not.toBeInTheDocument();
});

test("a child who moved up has their own form, and the Preschool years to read", async () => {
  const { home, handler } = homeApi([TI]);
  home.years[13] = YEARS;
  home.mark = null;
  const { calls } = await renderApp("/guardian", handler);
  const years = await screen.findByRole("region", { name: "Những năm học mầm non" });
  expect(await within(years).findByText("Giai đoạn năm 2 của Tí")).toBeInTheDocument();
  expect(await within(years).findByText(/05\/10\/2022/)).toBeInTheDocument();
  expect(asked(calls, "/observations/")).toHaveLength(1);
  expect(screen.getByRole("region", { name: "Điểm mới" })).toBeInTheDocument();
  expect(screen.queryByRole("tab")).not.toBeInTheDocument();
});

test("a child never in the Preschool has no years there; when that is not known it is said", async () => {
  const { home, handler } = homeApi([TI]);
  const { calls, queryClient } = await renderApp("/guardian", handler);
  await screen.findByRole("region", { name: "Điểm mới" });
  await waitFor(() => expect(asked(calls, "/observations/")).toHaveLength(1));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(document.body).not.toHaveTextContent(/mầm non/);
  home.answer = (path) => (path.includes("/observations/") ? { status: 404 } : undefined); // a student's own page
  await queryClient.invalidateQueries({ queryKey: ["portal", "observations"] });
  expect(document.body).not.toHaveTextContent(/mầm non/);
  home.answer = (path) => (path.includes("/observations/") ? { status: 500 } : undefined);
  await queryClient.invalidateQueries({ queryKey: ["portal", "observations"] });
  expect(await screen.findByText(/những năm học mầm non/)).toHaveAttribute("role", "alert");
});

test("a child who left the Preschool keeps the assessments and the attendance, and nothing that ended", async () => {
  const { handler } = homeApi([kid(11, "Bông", { left: true, class_name: null })]);
  const { calls } = await renderApp("/guardian?part=pickup", handler);
  expect(await screen.findByText("Đã rời trường")).toBeInTheDocument();
  expect(await screen.findByText("Giai đoạn năm 2 của Bông")).toBeInTheDocument();
  expect(await screen.findByText(/05\/10\/2022/)).toBeInTheDocument();
  expect(screen.queryByRole("tab")).not.toBeInTheDocument();
  const of = calls.map((r) => new URL(r.url).pathname).filter((p) => p.includes("/children/11/"));
  expect(new Set(of.map((path) => path.split("/")[5]))).toEqual(
    new Set(["observations", "attendance"]),
  );
});

test("a child who left from another Level is not asked about the Preschool", async () => {
  const { handler } = homeApi([{ ...TI, left: true, class_name: null }]);
  const { calls } = await renderApp("/guardian", handler);
  await screen.findByRole("region", { name: "Điểm mới" });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(asked(calls, "/observations/")).toHaveLength(0);
  expect(asked(calls, "/attendance/")).toHaveLength(0);
});

// --- the menu --------------------------------------------------------------------------------------

const NOT_CHECKED = /không được đối chiếu với dị ứng/;

test("the menu is of the week it names, and never of another while that one is read", async () => {
  const { home, handler } = homeApi();
  const next = shiftDay(MONDAY, 7);
  home.menu[next] = "Bún bò";
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  home.answer = async (path) => {
    if (path.includes(`week=${next}`)) await held;
    return undefined as unknown as Reply;
  };
  await renderApp("/guardian?part=menu", handler);
  const region = await screen.findByRole("region", { name: "Thực đơn" });
  expect(await within(region).findByText("Cháo gà")).toBeInTheDocument();
  expect(region).toHaveTextContent(`Tuần này, ${viDate(MONDAY)} – ${viDate(shiftDay(MONDAY, 6))}`);
  expect(region).toHaveTextContent(NOT_CHECKED);
  fireEvent.click(within(region).getByRole("button", { name: "Tuần sau" }));
  expect(region).not.toHaveTextContent("Cháo gà");
  expect(region).not.toHaveTextContent("Tuần này,");
  expect(region).toHaveTextContent(viDate(next));
  release();
  expect(await within(region).findByText("Bún bò")).toBeInTheDocument();
});

test("a week without a menu, and one that cannot be read, say which it is and that nothing is checked", async () => {
  const { home, handler } = homeApi();
  home.menu = {};
  const { queryClient } = await renderApp("/guardian?part=menu", handler);
  const region = await screen.findByRole("region", { name: "Thực đơn" });
  expect(await within(region).findByText("Trường chưa ghi thực đơn tuần này.")).toBeInTheDocument();
  expect(region).toHaveTextContent(NOT_CHECKED);
  home.answer = (path) => (path.includes("/menu/") ? { status: 500 } : undefined);
  await queryClient.resetQueries({ queryKey: ["portal", "menu"] });
  expect(await within(region).findByRole("alert")).toHaveTextContent("Không tải được thực đơn.");
  expect(region).not.toHaveTextContent("chưa ghi thực đơn");
  expect(region).toHaveTextContent(NOT_CHECKED);
});
