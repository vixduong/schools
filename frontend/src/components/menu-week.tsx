import type { UseQueryResult } from "@tanstack/react-query";
import type { MenuWeek } from "@/api/preschool";
import { mondayOf } from "@/lib/attendance";
import { daysOf, MEALS, menuDay } from "@/lib/menu";
import { cn } from "@/lib/utils";

/** Beside every menu, also an empty one: nothing matches its words with an allergy. */
export function NotChecked() {
  return (
    <p className="max-w-xl font-semibold">
      Thực đơn chung cho mọi trẻ mầm non, không được đối chiếu với dị ứng của trẻ nào. Trẻ có dị ứng
      thì phụ huynh và giáo viên phải tự xem kỹ từng món.
    </p>
  );
}

/** What went wrong with the reading of a menu; what was read before is said to be old. */
export function MenuUnread({ menu }: { menu: UseQueryResult<MenuWeek> }) {
  if (!menu.isError && !menu.isPaused) return null; // offline a read waits, and says nothing
  return (
    <p role="alert" className="text-destructive">
      {menu.data
        ? "Không đọc lại được thực đơn. Dưới đây là bản đọc trước đó, có thể đã cũ. "
        : "Không tải được thực đơn. "}
      Kiểm tra mạng rồi tải lại trang.
    </p>
  );
}

/** The menu of the week from `monday`, to read. */
export function MenuDays({
  menu,
  monday,
  today,
}: {
  menu: UseQueryResult<MenuWeek>;
  monday: string;
  today: string;
}) {
  const { data } = menu;
  if (!data)
    return menu.isError || menu.isPaused ? null : <p className="italic text-ink-3">Đang tải…</p>;
  if (data.meals.length === 0)
    return (
      <p className="italic text-ink-3">
        Trường chưa ghi thực đơn {monday === mondayOf(today) ? "tuần này" : "tuần đó"}.
      </p>
    );
  return (
    <ol aria-label="Thực đơn từng ngày" className="max-w-xl divide-y divide-border">
      {daysOf(monday).map((on, index) => {
        const meals = MEALS.flatMap(({ value, label }) => {
          const text = data.meals.find((one) => one.on === on && one.meal === value)?.text;
          return text ? [{ label, text }] : [];
        });
        if (index > 4 && !meals.length) return null; // a weekend without school
        return (
          <li
            key={on}
            aria-current={on === today ? "date" : undefined}
            className={cn("grid gap-1 px-2 py-3", on === today && "bg-[var(--color-select)]")}
          >
            <h3 className="font-semibold tabular-nums">
              {on === today && "Hôm nay, "}
              {menuDay(on)}
            </h3>
            {!meals.length && <p className="italic text-ink-3">Chưa ghi thực đơn.</p>}
            {meals.map(({ label, text }) => (
              <p key={label} className="wrap-anywhere whitespace-pre-line">
                <span className="text-ink-3">{label}:</span> {text}
              </p>
            ))}
          </li>
        );
      })}
    </ol>
  );
}
