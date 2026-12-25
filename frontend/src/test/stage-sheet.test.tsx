import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { shiftDay } from "@/lib/attendance";
import { countDrafts } from "@/lib/drafts";
import { TODAY } from "./class-day-fixtures";
import { AT, child, LATER, note, READER, stageApi, step, words } from "./observation-fixtures";
import { ME, renderApp } from "./render-app";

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
const open = (name: string) => press(/^(Ghi|Sửa) nhận xét, /, row(name));
const field = (name: string, domain: string) => within(row(name)).getByLabelText(domain);
const write = (name: string, domain: string, value: string) =>
  fireEvent.change(field(name, domain), { target: { value } });
const mark = (name: string, domain: string, value: string) =>
  fireEvent.change(within(row(name)).getByLabelText(`Đánh dấu, ${domain}`), { target: { value } });
const saveOf = (name: string) =>
  within(row(name)).getByRole("button", { name: `Lưu nhận xét của ${name}` });
const refetch = (app: Awaited<ReturnType<typeof renderApp>>) =>
  app.queryClient.invalidateQueries({ queryKey: ["preschool", "stages"] });
const pause = () => new Promise((resolve) => setTimeout(resolve, 50));

// --- writing -------------------------------------------------------------------------------------

test("a teacher writes some domains of one child, and only they are sent", async () => {
  const { handler, writes } = stageApi([
    child(11, "Bông", [words("physical", "Chạy khéo")]),
    child(12, "Cún"),
  ]);
  await openStage(handler);
  expect(row("Bông")).toHaveTextContent("Chạy khéo"); // on the screen without a press
  open("Bông");
  expect(field("Bông", "Thể chất")).toHaveValue("Chạy khéo");
  write("Bông", "Ngôn ngữ", " Kể chuyện rõ ");
  fireEvent.click(saveOf("Bông"));
  expect(await within(row("Bông")).findByText(/Đã lưu lúc/)).toBeInTheDocument();
  expect(writes).toEqual([
    {
      method: "PUT",
      path: "/api/preschool/stages/7/assessments/",
      body: {
        student: 11,
        assessments: [{ domain: "language", text: "Kể chuyện rõ", expected: null }],
      },
    },
  ]);
  expect(countDrafts(ME.account.id)).toBe(0);
});

test("text that is not saved is not shown as the colleague's who wrote the last one", async () => {
  const { handler } = stageApi([
    child(11, "Bông", [words("language", "Cũ", { by_name: "Cô Mai" }), words("social", "Vui")]),
  ]);
  await openStage(handler);
  expect(row("Bông")).toHaveTextContent("Cô Mai ghi");
  open("Bông");
  write("Bông", "Ngôn ngữ", "Của tôi");
  fireEvent.click(within(row("Bông")).getByRole("button", { name: "Thu gọn nhận xét, Bông" }));
  expect(row("Bông")).toHaveTextContent("Của tôi");
  expect(row("Bông")).not.toHaveTextContent("Của tôiCô Mai ghi");
});

test("a save of one child leaves what is typed of another, still unsaved", async () => {
  const { handler, writes } = stageApi([child(11, "Bông"), child(12, "Cún")]);
  await openStage(handler);
  open("Bông");
  open("Cún");
  write("Bông", "Ngôn ngữ", "Của Bông");
  write("Cún", "Ngôn ngữ", "Của Cún");
  fireEvent.click(saveOf("Bông"));
  await within(row("Bông")).findByText(/Đã lưu lúc/);
  expect(writes.map((w) => w.body.student)).toEqual([11]);
  expect(field("Cún", "Ngôn ngữ")).toHaveValue("Của Cún");
  expect(row("Cún")).toHaveTextContent("Chưa lưu");
  expect(row("Bông")).not.toHaveTextContent("Chưa lưu");
});

test("text typed over a colleague's newer one is held until one is chosen", async () => {
  const { handler, writes, held } = stageApi([child(11, "Bông", [words("language", "Cũ")])]);
  const app = await openStage(handler);
  open("Bông");
  write("Bông", "Ngôn ngữ", "Của tôi");
  held.sheet = {
    ...held.sheet,
    children: [child(11, "Bông", [words("language", "Của cô Mai", { at: LATER })])],
  };
  await refetch(app);
  expect(await within(row("Bông")).findByText(/Người khác đã ghi: Của cô Mai/)).toBeInTheDocument();
  write("Bông", "Ngôn ngữ", "Của tôi, viết tiếp"); // still against the first text
  fireEvent.click(saveOf("Bông"));
  await pause();
  expect(writes).toHaveLength(0);
  expect(screen.getByRole("button", { name: "Giữ của tôi, Ngôn ngữ, Bông" })).toHaveFocus();
  press("Giữ của tôi, Ngôn ngữ, Bông");
  fireEvent.click(saveOf("Bông"));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]!.body.assessments).toEqual([
    { domain: "language", text: "Của tôi, viết tiếp", expected: LATER },
  ]);
});

