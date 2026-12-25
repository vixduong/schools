import type { DayMark, DayStudent } from "@/api/preschool";
import { STATUSES } from "@/lib/attendance";
import { DRF_DENIED } from "@/lib/grades";
import { FormFailure, refusal } from "@/lib/messages";
import { hhmm } from "@/lib/timetable";

/** The parts of a Preschool child's page for the family, as the address names them. */
export const CHILD_PARTS = {
  today: "Hôm nay",
  observations: "Đánh giá",
  health: "Sức khỏe",
  pickup: "Đón trẻ",
  menu: "Thực đơn",
  notices: "Thông báo",
  leave: "Xin nghỉ",
  activities: "Hoạt động",
};
export type ChildPart = keyof typeof CHILD_PARTS;
/** The address of a part; today's has the child alone. */
export const partSearch = (child: number, part: ChildPart) => ({
  child,
  ...(part !== "today" && { part }),
});

/** What a teacher sets for a child: `arrived_at` only when present. */
export type Entry = Pick<DayMark, "status" | "arrived_at">;

/** Nobody is late for a day: the time of arrival says it. */
export const DAY_STATUSES = STATUSES.filter((s) => s.value !== "late");

/** "Có mặt, đến lúc 07:15", "Vắng có phép" or "Chưa điểm danh". */
export function markText(mark: { status: string | null; arrived_at: string | null } | null) {
  const label = DAY_STATUSES.find((s) => s.value === mark?.status)?.label ?? "Chưa điểm danh";
  return mark?.arrived_at ? `${label}, đến lúc ${hhmm(mark.arrived_at)}` : label;
}

/** Whether both say the same to the minute, which is all the field shows. */
export const sameEntry = (a: Entry, b: Entry) =>
  a.status === b.status && hhmm(a.arrived_at ?? "") === hhmm(b.arrived_at ?? "");

const GENERIC = "Chưa lưu được điểm danh. Xem lại danh sách rồi lưu lại.";
const ON: Record<string, string> = {
  not_after_today: "Chưa lưu: ngày này chưa đến.",
  more_than_7_days_ago: "Chưa lưu: chỉ điểm danh được đến hết 7 ngày sau ngày đó.",
  outside_school_year: "Chưa lưu: ngày này nằm ngoài năm học của lớp.",
};

type Refused = {
  detail?: string;
  on?: string[];
  students?: unknown;
  marks?: { student?: number }[];
};

/** The children these rows are of, in words; empty for none. */
export function childrenOf(
  rows: { student?: number }[] | undefined,
  students: { id: number; name: string }[],
): string {
  const names = students.filter((s) => rows?.some((r) => r.student === s.id)).map((s) => s.name);
  // A whole class of names would hide the list.
  return names.length > 3 ? `${names.length} trẻ` : names.join(", ");
}

/** A refused day in Vietnamese: nothing of it was saved. */
export function dayFailure(status: number, body: unknown, students: DayStudent[]): Error {
  const refused = (body ?? {}) as Refused;
  if (status === 403 && refused.detail === DRF_DENIED)
    return new FormFailure("Bạn không còn quyền điểm danh lớp này. Tải lại trang để xem.", {});
  if (status !== 400) return refusal(status, body, GENERIC);
  const on = ON[refused.on?.[0] ?? ""];
  if (on) return new FormFailure(on, {});
  if (refused.students)
    return new FormFailure(
      "Chưa lưu: danh sách lớp vừa thay đổi. Xem lại danh sách rồi lưu lại.",
      {},
    );
  const who = childrenOf(refused.marks, students);
  if (who)
    return new FormFailure(
      `Chưa lưu: người khác vừa điểm danh ${who}. Xem lại danh sách, còn gì cần sửa thì lưu lại.`,
      {},
    );
  return new FormFailure(GENERIC, {});
}
