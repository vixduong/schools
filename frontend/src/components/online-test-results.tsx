import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import type { ClassAttempts, PushPreview } from "@/api/grading";
import type { OnlineTestDetail } from "@/api/online-tests";
import { STATES } from "@/components/online-test-attempts";
import { PushDialog } from "@/components/online-test-push";
import { ReleaseDialog } from "@/components/online-test-release";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { columnLabel, formatAverage } from "@/lib/grades";
import { sayTime } from "@/lib/online-tests";

type Student = ClassAttempts["students"][number];

/** A class's sittings of a test; for who marks it the results, and what is done with them. */
export function ClassResults({
  test,
  schoolClass,
  classes,
  isFetching,
  isOld,
}: {
  test: OnlineTestDetail;
  schoolClass: ClassAttempts;
  classes: ClassAttempts[]; // every one of the test
  isFetching: boolean;
  isOld: boolean; // the last reading failed: this is of one before
}) {
  const { school_class: id, school_class_name: name, students, grading } = schoolClass;
  const [asking, setAsking] = useState<"release" | "withdraw" | "push" | null>(null);
  const [pushed, setPushed] = useState<PushPreview | null>(null);
  const left = pushed?.students.filter((line) => line.outcome === "differs") ?? [];
  const waiting = students.reduce((sum, s) => sum + (s.grading?.unmarked ?? 0), 0);
  const release = grading?.release;
  const toMark = students.some((s) => s.grading?.attempts.length);
  const heading = `class-${id}`;
  return (
    <section aria-labelledby={heading} className="grid gap-3">
      <h2 id={heading} className="font-serif text-2xl font-bold">
        Lớp {name}
      </h2>
      {students.length > 0 && (
        <p className="text-sm text-ink-3 tabular-nums">
          {(Object.keys(STATES) as Student["state"][])
            .map(
              (state) =>
                `${students.filter((s) => s.state === state).length} ${STATES[state].toLowerCase()}`,
            )
            .join(" · ")}
          {waiting > 0 && ` · ${waiting} câu chờ chấm`}
        </p>
      )}
      {!grading ? (
        <p className="italic text-ink-3">Bạn không chấm lớp này nên không xem được kết quả.</p>
      ) : (
        <>
          <Said>
            {isOld && "Có thể đã cũ: "}
            {release ? (
              <>
                Đã trả bài lúc {sayTime(release.at)} · {release.by_name} ·{" "}
                {release.show_answers ? "kèm đáp án và lời giải" : "không kèm đáp án"}
              </>
            ) : (
              "Chưa trả bài: học sinh và phụ huynh chưa thấy kết quả."
            )}
          </Said>
          {release?.changed_after && (
            <Said strong>Đã sửa sau khi trả bài: học sinh đang thấy kết quả mới.</Said>
          )}
          {grading.pushes.map((push) => (
            <div key={push.column}>
              <Said>
                Đã đưa vào {columnLabel(push)} lúc {sayTime(push.at)} · {push.by_name}
              </Said>
              {push.changed.length > 0 && (
                <Said strong>
                  Kết quả đã khác với lúc đưa vào {columnLabel(push)}:{" "}
                  {named(push.changed, students)}.
                </Said>
              )}
            </div>
          ))}
          {pushed && (
            <p role="status">
              <span className="font-semibold">Đã ghi vào {columnLabel(pushed)}.</span>
              {left.length > 0 &&
                ` Giữ điểm đang có trong sổ của: ${left.map((l) => l.student_name).join(", ")}.`}
            </p>
          )}
          <div className="flex flex-wrap gap-3">
            {toMark && (
              <Button asChild variant={waiting ? "default" : "secondary"}>
                <Link
                  to="/tests/$testId/marking"
                  params={{ testId: String(test.id) }}
                  search={{ class: id }}
                  aria-label={`Chấm bài lớp ${name}`}
                >
                  Chấm bài
                </Link>
              </Button>
            )}
            <Button
              variant={waiting || release ? "secondary" : "default"}
              aria-label={`${release ? "Đổi cách trả bài" : "Trả bài"} lớp ${name}`}
              onClick={() => setAsking("release")}
            >
              {release ? "Đổi cách trả bài" : "Trả bài"}
            </Button>
            {release && (
              <Button
                variant={waiting ? "secondary" : "default"}
                aria-label={`Đưa vào sổ điểm lớp ${name}`}
                onClick={() => {
                  setPushed(null);
                  setAsking("push");
                }}
              >
                Đưa vào sổ điểm
              </Button>
            )}
            {release && (
              <Button
                variant="destructive"
                aria-label={`Thu hồi kết quả lớp ${name}`}
                onClick={() => setAsking("withdraw")}
              >
                Thu hồi kết quả
              </Button>
            )}
          </div>
        </>
      )}
      {students.length === 0 ? (
        <p className="italic text-ink-3">Lớp chưa có học sinh nào.</p>
      ) : (
        <Table aria-labelledby={heading}>
          <TableHeader>
            <TableRow>
              <TableHead>Học sinh</TableHead>
              <TableHead>Bài làm</TableHead>
              {grading && (
                <>
                  <TableHead>Kết quả</TableHead>
                  <TableHead>
                    <span className="sr-only">Chấm bài</span>
                  </TableHead>
                </>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {students.map((student) => (
              <TableRow key={student.student}>
                <TableCell className="[overflow-wrap:anywhere] whitespace-normal">
                  {student.student_name}
                </TableCell>
                <TableCell className="whitespace-normal">
                  {STATES[student.state]}
                  {student.attempts_used > 1 && ` · ${student.attempts_used} lần`}
                </TableCell>
                {grading && <Graded test={test.id} schoolClass={id} student={student} />}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {asking === "push" && (
        <PushDialog
          test={test}
          schoolClass={schoolClass}
          onPushed={setPushed}
          onClose={() => setAsking(null)}
        />
      )}
      {asking && asking !== "push" && (
        <ReleaseDialog
          test={test.id}
          schoolClass={schoolClass}
          // Once released a class has sat the test for good: its window opens no more.
          open={classes.filter((c) => c.school_class !== id && !c.grading?.release)}
          withdraw={asking === "withdraw"}
          isFetching={isFetching}
          onClose={() => setAsking(null)}
        />
      )}
    </section>
  );
}

function Graded({
  test,
  schoolClass,
  student: { student_name: name, grading },
}: {
  test: number;
  schoolClass: number;
  student: Student;
}) {
  const attempts = grading?.attempts ?? [];
  const next = attempts.find((attempt) => attempt.unmarked) ?? attempts.at(-1);
  return (
    <>
      <TableCell className="whitespace-normal tabular-nums">
        <span className="font-semibold">{formatAverage(grading?.result)}</span>
        {grading?.result != null && grading.unmarked > 0 && " · "}
        {!!grading?.unmarked && `Chờ chấm ${grading.unmarked} câu`}
        {!attempts.length && "–"}
      </TableCell>
      <TableCell className="text-right">
        {next && (
          <Button asChild variant="quiet">
            <Link
              to="/tests/$testId/marking"
              params={{ testId: String(test) }}
              search={{ class: schoolClass, attempt: next.id }}
              aria-label={`Xem bài của ${name}`}
            >
              Xem bài
            </Link>
          </Button>
        )}
      </TableCell>
    </>
  );
}

const Said = ({ strong, children }: { strong?: boolean; children: ReactNode }) => (
  <p className={strong ? "font-semibold" : undefined}>{children}</p>
);

/** The names of these students, and how many more the class does not list. */
export function named(ids: number[], students: { student: number; student_name: string }[]) {
  const names = students.filter((s) => ids.includes(s.student)).map((s) => s.student_name);
  const others = ids.length - names.length;
  return [...names, ...(others ? [`${others} học sinh khác`] : [])].join(", ");
}
