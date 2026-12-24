import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { schoolClock } from "@/lib/timetable";
import { later } from "./grading-fixtures";
import { ME, renderApp } from "./render-app";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const AN = { id: 11, name: "Nguyễn An", class_name: "7A", left: false };
const BINH = { id: 12, name: "Nguyễn Bình", class_name: "9B", left: false };

const PERIOD = {
  session: "morning",
  number: 1,
  starts_at: "07:00:00",
  ends_at: "07:45:00",
  subject_name: "Toán",
  teacher_name: "Cô Lan",
  room_name: "P101",
  status: "late",
};

const DAY: Record<number, unknown> = {
  11: {
    on: "2026-11-26",
    periods: [
      PERIOD,
      {
        ...PERIOD,
        number: 2,
        starts_at: "07:50:00",
        ends_at: "08:35:00",
        subject_name: "Ngữ văn",
        status: null,
      },
    ],
  },
  12: {
    on: "2026-11-26",
    periods: [{ ...PERIOD, subject_name: "Hoá học", status: "absent_unexcused" }],
  },
};

const SCORES: Record<number, unknown> = {
  11: {
    term: 1,
    term_name: "Học kỳ I",
    gradebooks: [
      {
        subject_name: "Toán",
        class_name: "7A",
        columns: [
          { kind: "regular", index: 1, value: 8.5, result: null, changed_after_release: false },
          { kind: "mid_term", index: 1, value: 7, result: null, changed_after_release: true },
        ],
      },
    ],
  },
  12: {
    term: 1,
    term_name: "Học kỳ I",
    gradebooks: [
      {
        subject_name: "Thể dục",
        class_name: "9B",
        columns: [
          { kind: "regular", index: 1, value: null, result: "pass", changed_after_release: false },
        ],
      },
    ],
  },
};

const NOTICE = {
  id: 1,
  title: "Họp phụ huynh cuối kỳ",
  body: "…",
  sent_at: "2026-11-20T01:00:00Z",
  sender_name: "Cô Hiệu trưởng",
  audience: "school",
  read_at: null,
};

const math = (value: number) => ({ subject_name: "Toán", value, result: null });
const PE = { subject_name: "Thể dục", value: null, result: "pass" };
const TERMS = [
  { id: 1, name: "Học kỳ I", locked: true },
  { id: 2, name: "Học kỳ II", locked: true },
];
const SEMESTER = {
  learning: "good",
  conduct: "fair",
  conduct_comment: "Chăm ngoan, hay giúp bạn",
  averages: [math(8.5), PE],
};
const YEAR = {
  learning: "pass",
  conduct: "good",
  absent_sessions: 3,
  promotion: "promoted",
  award: "good",
  averages: [math(8), PE],
};
/** `children/<id>/results/` for a term of a year whose last term is Học kỳ II. */
const RESULTS = (over: Record<string, unknown> = {}) => ({
  term: 1,
  term_name: "Học kỳ I",
  terms: [TERMS[0], { ...TERMS[1], locked: false }],
  locked: true,
  semester: SEMESTER,
  year: null,
  ...over,
});
const LAST = { term: 2, term_name: "Học kỳ II", terms: TERMS };
/** Học kỳ II as answered before its lock. */
const SECOND_OPEN = RESULTS({ term: 2, term_name: "Học kỳ II", locked: false, semester: null });
const NOT_LOCKED = RESULTS({
  terms: TERMS.map((t) => ({ ...t, locked: false })),
  locked: false,
  semester: null,
});
const CARD = {
  id: 5,
  school_year: "2025-2026",
  class_name: "6A",
  issued_on: "2026-05-30",
  has_file: true,
};
const COMPLETING = "Nhà trường đang hoàn tất kết quả";

type Portal = {
  me?: unknown;
  children?: unknown[];
  leaveChildren?: unknown[];
  leaveChildrenStatus?: number;
  day?: Record<number, unknown>;
  scores?: Record<number, unknown>;
  /** By child, and by `?term=` as "11?term=2"; a status alone is a failure. */
  results?: Record<string, unknown>;
  cards?: Record<number, unknown>;
  pdf?: number;
  notices?: unknown[];
};

/** The portal API: children, their day and scores, the leave children and received notices. */
function portalApi(p: Portal = {}) {
  return (r: Request) => {
    const { pathname, search } = new URL(r.url);
    const id = Number(pathname.split("/").at(-3));
    if (pathname === "/api/auth/me/") return { status: 200, body: p.me ?? ME };
    if (pathname === "/api/portal/children/")
      return { status: 200, body: p.children ?? [AN, BINH] };
    if (pathname.endsWith("/today/")) return { status: 200, body: (p.day ?? DAY)[id] };
    if (pathname.endsWith("/scores/")) return { status: 200, body: (p.scores ?? SCORES)[id] };
    if (pathname.endsWith("/results/")) {
      const body = (p.results ?? {})[`${id}${search}`] ?? NOT_LOCKED;
      return typeof body === "number" ? { status: body } : { status: 200, body };
    }
    if (pathname.endsWith("/report-cards/")) {
      const body = p.cards?.[id] ?? [];
      return typeof body === "number" ? { status: body } : { status: 200, body };
    }
    if (pathname.endsWith("/pdf/")) return { status: p.pdf ?? 200, body: "%PDF" };
    if (pathname === "/api/setup/leave-requests/children/")
      return { status: p.leaveChildrenStatus ?? 200, body: p.leaveChildren ?? [AN, BINH] };
    if (pathname === "/api/setup/leave-requests/") return { status: 200, body: [] };
    if (pathname === "/api/setup/notices/") return { status: 200, body: p.notices ?? [NOTICE] };
    if (pathname === "/api/setup/timetable/mine/") return { status: 200, body: [] };
  };
}

