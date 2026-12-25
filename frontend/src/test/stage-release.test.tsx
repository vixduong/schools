import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { shiftDay, viDate } from "@/lib/attendance";
import { TODAY } from "./class-day-fixtures";
import {
  child,
  full,
  LATER,
  OBSERVER,
  READER_ELSEWHERE_WRITER,
  stageApi,
  step,
  words,
} from "./observation-fixtures";
import { goOffline, renderApp } from "./render-app";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

async function openStage(handler: Parameters<typeof renderApp>[1]) {
  const app = await renderApp("/stages/7", handler);
  await screen.findByRole("list", { name: "Nhận xét từng trẻ" });
  return app;
}
const row = (name: string) => screen.getByRole("listitem", { name });
const press = (name: string | RegExp, inside: HTMLElement = document.body) =>
  fireEvent.click(within(inside).getByRole("button", { name }));
const RELEASE = "Công bố cho phụ huynh";
const ask = async (name = RELEASE) => {
  press(name);
  return screen.findByRole("dialog");
};
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
const state = () => screen.getByRole("region", { name: "Phụ huynh xem được gì" });
const sent = (writes: { path: string; body: any }[]) =>
  writes.filter((w) => w.path.endsWith("/release/"));

test("a stage is released after a question that names it, as the sheet showed it", async () => {
  const { handler, writes } = stageApi([child(11, "Bông", full())], {
    last_release: step("withdraw", { id: 63 }),
    uses_marks: true,
  });
  await openStage(handler);
  expect(state()).toHaveTextContent("Đã thu hồi, phụ huynh không xem được.");
  expect(state()).toHaveTextContent("Viết nhầm");
  const dialog = await ask();
  expect(dialog).toHaveAccessibleName("Công bố “Chủ đề Gia đình”, lớp Mầm?");
  expect(writes).toHaveLength(0);
  press("Công bố", dialog);
  await closed();
  expect(writes).toEqual([
    {
      method: "POST",
      path: "/api/preschool/stages/7/release/",
      body: { with_gaps: false, last_release: 63, uses_marks: true, texts: "T1", seen_gaps: [] },
    },
  ]);
  expect(state()).toHaveTextContent("Phụ huynh đang xem được.");
  expect(state()).toHaveTextContent("Cô Lan công bố lúc 16:30");
  // Not on "Thu hồi", which stands where the button was.
  const line = within(state()).getByRole("status");
  expect(line).toHaveTextContent(/^Phụ huynh đang xem được\.$/);
  await waitFor(() => expect(line).toHaveFocus());
});

test("closing the question gives the focus back to its button", async () => {
  const { handler } = stageApi([child(11, "Bông", full())]);
  await openStage(handler);
  screen.getByRole("button", { name: RELEASE }).focus();
  press("Đóng", await ask());
  await waitFor(() => expect(screen.getByRole("button", { name: RELEASE })).toHaveFocus());
});

test("who lacks a text is listed by name and domain, and only a tick releases with gaps", async () => {
  const { handler, writes } = stageApi([
    child(11, "Bông", full().slice(1)),
    child(12, "Cún"),
    child(13, "Dâu", full()),
    child(14, "Gấu", [], { in_class_at_end: false }), // is not asked for
    child(15, "Hoa", [...full().slice(1), words("physical", "")]), // emptied again
  ]);
  await openStage(handler);
  const dialog = await ask();
  const list = within(dialog).getByRole("list", { name: "Trẻ còn thiếu nhận xét" });
  expect(
    within(list)
      .getAllByRole("listitem")
      .map((li) => li.textContent),
  ).toEqual([
    "Bông: Thể chất",
    "Cún: Thể chất, Nhận thức, Ngôn ngữ, Tình cảm và kỹ năng xã hội, Thẩm mĩ",
    "Hoa: Thể chất",
  ]);
  expect(within(dialog).getByRole("button", { name: "Công bố" })).toBeDisabled();
  fireEvent.click(within(dialog).getByRole("checkbox", { name: "Vẫn công bố khi còn thiếu" }));
  press("Công bố", dialog);
  await closed();
  expect(writes[0]!.body).toMatchObject({
    with_gaps: true,
    seen_gaps: [
      { student: 11, domains: ["physical"] },
      { student: 12, domains: ["physical", "cognition", "language", "social", "aesthetic"] },
      { student: 15, domains: ["physical"] },
    ],
  });
});

