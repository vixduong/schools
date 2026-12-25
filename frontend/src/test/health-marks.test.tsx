import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { shiftDay } from "@/lib/attendance";
import {
  asked,
  BOARD,
  classDayApi,
  EGG,
  healthNote,
  kid,
  log,
  TEACHER,
  TODAY,
} from "./class-day-fixtures";
import { goOffline, renderApp } from "./render-app";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

const PAGE = `/classes/5/days/${TODAY}`;
const PROPOSED = { ...EGG, what: "sữa bò", proposed: true };
const allergic = (over: Parameters<typeof kid>[3] = {}) =>
  kid(11, "Bông", null, { conditions: [EGG], ...over });

const attendanceRow = async (name: string) =>
  (
    await within(
      await screen.findByRole("list", { name: "Trẻ trong lớp", hidden: true }),
    ).findByText(name, {
      selector: "span",
    })
  ).closest("li") as HTMLElement;
const openLog = async () =>
  fireEvent.mouseDown(await screen.findByRole("tab", { name: "Nhật ký" }));
const logRow = (name: string) =>
  screen.findByRole("group", { name: `Nhật ký, ${name}`, hidden: true });
const medicineRow = async (name: string) =>
  (
    await within(await screen.findByRole("region", { name: /^Thuốc/ })).findByRole("heading", {
      name,
    })
  ).closest("li") as HTMLElement;
const startGiving = async (name: string) => {
  fireEvent.click(
    within(await medicineRow(name)).getByRole("button", { name: /^Ghi đã cho thuốc/ }),
  );
  return screen.findByRole("dialog");
};
/** Everywhere a child is fed, given medicine or marked present, one after the other. */
async function everywhere(name: string, check: (place: HTMLElement) => unknown) {
  await check(await attendanceRow(name));
  await check(await medicineRow(name));
  await openLog();
  await check(await logRow(name));
  await check(await startGiving(name));
}

test("an allergy stands in words beside the child on every tab, and where medicine is given", async () => {
  const { handler, day } = classDayApi([allergic(), kid(12, "Cún")]);
  day.medicine = [asked()];
  await renderApp(PAGE, handler);
  await everywhere("Bông", (place) => expect(place).toHaveTextContent("Dị ứng: trứng"));
  expect(await attendanceRow("Cún")).not.toHaveTextContent(/[Dd]ị ứng/);
});

test("every one of several stands there, a condition and a diet as what they are", async () => {
  const conditions = [
    EGG,
    { kind: "condition", what: "hen", proposed: false } as const,
    { kind: "diet", what: "ăn chay", proposed: false } as const,
  ];
  const { handler } = classDayApi([allergic({ conditions })]);
  await renderApp(PAGE, handler);
  for (const text of ["Dị ứng: trứng", "Bệnh: hen", "Chế độ ăn: ăn chay"])
    expect(await attendanceRow("Bông")).toHaveTextContent(text);
});

test("what a Guardian said is shown at once, and says that nobody confirmed it", async () => {
  const { handler, day } = classDayApi([allergic({ conditions: [EGG, PROPOSED] })]);
  day.medicine = [asked()];
  await renderApp(PAGE, handler);
  await everywhere("Bông", (place) => {
    expect(place).toHaveTextContent("Dị ứng: sữa bò (phụ huynh báo, chưa xác nhận)");
    expect(place).not.toHaveTextContent("trứng (phụ huynh báo");
  });
});

test("the list only read, by the board or of an old day, has the allergies too", async () => {
  const first = classDayApi([allergic()], BOARD);
  await renderApp(PAGE, first.handler);
  expect(await attendanceRow("Bông")).toHaveTextContent("Dị ứng: trứng");
  cleanup();
  const on = shiftDay(TODAY, -9);
  const old = classDayApi([allergic({ log: log({ meal: "all" }) })], TEACHER, on);
  old.day.canWrite = false;
  await renderApp(`/classes/5/days/${on}`, old.handler);
  expect(await attendanceRow("Bông")).toHaveTextContent("Dị ứng: trứng");
  await openLog();
  expect(await logRow("Bông")).toHaveTextContent("Dị ứng: trứng");
});

test("a child whose health may not be read is not shown as one without an allergy", async () => {
  const { handler, day } = classDayApi([allergic({ conditions: null })]);
  day.medicine = [asked()];
  await renderApp(PAGE, handler);
  await everywhere("Bông", (place) =>
    expect(place).toHaveTextContent("Không xem được dị ứng của trẻ này"),
  );
});

test("a member who reads no child's health is told so once", async () => {
  const me = { ...TEACHER, capabilities: [] };
  const { handler } = classDayApi([allergic({ conditions: null })], me);
  await renderApp(PAGE, handler);
  await attendanceRow("Bông");
  expect(screen.getByText(/Bạn không có quyền xem dị ứng của trẻ/)).toBeInTheDocument();
});

