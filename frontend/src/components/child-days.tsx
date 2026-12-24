import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { type Child, type ChildDayLog, childMonthQuery } from "@/api/portal";
import { HealthNotes } from "@/components/health-notes";
import { Button } from "@/components/ui/button";
import { shiftDay, viDate } from "@/lib/attendance";
import { isBlank, logText } from "@/lib/day-log";
import { schoolClock } from "@/lib/timetable";
import { useNow } from "@/lib/use-now";

const SHOWN = 3; // days before the rest of the month is asked for

/** "Nhật ký ở lớp" of one Preschool child, a month at a time. Keyed by child where it is used: the
 * month chosen is of one child. The API gives the days that are sent, and says nothing of the
 * others: nor does this. */
export function ChildDaysBlock({ child }: { child: Child }) {
  const thisMonth = schoolClock(useNow()).day.slice(0, 7);
  const [chosen, setChosen] = useState<string>();
  const [all, setAll] = useState(false);
  const month = chosen ?? thisMonth;
  const days = useQuery(childMonthQuery(child.id, month));
  const list = days.data?.days ?? [];
  const goTo = (to: string) => {
    setChosen(to);
    setAll(false);
  };
  return (
    <section aria-labelledby="child-days" className="mt-8 grid gap-3">
      <h2 id="child-days" className="font-serif text-2xl font-bold">
        Nhật ký ở lớp
      </h2>
      <div className="flex flex-wrap items-center gap-x-4">
        <p className="font-semibold tabular-nums">
          Tháng {month.slice(5)}/{month.slice(0, 4)}
        </p>
        <Button
          variant="quiet"
          className="max-sm:h-11"
          onClick={() => goTo(shiftDay(`${month}-01`, -1).slice(0, 7))}
        >
          Tháng trước
        </Button>
        {month < thisMonth && (
          <Button
            variant="quiet"
            className="max-sm:h-11"
            onClick={() => goTo(shiftDay(`${month}-01`, 31).slice(0, 7))}
          >
            Tháng sau
          </Button>
        )}
      </div>
      {days.isPending && <p className="italic text-ink-3">Đang tải…</p>}
      {days.isError && (
        <p role="alert" className="text-destructive">
          Không tải được nhật ký ở lớp. Kiểm tra mạng rồi tải lại trang.
        </p>
      )}
      {days.isSuccess && list.length === 0 && (
        <p className="italic text-ink-3">Chưa có nhật ký nào trong tháng này.</p>
      )}
      {list.length > 0 && (
        <ul className="divide-y divide-border">
          {list.slice(0, all ? undefined : SHOWN).map((day) => (
            <Day key={day.on} day={day} name={child.name} />
          ))}
        </ul>
      )}
      {!all && list.length > SHOWN && (
        <Button
          variant="quiet"
          className="justify-self-start max-sm:h-11"
          onClick={() => setAll(true)}
        >
          Xem thêm {list.length - SHOWN} ngày
        </Button>
      )}
    </section>
  );
}

function Day({ day: { on, log, health_notes }, name }: { day: ChildDayLog; name: string }) {
  const weekday = new Date(`${on}T00:00:00`).toLocaleDateString("vi-VN", { weekday: "long" });
  return (
    <li className="grid gap-1 py-3">
      <h3 className="font-semibold tabular-nums">
        {weekday} {viDate(on)}
      </h3>
      {log && (
        <>
          <p>{isBlank(log) ? "Nhật ký ngày này không còn nội dung." : logText(log)}</p>
          {log.note && <p className="wrap-anywhere whitespace-pre-line">{log.note}</p>}
          <p className="text-sm text-ink-3">{log.by_name} ghi</p>
          {log.corrected && (
            <p className="text-sm font-semibold">
              Giáo viên đã sửa sau khi gửi. Đây là bản mới nhất.
            </p>
          )}
        </>
      )}
      <HealthNotes notes={health_notes} name={`${name} ngày ${viDate(on)}`} />
    </li>
  );
}
