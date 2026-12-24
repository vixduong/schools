import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { meQuery } from "@/api/queries";
import type { QuestionFilters } from "@/api/questions";
import { PageHead } from "@/components/page-head";
import { BankFilters, BankList } from "@/components/question-bank";
import { Button } from "@/components/ui/button";
import { reach } from "@/lib/capabilities";
import { plainText } from "@/lib/content";
import { DIFFICULTIES, GRADES, KINDS, oneOf } from "@/lib/questions";

export const Route = createFileRoute("/_app/questions/")({
  // Read in the screen (`filtersOf`): what is imported for it here would load with the first page.
  validateSearch: (search: Record<string, unknown>) => search,
  component: Screen,
});

/** The filters an address names; anything else in it is no filter. */
const filtersOf = (search: Record<string, unknown>): QuestionFilters => ({
  subject: Number(search.subject) || undefined,
  grade: GRADES.find((grade) => grade === Number(search.grade)),
  chapter: search.chapter ? String(search.chapter) : undefined,
  kind: oneOf(KINDS, search.kind),
  difficulty: oneOf(DIFFICULTIES, search.difficulty),
  mine: search.mine === true || undefined,
  archived: search.archived === true || undefined,
});

function Screen() {
  const { data: me } = useSuspenseQuery(meQuery);
  const canSee = !!reach(me, "question.view");
  return (
    <section className="grid gap-6">
      <PageHead
        title="Ngân hàng câu hỏi"
        lead={
          canSee
            ? "Câu hỏi của tổ, dùng chung giữa các giáo viên."
            : "Bạn không có quyền xem ngân hàng câu hỏi."
        }
        art="subjects"
      >
        {reach(me, "question.author") === "write" && (
          <Button asChild className="mt-3">
            <Link to="/questions/new">Viết câu hỏi</Link>
          </Button>
        )}
      </PageHead>
      {canSee && <Bank />}
    </section>
  );
}

function Bank() {
  const filters = filtersOf(Route.useSearch());
  const navigate = Route.useNavigate();
  return (
    <div className="grid max-w-4xl gap-6">
      <BankFilters
        filters={filters}
        onChange={(part) => navigate({ search: { ...filters, ...part } })}
      />
      <BankList
        filters={filters}
        action={(question) => (
          <Button asChild variant="quiet">
            <Link
              to="/questions/$questionId"
              params={{ questionId: String(question.id) }}
              aria-label={`Mở câu hỏi: ${plainText(question.content).trim().slice(0, 80)}`}
            >
              Mở câu hỏi
            </Link>
          </Button>
        )}
      />
    </div>
  );
}
