import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { GRADEBOOK_KEY } from "@/api/grades";
import { ME, type Reply, renderApp } from "./render-app";

afterEach(() => {
  vi.unstubAllGlobals();
});

const capability = (action: string) => ({ action, scopes: [{ kind: "school", access: "write" }] });
const HOMEROOM = {
  ...ME,
  role_assignments: [{ id: 4, role: "homeroom_teacher", school_class: 5 }],
  capabilities: [
    capability("conduct.rate"),
    capability("traits.rate"),
    capability("report_card.view"),
  ],
};

const TRAITS = [
  { code: "patriotism", group: "quality", name: "Yêu nước" },
  { code: "kindness", group: "quality", name: "Nhân ái" },
  { code: "honesty", group: "quality", name: "Trung thực" },
  { code: "diligence", group: "quality", name: "Chăm chỉ" },
];
const SHEET = {
  class_name: "4A",
  term: 2,
  terms: [
    { id: 1, name: "HK I" },
    { id: 2, name: "HK II" },
  ],
  checkpoint: "mid_term",
  traits: TRAITS,
  levels: [
    { code: "good", name: "Tốt" },
    { code: "met", name: "Đạt" },
    { code: "needs_effort", name: "Cần cố gắng" },
  ],
  locked: true,
  can: [],
  students: [],
};

const subject = (id: number, name: string, state = "approved") => ({
  subject: id,
  subject_name: name,
  gradebook: id,
  state,
});
const lacking = (id: number, name: string, cause: string) => ({
  subject: id,
  subject_name: name,
  cause,
});
const YEAR = (over: Record<string, unknown> = {}) => ({
  rating: "well_done",
  state: "final",
  reason: null,
  missing: [],
  missing_traits: [],
  completion: "promoted",
  award: null,
  award_id: null,
  can_award: false,
  absent_sessions: 0,
  ...over,
});
const OPEN = (over: Record<string, unknown> = {}) =>
  YEAR({ rating: null, state: "insufficient", completion: null, ...over });
const STUDENT = (id: number, name: string, over: Record<string, unknown> = {}) => ({
  id,
  name,
  left_on: null,
  subjects: [],
  traits: { mid_term: null, end_term: null },
  year: YEAR(),
  ...over,
});
const RESULTS = (over: Record<string, unknown> = {}) => ({
  form: "primary",
  locked: true,
  is_last_term: true,
  subjects: [subject(1, "Toán"), subject(2, "Đạo đức", "draft")],
  not_taught: [],
  traits: TRAITS,
  students: [STUDENT(1, "An")],
  ...over,
});

/** `/classes/5/results` of a Primary class: the conduct sheet refuses it, its trait sheet answers. */
async function open({
  results = () => ({ status: 200, body: RESULTS() }) as Reply,
  award = () => ({ status: 500 }) as Reply,
  sheet = { status: 200, body: SHEET } as Reply,
  path = "/classes/5/results",
}: {
  results?: (term: string | null) => Reply | Promise<Reply>;
  award?: (body: unknown) => Reply | Promise<Reply>;
  sheet?: Reply;
  path?: string;
} = {}) {
  const sent: unknown[] = [];
  const app = await renderApp(path, async (r) => {
    const { pathname, searchParams } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: HOMEROOM };
    if (pathname === "/api/setup/conduct/")
      return { status: 400, body: { school_class: ["not_secondary"] } };
    if (pathname === "/api/setup/traits/") return sheet;
    if (pathname === "/api/setup/class-results/") return results(searchParams.get("term"));
    if (pathname === "/api/setup/class-results/award/") {
      sent.push(await r.clone().json());
      return award(sent.at(-1));
    }
  });
  return { ...app, sent };
}
const shows = (over: Record<string, unknown>) => () => ({ status: 200, body: RESULTS(over) });

const row = async (name: string) =>
  (await screen.findByRole("heading", { level: 2, name })).closest("li") as HTMLElement;
const value = (row: HTMLElement, term: string) =>
  within(within(row).getByRole("group", { name: "Cả năm" })).getByText(term, { selector: "dt" })
    .nextElementSibling as HTMLElement;
const items = (element: HTMLElement) =>
  within(element)
    .queryAllByRole("listitem")
    .map((li) => li.textContent);
