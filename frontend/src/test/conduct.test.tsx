import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { ME, type Reply, renderApp } from "./render-app";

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
  capabilities: [capability("conduct.rate")],
};
const BOARD = {
  ...ME,
  capabilities: [
    capability("school.configure", "read"),
    capability("conduct.rate", "read"),
    capability("conduct.exception"),
  ],
};

const BOOK = (id: number, term: number, term_name: string) => ({
  id,
  school_year: 1,
  term,
  term_name,
  school_class: 5,
  class_name: "7A",
});
const BOOKS = [BOOK(3, 2, "HK II"), BOOK(1, 1, "HK I"), BOOK(2, 1, "HK I")];

const RATING = (id: number, level: string, comment = "", rated_by_name = "Cô Lan") => ({
  id,
  level,
  comment,
  rated_by_name,
  rated_at: "2026-12-20T03:00:00Z",
});
const STUDENT = (id: number, name: string, over: Record<string, unknown> = {}) => ({
  id,
  name,
  left_on: null,
  rateable: true,
  rating: null,
  first_semester: null,
  year: null,
  ...over,
});
const SHEET = (over: Record<string, unknown> = {}) => ({
  locked: false,
  can_rate: true,
  can_except: false,
  last_term: false,
  students: [STUDENT(1, "An", { rating: RATING(11, "good", "Chăm") }), STUDENT(2, "Bình")],
  ...over,
});

const YEAR = (level: string | null, over: Record<string, unknown> = {}) => ({
  level,
  state: level ? "final" : "missing",
  reason: null,
  exception: null,
  ...over,
});
const FIRST = (level: string | null, over: Record<string, unknown> = {}) => ({
  id: level ? 40 : null,
  level,
  carried: false,
  can_carry: false,
  ...over,
});

type Sheet = ReturnType<typeof SHEET>;

/** `/classes/5/conduct` for `me`. The sheet is `server.sheet`; a write is kept and answered by
 * `reply`, and a 200 to a PUT moves the sheet to its body. A teacher may not read the setup
 * lists, as the API answers them. */
async function openConduct({
  me = HOMEROOM,
  sheet = SHEET(),
  books = BOOKS,
  path = "/classes/5/conduct",
  reply = () => ({ status: 200, body: SHEET() }),
}: {
  me?: typeof HOMEROOM | typeof BOARD;
  sheet?: Sheet;
  books?: typeof BOOKS;
  path?: string;
  reply?: (server: { sheet: Sheet }) => Reply | Promise<Reply>;
} = {}) {
  const writes: Request[] = [];
  const server = { sheet };
  const app = await renderApp(path, async (r) => {
    const { pathname } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: me };
    if (pathname === "/api/setup/gradebooks/") return { status: 200, body: books };
    if (pathname === "/api/setup/terms/" || pathname === "/api/setup/classes/") {
      if (me !== BOARD) return { status: 403 };
      return {
        status: 200,
        body: pathname.endsWith("terms/")
          ? [
              {
                id: 1,
                school_year: 1,
                name: "HK I",
                starts_on: "2000-01-01",
                ends_on: "2000-06-30",
              },
              {
                id: 2,
                school_year: 1,
                name: "HK II",
                starts_on: "2000-07-01",
                ends_on: "2099-12-31",
              },
              {
                id: 9,
                school_year: 9,
                name: "Năm khác",
                starts_on: "2000-01-01",
                ends_on: "2099-12-31",
              },
            ]
          : [{ id: 5, school_year: 1, grade: 1, name: "7A", room: null }],
      };
    }
    if (pathname.startsWith("/api/setup/conduct/")) {
      if (r.method === "GET") return { status: 200, body: server.sheet };
      writes.push(r.clone());
      const answer = await reply(server);
      if (r.method === "PUT" && answer.status === 200) server.sheet = answer.body as Sheet;
      return answer;
    }
  });
  return { ...app, writes, server };
}

