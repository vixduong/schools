import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { shiftDay, viDate } from "@/lib/attendance";
import { countDrafts } from "@/lib/drafts";
import { TODAY } from "./class-day-fixtures";
import { note, notesApi, OBSERVER, READER, READER_ELSEWHERE_WRITER } from "./observation-fixtures";
import { ME, renderApp } from "./render-app";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

async function openNotes(handler: Parameters<typeof renderApp>[1], on = TODAY) {
  const app = await renderApp(`/classes/5/days/${on}`, handler);
  fireEvent.mouseDown(await screen.findByRole("tab", { name: "Quan sát" }));
  await screen.findByRole("list", { name: "Quan sát từng trẻ" });
  return app;
}
const row = (name: string) => screen.getByRole("listitem", { name });
const openNote = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name: `Ghi quan sát, ${name}` }));
  return screen.findByRole("dialog", { name: `Ghi quan sát của ${name}` });
};
const tick = (dialog: HTMLElement, domain: string) =>
  fireEvent.click(within(dialog).getByRole("checkbox", { name: domain }));
const type = (dialog: HTMLElement, text: string) =>
  fireEvent.change(within(dialog).getByLabelText("Nội dung"), { target: { value: text } });
const forFamily = (dialog: HTMLElement) =>
  fireEvent.click(within(dialog).getByRole("radio", { name: "Cả phụ huynh" }));
const submit = (dialog: HTMLElement) =>
  fireEvent.click(within(dialog).getByRole("button", { name: /^Lưu/ }));
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

test("a note goes to the child named in the dialog, and not to the family unless chosen", async () => {
  const { handler, writes } = notesApi();
  await openNotes(handler);
  const dialog = await openNote("Cún");
  expect(within(dialog).getByRole("radio", { name: "Chỉ trong trường" })).toBeChecked();
  expect(dialog).toHaveTextContent("Phụ huynh không đọc được.");
  tick(dialog, "Ngôn ngữ");
  tick(dialog, "Thể chất");
  type(dialog, " Kể chuyện cho bạn nghe ");
  fireEvent.click(within(dialog).getByRole("button", { name: "Lưu, chỉ trong trường" }));
  await closed();
  expect(writes).toEqual([
    {
      method: "POST",
      path: "/api/preschool/students/12/observations/",
      body: {
        on: TODAY,
        domains: ["physical", "language"],
        text: "Kể chuyện cho bạn nghe",
        for_family: false,
      },
    },
  ]);
  await waitFor(() => expect(row("Cún")).toHaveTextContent("Kể chuyện cho bạn nghe"));
  expect(row("Cún")).toHaveTextContent("Chỉ trong trường");
  expect(row("Cún")).toHaveTextContent("Thể chất, Ngôn ngữ");
  expect(row("Bông")).toHaveTextContent("Chưa có quan sát nào");
});

test("a note for the family says so before it is saved, in the list, and not of the next one", async () => {
  const { handler, writes } = notesApi();
  await openNotes(handler);
  const dialog = await openNote("Bông");
  tick(dialog, "Thẩm mĩ");
  type(dialog, "Vẽ cả nhà");
  forFamily(dialog);
  expect(dialog).toHaveTextContent("Phụ huynh của Bông đọc được ngay khi lưu.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Lưu, phụ huynh thấy ngay" }));
  await closed();
  expect(writes[0]!.body.for_family).toBe(true);
  await waitFor(() => expect(row("Bông")).toHaveTextContent("Phụ huynh đọc được"));
  const next = await openNote("Bông");
  expect(within(next).getByRole("radio", { name: "Chỉ trong trường" })).toBeChecked();
});

test("a note without a domain or a text is not sent, and says what is missing", async () => {
  const { handler, writes } = notesApi();
  await openNotes(handler);
  const dialog = await openNote("Bông");
  submit(dialog);
  expect(await within(dialog).findByText("Chọn ít nhất một lĩnh vực.")).toBeInTheDocument();
  expect(within(dialog).getByText("Nhập nội dung.")).toBeInTheDocument();
  expect(writes).toHaveLength(0);
});

test("after a lost answer a note that was saved is not sent again", async () => {
  const { handler, writes, held, make } = notesApi();
  await openNotes(handler);
  const dialog = await openNote("Bông");
  tick(dialog, "Ngôn ngữ");
  type(dialog, "Kể chuyện");
  held.answer = () => {
    held.answer = undefined;
    make(11, { domains: ["language"], text: "Kể chuyện" });
    throw new TypeError("Failed to fetch");
  };
  submit(dialog);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  submit(dialog);
  await closed();
  expect(writes).toHaveLength(1);
  expect(held.notes).toHaveLength(1);
});

test("after a lost answer another text is not sent beside the one that was saved", async () => {
  const { handler, writes, held, make } = notesApi();
  await openNotes(handler);
  const dialog = await openNote("Bông");
  tick(dialog, "Ngôn ngữ");
  type(dialog, "Kể chuyện");
  held.answer = () => {
    held.answer = undefined;
    make(11, { domains: ["language"], text: "Kể chuyện" });
    throw new TypeError("Failed to fetch");
  };
  submit(dialog);
  await within(dialog).findByRole("alert");
  type(dialog, "Kể chuyện hay");
  submit(dialog);
  await waitFor(() =>
    expect(within(dialog).getByRole("alert")).toHaveTextContent("đã lưu với nội dung cũ"),
  );
  expect(writes).toHaveLength(1);
});

