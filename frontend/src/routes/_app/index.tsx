import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { conductQuery, traitQuery } from "@/api/grades";
import { childrenQuery } from "@/api/portal";
import { meQuery } from "@/api/queries";
import { myPeriodsQuery } from "@/api/timetable";
import rest from "@/art/rest.webp";
import { ReturnedTickets, ReviewTickets } from "@/components/gradebook-inbox";
import { LeaveTickets } from "@/components/leave-inbox";
import { TestTickets } from "@/components/online-test-tickets";
import { PageHead } from "@/components/page-head";
import { SignTicket } from "@/components/sign-ticket";
import { TeacherBoard } from "@/components/teacher-board";
import { TransferTicket } from "@/components/transfer-ticket";
import { Button } from "@/components/ui/button";
import { resultLabel } from "@/lib/attendance";
import { reach } from "@/lib/capabilities";
import { signsCards } from "@/lib/report-cards";
import { hhmm, isCurrent } from "@/lib/timetable";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/")({
  // A member with no teacher or admin role (a Guardian, a student) lands on their children's page.
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (me.role_assignments.length > 0) return;
    // A failed lookup keeps the home page: /guardian is one nav link away.
    const children = await context.queryClient.ensureQueryData(childrenQuery).catch(() => []);
    if (children.length > 0) throw redirect({ to: "/guardian" });
  },
  component: Screen,
});

/** The clock, refreshed each minute so the current period moves on its own. */
function useNow() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** Lower and Upper Secondary classes rate conduct; Primary classes rate qualities and
 * competencies. Each sheet refuses the other classes. Both have results. */
function RatingLinks({ classId }: { classId: number }) {
  const conduct = useQuery({ ...conductQuery(classId), retry: false });
  // Which checkpoint is asked makes no difference here.
  const traits = useQuery({
    ...traitQuery(classId, "mid_term"),
    enabled: conduct.isError,
    retry: false,
  });
  if (!conduct.data && !traits.data) return null;
  return (
    <>
      {traits.data ? (
        <Link
          to="/classes/$classId/traits"
          params={{ classId: String(classId) }}
          className="underline underline-offset-4"
        >
          Phẩm chất và năng lực lớp chủ nhiệm
        </Link>
      ) : (
        <Link
          to="/classes/$classId/conduct"
          params={{ classId: String(classId) }}
          className="underline underline-offset-4"
        >
          Rèn luyện lớp chủ nhiệm
        </Link>
      )}
      <Link
        to="/classes/$classId/results"
        params={{ classId: String(classId) }}
        className="underline underline-offset-4"
      >
        Kết quả lớp chủ nhiệm
      </Link>
    </>
  );
}

function Screen() {
  const periods = useQuery(myPeriodsQuery);
  const me = useQuery(meQuery);
  const now = useNow();
  const today = now.toLocaleDateString("sv"); // yyyy-mm-dd, local
  const decidesLeave = !!me.data && reach(me.data, "leave_request.approve") === "write";
  const entersScores = !!me.data && reach(me.data, "scores.enter") === "write";
  const reviewsGradebooks = !!me.data && reach(me.data, "gradebook.review") !== undefined;
  const packsTransfers = !!me.data && reach(me.data, "transfer_package.issue") === "write";
  const approvesTests = !!me.data && reach(me.data, "tests.approve_periodic") === "write";
  const hasInbox =
    decidesLeave || entersScores || reviewsGradebooks || packsTransfers || approvesTests;
  const homerooms = me.data?.role_assignments.filter((r) => r.role === "homeroom_teacher") ?? [];
  return (
    <section>
      <PageHead
        title="Hôm nay"
        lead={now.toLocaleDateString("vi-VN", { weekday: "long", day: "numeric", month: "long" })}
        art="today"
      />
      <div
        className={cn(
          "mt-6",
          hasInbox &&
            "grid items-start gap-x-12 gap-y-10 lg:grid-cols-[minmax(0,1fr)_20rem] lg:grid-rows-[auto_1fr]",
        )}
      >
        <div>
          {periods.isPending && (
            <p className="mt-2 italic text-ink-3">Đang tải các tiết hôm nay…</p>
          )}
          {periods.isError && (
            <p role="alert" className="mt-2 text-destructive">
              Không tải được các tiết hôm nay. Kiểm tra mạng rồi tải lại trang.
            </p>
          )}
          {periods.data?.length === 0 && (
            <>
              <img src={rest} alt="" width={390} height={291} className="w-52" />
              <p className="mt-2 italic text-ink-3">Hôm nay bạn không có tiết nào.</p>
            </>
          )}
          {!!periods.data?.length && (
            <ol aria-label="Các tiết hôm nay" className="max-w-2xl divide-y divide-border">
              {periods.data.map((period) => {
                const current = isCurrent(period, now);
                return (
                  <li
                    key={period.id}
                    aria-current={current ? "time" : undefined}
                    className={cn(
                      "grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-x-4 gap-y-2 px-2 py-3 sm:grid-cols-[6.5rem_minmax(0,1fr)_auto]",
                      current && "bg-[var(--color-select)]",
                    )}
                  >
                    <span className="whitespace-nowrap tabular-nums">
                      {hhmm(period.starts_at)}–{hhmm(period.ends_at)}
                    </span>
                    <span>
                      <span className="font-semibold">{period.class_name}</span>
                      <span className="text-ink-3"> · {period.subject_name}</span>
                      <span className="block text-sm text-ink-3">
                        {resultLabel(period.attendance)}
                      </span>
                    </span>
                    <span className="flex items-center gap-4 text-sm text-ink-3 max-sm:col-start-2 max-sm:justify-between">
                      {period.room_name ?? ""}
                      <Button asChild variant={current ? "default" : "quiet"}>
                        <Link
                          to="/attendance/$entryId/$on"
                          params={{ entryId: String(period.id), on: today }}
                        >
                          Điểm danh
                        </Link>
                      </Button>
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
          {homerooms.map((role) => (
            <p key={role.id} className="mt-6 flex flex-wrap gap-x-6 gap-y-2">
              <Link
                to="/classes/$classId/attendance"
                params={{ classId: String(role.school_class) }}
                className="underline underline-offset-4"
              >
                Chuyên cần lớp chủ nhiệm
              </Link>
              {role.school_class != null && <RatingLinks classId={role.school_class} />}
            </p>
          ))}
        </div>
        {hasInbox && (
          <aside aria-labelledby="inbox" className="grid content-start gap-4 lg:row-span-2">
            <h2 id="inbox" className="font-serif text-2xl font-bold">
              Cần cô xử lý
            </h2>
            {decidesLeave && <LeaveTickets />}
            {entersScores && <ReturnedTickets />}
            {reviewsGradebooks && <ReviewTickets />}
            {signsCards(me.data) && <SignTicket />}
            {packsTransfers && <TransferTicket />}
            {approvesTests && <TestTickets />}
          </aside>
        )}
        {entersScores && <TeacherBoard />}
      </div>
    </section>
  );
}