test("a Guardian with two children switches between them with pills", async () => {
  await renderApp("/guardian", portalApi());
  const today = await screen.findByRole("list", { name: "Các tiết hôm nay" });
  expect(await within(today).findByText("Muộn")).toBeInTheDocument();
  expect(within(today).getByText("Chưa điểm danh")).toBeInTheDocument();
  const scores = await screen.findByRole("region", { name: "Điểm mới" });
  expect(await within(scores).findByText("8,5")).toBeInTheDocument();
  expect(within(scores).getByText("đã sửa")).toBeInTheDocument();
  expect(screen.getByRole("radio", { name: "Nguyễn An" })).toBeChecked();
  expect(screen.getByRole("heading", { name: "Đơn xin nghỉ" })).toBeInTheDocument();

  fireEvent.click(screen.getByRole("radio", { name: "Nguyễn Bình" }));
  expect(await screen.findByText("Vắng không phép")).toBeInTheDocument();
  expect(await screen.findByText("Đạt")).toBeInTheDocument();
  expect(screen.queryByText("8,5")).not.toBeInTheDocument();
});

test("a Preschool child has one mark of the day, and no scores, results, report cards or their transfer", async () => {
  const day = (status: string | null, arrived_at: string | null) => ({
    on: "2026-11-26",
    periods: [],
    day_attendance: { status, arrived_at },
  });
  const BONG = { id: 13, name: "Bông", class_name: "Mầm", left: false };
  await renderApp(
    "/guardian",
    portalApi({
      me: {
        ...ME,
        capabilities: [
          {
            action: "transfer_consent.give",
            scopes: [{ kind: "linked", access: "write", students: [11, 13, 14] }],
          },
        ],
      },
      children: [AN, BONG, { ...BONG, id: 14, name: "Cún" }],
      day: { ...DAY, 13: day("present", "07:15:00"), 14: day(null, null) },
    }),
  );
  expect(await screen.findByRole("region", { name: "Điểm mới" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Chuyển học bạ" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("radio", { name: "Bông" }));
  const today = await screen.findByRole("region", { name: "Hôm nay" });
  expect(await within(today).findByText("Có mặt, đến lúc 07:15")).toBeInTheDocument();
  expect(within(today).queryByText("Hôm nay không có tiết học nào.")).not.toBeInTheDocument();
  for (const name of ["Điểm mới", "Kết quả học kỳ", "Học bạ", "Chuyển học bạ"])
    expect(screen.queryByRole("heading", { name })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("radio", { name: "Cún" }));
  expect(await within(today).findByText("Chưa điểm danh")).toBeInTheDocument();
});

const results = () => screen.findByRole("region", { name: "Kết quả học kỳ" });
const cards = () => screen.findByRole("region", { name: "Học bạ" });
/** What a term of a titled list says. */
const value = (group: HTMLElement, term: string) =>
  within(group).getByText(term, { selector: "dt" }).nextElementSibling;

test("a locked semester shows its ratings in words, the comment and the averages", async () => {
  await renderApp("/guardian", portalApi({ children: [AN], results: { 11: RESULTS() } }));
  const semester = await within(await results()).findByRole("group", { name: "Học kỳ I" });
  expect(value(semester, "Học tập")).toHaveTextContent(/^Tốt$/);
  expect(value(semester, "Rèn luyện")).toHaveTextContent(/^Khá$/);
  expect(value(semester, "Nhận xét")).toHaveTextContent("Chăm ngoan, hay giúp bạn");
  const averages = within(await results()).getByRole("group", { name: "Trung bình môn Học kỳ I" });
  expect(value(averages, "Toán")).toHaveTextContent(/^8,5$/);
  expect(value(averages, "Thể dục")).toHaveTextContent(/^Đạt$/);
  expect(within(await results()).queryByRole("group", { name: /[Cc]ả năm/ })).toBeNull();
});

test("the last term adds the year, its promotion and its award", async () => {
  const { calls } = await renderApp(
    "/guardian",
    portalApi({ children: [AN], results: { 11: RESULTS({ ...LAST, year: YEAR }) } }),
  );
  const year = await within(await results()).findByRole("group", { name: "Cả năm" });
  expect(value(year, "Học tập")).toHaveTextContent(/^Đạt$/);
  expect(value(year, "Rèn luyện")).toHaveTextContent(/^Tốt$/);
  expect(value(year, "Số buổi nghỉ tại trường")).toHaveTextContent(/^3$/);
  expect(value(year, "Kết quả")).toHaveTextContent(/^Được lên lớp$/);
  expect(value(year, "Danh hiệu")).toHaveTextContent(/^Học sinh Giỏi$/);
  const averages = within(await results()).getByRole("group", { name: "Trung bình môn cả năm" });
  expect(value(averages, "Toán")).toHaveTextContent(/^8,0$/);
  // One request: the term shown first is the server's choice.
  expect(calls.filter((r) => r.url.includes("/results/"))).toHaveLength(1);
});

test("another term is chosen from those of the year, and one not locked says when it shows", async () => {
  await renderApp(
    "/guardian",
    portalApi({
      children: [AN],
      results: {
        11: RESULTS(),
        "11?term=1": RESULTS(),
        "11?term=2": SECOND_OPEN,
      },
    }),
  );
  const choice = await screen.findByRole("combobox", { name: "Học kỳ" });
  expect(choice).toHaveDisplayValue("Học kỳ I");
  expect(
    within(choice)
      .getAllByRole("option")
      .map((o) => o.textContent),
  ).toEqual(["Học kỳ I", "Học kỳ II (chưa khóa)"]);
  fireEvent.change(choice, { target: { value: "2" } });
  expect(
    await screen.findByText("Kết quả học kỳ II sẽ hiện khi nhà trường khóa học kỳ."),
  ).toBeInTheDocument();
  expect(choice).toHaveDisplayValue("Học kỳ II (chưa khóa)");
  expect(screen.queryByText("Chăm ngoan, hay giúp bạn")).not.toBeInTheDocument();
  fireEvent.change(choice, { target: { value: "1" } });
  expect(await screen.findByText("Chăm ngoan, hay giúp bạn")).toBeInTheDocument();
});

test("the terms to choose from are those of the latest answer read", async () => {
  await renderApp(
    "/guardian",
    portalApi({
      children: [AN],
      // Locked between the two reads.
      results: { 11: RESULTS(), "11?term=2": RESULTS({ ...LAST, year: YEAR }) },
    }),
  );
  const choice = await screen.findByRole("combobox", { name: "Học kỳ" });
  fireEvent.change(choice, { target: { value: "2" } });
  expect(await screen.findByRole("group", { name: "Cả năm" })).toBeInTheDocument();
  expect(choice).toHaveDisplayValue("Học kỳ II");
});

test("what the School is still completing is said without naming a subject", async () => {
  const open = { learning: null, conduct: null, averages: [] };
  await renderApp(
    "/guardian",
    portalApi({
      children: [AN],
      results: {
        11: RESULTS({
          ...LAST,
          semester: { ...open, conduct_comment: "" },
          year: { ...open, absent_sessions: null, promotion: null, award: null },
        }),
      },
    }),
  );
  const semester = await within(await results()).findByRole("group", { name: "Học kỳ II" });
  const year = within(await results()).getByRole("group", { name: "Cả năm" });
  for (const group of [semester, year])
    for (const term of ["Học tập", "Rèn luyện"])
      expect(value(group, term)).toHaveTextContent(COMPLETING);
  expect(value(year, "Kết quả")).toHaveTextContent(COMPLETING);
  expect(value(year, "Số buổi nghỉ tại trường")).toHaveTextContent("Chưa tính được");
  for (const absent of ["Nhận xét", "Danh hiệu"])
    expect(within(await results()).queryByText(absent)).not.toBeInTheDocument();
  expect(within(await results()).queryByRole("group", { name: /^Trung bình/ })).toBeNull();
});

test("rules that give no promotion or award read as results being completed", async () => {
  const year = { ...YEAR, promotion: "unavailable", award: "unavailable" };
  await renderApp(
    "/guardian",
    portalApi({ children: [AN], results: { 11: RESULTS({ ...LAST, year }) } }),
  );
  const group = await within(await results()).findByRole("group", { name: "Cả năm" });
  for (const term of ["Kết quả", "Danh hiệu"])
    expect(value(group, term)).toHaveTextContent(COMPLETING);
});

test("a last term without its year, or a locked term without results, says so", async () => {
  await renderApp(
    "/guardian",
    portalApi({
      results: { 11: RESULTS(LAST), 12: RESULTS({ semester: null }) },
    }),
  );
  const year = await within(await results()).findByRole("group", { name: "Cả năm" });
  expect(year).toHaveTextContent(COMPLETING);
  expect(within(year).queryByText("Học tập")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("radio", { name: "Nguyễn Bình" }));
  await waitFor(() => expect(year).not.toBeInTheDocument());
  expect(await within(await results()).findByText(`${COMPLETING}.`)).toBeInTheDocument();
});

const TRAIT = (group: string, name: string, level: string) => ({ code: name, group, name, level });
/** Both checkpoints of a Primary term, the first rated in part. */
const TRAITS = {
  mid_term: {
    levels: [TRAIT("quality", "Nhân ái", "met")],
    qualities_comment: "",
    competencies_comment: "Cần đọc thêm\nở nhà",
  },
  end_term: {
    levels: [
      TRAIT("quality", "Yêu nước", "good"),
      TRAIT("quality", "Nhân ái", "met"),
      TRAIT("general_competency", "Tự chủ và tự học", "needs_effort"),
      TRAIT("specific_competency", "Ngôn ngữ", "good"),
    ],
    qualities_comment: "Lễ phép với thầy cô",
    competencies_comment: "",
  },
};
const PRIMARY_SEMESTER = {
  comments: [{ subject_name: "Tiếng Việt", comment: "Đọc trôi chảy" }],
  traits: TRAITS,
};
const PRIMARY_YEAR = {
  rating: "well_done",
  completion: "promoted",
  award: "outstanding",
  absent_sessions: 2,
};
/** As `RESULTS`, of a term the child ended in a Primary class. */
const PRIMARY = (over: Record<string, unknown> = {}) =>
  RESULTS({ form: "primary", semester: PRIMARY_SEMESTER, ...over });
const CELL = { index: 1, value: null, result: null, changed_after_release: false };
const PRIMARY_SCORES = {
  term: 1,
  term_name: "Học kỳ I",
  gradebooks: [
    {
      form: "primary",
      subject_name: "Tiếng Việt",
      class_name: "4A",
      columns: [
        { ...CELL, kind: "mid_level", result: "well_done" },
        { ...CELL, kind: "mid_test", value: 8, changed_after_release: true },
        { ...CELL, kind: "end_level", result: "not_done" },
        { ...CELL, kind: "end_test" },
      ],
    },
  ],
};

test("a Primary child's released columns read in words a Guardian knows", async () => {
  await renderApp("/guardian", portalApi({ children: [AN], scores: { 11: PRIMARY_SCORES } }));
  const scores = await screen.findByRole("region", { name: "Điểm mới" });
  await within(scores).findByText("Tiếng Việt");
  expect(value(scores, "Mức đạt được giữa kỳ")).toHaveTextContent(/^Hoàn thành tốt$/);
  expect(value(scores, "Điểm kiểm tra giữa kỳ")).toHaveTextContent(/^8 ?đã sửa$/);
  expect(value(scores, "Mức đạt được cuối kỳ")).toHaveTextContent(/^Chưa hoàn thành$/);
  // Not said to be missing: a result carried from another School is blank here too.
  expect(value(scores, "Điểm kiểm tra cuối kỳ")).toHaveTextContent(/^–$/);
});

test("a locked Primary semester shows its comments, then the traits of each checkpoint", async () => {
  await renderApp("/guardian", portalApi({ children: [AN], results: { 11: PRIMARY() } }));
  const comments = await within(await results()).findByRole("group", {
    name: "Nhận xét các môn Học kỳ I",
  });
  expect(within(comments).getByRole("listitem")).toHaveTextContent(/^Tiếng Việt ?Đọc trôi chảy$/);
  expect(
    within(await results())
      .getAllByRole("group")
      .map((g) => g.firstElementChild?.textContent),
  ).toEqual([
    "Nhận xét các môn Học kỳ I",
    "Phẩm chất giữa học kỳ",
    "Năng lực giữa học kỳ",
    "Phẩm chất cuối học kỳ",
    "Năng lực cuối học kỳ",
  ]);
  const group = async (name: string) => within(await results()).getByRole("group", { name });
  const qualities = await group("Phẩm chất cuối học kỳ");
  expect(value(qualities, "Yêu nước")).toHaveTextContent(/^Tốt$/);
  expect(value(qualities, "Nhân ái")).toHaveTextContent(/^Đạt$/);
  expect(qualities).toHaveTextContent("Nhận xét: Lễ phép với thầy cô");
  const competencies = await group("Năng lực cuối học kỳ");
  expect(value(competencies, "Tự chủ và tự học")).toHaveTextContent(/^Cần cố gắng$/);
  expect(value(competencies, "Ngôn ngữ")).toHaveTextContent(/^Tốt$/);
  expect(competencies).not.toHaveTextContent("Nhận xét");
  // Only what needs effort is marked.
  expect(within(competencies).getByText("Cần cố gắng")).toHaveClass("font-semibold");
  expect(within(competencies).getByText("Tốt")).not.toHaveClass("font-semibold");
  expect(within(await results()).queryByRole("group", { name: "Cả năm" })).toBeNull();
});

test("a trait not rated is not named; a group with none says so and keeps its comment", async () => {
  const end_term = { ...TRAITS.end_term, levels: [], qualities_comment: "" };
  const semester = { ...PRIMARY_SEMESTER, traits: { ...TRAITS, end_term } };
  await renderApp(
    "/guardian",
    portalApi({ children: [AN], results: { 11: PRIMARY({ semester }) } }),
  );
  const qualities = await within(await results()).findByRole("group", {
    name: "Phẩm chất giữa học kỳ",
  });
  expect(within(qualities).getAllByRole("term")).toHaveLength(1);
  expect(qualities).not.toHaveTextContent("Chưa có");
  const competencies = within(await results()).getByRole("group", {
    name: "Năng lực giữa học kỳ",
  });
  expect(within(competencies).queryAllByRole("term")).toHaveLength(0);
  expect(competencies).toHaveTextContent("Chưa có đánh giá năng lực giữa học kỳ.");
  expect(competencies).toHaveTextContent("Nhận xét: Cần đọc thêm ở nhà");
  const uncommented = within(await results()).getByRole("group", { name: "Phẩm chất cuối học kỳ" });
  expect(uncommented).toHaveTextContent("Chưa có đánh giá phẩm chất cuối học kỳ.");
  expect(uncommented).not.toHaveTextContent("Nhận xét");
});

test("another Primary term is drawn afresh, not over the last one", async () => {
  await renderApp(
    "/guardian",
    portalApi({
      children: [AN],
      results: {
        11: PRIMARY({ terms: TERMS }),
        "11?term=1": PRIMARY({ terms: TERMS }),
        "11?term=2": PRIMARY({ ...LAST, year: PRIMARY_YEAR }),
      },
    }),
  );
  const choice = await screen.findByRole("combobox", { name: "Học kỳ" });
  const choose = (term: string) => fireEvent.change(choice, { target: { value: term } });
  choose("2");
  await screen.findByText("Nhận xét các môn Học kỳ II");
  choose("1");
  const first = await screen.findByRole("group", { name: "Phẩm chất cuối học kỳ" });
  choose("2"); // read before: shown at once, with no "Đang tải…" between
  await screen.findByText("Nhận xét các môn Học kỳ II");
  expect(first).not.toBeInTheDocument();
});

test("a student now in Lower Secondary reads who gets the results of their Primary term", async () => {
  // Locked with no results in the Primary form: the answer only to the student's own account.
  await renderApp(
    "/guardian",
    portalApi({ children: [AN], results: { 11: PRIMARY({ semester: null }) } }),
  );
  expect(
    await within(await results()).findByText("Kết quả bậc Tiểu học được gửi cho phụ huynh."),
  ).toBeInTheDocument();
  expect(await results()).not.toHaveTextContent(COMPLETING);
});

test("a locked Primary semester with nothing written says so, and not that it is awaited", async () => {
  const semester = { comments: [], traits: { mid_term: null, end_term: TRAITS.end_term } };
  await renderApp(
    "/guardian",
    portalApi({ children: [AN], results: { 11: PRIMARY({ semester }) } }),
  );
  const region = await results();
  expect(await within(region).findByText("Chưa có nhận xét môn học nào.")).toBeInTheDocument();
  expect(
    within(region).getByText("Chưa có đánh giá phẩm chất và năng lực giữa học kỳ."),
  ).toBeInTheDocument();
  expect(within(region).queryByText(/cuối học kỳ\.$/)).not.toBeInTheDocument();
  expect(region).not.toHaveTextContent(COMPLETING);
});

test("a Primary semester not locked says when its results show, and nothing of them", async () => {
  await renderApp(
    "/guardian",
    portalApi({ children: [AN], results: { 11: { ...NOT_LOCKED, form: "primary" } } }),
  );
  expect(
    await screen.findByText("Kết quả học kỳ I sẽ hiện khi nhà trường khóa học kỳ."),
  ).toBeInTheDocument();
  expect(within(await results()).queryByRole("group")).toBeNull();
  expect(await results()).not.toHaveTextContent(/Chưa có|hoàn tất/);
});

test("the last Primary term adds the year: rating, completion and award", async () => {
  await renderApp(
    "/guardian",
    portalApi({ children: [AN], results: { 11: PRIMARY({ ...LAST, year: PRIMARY_YEAR }) } }),
  );
  const year = await within(await results()).findByRole("group", { name: "Cả năm" });
  expect(value(year, "Đánh giá cả năm")).toHaveTextContent(/^Hoàn thành tốt$/);
  expect(value(year, "Số buổi nghỉ tại trường")).toHaveTextContent(/^2$/);
  expect(value(year, "Kết quả")).toHaveTextContent(/^Được lên lớp$/);
  expect(value(year, "Danh hiệu")).toHaveTextContent(
    /^Học sinh Tiêu biểu hoàn thành tốt trong học tập và rèn luyện$/,
  );
});

test.each([
  ["no year yet", null, ["Kết quả"]],
  [
    "a year without its rating",
    { ...PRIMARY_YEAR, rating: null, completion: null, award: null },
    ["Đánh giá cả năm", "Kết quả"],
  ],
  [
    "rules that give no completion or award",
    { ...PRIMARY_YEAR, completion: "unavailable", award: "unavailable" },
    ["Kết quả", "Danh hiệu"],
  ],
])("a last Primary term with %s reads as being completed", async (_, year, open) => {
  await renderApp(
    "/guardian",
    portalApi({ children: [AN], results: { 11: PRIMARY({ ...LAST, year }) } }),
  );
  const group = await within(await results()).findByRole("group", { name: "Cả năm" });
  for (const term of open) expect(value(group, term)).toHaveTextContent(COMPLETING);
  // Null is an award not decided too: it is not said to be none.
  if (!year?.award) expect(within(group).queryByText("Danh hiệu")).not.toBeInTheDocument();
});

test("two children of two forms: switching leaves nothing of the other", async () => {
  await renderApp(
    "/guardian",
    portalApi({
      scores: { ...SCORES, 11: PRIMARY_SCORES },
      results: {
        11: PRIMARY(),
        "11?term=2": PRIMARY({ ...LAST, year: PRIMARY_YEAR }),
        12: RESULTS(),
      },
    }),
  );
  const primary = [
    "Đánh giá cả năm",
    "Đọc trôi chảy",
    "Phẩm chất cuối học kỳ",
    "Mức đạt được giữa kỳ",
  ];
  const secondary = ["Rèn luyện", "Trung bình môn Học kỳ I", "TX1"];
  fireEvent.change(await screen.findByRole("combobox", { name: "Học kỳ" }), {
    target: { value: "2" },
  });
  await screen.findByText("Đánh giá cả năm");
  for (const text of primary) expect(await screen.findByText(text)).toBeInTheDocument();

  fireEvent.click(screen.getByRole("radio", { name: "Nguyễn Bình" }));
  for (const text of secondary) expect(await screen.findByText(text)).toBeInTheDocument();
  for (const text of primary) expect(screen.queryByText(text)).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("radio", { name: "Nguyễn An" }));
  expect(await screen.findByText("Đọc trôi chảy")).toBeInTheDocument();
  expect(await screen.findByText("Mức đạt được giữa kỳ")).toBeInTheDocument();
  for (const text of [...secondary, "Đánh giá cả năm"])
    expect(screen.queryByText(text)).not.toBeInTheDocument();
});

test("a child who changed Level inside the year sees each term in its own form", async () => {
  await renderApp(
    "/guardian",
    portalApi({
      children: [AN],
      results: { 11: RESULTS({ ...LAST, year: YEAR }), "11?term=1": PRIMARY({ terms: TERMS }) },
    }),
  );
  expect(await screen.findByText("Trung bình môn cả năm")).toBeInTheDocument();
  fireEvent.change(screen.getByRole("combobox", { name: "Học kỳ" }), { target: { value: "1" } });
  expect(await screen.findByText("Đọc trôi chảy")).toBeInTheDocument();
  expect(screen.queryByText("Trung bình môn cả năm")).not.toBeInTheDocument();
});

test("a year without terms says so", async () => {
  const none = RESULTS({ term: null, term_name: null, terms: [], locked: false, semester: null });
  await renderApp("/guardian", portalApi({ children: [AN], results: { 11: none } }));
  expect(
    await within(await results()).findByText("Năm học này chưa có học kỳ nào."),
  ).toBeInTheDocument();
  expect(screen.queryByRole("combobox", { name: "Học kỳ" })).not.toBeInTheDocument();
});

/** The names of the files the page saves from here on. */
function savedFiles() {
  const saved: string[] = [];
  URL.createObjectURL = vi.fn(() => "blob:file");
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push(this.download);
  });
  return saved;
}

