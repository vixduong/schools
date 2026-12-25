import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { stagesQuery } from "@/api/observation";
import { dayQuery } from "@/api/preschool";
import { meQuery } from "@/api/queries";
import { PageHead } from "@/components/page-head";
import { StageDialog } from "@/components/stage-dialogs";
import { Button } from "@/components/ui/button";
import { writesClass } from "@/lib/capabilities";
import { isReleased, stageDays, stageState } from "@/lib/observation";
import { schoolClock } from "@/lib/timetable";
import { useNow } from "@/lib/use-now";

export const Route = createFileRoute("/_app/classes/$classId/stages")({ component: Screen });

const LIST = "stages";

/** The stages of a Preschool class. The class's name comes with its day: the list has none. */
function Screen() {
  const classId = Number(Route.useParams().classId);
  const { data: me } = useSuspenseQuery(meQuery);
  const { day: today } = schoolClock(useNow());
  const day = useQuery(dayQuery(classId, today));
  const stages = useQuery(stagesQuery(classId));
  const [adding, setAdding] = useState(false);
  const className = day.data?.sheet?.class_name;
  const unread = stages.isError || stages.isPaused; // offline a read waits, and says nothing
  // One that cannot be read again may be released or withdrawn since: it does not stay.
  const list = unread ? undefined : stages.data;
  return (
    <section className="grid gap-6">
      <PageHead
        title="Đánh giá theo giai đoạn"
        lead={className && `Lớp ${className}`}
        art="gradebook"
      />
      <p>
        <Link
          to="/classes/$classId/days/$on"
          params={{ classId: String(classId), on: today }}
          className="underline underline-offset-4"
        >
          Ngày của lớp
        </Link>
      </p>
      {stages.isPending && !unread && <p className="italic text-ink-3">Đang tải các giai đoạn…</p>}
      {unread && (
        <p role="alert" className="text-destructive">
          Không tải được các giai đoạn. Kiểm tra mạng rồi tải lại trang; nếu vẫn lỗi, bạn có thể
          không có quyền xem lớp này, hoặc lớp không phải lớp mầm non.
        </p>
      )}
      <div id={LIST} tabIndex={-1} className="grid max-w-3xl gap-4 outline-none">
        {list && className && writesClass(me, "observation.write", classId) && (
          <Button className="justify-self-start max-sm:h-11" onClick={() => setAdding(true)}>
            Thêm giai đoạn
          </Button>
        )}
        {list?.length === 0 && (
          <p className="italic text-ink-3">
            Lớp chưa có giai đoạn nào. Một giai đoạn là một chủ đề, một tháng hoặc cuối năm học.
          </p>
        )}
        {!!list?.length && (
          <ul aria-label="Các giai đoạn" className="divide-y divide-border">
            {list.map((stage) => (
              <li key={stage.id} className="grid gap-1 py-3 wrap-anywhere">
                <Link
                  to="/stages/$stageId"
                  params={{ stageId: String(stage.id) }}
                  className="w-fit font-semibold underline underline-offset-4"
                >
                  {stage.name}
                </Link>
                <p className="text-sm text-ink-3 tabular-nums">{stageDays(stage)}</p>
                <p className={isReleased(stage) ? "text-sm font-semibold" : "text-sm"}>
                  {stageState(stage)}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
      {adding && className && (
        <StageDialog
          classId={classId}
          className={className}
          stages={stages.data}
          rowId={LIST}
          onClose={() => setAdding(false)}
        />
      )}
    </section>
  );
}