test("a colleague's text the page has not read is refused, read, and can be taken", async () => {
  const { handler, writes, held } = stageApi([child(11, "Bông", [words("language", "Cũ")])]);
  await openStage(handler);
  open("Bông");
  write("Bông", "Ngôn ngữ", "Của tôi");
  held.sheet = {
    ...held.sheet,
    children: [child(11, "Bông", [words("language", "Của cô Mai", { at: LATER })])],
  };
  fireEvent.click(saveOf("Bông"));
  expect(await within(row("Bông")).findByRole("alert")).toHaveTextContent(
    "Chưa lưu: người khác vừa ghi Ngôn ngữ của Bông.",
  );
  expect(writes[0]!.body.assessments[0].expected).toBe(AT);
  fireEvent.click(await screen.findByRole("button", { name: "Dùng bản đang có, Ngôn ngữ, Bông" }));
  expect(field("Bông", "Ngôn ngữ")).toHaveValue("Của cô Mai");
  expect(saveOf("Bông")).toBeDisabled();
});

test("the refused domain has the focus, and choosing a side takes the refusal away", async () => {
  const { handler, held } = stageApi([child(11, "Bông")]);
  await openStage(handler);
  open("Bông");
  write("Bông", "Thể chất", "Chạy khéo");
  write("Bông", "Ngôn ngữ", "Của tôi");
  held.sheet = {
    ...held.sheet,
    children: [child(11, "Bông", [words("language", "Của cô Mai", { at: LATER })])],
  };
  fireEvent.click(saveOf("Bông"));
  await waitFor(() => expect(field("Bông", "Ngôn ngữ")).toHaveFocus());
  expect(within(row("Bông")).getByRole("alert")).toHaveTextContent("người khác vừa ghi Ngôn ngữ");
  press("Giữ của tôi, Ngôn ngữ, Bông");
  await waitFor(() => expect(within(row("Bông")).queryByRole("alert")).not.toBeInTheDocument());
  expect(field("Bông", "Ngôn ngữ")).toHaveValue("Của tôi");
});

test("one who went on to another child keeps the focus when the save is refused", async () => {
  const { handler, held } = stageApi([child(11, "Bông"), child(12, "Cún")]);
  await openStage(handler);
  open("Bông");
  open("Cún");
  write("Bông", "Ngôn ngữ", "Của tôi");
  held.sheet = {
    ...held.sheet,
    children: [
      child(11, "Bông", [words("language", "Của cô Mai", { at: LATER })]),
      child(12, "Cún"),
    ],
  };
  fireEvent.click(saveOf("Bông"));
  field("Cún", "Thể chất").focus();
  expect(await within(row("Bông")).findByText(/Người khác đã ghi/)).toBeInTheDocument();
  await pause();
  expect(field("Cún", "Thể chất")).toHaveFocus();
});

test("a conflict that shows long after a lost answer takes the focus from nobody", async () => {
  const { handler, held } = stageApi([child(11, "Bông"), child(12, "Cún")]);
  const app = await openStage(handler);
  open("Bông");
  open("Cún");
  write("Bông", "Ngôn ngữ", "Của tôi");
  held.answer = () => {
    throw new TypeError("Failed to fetch");
  };
  fireEvent.click(saveOf("Bông"));
  await within(row("Bông")).findByRole("alert");
  field("Cún", "Thể chất").focus();
  held.sheet = {
    ...held.sheet,
    children: [
      child(11, "Bông", [words("language", "Của cô Mai", { at: LATER })]),
      child(12, "Cún"),
    ],
  };
  await refetch(app);
  expect(await within(row("Bông")).findByText(/Người khác đã ghi/)).toBeInTheDocument();
  await pause();
  expect(field("Cún", "Thể chất")).toHaveFocus();
});

test("a refusal is said in the row when it was closed meanwhile", async () => {
  const { handler, held } = stageApi([child(11, "Bông")]);
  await openStage(handler);
  open("Bông");
  write("Bông", "Ngôn ngữ", "Của tôi");
  let answer!: () => void;
  held.answer = () =>
    new Promise((resolve) => {
      answer = () =>
        resolve({ status: 400, body: { constraint: ["stageassessment_student_in_class"] } });
    });
  fireEvent.click(saveOf("Bông"));
  await waitFor(() => expect(answer).toBeDefined());
  press("Thu gọn nhận xét, Bông", row("Bông"));
  answer();
  expect(await within(row("Bông")).findByRole("alert")).toHaveTextContent(
    "Chưa lưu: trẻ không còn",
  );
});

