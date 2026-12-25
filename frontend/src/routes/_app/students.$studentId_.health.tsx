import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { api } from "@/api/client";
import {
  type Growth,
  type HealthCondition,
  healthRecordQuery,
  readHealthRecord,
} from "@/api/preschool";
import { GrowthDialog, GrowthSection } from "@/components/growth-record";
import {
  ChangeConditionDialog,
  ConditionDialog,
  ConditionsSection,
  type ConditionsSource,
} from "@/components/health-conditions";
import { PageHead } from "@/components/page-head";
import { Button } from "@/components/ui/button";
import { type Condition, conditionText } from "@/lib/health";
import { momentOn } from "@/lib/medicine";
import { schoolClock } from "@/lib/timetable";
import { useNow } from "@/lib/use-now";

export const Route = createFileRoute("/_app/students/$studentId_/health")({ component: Screen });

function Screen() {
  const { studentId } = Route.useParams();
  // Keyed: what is open or typed is of one child.
  return <Record key={studentId} student={Number(studentId)} />;
}

type Doing =
  | { what: "write"; row?: Condition }
  | { what: "accept" | "end"; row: Condition }
  | { what: "growth"; row: Growth };

/** The health record of a Preschool child, for the class's teachers and the principal board. */
function Record({ student }: { student: number }) {
  const query = healthRecordQuery(student);
  const record = useQuery(query);
  const today = schoolClock(useNow()).day;
  // As it was on the screen when it was pressed: the record may be read again meanwhile.
  const [doing, setDoing] = useState<Doing>();
  const unread = record.isError || record.isPaused; // offline a read waits, and says nothing
  if (record.isPending && !unread) return <p className="italic text-ink-3">Đang tải…</p>;
  if (!record.data)
    return (
      <p role="alert" className="text-destructive">
        Không mở được hồ sơ sức khỏe. Kiểm tra mạng rồi tải lại trang; nếu vẫn lỗi, bạn có thể không
        có quyền xem hồ sơ của trẻ này.
      </p>
    );
  const { name, can_write, conditions, growth } = record.data;
  const child = { id: student, name };
  const source: ConditionsSource = {
    child,
    list: conditions,
    queryKey: query.queryKey,
    read: () => readHealthRecord(student),
    write: (words, corrects) =>
      api.POST("/api/preschool/students/{id}/conditions/", {
        params: { path: { id: student } },
        body: { ...words, corrects } as HealthCondition,
      }),
  };
  const close = () => setDoing(undefined);
  const button = (row: Condition, what: "write" | "accept" | "end", label: string) => (
    <Button
      variant="quiet"
      className="max-sm:h-11"
      aria-label={`${label}, ${conditionText(row)}`}
      onClick={() => setDoing({ what, row })}
    >
      {label}
    </Button>
  );
  return (
    <section>
      <PageHead title={name} lead="Hồ sơ sức khỏe" art="gradebook" />
      <p className="mt-6 text-sm text-ink-3">Đọc lúc {momentOn(record.dataUpdatedAt, today)}.</p>
      {unread && (
        <p role="alert" className="text-sm text-destructive">
          Không đọc lại được hồ sơ. Dưới đây là bản đọc trước đó, có thể đã cũ. Kiểm tra mạng rồi
          tải lại trang.
        </p>
      )}
      <ConditionsSection
        list={conditions}
        empty="Trường chưa ghi gì. Trẻ vẫn có thể có dị ứng: hỏi phụ huynh nếu chưa chắc."
        actions={
          can_write
            ? (row) => (
                <>
                  {row.proposed && button(row, "accept", "Xác nhận")}
                  {button(row, "write", "Sửa")}
                  {button(row, "end", "Kết thúc")}
                </>
              )
            : undefined
        }
      >
        {can_write && (
          <Button
            variant="secondary"
            className="justify-self-start max-sm:h-11"
            onClick={() => setDoing({ what: "write" })}
          >
            Thêm dị ứng, bệnh hoặc chế độ ăn
          </Button>
        )}
      </ConditionsSection>
      <GrowthSection
        growth={growth}
        onCorrect={can_write ? (row) => setDoing({ what: "growth", row }) : undefined}
      />
      {doing?.what === "write" && (
        <ConditionDialog
          source={source}
          corrects={doing.row}
          title={doing.row ? `Sửa ghi nhận của ${name}` : `Ghi cho ${name}`}
          description={
            doing.row
              ? "Bản mới thay bản cũ ngay, và được tính là trường đã xác nhận. Bản cũ vẫn còn trong hồ sơ."
              : "Lớp thấy cạnh tên trẻ khi mở hoặc đọc lại trang, phụ huynh cũng đọc được. Đã lưu thì không xóa được, chỉ sửa hoặc kết thúc."
          }
          submit="Lưu vào hồ sơ"
          onClose={close}
        />
      )}
      {(doing?.what === "accept" || doing?.what === "end") && (
        <ChangeConditionDialog
          source={source}
          row={doing.row}
          change={doing.what}
          onClose={close}
        />
      )}
      {doing?.what === "growth" && (
        <GrowthDialog
          child={child}
          row={doing.row}
          growth={growth}
          queryKey={query.queryKey}
          onClose={close}
        />
      )}
    </section>
  );
}
