import { focusManager } from "@tanstack/react-query";
import { act as settle, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { dayQuery } from "@/api/preschool";
import { shiftDay, viDate } from "@/lib/attendance";
import { BOARD, TEACHER } from "./class-day-fixtures";
import {
  apply,
  condition,
  measured,
  PROPOSED,
  recordApi as recordOf,
  TODAY,
} from "./health-record-fixtures";
import { goOffline, renderApp } from "./render-app";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  focusManager.setFocused(undefined);
});

const PAGE = "/students/11/health";
const recordApi = (
  conditions: Parameters<typeof recordOf>[1],
  growth?: Parameters<typeof recordOf>[2],
) => recordOf(TEACHER, conditions, growth);
// Also behind an open dialog.
const region = (name: string) => screen.findByRole("region", { name, hidden: true });
const conditions = () => region("Dị ứng, bệnh và chế độ ăn");
const growth = () => region("Chiều cao và cân nặng");
const row = async (text: string) =>
  (await within(await conditions()).findByText(text)).closest("li") as HTMLElement;
const press = (place: HTMLElement, name: string | RegExp) =>
  fireEvent.click(within(place).getByRole("button", { name, hidden: true }));
const act = async (text: string, name: string) => {
  press(await row(text), `${name}, ${text}`);
  return screen.findByRole("dialog");
};
const type = (place: HTMLElement, label: string, value: string) =>
  fireEvent.change(within(place).getByLabelText(label), { target: { value } });
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
const add = async () => {
  press(await conditions(), "Thêm dị ứng, bệnh hoặc chế độ ăn");
  return screen.findByRole("dialog");
};
const SAVE = "Lưu, lớp và phụ huynh thấy ngay";
/** As a person does it: the button has the focus as it is pressed. */
const pressFocused = (dialog: HTMLElement, name: string) => {
  within(dialog).getByRole("button", { name }).focus();
  press(dialog, name);
};
const reads = (calls: Request[]) =>
  calls.filter((r) => r.method === "GET" && r.url.endsWith("/students/11/health/")).length;
const fillEgg = (dialog: HTMLElement) => {
  fireEvent.click(within(dialog).getByRole("radio", { name: "Dị ứng" }));
  type(dialog, "Cụ thể là gì", " trứng ");
};

// --- reading -------------------------------------------------------------------------------------

test("what is in force stands first, and what a Guardian said is not shown as confirmed", async () => {
  const ended = condition({
    id: 22,
    what: "tôm",
    ended_on: "2026-11-02",
    ended_by_name: "Cô Lan",
  });
  const { handler } = recordApi([
    condition({ what_to_do: "Tiêm bút adrenaline, gọi 115" }),
    PROPOSED,
    ended,
  ]);
  await renderApp(PAGE, handler);
  expect(await screen.findByRole("heading", { level: 1, name: "Bông" })).toBeInTheDocument();
  const egg = await row("Dị ứng: trứng");
  expect(egg).toHaveTextContent("Tiêm bút adrenaline, gọi 115");
  expect(egg).toHaveTextContent("Từ 05/09/2026 · Cô Mai ghi");
  expect(egg).not.toHaveTextContent("chưa xác nhận");
  expect(await row("Dị ứng: sữa bò")).toHaveTextContent("Phụ huynh báo, chưa xác nhận");
  expect(await row("Dị ứng: sữa bò")).toHaveTextContent("Chị Hoa");
  const over = await row("Dị ứng: tôm");
  expect(over).toHaveTextContent("Hết hiệu lực từ 02/11/2026 · Cô Lan ghi");
  expect(within(over).queryByRole("button")).not.toBeInTheDocument();
});

test("a condition put right says that another one took its place, not that it is over", async () => {
  const { handler } = recordApi([
    condition({ id: 23, what: "trứng gà", corrects: 20 }),
    condition({ ended_on: TODAY, ended_by_name: "Cô Lan" }),
  ]);
  await renderApp(PAGE, handler);
  expect(await row("Dị ứng: trứng")).toHaveTextContent("Đã được sửa lại");
  expect(await row("Dị ứng: trứng")).not.toHaveTextContent("Hết hiệu lực");
});