test("a stage is not released while text is unsaved", async () => {
  const { handler } = stageApi([child(11, "Bông", full())]);
  await openStage(handler);
  press("Sửa nhận xét, Bông");
  fireEvent.change(within(row("Bông")).getByLabelText("Ngôn ngữ"), { target: { value: "Mới" } });
  expect(screen.getByRole("button", { name: RELEASE })).toBeDisabled();
  expect(state()).toHaveTextContent("Còn 1 trẻ chưa lưu. Lưu trước khi công bố.");
});

test("a colleague's text that is not on the screen is not released: it is named and shown", async () => {
  const { handler, writes, held } = stageApi([child(11, "Bông", full()), child(12, "Cún", full())]);
  await openStage(handler);
  const dialog = await ask();
  held.sheet = {
    ...held.sheet,
    children: [
      child(11, "Bông", full()),
      child(12, "Cún", [...full().slice(1), words("physical", "Vừa viết", { at: LATER })]),
    ],
  };
  press("Công bố", dialog);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Chưa công bố: nhận xét của Cún vừa thay đổi.",
  );
  expect(sent(writes)).toHaveLength(0);
  expect(within(dialog).getByRole("button", { name: "Công bố" })).toBeDisabled();
  press("Đóng", dialog);
  await closed();
  expect(row("Cún")).toHaveTextContent("Vừa viết");
  press("Công bố", await ask());
  await closed();
  expect(sent(writes)).toHaveLength(1);
});

type Held = ReturnType<typeof stageApi>["held"];
const cun = child(12, "Cún", full());
test.each<[string, (sheet: Held["sheet"]) => Partial<Held["sheet"]>, string]>([
  ["a child who joined", (s) => ({ children: [...s.children, cun] }), "Cún vừa vào lớp"],
  ["a child who left", () => ({ children: [] }), "nhận xét của Bông vừa"],
  ["another name", () => ({ name: "Tháng 12" }), "giai đoạn này vừa thay đổi"],
  ["other days", () => ({ from_on: shiftDay(TODAY, -9) }), "giai đoạn này vừa thay đổi"],
  [
    "another last step",
    () => ({ last_release: step("withdraw", { id: 65 }) }),
    "giai đoạn này vừa thay đổi",
  ],
])("%s stops the release", async (_, change, said) => {
  const { handler, writes, held } = stageApi([child(11, "Bông", full())]);
  await openStage(handler);
  const dialog = await ask();
  held.sheet = { ...held.sheet, ...change(held.sheet) };
  press("Công bố", dialog);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(said);
  expect(sent(writes)).toHaveLength(0);
});

test("a stage is not released while a draft is offered", async () => {
  const { handler } = stageApi([child(11, "Bông", full())]);
  await openStage(handler);
  press("Sửa nhận xét, Bông");
  fireEvent.change(within(row("Bông")).getByLabelText("Ngôn ngữ"), { target: { value: "Mới" } });
  cleanup();
  await openStage(handler);
  expect(screen.getByRole("button", { name: RELEASE })).toBeDisabled();
  expect(state()).toHaveTextContent("Chọn Khôi phục hoặc Bỏ bản nháp trước khi công bố.");
  press("Bỏ");
  expect(screen.getByRole("button", { name: RELEASE })).toBeEnabled();
});

test("a release before the last day is refused in its own words", async () => {
  const { handler, held } = stageApi([child(11, "Bông", full())]);
  await openStage(handler);
  const dialog = await ask();
  held.answer = () => ({ status: 400, body: { constraint: ["stagerelease_from_its_last_day"] } });
  press("Công bố", dialog);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Chưa công bố: chưa đến ngày cuối của giai đoạn.",
  );
});

test.each([403, 404])("a stage that answers %s is not called a lost connection", async (status) => {
  const { handler } = stageApi([child(11, "Bông", full())]);
  let gone = false;
  await openStage((r) => (gone && r.url.includes("/stages/7/") ? { status } : handler(r)));
  const dialog = await ask();
  gone = true;
  press("Công bố", dialog);
  const alert = await within(dialog).findByRole("alert");
  expect(alert).toHaveTextContent("Không còn giai đoạn này, hoặc bạn không còn quyền sửa.");
  expect(alert).not.toHaveTextContent("kết nối");
});

