import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { shiftDay, viDate } from "@/lib/attendance";
import { countDrafts } from "@/lib/drafts";
import {
  BLANK,
  BOARD,
  classDayApi,
  healthNote,
  kid,
  log,
  TEACHER,
  TODAY,
} from "./class-day-fixtures";
import { goOffline, ME, renderApp, stallReads } from "./render-app";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

const PAGE = `/classes/5/days/${TODAY}`;
const LATER = `${TODAY}T09:00:00.000001+07:00`;

/** The page of the day, on its log. */
async function openLog(handler: Parameters<typeof renderApp>[1], path = PAGE) {
  const app = await renderApp(path, handler);
  fireEvent.mouseDown(await screen.findByRole("tab", { name: "Nhật ký" }));
  await screen.findByRole("list", { name: "Nhật ký từng trẻ" });
  return app;
}
const row = (name: string) => screen.findByRole("group", { name: `Nhật ký, ${name}` });
const open = async (name: string) =>
  fireEvent.click(within(await row(name)).getByRole("button", { name: /^(Ghi|Sửa) nhật ký, / }));
const pick = async (name: string, field: string, value: string) =>
  fireEvent.change(within(await row(name)).getByLabelText(field), { target: { value } });
const write = (name: string, text: string) => pick(name, "Lời nhắn cho phụ huynh", text);
const forAll = (label: string, value: string) =>
  fireEvent.click(
    within(screen.getByRole("radiogroup", { name: `${label}, cả lớp` })).getByRole("radio", {
      name: value,
    }),
  );
const saveButton = () => screen.getByRole("button", { name: /^Lưu/ });
const save = () => fireEvent.click(saveButton());
const sendButton = () => screen.getByRole("button", { name: "Gửi phụ huynh" });
const status = () => screen.getByRole("status");
const pause = () => new Promise((resolve) => setTimeout(resolve, 50)); // for a write to go out

// --- filling the class ---------------------------------------------------------------------------

test("one tap fills the whole class, one child is changed, and one save sends them", async () => {
  const { handler, saves } = classDayApi([kid(11, "Bông"), kid(12, "Cún"), kid(13, "Dâu")]);
  await openLog(handler);
  forAll("Bữa ăn", "Hết suất");
  forAll("Giấc ngủ", "1 giờ 30");
  await open("Cún");
  await pick("Cún", "Bữa ăn", "some");
  expect(await row("Bông")).toHaveTextContent("Ăn hết suất · Ngủ 1 giờ 30 phút");
  expect(await row("Cún")).toHaveTextContent("Ăn một ít · Ngủ 1 giờ 30 phút");
  expect(status()).toHaveTextContent("Chưa lưu 3 trẻ.");
  save();
  expect(await screen.findByText(/^Đã lưu lúc \d\d:\d\d\./)).toBeInTheDocument();
  const values = { ...BLANK, sleep_minutes: 90, expected: null, sent: false };
  expect(saves).toEqual([
    {
      sent: false,
      logs: [
        { student: 11, ...values, meal: "all" },
        { student: 12, ...values, meal: "some" },
        { student: 13, ...values, meal: "all" },
      ],
    },
  ]);
  expect(countDrafts(ME.account.id)).toBe(0);
});

test("a tap for the class leaves what is written; a second tap mends the first", async () => {
  const { handler, saves } = classDayApi([
    kid(11, "Bông"),
    kid(12, "Cún", log({ meal: "none", note: "Con mệt" })),
    kid(13, "Dâu"),
  ]);
  await openLog(handler);
  await open("Dâu");
  await pick("Dâu", "Bữa ăn", "some");
  forAll("Bữa ăn", "Gần hết");
  forAll("Bữa ăn", "Hết suất");
  expect(await row("Bông")).toHaveTextContent("Ăn hết suất");
  expect(await row("Cún")).toHaveTextContent("Không ăn");
  expect(await row("Dâu")).toHaveTextContent("Ăn một ít");
  save();
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]!.logs.map((l) => [l.student, l.meal])).toEqual([
    [11, "all"],
    [13, "some"],
  ]);
});