test("nothing written is not said to be no allergy", async () => {
  const { handler } = recordApi([]);
  await renderApp(PAGE, handler);
  expect(await conditions()).toHaveTextContent(
    "Trường chưa ghi gì. Trẻ vẫn có thể có dị ứng: hỏi phụ huynh nếu chưa chắc.",
  );
  expect(await growth()).toHaveTextContent("Chưa có lần đo nào.");
});

test("a record that cannot be read says so, and shows nothing as empty", async () => {
  const { handler, record } = recordApi([condition()]);
  record.fail = 403;
  await renderApp(PAGE, handler);
  expect(await screen.findByRole("alert")).toHaveTextContent("Không mở được hồ sơ sức khỏe");
  expect(screen.queryByText(/Trường chưa ghi gì/)).not.toBeInTheDocument();
});

test("a record that could not be read again says that it may be old", async () => {
  const { handler } = recordApi([condition()]);
  const { queryClient } = await renderApp(PAGE, handler);
  await row("Dị ứng: trứng");
  goOffline();
  void queryClient.invalidateQueries();
  expect(await screen.findByRole("alert")).toHaveTextContent("có thể đã cũ");
  expect(await row("Dị ứng: trứng")).toBeInTheDocument();
});

test("coming back to the page does not open the record again: every reading is logged", async () => {
  const { handler } = recordApi([condition()]);
  const { calls } = await renderApp(PAGE, handler);
  await row("Dị ứng: trứng");
  await settle(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  expect(reads(calls)).toBe(1);
});

test("a member who only reads is given nothing to change", async () => {
  const { handler, record } = recordApi([PROPOSED], [measured()]);
  record.can_write = false;
  await renderApp(PAGE, handler);
  expect(within(await conditions()).queryByRole("button")).not.toBeInTheDocument();
  expect(within(await growth()).queryByRole("button")).not.toBeInTheDocument();
});

// --- writing a condition -------------------------------------------------------------------------

test("an allergy is written for the child named, as it will read beside the name", async () => {
  const { handler, writes } = recordApi([]);
  await renderApp(PAGE, handler);
  const dialog = await add();
  expect(dialog).toHaveAccessibleName("Ghi cho Bông");
  press(dialog, SAVE);
  expect(await within(dialog).findByText("Chọn một loại.")).toBeInTheDocument();
  expect(within(dialog).getByText("Nhập nội dung.")).toBeInTheDocument();
  expect(writes).toHaveLength(0);
  fillEgg(dialog);
  type(dialog, "Cần làm gì (không bắt buộc)", "Gọi 115");
  expect(dialog).toHaveTextContent("Cạnh tên trẻ sẽ ghi: Dị ứng: trứng");
  press(dialog, SAVE);
  await closed();
  expect(writes).toEqual([
    {
      path: "/api/preschool/students/11/conditions/",
      body: {
        kind: "allergy",
        what: "trứng",
        what_to_do: "Gọi 115",
        from_on: TODAY,
        corrects: null,
      },
    },
  ]);
  expect(await row("Dị ứng: trứng")).toHaveTextContent("Cô Lan ghi");
});

test("what is missing is said at the field, without a wait or another reading of the record", async () => {
  const { handler } = recordApi([]);
  const { calls } = await renderApp(PAGE, handler);
  const dialog = await add();
  const what = within(dialog).getByLabelText("Cụ thể là gì");
  for (const _press of ["first", "second"]) {
    pressFocused(dialog, SAVE);
    expect(within(dialog).getByRole("radio", { name: "Dị ứng" })).toHaveFocus();
    expect(what).toBeEnabled();
  }
  fireEvent.click(within(dialog).getByRole("radio", { name: "Dị ứng" }));
  pressFocused(dialog, SAVE);
  expect(what).toHaveFocus();
  expect(what).toHaveAccessibleDescription("Nhập nội dung.");
  expect(within(dialog).queryByText("Chọn một loại.")).not.toBeInTheDocument();
  expect(reads(calls)).toBe(1);
});

test("one whose answer was lost is looked for, and not written twice", async () => {
  const { handler, record, writes } = recordApi([]);
  await renderApp(PAGE, handler);
  const dialog = await add();
  fillEgg(dialog);
  record.answer = () => {
    apply(record, writes[0]!.path, writes[0]!.body);
    return { status: 502 };
  };
  press(dialog, SAVE);
  await closed();
  expect(await row("Dị ứng: trứng")).toBeInTheDocument();
  expect(writes).toHaveLength(1);
});

test("one that was not saved is not shown, and its words stay to be sent again", async () => {
  const { handler, record, writes } = recordApi([]);
  await renderApp(PAGE, handler);
  const dialog = await add();
  fillEgg(dialog);
  record.answer = () => ({ status: 503 });
  press(dialog, SAVE);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  expect(screen.queryByText("Dị ứng: trứng", { selector: "li *" })).not.toBeInTheDocument();
  record.answer = undefined;
  await waitFor(() => expect(within(dialog).getByRole("button", { name: SAVE })).toBeEnabled());
  press(dialog, SAVE);
  await closed();
  expect(writes).toHaveLength(2);
  expect(record.conditions).toHaveLength(1);
});

test.each([
  ["healthcondition_student_in_class", "Trẻ hiện không ở lớp mầm non nào"],
  ["healthcondition_preschool_class", "Trẻ hiện không ở lớp mầm non nào"],
  ["healthcondition_not_in_the_future", "Ngày này chưa đến."],
])("a refusal (%s) is said, and nothing is shown as saved", async (constraint, text) => {
  const { handler, record } = recordApi([]);
  await renderApp(PAGE, handler);
  const dialog = await add();
  fillEgg(dialog);
  record.answer = () => ({ status: 400, body: { constraint: [constraint] } });
  press(dialog, SAVE);
  expect(await within(dialog).findByText(new RegExp(text))).toBeInTheDocument();
  expect(await conditions()).toHaveTextContent("Trường chưa ghi gì");
});

test("a correction names the one it replaces, and goes out only when something changed", async () => {
  const { handler, writes } = recordApi([condition({ what_to_do: "Gọi 115" })]);
  await renderApp(PAGE, handler);
  const dialog = await act("Dị ứng: trứng", "Sửa");
  expect(within(dialog).getByLabelText("Cụ thể là gì")).toHaveValue("trứng");
  expect(within(dialog).getByRole("radio", { name: "Dị ứng" })).toBeChecked();
  expect(within(dialog).getByRole("button", { name: SAVE })).toBeDisabled();
  type(dialog, "Cụ thể là gì", "trứng gà");
  press(dialog, SAVE);
  await closed();
  expect(writes[0]!.body).toEqual({
    kind: "allergy",
    what: "trứng gà",
    what_to_do: "Gọi 115",
    from_on: "2026-09-05",
    corrects: 20,
  });
  expect(await row("Dị ứng: trứng gà")).toBeInTheDocument();
  expect(await row("Dị ứng: trứng")).toHaveTextContent("Đã được sửa lại");
});

test("one that a colleague put right meanwhile is not put right twice", async () => {
  const { handler, record } = recordApi([condition()]);
  await renderApp(PAGE, handler);
  const dialog = await act("Dị ứng: trứng", "Sửa");
  type(dialog, "Cụ thể là gì", "trứng gà");
  record.answer = () => ({
    status: 400,
    body: { constraint: ["healthcondition_corrects_one_in_force"] },
  });
  press(dialog, SAVE);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Ghi nhận này đã hết hiệu lực hoặc đã có người sửa.",
  );
});

