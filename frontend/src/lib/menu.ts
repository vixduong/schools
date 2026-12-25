import type { MenuMeal } from "@/api/preschool";
import { mondayOf, shiftDay, viDate } from "@/lib/attendance";

/** The meals of a day, in its order. */
export const MEALS: { value: MenuMeal["meal"]; label: string }[] = [
  { value: "breakfast", label: "Bữa sáng" },
  { value: "lunch", label: "Bữa trưa" },
  { value: "snack", label: "Bữa phụ" },
];

/** "Tuần này, 21/12/2026 – 27/12/2026", or the days alone of a week further away. */
export function weekText(monday: string, today: string): string {
  const now = mondayOf(today);
  const name =
    { [now]: "Tuần này, ", [shiftDay(now, 7)]: "Tuần sau, ", [shiftDay(now, -7)]: "Tuần trước, " }[
      monday
    ] ?? "Tuần ";
  return `${name}${viDate(monday)} – ${viDate(shiftDay(monday, 6))}`;
}

/** The seven days of a week. */
export const daysOf = (monday: string) =>
  Array.from({ length: 7 }, (_, index) => shiftDay(monday, index));

/** "Thứ Hai 21/12/2026" */
export const menuDay = (on: string) =>
  `${new Date(`${on}T00:00:00`).toLocaleDateString("vi-VN", { weekday: "long" })} ${viDate(on)}`;