test("a class tap mends only the children it filled itself, not one set by hand", async () => {
  const { handler } = classDayApi([kid(11, "Bông"), kid(12, "Cún"), kid(13, "Dâu")]);
  await openLog(handler);
  await open("Cún");
  await pick("Cún", "Bữa ăn", "most");
  forAll("Bữa ăn", "Gần hết");
  await open("Dâu");
  await pick("Dâu", "Bữa ăn", "none"); // filled by the tap, then set by hand
  await pick("Dâu", "Bữa ăn", "most");
  forAll("Bữa ăn", "Một ít");
  expect(await row("Bông")).toHaveTextContent("Ăn một ít");
  expect(await row("Cún")).toHaveTextContent("Ăn gần hết");
  expect(await row("Dâu")).toHaveTextContent("Ăn gần hết");
});

test("a child who comes before the save is filled by the same tap, and the next tap mends all", async () => {
  const { handler, day } = classDayApi([kid(11, "Bông")]);
  const { queryClient } = await openLog(handler);
  forAll("Bữa ăn", "Hết suất");
  day.students = [...day.students, kid(12, "Cún")];
  await queryClient.invalidateQueries({ queryKey: ["preschool", "log"] });
  await row("Cún");
  forAll("Bữa ăn", "Hết suất");
  expect(await row("Cún")).toHaveTextContent("Ăn hết suất");
  forAll("Bữa ăn", "Một ít");
  expect(await row("Bông")).toHaveTextContent("Ăn một ít");
  expect(await row("Cún")).toHaveTextContent("Ăn một ít");
});

test("after a save the same tap fills a child who came later", async () => {
  const { handler, saves, day } = classDayApi([kid(11, "Bông")]);
  const { queryClient } = await openLog(handler);
  forAll("Bữa ăn", "Hết suất");
  save();
  await screen.findByText(/^Đã lưu lúc/);
  day.students = [...day.students, kid(12, "Cún")];
  await queryClient.invalidateQueries({ queryKey: ["preschool", "log"] });
  await row("Cún");
  forAll("Bữa ăn", "Hết suất");
  save();
  await waitFor(() => expect(saves).toHaveLength(2));
  expect(saves[1]!.logs.map((l) => [l.student, l.meal])).toEqual([[12, "all"]]);
});

test("rows are of the present children; who has no mark is counted, not filled", async () => {
  const { handler, saves } = classDayApi([
    kid(11, "Bông"),
    kid(12, "Cún", null, { attendance: "absent_excused" }),
    kid(13, "Dâu", null, { attendance: null }),
    kid(14, "Gấu", log({ mood: "happy" }), { attendance: "absent_unexcused" }),
  ]);
  await openLog(handler);
  expect(screen.queryByRole("group", { name: "Nhật ký, Cún" })).not.toBeInTheDocument();
  expect(screen.queryByRole("group", { name: "Nhật ký, Dâu" })).not.toBeInTheDocument();
  expect(screen.getByText(/1 trẻ chưa điểm danh/)).toBeInTheDocument();
  // Written before the child was marked absent: the family would see it, so it stays in sight.
  expect(await row("Gấu")).toHaveTextContent("Vắng");
  forAll("Bữa ăn", "Hết suất");
  save();
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]!.logs.map((l) => l.student)).toEqual([11]);
});

// --- two teachers --------------------------------------------------------------------------------

test("another teacher's text beside mine is kept, not written over", async () => {
  const { handler, saves, day } = classDayApi([kid(11, "Bông")]);
  const { queryClient } = await openLog(handler);
  forAll("Bữa ăn", "Hết suất");
  day.students = [kid(11, "Bông", log({ note: "Con chơi ngoan", at: LATER }))];
  await queryClient.invalidateQueries();
  await waitFor(async () => expect(await row("Bông")).toHaveTextContent("Con chơi ngoan"));
  save();
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]!.logs).toEqual([
    { student: 11, ...BLANK, meal: "all", note: "Con chơi ngoan", expected: LATER, sent: false },
  ]);
});

test("another teacher's text in the place of mine is not saved over without a choice", async () => {
  const { handler, saves, day } = classDayApi([kid(11, "Bông")]);
  const { queryClient } = await openLog(handler);
  await open("Bông");
  await write("Bông", "Con ăn ngoan");
  day.students = [kid(11, "Bông", log({ note: "Con hơi mệt", at: LATER }))];
  await queryClient.invalidateQueries();
  expect(await screen.findByText(/Người khác đã ghi: Con hơi mệt/)).toBeInTheDocument();
  await write("Bông", "Con ăn ngoan lắm"); // typed on, it is still against the first text
  save();
  await pause();
  expect(saves).toHaveLength(0);
  expect(status()).toHaveTextContent("1 trẻ cần xem lại.");
  expect(screen.getByRole("button", { name: "Giữ của tôi, Bông" })).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Giữ của tôi, Bông" }));
  save();
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]!.logs[0]).toMatchObject({ note: "Con ăn ngoan lắm", expected: LATER });
});