test("a writer mends a note, and hears that a note taken from the family may have been read", async () => {
  const { handler, writes } = notesApi([
    note({ for_family: true }),
    note({ id: 81, text: "Của cô khác", can_edit: false, by_name: "Cô Mai" }),
  ]);
  await openNotes(handler);
  await screen.findByText("Của cô khác");
  expect(within(row("Bông")).getAllByRole("button", { name: /^Sửa quan sát/ })).toHaveLength(1);
  fireEvent.click(within(row("Bông")).getByRole("button", { name: /^Sửa quan sát/ }));
  const dialog = await screen.findByRole("dialog", { name: "Sửa quan sát của Bông" });
  expect(within(dialog).getByRole("radio", { name: "Cả phụ huynh" })).toBeChecked();
  expect(within(dialog).getByRole("button", { name: /^Lưu/ })).toBeDisabled();
  fireEvent.click(within(dialog).getByRole("radio", { name: "Chỉ trong trường" }));
  expect(dialog).toHaveTextContent("Phụ huynh có thể đã đọc bản trước.");
  submit(dialog);
  await closed();
  expect(writes).toEqual([
    {
      method: "PUT",
      path: "/api/preschool/observations/80/",
      body: { domains: ["language"], text: "Kể lại chuyện Thỏ và Rùa", for_family: false },
    },
  ]);
});

test("a note is kept in no draft, and closing asks before what is typed is lost", async () => {
  const { handler } = notesApi();
  await openNotes(handler);
  const dialog = await openNote("Bông");
  type(dialog, "Con hay cáu khi buồn ngủ");
  expect(countDrafts(ME.account.id)).toBe(0);
  expect(JSON.stringify(localStorage)).not.toContain("cáu");
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.click(within(dialog).getByRole("button", { name: "Đóng" }));
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(dialog).toBeInTheDocument();
});

test.each([
  ["another audience", forFamily],
  ["another domain", (dialog: HTMLElement) => tick(dialog, "Thể chất")],
])("%s asks before it goes as well, of a new note and of one being changed", async (_, change) => {
  const { handler } = notesApi([note()]);
  await openNotes(handler);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  fireEvent.click(await screen.findByRole("button", { name: /^Sửa quan sát của Bông/ }));
  change(await screen.findByRole("dialog"));
  fireEvent.click(screen.getByRole("button", { name: "Đóng" }));
  expect(confirm).toHaveBeenCalledTimes(1);
  await closed();
  change(await openNote("Cún"));
  fireEvent.click(screen.getByRole("button", { name: "Đóng" }));
  expect(confirm).toHaveBeenCalledTimes(2);
  await closed();
  await openNote("Cún");
  fireEvent.click(screen.getByRole("button", { name: "Đóng" }));
  expect(confirm).toHaveBeenCalledTimes(2);
});

test("of an earlier day it is not said that there are none: a child may have changed class", async () => {
  const on = shiftDay(TODAY, -1);
  const { handler } = notesApi([], OBSERVER, on);
  await openNotes(handler, on);
  await waitFor(() => expect(row("Bông")).toHaveTextContent("Không có quan sát nào bạn đọc được"));
  expect(row("Bông")).not.toHaveTextContent("Chưa có quan sát nào");
});

test.each([
  ["the principal board", READER, TODAY],
  ["who writes for another class alone", READER_ELSEWHERE_WRITER, TODAY],
  ["a teacher after 7 days", OBSERVER, shiftDay(TODAY, -8)],
])("%s reads the notes and writes none", async (_, me, on) => {
  const { handler } = notesApi([note({ on, can_edit: false })], me, on);
  await openNotes(handler, on);
  await waitFor(() => expect(row("Bông")).toHaveTextContent("Kể lại chuyện Thỏ và Rùa"));
  expect(screen.queryByRole("button", { name: /quan sát/ })).not.toBeInTheDocument();
});

test("notes that cannot be read are said, not shown as none", async () => {
  const { handler, held } = notesApi([note()]);
  held.fail = true;
  await renderApp(`/classes/5/days/${TODAY}`, handler);
  fireEvent.mouseDown(await screen.findByRole("tab", { name: "Quan sát" }));
  expect(await screen.findByText(/Không tải được các quan sát/)).toBeInTheDocument();
  expect(screen.queryByText("Chưa có quan sát nào")).not.toBeInTheDocument();
});

test("a refusal says why, in the dialog", async () => {
  const { handler, held } = notesApi();
  await openNotes(handler);
  const dialog = await openNote("Bông");
  expect(dialog).toHaveTextContent(`ngày ${viDate(TODAY)}`);
  tick(dialog, "Ngôn ngữ");
  type(dialog, "Kể chuyện");
  held.answer = () => ({ status: 400, body: { constraint: ["observation_student_in_class"] } });
  submit(dialog);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "trẻ không ở lớp mầm non nào vào ngày này",
  );
});
