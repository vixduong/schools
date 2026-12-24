import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { testAttemptsQuery, testQuery } from "@/api/online-tests";
import { meQuery } from "@/api/queries";
import { Marking } from "@/components/online-test-marking";
import { PageHead } from "@/components/page-head";

const idOf = (value: unknown) => Number(value) || undefined;

export const Route = createFileRoute("/_app/tests/$testId_/marking")({
  validateSearch: (search: Record<string, unknown>): { class?: number; attempt?: number } => ({
    class: idOf(search.class),
    attempt: idOf(search.attempt),
  }),
  component: Screen,
});

function Screen() {
  const { testId } = Route.useParams();
  const { class: classId, attempt } = Route.useSearch();
  const { data: me } = useSuspenseQuery(meQuery);
  const { data: test, isError: noTest } = useQuery(testQuery(Number(testId)));
  const classes = useQuery(testAttemptsQuery(Number(testId)));
  const schoolClass = classes.data?.find((c) => c.school_class === classId);
  const failed = (noTest && !test) || (classes.isError && !classes.data);
  return (
    <section className="grid gap-6">
      <p>
        <Link
          to="/tests/$testId/results"
          params={{ testId }}
          className="text-sm underline underline-offset-4"
        >
          Về kết quả
        </Link>
      </p>
      <PageHead
        title="Chấm bài"
        lead={
          test && (
            <span className="[overflow-wrap:anywhere]">
              {schoolClass && `Lớp ${schoolClass.school_class_name} · `}
              {test.title} · {test.subject_name}
            </span>
          )
        }
        art="gradebook"
      />
      {failed && (
        <p role="alert" className="text-destructive">
          Không tải được bài làm của lớp. Kiểm tra mạng rồi tải lại trang.
        </p>
      )}
      {!failed && !(test && classes.data) && (
        <p className="italic text-ink-3">Đang tải bài làm của lớp…</p>
      )}
      {test && classes.data && !schoolClass?.grading && (
        <p className="italic text-ink-3">Bạn không chấm bài của lớp này.</p>
      )}
      {test && schoolClass?.grading && (
        <Marking
          key={`${me.account.id} ${testId} ${classId} ${attempt}`}
          account={me.account.id}
          test={test}
          schoolClass={schoolClass}
          first={attempt}
        />
      )}
    </section>
  );
}
