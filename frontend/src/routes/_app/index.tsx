import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { conductQuery, traitQuery } from "@/api/grades";
import { childrenQuery } from "@/api/portal";
import { type DaySheet, dayQuery } from "@/api/preschool";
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
import { preschoolOnly, reach, readsMenu } from "@/lib/capabilities";
import { signsCards } from "@/lib/report-cards";
import { hhmm, isCurrent, schoolClock } from "@/lib/timetable";
import { useNow } from "@/lib/use-now";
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

/** "Chưa điểm danh", "Vắng 2", "Đủ", or how many children have no mark yet. */
function dayResult({ students }: DaySheet): string {
  const marks = students.flatMap((s) => s.mark ?? []);
  const left = students.length - marks.length;
  if (marks.length > 0 && left > 0) return `Còn ${left} trẻ chưa điểm danh`;
  const absent = marks.filter((m) => m.status !== "present").length;
  return resultLabel(marks.length > 0 ? { absent, late: 0 } : null);
}

/** The day of a Preschool homeroom class. */
function PreschoolClass({ classId, today }: { classId: number; today: string }) {
  const day = useQuery(dayQuery(classId, today));
  if (day.isPending) return <p className="mt-2 italic text-ink-3">Đang tải lớp chủ nhiệm…</p>;
  if (!day.data)
    return (
      <p role="alert" className="mt-2 text-destructive">
        Không tải được điểm danh lớp chủ nhiệm. Kiểm tra mạng rồi tải lại trang.
      </p>
    );
  const { sheet } = day.data;
  if (!sheet)
    return <p className="mt-2 italic text-ink-3">Hôm nay nằm ngoài năm học của lớp chủ nhiệm.</p>;
  const taken = sheet.students.every((s) => s.mark);
  return (
    <div
      className={cn(
        "flex max-w-2xl items-center justify-between gap-4 px-2 py-3",
        !taken && "bg-[var(--color-select)]",
      )}
    >
      <p>
        <span className="font-semibold">Lớp {sheet.class_name}</span>
        <span className="block text-sm text-ink-3">{dayResult(sheet)}</span>
      </p>
      <Button asChild variant={taken ? "secondary" : "default"} className="max-sm:h-11">
        <Link
          to="/classes/$classId/days/$on"
          params={{ classId: String(classId), on: today }}
          aria-label={`Điểm danh lớp ${sheet.class_name}`}
        >
          Điểm danh
        </Link>
      </Button>
    </div>
  );
}

function Screen() {
  const periods = useQuery(myPeriodsQuery);
  const me = useQuery(meQuery);
  const now = useNow();
  const today = now.toLocaleDateString("sv"); // yyyy-mm-dd, local
  const decidesLeave = !!me.data && reach(me.data, "leave_request.approve") === "write";
  const inPreschool = !!me.data && preschoolOnly(me.data);
  // A Preschool class has no gradebook, whatever is taught there.
  const entersScores = !!me.data && !inPreschool && reach(me.data, "scores.enter") === "write";
  const reviewsGradebooks = !!me.data && reach(me.data, "gradebook.review") !== undefined;
  const packsTransfers = !!me.data && reach(me.data, "transfer_package.issue") === "write";
  const approvesTests = !!me.data && reach(me.data, "tests.approve_periodic") === "write";
  const hasInbox =
    decidesLeave || entersScores || reviewsGradebooks || packsTransfers || approvesTests;
  const homerooms = me.data?.role_assignments.filter((r) => r.role === "homeroom_teacher") ?? [];
  // Their day is the class, not periods.
  const withoutPeriods = inPreschool && homerooms.length > 0;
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
          {!withoutPeriods && periods.isPending && (
            <p className="mt-2 italic text-ink-3">Đang tải các tiết hôm nay…</p>
          )}
          {!withoutPeriods && periods.isError && (
            <p role="alert" className="mt-2 text-destructive">
              Không tải được các tiết hôm nay. Kiểm tra mạng rồi tải lại trang.
            </p>
          )}
          {!withoutPeriods && periods.data?.length === 0 && (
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
          {homerooms.map(
            (role) =>
              role.school_class != null &&
              (role.level_kind === "preschool" ? (
                <PreschoolClass
                  key={role.id}
                  classId={role.school_class}
                  today={schoolClock(now).day}
                />
              ) : (
                <p key={role.id} className="mt-6 flex flex-wrap gap-x-6 gap-y-2">
                  <Link
                    to="/classes/$classId/attendance"
                    params={{ classId: String(role.school_class) }}
                    className="underline underline-offset-4"
                  >
                    Chuyên cần lớp chủ nhiệm
                  </Link>
                  <RatingLinks classId={role.school_class} />
                </p>
              )),
          )}
          {homerooms.length > 0 && me.data && readsMenu(me.data) && (
            <p className="mt-4">
              <Link to="/setup/menu" className="underline underline-offset-4">
                Thực đơn mầm non
              </Link>
            </p>
          )}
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
