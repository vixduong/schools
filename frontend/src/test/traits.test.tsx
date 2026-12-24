import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { goOffline, ME, type Reply, renderApp, stallReads } from "./render-app";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

const capability = (action: string, access = "write") => ({
  action,
  scopes: [{ kind: "school", access }],
});
const HOMEROOM = {
  ...ME,
  role_assignments: [{ id: 4, role: "homeroom_teacher", school_class: 5 }],
  capabilities: [capability("conduct.rate"), capability("traits.rate")],
};
const BOARD = {
  ...ME,
  capabilities: [capability("school.configure", "read"), capability("traits.rate", "read")],
};

const TRAIT = (code: string, group: string, name: string) => ({ code, group, name });
const TRAITS = [
  TRAIT("patriotism", "quality", "Yêu nước"),
  TRAIT("kindness", "quality", "Nhân ái"),
  TRAIT("diligence", "quality", "Chăm chỉ"),
  TRAIT("autonomy", "general_competency", "Tự chủ và tự học"),
  TRAIT("language", "specific_competency", "Ngôn ngữ"),
];
const LEVELS = [
  { code: "good", name: "Tốt" },
  { code: "met", name: "Đạt" },
  { code: "needs_effort", name: "Cần cố gắng" },
];
const ALL_GOOD = Object.fromEntries(TRAITS.map((t) => [t.code, "good"]));

const RATING = (
  id: number,
  levels: Record<string, string>,
  over: Record<string, unknown> = {},
) => ({
  id,
  levels,
  qualities_comment: "",
  competencies_comment: "",
  by_name: "Cô Lan",
  at: "2026-12-20T03:00:00Z",
  ...over,
});
const STUDENT = (id: number, name: string, over: Record<string, unknown> = {}) => ({
  id,
  name,
  left_on: null,
  rateable: true,
  rating: null,
  ...over,
});
const SHEET = (over: Record<string, unknown> = {}) => ({
  class_name: "4A",
  term: 2 as number | null,
  terms: [
    { id: 1, name: "HK I" },
    { id: 2, name: "HK II" },
  ],
  checkpoint: "mid_term",
  traits: TRAITS,
  levels: LEVELS,
  locked: false,
  can: ["rate"],
  students: [
    STUDENT(1, "An", { rating: RATING(11, ALL_GOOD, { qualities_comment: "Ngoan" }) }),
    STUDENT(2, "Bình", { rating: RATING(12, { patriotism: "met", kindness: "good" }) }),
    STUDENT(3, "Chi"),
  ],
  ...over,
});

type Sheet = ReturnType<typeof SHEET>;

/** `/classes/5/traits` for `me`. The sheet is `server.sheet`, of the term and checkpoint asked
 * for; a PUT is kept and answered by `reply`, and a 200 moves the sheet to its body. */
async function openTraits({
  me = HOMEROOM,
  sheet = SHEET(),
  path = "/classes/5/traits",
  reply = () => ({ status: 200, body: SHEET() }),
}: {
  me?: typeof HOMEROOM | typeof BOARD;
  sheet?: Sheet;
  path?: string;
  reply?: (server: { sheet: Sheet }) => Reply | Promise<Reply>;
} = {}) {
  const writes: Request[] = [];
  const server = { sheet };
  const app = await renderApp(path, async (r) => {
    const { pathname, searchParams } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: me };
    if (pathname === "/api/setup/traits/") {
      if (r.method === "GET") {
        const term = Number(searchParams.get("term")) || server.sheet.term;
        const checkpoint = searchParams.get("checkpoint")!;
        return { status: 200, body: { ...server.sheet, term, checkpoint } };
      }
      writes.push(r.clone());
      const answer = await reply(server);
      if (answer.status === 200) server.sheet = answer.body as Sheet;
      return answer;
    }
  });
  return { ...app, writes, server };
}

const opener = (name: string) => screen.findByRole("button", { name });
const row = async (name: string) => (await opener(name)).closest("li") as HTMLElement;
async function open(name: string) {
  fireEvent.click(await opener(name));
  return row(name);
}
const group = (li: HTMLElement, trait: string, name: string) =>
  within(li).getByRole("radiogroup", { name: `${trait}, ${name}` });