test("the other teacher's text can be taken", async () => {
  const { handler, day } = classDayApi([kid(11, "Bông")]);
  const { queryClient } = await openLog(handler);
  await open("Bông");
  await write("Bông", "Con ăn ngoan");
  day.students = [kid(11, "Bông", log({ note: "Con hơi mệt" }))];
  await queryClient.invalidateQueries();
  fireEvent.click(await screen.findByRole("button", { name: "Dùng nhật ký đang có, Bông" }));
  expect(within(await row("Bông")).getByLabelText("Lời nhắn cho phụ huynh")).toHaveValue(
    "Con hơi mệt",
  );
  expect(saveButton()).toBeDisabled();
});

test("a save another teacher was ahead of is refused and names the child", async () => {
  const { handler, day, saves } = classDayApi([kid(11, "Bông")]);
  await openLog(handler);
  forAll("Bữa ăn", "Hết suất");
  day.answer = () => {
    day.answer = undefined;
    day.students = [kid(11, "Bông", log({ note: "Con hơi mệt", at: LATER }))];
    return { status: 400, body: { logs: [{ student: 11, code: "changed_meanwhile" }] } };
  };
  save();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Chưa lưu: người khác vừa ghi cho Bông.",
  );
  await waitFor(() => expect(saveButton()).toBeEnabled());
  save();
  await waitFor(() => expect(saves).toHaveLength(2));
  expect(saves[1]!.logs[0]).toMatchObject({ meal: "all", note: "Con hơi mệt", expected: LATER });
});

// --- sending -------------------------------------------------------------------------------------

