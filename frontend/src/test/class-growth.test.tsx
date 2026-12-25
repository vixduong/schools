import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { Growth, GrowthSheet } from "@/api/preschool";
import { shiftDay, viDate } from "@/lib/attendance";
import { countDrafts } from "@/lib/drafts";
import { BOARD, TEACHER } from "./class-day-fixtures";
import { measured, TODAY } from "./health-record-fixtures";
import { goOffline, ME, type Reply, renderApp } from "./render-app";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

const PAGE = `/classes/5/growth/${TODAY}`;
const BEFORE = shiftDay(TODAY, -30);
const child = (id: number, name: string, m: Growth | null = null) => ({ id, name, measured: m });
type Row = {
  student: number;
  height_cm: string | null;
  weight_kg: string | null;
  expected: number | null;
};

/** The measurements of class 5 on a day, held as the server would: a test changes `sheet` behind
 * the page. `last` is each child's measurement of 30 days before. */
function growthApi(students: GrowthSheet["students"], me: unknown = TEACHER) {
  const sheet = {
    students,
    canWrite: true,
    last: {} as Record<number, Growth>,
    answer: undefined as (() => Reply | Promise<Reply>) | undefined,
    fail: undefined as string | undefined, // the reads whose path has this answer 500
  };
  const saves: { on: string | null; measurements: Row[] }[] = [];
  const records: number[] = []; // whose record was opened, each an entry of the audit log
  let next = 80;
  const apply = (rows: Row[], by_name = "Cô Lan") => {
    sheet.students = sheet.students.map((s) => {
      const row = rows.find((r) => r.student === s.id);
      if (!row) return s;
      const { height_cm, weight_kg } = row;
      const corrected = !!s.measured;
      return { ...s, measured: measured({ id: next++, height_cm, weight_kg, corrected, by_name }) };
    });
  };
  const handler = async (r: Request): Promise<Reply | undefined> => {
    const { pathname: path, searchParams } = new URL(r.url);
    if (path === "/api/auth/me/") return { status: 200, body: me };
    if (path === "/api/auth/logout/") return { status: 204 };
    const on = searchParams.get("on");
    const body = () => ({
      status: 200,
      body: {
        school_class: 5,
        class_name: "Mầm",
        on,
        can_write: sheet.canWrite,
        students: sheet.students,
      },
    });
    if (r.method === "GET") {
      if (sheet.fail && path.includes(sheet.fail)) return { status: 500 };
      if (path === "/api/preschool/classes/5/growth/") return body();
      const student = Number(/students\/(\d+)\/health\/$/.exec(path)?.[1]);
      if (!student) return;
      records.push(student);
      const last = sheet.last[student];
      return {
        status: 200,
        body: {
          id: student,
          name: "",
          can_write: true,
          conditions: [],
          growth: last ? [last] : [],
        },
      };
    }
    if (path !== "/api/preschool/classes/5/growth/") return;
    const { measurements } = await r.clone().json();
    saves.push({ on, measurements });
    if (sheet.answer) return sheet.answer();
    apply(measurements);
    return body();
  };
  return { sheet, saves, records, handler, apply };
}
const row = (name: string) => screen.findByRole("group", { name: `Cân đo, ${name}` });
const field = async (name: string, label: RegExp) => within(await row(name)).getByLabelText(label);
const TALL = /^Chiều cao \(cm\)/;
const HEAVY = /^Cân nặng \(kg\)/;
const type = async (name: string, tall: string, heavy: string) => {
  fireEvent.change(await field(name, TALL), { target: { value: tall } });
  fireEvent.change(await field(name, HEAVY), { target: { value: heavy } });
};
const button = () => screen.getByRole("button", { name: /lưu/i });
const save = () => fireEvent.click(button());
const saved = () => screen.findByText(/^Đã lưu lúc \d\d:\d\d\./);
const pause = () => new Promise((resolve) => setTimeout(resolve, 50));