const radio = (li: HTMLElement, trait: string, name: string, level: string) =>
  within(group(li, trait, name)).getByRole("radio", { name: level }) as HTMLInputElement;
const save = () => screen.getByRole("button", { name: "Lưu" });
const asked = (calls: Request[]) =>
  calls
    .map((r) => new URL(r.url))
    .filter((url) => url.pathname === "/api/setup/traits/")
    .map((url) => `${url.searchParams.get("term")} ${url.searchParams.get("checkpoint")}`);

test("the list shows how far each student is, without opening anyone", async () => {
  const { calls } = await openTraits();
  expect(await row("An")).toHaveTextContent("5/5");
  expect(await row("Bình")).toHaveTextContent("2/5 · thiếu Chăm chỉ, Tự chủ và tự học, Ngôn ngữ");
  expect(await row("Chi")).toHaveTextContent("Chưa đánh giá");
  expect(screen.getByRole("heading", { name: "Phẩm chất và năng lực lớp 4A" })).toBeInTheDocument();
  expect(screen.getByRole("combobox", { name: "Học kỳ" })).toHaveDisplayValue("HK II");
  expect(screen.getByRole("combobox", { name: "Thời điểm" })).toHaveDisplayValue("Giữa học kỳ");
  expect(asked(calls)).toEqual(["null mid_term"]); // the term is the server's choice
  expect(screen.queryByRole("radio")).not.toBeInTheDocument();
  expect(save()).toBeDisabled();
});

test("more than three traits missing are counted, not listed", async () => {
  await openTraits({
    sheet: SHEET({ students: [STUDENT(1, "An", { rating: RATING(11, { kindness: "good" }) })] }),
  });
  const an = await row("An");
  expect(an).toHaveTextContent("1/5 · thiếu 4 mục");
});

test("one student is open at a time, with the three groups and the two comments", async () => {
  await openTraits();
  const an = await open("An");
  expect(await opener("An")).toHaveAttribute("aria-expanded", "true");
  expect(
    within(an)
      .getAllByRole("group")
      .map((g) => g.querySelector("legend")?.textContent),
  ).toEqual(["Phẩm chất", "Năng lực chung", "Năng lực đặc thù"]);
  expect(
    within(group(an, "Yêu nước", "An"))
      .getAllByRole("radio")
      .map((r) => r.parentElement?.textContent),
  ).toEqual(["Tốt", "Đạt", "Cần cố gắng"]);
  expect(radio(an, "Yêu nước", "An", "Tốt")).toBeChecked();
  expect(within(an).getByRole("textbox", { name: "Nhận xét phẩm chất" })).toHaveValue("Ngoan");
  expect(within(an).getByRole("textbox", { name: "Nhận xét năng lực" })).toHaveValue("");

  const binh = await open("Bình");
  expect(within(an).queryByRole("radio")).not.toBeInTheDocument();
  expect(radio(binh, "Yêu nước", "Bình", "Đạt")).toBeChecked();
  fireEvent.click(await opener("Bình"));
  expect(screen.queryByRole("radio")).not.toBeInTheDocument();
});

test.each([
  ["Mục còn lại: Tốt", "good"],
  ["Mục còn lại: Đạt", "met"],
])("%s fills only the open student's empty traits", async (button, level) => {
  const { writes } = await openTraits();
  const binh = await open("Bình");
  fireEvent.click(radio(binh, "Chăm chỉ", "Bình", "Cần cố gắng"));
  fireEvent.click(within(binh).getByRole("button", { name: button }));
  expect(binh).toHaveTextContent("5/5");
  expect(screen.getByRole("status")).toHaveTextContent("Chưa lưu 1 học sinh");
  fireEvent.click(save());
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(await writes[0]?.json()).toEqual({
    term: 2,
    school_class: 5,
    checkpoint: "mid_term",
    ratings: [
      {
        student: 2,
        expected: 12,
        levels: {
          patriotism: "met",
          kindness: "good",
          diligence: "needs_effort",
          autonomy: level,
          language: level,
        },
        qualities_comment: "",
        competencies_comment: "",
      },
    ],
  });
});

