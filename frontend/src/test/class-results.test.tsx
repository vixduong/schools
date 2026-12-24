import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { ME, type Reply, renderApp } from "./render-app";

afterEach(() => {
  vi.unstubAllGlobals();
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
  capabilities: [capability("semester.lock"), capability("conduct.rate", "read")],
};

const TERMS = [
  { id: 1, name: "HK I" },
  { id: 2, name: "HK II" },
];
const HEAD = (over: Record<string, unknown> = {}) => ({
  class_name: "7A",
  term: 2,
  terms: TERMS,
  locked: false,
  can_rate: true,
  can_except: false,
  last_term: true,
  students: [],
  ...over,
});

const subject = (id: number, name: string, state = "approved", gradebook: number | null = id) => ({
  subject: id,
  subject_name: name,
  gradebook,
  state,
});
const lacking = (id: number, name: string, cause: string) => ({
  subject: id,
  subject_name: name,
  cause,
});

const LEARNING = (level: string | null, over: Record<string, unknown> = {}) => ({
  state: level ? "final" : "insufficient",
  reason: null,
  level,
  lifted: false,
  missing: [],
  ...over,
});
const YEAR = (over: Record<string, unknown> = {}) => ({
  learning: LEARNING("good"),
  conduct: { level: "good", state: "final", reason: null, excepted: false },
  absent_sessions: 0,
  promotion: { result: "promoted", reasons: [] },
  award: null,
  ...over,
});
const STUDENT = (id: number, name: string, over: Record<string, unknown> = {}) => ({
  id,
  name,
  left_on: null,
  arrived_on: null,
  averages: [],
  semester: { learning: LEARNING("good"), conduct: "fair" },
  year: null,
  ...over,
});
const RESULTS = (over: Record<string, unknown> = {}) => ({
  locked: false,
  is_last_term: false,
  subjects: [subject(1, "Toán"), subject(2, "Thể dục")],
  not_taught: [],
  students: [STUDENT(1, "An")],
  ...over,
});

async function open({
  me = HOMEROOM,
  head = { status: 200, body: HEAD() } as Reply,
  results = () => ({ status: 200, body: RESULTS() }) as Reply | Promise<Reply>,
  path = "/classes/5/results",
}: {
  me?: typeof HOMEROOM | typeof BOARD;
  head?: Reply;
  results?: (term: string | null) => Reply | Promise<Reply>;
  path?: string;
} = {}) {
  return renderApp(path, (r) => {
    const { pathname, searchParams } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: me };
    if (pathname === "/api/setup/conduct/") return head;
    if (pathname === "/api/setup/class-results/") return results(searchParams.get("term"));
  });
}
const shows = (body: ReturnType<typeof RESULTS>) => () => ({ status: 200, body });

const row = async (name: string) =>
  (await screen.findByRole("heading", { level: 2, name })).closest("li") as HTMLElement;
/** The value beside `term` in the group `group` of a row. */
const value = (row: HTMLElement, group: string, term: string) =>
  within(within(row).getByRole("group", { name: group })).getByText(term, { selector: "dt" })
    .nextElementSibling as HTMLElement;
const asked = (calls: Request[]) =>
  calls
    .map((r) => new URL(r.url))
    .filter((url) => url.pathname === "/api/setup/class-results/")
    .map((url) => url.searchParams.toString());

test("the server's default term opens, with each student's semester ratings", async () => {
  const { calls } = await open();
  const an = await row("An");
  expect(screen.getByRole("heading", { level: 1, name: "Kết quả lớp 7A" })).toBeInTheDocument();
  expect(screen.getByRole("combobox", { name: "Học kỳ" })).toHaveDisplayValue("HK II");
  expect(asked(calls)).toEqual(["term=2&school_class=5"]);
  expect(value(an, "HK II", "Học tập")).toHaveTextContent(/^Tốt$/);
  expect(value(an, "HK II", "Rèn luyện")).toHaveTextContent("Khá");
  expect(within(an).queryByRole("group", { name: "Cả năm" })).not.toBeInTheDocument();
  expect(screen.getByText("Học kỳ chưa khóa nên kết quả còn có thể thay đổi.")).toBeInTheDocument();
  expect(screen.queryByText(/không có giáo viên dạy/)).not.toBeInTheDocument();
});