test.each([
  ["a refusal", { status: 400, body: { constraint: ["stageassessment_not_while_released"] } }],
  ["a lost answer", undefined],
])("%s is said in the row when the stage was released meanwhile", async (_, reply) => {
  const { handler, held, act } = stageApi([child(11, "Bông")]);
  await openStage(handler);
  open("Bông");
  write("Bông", "Ngôn ngữ", "Của tôi");
  held.answer = () => {
    act("release");
    if (!reply) throw new TypeError("Failed to fetch");
    return reply;
  };
  fireEvent.click(saveOf("Bông"));
  expect(await screen.findByText(/^Những gì chưa lưu còn trong bản nháp/)).toBeInTheDocument();
  expect(within(row("Bông")).getByRole("alert")).toHaveTextContent(
    reply ? "vừa được công bố" : "Không kết nối được máy chủ",
  );
});

test("a colleague's text in another domain stands beside mine", async () => {
  const { handler, writes, held } = stageApi([child(11, "Bông")]);
  const app = await openStage(handler);
  open("Bông");
  write("Bông", "Ngôn ngữ", "Của tôi");
  held.sheet = {
    ...held.sheet,
    children: [child(11, "Bông", [words("physical", "Của cô Mai")])],
  };
  await refetch(app);
  await waitFor(() => expect(field("Bông", "Thể chất")).toHaveValue("Của cô Mai"));
  fireEvent.click(saveOf("Bông"));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]!.body.assessments).toEqual([
    { domain: "language", text: "Của tôi", expected: null },
  ]);
});

test("a save whose answer was lost is not sent again once the sheet has it", async () => {
  const { handler, held, writes } = stageApi([child(11, "Bông")]);
  await openStage(handler);
  open("Bông");
  write("Bông", "Ngôn ngữ", "Kể rõ");
  held.answer = () => {
    held.answer = undefined;
    held.sheet = {
      ...held.sheet,
      children: [child(11, "Bông", [words("language", "Kể rõ", { at: LATER })])],
    };
    throw new TypeError("Failed to fetch");
  };
  fireEvent.click(saveOf("Bông"));
  await waitFor(() => expect(row("Bông")).not.toHaveTextContent("Chưa lưu"));
  expect(saveOf("Bông")).toBeDisabled();
  expect(writes).toHaveLength(1);
});

// --- the notes of the period ---------------------------------------------------------------------

const insert = (name: string, domain: string) =>
  within(row(name)).queryByRole("button", { name: new RegExp(`^Đưa vào ${domain}`) });

test("a note is offered beside its own domains alone, and put into the text once", async () => {
  const { handler, held, writes } = stageApi([
    child(11, "Bông", [words("language", "Nói rõ câu.")]),
  ]);
  held.notes = [
    note({ domains: ["language", "social"] }),
    note({ id: 81, student: 12, text: "Của Cún" }),
    note({ id: 82, on: shiftDay(TODAY, -30), text: "Trước giai đoạn" }),
  ];
  await openStage(handler);
  open("Bông");
  await waitFor(() => expect(insert("Bông", "Ngôn ngữ")).toBeInTheDocument());
  expect(insert("Bông", "Tình cảm và kỹ năng xã hội")).toBeInTheDocument();
  for (const other of ["Thể chất", "Nhận thức", "Thẩm mĩ"])
    expect(insert("Bông", other)).not.toBeInTheDocument();
  expect(row("Bông")).not.toHaveTextContent("Của Cún");
  expect(row("Bông")).not.toHaveTextContent("Trước giai đoạn");
  const button = insert("Bông", "Ngôn ngữ")!;
  fireEvent.click(button);
  fireEvent.click(button);
  const both = "Nói rõ câu.\nKể lại chuyện Thỏ và Rùa";
  expect(field("Bông", "Ngôn ngữ")).toHaveValue(both);
  expect(field("Bông", "Ngôn ngữ")).toHaveFocus();
  expect(field("Bông", "Tình cảm và kỹ năng xã hội")).toHaveValue("");
  expect(insert("Bông", "Ngôn ngữ")).not.toBeInTheDocument();
  expect(writes).toHaveLength(0); // put in, not saved
});