const row = async (name: string) =>
  (await screen.findByRole("heading", { level: 2, name })).closest("li") as HTMLElement;
const radio = (row: HTMLElement, name: string) =>
  within(row).getByRole("radio", { name }) as HTMLInputElement;
const save = () => screen.getByRole("button", { name: "Lưu" });
const sheetsAsked = (calls: Request[]) =>
  calls
    .map((r) => new URL(r.url))
    .filter((url) => url.pathname === "/api/setup/conduct/")
    .map((url) => url.searchParams.get("term"));

test("a homeroom teacher opens the latest term, from the class's gradebooks", async () => {
  const { calls } = await openConduct();
  const an = await row("An");
  expect(screen.getByRole("heading", { name: "Rèn luyện lớp 7A" })).toBeInTheDocument();
  const picker = screen.getByRole("combobox", { name: "Học kỳ" });
  expect(picker).toHaveDisplayValue("HK II");
  expect(
    within(picker)
      .getAllByRole("option")
      .map((o) => o.textContent),
  ).toEqual(["HK I", "HK II"]);
  expect(sheetsAsked(calls)).toEqual(["2"]);
  expect(calls.map((r) => new URL(r.url).pathname)).not.toContain("/api/setup/terms/");
  const group = within(an).getByRole("radiogroup", { name: "Rèn luyện, An" });
  expect(
    within(group)
      .getAllByRole("radio")
      .map((r) => r.parentElement?.textContent),
  ).toEqual(["Tốt", "Khá", "Đạt", "Chưa đạt"]);
  expect(radio(an, "Tốt")).toBeChecked();
  expect(within(an).getByRole("textbox", { name: "Nhận xét, An" })).toHaveValue("Chăm");
  expect(save()).toBeDisabled();
});

test("the board reads the term the link names, of the class's year only", async () => {
  const { calls } = await openConduct({
    me: BOARD,
    sheet: SHEET({ can_rate: false, can_except: true }),
    path: "/classes/5/conduct?term=1",
  });
  const an = await row("An");
  expect(sheetsAsked(calls)).toEqual(["1"]);
  const picker = screen.getByRole("combobox", { name: "Học kỳ" });
  expect(within(picker).getAllByRole("option")).toHaveLength(2);
  expect(within(an).queryByRole("radio")).not.toBeInTheDocument();
  expect(an).toHaveTextContent("Tốt");
  expect(an).toHaveTextContent("Chăm");
  expect(await row("Bình")).toHaveTextContent("Chưa xếp loại");
  expect(screen.queryByRole("button", { name: "Lưu" })).not.toBeInTheDocument();
  expect(screen.getByText("Bạn chỉ xem được bảng này.")).toBeInTheDocument();
});

test("a class without a gradebook says why no term can be picked", async () => {
  const { calls } = await openConduct({ books: [] });
  expect(await screen.findByText(/Lớp chưa mở sổ điểm nào/)).toBeInTheDocument();
  expect(sheetsAsked(calls)).toEqual([]);
});

test("Lưu sends only the changed rows, with the rating each was typed against", async () => {
  const { writes } = await openConduct({
    reply: () => ({
      status: 200,
      body: SHEET({
        students: [
          STUDENT(1, "An", { rating: RATING(11, "good", "Chăm") }),
          STUDENT(2, "Bình", { rating: RATING(12, "fair", "Tiến bộ") }),
        ],
      }),
    }),
  });
  const binh = await row("Bình");
  fireEvent.click(radio(binh, "Khá"));
  fireEvent.change(within(binh).getByRole("textbox"), { target: { value: "Tiến bộ" } });
  expect(screen.getByRole("status")).toHaveTextContent("Chưa lưu 1 học sinh");
  fireEvent.click(save());
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Đã lưu"));
  expect(writes[0]?.method).toBe("PUT");
  expect(await writes[0]?.json()).toEqual({
    term: 2,
    school_class: 5,
    ratings: [{ student: 2, level: "fair", comment: "Tiến bộ", expected: null }],
  });
  expect(radio(binh, "Khá")).toBeChecked();
});

