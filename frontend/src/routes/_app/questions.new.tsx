import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { meQuery } from "@/api/queries";
import { PageHead } from "@/components/page-head";
import { QuestionForm } from "@/components/question-form";
import { reach } from "@/lib/capabilities";

export const Route = createFileRoute("/_app/questions/new")({ component: Screen });

function Screen() {
  const { data: me } = useSuspenseQuery(meQuery);
  const canWrite = reach(me, "question.author") === "write";
  return (
    <section className="grid gap-6">
      <p>
        <Link to="/questions" className="text-sm underline underline-offset-4">
          Ngân hàng câu hỏi
        </Link>
      </p>
      <PageHead
        title="Câu hỏi mới"
        lead={
          canWrite
            ? "Lưu xong, giáo viên trong tổ xem và sao chép được câu hỏi này."
            : "Bạn không có quyền viết câu hỏi."
        }
        art="subjects"
      />
      {canWrite && <QuestionForm />}
    </section>
  );
}
