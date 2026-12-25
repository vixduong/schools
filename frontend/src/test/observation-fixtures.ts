import type { components } from "@/api/schema";
import { shiftDay } from "@/lib/attendance";
import { BOARD, classDayApi, kid, TEACHER, TODAY } from "./class-day-fixtures";
import type { Reply } from "./render-app";

type Note = components["schemas"]["Observation"];
type Sheet = components["schemas"]["StageSheet"];
type Child = components["schemas"]["StageChild"];
type Assessment = components["schemas"]["StageAssessment"];
type Release = components["schemas"]["StageRelease"];
type Stage = components["schemas"]["Stage"];

const own = { kind: "homeroom_class", access: "write", school_classes: [5] };
const all = { kind: "school", access: "read" };
export const OBSERVER = {
  ...TEACHER,
  capabilities: [...TEACHER.capabilities, { action: "observation.write", scopes: [own] }],
};
export const READER = {
  ...BOARD,
  capabilities: [...BOARD.capabilities, { action: "observation.write", scopes: [all] }],
};
/** On the board, and homeroom teacher of another class than 5. */
export const READER_ELSEWHERE_WRITER = {
  ...BOARD,
  capabilities: [
    ...BOARD.capabilities,
    { action: "observation.write", scopes: [all, { ...own, school_classes: [6] }] },
  ],
};

export const note = (over: Partial<Note> = {}): Note => ({
  id: 80,
  student: 11,
  student_name: "Bông",
  on: TODAY,
  domains: ["language"],
  text: "Kể lại chuyện Thỏ và Rùa",
  for_family: false,
  by_name: "Cô Lan",
  can_edit: true,
  ...over,
});

/** The class's day with its notes, held as the server would: a test changes `day` and `held` behind
 * the page. */
export function notesApi(notes: Note[] = [], me: unknown = OBSERVER, on = TODAY) {
  const { day, handler: dayHandler } = classDayApi([kid(11, "Bông"), kid(12, "Cún")], me, on);
  day.canWrite = me === OBSERVER;
  const held = {
    notes,
    fail: false,
    answer: undefined as (() => Reply | Promise<Reply>) | undefined, // in place of the next writes
  };
  const writes: { method: string; path: string; body: any }[] = [];
  const make = (student: number, body: Partial<Note>) => {
    const created = note({
      id: 90 + held.notes.length,
      student,
      student_name: student === 11 ? "Bông" : "Cún",
      ...body,
    });
    held.notes = [created, ...held.notes];
    return created;
  };
  const handler = async (r: Request): Promise<Reply | undefined> => {
    const { pathname: path, searchParams } = new URL(r.url);
    if (!path.includes("/observations/")) return dayHandler(r);
    const id = Number(path.split("/").findLast(Number));
    if (r.method === "GET") {
      if (held.fail) return { status: 500 };
      const from = searchParams.get("from") ?? "";
      const to = searchParams.get("to") ?? "9";
      const found = held.notes.filter((n) => from <= n.on && n.on <= to);
      const ofChild = path.includes("/students/");
      return { status: 200, body: ofChild ? found.filter((n) => n.student === id) : found };
    }
    const body = await r.clone().json();
    writes.push({ method: r.method, path, body });
    if (held.answer) return held.answer();
    if (r.method === "POST") return { status: 201, body: make(id, body) };
    held.notes = held.notes.map((n) => (n.id === id ? { ...n, ...body } : n));
    return { status: 200, body: held.notes.find((n) => n.id === id) };
  };
  return { day, held, writes, make, handler };
}

// --- stages --------------------------------------------------------------------------------------

export const DOMAINS = [
  { code: "physical", name: "Thể chất" },
  { code: "cognition", name: "Nhận thức" },
  { code: "language", name: "Ngôn ngữ" },
  { code: "social", name: "Tình cảm và kỹ năng xã hội" },
  { code: "aesthetic", name: "Thẩm mĩ" },
] as const;
export const AT = `${TODAY}T07:40:00.123456+07:00`;
export const LATER = `${TODAY}T09:00:00.000001+07:00`;

export const words = (
  domain: Assessment["domain"],
  text: string,
  over: Partial<Assessment> = {},
): Assessment => ({ domain, text, mark: null, at: AT, by_name: "Cô Mai", ...over });
/** A text in each domain. */
export const full = (text = "Con làm tốt") => DOMAINS.map(({ code }) => words(code, text));
export const child = (
  id: number,
  name: string,
  assessments: Assessment[] = [],
  over: Partial<Child> = {},
): Child => ({ id, name, in_class_at_end: true, assessments, ...over });
export const step = (action: Release["action"], over: Partial<Release> = {}): Release => ({
  id: 60,
  action,
  reason: action === "withdraw" ? "Viết nhầm" : "",
  at: `${TODAY}T09:30:00Z`,
  by_name: "Cô Mai",
  ...over,
});
export const stage = (over: Partial<Stage> = {}): Stage => ({
  id: 7,
  kind: "theme",
  name: "Chủ đề Gia đình",
  from_on: shiftDay(TODAY, -20),
  to_on: TODAY,
  last_release: null,
  ...over,
});

