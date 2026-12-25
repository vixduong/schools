import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { stageQuery } from "@/api/observation";
import { PageHead } from "@/components/page-head";
import { StageAssessments } from "@/components/stage-sheet";
import { stageDays } from "@/lib/observation";

export const Route = createFileRoute("/_app/stages/$stageId")({ component: Screen });

function Screen() {
  const { stageId } = Route.useParams();
  const stage = useQuery(stageQuery(Number(stageId)));
  const { data: sheet } = stage;
  const unread = stage.isError || stage.isPaused; // offline a read waits, and says nothing
  return (
    <section className="grid gap-6">
      <PageHead
        title={<span className="wrap-anywhere">{sheet?.name ?? "Đánh giá giai đoạn"}</span>}
        lead={sheet && `Lớp ${sheet.class_name} · ${stageDays(sheet)}`}
        art="gradebook"
      />
      {sheet && (
        <p>
          <Link
            to="/classes/$classId/stages"
            params={{ classId: String(sheet.school_class) }}
            className="underline underline-offset-4"
          >
            Các giai đoạn của lớp {sheet.class_name}
          </Link>
        </p>
      )}
      {stage.isPending && !unread && <p className="italic text-ink-3">Đang tải giai đoạn…</p>}
      {!sheet && unread && (
        <p role="alert" className="text-destructive">
          Không mở được giai đoạn này. Kiểm tra mạng rồi tải lại trang; nếu vẫn lỗi, giai đoạn có
          thể đã bị xóa hoặc bạn không có quyền xem.
        </p>
      )}
      {sheet && <StageAssessments key={sheet.id} sheet={sheet} unread={unread} />}
    </section>
  );
}
