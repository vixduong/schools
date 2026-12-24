import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { testAttemptsQuery, testQuery } from "@/api/online-tests";
import { ClassResults } from "@/components/online-test-results";
import { PageHead } from "@/components/page-head";
import { TEST_KINDS } from "@/lib/online-tests";

export const Route = createFileRoute("/_app/tests/$testId_/results")({ component: Screen });

function Screen() {
  const { testId } = Route.useParams();
  const { data: test, isError: noTest } = useQuery(testQuery(Number(testId)));
  const classes = useQuery(testAttemptsQuery(Number(testId)));
  const failed = (noTest && !test) || (classes.isError && !classes.data);
  return (
    <section className="grid gap-6">
      <p>
        <Link
          to="/tests/$testId"
          params={{ testId }}
          className="text-sm underline underline-offset-4"
        >
          Về bài kiểm tra
        </Link>
      </p>
      <PageHead
        title="Kết quả"
        lead={
          test && (
            <span className="[overflow-wrap:anywhere]">
              {test.title} · {test.subject_name} · {TEST_KINDS[test.kind]} · {test.term_name}
            </span>
          )
        }
        art="gradebook"
      />
      {failed && (
        <p role="alert" className="text-destructive">
          Không tải được kết quả. Bài có thể không tồn tại, hoặc bạn không có quyền xem; kiểm tra
          mạng rồi tải lại trang.
        </p>
      )}
      {classes.isError && classes.data && (
        <p role="alert" className="text-destructive">
          Không đọc lại được kết quả của các lớp. Những gì đang hiện có thể đã cũ; kiểm tra mạng rồi
          tải lại trang.
        </p>
      )}
      {!failed && !(test && classes.data) && <p className="italic text-ink-3">Đang tải kết quả…</p>}
      {classes.data?.length === 0 && (
        <p className="italic text-ink-3">Bài chưa giao cho lớp nào.</p>
      )}
      {test && classes.data && (
        <div className="grid max-w-3xl gap-10">
          {classes.data.map((schoolClass) => (
            <ClassResults
              key={schoolClass.school_class}
              test={test}
              schoolClass={schoolClass}
              classes={classes.data}
              isFetching={classes.isFetching}
              isOld={classes.isError}
            />
          ))}
        </div>
      )}
    </section>
  );
}