test("sending says the class, the day and how many rows are empty, and only then sends", async () => {
  const { handler, writes, day } = classDayApi([
    kid(11, "Bông", log({ meal: "all" })),
    kid(12, "Cún"),
    kid(13, "Dâu", null, { attendance: null }),
  ]);
  await openLog(handler);
  fireEvent.click(sendButton());
  const dialog = await screen.findByRole("dialog", { name: /Gửi nhật ký lớp Mầm/ });
  expect(dialog).toHaveTextContent(`ngày ${viDate(TODAY)}`);
  expect(dialog).toHaveTextContent("1 trẻ có nhật ký.");
  expect(dialog).toHaveTextContent("1 trẻ chưa ghi gì: Cún.");
  expect(dialog).toHaveTextContent("1 trẻ chưa điểm danh: Dâu.");
  expect(writes).toHaveLength(0);
  fireEvent.click(within(dialog).getByRole("button", { name: "Đóng" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(day.sent).toBeNull();
  fireEvent.click(sendButton());
  const again = await screen.findByRole("dialog");
  const confirm = within(again).getByRole("button", { name: "Gửi phụ huynh" });
  await waitFor(() => expect(confirm).toBeEnabled());
  fireEvent.click(confirm);
  expect(await screen.findByText(/Đã gửi phụ huynh lúc 16:30/)).toBeInTheDocument();
  expect(writes.map((w) => w.path)).toEqual([`/api/preschool/classes/5/days/${TODAY}/log/send/`]);
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.queryByRole("button", { name: "Gửi phụ huynh" })).not.toBeInTheDocument();
});

test("a day before today is named as such before it is sent", async () => {
  const yesterday = shiftDay(TODAY, -1);
  const { handler } = classDayApi([kid(11, "Bông")], TEACHER, yesterday);
  await openLog(handler, `/classes/5/days/${yesterday}`);
  fireEvent.click(sendButton());
  expect(await screen.findByRole("dialog")).toHaveTextContent(
    `ngày ${viDate(yesterday)}, không phải hôm nay`,
  );
});

test("a day is not sent with text not saved, or an offered draft not answered", async () => {
  const { handler } = classDayApi([kid(11, "Bông")]);
  await openLog(handler);
  await open("Bông");
  await write("Bông", "Con ăn ngoan");
  expect(sendButton()).toBeDisabled();
  expect(status()).toHaveTextContent("Chưa lưu 1 trẻ. Lưu trước khi gửi.");
  cleanup();
  await openLog(handler);
  expect(
    await screen.findByRole("region", { name: "Bản nháp nhật ký chưa lưu" }),
  ).toHaveTextContent("Còn 1 trẻ chưa lưu từ lần trước");
  expect(sendButton()).toBeDisabled();
  // Nor filled or saved: the draft would be offered over what was written since.
  expect(screen.getByRole("group", { name: "Cả lớp" })).toBeDisabled();
  await open("Bông");
  await pick("Bông", "Bữa ăn", "some");
  expect(saveButton()).toBeDisabled();
  expect(status()).toHaveTextContent("Chọn Khôi phục hoặc Bỏ bản nháp trước khi lưu hoặc gửi.");
  fireEvent.click(screen.getByRole("button", { name: "Khôi phục" }));
  expect(await row("Bông")).toHaveTextContent("Con ăn ngoan");
});

test.each([
  ["fails", (day: { fail?: string }) => void (day.fail = "/log/")],
  ["waits for the network", () => void goOffline()],
])("a day whose read before sending %s is not sent, and the dialog says so", async (_, cut) => {
  const { handler, writes, day } = classDayApi([kid(11, "Bông", log({ meal: "all" }))]);
  await openLog(handler);
  cut(day);
  fireEvent.click(sendButton());
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Không đọc lại được nhật ký.");
  const confirm = within(dialog).getByRole("button", { name: "Gửi phụ huynh" });
  expect(confirm).toBeDisabled();
  fireEvent.click(confirm);
  await pause();
  expect(writes).toHaveLength(0);
});

test("before sending, an absent child who has a log is named", async () => {
  const { handler } = classDayApi([
    kid(11, "Bông", log({ meal: "all" })),
    kid(12, "Cún", log({ meal: "all" }), { attendance: "absent_excused" }),
  ]);
  await openLog(handler);
  fireEvent.click(sendButton());
  expect(await screen.findByRole("dialog")).toHaveTextContent("1 trẻ vắng mà có nhật ký: Cún.");
});

test("a save and a send read the medicine again", async () => {
  const { handler } = classDayApi([kid(11, "Bông")]);
  const { calls } = await openLog(handler);
  const reads = () => calls.filter((r) => r.url.endsWith("/medicine/")).length;
  await waitFor(() => expect(reads()).toBe(1));
  forAll("Bữa ăn", "Hết suất");
  save();
  await waitFor(() => expect(reads()).toBe(2));
  await screen.findByText(/^Đã lưu lúc/);
  fireEvent.click(sendButton());
  const confirm = within(await screen.findByRole("dialog")).getByRole("button", {
    name: "Gửi phụ huynh",
  });
  await waitFor(() => expect(confirm).toBeEnabled());
  fireEvent.click(confirm);
  await waitFor(() => expect(reads()).toBe(3));
});

test("a sending whose answer was lost reads as sent once the day is read again", async () => {
  const { handler, day } = classDayApi([kid(11, "Bông", log({ meal: "all" }))]);
  await openLog(handler);
  fireEvent.click(sendButton());
  const dialog = await screen.findByRole("dialog");
  day.answer = () => {
    day.sent = { at: `${TODAY}T09:30:00Z`, by_name: "Cô Lan" };
    return { status: 502 };
  };
  const confirm = within(dialog).getByRole("button", { name: "Gửi phụ huynh" });
  await waitFor(() => expect(confirm).toBeEnabled());
  fireEvent.click(confirm);
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.getByText(/Đã gửi phụ huynh lúc 16:30/)).toBeInTheDocument();
});

test("a sending that failed says so, and the day is not shown as sent", async () => {
  const { handler, day } = classDayApi([kid(11, "Bông", log({ meal: "all" }))]);
  await openLog(handler);
  fireEvent.click(sendButton());
  const dialog = await screen.findByRole("dialog");
  day.answer = () => ({ status: 503 });
  const confirm = within(dialog).getByRole("button", { name: "Gửi phụ huynh" });
  await waitFor(() => expect(confirm).toBeEnabled());
  fireEvent.click(confirm);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  expect(screen.queryByText(/Đã gửi phụ huynh/)).not.toBeInTheDocument();
});

test("a day sent while the text was typed is not published by one press of Lưu", async () => {
  const { handler, day, saves } = classDayApi([kid(11, "Bông", log({ meal: "all" }))]);
  const { queryClient } = await openLog(handler);
  await open("Bông");
  await write("Bông", "Con ăn ngoan");
  day.sent = { at: `${TODAY}T09:30:00Z`, by_name: "Cô Mai" };
  day.students = [kid(11, "Bông", log({ meal: "all", sent: true }))];
  await queryClient.invalidateQueries();
  await screen.findByText(/Đã gửi phụ huynh lúc 16:30/);
  save();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Nhật ký đã được gửi phụ huynh trong lúc bạn ghi.",
  );
  await pause();
  expect(saves).toHaveLength(0);
  save();
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]).toMatchObject({ sent: true, logs: [{ note: "Con ăn ngoan", sent: true }] });
});

