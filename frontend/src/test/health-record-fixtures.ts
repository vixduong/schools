import type { Growth, HealthCondition } from "@/api/preschool";
import { schoolClock } from "@/lib/timetable";
import type { Reply } from "./render-app";

export const TODAY = schoolClock(new Date()).day;

export const condition = (over: Partial<HealthCondition> = {}): HealthCondition => ({
  id: 20,
  kind: "allergy",
  what: "trứng",
  what_to_do: "",
  from_on: "2026-09-05",
  proposed: false,
  ended_on: null,
  corrects: null,
  by_name: "Cô Mai",
  accepted_by_name: "Cô Mai",
  ended_by_name: null,
  ...over,
});
export const PROPOSED = condition({
  id: 21,
  what: "sữa bò",
  proposed: true,
  by_name: "Chị Hoa",
  accepted_by_name: null,
});
export const measured = (over: Partial<Growth> = {}): Growth => ({
  id: 50,
  on: TODAY,
  height_cm: "95.0",
  weight_kg: "14.2",
  corrected: false,
  by_name: "Cô Mai",
  ...over,
});

type Write = { path: string; body: any };

/** The health record of Bông (11), held as the server would: a test changes `record` behind the
 * page. An `answer` set takes the place of the next writes; `fail` makes the reads answer it. */
export function recordApi(me: unknown, conditions: HealthCondition[], growth: Growth[] = []) {
  const record = {
    id: 11,
    name: "Bông",
    can_write: true,
    conditions,
    growth,
    answer: undefined as (() => Reply | Promise<Reply>) | undefined,
    fail: undefined as number | undefined,
  };
  const writes: Write[] = [];
  const handler = async (r: Request): Promise<Reply | undefined> => {
    const { pathname: path } = new URL(r.url);
    if (path === "/api/auth/me/") return { status: 200, body: me };
    if (path === "/api/auth/logout/") return { status: 204 };
    if (!/\/api\/preschool\/(students|conditions)\//.test(path)) return;
    if (r.method === "GET") {
      if (record.fail) return { status: record.fail };
      const { id, name, can_write } = record;
      const { conditions: all, growth: rows } = record;
      return { status: 200, body: { id, name, can_write, conditions: all, growth: rows } };
    }
    const text = await r.clone().text();
    const body = text ? JSON.parse(text) : undefined;
    writes.push({ path, body });
    if (record.answer) return record.answer();
    return apply(record, path, body);
  };
  return { record, writes, handler };
}

/** What the server does with a write it takes. */
export function apply(
  record: { conditions: HealthCondition[]; growth: Growth[] },
  path: string,
  body: any,
): Reply {
  const id = Number(path.split("/")[4]);
  const change = (of: number, over: Partial<HealthCondition>) => {
    record.conditions = record.conditions.map((c) => (c.id === of ? { ...c, ...over } : c));
  };
  if (path.endsWith("/accept/")) {
    change(id, { proposed: false, accepted_by_name: "Cô Lan" });
    return { status: 204 };
  }
  if (path.endsWith("/end/")) {
    if (record.conditions.find((c) => c.id === id)?.ended_on === null)
      change(id, { ended_on: TODAY, ended_by_name: "Cô Lan" });
    return { status: 204 };
  }
  if (path.endsWith("/conditions/")) {
    if (body.corrects) change(body.corrects, { ended_on: TODAY, ended_by_name: "Cô Lan" });
    const created = condition({ ...body, id: 90, by_name: "Cô Lan", accepted_by_name: "Cô Lan" });
    record.conditions = [created, ...record.conditions];
    return { status: 201, body: created };
  }
  const { corrects, ...figures } = body;
  const created = measured({ ...figures, id: 91, corrected: true, by_name: "Cô Lan" });
  record.growth = [...record.growth.filter((g) => g.id !== corrects), created];
  return { status: 201, body: created };
}