test("medicine asked for a child who is not on the list says that the allergy is not known", async () => {
  const { handler, day } = classDayApi([allergic()]);
  day.medicine = [asked({ student: 30, student_name: "Na" })];
  await renderApp(PAGE, handler);
  expect(await medicineRow("Na")).toHaveTextContent("Không xem được dị ứng của trẻ này");
});

test("a list that could not be read again shows nobody as free of allergies", async () => {
  const { handler, day } = classDayApi([allergic(), kid(12, "Cún")]);
  day.medicine = [asked({ student: 12, student_name: "Cún" })];
  const { queryClient } = await renderApp(PAGE, handler);
  await attendanceRow("Cún");
  expect(screen.getByText(/Dị ứng và lưu ý sức khỏe đọc lúc \d\d:\d\d\./)).toBeInTheDocument();
  day.fail = "/attendance/";
  await queryClient.invalidateQueries({ queryKey: ["preschool", "day"] });
  expect(await screen.findByText(/Không đọc lại được dị ứng/)).toHaveAttribute("role", "alert");
  await everywhere("Cún", (place) => expect(place).toHaveTextContent("có thể có dị ứng mới"));
  expect(await attendanceRow("Bông")).toHaveTextContent("Dị ứng: trứng");
});

test("beside an allergy it is said too that the list may be old, also as medicine is given", async () => {
  const { handler, day } = classDayApi([allergic()]);
  day.medicine = [asked()];
  await renderApp(PAGE, handler);
  await attendanceRow("Bông");
  day.fail = "/attendance/";
  const dialog = await startGiving("Bông");
  await waitFor(() => expect(dialog).toHaveTextContent("có thể có dị ứng mới"));
  expect(dialog).toHaveTextContent("Dị ứng: trứng");
});

test("offline, where a read only waits, it is said the same", async () => {
  const { handler, day } = classDayApi([kid(12, "Cún")]);
  day.medicine = [asked({ student: 12, student_name: "Cún" })];
  const { queryClient } = await renderApp(PAGE, handler);
  await attendanceRow("Cún");
  await openLog();
  await logRow("Cún");
  goOffline();
  void queryClient.invalidateQueries();
  await everywhere("Cún", async (place) =>
    waitFor(() => expect(place).toHaveTextContent("có thể có dị ứng mới")),
  );
});

test("a page left open reads the allergies again by itself", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { handler, day } = classDayApi([kid(12, "Cún")]);
  await renderApp(PAGE, handler);
  await openLog();
  await logRow("Cún");
  day.students = [kid(12, "Cún", null, { conditions: [EGG] })];
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  expect(await attendanceRow("Cún")).toHaveTextContent("Dị ứng: trứng");
  expect(await logRow("Cún")).toHaveTextContent("Dị ứng: trứng");
});

test("an allergy that the log was read with is on the other places at once", async () => {
  const { handler, day } = classDayApi([kid(12, "Cún")]);
  day.medicine = [asked({ student: 12, student_name: "Cún" })];
  await renderApp(PAGE, handler);
  await attendanceRow("Cún");
  day.students = [kid(12, "Cún", null, { conditions: [EGG] })];
  await openLog();
  expect(await logRow("Cún")).toHaveTextContent("Dị ứng: trứng");
  expect(await attendanceRow("Cún")).toHaveTextContent("Dị ứng: trứng");
  expect(await medicineRow("Cún")).toHaveTextContent("Dị ứng: trứng");
});

test("the allergies are read again as medicine is about to be given", async () => {
  const { handler, day } = classDayApi([kid(12, "Cún")]);
  day.medicine = [asked({ student: 12, student_name: "Cún" })];
  await renderApp(PAGE, handler);
  await medicineRow("Cún");
  day.students = [kid(12, "Cún", null, { conditions: [EGG] })];
  const dialog = await startGiving("Cún");
  await waitFor(() => expect(dialog).toHaveTextContent("Dị ứng: trứng"));
});

test("while the allergies are read again the medicine dialog says so, and tells one that arrives", async () => {
  const { handler, day } = classDayApi([kid(12, "Cún")]);
  day.medicine = [asked({ student: 12, student_name: "Cún" })];
  let held: Promise<void> | undefined;
  await renderApp(PAGE, async (r) => {
    if (r.url.endsWith("/attendance/")) await held;
    return handler(r);
  });
  await medicineRow("Cún");
  day.students = [kid(12, "Cún", null, { conditions: [EGG] })];
  let release!: () => void;
  held = new Promise((resolve) => (release = resolve));
  const dialog = await startGiving("Cún");
  const region = within(dialog).getByRole("status");
  expect(region).toHaveTextContent("Đang đọc lại dị ứng…");
  release();
  await waitFor(() => expect(region).toHaveTextContent("Dị ứng: trứng"));
  expect(region).not.toHaveTextContent("Đang đọc lại");
});