test("each issued card has its PDF, and one not built yet says so", async () => {
  const saved = savedFiles();
  const older = { ...CARD, id: 4, school_year: "2024-2025", class_name: "5B", has_file: false };
  const { calls } = await renderApp(
    "/guardian",
    // A name with what a file system refuses.
    portalApi({ children: [{ ...AN, name: 'Lê "Bi" Ân/Đào' }], cards: { 11: [CARD, older] } }),
  );
  const rows = await within(await cards()).findAllByRole("listitem");
  const [first, second] = rows as [HTMLElement, HTMLElement];
  expect(first).toHaveTextContent("Năm học 2025-2026");
  expect(first).toHaveTextContent("Lớp 6A · Phát hành ngày 30/05/2026");
  expect(second).toHaveTextContent("Chưa có tệp PDF. Nhà trường tạo tệp xong thì bạn tải được.");
  expect(within(second).queryByRole("button")).not.toBeInTheDocument();
  fireEvent.click(within(first).getByRole("button", { name: "Tải PDF học bạ năm học 2025-2026" }));
  await waitFor(() => expect(saved).toEqual(["report-card-Lê -Bi- Ân-Đào-2025-2026.pdf"]));
  expect(calls.map((r) => new URL(r.url).pathname)).toContain(
    "/api/portal/children/11/report-cards/5/pdf/",
  );
});