test("a comment without a level is not sent: the row is marked and focused", async () => {
  const { writes } = await openConduct();
  const binh = await row("Bình");
  fireEvent.change(within(binh).getByRole("textbox"), { target: { value: "Ngoan" } });
  fireEvent.click(save());
  expect(within(binh).getByRole("radiogroup")).toHaveAttribute("aria-invalid", "true");
  expect(binh).toHaveTextContent("Chọn mức trước khi lưu.");
  await waitFor(() => expect(radio(binh, "Tốt")).toHaveFocus());
  expect(writes).toHaveLength(0);
});

test("a conflict shows the other person's level, to keep or to take", async () => {
  const theirs = SHEET({
    students: [
      STUDENT(1, "An", { rating: RATING(21, "pass", "Đi muộn", "Thầy Nam") }),
      STUDENT(2, "Bình", { rating: RATING(22, "fail", "", "Thầy Nam") }),
    ],
  });
  let refused = false;
  const { writes } = await openConduct({
    reply: (server) => {
      if (refused) return { status: 200, body: theirs };
      refused = true;
      server.sheet = theirs;
      return {
        status: 400,
        body: {
          ratings: [
            { student: 1, code: "conflict" },
            { student: 2, code: "conflict" },
          ],
        },
      };
    },
  });
  const an = await row("An");
  const binh = await row("Bình");
  fireEvent.click(radio(an, "Khá"));
  fireEvent.click(radio(binh, "Đạt"));
  fireEvent.click(save());
  await waitFor(() => expect(an).toHaveTextContent("Thầy Nam"));
  expect(an).toHaveTextContent(/Người khác vừa lưu: Đạt · Thầy Nam/);
  expect(an).toHaveTextContent("Đi muộn");
  expect(binh).toHaveTextContent(/Người khác vừa lưu: Chưa đạt/);
  expect(radio(an, "Khá")).toBeChecked(); // what was typed stays
  await waitFor(() => expect(radio(an, "Khá")).toHaveFocus());
  fireEvent.click(within(an).getByRole("button", { name: "Giữ của tôi, An" }));
  fireEvent.click(within(binh).getByRole("button", { name: "Dùng mức đang có, Bình" }));
  expect(radio(binh, "Chưa đạt")).toBeChecked();
  fireEvent.click(save());
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(await writes[1]?.json()).toMatchObject({
    ratings: [{ student: 1, level: "fair", comment: "Đi muộn", expected: 21 }],
  });
});

test("a student who left is read only, with the day", async () => {
  await openConduct({
    sheet: SHEET({
      students: [
        STUDENT(1, "An", { rateable: false, left_on: "2026-11-05" }),
        STUDENT(2, "Bình", { rateable: false }),
      ],
    }),
  });
  const an = await row("An");
  expect(an).toHaveTextContent("Rời lớp ngày 05/11/2026");
  expect(within(an).queryByRole("radio")).not.toBeInTheDocument();
  expect(await row("Bình")).toHaveTextContent("Chưa xếp loại được ở lớp này");
});

test("a locked semester is read only and says so", async () => {
  await openConduct({ sheet: SHEET({ locked: true }) });
  const an = await row("An");
  expect(screen.getByText("Học kỳ đã khóa.")).toBeInTheDocument();
  expect(within(an).queryByRole("radio")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Lưu" })).not.toBeInTheDocument();
});

test("a lock that refuses a save stays readable once the sheet turns read only", async () => {
  await openConduct({
    reply: (server) => {
      server.sheet = SHEET({ locked: true });
      return { status: 400, body: { status: ["semester_locked"] } };
    },
  });
  const binh = await row("Bình");
  fireEvent.click(radio(binh, "Khá"));
  fireEvent.click(save());
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Lưu" })).not.toBeInTheDocument(),
  );
  expect(screen.getByRole("alert")).toHaveTextContent("Học kỳ đã khóa nên chưa lưu được");
  expect(localStorage.length).toBe(1); // the draft keeps what was typed
});