test("the term in the link is asked for, and the picker asks for another", async () => {
  const { calls } = await open({
    path: "/classes/5/results?term=1",
    results: (term) => ({
      status: 200,
      body: RESULTS({ locked: true, students: [STUDENT(1, term === "1" ? "An" : "Bình")] }),
    }),
  });
  await row("An");
  expect(screen.queryByText(/còn có thể thay đổi/)).not.toBeInTheDocument();
  fireEvent.change(screen.getByRole("combobox", { name: "Học kỳ" }), { target: { value: "2" } });
  await row("Bình");
  expect(asked(calls)).toEqual(["term=1&school_class=5", "term=2&school_class=5"]);
});

test("subjects without a teacher are listed once for the class", async () => {
  await open({
    results: shows(
      RESULTS({
        not_taught: [
          subject(3, "Tin học", "not_taught", null),
          subject(4, "Công nghệ", "not_taught", null),
        ],
        students: [STUDENT(1, "An"), STUDENT(2, "Bình")],
      }),
    ),
  });
  await row("An");
  expect(
    screen.getByText("Không tính vào kết quả HK II vì không có giáo viên dạy: Tin học, Công nghệ."),
  ).toBeInTheDocument();
});

test("chưa đủ dữ liệu names the subjects by cause", async () => {
  const missing = [
    lacking(1, "Toán", "not_approved"),
    lacking(2, "Ngữ văn", "not_approved"),
    lacking(3, "Tiếng Anh", "not_opened"),
    lacking(4, "Vật lí", "no_load"),
    lacking(5, "Hóa học", "missing"),
    lacking(6, "Sinh học", "split"),
    lacking(7, "Địa lí", "unavailable"),
    lacking(8, "Lịch sử", "one_semester"),
  ];
  await open({
    results: shows(
      RESULTS({
        students: [
          STUDENT(1, "An", { semester: { learning: LEARNING(null, { missing }), conduct: null } }),
        ],
      }),
    ),
  });
  const an = await row("An");
  const learning = value(an, "HK II", "Học tập");
  expect(learning).toHaveTextContent("Chưa đủ dữ liệu");
  expect(
    within(learning)
      .getAllByRole("listitem")
      .map((li) => li.textContent),
  ).toEqual([
    "Sổ chưa được duyệt: Toán, Ngữ văn",
    "Chưa mở sổ: Tiếng Anh",
    "Chưa nhập số tiết: Vật lí",
    "Còn thiếu điểm hoặc TB học kỳ trước: Hóa học",
    "Điểm nằm ở hai sổ do đổi lớp: Sinh học",
    "Quy định thiếu cách tính điểm trung bình: Địa lí",
    "Chỉ học một học kỳ: Lịch sử",
  ]);
  expect(value(an, "HK II", "Rèn luyện")).toHaveTextContent("Chưa xếp loại");
});

test("a rating that cannot be given says why, and a lifted one says so", async () => {
  const of = (learning: unknown) => ({ semester: { learning, conduct: "good" } });
  await open({
    results: shows(
      RESULTS({
        students: [
          STUDENT(1, "An", of(LEARNING(null, { reason: "few_scored" }))),
          STUDENT(2, "Bình", of(LEARNING(null, { state: "unavailable", reason: "rules" }))),
          STUDENT(3, "Chi", of(LEARNING(null, { state: "unavailable", reason: "terms" }))),
          STUDENT(4, "Dũng", of(LEARNING("fair", { lifted: true }))),
        ],
      }),
    ),
  });
  const learning = async (name: string) => value(await row(name), "HK II", "Học tập");
  expect(await learning("An")).toHaveTextContent(
    "Chưa đủ dữ liệu: lớp chưa đủ số môn chấm điểm để xếp loại",
  );
  expect(await learning("Bình")).toHaveTextContent(
    "Chưa xếp loại được: quy định đánh giá thiếu cách xếp loại",
  );
  expect(await learning("Chi")).toHaveTextContent(
    /^Chưa xếp loại được: năm học không có đúng hai học kỳ$/,
  );
  expect(await learning("Dũng")).toHaveTextContent("Khá");
  expect(await learning("Dũng")).toHaveTextContent("đã điều chỉnh lên một mức (Điều 9.3)");
});