const classNote = (title: string) => screen.queryByRole("group", { name: title });
const SWITCH = "Đề nghị danh hiệu Tiêu biểu, An";
const READ = [...GRADEBOOK_KEY, "class-results"];

test("a Primary class shows each student's year, in the server's current term", async () => {
  const { calls } = await open({
    results: shows({
      students: [
        STUDENT(1, "An", { year: YEAR({ rating: "excellent", award: "excellent" }) }),
        STUDENT(2, "Bình", {
          year: YEAR({ rating: "done", completion: "completed", absent_sessions: 3 }),
        }),
        STUDENT(3, "Chi", { year: YEAR({ rating: "not_done", completion: "pending" }) }),
      ],
    }),
  });
  const an = await row("An");
  expect(screen.getByRole("heading", { level: 1, name: "Kết quả lớp 4A" })).toBeInTheDocument();
  expect(screen.getByRole("combobox", { name: "Học kỳ" })).toHaveDisplayValue("HK II");
  expect(
    calls
      .map((r) => new URL(r.url))
      .filter((url) => url.pathname === "/api/setup/class-results/")
      .map((url) => url.searchParams.toString()),
  ).toEqual(["term=2&school_class=5"]);
  expect(value(an, "Xếp loại")).toHaveTextContent(/^Hoàn thành xuất sắc$/);
  expect(value(an, "Số buổi nghỉ tại trường")).toHaveTextContent(/^0$/);
  expect(value(an, "Kết quả")).toHaveTextContent(/^Được lên lớp$/);
  expect(value(an, "Danh hiệu")).toHaveTextContent(/^Học sinh Xuất sắc$/);
  const binh = await row("Bình");
  expect(value(binh, "Xếp loại")).toHaveTextContent(/^Hoàn thành$/);
  expect(value(binh, "Số buổi nghỉ tại trường")).toHaveTextContent(/^3$/);
  expect(value(binh, "Kết quả")).toHaveTextContent(/^Hoàn thành chương trình$/);
  expect(value(binh, "Danh hiệu")).toHaveTextContent(/^Không có$/);
  expect(value(await row("Chi"), "Xếp loại")).toHaveTextContent(/^Chưa hoàn thành$/);
  expect(value(await row("Chi"), "Kết quả")).toHaveTextContent(/^Chờ xét lại$/);
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Học bạ lớp" })).toHaveAttribute(
    "href",
    "/classes/5/report-cards",
  );
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("a row opens the levels, scores and traits of both checkpoints", async () => {
  await open({
    results: shows({
      students: [
        STUDENT(1, "An", {
          subjects: [
            { subject: 1, mid_level: "done", mid_test: 6, end_level: "well_done", end_test: 9 },
            { subject: 2, mid_level: null, mid_test: null, end_level: "not_done", end_test: null },
          ],
          traits: { mid_term: null, end_term: { patriotism: "good", kindness: "needs_effort" } },
        }),
      ],
    }),
  });
  const an = await row("An");
  expect(within(an).queryByRole("table")).not.toBeInTheDocument();
  fireEvent.click(within(an).getByRole("button", { name: "An" }));
  const cells = (table: string, name: string | RegExp) =>
    within(within(within(an).getByRole("table", { name: table })).getByRole("row", { name }))
      .getAllByRole("cell")
      .map((cell) => cell.textContent);
  expect(cells("Môn học của An", /^Toán/)).toEqual(["H · 6", "T · 9"]);
  expect(cells("Môn học của An", /^Đạo đức/)).toEqual(["—", "C"]);
  // A book that is not approved says so: its cells may still change.
  expect(within(an).getByRole("rowheader", { name: /^Đạo đức ?Đang nhập$/ })).toBeInTheDocument();
  expect(
    within(an).getByText("T: Hoàn thành tốt · H: Hoàn thành · C: Chưa hoàn thành"),
  ).toBeInTheDocument();
  expect(cells("Phẩm chất và năng lực của An", /^Yêu nước/)).toEqual(["—", "Tốt"]);
  expect(cells("Phẩm chất và năng lực của An", /^Nhân ái/)).toEqual(["—", "Cần cố gắng"]);
});

test("before the last term there is no rating, and it is said once", async () => {
  await open({
    path: "/classes/5/results?term=1",
    results: shows({
      is_last_term: false,
      locked: false,
      students: [STUDENT(1, "An", { year: null }), STUDENT(2, "Bình", { year: null })],
    }),
  });
  const an = await row("An");
  expect(screen.getAllByText("Xếp loại cả năm chỉ có ở học kỳ cuối của năm học.")).toHaveLength(1);
  expect(screen.getByText("Học kỳ chưa khóa nên kết quả còn có thể thay đổi.")).toBeInTheDocument();
  expect(within(an).queryByRole("group")).not.toBeInTheDocument();
  expect(within(an).getByRole("button", { name: "An" })).toBeInTheDocument();
});

test("what keeps every student's rating open is said once for the class", async () => {
  const all = [lacking(1, "Toán", "not_approved"), lacking(3, "Tin học", "no_load")];
  const codes = ["patriotism", "kindness"];
  await open({
    results: shows({
      students: [
        STUDENT(1, "An", {
          year: OPEN({
            missing: [...all, lacking(2, "Đạo đức", "no_level"), lacking(4, "Khoa học", "no_test")],
            missing_traits: codes,
          }),
        }),
        STUDENT(2, "Bình", { year: OPEN({ missing: all, missing_traits: codes }) }),
        STUDENT(3, "Khôi", { left_on: "2027-02-01", year: null }),
      ],
    }),
  });
  const an = await row("An");
  const binh = await row("Bình");
  const note = classNote("Cả năm, cả lớp chưa đủ dữ liệu:") as HTMLElement;
  expect(items(note)).toEqual(["Sổ chưa được duyệt: Toán", "Chưa nhập số tiết: Tin học"]);
  expect(note).toHaveTextContent("Phẩm chất, năng lực chưa đánh giá: Yêu nước, Nhân ái");
  expect(items(value(an, "Xếp loại"))).toEqual([
    "Chưa có mức đạt được cuối năm: Đạo đức",
    "Chưa có điểm kiểm tra cuối năm: Khoa học",
  ]);
  expect(value(an, "Xếp loại")).not.toHaveTextContent("Phẩm chất");
  expect(value(binh, "Xếp loại")).toHaveTextContent(/^Chưa đủ dữ liệu$/);
  expect(value(an, "Kết quả")).toHaveTextContent(/^Chưa xét được$/);
  expect(within(an).queryByText("Danh hiệu")).not.toBeInTheDocument();
  const left = await row("Khôi");
  expect(left).toHaveTextContent("Rời lớp ngày 01/02/2027");
  expect(within(left).queryByRole("group")).not.toBeInTheDocument();
  expect(within(left).queryByRole("button")).not.toBeInTheDocument();
});

test.each([
  ["insufficient", "no_subject", "không có môn nào được tính vào xếp loại", "đủ dữ liệu"],
  ["insufficient", "no_tested_subject", "không môn nào được tính có điểm kiểm tra", "đủ dữ liệu"],
  ["unavailable", "terms", "năm học không có đúng hai học kỳ", "xếp loại được"],
  ["unavailable", "rules", "quy định đánh giá thiếu cách xếp loại", "xếp loại được"],
])("%s: %s is said once for a class, or with the one student", async (state, reason, why, what) => {
  const year = OPEN({ state, reason });
  const students = [STUDENT(1, "An", { year }), STUDENT(2, "Bình", { year })];
  await open({ results: shows({ students }) });
  const an = await row("An");
  const note = classNote(`Cả năm, cả lớp chưa ${what}:`);
  expect(note).toHaveTextContent(why);
  expect(value(an, "Xếp loại")).not.toHaveTextContent(why);
});

test("one student's own reason stays with the student", async () => {
  await open({
    results: shows({
      students: [
        STUDENT(1, "An", { year: OPEN({ state: "unavailable", reason: "rules" }) }),
        STUDENT(2, "Bình"),
      ],
    }),
  });
  expect(value(await row("An"), "Xếp loại")).toHaveTextContent(
    "Chưa xếp loại được: quy định đánh giá thiếu cách xếp loại",
  );
  expect(screen.queryByRole("group", { name: /cả lớp/ })).not.toBeInTheDocument();
});

test("each student says the traits they lack, many of them counted", async () => {
  const many = [...TRAITS, { code: "duty", group: "quality", name: "Trách nhiệm" }];
  const codes = TRAITS.map((t) => t.code);
  await open({
    results: shows({
      traits: many,
      students: [
        STUDENT(1, "An", { year: OPEN({ missing_traits: codes }) }),
        STUDENT(2, "Bình", { year: OPEN({ missing_traits: many.map((t) => t.code) }) }),
        STUDENT(3, "Chi"),
      ],
    }),
  });
  expect(value(await row("An"), "Xếp loại")).toHaveTextContent(
    "Phẩm chất, năng lực chưa đánh giá: 4 mục",
  );
  expect(value(await row("Bình"), "Xếp loại")).toHaveTextContent(
    "Phẩm chất, năng lực chưa đánh giá: tất cả",
  );
});

test("a code the screen does not know reads Không rõ", async () => {
  await open({
    results: shows({
      students: [
        STUDENT(1, "An", {
          year: YEAR({ rating: "zzz", completion: "zzz", award: "zzz" }),
        }),
        STUDENT(2, "Bình", { year: OPEN({ missing: [lacking(1, "Toán", "zzz")] }) }),
      ],
    }),
  });
  const an = await row("An");
  for (const term of ["Xếp loại", "Kết quả", "Danh hiệu"])
    expect(value(an, term)).toHaveTextContent(/^Không rõ$/);
  expect(items(value(await row("Bình"), "Xếp loại"))).toEqual(["Không rõ: Toán"]);
});

test.each([
  [true, "Không tính vào xếp loại cả năm vì không có giáo viên dạy trong HK II: Tin học."],
  [false, "Không có giáo viên dạy trong HK II: Tin học."],
])("a subject without a teacher is said with its term (last: %s)", async (last, sentence) => {
  await open({
    results: shows({
      is_last_term: last,
      not_taught: [subject(3, "Tin học", "not_taught")],
      students: [],
    }),
  });
  expect(await screen.findByText("Lớp chưa có học sinh trong học kỳ này.")).toBeInTheDocument();
  expect(screen.getByText(sentence)).toBeInTheDocument();
});

test("a student with no year in the last term is not left blank", async () => {
  await open({ results: shows({ students: [STUDENT(1, "An", { year: null })] }) });
  expect(await row("An")).toHaveTextContent("Chưa có xếp loại cả năm");
});

test("a Primary class whose sheets both refuse says the failure", async () => {
  await open({ sheet: { status: 403 } });
  await waitFor(
    () => expect(screen.getByRole("alert")).toHaveTextContent("Không tải được kết quả lớp."),
    { timeout: 10_000 },
  );
  expect(screen.queryByText("Đang tải…")).not.toBeInTheDocument();
}, 15_000);

/** A reply held back until `release`. */
function hold() {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { held, release };
}
/** Long enough for a request that should not go out to have gone. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** An, who may be given the award, as the server holds it: `server.year`. A read or a save waits
 * for `server.read` or `server.save`; `server.down` fails the reads. */
async function openAward(over: Record<string, unknown> = {}) {
  const server = {
    locked: true,
    year: YEAR({ can_award: true, ...over }) as Record<string, unknown> | null,
    left_on: null as string | null,
    read: undefined as Promise<void> | undefined,
    save: undefined as Promise<void> | undefined,
    down: false,
    reply: (): Reply => ({ status: 200, body: server.year }),
  };
  const app = await open({
    results: async () => {
      await server.read;
      if (server.down) return { status: 500 };
      return {
        status: 200,
        body: RESULTS({
          locked: server.locked,
          students: [STUDENT(1, "An", { year: server.year, left_on: server.left_on })],
        }),
      };
    },
    award: async (body) => {
      await server.save;
      const { given } = body as { given: boolean };
      const answer = server.reply();
      if (answer.status === 200)
        server.year = YEAR({
          can_award: true,
          award: given ? "outstanding" : null,
          award_id: given ? 11 : 12,
        });
      return answer.status === 200 ? { status: 200, body: server.year } : answer;
    },
  });
  return { ...app, server };
}

test("the award is given and taken back, and shows what the server confirms", async () => {
  const { sent } = await openAward();
  const box = await screen.findByRole("checkbox", { name: SWITCH });
  expect(box).not.toBeChecked();
  fireEvent.click(box);
  const an = await row("An");
  await waitFor(() => expect(screen.getByRole("checkbox", { name: SWITCH })).toBeChecked());
  expect(value(an, "Danh hiệu")).toHaveTextContent(
    "Học sinh Tiêu biểu hoàn thành tốt trong học tập và rèn luyện",
  );
  await waitFor(() =>
    expect(screen.getByRole("checkbox", { name: SWITCH })).not.toHaveAttribute("aria-busy", "true"),
  );
  fireEvent.click(screen.getByRole("checkbox", { name: SWITCH }));
  await waitFor(() => expect(screen.getByRole("checkbox", { name: SWITCH })).not.toBeChecked());
  expect(sent).toEqual([
    { school_class: 5, student: 1, given: true, expected: null },
    { school_class: 5, student: 1, given: false, expected: 11 },
  ]);
});

test.each([
  [
    { status: ["semester_open"] },
    "Học kỳ đã mở khóa nên chưa đề nghị được. Đợi học kỳ được khóa lại rồi đề nghị.",
    { can_award: false },
  ],
  [{ student: ["not_in_class"] }, "Học sinh không còn trong lớp vào cuối năm học.", null],
  [
    { student: ["not_well_done"] },
    "Xếp loại cả năm của học sinh này không còn được đề nghị danh hiệu.",
    { can_award: false, rating: "done" },
  ],
  [
    { student: ["changed_meanwhile"] },
    "Người khác vừa thay đổi đề nghị này. Xem lại rồi bấm lại nếu cần.",
    { award: "outstanding", award_id: 9 },
  ],
  [
    { constraint: ["primaryaward_report_card_open"] },
    "Học sinh này đang có học bạ của năm học. Nhờ ban giám hiệu thu hồi học bạ đó, rồi đề nghị lại.",
    {},
  ],
])(
  "a refused award says why where it was pressed: %o",
  async (refused, message, after) => {
    const { server, calls, queryClient } = await openAward();
    server.reply = () => {
      server.year = after && { ...server.year, ...after };
      // Gone from the class by its end: the list says when the student left.
      if (after === null) server.left_on = "2027-05-01";
      return { status: 400, body: refused };
    };
    const box = await screen.findByRole("checkbox", { name: SWITCH });
    box.focus();
    fireEvent.click(box);
    const asked = (path: string) => calls.filter((r) => new URL(r.url).pathname === path).length;
    const asks = () => asked("/api/setup/class-results/");
    await waitFor(() => expect(asks()).toBe(2));
    await waitFor(() => expect(queryClient.isFetching({ queryKey: READ })).toBe(0));
    const an = await row("An");
    if (after === null)
      await waitFor(() =>
        expect(within(an).queryByRole("group", { name: "Cả năm" })).not.toBeInTheDocument(),
      );
    expect(await within(an).findByRole("alert")).toHaveTextContent(message);
    // The keyboard is not dropped when the switch it was on goes, or the name stops being a button.
    const kept = () =>
      after === null
        ? within(an).getByText("An")
        : (within(an).queryByRole("checkbox") ?? within(an).getByRole("button", { name: "An" }));
    await waitFor(() => expect(kept()).toHaveFocus());

    // Nor is the refusal lost when the sheets are asked again, the refused conduct sheet among them.
    const sheets = asked("/api/setup/conduct/");
    await queryClient.invalidateQueries({ queryKey: GRADEBOOK_KEY });
    expect(asked("/api/setup/conduct/")).toBeGreaterThan(sheets);
    expect(within(await row("An")).getByRole("alert")).toHaveTextContent(message);
  },
  20_000,
);

test("an award that failed for another reason is not shown as given", async () => {
  const { server } = await openAward();
  server.reply = () => ({ status: 500 });
  fireEvent.click(await screen.findByRole("checkbox", { name: SWITCH }));
  const an = await row("An");
  expect(await within(an).findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  expect(screen.getByRole("checkbox", { name: SWITCH })).not.toBeChecked();
});

const busy = () => screen.getByRole("checkbox", { name: SWITCH }).getAttribute("aria-busy");
const press = () => fireEvent.click(screen.getByRole("checkbox", { name: SWITCH }));

test("two clicks while a save is held send one request", async () => {
  const { server, sent } = await openAward();
  await screen.findByRole("checkbox", { name: SWITCH });
  const save = hold();
  server.save = save.held;
  press();
  press(); // at once, before the screen knows it is saving
  await waitFor(() => expect(busy()).toBe("true"));
  press();
  await settle();
  save.release();
  await waitFor(() => expect(screen.getByRole("checkbox", { name: SWITCH })).toBeChecked());
  expect(sent).toHaveLength(1);
});

test("a saved award takes the next press while the list is still being read", async () => {
  const { server, sent } = await openAward();
  await screen.findByRole("checkbox", { name: SWITCH });
  const read = hold();
  server.read = read.held;
  press();
  await waitFor(() => expect(screen.getByRole("checkbox", { name: SWITCH })).toBeChecked());
  await waitFor(() => expect(busy()).not.toBe("true"));
  press();
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[1]).toMatchObject({ given: false, expected: 11 });
  read.release();
});

test("a refusal is said at once, and no press goes out before the list is read again", async () => {
  const { server, sent } = await openAward();
  await screen.findByRole("checkbox", { name: SWITCH });
  const read = hold();
  server.read = read.held;
  server.reply = () => {
    server.year = { ...server.year, award: "outstanding", award_id: 9 };
    return { status: 400, body: { student: ["changed_meanwhile"] } };
  };
  press();
  expect(await within(await row("An")).findByRole("alert")).toHaveTextContent("Người khác");
  expect(busy()).toBe("true");
  press();
  await settle();
  expect(sent).toHaveLength(1);
  read.release();
  await waitFor(() => expect(screen.getByRole("checkbox", { name: SWITCH })).toBeChecked());
  await waitFor(() => expect(busy()).not.toBe("true"));
  server.reply = () => ({ status: 200, body: server.year });
  press();
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[1]).toMatchObject({ given: false, expected: 9 });
});

