import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { type Child, type ChildNote, type ChildStage, childObservationsQuery } from "@/api/portal";
import { Button } from "@/components/ui/button";
import { viDate } from "@/lib/attendance";
import { domainNames, markName, stageDays } from "@/lib/observation";

/** "Quan sát và đánh giá" of one Preschool child. Keyed by child where it is used. The API gives the
 * notes marked for the family and the released stages, and says nothing of any other: nor does this. */
export function ChildObservationsBlock({ child }: { child: Child }) {
  const { data, isPending, isError, isPaused } = useQuery(childObservationsQuery(child.id));
  const unread = isError || isPaused; // offline a read waits, and says nothing
  // One that cannot be read again may be withdrawn: what was read before does not stay.
  const { notes, stages } = (!unread && data) || { notes: [], stages: [] };
  return (
    <section aria-labelledby="child-observations" className="mt-8 grid gap-3">
      <h2 id="child-observations" className="font-serif text-2xl font-bold">
        Quan sát và đánh giá
      </h2>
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
    </section>
  );
}

/** The first `shown` of a list, and the rest once asked for. */
function Latest<T>({
  title,
  of,
  shown,
  what,
  children,
}: {
  title: string;
  of: T[];
  shown: number;
  what: string;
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