test("the class is measured on one page, and only the children measured are sent", async () => {
  const { handler, saves } = growthApi([
    child(11, "Bông"),
    child(12, "Cún", measured({ id: 52, height_cm: "97.0" })),
    child(13, "Dâu"),
  ]);
  await renderApp(PAGE, handler);
  expect(await field("Cún", TALL)).toHaveValue("97,0");
  expect(await field("Bông", TALL)).toHaveValue("");
  await type("Bông", "95,5", "14");
  await type("Cún", "96,5", "14,2");
  save();
  await saved();
  expect(saves).toEqual([
    {
      on: TODAY,
      measurements: [
        { student: 11, height_cm: "95.5", weight_kg: "14.0", expected: null },
        { student: 12, height_cm: "96.5", weight_kg: "14.2", expected: 52 },
      ],
    },
  ]);
  expect(await field("Bông", TALL)).toHaveValue("95,5");
  expect(await row("Cún")).toHaveTextContent("Cô Lan ghi · Đã sửa lại");
  expect(countDrafts(ME.account.id)).toBe(0);
});

test("a figure saved can be typed over, one sign at a time", async () => {
  const { handler } = growthApi([child(11, "Bông", measured())]);
  await renderApp(PAGE, handler);
  for (const text of ["95,", "95", "95.0", "9", ""]) {
    fireEvent.change(await field("Bông", TALL), { target: { value: text } });
    expect(await field("Bông", TALL)).toHaveValue(text);
  }
});

test.each([
  ["95,5", "", HEAVY, "Nhập cả cân nặng."],
  ["95,55", "14", TALL, "Nhập số, nhiều nhất một chữ số sau dấu phẩy, ví dụ 95,5."],
  ["14,2", "95", TALL, "Có thể đã nhập nhầm ô: chiều cao tính bằng cm, cân nặng bằng kg."],
  ["95", "81", HEAVY, "Cân nặng từ 2 đến 80 kg."],
])(
  "%s and %s are refused under their field, and nothing is sent",
  async (tall, heavy, at, text) => {
    const { handler, saves, records } = growthApi([child(11, "Bông"), child(12, "Cún")]);
    await renderApp(PAGE, handler);
    await type("Cún", "96", "14");
    await type("Bông", tall, heavy);
    save();
    expect(await field("Bông", at)).toHaveAccessibleDescription(text);
    expect(await field("Bông", at)).toHaveFocus();
    await pause();
    expect(saves).toHaveLength(0);
    expect(records).toHaveLength(0);
  },
);

test("a figure far from the child's last one is asked about before anything is sent", async () => {
  const { handler, sheet, saves, records } = growthApi([child(11, "Bông"), child(12, "Cún")]);
  sheet.last = {
    11: measured({ on: BEFORE, height_cm: "89.0", weight_kg: "13.5" }),
    12: measured({ on: BEFORE, height_cm: "95.0", weight_kg: "14.0" }),
  };
  await renderApp(PAGE, handler);
  await type("Bông", "98", "13,8");
  await type("Cún", "95,5", "14,2");
  save();
  expect(await within(await row("Bông")).findByRole("alert")).toHaveTextContent(
    `Chiều cao khác nhiều so với lần trước. Ngày ${viDate(BEFORE)}: 89,0 cm · 13,5 kg. Lần này: 98,0 cm · 13,8 kg.`,
  );
  expect(within(await row("Cún")).queryByRole("alert")).not.toBeInTheDocument();
  expect(saves).toHaveLength(0);
  expect(button()).toHaveAccessibleName("Số đo đúng, lưu");
  save();
  await saved();
  expect(saves[0]!.measurements.map((m) => m.height_cm)).toEqual(["98.0", "95.5"]);
  // Each record opened is an entry of the audit log: once for a child on this page.
  expect(records.sort()).toEqual([11, 12]);
});

test("figures changed after the question are looked at again", async () => {
  const { handler, sheet, saves, records } = growthApi([child(11, "Bông")]);
  sheet.last = { 11: measured({ on: BEFORE, height_cm: "89.0", weight_kg: "13.5" }) };
  await renderApp(PAGE, handler);
  await type("Bông", "98", "13,8");
  save();
  await within(await row("Bông")).findByRole("alert");
  await type("Bông", "99", "13,8");
  expect(within(await row("Bông")).queryByRole("alert")).not.toBeInTheDocument();
  save();
  expect(await within(await row("Bông")).findByRole("alert")).toHaveTextContent("99,0 cm");
  await type("Bông", "89", "13,8");
  save();
  await saved();
  expect(saves.map((s) => s.measurements[0]!.height_cm)).toEqual(["89.0"]);
  expect(records).toEqual([11]);
});