test("marks turned on meanwhile are seen before the stage is released", async () => {
  const { handler, writes, held } = stageApi([child(11, "Bông", full())]);
  await openStage(handler);
  const dialog = await ask();
  held.sheet = { ...held.sheet, uses_marks: true };
  press("Công bố", dialog);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("vừa bật hoặc tắt đánh dấu");
  expect(sent(writes)).toHaveLength(0);
});

test("a release whose answer was lost shows as released, once", async () => {
  const { handler, writes, held, act } = stageApi([child(11, "Bông", full())]);
  await openStage(handler);
  const dialog = await ask();
  held.answer = () => {
    held.answer = undefined;
    act("release");
    throw new TypeError("Failed to fetch");
  };
  press("Công bố", dialog);
  await closed();
  expect(state()).toHaveTextContent("Phụ huynh đang xem được.");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(sent(writes)).toHaveLength(1);
});

test("a text saved after the last read is refused by the server, and its child is named", async () => {
  const { handler, writes, held } = stageApi([child(11, "Bông", full())]);
  await openStage(handler);
  const dialog = await ask();
  held.answer = () => {
    held.sheet = { ...held.sheet, texts: "T2", children: [child(11, "Bông", full("Nhầm bạn"))] };
    return { status: 400, body: { texts: ["changed_meanwhile"] } };
  };
  press("Công bố", dialog);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Chưa công bố: nhận xét của Bông vừa thay đổi. Đóng lại để xem rồi bấm lần nữa.",
  );
  press("Đóng", dialog);
  await closed();
  expect(row("Bông")).toHaveTextContent("Nhầm bạn");
  held.answer = undefined;
  press("Công bố", await ask());
  await closed();
  expect(sent(writes).map((w) => w.body.texts)).toEqual(["T1", "T2"]);
});

test("a child who joined after the last read is refused by the server, and is named", async () => {
  const { handler, writes, held } = stageApi([child(11, "Bông", full()), child(12, "Cún")]);
  await openStage(handler);
  const release = (dialog: HTMLElement) => {
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Vẫn công bố khi còn thiếu" }));
    press("Công bố", dialog);
  };
  const dialog = await ask();
  held.answer = () => {
    held.sheet = { ...held.sheet, children: [...held.sheet.children, child(13, "Dâu")] };
    return { status: 400, body: { seen_gaps: ["changed_meanwhile"] } };
  };
  release(dialog);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Chưa công bố: Dâu vừa vào lớp. Đóng lại để xem rồi bấm lần nữa.",
  );
  press("Đóng", dialog);
  await closed();
  held.answer = undefined;
  release(await ask());
  await closed();
  const asked = sent(writes).map((w) => w.body.seen_gaps.map((gap: any) => gap.student));
  expect(asked).toEqual([[12], [12, 13]]);
});

test("changed_meanwhile of a stage that is released reads as released", async () => {
  const { handler, held, act } = stageApi([child(11, "Bông", full())]);
  await openStage(handler);
  const dialog = await ask();
  held.answer = () => {
    act("release");
    return { status: 400, body: { last_release: ["changed_meanwhile"] } };
  };
  press("Công bố", dialog);
  await closed();
  expect(state()).toHaveTextContent("Phụ huynh đang xem được.");
});

test("when nothing can be read after a release, it is said not to be known", async () => {
  const { handler, held, act } = stageApi([child(11, "Bông", full())]);
  await openStage(handler);
  const dialog = await ask();
  held.answer = () => {
    act("release");
    held.fail = "/stages/7/";
    throw new TypeError("Failed to fetch");
  };
  press("Công bố", dialog);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "chưa rõ giai đoạn này đã công bố hay chưa",
  );
  press("Đóng", dialog);
  await closed();
  expect(await screen.findByText(/Không đọc lại được giai đoạn này/)).toBeInTheDocument();
});

test("offline nothing is released, and the dialog says it is not known", async () => {
  const { handler } = stageApi([child(11, "Bông", full())]);
  await openStage(handler);
  const dialog = await ask();
  const tried = goOffline();
  press("Công bố", dialog);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ");
  expect(tried.filter((r) => r.method !== "GET")).toHaveLength(0);
});

