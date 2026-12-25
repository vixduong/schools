import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { createContext, type ReactNode, useContext } from "react";
import { dayQuery, type HealthMark, logQuery } from "@/api/preschool";
import { meQuery } from "@/api/queries";
import { reach } from "@/lib/capabilities";
import { conditionText } from "@/lib/health";
import { momentOn } from "@/lib/medicine";
import { useNow } from "@/lib/use-now";
import { useOnline } from "@/lib/use-online";

const READ_AGAIN_MS = 5 * 60_000;

type Marks = {
  /** What is in force for a child; null when that is not known, which is not "nothing". */
  of: (child: number) => HealthMark[] | null;
  /** The last try to read them did not work, or was long ago. */
  unread: boolean;
  /** They are being read now. */
  reading: boolean;
  /** The member reads the health of no child: said once, above. */
  hidden: boolean;
};
const MarksContext = createContext<Marks>({
  of: () => null,
  unread: true,
  reading: false,
  hidden: false,
});

/** Gives the page of a class's day the children's allergies, conditions and diets, the same on each
 * of its parts: from the attendance or the log, whichever was read last. The attendance is read
 * again every few minutes; unlike the log, that adds nothing to the audit log. */
export function ClassHealthMarks({
  classId,
  on,
  today,
  children,
}: {
  classId: number;
  on: string;
  today: string;
  children: ReactNode;
}) {
  const { data: me } = useSuspenseQuery(meQuery);
  const now = useNow().getTime();
  const online = useOnline();
  const day = useQuery({ ...dayQuery(classId, on), refetchInterval: READ_AGAIN_MS });
  const log = useQuery({ ...logQuery(classId, on), enabled: false }); // read by its own tab
  const logIsLater = log.dataUpdatedAt > day.dataUpdatedAt;
  const readAt = Math.max(log.dataUpdatedAt, day.dataUpdatedAt);
  const [latest, before] = logIsLater
    ? [log.data?.students, day.data?.sheet?.students]
    : [day.data?.sheet?.students, log.data?.students];
  const hidden = !reach(me, "child_health.view");
  const unread = !online || day.isError || day.isPaused || now - readAt > 3 * READ_AGAIN_MS;
  const of = (child: number) =>
    (latest?.find((s) => s.id === child) ?? before?.find((s) => s.id === child))?.conditions ??
    null;
  return (
    <MarksContext value={{ of, unread, reading: day.isFetching, hidden }}>
      <div className="grid max-w-3xl gap-1 text-sm">
        <p className="text-ink-3">
          {hidden
            ? "Bạn không có quyền xem dị ứng của trẻ nên trang này không hiện."
            : `Dị ứng và lưu ý sức khỏe đọc lúc ${momentOn(readAt, today)}.`}
        </p>
        {!hidden && (
          <Link
            to="/classes/$classId/growth/$on"
            params={{ classId: String(classId), on }}
            className="justify-self-start py-1 text-base underline underline-offset-4"
          >
            Hồ sơ sức khỏe và cân đo
          </Link>
        )}
        {!hidden && unread && (
          <p role="alert" className="text-destructive">
            Không đọc lại được dị ứng của trẻ. Những gì hiện bên cạnh tên có thể đã cũ. Kiểm tra
            mạng rồi tải lại trang.
          </p>
        )}
      </div>
      {children}
    </MarksContext>
  );
}

/** What stands beside a child's name on the class's screens. Nothing is shown only for a child who
 * is known to have nothing. */
export function HealthMarks({ child, name }: { child: number; name: string }) {
  const { of, unread, hidden } = useContext(MarksContext);
  const marks = of(child);
  const old = marks && unread && (
    <p className="text-sm font-semibold">Chưa đọc lại được: có thể có dị ứng mới.</p>
  );
  if (!marks?.length) {
    if (hidden || marks) return old || null;
    return (
      <p className="text-sm font-semibold">
        Không xem được dị ứng của trẻ này. Hỏi lại trước khi cho ăn.
      </p>
    );
  }
  return (
    <>
      <ul aria-label={`Lưu ý sức khỏe, ${name}`} className="flex flex-wrap gap-1 text-sm">
        {marks.map((mark, index) => (
          <li
            key={index}
            className="min-w-0 rounded-md border-[1.5px] border-foreground px-2 py-0.5 wrap-anywhere"
          >
            <span className="font-semibold">{conditionText(mark)}</span>
            {mark.proposed && " (phụ huynh báo, chưa xác nhận)"}
          </li>
        ))}
      </ul>
      {old}
    </>
  );
}

/** The same in a dialog that has them read again as it opens: one that arrives is announced. Empty
 * it gives back the gap below it, and stays: hidden it would announce nothing. */
export function HealthMarksReadAgain(props: { child: number; name: string }) {
  const { reading, hidden } = useContext(MarksContext);
  return (
    <div role="status" className="grid gap-1 empty:-mb-4">
      {reading && !hidden && <p className="text-sm italic text-ink-3">Đang đọc lại dị ứng…</p>}
      <HealthMarks {...props} />
    </div>
  );
}
