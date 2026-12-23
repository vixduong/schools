import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { LockIcon } from "lucide-react";
import { gradebookQuery } from "@/api/grades";
import { GradebookGrid } from "@/components/gradebook-grid";
import { LifecycleChips } from "@/components/gradebook-steps";
import { PageHead } from "@/components/page-head";
import { sourceName } from "@/lib/messages";

export const Route = createFileRoute("/_app/gradebook/$gradebookId")({ component: Screen });

function Screen() {
  const { gradebookId } = Route.useParams();
  const book = useQuery(gradebookQuery(Number(gradebookId)));
  return (
    <section className="grid gap-4">
      <p>
        <Link to="/gradebook" className="text-sm underline underline-offset-4">
          Các sổ điểm
        </Link>
      </p>
      <PageHead title="Sổ điểm" art="gradebook">
        {book.data && (
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
            <LifecycleChips status={book.data.status} />
            {book.data.semester_locked && (
              <p className="flex items-center gap-1 text-sm font-semibold">
                <LockIcon aria-hidden="true" className="size-4" />
                Học kỳ đã khóa
              </p>
            )}
          </div>
        )}
      </PageHead>
      {book.isPending && <p className="italic text-ink-3">Đang tải sổ điểm…</p>}
      {book.isError && !book.data && (
        <p role="alert" className="text-destructive">
          Không mở được sổ điểm. Sổ có thể không tồn tại, hoặc bạn không có quyền xem; kiểm tra mạng
          rồi tải lại trang.
        </p>
      )}
      {book.data && (
        <>
          <p className="italic text-ink-3">
            <span className="font-semibold not-italic text-foreground">
              {book.data.subject_name}
            </span>{" "}
            · lớp {book.data.class_name} · {book.data.term_name} · theo{" "}
            {sourceName(book.data.profile_source)}
          </p>
          <GradebookGrid key={book.data.id} book={book.data} />
        </>
      )}
    </section>
  );
}