test("a list last read more than 15 minutes ago says so, though no read has failed", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date(`${TODAY}T05:00:00Z`) });
  const { handler } = classDayApi([kid(12, "Cún")]);
  let held: Promise<void> | undefined;
  await renderApp(PAGE, async (r) => {
    if (r.url.endsWith("/attendance/")) await held;
    return handler(r);
  });
  await attendanceRow("Cún");
  held = new Promise(() => {});
  await vi.advanceTimersByTimeAsync(14 * 60_000);
  expect(await attendanceRow("Cún")).not.toHaveTextContent("có thể có dị ứng mới");
  await vi.advanceTimersByTimeAsync(2 * 60_000);
  expect(await attendanceRow("Cún")).toHaveTextContent("có thể có dị ứng mới");
});

test("a health note saved does not make old allergies look read just now", async () => {
  const { handler, day } = classDayApi([kid(12, "Cún")]);
  vi.useFakeTimers({ now: new Date(`${TODAY}T05:00:00Z`), toFake: ["Date"] });
  await renderApp(PAGE, handler);
  await openLog();
  fireEvent.click(within(await logRow("Cún")).getByRole("button", { name: /^Ghi sức khỏe/ }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("Nội dung"), { target: { value: "Ho" } });
  vi.setSystemTime(new Date(`${TODAY}T05:20:00Z`));
  day.fail = "/days/";
  day.answer = () => ({ status: 201, body: healthNote({ id: 99, text: "Ho" }) });
  fireEvent.click(within(dialog).getByRole("button", { name: /^Lưu/ }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.getByText(/Dị ứng và lưu ý sức khỏe đọc lúc 12:00\./)).toBeInTheDocument();
});

test("no word of it is in the address, the title or the device, nor after signing out", async () => {
  const { handler, day } = classDayApi([allergic(), kid(12, "Cún")]);
  day.medicine = [asked()];
  const { queryClient, history } = await renderApp(PAGE, handler);
  await openLog();
  fireEvent.click(
    within(await logRow("Bông")).getByRole("button", { name: /^(Ghi|Sửa) nhật ký, / }),
  );
  fireEvent.change(within(await logRow("Bông")).getByLabelText("Bữa ăn"), {
    target: { value: "all" },
  });
  expect(JSON.stringify(localStorage)).toContain("log-5");
  for (const kept of [JSON.stringify(localStorage), document.title, history.location.href])
    expect(kept).not.toContain("trứng");
  vi.spyOn(window, "confirm").mockReturnValue(true);
  fireEvent.click(screen.getByRole("button", { name: "Đăng xuất" }));
  await waitFor(() => expect(history.location.pathname).toBe("/login"));
  expect(queryClient.getQueryCache().findAll({ queryKey: ["preschool"] })).toHaveLength(0);
  await waitFor(() => expect(document.body).not.toHaveTextContent("trứng"));
});

test("the list of who goes home has the allergies beside the children too", async () => {
  const me = {
    ...TEACHER,
    capabilities: [
      ...TEACHER.capabilities,
      {
        action: "pickup.record",
        scopes: [{ kind: "homeroom_class", access: "write", school_classes: [5] }],
      },
    ],
  };
  const { handler } = classDayApi([allergic()], me);
  const child = {
    id: 11,
    name: "Bông",
    status: "present",
    hand_over: null,
    taken_back: null,
    guardians: [],
    collectors: [],
    permissions: [],
    bars: [],
  };
  await renderApp(PAGE, async (r) =>
    r.url.endsWith("/pickup/")
      ? {
          status: 200,
          body: {
            school_class: 5,
            class_name: "Mầm",
            on: TODAY,
            is_today: true,
            can_record: true,
            children: [child],
          },
        }
      : handler(r),
  );
  fireEvent.mouseDown(await screen.findByRole("tab", { name: "Đón trẻ" }));
  const list = await screen.findByRole("list", { name: "Đón từng trẻ" });
  expect(await within(list).findByText("Dị ứng: trứng")).toBeInTheDocument();
});

test("a device that has lost its connection says so before the next read is due", async () => {
  const { handler } = classDayApi([kid(12, "Cún")]);
  await renderApp(PAGE, handler);
  await attendanceRow("Cún");
  goOffline();
  await waitFor(async () =>
    expect(await attendanceRow("Cún")).toHaveTextContent("có thể có dị ứng mới"),
  );
});
