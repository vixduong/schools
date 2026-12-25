import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { shiftDay, viDate } from "@/lib/attendance";
import { TODAY } from "./class-day-fixtures";
import {
  child,
  READER,
  READER_ELSEWHERE_WRITER,
  stage,
  stageApi,
  step,
  words,
} from "./observation-fixtures";
import { renderApp } from "./render-app";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

const LIST = "/classes/5/stages";
const FROM = shiftDay(TODAY, -40);
const TO = shiftDay(TODAY, -25);
const stages = () => screen.findByRole("list", { name: "Các giai đoạn" });
const fill = (dialog: HTMLElement, values: Record<string, string>) => {
  for (const [label, value] of Object.entries(values))
    fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });
};
const press = (name: string | RegExp, inside: HTMLElement = document.body) =>
  fireEvent.click(within(inside).getByRole("button", { name }));
const NEW = { Loại: "month", Tên: " Tháng 10 ", "Từ ngày": FROM, "Đến hết ngày": TO };

test("the class's stages are listed with what the family sees of each", async () => {
  const { handler, held } = stageApi([]);
  held.others = [
    stage({ id: 8, name: "Tháng 10", kind: "month", last_release: step("release") }),
    stage({ id: 9, name: "Tháng 9", kind: "month", last_release: step("withdraw") }),
  ];
  await renderApp(LIST, handler);
  const items = within(await stages()).getAllByRole("listitem");
  expect(items.map((li) => within(li).getByRole("link").textContent)).toEqual([
    "Chủ đề Gia đình",
    "Tháng 10",
    "Tháng 9",
  ]);
  expect(items[0]).toHaveTextContent("Chưa công bố");
  expect(items[1]).toHaveTextContent("Phụ huynh đang xem được");
  expect(items[2]).toHaveTextContent("Đã thu hồi, phụ huynh không xem được");
  expect(within(items[0]!).getByRole("link")).toHaveAttribute("href", "/stages/7");
});

test("a teacher makes a stage of the class named in the dialog", async () => {
  const { handler, writes } = stageApi([]);
  await renderApp(LIST, handler);
  await stages();
  press("Thêm giai đoạn");
  const dialog = await screen.findByRole("dialog", { name: "Thêm giai đoạn cho lớp Mầm" });
  press("Thêm giai đoạn", dialog);
  expect(await within(dialog).findByText("Nhập tên.")).toBeInTheDocument();
  expect(writes).toHaveLength(0);
  fill(dialog, NEW);
  press("Thêm giai đoạn", dialog);
  expect(await within(await stages()).findByRole("link", { name: "Tháng 10" })).toBeInTheDocument();
  expect(writes).toEqual([
    {
      method: "POST",
      path: "/api/preschool/classes/5/stages/",
      body: { kind: "month", name: "Tháng 10", from_on: FROM, to_on: TO },
    },
  ]);
});

test("a stage over the days of another is refused by the field, in words", async () => {
  const { handler, held } = stageApi([]);
  await renderApp(LIST, handler);
  await stages();
  press("Thêm giai đoạn");
  const dialog = await screen.findByRole("dialog");
  fill(dialog, NEW);
  held.answer = () => ({ status: 400, body: { constraint: ["stage_no_overlap"] } });
  press("Thêm giai đoạn", dialog);
  expect(await within(dialog).findByText(/trùng ngày với một giai đoạn cùng loại/)).toBeVisible();
});

test("a stage that was made though the answer was lost is not made twice, nor called refused", async () => {
  const { handler, held, writes } = stageApi([]);
  await renderApp(LIST, handler);
  await stages();
  press("Thêm giai đoạn");
  const dialog = await screen.findByRole("dialog");
  fill(dialog, NEW);
  held.answer = () => {
    held.others = [stage({ id: 8, kind: "month", name: "Tháng 10", from_on: FROM, to_on: TO })];
    throw new TypeError("Failed to fetch");
  };
  press("Thêm giai đoạn", dialog);
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(await within(await stages()).findByRole("link", { name: "Tháng 10" })).toBeInTheDocument();
  expect(writes).toHaveLength(1);
});

test.each([
  ["the principal board", READER],
  ["who writes for another class alone", READER_ELSEWHERE_WRITER],
])("%s reads the stages and makes, changes and removes none", async (_, me) => {
  const { handler } = stageApi([child(11, "Bông")], {}, me);
  await renderApp(LIST, handler);
  await screen.findByRole("link", { name: "Chủ đề Gia đình" });
  expect(screen.queryByRole("button", { name: /Thêm giai đoạn/ })).not.toBeInTheDocument();
  cleanup();
  await renderApp("/stages/7", handler);
  await screen.findByRole("list", { name: "Nhận xét từng trẻ" });
  for (const name of [/Thêm giai đoạn/, /Sửa/, /Xóa/, /Ghi/, /Công bố/, /Thu hồi/])
    expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
});