test("after sending, a change says that the family sees it at once, and the row that it was mended", async () => {
  const { handler, day } = classDayApi([kid(11, "Bông", log({ meal: "all", sent: true }))]);
  day.sent = { at: `${TODAY}T09:30:00Z`, by_name: "Cô Mai" };
  await openLog(handler);
  await open("Bông");
  await pick("Bông", "Bữa ăn", "some");
  expect(saveButton()).toHaveAccessibleName("Lưu, phụ huynh thấy ngay");
  save();
  await waitFor(async () => expect(await row("Bông")).toHaveTextContent("Đã sửa sau khi gửi"));
});

// --- failures and drafts -------------------------------------------------------------------------

test("a failed save is said at once, and the form is held until the day is read again", async () => {
  const { handler, day } = classDayApi([kid(11, "Bông")]);
  await openLog(handler);
  forAll("Bữa ăn", "Hết suất");
  day.answer = () => ({ status: 503 });
  const release = stallReads();
  save();
  expect(await screen.findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  expect(saveButton()).toBeDisabled();
  expect(sendButton()).toBeDisabled();
  release();
  await waitFor(() => expect(saveButton()).toBeEnabled());
  expect(await row("Bông")).toHaveTextContent("Ăn hết suất");
  expect(screen.queryByText(/^Đã lưu/)).not.toBeInTheDocument();
});

test("a save whose answer was lost reads as saved once the day is read again", async () => {
  const { handler, day } = classDayApi([kid(11, "Bông")]);
  await openLog(handler);
  await open("Bông");
  await write("Bông", "Con ăn ngoan ");
  day.answer = () => {
    day.students = [kid(11, "Bông", log({ note: "Con ăn ngoan" }))];
    return { status: 502 };
  };
  save();
  await waitFor(() => expect(saveButton()).toBeDisabled());
  await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  expect(countDrafts(ME.account.id)).toBe(0);
});

test("offline a save fails at once and what was typed is offered on the next visit", async () => {
  const { handler } = classDayApi([kid(11, "Bông")]);
  await openLog(handler);
  forAll("Tâm trạng", "Vui");
  goOffline();
  save();
  // Above the tabs the page says that the allergies may be old.
  const form = (await row("Bông")).closest("form")!;
  expect(await within(form).findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  expect(countDrafts(ME.account.id)).toBe(1);
});

test("going to the attendance and back keeps the text, and leaving asks for both", async () => {
  const { handler } = classDayApi([kid(11, "Bông")]);
  const { history } = await openLog(handler);
  await open("Bông");
  await write("Bông", "Con ăn ngoan");
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Điểm danh" }));
  const present = await screen.findByRole("group", { name: "Bông" });
  fireEvent.click(within(present).getByRole("radio", { name: "Vắng có phép" }));
  const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.click(screen.getByRole("link", { name: "Ngày trước" }));
  await waitFor(() => expect(ask).toHaveBeenCalled());
  expect(history.location.pathname).toBe(PAGE);
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Nhật ký" }));
  expect(await row("Bông")).toHaveTextContent("Con ăn ngoan");
  expect(countDrafts(ME.account.id)).toBe(2);
});

test("a child marked present comes into the log without a reload", async () => {
  const { handler, day } = classDayApi([kid(11, "Bông", null, { attendance: null })]);
  const { calls } = await renderApp(PAGE, handler);
  const reads = () => calls.filter((r) => r.url.endsWith("/medicine/")).length;
  await screen.findByRole("group", { name: "Bông" });
  day.answer = () => {
    day.students = [kid(11, "Bông")];
    const mark = { status: "present", arrived_at: null, at: LATER };
    return {
      status: 200,
      body: {
        school_class: 5,
        class_name: "Mầm",
        on: TODAY,
        can_take: true,
        students: [{ id: 11, name: "Bông", leave: null, mark }],
      },
    };
  };
  fireEvent.click(screen.getByRole("button", { name: "Lưu" }));
  await screen.findByText(/^Đã lưu lúc/);
  await waitFor(() => expect(reads()).toBe(2)); // a medicine may be given only to who is present
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Nhật ký" }));
  expect(await row("Bông")).toBeInTheDocument();
});

test.each([
  [400, { students: { missing: [], extra: [11] } }, "Chưa lưu: danh sách lớp vừa thay đổi."],
  [400, { on: ["more_than_7_days_ago"] }, "Chưa lưu: chỉ ghi được đến hết 7 ngày sau"],
  [400, { sent: ["changed_meanwhile"] }, "Nhật ký đã được gửi phụ huynh trong lúc bạn ghi."],
  [400, { constraint: ["daylog_not_after_sending"] }, "Chưa lưu được nhật ký."],
  [403, { detail: "You do not have permission to perform this action." }, "Bạn không còn quyền"],
])("a refusal %i %j is said in words", async (code, body, words) => {
  const { handler, day } = classDayApi([kid(11, "Bông")]);
  await openLog(handler);
  forAll("Bữa ăn", "Hết suất");
  day.answer = () => ({ status: code, body });
  save();
  expect(await screen.findByRole("alert")).toHaveTextContent(words);
});

test("signing out with a log not saved says so, and leaves nothing of it on the device", async () => {
  const { handler } = classDayApi([kid(11, "Bông", null, { health_notes: [healthNote()] })]);
  const { queryClient } = await openLog(handler);
  await open("Bông");
  await write("Bông", "Con ăn ngoan");
  forAll("Bữa ăn", "Hết suất");
  const ask = vi.spyOn(window, "confirm").mockReturnValue(true);
  fireEvent.click(screen.getByRole("button", { name: "Đăng xuất" }));
  expect(ask.mock.calls[0]?.[0]).toContain("Còn nhật ký của 1 trẻ chưa lưu");
  await waitFor(() => expect(countDrafts(ME.account.id)).toBe(0));
  await waitFor(() =>
    expect(queryClient.getQueryCache().findAll({ queryKey: ["preschool"] })).toHaveLength(0),
  );
  expect(JSON.stringify(localStorage)).not.toContain("Con ăn ngoan");
});

// --- reading -------------------------------------------------------------------------------------

test("the principal board reads the log and changes nothing in it", async () => {
  const { handler } = classDayApi([kid(11, "Bông", log({ meal: "most" })), kid(12, "Cún")], BOARD);
  await openLog(handler);
  expect(await row("Bông")).toHaveTextContent("Ăn gần hết");
  expect(await row("Cún")).toHaveTextContent("Chưa ghi gì");
  expect(screen.queryByRole("group", { name: "Cả lớp" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /nhật ký/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Gửi phụ huynh" })).not.toBeInTheDocument();
});

test("a log written on another day says which", async () => {
  const before = shiftDay(TODAY, -1);
  const { handler } = classDayApi([
    kid(11, "Bông", log({ meal: "all" })),
    kid(12, "Cún", log({ meal: "all", at: `${before}T09:00:00Z` })),
  ]);
  await openLog(handler);
  expect(await row("Cún")).toHaveTextContent(`Cô Mai ghi lúc 16:00 ngày ${viDate(before)}`);
  expect(await row("Bông")).toHaveTextContent(/ghi lúc 07:40$/);
});

test("a log that cannot be read is said, and the attendance stays", async () => {
  const { handler, day } = classDayApi([kid(11, "Bông")]);
  day.fail = "/log/";
  await renderApp(PAGE, handler);
  fireEvent.mouseDown(await screen.findByRole("tab", { name: "Nhật ký" }));
  expect(await screen.findByRole("alert", undefined, { timeout: 9000 })).toHaveTextContent(
    "Không mở được nhật ký.",
  );
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Điểm danh" }));
  expect(await screen.findByRole("group", { name: "Bông" })).toBeInTheDocument();
}, 12000);

test("a class of another Level is asked for no log and no medicine", async () => {
  const { handler } = classDayApi([]);
  const { calls } = await renderApp(PAGE, (r) =>
    r.url.includes("/attendance/")
      ? { status: 400, body: { school_class: ["not_preschool"] } }
      : handler(r),
  );
  expect(await screen.findByText("Lớp này điểm danh theo từng tiết.")).toBeInTheDocument();
  expect(calls.some((r) => /\/(log|medicine)\//.test(r.url))).toBe(false);
  expect(screen.queryByRole("tab")).not.toBeInTheDocument();
});

// --- health notes --------------------------------------------------------------------------------

const noteDialog = async (name: string) => {
  fireEvent.click(within(await row(name)).getByRole("button", { name: `Ghi sức khỏe, ${name}` }));
  return screen.findByRole("dialog", { name: `Ghi sức khỏe của ${name}` });
};
const typeNote = (dialog: HTMLElement, time: string, text: string) => {
  fireEvent.change(within(dialog).getByLabelText("Giờ"), { target: { value: time } });
  fireEvent.change(within(dialog).getByLabelText("Nội dung"), { target: { value: text } });
};
const submitNote = (dialog: HTMLElement) =>
  fireEvent.click(within(dialog).getByRole("button", { name: "Lưu, phụ huynh thấy ngay" }));

test("a health note is of the child in the title, and says the family sees it at once", async () => {
  const { handler, writes, day } = classDayApi([kid(11, "Bông"), kid(12, "Cún")]);
  await openLog(handler);
  const dialog = await noteDialog("Cún");
  typeNote(dialog, "00:01", "Sốt 38 độ");
  day.students = [kid(11, "Bông"), kid(12, "Cún", null, { health_notes: [healthNote()] })];
  submitNote(dialog);
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(writes).toEqual([
    {
      path: "/api/preschool/students/12/health-notes/",
      body: { on: TODAY, time: "00:01", text: "Sốt 38 độ", corrects: null },
    },
  ]);
  expect(await within(await row("Cún")).findByText(/Sốt 38 độ/)).toBeInTheDocument();
});

test("the time of a health note is the School's clock today, and asked for on another day", async () => {
  vi.useFakeTimers({ now: new Date("2027-01-12T17:20:00Z"), toFake: ["Date"] }); // 00:20 on the 13th
  const { handler } = classDayApi([kid(11, "Bông")], TEACHER, "2027-01-13");
  await openLog(handler, "/classes/5/days/2027-01-13");
  expect(within(await noteDialog("Bông")).getByLabelText("Giờ")).toHaveValue("00:20");
  cleanup();
  const before = classDayApi([kid(11, "Bông")], TEACHER, "2027-01-12");
  await openLog(before.handler, "/classes/5/days/2027-01-12");
  const dialog = await noteDialog("Bông");
  expect(within(dialog).getByLabelText("Giờ")).toHaveValue("");
  fireEvent.change(within(dialog).getByLabelText("Nội dung"), { target: { value: "Sốt" } });
  submitNote(dialog);
  expect(await within(dialog).findByText("Nhập giờ.")).toBeInTheDocument();
  await pause();
  expect(before.writes).toHaveLength(0);
});

test("a health note whose answer was lost is not written a second time", async () => {
  const { handler, day, writes } = classDayApi([kid(11, "Bông")]);
  await openLog(handler);
  const dialog = await noteDialog("Bông");
  typeNote(dialog, "09:10", "Sốt 38 độ ");
  day.answer = () => {
    day.students = [kid(11, "Bông", null, { health_notes: [healthNote()] })];
    return { status: 502 };
  };
  submitNote(dialog);
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(await within(await row("Bông")).findByText(/Sốt 38 độ/)).toBeInTheDocument();
  expect(writes).toHaveLength(1);
});

test("while nobody knows whether a health note was saved, it is read again before it is sent again", async () => {
  const { handler, day, writes } = classDayApi([kid(11, "Bông")]);
  await openLog(handler);
  const dialog = await noteDialog("Bông");
  typeNote(dialog, "09:10", "Sốt 38 độ");
  day.fail = "/log/"; // the reads after it fail as well
  day.answer = () => {
    day.students = [kid(11, "Bông", null, { health_notes: [healthNote()] })];
    return { status: 502 };
  };
  submitNote(dialog);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  await waitFor(
    () =>
      expect(
        within(dialog).getByRole("button", { name: "Lưu, phụ huynh thấy ngay" }),
      ).toBeEnabled(),
    { timeout: 9000 },
  );
  submitNote(dialog);
  await pause();
  expect(writes).toHaveLength(1);
  await waitFor(() => expect(within(dialog).getByRole("alert")).toBeInTheDocument(), {
    timeout: 9000,
  });
  day.fail = undefined;
  await waitFor(
    () =>
      expect(
        within(dialog).getByRole("button", { name: "Lưu, phụ huynh thấy ngay" }),
      ).toBeEnabled(),
    { timeout: 9000 },
  );
  submitNote(dialog);
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(writes).toHaveLength(1);
}, 30000);

test("a health note is mended by a new one; the old one stays, marked", async () => {
  const { handler, writes } = classDayApi([
    kid(11, "Bông", null, {
      health_notes: [
        healthNote({ corrected: true }),
        healthNote({ id: 71, corrects: 70, text: "Sốt 38,5 độ" }),
      ],
    }),
  ]);
  await openLog(handler);
  const bong = await row("Bông");
  expect(
    within(bong)
      .getByText(/Sốt 38 độ/)
      .closest("li"),
  ).toHaveTextContent("Đã được sửa lại");
  // Only the note that still stands is mended.
  fireEvent.click(within(bong).getByRole("button", { name: "Sửa ghi nhận lúc 09:10, Bông" }));
  const dialog = await screen.findByRole("dialog", { name: "Sửa ghi nhận sức khỏe của Bông" });
  expect(within(dialog).getByLabelText("Nội dung")).toHaveValue("Sốt 38,5 độ");
  const saves = within(dialog).getByRole("button", { name: "Lưu, phụ huynh thấy ngay" });
  expect(saves).toBeDisabled(); // nothing changed yet
  typeNote(dialog, "09:15", "Sốt 38,5 độ, đã hạ sốt");
  submitNote(dialog);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]!.body).toMatchObject({ corrects: 71, time: "09:15" });
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  // The button pressed went with the old note: the focus stays in the child's row.
  await waitFor(() => expect(bong.contains(document.activeElement)).toBe(true));
});

test("a health note typed is on no storage, address or title, and closing asks", async () => {
  const { handler } = classDayApi([kid(11, "Bông")]);
  const { history } = await openLog(handler);
  const dialog = await noteDialog("Bông");
  typeNote(dialog, "09:10", "Sốt 38 độ");
  const kept = () =>
    JSON.stringify([{ ...localStorage }, { ...sessionStorage }]) +
    document.title +
    history.location.href;
  await pause(); // for an effect to write
  expect(kept()).not.toMatch(/Sốt/);
  expect(within(dialog).getByLabelText("Nội dung")).toHaveAttribute("autocomplete", "off");
  const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.click(within(dialog).getByRole("button", { name: "Đóng" }));
  expect(ask).toHaveBeenCalled();
  expect(dialog).toBeInTheDocument();
  submitNote(dialog);
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(kept()).not.toMatch(/Sốt/);
});

test("the principal board writes a health note though the log is only read", async () => {
  const { handler, writes } = classDayApi([kid(11, "Bông")], BOARD);
  await openLog(handler);
  const dialog = await noteDialog("Bông");
  typeNote(dialog, "00:01", "Sốt 38 độ");
  submitNote(dialog);
  await waitFor(() => expect(writes).toHaveLength(1));
});

test.each([
  ["healthnote_not_in_the_future", "Giờ này chưa đến."],
  ["healthnote_corrected_once", "Người khác đã sửa ghi nhận này."],
  ["healthnote_student_in_class", "Chưa lưu: trẻ không ở lớp mầm non nào vào ngày này."],
])("a refused health note (%s) is said in words and stays typed", async (rule, words) => {
  const { handler, day } = classDayApi([kid(11, "Bông")]);
  await openLog(handler);
  const dialog = await noteDialog("Bông");
  typeNote(dialog, "09:10", "Sốt 38 độ");
  day.answer = () => ({ status: 400, body: { constraint: [rule] } });
  submitNote(dialog);
  expect(await within(dialog).findByText(new RegExp(words))).toBeInTheDocument();
  expect(within(dialog).getByLabelText("Nội dung")).toHaveValue("Sốt 38 độ");
});
