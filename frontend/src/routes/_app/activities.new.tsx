import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { meQuery } from "@/api/queries";
import { ActivityForm } from "@/components/activity-form";
import { PageHead } from "@/components/page-head";
import { reach } from "@/lib/capabilities";

export const Route = createFileRoute("/_app/activities/new")({ component: Screen });

function Screen() {
  const { data: me } = useSuspenseQuery(meQuery);
  const navigate = Route.useNavigate();
  const canMake = reach(me, "activity.manage") === "write";
  return (
    <section className="grid gap-6">
      <p>
        <Link to="/activities" className="text-sm underline underline-offset-4">
          Hoạt động
        </Link>
      </p>
      <PageHead
        title="Hoạt động mới"
        lead={
          canMake
            ? "Lưu thành bản nháp. Học sinh và phụ huynh chỉ thấy khi bạn mở đăng ký."
            : "Bạn không có quyền tạo hoạt động."
        }
        art="today"
      />
      {canMake && (
        <ActivityForm
          me={me}
          onSaved={({ id }) =>
            navigate({ to: "/activities/$activityId", params: { activityId: String(id) } })
          }
        />
      )}
    </section>
  );
}