test("a note already in the saved text is not offered again after a reload", async () => {
  const { handler, held } = stageApi([
    child(11, "Bông", [words("language", "Con kể lại chuyện.\nKể lại chuyện Thỏ và Rùa")]),
  ]);
  held.notes = [note()];
  await openStage(handler);
  open("Bông");
  expect(await within(row("Bông")).findByText("Đã có trong nhận xét")).toBeInTheDocument();
  expect(insert("Bông", "Ngôn ngữ")).not.toBeInTheDocument();
});

test("a note that would not fit is not put in, and says why", async () => {
  const long = "a".repeat(990);
  const { handler, held } = stageApi([child(11, "Bông", [words("language", long)])]);
  held.notes = [note()];
  await openStage(handler);
  open("Bông");
  expect(await within(row("Bông")).findByText(/Quá 1.000 ký tự/)).toBeInTheDocument();
  expect(insert("Bông", "Ngôn ngữ")).not.toBeInTheDocument();
  expect(field("Bông", "Ngôn ngữ")).toHaveValue(long);
});

test("a note the family does not read is named as such beside the button", async () => {
  const { handler, held } = stageApi([child(11, "Bông")]);
  held.notes = [note()];
  await openStage(handler);
  open("Bông");
  expect(await within(row("Bông")).findByText(/Chỉ trong trường/)).toBeInTheDocument();
  expect(row("Bông")).toHaveTextContent("thì phụ huynh đọc được khi công bố");
});

test("notes that cannot be read are said, not shown as none", async () => {
  const { handler, held } = stageApi([child(11, "Bông")]);
  held.fail = "/observations/";
  await openStage(handler);
  open("Bông");
  expect(await within(row("Bông")).findByText(/Không tải được các quan sát/)).toBeInTheDocument();
  expect(row("Bông")).not.toHaveTextContent("Không có quan sát nào");
});

// --- marks ---------------------------------------------------------------------------------------

test("without marks none is shown or sent", async () => {
  const { handler, writes } = stageApi([
    child(11, "Bông", [words("language", "Cũ", { mark: "reached" })]),
  ]);
  await openStage(handler);
  expect(row("Bông")).not.toHaveTextContent("Đã đạt");
  open("Bông");
  expect(screen.queryByLabelText(/^Đánh dấu/)).not.toBeInTheDocument();
  write("Bông", "Ngôn ngữ", "Mới");
  fireEvent.click(saveOf("Bông"));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]!.body.assessments[0]).not.toHaveProperty("mark");
});

test("a mark is sent only where it was touched, and can be taken off", async () => {
  const { handler, writes } = stageApi(
    [
      child(11, "Bông", [
        words("language", "Cũ", { mark: "reached" }),
        words("social", "Hòa đồng", { mark: "developing" }),
      ]),
    ],
    { uses_marks: true },
  );
  await openStage(handler);
  expect(row("Bông")).toHaveTextContent("Đã đạt");
  open("Bông");
  write("Bông", "Ngôn ngữ", "Mới");
  mark("Bông", "Tình cảm và kỹ năng xã hội", "");
  mark("Bông", "Thể chất", "needs_support");
  fireEvent.click(saveOf("Bông"));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]!.body.assessments).toEqual([
    { domain: "physical", mark: "needs_support", expected: null },
    { domain: "language", text: "Mới", expected: AT },
    { domain: "social", mark: null, expected: AT },
  ]);
});

test("a mark alone sends no text, so a colleague's newer one is not written over", async () => {
  const { handler, writes, held } = stageApi([child(11, "Bông", [words("language", "Cũ")])], {
    uses_marks: true,
  });
  const app = await openStage(handler);
  open("Bông");
  mark("Bông", "Ngôn ngữ", "reached");
  write("Bông", "Ngôn ngữ", "Cũ, thử");
  write("Bông", "Ngôn ngữ", "Cũ"); // typed back: nothing of the text is mine
  held.sheet = {
    ...held.sheet,
    children: [child(11, "Bông", [words("language", "Của cô Mai", { at: LATER })])],
  };
  await refetch(app);
  await waitFor(() => expect(field("Bông", "Ngôn ngữ")).toHaveValue("Của cô Mai"));
  press("Giữ của tôi, Ngôn ngữ, Bông");
  fireEvent.click(saveOf("Bông"));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]!.body.assessments).toEqual([
    { domain: "language", mark: "reached", expected: LATER },
  ]);
});