test.each([
  [400, { constraint: ["conductrating_rules"] }, /quy định của hệ thống/],
  [403, { detail: "You do not have permission to perform this action." }, /không còn quyền/],
  [500, undefined, /Không kết nối được máy chủ/],
])("a save refused with %i %j says it in words and keeps the row", async (status, body, words) => {
  await openConduct({ reply: () => ({ status, body }) });
  const binh = await row("Bình");
  fireEvent.click(radio(binh, "Khá"));
  fireEvent.click(save());
  expect(await screen.findByRole("alert")).toHaveTextContent(words);
  expect(radio(binh, "Khá")).toBeChecked();
});

test("semester 2 shows semester 1 and the year as the server says them", async () => {
  await openConduct({
    sheet: SHEET({
      last_term: true,
      students: [
        STUDENT(1, "An", { first_semester: FIRST("pass"), year: YEAR("fair") }),
        STUDENT(2, "Bình", {
          first_semester: FIRST(null),
          year: YEAR(null, { reason: "no_first" }),
        }),
        STUDENT(3, "Chi", {
          first_semester: FIRST("fail"),
          year: YEAR("fair", {
            exception: {
              level: "fair",
              reason: "Hoàn thành rèn luyện hè",
              by_name: "Thầy Hiệu",
              at: "2027-08-01T03:00:00Z",
            },
          }),
        }),
      ],
    }),
  });
  const an = await row("An");
  expect(an).toHaveTextContent("Học kỳ I: Đạt");
  expect(an).toHaveTextContent("Cả năm: Khá");
  expect(await row("Bình")).toHaveTextContent("Học kỳ I: Chưa xếp loại");
  expect(await row("Bình")).toHaveTextContent("Cả năm: chưa có (thiếu học kỳ I)");
  const chi = await row("Chi");
  expect(chi).toHaveTextContent("sau rèn luyện hè");
  expect(chi).toHaveTextContent("Hoàn thành rèn luyện hè");
  expect(chi).toHaveTextContent("Thầy Hiệu");
});

test("an arriving student's semester 1 is picked as the previous School's", async () => {
  const { writes } = await openConduct({
    sheet: SHEET({
      last_term: true,
      students: [
        STUDENT(1, "An", {
          first_semester: FIRST(null, { can_carry: true }),
          year: YEAR(null, { reason: "no_first" }),
        }),
      ],
    }),
  });
  const an = await row("An");
  fireEvent.change(within(an).getByRole("combobox", { name: "Trường cũ, học kỳ I của An" }), {
    target: { value: "good" },
  });
  fireEvent.click(save());
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(await writes[0]?.json()).toEqual({
    term: 2,
    school_class: 5,
    ratings: [{ student: 1, level: "good", comment: "", expected: null, carried_term: 1 }],
  });
});

const FAILED_YEAR = () =>
  SHEET({
    locked: true,
    can_rate: false,
    can_except: true,
    last_term: true,
    students: [
      STUDENT(1, "An", {
        rating: RATING(11, "fail"),
        first_semester: FIRST("pass"),
        year: YEAR("fail"),
      }),
      STUDENT(2, "Bình", { first_semester: FIRST("good"), year: YEAR("good") }),
    ],
  });
const ASK = "Xếp loại lại sau rèn luyện hè, An";