test("words typed and not saved are not left without a question, nor kept on the device", async () => {
  const { handler } = recordApi([]);
  const { history } = await renderApp(PAGE, handler);
  const dialog = await add();
  fillEgg(dialog);
  const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
  press(dialog, "Đóng");
  expect(ask).toHaveBeenCalledTimes(1);
  expect(within(dialog).getByLabelText("Cụ thể là gì")).toHaveValue(" trứng ");
  history.push("/");
  await waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
  expect(history.location.pathname).toBe(PAGE);
  for (const kept of [JSON.stringify(localStorage), document.title, history.location.href])
    expect(kept).not.toContain("trứng");
});

// --- confirming and ending -----------------------------------------------------------------------

test("what a Guardian said is confirmed after it is read back, and only then says so", async () => {
  const { handler, record, writes } = recordApi([PROPOSED]);
  await renderApp(PAGE, handler);
  const dialog = await act("Dị ứng: sữa bò", "Xác nhận");
  expect(dialog).toHaveTextContent("Dị ứng: sữa bò");
  record.answer = () => ({ status: 503 });
  press(dialog, "Xác nhận");
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  expect(await row("Dị ứng: sữa bò")).toHaveTextContent("chưa xác nhận");
  record.answer = undefined;
  await waitFor(() =>
    expect(within(dialog).getByRole("button", { name: "Xác nhận" })).toBeEnabled(),
  );
  press(dialog, "Xác nhận");
  await closed();
  expect(writes.map((w) => w.path)).toEqual(Array(2).fill("/api/preschool/conditions/21/accept/"));
  expect(await row("Dị ứng: sữa bò")).not.toHaveTextContent("chưa xác nhận");
});