test("marks turned off while one is typed: the text goes without it", async () => {
  const { handler, writes, held } = stageApi([child(11, "Bông")], { uses_marks: true });
  await openStage(handler);
  open("Bông");
  write("Bông", "Ngôn ngữ", "Kể rõ");
  mark("Bông", "Ngôn ngữ", "reached");
  mark("Bông", "Thể chất", "reached");
  held.answer = () => {
    held.answer = undefined;
    held.sheet = { ...held.sheet, uses_marks: false };
    return { status: 400, body: { constraint: ["stageassessment_marks_are_used"] } };
  };
  fireEvent.click(saveOf("Bông"));
  expect(await within(row("Bông")).findByRole("alert")).toHaveTextContent("vừa tắt đánh dấu");
  await waitFor(() => expect(screen.queryByLabelText(/^Đánh dấu/)).not.toBeInTheDocument());
  await waitFor(() => expect(saveOf("Bông")).toBeEnabled());
  fireEvent.click(saveOf("Bông"));
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1]!.body.assessments).toEqual([
    { domain: "language", text: "Kể rõ", expected: null },
  ]);
});

// --- drafts --------------------------------------------------------------------------------------

test("what is typed is offered again after a reload, and holds the save until answered", async () => {
  const { handler } = stageApi([child(11, "Bông")]);
  await openStage(handler);
  open("Bông");
  write("Bông", "Ngôn ngữ", "Dở dang");
  cleanup();
  await openStage(handler);
  expect(
    await screen.findByRole("region", { name: "Bản nháp nhận xét chưa lưu" }),
  ).toHaveTextContent("Còn 1 trẻ chưa lưu từ lần trước");
  open("Bông");
  expect(field("Bông", "Ngôn ngữ")).toHaveValue("");
  // Typed now, it would take the place of the draft or be lost with it.
  for (const domain of ["Ngôn ngữ", "Thể chất"]) expect(field("Bông", domain)).toBeDisabled();
  expect(saveOf("Bông")).toBeDisabled();
  press("Khôi phục");
  expect(field("Bông", "Thể chất")).toBeEnabled();
  expect(field("Bông", "Ngôn ngữ")).toHaveValue("Dở dang");
  expect(saveOf("Bông")).toBeEnabled();
});

test("a stage released by a colleague while one types keeps the draft and says so", async () => {
  const { handler, act } = stageApi([child(11, "Bông")]);
  const app = await openStage(handler);
  open("Bông");
  write("Bông", "Ngôn ngữ", "Dở dang");
  act("release");
  await refetch(app);
  expect(
    await screen.findByText("Những gì chưa lưu còn trong bản nháp trên máy này."),
  ).toBeInTheDocument();
  expect(countDrafts(ME.account.id)).toBe(1);
  expect(within(row("Bông")).queryByRole("button")).not.toBeInTheDocument();
  act("withdraw");
  await refetch(app);
  expect(await screen.findByRole("button", { name: "Khôi phục" })).toBeInTheDocument();
});

test("signing out counts the children with unsaved assessments and removes the drafts", async () => {
  const { handler } = stageApi([child(11, "Bông"), child(12, "Cún")]);
  await openStage(handler);
  open("Bông");
  write("Bông", "Ngôn ngữ", "Dở dang");
  write("Bông", "Thể chất", "Dở dang");
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  press("Đăng xuất");
  await waitFor(() => expect(countDrafts(ME.account.id)).toBe(0));
  expect(confirm.mock.calls[0]![0]).toContain("Còn nhận xét giai đoạn của 1 trẻ chưa lưu");
});

// --- states --------------------------------------------------------------------------------------

test("a child who was not in the class on the last day is marked, and what is missing is named", async () => {
  const { handler } = stageApi(
    [child(11, "Bông", [words("physical", "Chạy khéo")], { in_class_at_end: false })],
    {},
    READER,
  );
  await openStage(handler);
  expect(row("Bông")).toHaveTextContent("Không ở lớp vào ngày cuối giai đoạn");
  expect(row("Bông")).toHaveTextContent(
    "Chưa ghi: Nhận thức, Ngôn ngữ, Tình cảm và kỹ năng xã hội, Thẩm mĩ",
  );
});

test("a stage that has not begun says from when it is written", async () => {
  const { handler } = stageApi([], {
    from_on: shiftDay(TODAY, 3),
    to_on: shiftDay(TODAY, 9),
    last_release: null,
  });
  await renderApp("/stages/7", handler);
  expect(await screen.findByText(/Giai đoạn chưa bắt đầu/)).toBeInTheDocument();
});

test("an old reading of the sheet is said to be one", async () => {
  const { handler, held } = stageApi([child(11, "Bông")], { last_release: step("withdraw") });
  const app = await openStage(handler);
  held.fail = "/stages/7/";
  await refetch(app);
  expect(await screen.findByText(/Không đọc lại được giai đoạn này/)).toBeInTheDocument();
});