test("filling the rest leaves what an offered draft holds, restored after", async () => {
  localStorage.setItem(
    `gradebook-draft:${location.host}:${ME.account.id}:traits-5-2-mid_term`,
    JSON.stringify({
      at: Date.now(),
      edits: { "3:kindness": { text: "needs_effort", expected: null } },
    }),
  );
  await openTraits();
  const chi = await open("Chi");
  fireEvent.click(within(chi).getByRole("button", { name: "Mục còn lại: Tốt" }));
  fireEvent.click(screen.getByRole("button", { name: "Khôi phục" }));
  expect(radio(chi, "Nhân ái", "Chi", "Cần cố gắng")).toBeChecked();
  expect(radio(chi, "Yêu nước", "Chi", "Tốt")).toBeChecked();
  expect(chi).toHaveTextContent("5/5");
});

test("a save at the end of term names its term and checkpoint", async () => {
  const { writes } = await openTraits({ path: "/classes/5/traits?term=1&checkpoint=end_term" });
  const chi = await open("Chi");
  fireEvent.click(radio(chi, "Nhân ái", "Chi", "Tốt"));
  fireEvent.click(save());
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(await writes[0]!.json()).toMatchObject({ term: 1, checkpoint: "end_term" });
});

test("a comment of only spaces is no change, and nothing is kept or sent", async () => {
  await openTraits();
  const chi = await open("Chi");
  const comment = within(chi).getByRole("textbox", { name: "Nhận xét năng lực" });
  fireEvent.change(comment, { target: { value: "  \n " } });
  expect(screen.getByRole("status")).toHaveTextContent("Đã lưu");
  expect(save()).toBeDisabled();
  expect(localStorage).toHaveLength(0);
});

test("a save refused for the right says the words both rating pages share", async () => {
  await openTraits({
    reply: () => ({
      status: 403,
      body: { detail: "You do not have permission to perform this action." },
    }),
  });
  const chi = await open("Chi");
  fireEvent.click(radio(chi, "Nhân ái", "Chi", "Tốt"));
  fireEvent.click(save());
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Bạn không còn quyền với bảng này. Tải lại trang để xem.",
  );
});

test("a partial row, and a comment with no level, are saved as they are", async () => {
  const { writes } = await openTraits();
  const chi = await open("Chi");
  fireEvent.change(within(chi).getByRole("textbox", { name: "Nhận xét năng lực" }), {
    target: { value: " Cần luyện đọc " },
  });
  expect(chi).toHaveTextContent("Chưa lưu");
  fireEvent.click(save());
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Đã lưu"));
  expect((await writes[0]!.json()).ratings).toEqual([
    {
      student: 3,
      expected: null,
      levels: {},
      qualities_comment: "",
      competencies_comment: "Cần luyện đọc",
    },
  ]);
});

test("changing the checkpoint keeps the term, and asks about what is typed", async () => {
  const { calls, writes } = await openTraits();
  const chi = await open("Chi");
  fireEvent.click(radio(chi, "Nhân ái", "Chi", "Tốt"));
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  fireEvent.change(screen.getByRole("combobox", { name: "Thời điểm" }), {
    target: { value: "end_term" },
  });
  await waitFor(() => expect(asked(calls)).toEqual(["null mid_term", "2 end_term"]));
  expect(confirm).toHaveBeenCalledOnce();
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Đã lưu"));
  expect(writes).toHaveLength(0);
  // The draft is the mid-term's: the end of term offers none, and going back offers it.
  expect(screen.queryByRole("region", { name: "Bản nháp chưa lưu" })).not.toBeInTheDocument();
  fireEvent.change(screen.getByRole("combobox", { name: "Thời điểm" }), {
    target: { value: "mid_term" },
  });
  expect(await screen.findByRole("region", { name: "Bản nháp chưa lưu" })).toHaveTextContent(
    "Còn 1 học sinh chưa lưu",
  );
});

