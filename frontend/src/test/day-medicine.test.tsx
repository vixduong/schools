import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { DayMedicine } from "@/api/preschool";
import { shiftDay, viDate } from "@/lib/attendance";
import { asked, BOARD, classDayApi, kid, TEACHER, TODAY } from "./class-day-fixtures";
import { goOffline, renderApp } from "./render-app";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

const PAGE = `/classes/5/days/${TODAY}`;
const giving = (over: Partial<DayMedicine["given"][number]> = {}) => ({
  id: 60,
  on: TODAY,
  time: "11:30:00",
  was_given: true,
  note: "",
  corrects: null,
  corrected: false,
  by_name: "Cô Mai",
  ...over,
});
const CLASS = [kid(11, "Bông"), kid(12, "Cún")];
const OTHER = asked({
  id: 41,
  student: 12,
  student_name: "Cún",
  medicine: "Hạ sốt",
  dose: "1 gói",
});

function medicineApi(medicine: DayMedicine[], students = CLASS, me: unknown = TEACHER, on = TODAY) {
  const api = classDayApi(students, me, on);
  api.day.medicine = medicine;
  return api;
}
const panel = () => screen.findByRole("region", { name: /^Thuốc/ });
const item = async (name: string) =>
  (await within(await panel()).findByText(name)).closest("li") as HTMLElement;
const start = async (name: string, label = /^Ghi đã cho thuốc/) => {
  fireEvent.click(within(await item(name)).getByRole("button", { name: label }));
  return screen.findByRole("dialog");
};
const timeIn = (dialog: HTMLElement, value: string) =>
  fireEvent.change(within(dialog).getByLabelText("Giờ cho"), { target: { value } });
const confirm = (dialog: HTMLElement) =>
  fireEvent.click(within(dialog).getByRole("button", { name: "Xác nhận đã cho" }));
/** How often the list was asked for. */
const reads = (calls: Request[]) =>
  calls.filter((r) => /\/days\/.*\/medicine\/$/.test(r.url)).length;
const pause = () => new Promise((resolve) => setTimeout(resolve, 50));

test("what is to be given stands above the class, with whose, how much and when", async () => {
  const { handler } = medicineApi([asked(), { ...OTHER, given: [giving()] }]);
  await renderApp(PAGE, handler);
  const bong = await item("Bông");
  expect(screen.getByRole("heading", { name: "Thuốc hôm nay" })).toBeInTheDocument();
  for (const text of ["Siro ho Prospan", "5 ml", "Sau bữa trưa", "Chị Hoa", "Chưa cho"])
    expect(bong).toHaveTextContent(text);
  expect(await item("Cún")).toHaveTextContent("Đã cho lúc 11:30 · Cô Mai ghi");
  expect(await panel()).toHaveTextContent("Còn 1 lần chưa cho.");
  const tabs = screen.getByRole("tablist");
  expect(bong.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("name, medicine, dose and time are read back, and recorded for that request alone", async () => {
  const { handler, writes, day } = medicineApi([asked(), OTHER]);
  const { queryClient } = await renderApp(PAGE, handler);
  const dialog = await start("Cún");
  timeIn(dialog, "00:01");
  const said = `Cún đã được cho Hạ sốt (liều: 1 gói; dặn: Sau bữa trưa) lúc 00:01 ngày ${viDate(TODAY)}.`;
  expect(dialog).toHaveTextContent(said);
  // The list read again in another order, with one more in front: the dialog stays with its own.
  day.medicine = [asked({ id: 39, medicine: "Men tiêu hóa" }), asked(), OTHER];
  await queryClient.invalidateQueries();
  expect(dialog).toHaveTextContent(said);
  day.medicine = [asked(), { ...OTHER, given: [giving({ time: "00:01:00", by_name: "Cô Lan" })] }];
  confirm(dialog);
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(writes).toEqual([
    {
      path: "/api/preschool/medicine/41/given/",
      body: { on: TODAY, time: "00:01", was_given: true, note: "", corrects: null },
    },
  ]);
  await waitFor(async () => expect(await item("Cún")).toHaveTextContent("Đã cho lúc 00:01"));
  expect(await item("Bông")).toHaveTextContent("Chưa cho");
});

test("two requests of one medicine and dose are told apart by when each is given", async () => {
  const { handler, writes } = medicineApi([asked(), asked({ id: 42, when_to_give: "Sau bữa xế" })]);
  await renderApp(PAGE, handler);
  await panel();
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Ghi đã cho thuốc, Bông, Siro ho Prospan, Sau bữa xế",
    }),
  );
  const dialog = await screen.findByRole("dialog");
  timeIn(dialog, "00:01");
  expect(dialog).toHaveTextContent("Siro ho Prospan (liều: 5 ml; dặn: Sau bữa xế) lúc 00:01");
  confirm(dialog);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]!.path).toBe("/api/preschool/medicine/42/given/");
});

