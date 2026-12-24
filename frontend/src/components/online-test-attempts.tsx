import { useQuery } from "@tanstack/react-query";
import { type StudentAttempts, testAttemptsQuery } from "@/api/online-tests";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { sayTime } from "@/lib/online-tests";

export const STATES: Record<StudentAttempts["state"], string> = {
  submitted: "Đã nộp",
  running: "Đang làm",
  not_started: "Chưa làm",
};

/** Who has sat a published test, by class; nothing of what they answered. */
export function TestAttempts({ test }: { test: number }) {
  const classes = useQuery(testAttemptsQuery(test));
  if (classes.isPending)
    return <p className="italic text-ink-3">Đang tải danh sách học sinh làm bài…</p>;
  if (!classes.data)
    return (
      <p role="alert" className="text-destructive">
        Không tải được danh sách học sinh làm bài. Kiểm tra mạng rồi tải lại trang.
      </p>
    );
  return classes.data.map(({ school_class, school_class_name, students }) => (
    <section key={school_class} aria-labelledby={`attempts-${school_class}`} className="grid gap-2">
      <h3 id={`attempts-${school_class}`} className="font-semibold">
        Lớp {school_class_name}
      </h3>
      {students.length === 0 ? (
        <p className="italic text-ink-3">Lớp chưa có học sinh nào.</p>
      ) : (
        <>
          <p className="text-sm text-ink-3 tabular-nums">
            {(Object.keys(STATES) as StudentAttempts["state"][])
              .map(
                (state) =>
                  `${students.filter((s) => s.state === state).length} ${STATES[state].toLowerCase()}`,
              )
              .join(" · ")}
          </p>
          <Table aria-labelledby={`attempts-${school_class}`}>
            <TableHeader>
              <TableRow>
                <TableHead>Học sinh</TableHead>
                <TableHead>Bài làm</TableHead>
                <TableHead>Nộp lúc</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {students.map((student) => (
                <TableRow key={student.student}>
                  <TableCell className="[overflow-wrap:anywhere] whitespace-normal">
                    {student.student_name}
                  </TableCell>
                  <TableCell>
                    {STATES[student.state]}
                    {student.attempts_used > 1 && ` · ${student.attempts_used} lần`}
                  </TableCell>
                  <TableCell className="tabular-nums">
                    {student.submitted_at ? sayTime(student.submitted_at) : "–"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </>
      )}
    </section>
  ));
}
