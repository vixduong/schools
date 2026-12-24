import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { conductDraftKey, readDraft } from "@/lib/drafts";
import { ME, type Reply, renderApp, stallReads } from "./render-app";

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
  class_name: "7A",
  term: 2 as number | null,
  terms: [
    { id: 1, name: "HK I" },
    { id: 2, name: "HK II" },
  ],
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

/** `/classes/5/conduct` for `me`. The sheet is `server.sheet`, of the term asked for; a write is
 * kept and answered by `reply`, and a 200 to a PUT moves the sheet to its body. The other setup
 * lists answer 404: the screen needs none of them. */
async function openConduct({
  me = HOMEROOM,
  sheet = SHEET(),
  path = "/classes/5/conduct",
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
    if (pathname.startsWith("/api/setup/conduct/")) {
      if (r.method === "GET") {
        const term = Number(searchParams.get("term")) || server.sheet.term;
        return { status: 200, body: { ...server.sheet, term } };
      }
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

test("a homeroom teacher opens the current term, named by the sheet itself", async () => {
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
  expect(sheetsAsked(calls)).toEqual([null]); // no term asked for: the server's choice
  for (const list of ["gradebooks", "terms", "classes"])
    expect(calls.map((r) => new URL(r.url).pathname)).not.toContain(`/api/setup/${list}/`);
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

test("the board reads the term the link names", async () => {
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

test("a year without terms says so", async () => {
  await openConduct({ sheet: SHEET({ term: null, terms: [], students: [] }) });
  expect(await screen.findByText("Năm học của lớp chưa có học kỳ nào.")).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Rèn luyện lớp 7A" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Lưu" })).not.toBeInTheDocument();
});

test("a refetch without a term keeps the term opened on, though a newer one has started", async () => {
  const { calls, queryClient, server } = await openConduct({ sheet: SHEET({ term: 1 }) });
  await row("An");
  server.sheet = SHEET({ term: 2 });
  await queryClient.invalidateQueries();
  await waitFor(() => expect(sheetsAsked(calls)).toEqual([null, "1"]));
  expect(screen.getByRole("combobox", { name: "Học kỳ" })).toHaveDisplayValue("HK I");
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
  expect(an).toHaveTextContent(/Đã có xếp loại mới hơn: Đạt · Thầy Nam/);
  expect(an).toHaveTextContent("Đi muộn");
  expect(binh).toHaveTextContent(/Đã có xếp loại mới hơn: Chưa đạt/);
  expect(radio(an, "Khá")).toBeChecked(); // what was typed stays
  await waitFor(() => expect(radio(an, "Khá")).toHaveFocus());
  fireEvent.click(within(an).getByRole("button", { name: "Giữ của tôi, An" }));
  expect(within(an).getByRole("heading")).toHaveFocus();
  fireEvent.click(within(binh).getByRole("button", { name: "Dùng mức đang có, Bình" }));
  expect(within(binh).getByRole("heading")).toHaveFocus();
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
  expect(screen.queryByText(/bản nháp trên máy này/)).not.toBeInTheDocument();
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
  expect(screen.getAllByText(/bản nháp trên máy này/)).toHaveLength(1);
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

test("a failed exception is said before the sheet is read again", async () => {
  await openConduct({ me: BOARD, sheet: FAILED_YEAR(), reply: () => ({ status: 500 }) });
  await row("An");
  fireEvent.click(screen.getByRole("button", { name: ASK }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByRole("combobox"), { target: { value: "pass" } });
  fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "r" } });
  stallReads();
  fireEvent.click(within(dialog).getByRole("button", { name: "Lưu xếp loại" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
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
  expect(sheetsAsked(calls)).toEqual([null]);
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
  await waitFor(() =>
    expect(within(an).getByRole("button", { name: "Bỏ thay đổi, An" })).toHaveFocus(),
  );
  expect(within(an).queryByRole("button", { name: /Giữ của tôi/ })).not.toBeInTheDocument();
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

test("the teacher home has no conduct link for a class that takes none", async () => {
  const { calls } = await renderApp("/", (r) => {
    const { pathname } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: HOMEROOM };
    if (pathname === "/api/setup/conduct/")
      return { status: 400, body: { school_class: ["not_secondary"] } };
  });
  await screen.findByRole("link", { name: "Chuyên cần lớp chủ nhiệm" });
  await waitFor(() => expect(sheetsAsked(calls)).toHaveLength(1));
  expect(screen.queryByRole("link", { name: "Rèn luyện lớp chủ nhiệm" })).not.toBeInTheDocument();
});

test("the teacher home leads to the homeroom class's conduct", async () => {
  await openConduct({ path: "/" });
  expect(await screen.findByRole("link", { name: "Rèn luyện lớp chủ nhiệm" })).toHaveAttribute(
    "href",
    "/classes/5/conduct",
  );
});

// --- the draft, stale rows and focus ----------------------------------------------------------

const KEY = conductDraftKey(ME.account.id, 5, 2);
const draftOf = (edits: Record<string, { text: string; expected: number | null }>) =>
  JSON.stringify({ at: Date.now(), edits });
const BINH_DRAFT = () => draftOf({ "2:level": { text: "fair", expected: null } });
const DRAFT = { name: "Bản nháp chưa lưu" };
const newer = () =>
  SHEET({
    students: [
      STUDENT(1, "An", { rating: RATING(21, "pass", "", "Thầy Nam") }),
      STUDENT(2, "Bình"),
    ],
  });

test("a restored comment older than the current rating is not sent under a newer pick", async () => {
  localStorage.setItem(KEY, draftOf({ "1:comment": { text: "Ghi chép cũ", expected: 5 } }));
  const { writes } = await openConduct();
  const an = await row("An");
  fireEvent.click(radio(an, "Khá")); // typed against the current rating
  fireEvent.click(screen.getByRole("button", { name: "Khôi phục" }));
  expect(an).toHaveTextContent("Đã có xếp loại mới hơn: Tốt");
  fireEvent.click(save());
  await waitFor(() => expect(radio(an, "Khá")).toHaveFocus());
  expect(writes).toHaveLength(0);
});

test("typing again after a refetch keeps the rating first typed against", async () => {
  const { server, queryClient } = await openConduct();
  const an = await row("An");
  fireEvent.click(radio(an, "Khá"));
  server.sheet = newer();
  await queryClient.invalidateQueries();
  await waitFor(() => expect(an).toHaveTextContent("Đã có xếp loại mới hơn"));
  fireEvent.click(radio(an, "Chưa đạt"));
  expect(an).toHaveTextContent("Đã có xếp loại mới hơn");
  expect(readDraft(KEY)?.["1:level"]).toEqual({ text: "fail", expected: 11 });
});

test("a refused student no longer listed is named on the form, and their typing dropped", async () => {
  const { writes } = await openConduct({
    reply: (server) => {
      server.sheet = SHEET({ students: [STUDENT(1, "An")] });
      return { status: 400, body: { ratings: [{ student: 2, code: "not_in_class" }] } };
    },
  });
  fireEvent.click(radio(await row("Bình"), "Khá"));
  fireEvent.click(save());
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Không còn trong lớp nên chưa lưu được: Bình.");
  await waitFor(() => expect(alert.parentElement).toHaveFocus());
  expect(save()).toBeDisabled();
  expect(screen.getByRole("status")).toHaveTextContent("Chưa lưu");
  expect(localStorage.getItem(KEY)).toBeNull();
  fireEvent.submit(save().closest("form") as HTMLFormElement);
  expect(writes).toHaveLength(1);
});

test("a student gone on a refetch is not sent; the rest still are", async () => {
  const { writes, server, queryClient } = await openConduct();
  fireEvent.click(radio(await row("An"), "Khá"));
  fireEvent.click(radio(await row("Bình"), "Khá"));
  server.sheet = SHEET({ students: [STUDENT(1, "An", { rating: RATING(11, "good", "Chăm") })] });
  await queryClient.invalidateQueries();
  expect(await screen.findByRole("alert")).toHaveTextContent("Bình");
  fireEvent.click(save());
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(await writes[0]?.json()).toMatchObject({ ratings: [{ student: 1 }] });
});

test("typing for a student who can no longer be rated offers only to drop it", async () => {
  const { writes, server, queryClient } = await openConduct();
  const an = await row("An");
  fireEvent.click(radio(an, "Khá"));
  server.sheet = SHEET({ students: [STUDENT(1, "An", { rateable: false }), STUDENT(2, "Bình")] });
  await queryClient.invalidateQueries();
  await waitFor(() => expect(an).toHaveTextContent("Học sinh không còn trong lớp"));
  expect(within(an).queryByRole("button", { name: /Giữ của tôi/ })).not.toBeInTheDocument();
  expect(within(an).queryByRole("button", { name: /Dùng mức/ })).not.toBeInTheDocument();
  const drop = within(an).getByRole("button", { name: "Bỏ thay đổi, An" });
  fireEvent.click(save());
  await waitFor(() => expect(drop).toHaveFocus());
  expect(writes).toHaveLength(0);
  fireEvent.click(drop);
  expect(within(an).getByRole("heading")).toHaveFocus();
  expect(an).not.toHaveTextContent("không còn trong lớp");
});

/** A save whose reply waits for `finish`. */
function heldReply() {
  let finish!: (reply: Reply) => void;
  const held = new Promise<Reply>((resolve) => {
    finish = resolve;
  });
  return { reply: () => held, finish };
}
const BINH_SAVED = () => ({
  status: 200,
  body: SHEET({ students: [STUDENT(1, "An"), STUDENT(2, "Bình", { rating: RATING(12, "fair") })] }),
});

test.each([
  ["the page was left", "/notices"],
  ["the term was switched", "/classes/5/conduct?term=1"],
])("a save confirmed after %s takes its rows out of the draft", async (_name, to) => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const { reply, finish } = heldReply();
  const { history } = await openConduct({ reply });
  const binh = await row("Bình");
  fireEvent.click(radio(binh, "Khá"));
  fireEvent.click(save());
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Đang lưu"));
  history.push(to);
  await waitFor(() => expect(binh).not.toBeInTheDocument());
  expect(readDraft(KEY)).not.toBeNull();
  finish(BINH_SAVED());
  await waitFor(() => expect(localStorage.getItem(KEY)).toBeNull());
});

test.each([
  ["offered", false],
  ["restored", true],
])("a save confirmed after coming back drops what was %s", async (_name, restore) => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const { reply, finish } = heldReply();
  const { history } = await openConduct({ reply });
  fireEvent.click(radio(await row("Bình"), "Khá"));
  fireEvent.click(save());
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Đang lưu"));
  history.push("/notices");
  await waitFor(() => expect(screen.queryByText("Bình")).not.toBeInTheDocument());
  history.push("/classes/5/conduct");
  const draft = await screen.findByRole("region", DRAFT);
  if (restore) fireEvent.click(within(draft).getByRole("button", { name: "Khôi phục" }));
  finish(BINH_SAVED());
  await waitFor(() => expect(screen.queryByRole("region", DRAFT)).not.toBeInTheDocument());
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Đã lưu"));
  fireEvent.click(radio(await row("An"), "Đạt"));
  expect(Object.keys(readDraft(KEY) ?? {})).toEqual(["1:level"]);
});

test("Khôi phục goes to the first restored row, Bỏ to the list", async () => {
  localStorage.setItem(KEY, BINH_DRAFT());
  await openConduct();
  const binh = await row("Bình");
  fireEvent.click(screen.getByRole("button", { name: "Khôi phục" }));
  expect(within(binh).getByRole("heading")).toHaveFocus();
});

test("Bỏ moves to the list of students", async () => {
  localStorage.setItem(KEY, BINH_DRAFT());
  await openConduct();
  await row("Bình");
  fireEvent.click(screen.getByRole("button", { name: "Bỏ" }));
  expect(screen.getByRole("list", { name: "Học sinh" })).toHaveFocus();
});

test("a lock found by a refetch says the draft is kept", async () => {
  const { server, queryClient } = await openConduct();
  fireEvent.click(radio(await row("Bình"), "Khá"));
  server.sheet = SHEET({ locked: true });
  await queryClient.invalidateQueries();
  expect(
    await screen.findByText(/Những gì chưa lưu còn trong bản nháp trên máy này\./),
  ).toBeInTheDocument();
});

test("a draft is offered again after an unlock, and kept on the next edit", async () => {
  localStorage.setItem(KEY, BINH_DRAFT());
  const { server, queryClient } = await openConduct({ sheet: SHEET({ locked: true }) });
  await row("An");
  expect(screen.queryByRole("region", DRAFT)).not.toBeInTheDocument();
  server.sheet = SHEET();
  await queryClient.invalidateQueries();
  await screen.findByRole("region", DRAFT);
  fireEvent.click(radio(await row("An"), "Đạt"));
  expect(Object.keys(readDraft(KEY) ?? {}).sort()).toEqual(["1:level", "2:level"]);
});

test("a semester 2 draft is not offered in semester 1", async () => {
  const stored = BINH_DRAFT();
  localStorage.setItem(KEY, stored);
  await openConduct({ path: "/classes/5/conduct?term=1" });
  await row("An");
  expect(screen.queryByRole("region", DRAFT)).not.toBeInTheDocument();
  expect(localStorage.getItem(KEY)).toBe(stored);
});

test("a comment of only spaces is no change, and asks for no level", async () => {
  await openConduct();
  const binh = await row("Bình");
  fireEvent.change(within(binh).getByRole("textbox"), { target: { value: "   " } });
  expect(screen.getByRole("status")).toHaveTextContent("Đã lưu");
  expect(save()).toBeDisabled();
  expect(localStorage.getItem(KEY)).toBeNull();
});

test("a rating refused for the right says the words both rating pages share", async () => {
  await openConduct({
    reply: () => ({
      status: 403,
      body: { detail: "You do not have permission to perform this action." },
    }),
  });
  fireEvent.click(radio(await row("Bình"), "Khá"));
  fireEvent.click(save());
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Bạn không còn quyền với bảng này. Tải lại trang để xem.",
  );
});

/** A draft of `parts`, each something typed, under the key `suffix` of this member. */
const storeDraft = (suffix: string, ...parts: string[]) =>
  localStorage.setItem(
    `gradebook-draft:${location.host}:${ME.account.id}:${suffix}`,
    JSON.stringify({
      at: Date.now(),
      edits: Object.fromEntries(parts.map((part) => [part, { text: "good", expected: null }])),
    }),
  );

test.each([
  // "2 học sinh" alone would read as if signing out removed the students.
  [[], "Còn đánh giá của 2 học sinh chưa lưu"],
  [["7"], "Còn 1 ô và đánh giá của 2 học sinh chưa lưu"],
  [["7", "comments-7"], "Còn 1 ô, 1 nhận xét và đánh giá của 2 học sinh chưa lưu"],
])("signing out counts conduct and trait drafts by student, with %j", async (books, words) => {
  storeDraft("conduct-5-2", "2:level", "2:comment");
  storeDraft("traits-5-2-mid_term", "2:kindness", "3:kindness");
  storeDraft("traits-5-2-end_term", "3:language");
  for (const book of books) storeDraft(book, "2:1");
  const confirm = vi.fn((_message: string) => false);
  vi.stubGlobal("confirm", confirm);
  await openConduct();
  fireEvent.click(await screen.findByRole("button", { name: "Đăng xuất" }));
  expect(String(confirm.mock.calls[0]?.[0])).toContain(words);
});

test.each([
  ["a teacher", HOMEROOM, { can_except: false, can_rate: false, locked: true }],
  ["an open semester", BOARD, { can_except: true, can_rate: false, locked: false }],
])("there is no exception button for %s", async (_name, me, over) => {
  await openConduct({ me, sheet: { ...FAILED_YEAR(), ...over } });
  await row("An");
  expect(screen.queryByRole("button", { name: ASK })).not.toBeInTheDocument();
});

test.each([
  [{ constraint: ["conductexception_after_failed_year"] }, /quy định của hệ thống/],
  [{}, /Không lưu được/],
])("a refused exception, %j, promises nothing about typed text", async (body, words) => {
  await openConduct({ me: BOARD, sheet: FAILED_YEAR(), reply: () => ({ status: 400, body }) });
  await row("An");
  fireEvent.click(screen.getByRole("button", { name: ASK }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByRole("combobox"), { target: { value: "pass" } });
  fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "r" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Lưu xếp loại" }));
  const alert = await within(dialog).findByRole("alert");
  expect(alert).toHaveTextContent(words);
  expect(alert).not.toHaveTextContent("chưa mất");
});

test("a term that fails to load keeps the class and the picker", async () => {
  const { history } = await renderApp("/classes/5/conduct?term=1", (r) => {
    const { pathname, searchParams } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: BOARD };
    if (pathname === "/api/setup/conduct/")
      return searchParams.get("term") === "1"
        ? { status: 200, body: SHEET({ term: 1 }) }
        : { status: 500 };
  });
  await row("An");
  history.push("/classes/5/conduct?term=2");
  await screen.findByRole("alert", undefined, { timeout: 15_000 });
  expect(screen.getByRole("heading", { name: "Rèn luyện lớp 7A" })).toBeInTheDocument();
  expect(screen.getByRole("combobox", { name: "Học kỳ" })).toHaveDisplayValue("HK II");
}, 20_000); // the query retries before it gives up

test("a refusal of rows an earlier save has since confirmed marks nothing", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const replies = [heldReply(), heldReply()];
  let sent = 0;
  const { history, writes } = await openConduct({ reply: () => replies[sent++]!.reply() });
  fireEvent.click(radio(await row("Bình"), "Khá"));
  fireEvent.click(save());
  await waitFor(() => expect(writes).toHaveLength(1));
  history.push("/notices");
  await waitFor(() => expect(screen.queryByText("Bình")).not.toBeInTheDocument());
  history.push("/classes/5/conduct");
  fireEvent.click(await screen.findByRole("button", { name: "Khôi phục" }));
  fireEvent.click(save());
  await waitFor(() => expect(writes).toHaveLength(2));
  replies[0]!.finish(BINH_SAVED());
  await waitFor(() => expect(readDraft(KEY)).toBeNull());
  replies[1]!.finish({ status: 400, body: { ratings: [{ student: 2, code: "conflict" }] } });
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Đã lưu"));
  expect(await row("Bình")).not.toHaveTextContent("Đã có xếp loại mới hơn");
});

test("a year reason this build does not know is said to be unknown", async () => {
  await openConduct({
    sheet: SHEET({
      last_term: true,
      students: [
        STUDENT(1, "An", { first_semester: FIRST(null), year: YEAR(null, { reason: "new_code" }) }),
      ],
    }),
  });
  expect(await row("An")).toHaveTextContent("Cả năm: chưa có (Không rõ)");
});

test("leaving writes the typed ratings again, beside what another tab of the sheet kept", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const { history } = await openConduct();
  const key = conductDraftKey(1, 5, 2);
  fireEvent.click(radio(await row("Bình"), "Khá"));
  await waitFor(() => expect(readDraft(key)).not.toBeNull());
  const [typed] = Object.keys(readDraft(key) ?? {});
  const theirs = { "99:level": { text: "good", expected: null } };
  localStorage.setItem(key, JSON.stringify({ at: Date.now(), edits: theirs }));
  history.push("/notices");
  await waitFor(() => expect(history.location.pathname).toBe("/notices"));
  expect(Object.keys(readDraft(key) ?? {}).sort()).toEqual([typed, "99:level"].sort());
});

// --- the activities beside it --------------------------------------------------------------------

const READS_POINTS = {
  ...HOMEROOM,
  capabilities: [...HOMEROOM.capabilities, capability("activity.view_participants", "read")],
};
const done = (id: number, title: string, points: number) => ({
  id,
  title,
  sessions_present: 2,
  points,
});
/** What each term's activities gave; Bình took part in none. */
const POINTS: Record<number, object[]> = {
  1: [{ id: 1, name: "An", points: 4, activities: [done(3, "Cờ vua", 4)] }],
  2: [
    {
      id: 1,
      name: "An",
      points: 12,
      activities: [done(7, "Hội trại xuân", 10), done(8, "Bóng đá", 2), done(9, "Vẽ tranh", 0)],
    },
    { id: 2, name: "Bình", points: 0, activities: [] },
  ],
};

/** The conduct page of who also reads the points of activities; `answer` replies to that read. */
async function openWithPoints(
  answer = (term: number): Reply | Promise<Reply> => ({
    status: 200,
    body: { school_class: 5, term, students: POINTS[term] },
  }),
) {
  const writes: Request[] = [];
  const app = await renderApp("/classes/5/conduct", async (r) => {
    const { pathname, searchParams } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: READS_POINTS };
    const term = Number(searchParams.get("term")) || 2;
    if (pathname === "/api/setup/activities/points/") {
      expect(searchParams.get("school_class")).toBe("5");
      return answer(term);
    }
    if (pathname !== "/api/setup/conduct/") return;
    if (r.method === "PUT") writes.push(r.clone());
    return { status: 200, body: SHEET({ term }) };
  });
  return { ...app, writes };
}

test("a student's activities of the term open to a list, and fill nothing in", async () => {
  const { writes } = await openWithPoints();
  const line = await within(await row("An")).findByRole("button", {
    name: "Hoạt động: 3, 12 điểm",
  });
  expect(line).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByText(/Hội trại xuân/)).not.toBeInTheDocument();
  fireEvent.click(line);
  expect(line).toHaveAttribute("aria-expanded", "true");
  const list = within(await row("An")).getByRole("list");
  expect(
    within(list)
      .getAllByRole("listitem")
      .map((li) => li.textContent),
  ).toEqual([
    "Hội trại xuân: có mặt 2 buổi, 10 điểm",
    "Bóng đá: có mặt 2 buổi, 2 điểm",
    "Vẽ tranh: có mặt 2 buổi, 0 điểm",
  ]);
  expect(await row("Bình")).toHaveTextContent("Hoạt động: chưa có");
  // They rate nothing, and say so.
  expect(screen.getByText(/để tham khảo, không tự xếp loại rèn luyện/)).toBeInTheDocument();
  expect(radio(await row("An"), "Tốt")).toBeChecked();
  for (const box of within(await row("Bình")).getAllByRole("radio")) expect(box).not.toBeChecked();
  expect(save()).toBeDisabled();
  fireEvent.click(radio(await row("Bình"), "Khá"));
  fireEvent.click(save());
  await waitFor(() => expect(writes).toHaveLength(1));
  expect((await writes[0]!.json()).ratings).toEqual([
    { student: 2, level: "fair", comment: "", expected: null },
  ]);
});

test("another term shows its own activities, never those of the term before", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await openWithPoints(async (term) => {
    if (term === 1) await held;
    return { status: 200, body: { school_class: 5, term, students: POINTS[term] } };
  });
  await within(await row("An")).findByRole("button", { name: "Hoạt động: 3, 12 điểm" });
  fireEvent.change(screen.getByRole("combobox", { name: "Học kỳ" }), { target: { value: "1" } });
  await waitFor(async () => expect(await row("An")).not.toHaveTextContent("Hoạt động"));
  release();
  expect(
    await within(await row("An")).findByRole("button", { name: "Hoạt động: 1, 4 điểm" }),
  ).toBeInTheDocument();
});