/** The list items of `element`, as text. */
const items = (element: HTMLElement) =>
  within(element)
    .queryAllByRole("listitem")
    .map((li) => li.textContent);
const rated = (id: number, name: string, semester: unknown[], year: unknown[]) =>
  STUDENT(id, name, {
    semester: { learning: LEARNING(null, { missing: semester }), conduct: "good" },
    year: YEAR({
      learning: LEARNING(null, { missing: year }),
      promotion: { result: null, reasons: [] },
    }),
  });
const classNote = (title: string) =>
  screen.queryByRole("group", { name: `${title}, cả lớp chưa đủ dữ liệu:` });

test("what keeps every student's rating open is said once for the class", async () => {
  const semester = [lacking(1, "Toán", "not_approved"), lacking(2, "Ngữ văn", "not_approved")];
  const year = [lacking(1, "Toán", "not_approved"), lacking(8, "Lịch sử", "one_semester")];
  await open({
    results: shows(
      RESULTS({
        is_last_term: true,
        students: [
          rated(
            1,
            "An",
            [...semester, lacking(4, "Vật lí", "missing"), lacking(5, "Hóa học", "missing")],
            year,
          ),
          rated(2, "Bình", [...semester, lacking(4, "Vật lí", "not_approved")], year),
          STUDENT(3, "Khôi", {
            left_on: "2027-02-01",
            semester: { learning: LEARNING(null, { state: "left" }), conduct: null },
          }),
        ],
      }),
    ),
  });
  const an = await row("An");
  const binh = await row("Bình");
  expect(items(classNote("HK II") as HTMLElement)).toEqual(["Sổ chưa được duyệt: Toán, Ngữ văn"]);
  expect(items(classNote("Cả năm") as HTMLElement)).toEqual([
    "Sổ chưa được duyệt: Toán",
    "Chỉ học một học kỳ: Lịch sử",
  ]);
  expect(items(value(an, "HK II", "Học tập"))).toEqual([
    "Còn thiếu điểm hoặc TB học kỳ trước: Vật lí, Hóa học",
  ]);
  expect(items(value(binh, "HK II", "Học tập"))).toEqual(["Sổ chưa được duyệt: Vật lí"]);
  for (const student of [an, binh]) {
    const learning = value(student, "Cả năm", "Học tập");
    expect(learning).toHaveTextContent(/^Chưa đủ dữ liệu$/);
    expect(within(learning).queryByRole("list")).not.toBeInTheDocument();
  }
});

test("a cause one student does not have stays with each student", async () => {
  const missing = [lacking(1, "Toán", "not_approved")];
  await open({
    results: shows(
      RESULTS({
        students: [
          STUDENT(1, "An", { semester: { learning: LEARNING(null, { missing }), conduct: null } }),
          STUDENT(2, "Bình", {
            semester: { learning: LEARNING(null, { missing }), conduct: null },
          }),
          STUDENT(3, "Chi"),
        ],
      }),
    ),
  });
  const an = await row("An");
  expect(classNote("HK II")).not.toBeInTheDocument();
  expect(items(value(an, "HK II", "Học tập"))).toEqual(["Sổ chưa được duyệt: Toán"]);
});