test("offline the list says that it may be old, and when it was read", async () => {
  const { handler } = medicineApi([asked()]);
  const { queryClient } = await renderApp(PAGE, handler);
  await item("Bông");
  expect(await panel()).toHaveTextContent(/Đọc lúc \d\d:\d\d\./);
  goOffline();
  void queryClient.invalidateQueries();
  expect(await within(await panel()).findByRole("alert")).toHaveTextContent(
    "Dưới đây là bản đọc trước đó, có thể đã cũ.",
  );
});

test("recording a giving does not make the list look read just now", async () => {
  const { handler, day } = medicineApi([asked(), OTHER]);
  vi.useFakeTimers({ now: new Date(`${TODAY}T05:00:00Z`), toFake: ["Date"] });
  await renderApp(PAGE, handler);
  const dialog = await start("Bông");
  await waitFor(async () => expect(screen.getByText("Đọc lúc 12:00.")).toBeInTheDocument());
  vi.setSystemTime(new Date(`${TODAY}T05:20:00Z`));
  day.fail = "/medicine/";
  confirm(dialog);
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(await within(await panel()).findByRole("alert")).toHaveTextContent("có thể đã cũ");
  expect(await panel()).toHaveTextContent("Đọc lúc 12:00.");
});

test("the list is read again as the dialog opens, and a giving found there is named", async () => {
  const { handler, day } = medicineApi([asked()]);
  const { calls } = await renderApp(PAGE, handler);
  await item("Bông");
  const before = reads(calls);
  day.medicine = [asked({ given: [giving()] })];
  const dialog = await start("Bông");
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Thuốc này đã có người ghi");
  expect(reads(calls)).toBe(before + 1);
});

test("a dialog whose list could not be read again says so", async () => {
  const { handler, day } = medicineApi([asked()]);
  await renderApp(PAGE, handler);
  await item("Bông");
  day.fail = "/medicine/";
  const dialog = await start("Bông");
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Không đọc lại được danh sách",
  );
});

test("closing puts the focus back on the button pressed, or on the one left in the row", async () => {
  const { handler, day } = medicineApi([asked(), OTHER]);
  await renderApp(PAGE, handler);
  const pressed = within(await item("Cún")).getByRole("button");
  pressed.focus();
  fireEvent.click(within(await start("Cún")).getByRole("button", { name: "Đóng" }));
  await waitFor(() => expect(pressed).toHaveFocus());
  day.answer = () => {
    day.medicine = [asked(), { ...OTHER, given: [giving()] }];
    return { status: 201, body: giving() };
  };
  confirm(await start("Cún"));
  await waitFor(async () =>
    expect(within(await item("Cún")).getByRole("button", { name: /^Sửa/ })).toHaveFocus(),
  );
});

test("a giving that failed is not shown as given", async () => {
  const { handler, day } = medicineApi([asked()]);
  await renderApp(PAGE, handler);
  const dialog = await start("Bông");
  timeIn(dialog, "00:01");
  day.answer = () => ({ status: 503 });
  confirm(dialog);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  expect(screen.queryByText(/Đã cho lúc/)).not.toBeInTheDocument();
  expect(screen.getByText("Chưa cho")).toBeInTheDocument();
});

test("a giving whose answer was lost is read again, not recorded twice", async () => {
  const { handler, day, writes } = medicineApi([asked()]);
  await renderApp(PAGE, handler);
  const dialog = await start("Bông");
  timeIn(dialog, "11:30");
  day.answer = () => {
    day.medicine = [asked({ given: [giving({ by_name: "Cô Lan" })] })];
    return { status: 502 };
  };
  confirm(dialog);
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(await item("Bông")).toHaveTextContent("Đã cho lúc 11:30 · Cô Lan ghi");
  expect(
    within(await item("Bông")).queryByRole("button", { name: /^Ghi/ }),
  ).not.toBeInTheDocument();
  expect(writes).toHaveLength(1);
});

