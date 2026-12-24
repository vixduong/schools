import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { attemptQuery } from "@/api/my-tests";
import { meQuery } from "@/api/queries";
import { AttemptSheet } from "@/components/attempt-sheet";
import { PageHead } from "@/components/page-head";

export const Route = createFileRoute("/_app/my-tests/attempts/$attemptId")({ component: Screen });

function Screen() {
  const { data: me } = useSuspenseQuery(meQuery);
  const id = Number(Route.useParams().attemptId);
  const attempt = useQuery(attemptQuery(me.account.id, id));
  const { data: take, isFetching } = attempt;
  return (
    <section className="grid gap-6">
      <p>
        <Link to="/my-tests" className="text-sm underline underline-offset-4">
          Danh sách bài kiểm tra
        </Link>
      </p>
      {!take && <PageHead title="Bài kiểm tra" art="gradebook" />}
      {attempt.isPending && (
        <p className="italic text-ink-3">
          {attempt.fetchStatus === "paused"
            ? "Đang mất mạng. Có mạng lại thì bài tự mở."
            : "Đang tải bài kiểm tra…"}
        </p>
      )}
      {attempt.isError && !take && (
        <p role="alert" className="text-destructive">
          Không mở được bài kiểm tra. Có thể đây không phải bài của bạn; kiểm tra mạng rồi tải lại
          trang.
        </p>
      )}
      {take && (
        // Of one student: nothing typed by another stays on the screen.
        <AttemptSheet
          key={`${me.account.id}-${take.id}`}
          account={me.account.id}
          take={take}
          isFetching={isFetching}
          onRead={() => void attempt.refetch({ cancelRefetch: false })}
        />
      )}
    </section>
  );
}