test("stages that cannot be read are said, not shown as none", async () => {
  const { handler, held } = stageApi([]);
  held.fail = "/classes/5/stages/";
  await renderApp(LIST, handler);
  expect(await screen.findByText(/Không tải được các giai đoạn/)).toBeInTheDocument();
  expect(screen.queryByText(/Lớp chưa có giai đoạn nào/)).not.toBeInTheDocument();
});

// --- a stage made by mistake ---------------------------------------------------------------------

test("the name and days of an unused stage change, and its kind does not", async () => {
  const { handler, writes } = stageApi([child(11, "Bông")]);
  await renderApp("/stages/7", handler);
  fireEvent.click(await screen.findByRole("button", { name: "Sửa tên và ngày" }));
  const dialog = await screen.findByRole("dialog", { name: "Sửa “Chủ đề Gia đình”, lớp Mầm" });
  expect(within(dialog).queryByLabelText("Loại")).not.toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: "Lưu" })).toBeDisabled();
  fill(dialog, { Tên: "Chủ đề Bản thân" });
  press("Lưu", dialog);
  expect(await screen.findByRole("heading", { level: 1, name: "Chủ đề Bản thân" })).toBeVisible();
  expect(writes).toEqual([
    {
      method: "PUT",
      path: "/api/preschool/stages/7/",
      body: { name: "Chủ đề Bản thân", from_on: shiftDay(TODAY, -20), to_on: TODAY },
    },
  ]);
});

test("a stage is removed only after a question that names it, and the list is shown", async () => {
  const { handler, writes } = stageApi([child(11, "Bông")]);
  const { history } = await renderApp("/stages/7", handler);
  fireEvent.click(await screen.findByRole("button", { name: "Xóa giai đoạn" }));
  const dialog = await screen.findByRole("dialog", { name: "Xóa “Chủ đề Gia đình”, lớp Mầm?" });
  expect(dialog).toHaveTextContent(viDate(TODAY));
  expect(writes).toHaveLength(0);
  press("Đóng", dialog);
  await waitFor(() => expect(dialog).not.toBeInTheDocument());
  expect(writes).toHaveLength(0);
  press("Xóa giai đoạn");
  press("Xóa giai đoạn", await screen.findByRole("dialog"));
  // The page of the list is loaded first.
  await screen.findByText(/Lớp chưa có giai đoạn nào/, {}, { timeout: 4000 });
  expect(history.location.pathname).toBe(LIST);
  expect(writes).toEqual([{ method: "DELETE", path: "/api/preschool/stages/7/", body: undefined }]);
});

test("a removal whose answer was lost is done when asked again", async () => {
  const { handler, held } = stageApi([child(11, "Bông")]);
  const { history } = await renderApp("/stages/7", handler);
  fireEvent.click(await screen.findByRole("button", { name: "Xóa giai đoạn" }));
  const dialog = await screen.findByRole("dialog");
  held.answer = () => {
    held.answer = () => ({ status: 404 });
    held.gone = true;
    throw new TypeError("Failed to fetch");
  };
  press("Xóa giai đoạn", dialog);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  press("Xóa giai đoạn", dialog);
  await waitFor(() => expect(history.location.pathname).toBe(LIST));
});

test.each([
  ["with an assessment", { children: [child(11, "Bông", [words("language", "")])] }],
  ["withdrawn", { last_release: step("withdraw") }],
])("a stage %s is neither changed nor removed", async (_, over) => {
  const { handler } = stageApi([child(11, "Bông")], over);
  await renderApp("/stages/7", handler);
  await screen.findByRole("list", { name: "Nhận xét từng trẻ" });
  expect(screen.queryByRole("button", { name: "Sửa tên và ngày" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Xóa giai đoạn" })).not.toBeInTheDocument();
});

test("a stage a colleague wrote in meanwhile is not removed, and the dialog says so", async () => {
  const { handler, held } = stageApi([child(11, "Bông")]);
  await renderApp("/stages/7", handler);
  fireEvent.click(await screen.findByRole("button", { name: "Xóa giai đoạn" }));
  const dialog = await screen.findByRole("dialog");
  held.answer = () => ({ status: 400, body: { constraint: ["stage_not_used_yet"] } });
  press("Xóa giai đoạn", dialog);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("đã có người ghi nhận xét");
});