test("a code the screen does not know reads Không rõ", async () => {
  await open({
    results: shows(
      RESULTS({
        is_last_term: true,
        subjects: [subject(1, "Toán", "zzz")],
        students: [
          STUDENT(1, "An", {
            semester: { learning: LEARNING("zzz"), conduct: "zzz" },
            year: YEAR({
              learning: LEARNING("zzz"),
              conduct: { level: null, state: "missing", reason: "zzz", excepted: false },
              promotion: { result: "zzz", reasons: ["zzz"] },
              award: "zzz",
            }),
          }),
          STUDENT(2, "Bình", {
            semester: {
              learning: LEARNING(null, { missing: [lacking(1, "Toán", "zzz")] }),
              conduct: "good",
            },
            year: YEAR({
              conduct: { level: "zzz", state: "final", reason: null, excepted: false },
            }),
          }),
          STUDENT(3, "Chi", {
            semester: {
              learning: LEARNING(null, { state: "unavailable", reason: "zzz" }),
              conduct: "good",
            },
          }),
        ],
      }),
    ),
  });
  const an = await row("An");
  for (const [group, term] of [
    ["HK II", "Học tập"],
    ["HK II", "Rèn luyện"],
    ["Cả năm", "Học tập"],
    ["Cả năm", "Danh hiệu"],
  ] as const)
    expect(value(an, group, term)).toHaveTextContent(/^Không rõ$/);
  expect(value(an, "Cả năm", "Rèn luyện")).toHaveTextContent(/^Chưa có \(Không rõ\)$/);
  const result = value(an, "Cả năm", "Kết quả");
  expect(result).toHaveTextContent(/^Không rõKhông rõ$/);
  expect(items(result)).toEqual(["Không rõ"]);
  fireEvent.click(within(an).getByRole("button", { name: "An" }));
  expect(within(an).getByRole("cell", { name: "—Không rõ" })).toBeInTheDocument();

  const binh = await row("Bình");
  expect(items(value(binh, "HK II", "Học tập"))).toEqual(["Không rõ: Toán"]);
  expect(value(binh, "Cả năm", "Rèn luyện")).toHaveTextContent(/^Không rõ$/);
  expect(value(await row("Chi"), "HK II", "Học tập")).toHaveTextContent(
    /^Chưa xếp loại được: Không rõ$/,
  );
});