test("the board re-rates a Chưa đạt year with a level and a reason", async () => {
  const { writes } = await openConduct({
    me: BOARD,
    sheet: FAILED_YEAR(),
    reply: () => ({
      status: 201,
      body: { level: "pass", reason: "r", by_name: "Thầy Hiệu", at: "2027-08-01T03:00:00Z" },
    }),
  });
  await row("An");
  expect(
    screen.queryByRole("button", { name: "Xếp loại lại sau rèn luyện hè, Bình" }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: ASK }));
  const dialog = await screen.findByRole("dialog", { name: "Xếp loại lại sau rèn luyện hè" });
  const confirm = within(dialog).getByRole("button", { name: "Lưu xếp loại" });
  fireEvent.click(confirm);
  const level = within(dialog).getByRole("combobox", { name: "Mức xếp loại cả năm" });
  expect(level).toHaveAttribute("aria-invalid", "true");
  expect(level).toHaveFocus();
  fireEvent.change(level, { target: { value: "pass" } });
  fireEvent.click(confirm);
  const reason = within(dialog).getByRole("textbox", { name: "Lý do" });
  expect(reason).toHaveFocus();
  expect(dialog).toHaveTextContent("Cần ghi lý do.");
  expect(writes).toHaveLength(0);
  fireEvent.change(reason, { target: { value: " Đã rèn luyện hè " } });
  fireEvent.click(confirm);
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(writes[0]?.method).toBe("POST");
  expect(await writes[0]?.json()).toEqual({
    school_class: 5,
    student: 1,
    level: "pass",
    reason: "Đã rèn luyện hè",
  });
  await waitFor(() => expect(screen.getByRole("button", { name: ASK })).toHaveFocus());
});

test("a refused exception stays readable after the refetch; Hủy and Esc wait", async () => {
  let finish!: () => void;
  const held = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const { calls } = await openConduct({
    me: BOARD,
    sheet: FAILED_YEAR(),
    reply: async (server) => {
      await held;
      // Someone re-rated semester 2: the year no longer fails, so the action goes.
      server.sheet = SHEET({ locked: true, can_rate: false, can_except: true, last_term: true });
      return { status: 400, body: { student: ["year_not_failed"] } };
    },
  });
  await row("An");
  fireEvent.click(screen.getByRole("button", { name: ASK }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByRole("combobox"), { target: { value: "pass" } });
  fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "r" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Lưu xếp loại" }));
  await waitFor(() => expect(within(dialog).getByRole("button", { name: "Hủy" })).toBeDisabled());
  expect(within(dialog).queryByRole("button", { name: "Close" })).not.toBeInTheDocument();
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  finish();
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: ASK, hidden: true })).not.toBeInTheDocument(),
  );
  expect(sheetsAsked(calls)).toHaveLength(2);
  expect(within(dialog).getByRole("alert")).toHaveTextContent("không còn là Chưa đạt");
});

test("leaving or changing the term with unsaved ratings asks first", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const { history, calls } = await openConduct();
  fireEvent.click(radio(await row("Bình"), "Khá"));
  fireEvent.change(screen.getByRole("combobox", { name: "Học kỳ" }), { target: { value: "1" } });
  await waitFor(() => expect(confirm).toHaveBeenCalled());
  expect(String(confirm.mock.calls[0]?.[0])).toContain("Còn 1 học sinh chưa lưu");
  history.push("/");
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
  expect(radio(await row("Bình"), "Khá")).toBeChecked();
  expect(sheetsAsked(calls)).toEqual(["2"]);
});

test("ratings left behind are offered back, and saved only when asked", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const first = await openConduct();
  fireEvent.click(radio(await row("Bình"), "Khá"));
  first.history.push("/notices");
  await waitFor(() => expect(screen.queryByText("Bình")).not.toBeInTheDocument());
  first.history.push("/classes/5/conduct");
  const draft = await screen.findByRole("region", { name: "Bản nháp chưa lưu" });
  expect(radio(await row("Bình"), "Khá")).not.toBeChecked();
  fireEvent.click(within(draft).getByRole("button", { name: "Khôi phục" }));
  expect(radio(await row("Bình"), "Khá")).toBeChecked();
  expect(first.writes).toHaveLength(0);
});

