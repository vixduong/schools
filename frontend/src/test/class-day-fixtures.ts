import type { DayMedicine, HealthNote, LogStudent, StaffLog } from "@/api/preschool";
import { schoolClock } from "@/lib/timetable";
import { ME, type Reply } from "./render-app";

export const TODAY = schoolClock(new Date()).day;
export const AT = `${TODAY}T07:40:00.123456+07:00`;

const own = (access: string) => [{ kind: "homeroom_class", access, school_classes: [5] }];
export const TEACHER = {
  ...ME,
  role_assignments: [
    { id: 5, role: "homeroom_teacher", school_class: 5, level_kind: "preschool" },
  ] as object[],
  capabilities: [
    { action: "day_attendance.take", scopes: own("write") },
    { action: "day_log.write", scopes: own("write") },
    { action: "child_health.view", scopes: own("read") },
    { action: "child_health.write", scopes: own("write") },
  ],
};
const school = (access: string) => [{ kind: "school", access }];
export const EGG = { kind: "allergy", what: "trứng", proposed: false } as const;
/** The principal board reads the day and the log, and writes health notes and medicine given. */
export const BOARD = {
  ...ME,
  role_assignments: [{ id: 9, role: "principal_board", level_kind: null }],
  capabilities: [
    { action: "day_log.write", scopes: school("read") },
    { action: "child_health.view", scopes: school("read") },
    { action: "child_health.write", scopes: school("write") },
  ],
};

export const BLANK = { meal: "", sleep_minutes: null, toilet: "", mood: "", note: "" } as const;
export const log = (over: Partial<StaffLog> = {}): StaffLog => ({
  ...BLANK,
  at: AT,
  by_name: "Cô Mai",
  corrected: false,
  sent: false,
  ...over,
});
export const kid = (
  id: number,
  name: string,
  l: StaffLog | null = null,
  over: Partial<LogStudent> = {},
): LogStudent => ({
  id,
  name,
  attendance: "present",
  log: l,
  health_notes: [],
  conditions: [],
  ...over,
});
export const healthNote = (over: Partial<HealthNote> = {}): HealthNote => ({
  id: 70,
  on: TODAY,
  time: "09:10:00",
  text: "Sốt 38 độ",
  corrects: null,
  corrected: false,
  by_name: "Cô Mai",
  ...over,
});
export const asked = (over: Partial<DayMedicine> = {}): DayMedicine => ({
  id: 40,
  from_on: TODAY,
  to_on: TODAY,
  medicine: "Siro ho Prospan",
  dose: "5 ml",
  when_to_give: "Sau bữa trưa",
  status: "open",
  withdrawn_at: null,
  in_force: true,
  student: 11,
  student_name: "Bông",
  guardian_name: "Chị Hoa",
  given: [],
  ...over,
});

export type SavedLogs = {
  sent: boolean;
  logs: (Record<string, unknown> & { student: number })[];
};

/** The day of class 5, held as the server would: a test changes `day` behind the page. The
 * attendance follows the children's. An `answer` set takes the place of the next writes. */
export function classDayApi(students: LogStudent[], me: unknown = TEACHER, on = TODAY) {
  const day = {
    students,
    medicine: [] as DayMedicine[],
    sent: null as { at: string; by_name: string } | null,
    canWrite: me === TEACHER,
    answer: undefined as (() => Reply | Promise<Reply>) | undefined,
    fail: undefined as string | undefined, // the reads whose path has this answer 500
  };
  const saves: SavedLogs[] = [];
  const writes: { path: string; body: any }[] = [];
  const base = { school_class: 5, class_name: "Mầm", on };
  const sheet = () => ({
    ...base,
    can_write: day.canWrite,
    sent: day.sent,
    students: day.students,
  });
  const handler = async (r: Request): Promise<Reply | undefined> => {
    const { pathname: path } = new URL(r.url);
    if (path === "/api/auth/me/") return { status: 200, body: me };
    if (path === "/api/auth/logout/") return { status: 204 };
    const root = `/api/preschool/classes/5/days/${on}/`;
    if (r.method === "GET") {
      if (day.fail && path.includes(day.fail)) return { status: 500 };
      if (path === `${root}attendance/`)
        return {
          status: 200,
          body: {
            ...base,
            can_take: day.canWrite,
            students: day.students.map(({ id, name, attendance, conditions }) => ({
              id,
              name,
              conditions,
              leave: null,
              mark: attendance && { status: attendance, arrived_at: null, at: AT },
            })),
          },
        };
      if (path === `${root}log/`) return { status: 200, body: sheet() };
      if (path === `${root}medicine/`) return { status: 200, body: day.medicine };
      return;
    }
    if (!path.startsWith("/api/preschool/")) return;
    const text = await r.clone().text();
    const body = text ? JSON.parse(text) : undefined;
    writes.push({ path, body });
    if (path === `${root}log/`) saves.push(body);
    if (day.answer) return day.answer();
    if (path === `${root}log/`) {
      day.students = day.students.map((s) => {
        const sent = (body as SavedLogs).logs.find((l) => l.student === s.id);
        if (!sent) return s;
        const { student: _id, expected: _at, ...values } = sent;
        const seen = !!day.sent;
        return {
          ...s,
          log: log({
            ...values,
            at: `${TODAY}T08:00:00.654321+07:00`,
            by_name: "Cô Lan",
            sent: seen,
            corrected: seen && !!s.log,
          }),
        };
      });
      return { status: 200, body: sheet() };
    }
    if (path === `${root}log/send/`) {
      day.sent = { at: `${TODAY}T09:30:00Z`, by_name: "Cô Lan" };
      return { status: 200, body: sheet() };
    }
    return { status: 201, body: { id: 99, corrected: false, by_name: "Cô Lan", ...body } };
  };
  return { day, saves, writes, handler };
}