test("a stage is released from its last day, and says from when", async () => {
  const to = shiftDay(TODAY, 2);
  const { handler } = stageApi([child(11, "Bông", full())], { to_on: to });
  await openStage(handler);
  expect(screen.queryByRole("button", { name: RELEASE })).not.toBeInTheDocument();
  expect(state()).toHaveTextContent(`Công bố được từ ngày ${viDate(to)}.`);
});

// --- withdrawing ---------------------------------------------------------------------------------

const released = { last_release: step("release", { id: 63 }), can_write: false };

test("a stage is withdrawn with a reason, and is written again", async () => {
  const { handler, writes } = stageApi([child(11, "Bông", full())], released);
  await openStage(handler);
  expect(screen.queryByRole("button", { name: /nhận xét, Bông/ })).not.toBeInTheDocument();
  const dialog = await ask("Thu hồi");
  expect(dialog).toHaveAccessibleName("Thu hồi “Chủ đề Gia đình”, lớp Mầm?");
  expect(dialog).toHaveTextContent("Phụ huynh không đọc được lý do.");
  press("Thu hồi", dialog);
  expect(await within(dialog).findByText("Nhập lý do.")).toBeInTheDocument();
  expect(writes).toHaveLength(0);
  fireEvent.change(within(dialog).getByLabelText("Lý do"), { target: { value: " Ghi nhầm bé " } });
  press("Thu hồi", dialog);
  await closed();
  expect(writes[0]).toMatchObject({
    path: "/api/preschool/stages/7/withdraw/",
    body: { reason: "Ghi nhầm bé", last_release: 63 },
  });
  expect(state()).toHaveTextContent("Đã thu hồi, phụ huynh không xem được.");
  expect(screen.getByRole("button", { name: "Sửa nhận xét, Bông" })).toBeInTheDocument();
  await waitFor(() => expect(within(state()).getByRole("status")).toHaveFocus());
});

test("a withdrawal asked again does not take back a later release of a colleague", async () => {
  const { handler, writes, held, act } = stageApi([child(11, "Bông", full())], released);
  await openStage(handler);
  const dialog = await ask("Thu hồi");
  fireEvent.change(within(dialog).getByLabelText("Lý do"), { target: { value: "Ghi nhầm" } });
  act("withdraw");
  act("release");
  held.sheet = { ...held.sheet, can_write: false };
  press("Thu hồi", dialog);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Chưa thu hồi");
  expect(writes).toHaveLength(0);
});

test("a stage released again after the last read is not withdrawn, and it is said why", async () => {
  const { handler, held, act } = stageApi([child(11, "Bông", full())], released);
  await openStage(handler);
  const dialog = await ask("Thu hồi");
  fireEvent.change(within(dialog).getByLabelText("Lý do"), { target: { value: "Ghi nhầm" } });
  held.answer = () => {
    act("withdraw");
    act("release");
    return { status: 400, body: { last_release: ["changed_meanwhile"] } };
  };
  press("Thu hồi", dialog);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Chưa thu hồi: giai đoạn vừa được công bố lại.",
  );
});

test("a withdrawal whose answer was lost shows as withdrawn", async () => {
  const { handler, held, act } = stageApi([child(11, "Bông", full())], released);
  await openStage(handler);
  const dialog = await ask("Thu hồi");
  fireEvent.change(within(dialog).getByLabelText("Lý do"), { target: { value: "Ghi nhầm" } });
  held.answer = () => {
    act("withdraw", "Ghi nhầm");
    throw new TypeError("Failed to fetch");
  };
  press("Thu hồi", dialog);
  await closed();
  expect(state()).toHaveTextContent("Đã thu hồi, phụ huynh không xem được.");
});

test.each([
  ["a teacher of the class", OBSERVER, 1],
  ["who writes for another class alone", READER_ELSEWHERE_WRITER, 0],
])("%s is offered the withdrawal, or not", async (_, me, count) => {
  const { handler } = stageApi([child(11, "Bông", full())], released, me);
  await openStage(handler);
  expect(screen.queryAllByRole("button", { name: "Thu hồi" })).toHaveLength(count);
});