test("an allergy is ended only after a dialog that names the child and the words", async () => {
  const { handler, writes } = recordApi([condition(), PROPOSED]);
  await renderApp(PAGE, handler);
  let dialog = await act("Dị ứng: trứng", "Kết thúc");
  expect(dialog).toHaveTextContent("Bông");
  expect(dialog).toHaveTextContent("Dị ứng: trứng");
  expect(dialog).toHaveTextContent("không còn hiện cạnh tên trẻ");
  expect(within(dialog).getByRole("button", { name: "Đóng" })).toHaveFocus();
  press(dialog, "Đóng");
  await closed();
  expect(writes).toHaveLength(0);
  dialog = await act("Dị ứng: trứng", "Kết thúc");
  press(dialog, "Kết thúc ghi nhận này");
  await closed();
  expect(writes.map((w) => w.path)).toEqual(["/api/preschool/conditions/20/end/"]);
  expect(await row("Dị ứng: trứng")).toHaveTextContent("Hết hiệu lực từ");
  expect(await row("Dị ứng: sữa bò")).not.toHaveTextContent("Hết hiệu lực");
});

test("an ending that failed leaves the allergy in force, and says so", async () => {
  const { handler, record } = recordApi([condition()]);
  await renderApp(PAGE, handler);
  const dialog = await act("Dị ứng: trứng", "Kết thúc");
  record.answer = () => ({ status: 503 });
  press(dialog, "Kết thúc ghi nhận này");
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  expect(await row("Dị ứng: trứng")).not.toHaveTextContent("Hết hiệu lực");
});

test("an ending whose answer was lost shows what the server has", async () => {
  const { handler, record, writes } = recordApi([condition()]);
  await renderApp(PAGE, handler);
  const dialog = await act("Dị ứng: trứng", "Kết thúc");
  record.answer = () => {
    apply(record, writes[0]!.path, undefined);
    return { status: 502 };
  };
  press(dialog, "Kết thúc ghi nhận này");
  await closed();
  expect(await row("Dị ứng: trứng")).toHaveTextContent("Hết hiệu lực từ");
  expect(writes).toHaveLength(1);
});