/** Stage 7 of class 5, held as the server would. `answer` takes the place of the next writes. */
export function stageApi(children: Child[], over: Partial<Sheet> = {}, me: unknown = OBSERVER) {
  const held = {
    sheet: {
      ...stage(),
      school_class: 5,
      class_name: "Mầm",
      can_write: me === OBSERVER,
      uses_marks: false,
      texts: "T1",
      domains: [...DOMAINS],
      children,
      ...over,
    } as Sheet,
    notes: [] as Note[],
    others: [] as Stage[], // of the class, beside this one
    gone: false,
    fail: undefined as string | undefined, // the reads whose path has this answer 500
    answer: undefined as (() => Reply | Promise<Reply>) | undefined,
  };
  const writes: { method: string; path: string; body: any }[] = [];
  const released = () => held.sheet.last_release?.action === "release";
  const act = (action: Release["action"], reason = "") => {
    const id = (held.sheet.last_release?.id ?? 60) + 1;
    held.sheet = {
      ...held.sheet,
      last_release: step(action, { id, reason, by_name: "Cô Lan" }),
      can_write: me === OBSERVER && action === "withdraw",
    };
  };
  const base = classDayApi([kid(11, "Bông")], me);
  const list = () => {
    const { id, kind, name, from_on, to_on, last_release } = held.sheet;
    const mine = held.gone ? [] : [{ id, kind, name, from_on, to_on, last_release }];
    return [...mine, ...held.others];
  };
  const handler = async (r: Request): Promise<Reply | undefined> => {
    const { pathname: path, searchParams } = new URL(r.url);
    const ofStage = path.startsWith("/api/preschool/stages/7/");
    if (r.method === "GET") {
      if (held.fail && path.includes(held.fail)) return { status: 500 };
      if (ofStage) return held.gone ? { status: 404 } : { status: 200, body: held.sheet };
      if (path === "/api/preschool/classes/5/stages/") return { status: 200, body: list() };
      if (path.includes("/observations/")) {
        const id = Number(path.split("/").findLast(Number));
        const from = searchParams.get("from") ?? "";
        const to = searchParams.get("to") ?? "9";
        const found = held.notes.filter((n) => n.student === id && from <= n.on && n.on <= to);
        return { status: 200, body: found };
      }
      return base.handler(r);
    }
    if (!path.includes("/stages/")) return base.handler(r);
    const text = await r.clone().text();
    const body = text ? JSON.parse(text) : undefined;
    writes.push({ method: r.method, path, body });
    if (held.answer) return held.answer();
    if (r.method === "DELETE") {
      held.gone = true;
      return { status: 204 };
    }
    if (path === "/api/preschool/classes/5/stages/") {
      const created = stage({ id: 8, ...body });
      held.others = [created, ...held.others];
      return { status: 201, body: created };
    }
    if (path.endsWith("/release/")) {
      if (body.last_release !== (held.sheet.last_release?.id ?? null))
        return { status: 400, body: { last_release: ["changed_meanwhile"] } };
      if (body.texts !== held.sheet.texts)
        return { status: 400, body: { texts: ["changed_meanwhile"] } };
      if (!released()) act("release");
    } else if (path.endsWith("/withdraw/")) {
      if (released()) act("withdraw", body.reason);
    } else if (path.endsWith("/assessments/")) {
      const kids = held.sheet.children;
      const of = kids.find((c) => c.id === body.student)!;
      const given = body.assessments as (Assessment & { expected: string | null })[];
      const stale = given.filter(
        (g) => (of.assessments.find((a) => a.domain === g.domain)?.at ?? null) !== g.expected,
      );
      if (stale.length)
        return {
          status: 400,
          body: {
            assessments: stale.map((g) => ({ domain: g.domain, code: "changed_meanwhile" })),
          },
        };
      const kept = of.assessments.filter((a) => !given.some((g) => g.domain === a.domain));
      const saved = given.map((g) => {
        const before = of.assessments.find((a) => a.domain === g.domain);
        const { domain, text: said = "", mark = before?.mark ?? null } = g;
        return words(domain, said, { mark, at: LATER, by_name: "Cô Lan" });
      });
      held.sheet = {
        ...held.sheet,
        texts: `${held.sheet.texts}+`,
        children: kids.map((c) => (c === of ? { ...c, assessments: [...kept, ...saved] } : c)),
      };
    } else held.sheet = { ...held.sheet, ...body };
    return { status: 200, body: held.sheet };
  };
  return { held, writes, act, handler };
}