test("restoring a draft opens its student", async () => {
  localStorage.setItem(
    `gradebook-draft:${location.host}:${ME.account.id}:traits-5-2-mid_term`,
    JSON.stringify({ at: Date.now(), edits: { "3:kindness": { text: "met", expected: null } } }),
  );
  await openTraits();
  fireEvent.click(await screen.findByRole("button", { name: "Khôi phục" }));
  const chi = await row("Chi");
  expect(radio(chi, "Nhân ái", "Chi", "Đạt")).toBeChecked();
  await waitFor(() => expect(within(chi).getByRole("button", { name: "Chi" })).toHaveFocus());
});

test("a conflict opens the student and shows the other person's values, to keep or to take", async () => {
  const theirs = SHEET({
    students: [
      STUDENT(1, "An", {
        rating: RATING(21, { ...ALL_GOOD, kindness: "needs_effort" }, { by_name: "Thầy Nam" }),
      }),
      STUDENT(2, "Bình"),
    ],
  });
  let refused = false;
  const { writes } = await openTraits({
    reply: (server) => {
      if (refused) return { status: 200, body: theirs };
      refused = true;
      server.sheet = theirs;
      return { status: 400, body: { ratings: [{ student: 1, code: "changed_meanwhile" }] } };
    },
  });
  const an = await open("An");
  fireEvent.click(radio(an, "Nhân ái", "An", "Đạt"));
  fireEvent.click(await opener("An")); // closed again when saving
  fireEvent.click(save());
  await waitFor(() => expect(an).toHaveTextContent("Đã có đánh giá mới hơn: Thầy Nam"));
  expect(an).toHaveTextContent("Nhân ái: Cần cố gắng");
  expect(await opener("An")).toHaveAttribute("aria-expanded", "true");
  expect(group(an, "Nhân ái", "An")).toHaveAttribute("aria-invalid", "true");
  await waitFor(() => expect(radio(an, "Nhân ái", "An", "Đạt")).toHaveFocus());
  expect(screen.getByRole("status")).toHaveTextContent("Lỗi 1 học sinh");

  // Still unresolved: the next save is held, and opens the student again.
  fireEvent.click(await opener("An"));
  fireEvent.click(save());
  expect(await opener("An")).toHaveAttribute("aria-expanded", "true");
  expect(writes).toHaveLength(1);

  fireEvent.click(within(an).getByRole("button", { name: "Giữ của tôi, An" }));
  fireEvent.click(save());
  await waitFor(() => expect(writes).toHaveLength(2));
  expect((await writes[1]!.json()).ratings[0]).toMatchObject({
    expected: 21,
    levels: { ...ALL_GOOD, kindness: "met" },
    qualities_comment: "",
  });
});

test("Bỏ thay đổi on a closed row leaves it closed, and the open one open", async () => {
  await openTraits();
  const chi = await open("Chi");
  fireEvent.click(radio(chi, "Nhân ái", "Chi", "Tốt"));
  const an = await open("An");
  fireEvent.click(within(chi).getByRole("button", { name: "Bỏ thay đổi, Chi" }));
  expect(await opener("Chi")).toHaveAttribute("aria-expanded", "false");
  expect(await opener("Chi")).toHaveFocus();
  expect(radio(an, "Nhân ái", "An", "Tốt")).toBeChecked();
});

test("Dùng đánh giá đang có drops what was typed", async () => {
  await openTraits({
    reply: (server) => {
      server.sheet = SHEET({
        students: [STUDENT(1, "An", { rating: RATING(21, {}, { qualities_comment: "Mới" }) })],
      });
      return { status: 400, body: { ratings: [{ student: 1, code: "changed_meanwhile" }] } };
    },
  });
  const an = await open("An");
  fireEvent.change(within(an).getByRole("textbox", { name: "Nhận xét phẩm chất" }), {
    target: { value: "Cũ" },
  });
  fireEvent.click(save());
  await waitFor(() => expect(an).toHaveTextContent("Nhận xét phẩm chất: Mới"));
  fireEvent.click(within(an).getByRole("button", { name: "Dùng đánh giá đang có, An" }));
  expect(within(an).getByRole("textbox", { name: "Nhận xét phẩm chất" })).toHaveValue("Mới");
  expect(screen.getByRole("status")).toHaveTextContent("Đã lưu");
});