test("one a colleague has recorded meanwhile is named, and not recorded over", async () => {
  const { handler, day, writes } = medicineApi([asked()]);
  const { queryClient } = await renderApp(PAGE, handler);
  const dialog = await start("Bông");
  timeIn(dialog, "11:45");
  day.medicine = [asked({ given: [giving()] })];
  await queryClient.invalidateQueries();
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Thuốc này đã có người ghi: Đã cho lúc 11:30 · Cô Mai ghi",
  );
  expect(within(dialog).getByRole("button", { name: "Xác nhận đã cho" })).toBeDisabled();
  expect(writes).toHaveLength(0);
});

test("a request withdrawn while the dialog is open says so; an earlier dose can be recorded", async () => {
  const { handler, day } = medicineApi([asked()]);
  const { queryClient } = await renderApp(PAGE, handler);
  const dialog = await start("Bông");
  day.medicine = [
    asked({ status: "withdrawn", in_force: false, withdrawn_at: `${TODAY}T05:00:00Z` }),
  ];
  await queryClient.invalidateQueries();
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Phụ huynh đã rút yêu cầu lúc 12:00",
  );
  // The hour of now is after the withdrawal: it is not offered.
  expect(within(dialog).getByLabelText("Giờ cho")).toHaveValue("");
  fireEvent.click(within(dialog).getByRole("button", { name: "Đóng" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  const bong = await item("Bông");
  expect(bong).toHaveTextContent("Không cho nữa");
  expect(
    within(bong).getByRole("button", { name: /^Ghi lần đã cho trước khi rút/ }),
  ).toBeInTheDocument();
  expect(await panel()).not.toHaveTextContent("Còn 1 lần chưa cho.");
  const again = await start("Bông", /^Ghi lần đã cho trước khi rút/);
  expect(within(again).getByLabelText("Giờ cho")).toHaveValue("");
});

test("a request whose sender is no Guardian any more is not given", async () => {
  const { handler } = medicineApi([asked({ in_force: false })]);
  await renderApp(PAGE, handler);
  const bong = await item("Bông");
  expect(bong).toHaveTextContent("Người gửi không còn là phụ huynh của trẻ. Không cho thuốc.");
  expect(within(bong).queryByRole("button")).not.toBeInTheDocument();
});

test.each([
  ["absent_excused", "Trẻ vắng hôm nay."],
  [null, "Điểm danh trẻ trước khi ghi đã cho thuốc."],
] as const)("a child marked %s is not recorded as given", async (attendance, words) => {
  const { handler } = medicineApi([asked()], [kid(11, "Bông", null, { attendance })]);
  await renderApp(PAGE, handler);
  const bong = await item("Bông");
  expect(bong).toHaveTextContent(words);
  expect(within(bong).queryByRole("button")).not.toBeInTheDocument();
});

test("a giving recorded by mistake is mended by a new one, that says it was not given", async () => {
  const { handler, writes } = medicineApi([asked({ given: [giving()] })]);
  await renderApp(PAGE, handler);
  const dialog = await start("Bông", /^Sửa lần cho thuốc/);
  expect(within(dialog).getByLabelText("Giờ cho")).toHaveValue("11:30");
  fireEvent.click(within(dialog).getByRole("radio", { name: "Không cho, ghi nhầm" }));
  expect(dialog).toHaveTextContent(
    `Bông không được cho Siro ho Prospan (liều: 5 ml; dặn: Sau bữa trưa) ngày ${viDate(TODAY)}.`,
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Lưu, phụ huynh thấy ngay" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({
    path: "/api/preschool/medicine/40/given/",
    body: { on: TODAY, time: "11:30", was_given: false, note: "", corrects: 60 },
  });
});

test("a giving is mended only when something in it changed", async () => {
  const { handler } = medicineApi([asked({ given: [giving({ note: "Con uống hết" })] })]);
  await renderApp(PAGE, handler);
  const dialog = await start("Bông", /^Sửa lần cho thuốc/);
  const saves = within(dialog).getByRole("button", { name: "Lưu, phụ huynh thấy ngay" });
  expect(saves).toBeDisabled();
  timeIn(dialog, "11:20");
  expect(saves).toBeEnabled();
  timeIn(dialog, "11:30");
  expect(saves).toBeDisabled();
});

test("the note of a giving goes with it when it was not made, but not one just typed", async () => {
  const { handler } = medicineApi([asked({ given: [giving({ note: "Con uống hết" })] })]);
  await renderApp(PAGE, handler);
  const dialog = await start("Bông", /^Sửa lần cho thuốc/);
  const note = within(dialog).getByLabelText(/^Ghi chú/);
  const choose = (name: string) => fireEvent.click(within(dialog).getByRole("radio", { name }));
  choose("Không cho, ghi nhầm");
  expect(note).toHaveValue("");
  choose("Đã cho");
  expect(note).toHaveValue("Con uống hết");
  fireEvent.change(note, { target: { value: "Ghi nhầm trẻ" } });
  choose("Không cho, ghi nhầm");
  expect(note).toHaveValue("Ghi nhầm trẻ");
});

test("one mended as not given keeps its hour, whatever was typed before the field went away", async () => {
  const { handler, writes } = medicineApi([asked({ given: [giving()] })]);
  await renderApp(PAGE, handler);
  const dialog = await start("Bông", /^Sửa lần cho thuốc/);
  timeIn(dialog, "");
  fireEvent.click(within(dialog).getByRole("radio", { name: "Không cho, ghi nhầm" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Lưu, phụ huynh thấy ngay" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]!.body).toMatchObject({ was_given: false, time: "11:30", corrects: 60 });
});

test("one mended as not given counts as not given, says so, and is given with a new row", async () => {
  const { handler, writes } = medicineApi([
    asked({ given: [giving({ id: 61, corrects: 60, corrected: true, was_given: false })] }),
  ]);
  await renderApp(PAGE, handler);
  const bong = await item("Bông");
  expect(bong).toHaveTextContent("Không cho. Lần ghi trước là ghi nhầm, đã sửa · Cô Mai ghi");
  expect(bong).not.toHaveTextContent("Đã cho lúc");
  expect(await panel()).toHaveTextContent("Còn 1 lần chưa cho.");
  const dialog = await start("Bông");
  timeIn(dialog, "00:01");
  confirm(dialog);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]!.body).toMatchObject({ was_given: true, time: "00:01", corrects: 61 });
});

test("a day before today is named in the dialog, and its hour is asked for", async () => {
  const yesterday = shiftDay(TODAY, -1);
  const { handler, writes } = medicineApi(
    [asked({ from_on: yesterday })],
    CLASS,
    TEACHER,
    yesterday,
  );
  await renderApp(`/classes/5/days/${yesterday}`, handler);
  const dialog = await start("Bông");
  expect(dialog).toHaveTextContent(`Ngày ${viDate(yesterday)}, không phải hôm nay`);
  expect(within(dialog).getByLabelText("Giờ cho")).toHaveValue("");
  confirm(dialog);
  expect(await within(dialog).findByText("Nhập giờ.")).toBeInTheDocument();
  await pause();
  expect(writes).toHaveLength(0);
});

test("the principal board records it too", async () => {
  const { handler } = medicineApi([asked()], CLASS, BOARD);
  await renderApp(PAGE, handler);
  expect(await start("Bông")).toBeInTheDocument();
});

test("a day older than 7 days is only read", async () => {
  const before = shiftDay(TODAY, -8);
  const { handler } = medicineApi([asked({ from_on: before })], CLASS, TEACHER, before);
  await renderApp(`/classes/5/days/${before}`, handler);
  expect(within(await item("Bông")).queryByRole("button")).not.toBeInTheDocument();
});

test("medicine that cannot be read is said, never shown as none", async () => {
  const { handler, day } = medicineApi([]);
  day.fail = "/medicine/";
  await renderApp(PAGE, handler);
  expect(await within(await panel()).findByRole("alert")).toHaveTextContent(
    "Không tải được thuốc cần cho trẻ.",
  );
  expect(screen.queryByText(/Không có thuốc nào/)).not.toBeInTheDocument();
});

test("a day without medicine says so in a line", async () => {
  const { handler } = medicineApi([]);
  await renderApp(PAGE, handler);
  expect(await screen.findByText("Không có thuốc nào phụ huynh nhờ cho.")).toBeInTheDocument();
});

test.each([
  ["medicinegiven_once_per_request_day", "Thuốc này đã được ghi cho ngày này."],
  ["medicinegiven_not_withdrawn", "Phụ huynh đã rút yêu cầu"],
  ["medicinegiven_child_is_present", "Trẻ chưa được điểm danh có mặt."],
  ["medicinegiven_not_in_the_future", "Giờ này chưa đến."],
])("a refused giving (%s) is said in words", async (rule, words) => {
  const { handler, day } = medicineApi([asked()]);
  await renderApp(PAGE, handler);
  const dialog = await start("Bông");
  timeIn(dialog, "11:30");
  day.answer = () => ({ status: 400, body: { constraint: [rule] } });
  confirm(dialog);
  expect(await within(dialog).findByText(new RegExp(words))).toBeInTheDocument();
});