test("while the list cannot be read after a failed save, a press reads it again and sends nothing", async () => {
  const { server, sent, calls } = await openAward();
  await screen.findByRole("checkbox", { name: SWITCH });
  const reads = () =>
    calls.filter((r) => new URL(r.url).pathname === "/api/setup/class-results/").length;
  server.down = true;
  server.reply = () => ({ status: 500 });
  press();
  await waitFor(() => expect(busy()).toBe("true"));
  // The read retries before it gives up.
  await waitFor(() => expect(busy()).not.toBe("true"), { timeout: 10_000 });
  const failed = reads();
  server.down = false;
  press();
  await waitFor(() => expect(reads()).toBe(failed + 1));
  expect(sent).toHaveLength(1);
  await waitFor(() => expect(busy()).not.toBe("true"));
  server.reply = () => ({ status: 200, body: server.year });
  press();
  await waitFor(() => expect(sent).toHaveLength(2));
}, 20_000);

test("a member who may not enter the award reads it, and when it can be entered", async () => {
  await open({
    results: shows({
      locked: false,
      students: [
        STUDENT(1, "An"),
        STUDENT(2, "Bình", { year: YEAR({ award: "outstanding", award_id: 3 }) }),
      ],
    }),
  });
  expect(value(await row("An"), "Danh hiệu")).toHaveTextContent(
    /^Chưa đề nghị \(đề nghị được sau khi khóa học kỳ\)$/,
  );
  expect(value(await row("Bình"), "Danh hiệu")).toHaveTextContent(/^Học sinh Tiêu biểu/);
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
});

test("a Primary homeroom teacher's home links to the class results", async () => {
  await renderApp("/", (r) => {
    const { pathname } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: HOMEROOM };
    if (pathname === "/api/setup/timetable/mine/") return { status: 200, body: [] };
    if (pathname === "/api/setup/conduct/") return { status: 400 };
    if (pathname === "/api/setup/traits/") return { status: 200, body: SHEET };
  });
  expect(await screen.findByRole("link", { name: "Kết quả lớp chủ nhiệm" })).toHaveAttribute(
    "href",
    "/classes/5/results",
  );
});