test("a PDF that answers after its child was left is not saved", async () => {
  const saved = savedFiles();
  const api = portalApi({ cards: { 11: [CARD] } });
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const { queryClient } = await renderApp("/guardian", async (r) => {
    if (r.url.endsWith("/pdf/")) await held;
    return api(r);
  });
  fireEvent.click(await screen.findByRole("button", { name: /^Tải PDF/ }));
  await waitFor(() => expect(queryClient.isMutating()).toBe(1));
  fireEvent.click(screen.getByRole("radio", { name: "Nguyễn Bình" }));
  answer();
  await waitFor(() => expect(queryClient.isMutating()).toBe(0));
  expect(saved).toEqual([]);
});

test.each([
  [404, "Không còn tải được học bạ này. Tải lại trang để xem."],
  [500, "Không kết nối được máy chủ."],
])("a failed download (%i) says why beside its button", async (pdf, words) => {
  await renderApp("/guardian", portalApi({ children: [AN], cards: { 11: [CARD] }, pdf }));
  const button = await screen.findByRole("button", { name: /^Tải PDF/ });
  fireEvent.click(button);
  const row = button.closest("li") as HTMLElement;
  expect(await within(row).findByRole("alert")).toHaveTextContent(words);
});

test("switching children leaves nothing of the other: the term, the card, the failed download", async () => {
  const { calls } = await renderApp(
    "/guardian",
    portalApi({
      results: {
        11: RESULTS(),
        "11?term=2": RESULTS({ ...LAST, year: YEAR }),
        12: RESULTS({ semester: { ...SEMESTER, conduct_comment: "Cần cố gắng" } }),
      },
      cards: { 11: [CARD] },
      pdf: 404,
    }),
  );
  fireEvent.change(await screen.findByRole("combobox", { name: "Học kỳ" }), {
    target: { value: "2" },
  });
  expect(await screen.findByText("Học sinh Giỏi")).toBeInTheDocument();
  fireEvent.click(await screen.findByRole("button", { name: /^Tải PDF/ }));
  expect(await within(await cards()).findByRole("alert")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("radio", { name: "Nguyễn Bình" }));
  expect(await screen.findByText("Cần cố gắng")).toBeInTheDocument();
  expect(await screen.findByText("Chưa có học bạ nào được phát hành.")).toBeInTheDocument();
  for (const gone of ["Học sinh Giỏi", "Chăm ngoan, hay giúp bạn", /2025-2026/])
    expect(screen.queryByText(gone)).not.toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.getByRole("combobox", { name: "Học kỳ" })).toHaveDisplayValue("Học kỳ I");
  expect(calls.some((r) => r.url.includes("/12/results/?term="))).toBe(false);
});

