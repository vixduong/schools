import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { testsToApproveQuery } from "@/api/online-tests";
import { Ticket } from "@/components/ticket";
import { Button } from "@/components/ui/button";
import { gradeInText } from "@/lib/age-groups";
import { TEST_KINDS } from "@/lib/online-tests";

/** The periodic tests that wait for this member to approve or return them. */
export function TestTickets() {
  const waiting = useQuery(testsToApproveQuery);
  return (
    <>
      {waiting.isPending && <p className="italic text-ink-3">Đang tải bài chờ duyệt…</p>}
      {waiting.isError && (
        <p role="alert" className="text-destructive">
          Không tải được các bài chờ duyệt. Kiểm tra mạng rồi tải lại trang.
        </p>
      )}
      {waiting.data?.length === 0 && (
        <p className="italic text-ink-3">Không có bài kiểm tra nào chờ duyệt.</p>
      )}
      {waiting.data?.map((test) => (
        <Ticket
          key={test.id}
          pin="waiting"
          state="Bài chờ duyệt"
          reference={`${test.subject_name} · ${gradeInText(test.grade_number)} · ${test.author_name}`}
        >
          <p className="[overflow-wrap:anywhere]">
            {test.title} · {TEST_KINDS[test.kind]}
          </p>
          <Button asChild variant="quiet" className="justify-self-start">
            <Link
              to="/tests/$testId"
              params={{ testId: String(test.id) }}
              aria-label={`Xem bài ${test.title}`}
            >
              Xem bài
            </Link>
          </Button>
        </Ticket>
      ))}
    </>
  );
}