test("ending one that a colleague has just put right says that the new one stands", async () => {
  const { handler, record } = recordApi([condition()]);
  await renderApp(PAGE, handler);
  const dialog = await act("Dị ứng: trứng", "Kết thúc");
  record.conditions = [
    condition({ id: 23, what: "trứng và sữa", corrects: 20 }),
    condition({ ended_on: TODAY, ended_by_name: "Cô Mai" }),
  ];
  press(dialog, "Kết thúc ghi nhận này"); // the server answers 204: the old one has ended
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Người khác vừa sửa ghi nhận này. Bản mới vẫn còn hiệu lực: Dị ứng: trứng và sữa.",
  );
  expect(within(dialog).getByRole("button", { name: "Kết thúc ghi nhận này" })).toBeDisabled();
});

test("ended, and the record not read again: it is shown ended, and the page may be old", async () => {
  const { handler, record } = recordApi([condition()]);
  await renderApp(PAGE, handler);
  const dialog = await act("Dị ứng: trứng", "Kết thúc");
  record.fail = 500;
  press(dialog, "Kết thúc ghi nhận này");
  await closed();
  expect(await row("Dị ứng: trứng")).toHaveTextContent("Hết hiệu lực từ");
  expect(await screen.findByRole("alert")).toHaveTextContent("có thể đã cũ");
});

test.each([
  ["Sửa", 200],
  ["Kết thúc", 200],
  ["Kết thúc", 502],
])("after %s (%i) the class's page is read anew, not shown as it was", async (what, status) => {
  const { handler, record } = recordApi([condition()]);
  const { queryClient } = await renderApp(PAGE, handler);
  await row("Dị ứng: trứng");
  const { queryKey } = dayQuery(5, TODAY);
  queryClient.setQueryData(queryKey, { preschool: true, sheet: null });
  if (status !== 200) record.answer = () => ({ status });
  const dialog = await act("Dị ứng: trứng", what);
  if (what === "Sửa") {
    type(dialog, "Cụ thể là gì", "trứng gà");
    press(dialog, SAVE);
  } else press(dialog, "Kết thúc ghi nhận này");
  await waitFor(() => expect(queryClient.getQueryData(queryKey)).toBeUndefined());
});

// --- growth --------------------------------------------------------------------------------------

const EARLIER = "2026-09-10";
const LAST = shiftDay(TODAY, -30);
const GROWTH = [
  measured({ id: 48, on: EARLIER, height_cm: "88.0", weight_kg: "13.0" }),
  measured({ id: 49, on: LAST, height_cm: "89.0", weight_kg: "13.5" }),
  measured({ height_cm: "98.0" }),
];
const measurement = async (on: string) =>
  within(await growth()).getByRole("row", { name: new RegExp(viDate(on)) });
const mend = async (on: string) => {
  await growth();
  press(await measurement(on), `Sửa số đo ngày ${viDate(on)}`);
  return screen.findByRole("dialog");
};
const SAVE_FIGURES = "Lưu, phụ huynh thấy ngay";

test("growth is a table with its units, and two lines of the same figures", async () => {
  const takenBack = measured({
    id: 51,
    on: "2026-10-10",
    height_cm: null,
    weight_kg: null,
    corrected: true,
  });
  const { handler } = recordApi([], [GROWTH[0]!, takenBack, GROWTH[1]!]);
  await renderApp(PAGE, handler);
  const place = await growth();
  const table = within(place).getByRole("table");
  for (const name of ["Chiều cao (cm)", "Cân nặng (kg)"])
    expect(within(table).getByRole("columnheader", { name })).toBeInTheDocument();
  expect(await measurement(EARLIER)).toHaveTextContent("88,013,0");
  expect(await measurement("2026-10-10")).toHaveTextContent("Đã bỏ số đo");
  const lines = within(place).getAllByRole("img");
  expect(lines.map((line) => line.getAttribute("aria-label"))).toEqual([
    `Chiều cao từ 88,0 cm (${viDate(EARLIER)}) đến 89,0 cm (${viDate(LAST)}), 2 lần đo`,
    `Cân nặng từ 13,0 kg (${viDate(EARLIER)}) đến 13,5 kg (${viDate(LAST)}), 2 lần đo`,
  ]);
  expect(place).not.toHaveTextContent(/BMI|béo|gầy|thấp|chuẩn|suy dinh dưỡng/i);
});

