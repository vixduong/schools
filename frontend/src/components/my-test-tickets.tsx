import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type MyTest, myTestsQuery } from "@/api/my-tests";
import { Ticket } from "@/components/ticket";
import { Button } from "@/components/ui/button";
import { sayTime } from "@/lib/online-tests";

/** The online tests a student can sit now; nothing when there are none. */
export function MyTestTickets({ account }: { account: number }) {
  const tests = useQuery(myTestsQuery(account));
  if (tests.isError && !tests.data)
    return (
      <p role="alert" className="mt-6 text-destructive">
        Không tải được bài kiểm tra. Kiểm tra mạng rồi tải lại trang.
      </p>
    );
  const open = tests.data?.filter((test) => test.state === "open") ?? [];
  if (!open.length) return null;
  return (
    <div className="mt-6 grid items-start gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {open.map((test) => (
        <Ticket
          key={test.id}
          pin="open"
          state="Bài kiểm tra đang mở"
          reference={`${test.subject_name} · ${test.minutes} phút`}
        >
          <p className="[overflow-wrap:anywhere]">{test.title}</p>
          <p className="text-sm text-ink-3 tabular-nums">Đóng lúc {sayTime(test.closes_at)}</p>
          {test.running ? (
            <ContinueLink test={test} attempt={test.running} />
          ) : (
            <Button asChild className="justify-self-start">
              <Link to="/my-tests" aria-label={`Vào làm bài, ${test.title}`}>
                Vào làm bài
              </Link>
            </Button>
          )}
        </Ticket>
      ))}
    </div>
  );
}

export function ContinueLink({
  test,
  attempt,
  id,
}: {
  test: MyTest;
  attempt: number;
  id?: string;
}) {
  return (
    <Button asChild className="justify-self-start">
      <Link
        id={id}
        to="/my-tests/attempts/$attemptId"
        params={{ attemptId: String(attempt) }}
        aria-label={`Làm tiếp, ${test.title}`}
      >
        Làm tiếp
      </Link>
    </Button>
  );
}