test("a last measurement that cannot be read is said, never passed over", async () => {
  const { handler, sheet, saves } = growthApi([child(11, "Bông")]);
  await renderApp(PAGE, handler);
  await type("Bông", "98", "13,8");
  sheet.fail = "/health/";
  save();
  expect(await within(await row("Bông")).findByRole("alert")).toHaveTextContent(
    "Không đọc được lần đo trước nên chưa so được. Lần này: 98,0 cm · 13,8 kg.",
  );
  expect(saves).toHaveLength(0);
});

test("without a connection nothing is said to be saved, and what is typed stays", async () => {
  const { handler } = growthApi([child(11, "Bông")]);
  await renderApp(PAGE, handler);
  await type("Bông", "95", "14");
  goOffline();
  save();
  expect(await screen.findByText(/Không kết nối được máy chủ/)).toHaveAttribute("role", "alert");
  expect(await field("Bông", TALL)).toHaveValue("95");
  expect(screen.getByRole("status")).toHaveTextContent("Chưa lưu 1 trẻ.");
  expect(countDrafts(ME.account.id)).toBe(1);
});

test("a colleague's measurement is not written over: theirs is named, and one is chosen", async () => {
  const { handler, sheet, saves, apply } = growthApi([child(11, "Bông"), child(12, "Cún")]);
  await renderApp(PAGE, handler);
  await type("Bông", "95", "14");
  await type("Cún", "96", "15");
  apply(
    [
      { student: 11, height_cm: "95.4", weight_kg: "14.1", expected: null },
      { student: 12, height_cm: "96.6", weight_kg: "15.1", expected: null },
    ],
    "Cô Mai",
  );
  const theirs = sheet.students.map((s) => s.measured!.id);
  sheet.answer = () => ({
    status: 400,
    body: {
      measurements: [
        { student: 11, code: "changed_meanwhile" },
        { student: 12, code: "changed_meanwhile" },
      ],
    },
  });
  save();
  expect(await screen.findByText(/người khác vừa ghi cho Bông, Cún/)).toBeInTheDocument();
  await waitFor(async () =>
    expect(await row("Bông")).toHaveTextContent("Người khác đã lưu: 95,4 cm · 14,1 kg."),
  );
  sheet.answer = undefined;
  save(); // not while there is something to choose
  await pause();
  expect(saves).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Giữ của tôi, Bông" }));
  fireEvent.click(screen.getByRole("button", { name: "Dùng số đo đang có, Cún" }));
  expect(await field("Cún", TALL)).toHaveValue("96,6");
  save();
  await saved();
  expect(saves[1]!.measurements).toEqual([
    { student: 11, height_cm: "95.0", weight_kg: "14.0", expected: theirs[0] },
  ]);
});

test("a save whose answer was lost is read again: what is there is not sent twice", async () => {
  const { handler, sheet, saves, apply } = growthApi([child(11, "Bông"), child(12, "Cún")]);
  await renderApp(PAGE, handler);
  await type("Bông", "95", "14");
  sheet.answer = () => {
    apply(saves[0]!.measurements);
    return { status: 502 };
  };
  save();
  await waitFor(async () => expect(await row("Bông")).toHaveTextContent("Cô Lan ghi"));
  expect(await field("Bông", TALL)).toHaveValue("95,0");
  expect(button()).toBeDisabled();
  expect(countDrafts(ME.account.id)).toBe(0);
});

test("a save that failed says so, and what is typed stays to be sent", async () => {
  const { handler, sheet, saves } = growthApi([child(11, "Bông")]);
  await renderApp(PAGE, handler);
  await type("Bông", "95", "14");
  sheet.answer = () => ({ status: 503 });
  save();
  expect(await screen.findByText(/Không kết nối được máy chủ/)).toBeInTheDocument();
  expect(await field("Bông", TALL)).toHaveValue("95");
  sheet.answer = undefined;
  await waitFor(() => expect(button()).toBeEnabled());
  save();
  await saved();
  expect(saves).toHaveLength(2);
});