test("a student no longer in the class is named on the closed row", async () => {
  await openTraits({
    reply: (server) => {
      server.sheet = SHEET({
        students: [STUDENT(3, "Chi", { rateable: false, left_on: "2026-12-01" })],
      });
      return { status: 400, body: { ratings: [{ student: 3, code: "not_in_class" }] } };
    },
  });
  const chi = await open("Chi");
  fireEvent.click(radio(chi, "Nhân ái", "Chi", "Tốt"));
  fireEvent.click(save());
  await waitFor(() =>
    expect(chi).toHaveTextContent("Học sinh không còn trong lớp trong học kỳ này."),
  );
  expect(chi).toHaveTextContent("Rời lớp ngày 01/12/2026");
  expect(within(chi).queryByRole("radio")).not.toBeInTheDocument();
  fireEvent.click(within(chi).getByRole("button", { name: "Bỏ thay đổi, Chi" }));
  expect(screen.getByRole("status")).toHaveTextContent("Đã lưu");
});

test("a refused student's name takes the focus however slowly the sheet is read", async () => {
  let refused = false;
  const sheet = SHEET();
  await renderApp("/classes/5/traits", async (r) => {
    const { pathname } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: HOMEROOM };
    if (pathname !== "/api/setup/traits/") return undefined;
    if (r.method !== "GET") {
      refused = true;
      return { status: 400, body: { ratings: [{ student: 3, code: "not_in_class" }] } };
    }
    if (!refused) return { status: 200, body: sheet };
    await new Promise((resolve) => setTimeout(resolve, 300));
    return { status: 200, body: SHEET({ students: sheet.students.slice(0, 2) }) };
  });
  const chi = await open("Chi");
  fireEvent.click(radio(chi, "Nhân ái", "Chi", "Tốt"));
  fireEvent.click(save());
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Chi" })).not.toBeInTheDocument(),
  );
  await waitFor(() => expect(document.activeElement).toHaveTextContent("Chi"));
  expect(document.activeElement).not.toBe(document.body);
});

