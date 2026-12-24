import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useState } from "react";
import { conductQuery, traitQuery } from "@/api/grades";
import { meQuery } from "@/api/queries";
import {
  type ClassResults,
  classResultsQuery,
  type InternalRating,
  type ResultCause,
  type ResultScheme,
  type StudentResults,
} from "@/api/results";
import { Field } from "@/components/auth-page";
import { PageHead } from "@/components/page-head";
import { PrimaryResults } from "@/components/primary-results";
import { Causes, Group, Learning, Value, Year } from "@/components/result-parts";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { viDate } from "@/lib/attendance";
import { reach } from "@/lib/capabilities";
import { conductLabel, labelOf } from "@/lib/conduct";
import { describeAverage, SEMESTER_STATE } from "@/lib/grades";
import { sharedCauses } from "@/lib/results";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/classes/$classId/results")({
  validateSearch: (search: Record<string, unknown>): { term?: number } => ({
    term: Number(search.term) || undefined,
  }),
  component: Screen,
});

function Screen() {
  const classId = Number(Route.useParams().classId);
  const asked = Route.useSearch().term;
  const navigate = Route.useNavigate();
  const { data: me } = useSuspenseQuery(meQuery);
  // The results name no class or terms: the conduct sheet does, and the same members read it.
  // `conductQuery` keeps the term it opened on across refetches.
  const conduct = useQuery(conductQuery(classId));
  // The conduct sheet refuses a Primary class: its trait sheet names the class, the terms and the
  // trait levels. Asked at the first refusal, not after the retries.
  const traits = useQuery({
    ...traitQuery(classId, "mid_term"),
    enabled: conduct.failureCount > 0,
    retry: false,
  });
  // By data, not by status: a refetch of the refused sheet clears its error for a moment.
  const context = conduct.data ?? traits.data;
  const terms = context?.terms ?? [];
  const term = terms.find((t) => t.id === asked) ?? terms.find((t) => t.id === context?.term);
  const results = useQuery({
    ...classResultsQuery(classId, term?.id ?? 0),
    enabled: term !== undefined,
  });
  const failed = (conduct.isError && traits.isError) || results.isError;

  return (
    <section className="grid gap-6">
      <PageHead
        title={`Kết quả${context ? ` lớp ${context.class_name}` : ""}`}
        lead={
          traits.data
            ? "Xếp loại cả năm và danh hiệu của từng học sinh."
            : "Kết quả học tập và rèn luyện của từng học sinh."
        }
        art="gradebook"
      />
      {failed && (
        <p role="alert" className="text-destructive">
          Không tải được kết quả lớp. Kiểm tra mạng rồi tải lại trang; nếu vẫn lỗi, bạn có thể không
          có quyền xem lớp này.
        </p>
      )}
      {context && terms.length === 0 && (
        <p className="italic text-ink-3">Năm học của lớp chưa có học kỳ nào.</p>
      )}
      {term && (
        <div className="max-w-64">
          <Field id="term" label="Học kỳ">
            <NativeSelect
              id="term"
              value={term.id}
              onChange={(e) => navigate({ search: { term: Number(e.target.value) } })}
            >
              {terms.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </NativeSelect>
          </Field>
        </div>
      )}
      {/* A Primary class has no report card yet. */}
      {!traits.data && reach(me, "report_card.view") && (
        <Link
          to="/classes/$classId/report-cards"
          params={{ classId: String(classId) }}
          className="w-fit underline underline-offset-4"
        >
          Học bạ lớp
        </Link>
      )}
      {!failed && (context ? term && results.isPending : true) && (
        <p className="italic text-ink-3">Đang tải…</p>
      )}
      {term &&
        results.data &&
        ("form" in results.data ? (
          traits.data && (
            <PrimaryResults
              key={`${classId}-${term.id}`}
              classId={classId}
              term={term.id}
              termName={term.name}
              results={results.data}
              levels={traits.data.levels}
            />
          )
        ) : (
          <Results key={`${classId}-${term.id}`} termName={term.name} results={results.data} />
        ))}
    </section>
  );
}

/** Per part, the causes every student of the class has. */
type Shared = { semester: ResultCause[]; year: ResultCause[] };

function Results({ termName, results }: { termName: string; results: ClassResults }) {
  const inClass = results.students.filter((s) => s.left_on === null);
  const shared: Shared = {
    semester: sharedCauses(inClass.map((s) => s.semester.learning.missing)),
    year: sharedCauses(inClass.flatMap((s) => (s.year ? [s.year.learning.missing] : []))),
  };
  return (
    <div className="grid max-w-4xl gap-4">
      {!results.locked && (
        <p className="italic text-ink-3">Học kỳ chưa khóa nên kết quả còn có thể thay đổi.</p>
      )}
      {results.not_taught.length > 0 && (
        <p className="text-sm text-ink-3">
          Không tính vào kết quả {termName} vì không có giáo viên dạy:{" "}
          {results.not_taught.map((s) => s.subject_name).join(", ")}.
        </p>
      )}
      <ClassCauses id="class-semester" title={termName} missing={shared.semester} />
      <ClassCauses id="class-year" title="Cả năm" missing={shared.year} />
      {results.students.length === 0 ? (
        <p className="italic text-ink-3">Lớp chưa có học sinh trong học kỳ này.</p>
      ) : (
        <ul aria-label="Học sinh" className="grid divide-y divide-border border-y border-border">
          {results.students.map((student) => (
            <Row
              key={student.id}
              student={student}
              termName={termName}
              results={results}
              shared={shared}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/** What keeps the rating open for the whole class, said here instead of under every name. */
function ClassCauses({
  id,
  title,
  missing,
}: {
  id: string;
  title: string;
  missing: ResultCause[];
}) {
  if (missing.length === 0) return null;
  return (
    <div role="group" aria-labelledby={id} className="grid gap-1 text-sm">
      <p id={id} className="font-semibold">
        {title}, cả lớp chưa đủ dữ liệu:
      </p>
      <Causes missing={missing} />
    </div>
  );
}

/** One student: the ratings, and on opening the name, the averages per subject. A student who left
 * has no rating, so nothing to open. */
function Row({
  student,
  termName,
  results,
  shared,
}: {
  student: StudentResults;
  termName: string;
  results: ClassResults;
  shared: Shared;
}) {
  const [open, setOpen] = useState(false);
  const { name, semester, year } = student;
  const left = student.left_on !== null;
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;

  return (
    <li className="grid gap-2 py-4 lg:grid-cols-[minmax(10rem,14rem)_minmax(0,1fr)] lg:gap-x-4">
      <div>
        <h2 className="font-sans font-semibold wrap-anywhere">
          {left ? (
            <span className="pl-6">{name}</span>
          ) : (
            <Button
              variant="ghost"
              className="h-auto max-w-full justify-start px-0 py-0 text-left font-semibold whitespace-normal has-[>svg]:px-0"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              <Chevron aria-hidden="true" className="size-4 shrink-0" />
              <span className="min-w-0 wrap-anywhere">{name}</span>
            </Button>
          )}
        </h2>
        <div className="pl-6 text-sm italic text-ink-3">
          {student.left_on && <p>Rời lớp ngày {viDate(student.left_on)}</p>}
          {student.arrived_on && <p>Chuyển đến ngày {viDate(student.arrived_on)}</p>}
        </div>
      </div>
      {!left && (
        <div
          className={cn("grid content-start gap-4 pl-6 text-sm lg:pl-0", year && "sm:grid-cols-2")}
        >
          <Group id={`semester-${student.id}`} title={termName}>
            <Value term="Học tập">
              <Learning rating={semester.learning} shared={shared.semester} />
            </Value>
            <Value term="Rèn luyện">
              <span className={cn(semester.conduct && "font-semibold")}>
                {conductLabel(semester.conduct)}
              </span>
            </Value>
          </Group>
          {year && (
            <Group id={`year-${student.id}`} title="Cả năm">
              <Year year={year} arrived={student.arrived_on !== null} shared={shared.year} />
            </Group>
          )}
          {!!student.internal?.length && (
            <Internal
              id={`internal-${student.id}`}
              entries={student.internal}
              schemes={results.schemes ?? []}
              termName={termName}
            />
          )}
        </div>
      )}
      {open && <Averages student={student} termName={termName} results={results} />}
    </li>
  );
}

const NO_INTERNAL: Record<Exclude<InternalRating["state"], "final">, string> = {
  insufficient: "Chưa đủ dữ liệu",
  left: "Đã rời lớp",
  unavailable: "Chưa xét được",
};

/** What the School's own schemes give one student, set apart from the official results. */
function Internal({
  id,
  entries,
  schemes,
  termName,
}: {
  id: string;
  entries: InternalRating[];
  schemes: ResultScheme[];
  termName: string;
}) {
  return (
    <Group
      id={id}
      title="Nội bộ (của trường)"
      className="border-t border-dashed border-border pt-2 sm:col-span-full"
      columns="grid-cols-2 sm:grid-cols-[14rem_minmax(0,1fr)]"
    >
      {entries.map(({ scheme: pk, level, state }) => {
        const scheme = schemes.find((s) => s.id === pk);
        return (
          <Value
            key={pk}
            term={
              <>
                <span className="block wrap-anywhere">{scheme?.name}</span>
                <span className="block text-xs">
                  {scheme?.period === "year" ? "Cả năm" : termName}
                </span>
              </>
            }
          >
            {state !== "final" ? (
              labelOf(NO_INTERNAL, state)
            ) : level === null ? (
              "Không đạt mức nào"
            ) : (
              <span className="font-semibold wrap-anywhere">{level}</span>
            )}
          </Value>
        );
      })}
    </Group>
  );
}

type Average = StudentResults["averages"][number]["semester"];

/** The averages per subject; the year's beside them in the last term of a two-term year. */
function Averages({
  student,
  termName,
  results,
}: {
  student: StudentResults;
  termName: string;
  results: ClassResults;
}) {
  const found = new Map(student.averages.map((a) => [a.subject, a]));
  const hasYear =
    results.is_last_term &&
    student.averages.some((a) => a.year !== null && a.year.reason !== "terms");
  if (results.subjects.length === 0)
    return <p className="pl-6 text-sm italic text-ink-3 lg:col-span-2">Lớp chưa có môn nào.</p>;
  return (
    <table
      aria-label={`Điểm trung bình của ${student.name}`}
      className="w-full max-w-xl text-sm lg:col-span-2"
    >
      <thead>
        <tr className="border-b-[1.5px] border-foreground text-left">
          <th scope="col" className="py-1.5 pr-3 pl-6">
            Môn
          </th>
          <th scope="col" className="py-1.5 pr-3">
            {termName}
          </th>
          {hasYear && (
            <th scope="col" className="py-1.5">
              Cả năm
            </th>
          )}
        </tr>
      </thead>
      <tbody className="divide-y divide-border">
        {results.subjects.map((subject) => {
          const averages = found.get(subject.subject);
          return (
            <tr key={subject.subject} className="align-top">
              <th scope="row" className="py-1.5 pr-3 pl-6 text-left font-normal">
                {subject.subject_name}
              </th>
              <td className="py-1.5 pr-3">
                <AverageValue average={averages?.semester ?? null} />
                {!averages?.semester && (
                  <span className="block text-ink-3">{labelOf(SEMESTER_STATE, subject.state)}</span>
                )}
              </td>
              {hasYear && (
                <td className="py-1.5">
                  <AverageValue average={averages?.year ?? null} />
                </td>
              )}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** As the gradebook shows an average, with why it is lacking written out. */
function AverageValue({ average }: { average: Average }) {
  if (!average) return "—";
  const shown = describeAverage(average, average.result !== null);
  return (
    <>
      <span className={cn(shown.provisional && "whitespace-nowrap")}>
        <span className="tabular-nums">{shown.text}</span>
        {shown.provisional && <span className="text-ink-3 italic"> tạm</span>}
      </span>
      {shown.why && !shown.alert && <span className="block text-ink-3">{shown.why}</span>}
    </>
  );
}