test("the last term shows the year: conduct, absences, result and award", async () => {
  const year = (over: Record<string, unknown>) => ({ year: YEAR(over) });
  await open({
    results: shows(
      RESULTS({
        is_last_term: true,
        students: [
          STUDENT(1, "An", year({ award: "excellent" })),
          STUDENT(
            2,
            "Bình",
            year({
              award: "good",
              promotion: { result: "completed", reasons: [] },
              absent_sessions: 45,
            }),
          ),
          STUDENT(
            3,
            "Chi",
            year({
              learning: LEARNING("fail"),
              conduct: { level: "fail", state: "final", reason: null, excepted: false },
              absent_sessions: 46,
              promotion: { result: "pending", reasons: ["learning", "conduct", "absence"] },
            }),
          ),
          STUDENT(4, "Dũng", {
            arrived_on: "2026-10-05",
            ...year({
              conduct: { level: "good", state: "final", reason: null, excepted: true },
              absent_sessions: 3,
            }),
          }),
          STUDENT(
            5,
            "Giang",
            year({
              learning: LEARNING(null, { missing: [lacking(1, "Toán", "one_semester")] }),
              conduct: { level: null, state: "missing", reason: "no_first", excepted: false },
              promotion: { result: null, reasons: [] },
            }),
          ),
          STUDENT(
            6,
            "Hà",
            year({
              absent_sessions: null,
              promotion: { result: "unavailable", reasons: [] },
              award: "unavailable",
            }),
          ),
          STUDENT(7, "Khôi", {
            left_on: "2027-02-01",
            semester: { learning: LEARNING(null, { state: "left" }), conduct: null },
          }),
        ],
      }),
    ),
  });
  const of = async (name: string, term: string) => value(await row(name), "Cả năm", term);
  expect(await of("An", "Học tập")).toHaveTextContent(/^Tốt$/);
  expect(await of("An", "Rèn luyện")).toHaveTextContent(/^Tốt$/);
  expect(await of("An", "Số buổi nghỉ")).toHaveTextContent(/^0$/);
  expect(await of("An", "Kết quả")).toHaveTextContent("Được lên lớp");
  expect(await of("An", "Danh hiệu")).toHaveTextContent("Học sinh Xuất sắc");

  expect(await of("Bình", "Kết quả")).toHaveTextContent("Hoàn thành chương trình");
  expect(await of("Bình", "Danh hiệu")).toHaveTextContent("Học sinh Giỏi");

  const pending = await of("Chi", "Kết quả");
  expect(pending).toHaveTextContent("Chờ xét lại");
  expect(
    within(pending)
      .getAllByRole("listitem")
      .map((li) => li.textContent),
  ).toEqual([
    "Kết quả học tập chưa đạt",
    "Kết quả rèn luyện chưa đạt",
    "Nghỉ học quá số buổi cho phép",
  ]);
  expect(await of("Chi", "Danh hiệu")).toHaveTextContent("Không có");

  expect(await row("Dũng")).toHaveTextContent("Chuyển đến ngày 05/10/2026");
  expect(await of("Dũng", "Rèn luyện")).toHaveTextContent("Tốt (sau rèn luyện hè)");
  expect(await of("Dũng", "Số buổi nghỉ")).toHaveTextContent("3 (chưa tính trước ngày chuyển đến)");

  const unknown = await row("Giang");
  expect(await of("Giang", "Học tập")).toHaveTextContent("Chỉ học một học kỳ: Toán");
  expect(await of("Giang", "Rèn luyện")).toHaveTextContent("Chưa có (thiếu học kỳ I)");
  expect(await of("Giang", "Kết quả")).toHaveTextContent(/^Chưa xét được$/);
  expect(within(unknown).queryByText("Danh hiệu")).not.toBeInTheDocument();
  expect(unknown).not.toHaveTextContent("Chờ xét lại");

  expect(await of("Hà", "Số buổi nghỉ")).toHaveTextContent("Chưa tính được");
  expect(await of("Hà", "Kết quả")).toHaveTextContent(
    "Chưa xét được: quy định đánh giá thiếu điều kiện lên lớp",
  );
  expect(await of("Hà", "Danh hiệu")).toHaveTextContent(
    "Chưa xét được: quy định đánh giá thiếu danh hiệu",
  );

  const left = await row("Khôi");
  expect(left).toHaveTextContent("Rời lớp ngày 01/02/2027");
  expect(within(left).queryByRole("group")).not.toBeInTheDocument();
  expect(within(left).queryByRole("button")).not.toBeInTheDocument();
});

const AVERAGE = (over: Record<string, unknown> = {}) => ({
  value: null,
  result: null,
  state: "final",
  missing: [],
  carried: false,
  reason: null,
  ...over,
});

