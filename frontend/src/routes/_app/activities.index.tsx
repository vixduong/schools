import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { activitiesQuery } from "@/api/activities";
import { meQuery } from "@/api/queries";
import rest from "@/art/rest.webp";
import { PageHead } from "@/components/page-head";
import { Button } from "@/components/ui/button";
import { ACTIVITY_STATES, audienceOf, countsOf } from "@/lib/activities";
import { viDate } from "@/lib/attendance";
import { reach } from "@/lib/capabilities";

export const Route = createFileRoute("/_app/activities/")({ component: Screen });

function Screen() {
  const { data: me } = useSuspenseQuery(meQuery);
  const activities = useQuery(activitiesQuery);
  return (
    <section className="grid gap-6">
      <PageHead
        title="Hoạt động"
        lead="Hoạt động của lớp và của trường mà bạn quản lý, phụ trách hoặc có học sinh tham gia."
        art="today"
      >
        {reach(me, "activity.manage") === "write" && (
          <Button asChild className="mt-3">
            <Link to="/activities/new">Thêm hoạt động</Link>
          </Button>
        )}
      </PageHead>
      {activities.isPending && <p className="italic text-ink-3">Đang tải hoạt động…</p>}
      {activities.isError && (
        <p role="alert" className="text-destructive">
          Không tải được các hoạt động. Kiểm tra mạng rồi tải lại trang.
        </p>
      )}
      {activities.data?.length === 0 && (
        <div>
          <img src={rest} alt="" width={390} height={291} className="w-52" />
          <p className="italic text-ink-3">Chưa có hoạt động nào.</p>
        </div>
      )}
      {(Object.keys(ACTIVITY_STATES) as (keyof typeof ACTIVITY_STATES)[]).map((status) => {
        const found = activities.data?.filter((a) => a.status === status) ?? [];
        if (found.length === 0) return null;
        return (
          <section key={status} aria-labelledby={status} className="grid max-w-4xl gap-1">
            <h2 id={status} className="font-serif text-2xl font-bold">
              {ACTIVITY_STATES[status]}
            </h2>
            <ul className="divide-y divide-border">
              {found.map((activity) => (
                <li key={activity.id} className="grid gap-0.5 py-3">
                  <Link
                    to="/activities/$activityId"
                    params={{ activityId: String(activity.id) }}
                    className="justify-self-start font-semibold wrap-anywhere underline underline-offset-4"
                  >
                    {activity.title}
                  </Link>
                  <p className="text-sm text-ink-3 wrap-anywhere">
                    {[audienceOf(activity), activity.lead_name].join(" · ")}
                  </p>
                  {(status === "open" || status === "closed") && (
                    <p className="text-sm tabular-nums">{countsOf(activity)}</p>
                  )}
                  {status === "open" && (
                    <p className="text-sm tabular-nums">
                      Đăng ký đến hết ngày {viDate(activity.registers_until)}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </section>
  );
}