test("results and report cards that fail to load each say so", async () => {
  await renderApp(
    "/guardian",
    portalApi({ children: [AN], results: { 11: 500 }, cards: { 11: 500 } }),
  );
  const wait = [{}, { timeout: 15_000 }] as const;
  expect(await within(await results()).findByRole("alert", ...wait)).toHaveTextContent(
    "Không tải được kết quả học kỳ.",
  );
  expect(await within(await cards()).findByRole("alert", ...wait)).toHaveTextContent(
    "Không tải được học bạ.",
  );
}, 20_000); // the queries retry twice before they give up

test("a failed leave-children query shows an error instead of hiding Đơn xin nghỉ", async () => {
  await renderApp("/guardian", portalApi({ children: [AN], leaveChildrenStatus: 500 }));
  expect(
    await screen.findByText(/Không tải được danh sách con/, {}, { timeout: 15_000 }),
  ).toBeInTheDocument();
}, 20_000); // the query retries twice before it gives up

test("the same subject in two gradebooks shows each class beside it", async () => {
  const toan = (class_name: string, value: number) => ({
    subject_name: "Toán",
    class_name,
    columns: [{ kind: "regular", index: 1, value, result: null, changed_after_release: false }],
  });
  await renderApp(
    "/guardian",
    portalApi({
      children: [AN],
      scores: {
        11: { term: 1, term_name: "Học kỳ I", gradebooks: [toan("6A", 6), toan("7A", 9)] },
      },
    }),
  );
  const scores = await screen.findByRole("region", { name: "Điểm mới" });
  expect(await within(scores).findByText("Toán · 6A")).toBeInTheDocument();
  expect(within(scores).getByText("Toán · 7A")).toBeInTheDocument();
});