test("a save whose answer is lost is said at once, and holds the sheet until it is read again", async () => {
  const committed = SHEET({
    students: [STUDENT(1, "An", { rating: RATING(21, { ...ALL_GOOD, patriotism: "met" }) })],
  });
  const { writes } = await openTraits({
    reply: (server) => {
      server.sheet = committed;
      return { status: 504 };
    },
  });
  const an = await open("An");
  fireEvent.click(radio(an, "Yêu nước", "An", "Đạt"));
  const release = stallReads();
  fireEvent.click(save());
  expect(await screen.findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  const discard = within(an).getByRole("button", { name: "Bỏ thay đổi, An" });
  expect(radio(an, "Yêu nước", "An", "Tốt")).toBeDisabled();
  expect(discard).toBeDisabled();
  expect(save()).toBeDisabled();

  release();
  // Read again: the committed rating is newer than the one typed against, and the old value typed
  // back is a change.
  const take = await within(an).findByRole("button", { name: /^Dùng đánh giá đang có/ });
  await waitFor(() => expect(take).toBeEnabled());
  fireEvent.click(take);
  fireEvent.click(radio(an, "Yêu nước", "An", "Tốt"));
  expect(screen.getByText("Chưa lưu 1 học sinh")).toBeInTheDocument();
  fireEvent.click(save());
  await waitFor(() => expect(writes).toHaveLength(2));
  expect((await writes[1]!.json()).ratings[0]).toMatchObject({
    expected: 21,
    levels: { patriotism: "good" },
  });
});

test("a save pressed offline does not hold the sheet for the paused read", async () => {
  await openTraits();
  const chi = await open("Chi");
  fireEvent.click(radio(chi, "Yêu nước", "Chi", "Tốt"));
  goOffline();
  fireEvent.click(save());
  expect(await screen.findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  expect(radio(chi, "Yêu nước", "Chi", "Tốt")).toBeEnabled();
  expect(save()).toBeEnabled();
});

test("a lock that lands before the save is said, and nothing stays editable", async () => {
  await openTraits({
    reply: (server) => {
      server.sheet = SHEET({ locked: true });
      return { status: 400, body: { status: ["semester_locked"] } };
    },
  });
  const chi = await open("Chi");
  fireEvent.click(radio(chi, "Nhân ái", "Chi", "Tốt"));
  fireEvent.click(save());
  expect(await screen.findByRole("alert")).toHaveTextContent("Học kỳ đã khóa nên chưa lưu được.");
  expect(screen.getByText(/^Học kỳ đã khóa\.$/)).toBeInTheDocument();
  expect(screen.queryByRole("radio")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Lưu" })).not.toBeInTheDocument();
});

test.each([
  ["a locked semester", { sheet: SHEET({ locked: true }) }, "Học kỳ đã khóa."],
  ["the principal board", { me: BOARD, sheet: SHEET({ can: [] }) }, "Bạn chỉ xem được bảng này."],
])("%s reads the ratings and comments without fields", async (_who, given, notice) => {
  await openTraits(given);
  const an = await open("An");
  expect(screen.getByText(notice)).toBeInTheDocument();
  expect(an).toHaveTextContent("Yêu nước: Tốt");
  expect(an).toHaveTextContent("Nhận xét phẩm chất: Ngoan");
  expect(an).toHaveTextContent("Nhận xét năng lực: Không có");
  const binh = await open("Bình");
  expect(binh).toHaveTextContent("Chăm chỉ: Chưa đánh giá");
  expect(screen.queryByRole("radio")).not.toBeInTheDocument();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Lưu" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Mục còn lại/ })).not.toBeInTheDocument();
});

test.each([
  [{ term: null, terms: [], students: [] }, "Năm học của lớp chưa có học kỳ nào."],
  [{ students: [] }, "Lớp chưa có học sinh nào trong học kỳ này."],
  [{ traits: [], levels: [] }, "Chưa có danh sách phẩm chất và năng lực cho năm học này."],
])("an empty sheet says why: %o", async (over, message) => {
  await openTraits({ sheet: SHEET(over) });
  expect(await screen.findByText(message)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Lưu" })).not.toBeInTheDocument();
});

test("a sheet that cannot load says so", async () => {
  await renderApp("/classes/5/traits", (r) =>
    new URL(r.url).pathname === "/api/auth/me/" ? { status: 200, body: HOMEROOM } : { status: 500 },
  );
  // The query retries before it gives up.
  expect(await screen.findByRole("alert", {}, { timeout: 10_000 })).toHaveTextContent(
    "Không tải được bảng phẩm chất và năng lực.",
  );
}, 15_000);

test.each([
  [200, 400, ["/classes/5/conduct", "/classes/5/results"]],
  [400, 200, ["/classes/5/traits", "/classes/5/results"]],
])("the teacher home links to what the homeroom class takes", async (conduct, traits, hrefs) => {
  const { calls } = await renderApp("/", (r) => {
    const { pathname } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: HOMEROOM };
    if (pathname === "/api/setup/conduct/")
      return conduct === 200
        ? { status: 200, body: { class_name: "7A", term: 2, terms: [], students: [] } }
        : { status: conduct, body: { school_class: ["not_secondary"] } };
    if (pathname === "/api/setup/traits/")
      return traits === 200 ? { status: 200, body: SHEET() } : { status: traits };
  });
  await waitFor(() =>
    expect(
      screen
        .getAllByRole("link")
        .map((a) => a.getAttribute("href"))
        .filter((h) => /(conduct|traits|results)$/.test(h ?? "")),
    ).toEqual(hrefs),
  );
  if (conduct === 200)
    expect(calls.map((r) => new URL(r.url).pathname)).not.toContain("/api/setup/traits/");
});