test("a row opens the student's averages per subject", async () => {
  await open({
    results: shows(
      RESULTS({
        is_last_term: true,
        subjects: [
          subject(1, "Toán"),
          subject(2, "Thể dục"),
          subject(3, "Ngữ văn", "draft"),
          subject(4, "Vật lí", "no_load", null),
        ],
        students: [
          STUDENT(1, "An", {
            year: YEAR(),
            averages: [
              {
                subject: 1,
                semester: AVERAGE({ value: 7.5 }),
                year: AVERAGE({ value: 8 }),
              },
              {
                subject: 2,
                semester: AVERAGE({ result: "pass" }),
                year: AVERAGE({ result: "fail", state: "provisional" }),
              },
              {
                subject: 3,
                semester: AVERAGE({ state: "missing", missing: [{ kind: "mid_term", index: 1 }] }),
                year: AVERAGE({ state: "unavailable", reason: "terms" }),
              },
              { subject: 4, semester: null, year: null },
            ],
          }),
        ],
      }),
    ),
  });
  const an = await row("An");
  const toggle = within(an).getByRole("button", { name: "An" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(within(an).queryByRole("table")).not.toBeInTheDocument();
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  const table = within(an).getByRole("table", { name: "Điểm trung bình của An" });
  expect(
    within(table)
      .getAllByRole("row")
      .map((r) => [...r.children].map((cell) => cell.textContent)),
  ).toEqual([
    ["Môn", "HK II", "Cả năm"],
    ["Toán", "7,5", "8,0"],
    ["Thể dục", "Đạt", "Chưa đạt tạm"],
    ["Ngữ văn", "—Thiếu điểm GK", "—"],
    ["Vật lí", "—Chưa nhập số tiết", "—"],
  ]);
  fireEvent.click(toggle);
  expect(within(an).queryByRole("table")).not.toBeInTheDocument();
});

test("a year that is not two terms has no year column", async () => {
  const year = AVERAGE({ state: "unavailable", reason: "terms" });
  await open({
    results: shows(
      RESULTS({
        is_last_term: true,
        students: [
          STUDENT(1, "An", {
            averages: [
              { subject: 1, semester: AVERAGE({ value: 9 }), year },
              { subject: 2, semester: AVERAGE({ result: "pass" }), year },
            ],
          }),
        ],
      }),
    ),
  });
  const an = await row("An");
  fireEvent.click(within(an).getByRole("button", { name: "An" }));
  expect(
    within(an)
      .getAllByRole("columnheader")
      .map((h) => h.textContent),
  ).toEqual(["Môn", "HK II"]);
});

test("before the last term a row opens the semester's averages alone", async () => {
  await open({
    results: shows(
      RESULTS({
        students: [
          STUDENT(1, "An", {
            averages: [{ subject: 1, semester: AVERAGE({ value: 9 }), year: null }],
          }),
        ],
      }),
    ),
  });
  const an = await row("An");
  fireEvent.click(within(an).getByRole("button", { name: "An" }));
  expect(
    within(an)
      .getAllByRole("columnheader")
      .map((h) => h.textContent),
  ).toEqual(["Môn", "HK II"]);
});

test("a class without students says so", async () => {
  await open({ results: shows(RESULTS({ students: [] })) });
  expect(await screen.findByText("Lớp chưa có học sinh trong học kỳ này.")).toBeInTheDocument();
});

test("a year without terms says so, and asks for no results", async () => {
  const { calls } = await open({ head: { status: 200, body: HEAD({ term: null, terms: [] }) } });
  expect(await screen.findByText("Năm học của lớp chưa có học kỳ nào.")).toBeInTheDocument();
  expect(screen.queryByText("Đang tải…")).not.toBeInTheDocument();
  expect(asked(calls)).toEqual([]);
});

test("loading shows until the results come", async () => {
  let answer: (reply: Reply) => void = () => {};
  const { calls } = await open({
    results: () =>
      new Promise<Reply>((resolve) => {
        answer = resolve;
      }),
  });
  await waitFor(() => expect(asked(calls)).toHaveLength(1));
  expect(screen.getByText("Đang tải…")).toBeInTheDocument();
  answer({ status: 200, body: RESULTS() });
  await row("An");
  expect(screen.queryByText("Đang tải…")).not.toBeInTheDocument();
});

test.each([
  ["the class's terms", { head: { status: 403 } }],
  ["the results", { results: () => ({ status: 500 }) }],
])(
  "a failure to load %s is said",
  async (_what, over) => {
    await open(over);
    await waitFor(
      () => expect(screen.getByRole("alert")).toHaveTextContent("Không tải được kết quả lớp."),
      { timeout: 10_000 },
    );
    expect(screen.queryByText("Đang tải…")).not.toBeInTheDocument();
  },
  15_000,
);

test("each class of the lock list links to its results of the term", async () => {
  await renderApp("/semester-locks", (r) => {
    const { pathname } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: BOARD };
    if (pathname === "/api/setup/terms/")
      return {
        status: 200,
        body: [{ ...TERMS[0], school_year: 1, starts_on: "2020-09-01", ends_on: "2021-01-15" }],
      };
    if (pathname === "/api/setup/school-years/") return { status: 200, body: [] };
    if (pathname === "/api/setup/semester-locks/")
      return {
        status: 200,
        body: [
          {
            school_class: 5,
            class_name: "7A",
            locked: false,
            closed: false,
            can: [],
            unrated: 0,
            subjects: [],
            steps: [],
          },
        ],
      };
  });
  expect(await screen.findByRole("link", { name: "Kết quả lớp 7A" })).toHaveAttribute(
    "href",
    "/classes/5/results?term=1",
  );
});

test("a homeroom teacher's home links to the class results", async () => {
  await renderApp("/", (r) => {
    const { pathname } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: HOMEROOM };
    if (pathname === "/api/setup/timetable/mine/") return { status: 200, body: [] };
    if (pathname === "/api/setup/conduct/") return { status: 200, body: HEAD() };
  });
  expect(await screen.findByRole("link", { name: "Kết quả lớp chủ nhiệm" })).toHaveAttribute(
    "href",
    "/classes/5/results",
  );
});