test("a student sees their own day without pills or Đơn xin nghỉ", async () => {
  await renderApp("/guardian", portalApi({ children: [AN], leaveChildren: [] }));
  await screen.findByRole("list", { name: "Các tiết hôm nay" });
  expect(await screen.findByText("Họp phụ huynh cuối kỳ")).toBeInTheDocument();
  expect(screen.queryByRole("radio")).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Đơn xin nghỉ" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Xem tất cả thông báo" })).toHaveAttribute(
    "href",
    "/notices",
  );
});

test("each block says what is missing when it is empty", async () => {
  await renderApp(
    "/guardian",
    portalApi({
      children: [AN],
      day: { 11: { on: "2026-11-26", periods: [] } },
      scores: { 11: { term: 1, term_name: "Học kỳ I", gradebooks: [] } },
      notices: [],
    }),
  );
  expect(await screen.findByText("Hôm nay không có tiết học nào.")).toBeInTheDocument();
  expect(await screen.findByText("Chưa có điểm nào được công bố.")).toBeInTheDocument();
  expect(await screen.findByText("Chưa có thông báo nào.")).toBeInTheDocument();
});

test("a member with no children sees no portal page", async () => {
  await renderApp("/guardian", portalApi({ children: [] }));
  expect(
    await screen.findByText("Chưa có học sinh nào gắn với tài khoản này."),
  ).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Học tập" })).not.toBeInTheDocument();
});