test("a saved measurement emptied is taken back only after a question", async () => {
  const { handler, saves } = growthApi([child(11, "Bông", measured())]);
  await renderApp(PAGE, handler);
  await type("Bông", "", "");
  save();
  expect(await within(await row("Bông")).findByRole("alert")).toHaveTextContent(
    "Bỏ số đo đã lưu: 95,0 cm · 14,2 kg.",
  );
  expect(await row("Bông")).not.toHaveTextContent("Xem lại số vừa nhập");
  expect(button()).toHaveAccessibleName("Bỏ số đo, lưu");
  expect(saves).toHaveLength(0);
  save();
  await saved();
  expect(saves[0]!.measurements).toEqual([
    { student: 11, height_cm: null, weight_kg: null, expected: 50 },
  ]);
  expect(await row("Bông")).toHaveTextContent("Đã bỏ số đo");
});

test("a removal and a far figure asked about together are answered as looked at", async () => {
  const { handler, sheet } = growthApi([child(11, "Bông", measured()), child(12, "Cún")]);
  sheet.last = { 12: measured({ on: BEFORE, height_cm: "89.0", weight_kg: "13.5" }) };
  await renderApp(PAGE, handler);
  await type("Bông", "", "");
  await type("Cún", "98", "13,8");
  save();
  expect(await within(await row("Cún")).findByRole("alert")).toHaveTextContent(
    "Xem lại số vừa nhập.",
  );
  expect(button()).toHaveAccessibleName("Đã xem lại, lưu");
});

test("the focus goes to the first question, where a second Enter sends nothing", async () => {
  const { handler, sheet } = growthApi([child(11, "Bông"), child(12, "Cún")]);
  const last = measured({ on: BEFORE, height_cm: "89.0", weight_kg: "13.5" });
  sheet.last = { 11: last, 12: last };
  await renderApp(PAGE, handler);
  await type("Bông", "98", "13,8");
  await type("Cún", "98", "13,8");
  save();
  const question = await within(await row("Bông")).findByRole("alert");
  await waitFor(() => expect(question).toHaveFocus());
  // Typed away and back: the question is there again, and the field keeps the focus.
  const tall = await field("Bông", TALL);
  tall.focus();
  await type("Bông", "9", "13,8");
  await type("Bông", "98", "13,8");
  expect(within(await row("Bông")).getByRole("alert")).toBeInTheDocument();
  expect(tall).toHaveFocus();
});

test.each([
  ["95,0", false],
  ["95", true], // the same figure, seen as such once the field is left
])("a figure typed and put back as %s is not unsaved", async (back, leaves) => {
  const { handler } = growthApi([child(11, "Bông", measured()), child(12, "Cún")]);
  const { history } = await renderApp(PAGE, handler);
  const tall = await field("Bông", TALL);
  fireEvent.change(tall, { target: { value: "96" } });
  fireEvent.change(tall, { target: { value: back } });
  if (leaves) fireEvent.blur(tall);
  expect(tall).toHaveValue("95,0");
  expect(countDrafts(ME.account.id)).toBe(0);
  const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
  history.push("/");
  await waitFor(() => expect(history.location.pathname).toBe("/"));
  expect(ask).not.toHaveBeenCalled();
});

test("one measured after its measurement was taken back names what it follows", async () => {
  const { handler, saves } = growthApi([
    child(11, "Bông", measured({ id: 53, height_cm: null, weight_kg: null, corrected: true })),
  ]);
  await renderApp(PAGE, handler);
  expect(await row("Bông")).toHaveTextContent("Đã bỏ số đo");
  await type("Bông", "95", "14");
  save();
  await saved();
  expect(saves[0]!.measurements[0]!.expected).toBe(53);
});

