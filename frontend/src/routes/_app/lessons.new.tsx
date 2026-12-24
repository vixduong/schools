import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { meQuery } from "@/api/queries";
import { LessonForm, useLessonDraft } from "@/components/lesson-form";
import { PageHead } from "@/components/page-head";
import { reach } from "@/lib/capabilities";

export const Route = createFileRoute("/_app/lessons/new")({ component: Screen });

function Screen() {
  const { data: me } = useSuspenseQuery(meQuery);
  const canWrite = reach(me, "question.author") === "write";
  return (
    <section className="grid gap-6">
      <p>
        <Link to="/lessons" className="text-sm underline underline-offset-4">
          Danh sách bài giảng
        </Link>
      </p>
      <PageHead
        title="Bài giảng mới"
        lead={
          canWrite
            ? "Lưu xong, bạn chọn lớp để giao. Học sinh chưa thấy bài trước khi giao."
            : "Bạn không có quyền soạn bài giảng."
        }
        art="subjects"
      />
      {canWrite && <New />}
    </section>
  );
}

function New() {
  return <LessonForm drafted={useLessonDraft()} />;
}