test("a small change is drawn small, and the range of the figures is in words", async () => {
  const close = [
    measured({ id: 48, on: EARLIER, height_cm: "88.0", weight_kg: "14.0" }),
    measured({ id: 49, on: LAST, height_cm: "98.0", weight_kg: "14.2" }),
  ];
  const { handler } = recordApi([], close);
  await renderApp(PAGE, handler);
  const place = await growth();
  expect(place).toHaveTextContent("Cân nặng (kg), trong khoảng 14,0 – 14,2");
  const [tall, heavy] = within(place)
    .getAllByRole("img")
    .map((line) => {
      const [first, last] = [...line.querySelectorAll("circle")].map((c) =>
        Number(c.getAttribute("cy")),
      );
      return first! - last!;
    });
  expect(tall).toBeGreaterThan(60); // of 120: 10 cm fill it
  expect(heavy).toBeGreaterThan(0);
  expect(heavy).toBeLessThan(15); // 200 g do not
});

test("one measurement draws no line", async () => {
  const { handler } = recordApi([], [measured()]);
  await renderApp(PAGE, handler);
  expect(within(await growth()).queryByRole("img")).not.toBeInTheDocument();
});

test("a wrong figure is put right for its own day, however long ago", async () => {
  const { handler, writes } = recordApi([], GROWTH);
  await renderApp(PAGE, handler);
  const dialog = await mend(EARLIER);
  expect(dialog).toHaveTextContent("Bông");
  expect(dialog).toHaveTextContent(viDate(EARLIER));
  type(dialog, "Chiều cao (cm)", "87,5");
  press(dialog, SAVE_FIGURES);
  await closed();
  expect(writes).toEqual([
    {
      path: "/api/preschool/students/11/growth/",
      body: { on: EARLIER, height_cm: "87.5", weight_kg: "13.0", corrects: 48 },
    },
  ]);
  expect(await measurement(EARLIER)).toHaveTextContent("87,5");
  expect(await measurement(EARLIER)).toHaveTextContent("Đã sửa lại");
});

test("a figure far from the one before is asked about first, and taken when it is right", async () => {
  const { handler, writes } = recordApi([], GROWTH);
  await renderApp(PAGE, handler);
  const dialog = await mend(TODAY);
  type(dialog, "Cân nặng (kg)", "14");
  press(dialog, SAVE_FIGURES);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    `Chiều cao khác nhiều so với lần trước. Ngày ${viDate(LAST)}: 89,0 cm · 13,5 kg. Lần này: 98,0 cm · 14,0 kg.`,
  );
  expect(writes).toHaveLength(0);
  expect(within(dialog).getByRole("alert")).toHaveFocus(); // a second Enter passes nothing
  type(dialog, "Chiều cao (cm)", "99");
  expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
  press(dialog, SAVE_FIGURES); // another figure: asked again
  press(dialog, "Số đo đúng, lưu");
  await closed();
  expect(writes.map((w) => w.body.height_cm)).toEqual(["99.0"]);
});

test("figures that are none are refused at the field, without another reading of the record", async () => {
  const { handler, writes } = recordApi([], GROWTH);
  const { calls } = await renderApp(PAGE, handler);
  const dialog = await mend(LAST);
  type(dialog, "Cân nặng (kg)", "");
  pressFocused(dialog, SAVE_FIGURES);
  const heavy = within(dialog).getByLabelText("Cân nặng (kg)");
  expect(heavy).toHaveFocus();
  expect(heavy).toHaveAccessibleDescription("Nhập cả cân nặng.");
  type(dialog, "Chiều cao (cm)", "");
  pressFocused(dialog, SAVE_FIGURES);
  const tall = within(dialog).getByLabelText("Chiều cao (cm)");
  expect(tall).toHaveFocus();
  expect(tall).toHaveAccessibleDescription("Nhập cả chiều cao và cân nặng.");
  expect(tall).toBeEnabled();
  expect(writes).toHaveLength(0);
  expect(reads(calls)).toBe(1);
});