test("what was typed outlives the page, is offered for its own day alone, and is not a word", async () => {
  const { handler } = growthApi([child(11, "Bông")]);
  await renderApp(PAGE, handler);
  await type("Bông", "95", "14");
  cleanup(); // the browser went
  expect(JSON.stringify(localStorage)).not.toContain("Bông");
  await renderApp(`/classes/5/growth/${shiftDay(TODAY, -1)}`, handler);
  expect(await field("Bông", TALL)).toHaveValue("");
  expect(screen.queryByRole("button", { name: "Khôi phục" })).not.toBeInTheDocument();
  cleanup();
  await renderApp(PAGE, handler);
  expect(await field("Bông", TALL)).toHaveValue("");
  fireEvent.click(await screen.findByRole("button", { name: "Khôi phục" }));
  expect(await field("Bông", TALL)).toHaveValue("95");
});

test("leaving asks, and signing out names the children not saved and leaves nothing", async () => {
  const { handler } = growthApi([child(11, "Bông")]);
  const { history, queryClient } = await renderApp(PAGE, handler);
  await type("Bông", "95", "14");
  const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.click(screen.getByRole("link", { name: "Ngày trước" }));
  await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
  expect(history.location.pathname).toBe(PAGE);
  ask.mockReturnValue(true);
  fireEvent.click(screen.getByRole("button", { name: "Đăng xuất" }));
  expect(ask.mock.calls[1]?.[0]).toContain("Còn số đo của 1 trẻ chưa lưu");
  await waitFor(() => expect(countDrafts(ME.account.id)).toBe(0));
  expect(queryClient.getQueryCache().findAll({ queryKey: ["preschool"] })).toHaveLength(0);
});

test("the day of the address is the one read and written", async () => {
  const on = shiftDay(TODAY, -2);
  const { handler, saves } = growthApi([child(11, "Bông")]);
  await renderApp(`/classes/5/growth/${on}`, handler);
  await row("Bông");
  expect(screen.getByText(new RegExp(viDate(on)))).toHaveTextContent("Lớp Mầm");
  await type("Bông", "95", "14");
  save();
  await saved();
  expect(saves[0]!.on).toBe(on);
});

test("a day past is only read; the principal board measures too", async () => {
  const past = growthApi([child(11, "Bông", measured()), child(12, "Cún")]);
  past.sheet.canWrite = false;
  await renderApp(`/classes/5/growth/${shiftDay(TODAY, -9)}`, past.handler);
  const list = await screen.findByRole("list", { name: "Trẻ trong lớp" });
  expect(list).toHaveTextContent("95,0 cm · 14,2 kg");
  expect(list).toHaveTextContent("Chưa đo");
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(screen.getByText(/Đã quá 7 ngày/)).toBeInTheDocument();
  cleanup();
  const { handler } = growthApi([child(11, "Bông")], BOARD);
  await renderApp(PAGE, handler);
  expect(await field("Bông", TALL)).toBeEnabled();
});

test("a sheet that cannot be read is not an empty class; read before, it says it may be old", async () => {
  const { handler, sheet } = growthApi([child(11, "Bông")]);
  const { queryClient } = await renderApp(PAGE, handler);
  await row("Bông");
  sheet.fail = "/growth/";
  await queryClient.invalidateQueries();
  expect(await screen.findByRole("alert")).toHaveTextContent("có thể đã cũ");
  cleanup();
  await renderApp(PAGE, handler);
  expect(await screen.findByRole("alert")).toHaveTextContent("Không mở được bảng cân đo");
});

test("each child's record is one press away, and the page of the day leads here", async () => {
  const { handler } = growthApi([child(11, "Bông")]);
  await renderApp(PAGE, handler);
  expect(
    within(await row("Bông")).getByRole("link", { name: "Hồ sơ sức khỏe, Bông" }),
  ).toHaveAttribute("href", "/students/11/health");
  cleanup();
  const { classDayApi, kid } = await import("./class-day-fixtures");
  await renderApp(`/classes/5/days/${TODAY}`, classDayApi([kid(11, "Bông")]).handler);
  expect(await screen.findByRole("link", { name: "Hồ sơ sức khỏe và cân đo" })).toHaveAttribute(
    "href",
    PAGE,
  );
});