test("a draft cannot be restored while a save is in flight", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  let finish!: (reply: Reply) => void;
  const held = new Promise<Reply>((resolve) => {
    finish = resolve;
  });
  const { history } = await openConduct({ reply: () => held });
  fireEvent.click(radio(await row("Bình"), "Khá"));
  history.push("/notices");
  await waitFor(() => expect(screen.queryByText("Bình")).not.toBeInTheDocument());
  history.push("/classes/5/conduct");
  const draft = await screen.findByRole("region", { name: "Bản nháp chưa lưu" });
  fireEvent.click(radio(await row("An"), "Đạt"));
  fireEvent.click(save());
  await waitFor(() =>
    expect(within(draft).getByRole("button", { name: "Khôi phục" })).toBeDisabled(),
  );
  expect(within(draft).getByRole("button", { name: "Bỏ" })).toBeDisabled();
  finish({ status: 200, body: SHEET() });
});

test("an unlocked semester drops the old lock refusal", async () => {
  const { queryClient, server } = await openConduct({
    reply: (server) => {
      server.sheet = SHEET({ locked: true });
      return { status: 400, body: { status: ["semester_locked"] } };
    },
  });
  fireEvent.click(radio(await row("Bình"), "Khá"));
  fireEvent.click(save());
  expect(await screen.findByRole("alert")).toHaveTextContent("Học kỳ đã khóa nên chưa lưu được");
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Lưu" })).not.toBeInTheDocument(),
  );
  server.sheet = SHEET();
  await queryClient.invalidateQueries();
  await screen.findByRole("button", { name: "Lưu" });
  await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
});

test.each([
  [[{}, { comment: ["Ensure this field has no more than 500 characters."] }]],
  [{ non_field_errors: ["Expected a list of items."] }],
  [["duplicate"]],
])("a refusal of the body itself, %j, is said on the form", async (ratings) => {
  await openConduct({ reply: () => ({ status: 400, body: { ratings } }) });
  fireEvent.click(radio(await row("Bình"), "Khá"));
  fireEvent.click(save());
  expect(await screen.findByRole("alert")).toHaveTextContent("Không lưu được");
});

test("a row refused for a student who moved class says why, though the other class rated them", async () => {
  await openConduct({
    reply: (server) => {
      server.sheet = SHEET({
        students: [STUDENT(1, "An", { rateable: false }), STUDENT(2, "Bình")],
      });
      return { status: 400, body: { ratings: [{ student: 1, code: "not_in_class" }] } };
    },
  });
  const an = await row("An");
  fireEvent.click(radio(an, "Khá"));
  fireEvent.click(save());
  // once the refetch has turned the row read only
  await waitFor(() => expect(within(an).queryByRole("radio")).not.toBeInTheDocument());
  expect(an).toHaveTextContent("Học sinh không còn trong lớp");
});

test("a year an exception already changed offers the action again, to correct it", async () => {
  const exception = {
    level: "fair",
    reason: "r",
    by_name: "Thầy Hiệu",
    at: "2027-08-01T03:00:00Z",
  };
  await openConduct({
    me: BOARD,
    sheet: SHEET({
      locked: true,
      can_rate: false,
      can_except: true,
      last_term: true,
      students: [
        STUDENT(1, "An", { first_semester: FIRST("pass"), year: YEAR("fair", { exception }) }),
      ],
    }),
  });
  await row("An");
  expect(screen.getByRole("button", { name: ASK })).toBeInTheDocument();
});

test("the teacher home leads to the homeroom class's conduct", async () => {
  await openConduct({ path: "/" });
  expect(await screen.findByRole("link", { name: "Rèn luyện lớp chủ nhiệm" })).toHaveAttribute(
    "href",
    "/classes/5/conduct",
  );
});