test("the page is as before while nobody in the class took part in an activity", async () => {
  const { queryClient } = await openWithPoints((term) => ({
    status: 200,
    body: {
      school_class: 5,
      term,
      students: [{ id: 1, name: "An", points: 0, activities: [] }, POINTS[2]![1]],
    },
  }));
  await waitFor(() =>
    expect(queryClient.getQueryData(["activities", "points", 5, 2])).toBeDefined(),
  );
  expect(await row("An")).not.toHaveTextContent("Hoạt động");
  expect(screen.queryByText(/để tham khảo/)).not.toBeInTheDocument();
});

test("points that cannot be read are said, not shown as none, and conduct is still rated", async () => {
  await openWithPoints(() => ({ status: 403 }));
  expect(await screen.findByText(/Không tải được điểm hoạt động/)).toBeInTheDocument();
  expect(await row("An")).not.toHaveTextContent("Hoạt động");
  expect(screen.queryByText(/để tham khảo/)).not.toBeInTheDocument();
  fireEvent.click(radio(await row("Bình"), "Khá"));
  expect(save()).toBeEnabled();
});

test("whoever does not read the points of activities is not asked for them", async () => {
  const { calls } = await openConduct();
  expect(await row("An")).not.toHaveTextContent("Hoạt động");
  expect(calls.some((r) => r.url.includes("/activities/points/"))).toBe(false);
});