test("a correction typed is not closed without a question; put back as it was, it is", async () => {
  const { handler } = recordApi([], GROWTH);
  await renderApp(PAGE, handler);
  const dialog = await mend(LAST);
  type(dialog, "Chiều cao (cm)", "89,5");
  const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
  press(dialog, "Đóng");
  expect(ask).toHaveBeenCalledTimes(1);
  expect(within(dialog).getByLabelText("Chiều cao (cm)")).toHaveValue("89,5");
  type(dialog, "Chiều cao (cm)", "89,0");
  press(dialog, "Đóng");
  await closed();
  expect(ask).toHaveBeenCalledTimes(1);
});

test("height and weight in each other's place are refused, in words that say why", async () => {
  const { handler, writes } = recordApi([], GROWTH);
  await renderApp(PAGE, handler);
  const dialog = await mend(LAST);
  type(dialog, "Chiều cao (cm)", "13,5");
  type(dialog, "Cân nặng (kg)", "89");
  press(dialog, SAVE_FIGURES);
  await waitFor(() =>
    expect(within(dialog).getByLabelText("Chiều cao (cm)")).toHaveAccessibleDescription(
      "Có thể đã nhập nhầm ô: chiều cao tính bằng cm, cân nặng bằng kg.",
    ),
  );
  expect(writes).toHaveLength(0);
});

test("a measurement that never was is taken back, and stays on show as that", async () => {
  const { handler, writes } = recordApi([], GROWTH);
  await renderApp(PAGE, handler);
  const dialog = await mend(LAST);
  fireEvent.click(within(dialog).getByRole("radio", { name: "Không đo, ghi nhầm" }));
  expect(within(dialog).queryByLabelText("Chiều cao (cm)")).not.toBeInTheDocument();
  press(dialog, SAVE_FIGURES);
  await closed();
  expect(writes[0]!.body).toEqual({ on: LAST, height_cm: null, weight_kg: null, corrects: 49 });
  expect(await measurement(LAST)).toHaveTextContent("Đã bỏ số đo");
});

test("a correction whose answer was lost is found, and one of a colleague is not written over", async () => {
  const { handler, record, writes } = recordApi([], GROWTH);
  await renderApp(PAGE, handler);
  let dialog = await mend(LAST);
  type(dialog, "Cân nặng (kg)", "13,6");
  record.answer = () => {
    apply(record, writes[0]!.path, writes[0]!.body);
    return { status: 502 };
  };
  press(dialog, SAVE_FIGURES);
  await closed();
  expect(writes).toHaveLength(1);
  expect(await measurement(LAST)).toHaveTextContent("13,6");
  dialog = await mend(EARLIER);
  type(dialog, "Cân nặng (kg)", "13,1");
  record.answer = () => ({ status: 400, body: { constraint: ["growth_corrected_once"] } });
  press(dialog, SAVE_FIGURES);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Người khác đã sửa số đo này.",
  );
});

test("the principal board opens the same record", async () => {
  const { handler } = recordOf(BOARD, [condition()], [measured()]);
  await renderApp(PAGE, handler);
  expect(within(await conditions()).getByRole("button", { name: /^Thêm/ })).toBeInTheDocument();
});

test("signing out leaves none of it", async () => {
  const { handler } = recordApi([condition()], GROWTH);
  const { queryClient, history } = await renderApp(PAGE, handler);
  await row("Dị ứng: trứng");
  fireEvent.click(screen.getByRole("button", { name: "Đăng xuất" }));
  await waitFor(() => expect(history.location.pathname).toBe("/login"));
  await waitFor(() => expect(document.body).not.toHaveTextContent("trứng"));
  expect(queryClient.getQueryCache().findAll({ queryKey: ["preschool"] })).toHaveLength(0);
});
