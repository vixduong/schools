import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  type Child,
  type ChildNote,
  type ChildStage,
  childAttendanceQuery,
  childObservationsQuery,
} from "@/api/portal";
import { Field } from "@/components/auth-page";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { viDate } from "@/lib/attendance";
import { domainNames, markName, stageDays } from "@/lib/observation";
import { DAY_STATUSES, markText } from "@/lib/preschool";

/** The Preschool years of a child who is in another Level now; nothing for one who never was there. */
export function PreschoolYears({ child }: { child: Child }) {
  const { data, error, isPaused } = useQuery(childObservationsQuery(child.id));
  if (data?.years.length)
    return <ChildObservationsBlock child={child} title="Những năm học mầm non" />;
  // A 404 is an answer: a student does not read this of themself.
  if (!isPaused && (!error || error.cause === 404)) return null;
  return (
    <p role="alert" className="mt-8 text-destructive">
      Không tải được những năm học mầm non, nếu có. Kiểm tra mạng rồi tải lại trang.
    </p>
  );
}

/** "Quan sát và đánh giá" and the attendance of one child, a School year in the Preschool at a time.
 * Keyed by child where it is used. The API gives the notes marked for the family and the released
 * stages, and says nothing of any other: nor does this. */
export function ChildObservationsBlock({
  child,
  title = "Quan sát và đánh giá",
}: {
  child: Child;
  title?: string;
}) {
  const [chosen, setChosen] = useState<number>();
  const latest = useQuery(childObservationsQuery(child.id)); // it names the years to choose from
  const { data, isPending, isError, isPaused } = useQuery(childObservationsQuery(child.id, chosen));
  const years = latest.data?.years ?? [];
  const unread = isError || isPaused; // offline a read waits, and says nothing
  // One that cannot be read again may be withdrawn: what was read before does not stay.
  const { notes, stages } = (!unread && data) || { notes: [], stages: [] };
  return (
    <section aria-labelledby="child-observations" className="mt-8 grid gap-3">
      <h2 id="child-observations" className="font-serif text-2xl font-bold">
        {title}
      </h2>
      {years.length === 1 && <p className="text-ink-3">Năm học {years[0]?.name}</p>}
      {years.length > 1 && (
        <div className="max-w-64">
          <Field id="preschool-year" label="Năm học">
            <NativeSelect
              id="preschool-year"
              value={chosen ?? latest.data?.year ?? undefined}
              onChange={(event) => setChosen(Number(event.target.value))}
            >
              {years.map((year) => (
                <option key={year.id} value={year.id}>
                  {year.name}
                </option>
              ))}
            </NativeSelect>
          </Field>
        </div>
      )}
      {isPending && !unread && <p className="italic text-ink-3">Đang tải…</p>}
      {unread && (
        <p role="alert" className="text-destructive">
          Không tải được quan sát và đánh giá. Kiểm tra mạng rồi tải lại trang.
        </p>
      )}
      {!unread && data && !notes.length && !stages.length && (
        <p className="italic text-ink-3">Chưa có quan sát hay đánh giá nào.</p>
      )}
      <Latest title="Đánh giá theo giai đoạn" of={stages} shown={1} what="giai đoạn">
        {(stage: ChildStage) => <Stage stage={stage} />}
      </Latest>
      <Latest title="Quan sát hằng ngày" of={notes} shown={3} what="quan sát">
        {(note: ChildNote) => (
          <>
            <h4 className="font-semibold">{domainNames(note.domains)}</h4>
            <p className="wrap-anywhere whitespace-pre-line">{note.text}</p>
            <p className="text-sm text-ink-3 tabular-nums">
              {note.by_name} ghi ngày {viDate(note.on)}
            </p>
          </>
        )}
      </Latest>
      <Attendance key={chosen} child={child} year={chosen} />
    </section>
  );
}

/** The days of the year a mark was taken, counted and listed. */
function Attendance({ child, year }: { child: Child; year?: number }) {
  const { data, isPending, isError, isPaused } = useQuery(childAttendanceQuery(child.id, year));
  const unread = isError || isPaused;
  const days = data?.days ?? [];
  const counted = DAY_STATUSES.flatMap(({ value, label }) => {
    const count = days.filter((day) => day.status === value).length;
    return count ? [`${label} ${count} ngày`] : [];
  });
  return (
    <>
      {isPending && !unread && <p className="italic text-ink-3">Đang tải điểm danh…</p>}
      {unread && (
        <p role="alert" className="text-destructive">
          Không tải được điểm danh của năm học. Kiểm tra mạng rồi tải lại trang.
        </p>
      )}
      {!unread && data && !days.length && (
        <p className="italic text-ink-3">Chưa có ngày nào được điểm danh.</p>
      )}
      {!unread && (
        <Latest title="Điểm danh" of={days} shown={5} what="ngày" lead={counted.join(" · ")}>
          {(day) => (
            <p className="tabular-nums">
              {viDate(day.on)}:{" "}
              {markText({ status: day.status, arrived_at: day.arrived_at ?? null })}
            </p>
          )}
        </Latest>
      )}
    </>
  );
}

/** The first `shown` of a list, and the rest once asked for. */
function Latest<T>({
  title,
  of,
  shown,
  what,
  lead,
  children,
}: {
  title: string;
  of: T[];
  shown: number;
  what: string;
  lead?: string;
  children: (one: T) => ReactNode;
}) {
  const [all, setAll] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  // The button is gone once pressed: the focus goes to the first of what it showed.
  useEffect(() => {
    if (all) (list.current?.children[shown] as HTMLElement | undefined)?.focus();
  }, [all, shown]);
  if (of.length === 0) return null;
  return (
    <>
      <h3 className="font-serif text-lg font-semibold">{title}</h3>
      {lead && <p className="tabular-nums">{lead}</p>}
      <ul ref={list} className="divide-y divide-border">
        {of.slice(0, all ? undefined : shown).map((one, i) => (
          // The API gives no ids, and two may say the same.
          <li key={i} tabIndex={-1} className="grid gap-1 py-3 outline-none">
            {children(one)}
          </li>
        ))}
      </ul>
      {!all && of.length > shown && (
        <Button
          variant="quiet"
          className="justify-self-start max-sm:h-11"
          onClick={() => setAll(true)}
        >
          Xem thêm {of.length - shown} {what}
        </Button>
      )}
    </>
  );
}

function Stage({ stage }: { stage: ChildStage }) {
  return (
    <>
      <h4 className="font-semibold wrap-anywhere">{stage.name}</h4>
      <p className="text-sm text-ink-3 tabular-nums">{stageDays(stage)}</p>
      <dl className="grid gap-2">
        {stage.assessments.map(({ domain, text, mark, by_name }) => (
          <div key={domain}>
            <dt className="font-semibold text-ink-3">{domainNames([domain])}</dt>
            <dd className="wrap-anywhere whitespace-pre-line">
              {mark && <span className="font-semibold">{markName(mark)}. </span>}
              {text}
              <span className="block text-sm text-ink-3">{by_name} ghi</span>
            </dd>
          </div>
        ))}
      </dl>
    </>
  );
}