test("the conduct sheet links to the class results of its term", async () => {
  await renderApp("/classes/5/conduct?term=1", (r) => {
    const { pathname } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: HOMEROOM };
    if (pathname === "/api/setup/conduct/") return { status: 200, body: HEAD({ term: 1 }) };
  });
  expect(await screen.findByRole("link", { name: "Kết quả lớp" })).toHaveAttribute(
    "href",
    "/classes/5/results?term=1",
  );
});

const SCHEMES = [
  { id: 7, name: "Học bổng", period: "semester" },
  { id: 8, name: "Khen thưởng", period: "year" },
];
const INTERNAL = (scheme: number, level: string | null, state = "final") => ({
  scheme,
  level,
  state,
});

test("the School's own results stand apart from the official ones, each scheme by name", async () => {
  await open({
    results: shows(
      RESULTS({
        is_last_term: true,
        schemes: SCHEMES,
        students: [
          STUDENT(1, "An", {
            year: YEAR(),
            internal: [INTERNAL(7, "Khá giỏi"), INTERNAL(8, null)],
          }),
          STUDENT(2, "Bình", {
            internal: [INTERNAL(7, null, "insufficient")],
          }),
          STUDENT(3, "Chi", { internal: [INTERNAL(7, null, "unavailable")] }),
        ],
      }),
    ),
  });
  const own = async (name: string) =>
    within(await row(name)).getByRole("group", { name: "Nội bộ (của trường)" });
  const found = (group: HTMLElement) =>
    within(group)
      .getAllByRole("term")
      .map((term) => [term.textContent, term.nextElementSibling?.textContent]);
  expect(found(await own("An"))).toEqual([
    ["Học bổngHK II", "Khá giỏi"],
    ["Khen thưởngCả năm", "Không đạt mức nào"],
  ]);
  expect(found(await own("Bình"))).toEqual([["Học bổngHK II", "Chưa đủ dữ liệu"]]);
  expect(found(await own("Chi"))).toEqual([["Học bổngHK II", "Chưa xét được"]]);
  // The official groups hold no scheme.
  const an = await row("An");
  for (const group of ["HK II", "Cả năm"])
    expect(within(an).getByRole("group", { name: group })).not.toHaveTextContent("Học bổng");
});

test.each([
  ["a member who may not see them", {}],
  ["a School with no scheme", { schemes: [], students: [STUDENT(1, "An", { internal: [] })] }],
  [
    "a student with no result of any",
    { schemes: SCHEMES, students: [STUDENT(1, "An", { internal: [] })] },
  ],
])("no internal group for %s", async (_, over) => {
  await open({ results: shows(RESULTS(over)) });
  await row("An");
  expect(screen.queryByText("Nội bộ (của trường)")).not.toBeInTheDocument();
});
