import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/api/client";
import { type Child, type ChildCondition, childHealthQuery, readChildHealth } from "@/api/portal";
import { meQuery } from "@/api/queries";
import { GrowthSection } from "@/components/growth-record";
import { ConditionDialog, ConditionsSection } from "@/components/health-conditions";
import { Button } from "@/components/ui/button";
import { reachesStudent } from "@/lib/capabilities";
import { SEEN_WHEN_READ } from "@/lib/health";

/** The health record of one Preschool child for the family, who add to it and change nothing. Keyed
 * by child where it is used: what is typed is of one child. */
export function ChildHealthBlock({ child }: { child: Child }) {
  const { data: me } = useSuspenseQuery(meQuery);
  const query = childHealthQuery(child.id);
  const health = useQuery(query);
  const [telling, setTelling] = useState(false);
  const { data } = health;
  const unread = health.isError || health.isPaused; // offline a read waits, and says nothing
  return (
    <>
      <ConditionsSection
        list={data?.conditions ?? []}
        empty={data && "Chưa ghi gì. Trẻ có dị ứng thì báo để giáo viên biết khi cho ăn."}
      >
        {health.isPending && !unread && <p className="italic text-ink-3">Đang tải…</p>}
        {unread && (
          <p role="alert" className="text-destructive">
            {data
              ? "Không đọc lại được hồ sơ sức khỏe. Dưới đây là bản đọc trước đó, có thể đã cũ."
              : "Không tải được hồ sơ sức khỏe."}{" "}
            Kiểm tra mạng rồi tải lại trang.
          </p>
        )}
        {data && reachesStudent(me, "child_health.propose", child.id) && (
          <>
            <p>{SEEN_WHEN_READ} Muốn sửa hoặc bỏ điều đã báo thì nhờ giáo viên của lớp.</p>
            <Button
              variant="secondary"
              className="justify-self-start max-sm:h-11"
              onClick={() => setTelling(true)}
            >
              Báo dị ứng, bệnh hoặc chế độ ăn
            </Button>
          </>
        )}
      </ConditionsSection>
      {data && <GrowthSection growth={data.growth} />}
      {data && telling && (
        <ConditionDialog
          source={{
            child,
            list: data.conditions,
            queryKey: query.queryKey,
            read: () => readChildHealth(child.id),
            write: (words) =>
              api.POST("/api/portal/children/{id}/conditions/", {
                params: { path: { id: child.id } },
                body: words as ChildCondition,
              }),
          }}
          title={`Báo cho trường về ${child.name}`}
          description={`${SEEN_WHEN_READ} Có kèm chữ chưa xác nhận cho đến khi giáo viên xác nhận. Gửi rồi thì không tự sửa được.`}
          submit="Báo cho trường"
          onClose={() => setTelling(false)}
        />
      )}
    </>
  );
}
