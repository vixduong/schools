import { fireEvent, screen, within } from "@testing-library/react";
import { ME, type Reply } from "./render-app";

export const said = (text: string) => ({
  v: 1,
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const options = [
  { id: "a", content: said("Muối ăn") },
  { id: "b", content: said("Giấm") },
];
type Mark = { id: number; points: string; comment: string; by_name: string | null; at: string };
export const mark = (id: number, points: string, comment = "", by_name: string | null = null) => ({
  id,
  points,
  comment,
  by_name,
  at: "2026-12-24T03:00:00Z",
});
/** The questions of the test: 1 has options, 2 and 3 are written. */
const ITEMS = [
  {
    id: 101,
    kind: "single_choice",
    content: said("Chất nào là axit?"),
    options,
    points: "1.00",
    answer: { option: "b" } as Record<string, unknown>,
    correction: null as number | null,
    solution: said("Giấm có axit axetic"),
  },
  ...[102, 103].map((id) => ({
    id,
    kind: "written",
    content: said(id === 102 ? "Nêu tính chất của axit" : "Viết phương trình"),
    options: [],
    points: "2.00",
    answer: {} as Record<string, unknown>,
    correction: null as number | null,
    solution: null,
  })),
];
export const paper = (id: number, student: number, student_name: string, first = 0) => ({
  id,
  student,
  student_name,
  number: 1,
  submitted_at: "2026-12-23T02:00:00Z",
  result: null as number | null,
  unmarked: 2,
  items: ITEMS.map((item, i) => ({
    ...item,
    given: i === 0 ? "a" : `${student_name} viết câu ${i + 1}`,
    mark: (i === 0 ? mark(first || id * 10, "0.0000") : null) as Mark | null,
  })),
});
export type Paper = ReturnType<typeof paper>;

const sat = (id: number, unmarked: number, result: number | null) => ({
  id,
  number: 1,
  submitted_at: "2026-12-23T02:00:00Z",
  result,
  unmarked,
});
const student = (
  id: number,
  student_name: string,
  attempts: ReturnType<typeof sat>[],
  result: number | null = null,
) => ({
  student: id,
  student_name,
  state: attempts.length ? "submitted" : "not_started",
  attempts_used: attempts.length,
  submitted_at: attempts.at(-1)?.submitted_at ?? null,
  grading: { result, unmarked: attempts.reduce((n, a) => n + a.unmarked, 0), attempts },
});
export type Release = {
  at: string;
  by_name: string;
  show_answers: boolean;
  changed_after: boolean;
};
export type Pushed = {
  column: number;
  kind: string;
  index: number;
  at: string;
  by_name: string;
  changed: number[];
};
type Grading = { release: Release | null; pushes: Pushed[] };
export const released = (over: Partial<Release> = {}): Release => ({
  at: "2026-12-24T05:00:00Z",
  by_name: "Cô Lan",
  show_answers: false,
  changed_after: false,
  ...over,
});
export const klass = (id: number, name: string, grading: Partial<Grading> | null = {}) => ({
  school_class: id,
  school_class_name: name,
  opens_at: "2026-12-23T01:00:00Z",
  closes_at: id === 1 ? "2026-12-23T03:00:00Z" : "2026-12-30T03:00:00Z",
  students:
    id === 1
      ? [
          student(11, "Nguyễn An", [sat(51, 2, null)]),
          student(12, "Trần Bình", [sat(52, 0, 7.5)], 7.5),
          student(13, "Lê Chi", []),
        ].map((s) => (grading ? s : { ...s, grading: null }))
      : [],
  grading: grading && { release: null, pushes: [], ...grading },
});
export type Klass = ReturnType<typeof klass>;

export const TEST = {
  id: 7,
  title: "Kiểm tra axit",
  subject: 5,
  subject_name: "Hóa học",
  grade_number: 7,
  term: 2,
  term_name: "Học kỳ 1",
  kind: "regular",
  status: "published",
  author: 3,
  author_name: "Cô Lan",
  created_at: "2026-12-20T02:00:00Z",
  classes: [klass(1, "7A"), klass(2, "7B")],
  instructions: null,
  minutes: 45,
  attempts: 1,
  shuffle_questions: false,
  shuffle_options: false,
  version: 3,
  items: ITEMS.map((item) => ({
    ...item,
    question_version: item.id,
    newest_version: item.id,
    question: item.id,
    number: 1,
    chapter: "",
    difficulty: "know",
  })),
  steps: [],
  can: {
    edit: false,
    edit_classes: true,
    submit: false,
    take_back: false,
    review: false,
    publish: false,
    withdraw: false,
    close: false,
    copy: true,
  },
};
export const TEACHER = {
  ...ME,
  role_assignments: [{ role: "subject_teacher" }],
  capabilities: [
    { action: "question.view", scopes: [{ kind: "s", access: "read", subjects: [5] }] },
    { action: "tests.grade", scopes: [{ kind: "s", access: "write" }] },
  ],
};

export type Sent = { method: string; path: string; query: string; body: any };

/** The API of one test, its classes and papers. `reply` answers a request before the usual
 * answer; a mark that is given is kept, as the server keeps it. */
export function gradingApi({
  me = TEACHER as unknown,
  test = {} as Partial<typeof TEST>,
  classes = TEST.classes as Klass[],
  papers = [paper(51, 11, "Nguyễn An"), paper(52, 12, "Trần Bình")] as Paper[],
  reply = (() => undefined) as (sent: Sent) => Reply | Promise<Reply> | undefined,
} = {}) {
  const sent: Sent[] = [];
  const state = { classes, papers, nextMark: 900 };
  const handler = async (r: Request): Promise<Reply | undefined> => {
    const { pathname, search, searchParams } = new URL(r.url);
    const text = r.method === "GET" ? "" : await r.clone().text();
    const request = {
      method: r.method,
      path: pathname,
      query: search,
      body: text ? JSON.parse(text) : undefined,
    };
    if (r.method !== "GET") sent.push(request);
    const answer = reply(request);
    if (answer) return answer;
    if (pathname === "/api/auth/me/") return { status: 200, body: me };
    if (pathname === "/api/online-tests/tests/7/")
      return { status: 200, body: { ...TEST, ...test } };
    if (pathname === "/api/online-tests/tests/7/attempts/")
      return { status: 200, body: state.classes };
    if (r.method === "POST" && /classes\/1\/(withdraw-)?release\/$/.test(pathname))
      return { status: 200, body: state.classes[0] };
    const marks = /attempts\/(\d+)\/(marks\/)?$/.exec(pathname);
    if (marks) {
      const found = state.papers.find((p) => p.id === Number(marks[1]));
      if (!found) return { status: 404 };
      if (r.method === "PUT") giveMarks(found, request.body.marks);
      const hidden = searchParams.get("hide_names") === "true";
      return {
        status: 200,
        body: hidden ? { ...found, student: null, student_name: null } : found,
      };
    }
    if (pathname === "/api/online-tests/tests/7/marking/") {
      const id = Number(searchParams.get("item"));
      const hidden = searchParams.get("hide_names") === "true";
      const {
        given: _given,
        mark: _mark,
        ...item
      } = state.papers[0]!.items.find((i) => i.id === id)!;
      const answers = state.papers.map((p) => {
        const answered = p.items.find((i) => i.id === id)!;
        return {
          attempt: p.id,
          student: hidden ? null : p.student,
          student_name: hidden ? null : p.student_name,
          number: 1,
          given: answered.given,
          mark: answered.mark,
        };
      });
      return { status: 200, body: { item, answers } };
    }
  };
  /** What a mark of the server's does to a paper, for a colleague too. */
  function giveMarks(
    to: Paper,
    marks: { item: number; points: string; comment: string }[],
    by = "Cô Lan",
  ) {
    const items = to.items.map((item) => {
      const given = marks.find((m) => m.item === item.id);
      if (!given) return item;
      return { ...item, mark: mark(++state.nextMark, `${given.points}`, given.comment, by) };
    });
    Object.assign(to, { items, unmarked: items.filter((i) => !i.mark).length });
  }
  return { sent, handler, state, giveMarks };
}

export const press = async (name: string | RegExp) =>
  fireEvent.click(await screen.findByRole("button", { name }));
export const enter = async (label: string, value: string) =>
  fireEvent.change(await screen.findByLabelText(label), { target: { value } });
export const button = (name: string | RegExp) => screen.getByRole("button", { name });
/** The dialog stays: no close button, and Escape does nothing. */
export const cannotClose = () => {
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).queryByRole("button", { name: "Close" })).not.toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: "Huỷ" })).toBeDisabled();
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(screen.getByRole("dialog")).toBeInTheDocument();
};
/** A reply that comes when it is told to. */
export function later() {
  let answer!: (reply: Reply) => void;
  const reply = new Promise<Reply>((resolve) => (answer = resolve));
  return { reply, answer };
}
