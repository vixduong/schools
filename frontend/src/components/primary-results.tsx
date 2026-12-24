import { useIsFetching, useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { api } from "@/api/client";
import type { TraitSheet } from "@/api/grades";
import {
  classResultsQuery,
  type PrimaryCause,
  type PrimaryClassResults,
  type PrimaryStudentResults,
  type PrimaryYear,
} from "@/api/results";
import { FormError, formMessage } from "@/components/auth-page";
import { Causes, Group, Value } from "@/components/result-parts";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { viDate } from "@/lib/attendance";
import { labelOf } from "@/lib/conduct";
import { LEVELS, resultLabel, SEMESTER_STATE } from "@/lib/grades";
import {
  ANNUAL_RATING,
  ANNUAL_WHY,
  awardFailure,
  ownCauses,
  PRIMARY_AWARD,
  PROMOTION,
  sharedCauses,
} from "@/lib/results";

type Levels = TraitSheet["levels"];
type Trait = PrimaryClassResults["traits"][number];
/** What every student's open rating has. The traits only when all lack the very same: a count of
 * what is left over would read as what one student lacks. */
type Shared = { causes: PrimaryCause[]; traits: string[]; reason: PrimaryYear["reason"] };

const open = (year: PrimaryYear) => year.state !== "final";

/** A Primary class in a term (docs/slices/2-slice-3.md): in the year's last term each student's
 * annual rating, completion and award; on opening a name, the subjects and traits of the term.
 * `levels`: the trait levels' names, which the results do not carry. */
export function PrimaryResults({
  classId,
  term,
  termName,
  results,
  levels,
}: {
  classId: number;
  term: number;
  termName: string;
  results: PrimaryClassResults;
  levels: Levels;
}) {
  const years = results.students.flatMap((s) => (s.year ? [s.year] : []));
  const [first, ...rest] = years;
  const same = <T,>(of: (year: PrimaryYear) => T) =>
    rest.length > 0 && rest.every((year) => of(year) === of(first as PrimaryYear));
  const shared: Shared = {
    causes: sharedCauses(years.map((y) => y.missing)),
    traits: same((y) => y.missing_traits.join()) ? (first?.missing_traits ?? []) : [],
    reason: same((y) => y.reason) ? (first?.reason ?? null) : null,
  };
  const forClass = shared.causes.length > 0 || shared.traits.length > 0 || shared.reason !== null;
  // `terms` and `rules` are of the class: nothing else is lacking with them.
  const unrated = first?.state === "unavailable" ? "xếp loại được" : "đủ dữ liệu";

  return (
    <div className="grid max-w-4xl gap-4">
      {!results.locked && (
        <p className="italic text-ink-3">Học kỳ chưa khóa nên kết quả còn có thể thay đổi.</p>
      )}
      {!results.is_last_term && (
        <p className="italic text-ink-3">Xếp loại cả năm chỉ có ở học kỳ cuối của năm học.</p>
      )}
      {/* A subject not taught this term may still count: only the last one is rated. */}
      {results.not_taught.length > 0 && (
        <p className="text-sm text-ink-3">
          {results.is_last_term
            ? "Không tính vào xếp loại cả năm vì không có giáo viên dạy trong"
            : "Không có giáo viên dạy trong"}{" "}
          {termName}: {results.not_taught.map((s) => s.subject_name).join(", ")}.
        </p>
      )}
      {forClass && (
        <div role="group" aria-labelledby="class-year" className="grid gap-1 text-sm">
          <p id="class-year" className="font-semibold">
            Cả năm, cả lớp chưa {unrated}:
          </p>
          {shared.reason && <p>{labelOf(ANNUAL_WHY, shared.reason)}</p>}
          <Causes missing={shared.causes} />
          <MissingTraits codes={shared.traits} traits={results.traits} />
        </div>
      )}
      {results.students.length === 0 ? (
        <p className="italic text-ink-3">Lớp chưa có học sinh trong học kỳ này.</p>
      ) : (
        <ul aria-label="Học sinh" className="grid divide-y divide-border border-y border-border">
          {results.students.map((student) => (
            <Row
              key={student.id}
              classId={classId}
              term={term}
              student={student}
              results={results}
              levels={levels}
              shared={shared}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/** A few are named, more are counted. */
function MissingTraits({ codes, traits }: { codes: string[]; traits: Trait[] }) {
  if (codes.length === 0) return null;
  let which = `${codes.length} mục`;
  if (codes.length === traits.length) which = "tất cả";
  else if (codes.length <= 3)
    which = codes.map((code) => traits.find((t) => t.code === code)?.name ?? "Không rõ").join(", ");
  return (
    <p>
      <span className="text-ink-3">Phẩm chất, năng lực chưa đánh giá:</span> {which}
    </p>
  );
}

function Row({
  classId,
  term,
  student,
  results,
  levels,
  shared,
}: {
  classId: number;
  term: number;
  student: PrimaryStudentResults;
  results: PrimaryClassResults;
  levels: Levels;
  shared: Shared;
}) {
  const queryClient = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const { id, name, year } = student;
  const left = student.left_on !== null;
  const Chevron = expanded ? ChevronDownIcon : ChevronRightIcon;
  const { queryKey } = classResultsQuery(classId, term);
  const reading = useIsFetching({ queryKey }) > 0;
  const nameRef = useRef<HTMLElement | null>(null); // the button, or the text once left
  const keepName = (element: HTMLElement | null) => {
    nameRef.current = element;
  };
  // Set at the press: the screen knows of a save only a moment later.
  const sending = useRef(false);
  const noYear = results.is_last_term && !year && !left;
  // Here, not beside the switch: a refetch after a refusal may take the switch, or the year, away.
  const award = useMutation({
    mutationFn: async (given: boolean) => {
      const { data, response, error } = await api.PUT("/api/setup/class-results/award/", {
        body: { school_class: classId, student: id, given, expected: year?.award_id ?? null },
      });
      if (data) return data;
      throw awardFailure(response.status, error);
    },
    onSuccess: (saved) =>
      queryClient.setQueryData(queryKey, (old) =>
        old && "form" in old
          ? {
              ...old,
              students: old.students.map((s) => (s.id === id ? { ...s, year: saved } : s)),
            }
          : old,
      ),
    // Done or refused, the list is the server's word. Not awaited: the answer is said at once.
    onSettled: () => {
      sending.current = false;
      queryClient.invalidateQueries({ queryKey });
    },
  });
  function give(given: boolean) {
    if (sending.current) return;
    // After a refusal or a lost answer the list may name an old entry until it is read again.
    if (award.isError && queryClient.getQueryState(queryKey)?.isInvalidated) {
      if (!reading) queryClient.invalidateQueries({ queryKey });
      return;
    }
    sending.current = true;
    award.mutate(given);
  }
  // A refusal can take the switch, or the name's button, from under the keyboard: asked again as
  // each goes.
  const mayGive = year?.can_award;
  const gone = year === null;
  useEffect(() => {
    if (award.isError && document.activeElement === document.body) nameRef.current?.focus();
  }, [award.isError, mayGive, gone, left]);

  return (
    <li className="grid gap-2 py-4 lg:grid-cols-[minmax(10rem,14rem)_minmax(0,1fr)] lg:gap-x-4">
      <div>
        <h2 className="font-sans font-semibold wrap-anywhere">
          {left ? (
            <span ref={keepName} tabIndex={-1} className="pl-6 text-sm">
              {name}
            </span>
          ) : (
            <Button
              ref={keepName}
              variant="ghost"
              className="h-auto max-w-full justify-start px-0 py-0 text-left font-semibold whitespace-normal has-[>svg]:px-0"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              <Chevron aria-hidden="true" className="size-4 shrink-0" />
              <span className="min-w-0 wrap-anywhere">{name}</span>
            </Button>
          )}
        </h2>
        {student.left_on && (
          <p className="pl-6 text-sm italic text-ink-3">Rời lớp ngày {viDate(student.left_on)}</p>
        )}
      </div>
      {(year || noYear || award.isError) && (
        <div className="grid content-start gap-2 pl-6 text-sm lg:pl-0">
          {noYear && <p className="italic text-ink-3">Chưa có xếp loại cả năm</p>}
          {year && (
            <Group
              id={`year-${id}`}
              title="Cả năm"
              columns="grid-cols-[6.5rem_minmax(0,1fr)] sm:grid-cols-[11rem_minmax(0,1fr)]"
            >
              <Value term="Xếp loại">
                <Rating year={year} traits={results.traits} shared={shared} />
              </Value>
              <Value term="Số buổi nghỉ tại trường">
                <span className="tabular-nums">{year.absent_sessions}</span>
              </Value>
              <Value term="Kết quả">
                {year.completion === null ? (
                  "Chưa xét được"
                ) : (
                  <span className="font-semibold">{labelOf(PROMOTION, year.completion)}</span>
                )}
              </Value>
              {/* Without a result yet, no award is not "none". */}
              {year.completion !== null && (
                <Value term="Danh hiệu">
                  <Award
                    name={name}
                    year={year}
                    locked={results.locked}
                    pending={award.isPending || (award.isError && reading)}
                    onGive={give}
                  />
                </Value>
              )}
            </Group>
          )}
          <FormError message={formMessage(award.error)} />
        </div>
      )}
      {expanded && <Details student={student} results={results} levels={levels} />}
    </li>
  );
}

function Rating({ year, traits, shared }: { year: PrimaryYear; traits: Trait[]; shared: Shared }) {
  if (!open(year))
    return <span className="font-semibold">{labelOf(ANNUAL_RATING, year.rating ?? "")}</span>;
  const own = year.reason && year.reason !== shared.reason;
  const why = own ? labelOf(ANNUAL_WHY, year.reason as string) : "";
  if (year.state === "unavailable") return `Chưa xếp loại được${why && `: ${why}`}`;
  return (
    <>
      <span className="font-semibold">Chưa đủ dữ liệu</span>
      {why && <p>{why}</p>}
      <Causes missing={ownCauses(year.missing, shared.causes)} />
      {shared.traits.length === 0 && <MissingTraits codes={year.missing_traits} traits={traits} />}
    </>
  );
}

/** The official award, and the switch of the one that is entered where this member may give it. */
function Award({
  name,
  year,
  locked,
  pending,
  onGive,
}: {
  name: string;
  year: PrimaryYear;
  locked: boolean;
  pending: boolean;
  onGive: (given: boolean) => void;
}) {
  const box = useId();
  const given = year.award && (
    <span className="block font-semibold">{labelOf(PRIMARY_AWARD, year.award)}</span>
  );
  if (year.can_award)
    return (
      <>
        {given}
        <div className="flex min-h-9 items-center gap-2">
          <Checkbox
            id={box}
            aria-label={`Đề nghị danh hiệu Tiêu biểu, ${name}`}
            aria-busy={pending}
            checked={year.award === "outstanding"}
            // Not disabled while saving: the keyboard would lose its place.
            onCheckedChange={(to) => onGive(to === true)}
          />
          <label htmlFor={box}>
            Đề nghị danh hiệu <span className="whitespace-nowrap">Tiêu biểu</span>
          </label>
        </div>
      </>
    );
  if (given) return given;
  // Entered only for this rating, after the lock: the rest earn none.
  if (year.rating !== "well_done") return "Không có";
  return `Chưa đề nghị${locked ? "" : " (đề nghị được sau khi khóa học kỳ)"}`;
}

/** The term's two checkpoints: levels and test scores per subject, and the traits. */
function Details({
  student,
  results,
  levels,
}: {
  student: PrimaryStudentResults;
  results: PrimaryClassResults;
  levels: Levels;
}) {
  const found = new Map(student.subjects.map((s) => [s.subject, s]));
  const cell = (level: string | null | undefined, test: number | null | undefined) =>
    [resultLabel(level), test ?? ""].filter((part) => part !== "").join(" · ") || "—";
  const traitLevel = (code: string | undefined) =>
    code ? (levels.find((l) => l.code === code)?.name ?? "Không rõ") : "—";

  return (
    <div className="grid items-start gap-6 pl-6 text-sm md:grid-cols-2 lg:col-span-2">
      {results.subjects.length === 0 ? (
        <p className="italic text-ink-3">Lớp chưa có môn nào.</p>
      ) : (
        <div className="grid gap-1">
          <Table label={`Môn học của ${student.name}`} head="Môn">
            {results.subjects.map(({ subject, subject_name, state }) => {
              const cells = found.get(subject);
              return (
                <Line
                  key={subject}
                  title={
                    <>
                      {subject_name}
                      {state !== "approved" && (
                        <span className="block text-ink-3">{labelOf(SEMESTER_STATE, state)}</span>
                      )}
                    </>
                  }
                  mid={cell(cells?.mid_level, cells?.mid_test)}
                  end={cell(cells?.end_level, cells?.end_test)}
                />
              );
            })}
          </Table>
          <p className="text-ink-3">{LEVELS.map((l) => `${l.label}: ${l.name}`).join(" · ")}</p>
        </div>
      )}
      {results.traits.length > 0 && (
        <Table label={`Phẩm chất và năng lực của ${student.name}`} head="Phẩm chất, năng lực">
          {results.traits.map(({ code, name }) => (
            <Line
              key={code}
              title={name}
              mid={traitLevel(student.traits.mid_term?.[code])}
              end={traitLevel(student.traits.end_term?.[code])}
            />
          ))}
        </Table>
      )}
    </div>
  );
}

function Table({ label, head, children }: { label: string; head: string; children: ReactNode }) {
  return (
    <table aria-label={label} className="w-full">
      <thead>
        <tr className="border-b-[1.5px] border-foreground text-left">
          <th scope="col" className="py-1.5 pr-3">
            {head}
          </th>
          <th scope="col" className="w-20 py-1.5 pr-3">
            Giữa kỳ
          </th>
          <th scope="col" className="w-20 py-1.5">
            Cuối kỳ
          </th>
        </tr>
      </thead>
      <tbody className="divide-y divide-border">{children}</tbody>
    </table>
  );
}

function Line({ title, mid, end }: { title: ReactNode; mid: string; end: string }) {
  return (
    <tr className="align-top">
      <th scope="row" className="py-1.5 pr-3 text-left font-normal">
        {title}
      </th>
      <td className="py-1.5 pr-3 tabular-nums">{mid}</td>
      <td className="py-1.5 tabular-nums">{end}</td>
    </tr>
  );
}