test("a member with children and no teacher or admin role lands on /guardian", async () => {
  const { history } = await renderApp("/", portalApi({ children: [AN] }));
  await waitFor(() => expect(history.location.pathname).toBe("/guardian"));
  expect(await screen.findByRole("link", { name: "Học tập" })).toBeInTheDocument();
  // The gradebook is a staff page.
  expect(screen.queryByRole("link", { name: "Sổ điểm" })).not.toBeInTheDocument();
});

test("a teacher who is also a Guardian stays on the teacher home, with the link", async () => {
  const teacher = {
    ...ME,
    role_assignments: [{ id: 1, role: "subject_teacher", valid_from: "2026-09-01" }],
  };
  const { history } = await renderApp("/", portalApi({ me: teacher, children: [AN] }));
  expect(await screen.findByText("Hôm nay bạn không có tiết nào.")).toBeInTheDocument();
  expect(history.location.pathname).toBe("/");
  expect(await screen.findByRole("link", { name: "Học tập" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Sổ điểm" })).toBeInTheDocument();
});

test("a member with no role and no children stays on the home page", async () => {
  const { history } = await renderApp("/", portalApi({ children: [] }));
  expect(await screen.findByText("Hôm nay bạn không có tiết nào.")).toBeInTheDocument();
  expect(history.location.pathname).toBe("/");
});

test("the School's clock is Asia/Ho_Chi_Minh, whatever the browser's zone", () => {
  expect(schoolClock(new Date("2026-11-25T17:30:00Z"))).toEqual({
    day: "2026-11-26",
    time: "00:30",
  });
  expect(schoolClock(new Date("2026-11-26T01:05:00Z"))).toEqual({
    day: "2026-11-26",
    time: "08:05",
  });
});

test("a released test is a line with its day and result, of the chosen child only", async () => {
  const slow = later();
  const portal = portalApi({ scores: { 11: { ...(SCORES[11] as object), gradebooks: [] } } });
  await renderApp("/guardian", (r) => {
    const { pathname } = new URL(r.url);
    if (pathname === "/api/portal/children/11/test-results/")
      return {
        status: 200,
        body: [{ title: "Kiểm tra axit", date: "2026-12-23", result: 8 }],
      };
    if (pathname === "/api/portal/children/12/test-results/") return slow.reply;
    return portal(r);
  });
  const scores = await screen.findByRole("region", { name: "Điểm mới" });
  const line = await within(scores).findByRole("listitem");
  expect(line).toHaveTextContent("Kiểm tra axit");
  expect(line).toHaveTextContent("23/12/2026");
  expect(line).toHaveTextContent("8,0");
  expect(within(scores).queryByText(/^Chưa có điểm nào/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("radio", { name: "Nguyễn Bình" }));
  await waitFor(() => expect(screen.queryByText("Kiểm tra axit")).not.toBeInTheDocument());
  slow.answer({ status: 200, body: [{ title: "Bài của Bình", date: "2026-12-24", result: 6.5 }] });
  expect(await screen.findByText("Bài của Bình")).toBeInTheDocument();
  expect(screen.queryByText("Kiểm tra axit")).not.toBeInTheDocument();
});

test("no scores yet is not said before the released tests are read, nor when they cannot be", async () => {
  const slow = later();
  const portal = portalApi({
    children: [AN],
    scores: { 11: { ...(SCORES[11] as object), gradebooks: [] } },
  });
  await renderApp("/guardian", (r) =>
    new URL(r.url).pathname.endsWith("/test-results/") ? slow.reply : portal(r),
  );
  const scores = await screen.findByRole("region", { name: "Điểm mới" });
  await within(scores).findByText("Học kỳ I"); // the scores are read
  expect(within(scores).queryByText(/^Chưa có điểm nào/)).not.toBeInTheDocument();
  slow.answer({ status: 200, body: [] });
  expect(await within(scores).findByText(/^Chưa có điểm nào/)).toBeInTheDocument();
});

test("a result withdrawn since leaves the page", async () => {
  let status = 200;
  const { queryClient } = await renderApp("/guardian", (r) => {
    if (new URL(r.url).pathname === "/api/portal/children/11/test-results/")
      return { status, body: [{ title: "Kiểm tra axit", date: "2026-12-23", result: 8 }] };
    return portalApi({ children: [AN] })(r);
  });
  await screen.findByText("Kiểm tra axit");
  status = 403;
  void queryClient.invalidateQueries();
  expect(
    await screen.findByText(/^Không tải được kết quả bài kiểm tra/, {}, { timeout: 9000 }),
  ).toBeInTheDocument();
  expect(screen.queryByText("Kiểm tra axit")).not.toBeInTheDocument();
}, 12000);
