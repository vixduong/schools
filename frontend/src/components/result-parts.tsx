import type { ReactNode } from "react";
import type { LearningRating, PrimaryCause, ResultCause, YearResult } from "@/api/results";
import { conductLabel, labelOf, YEAR_WHY } from "@/lib/conduct";
import {
  AWARD,
  byCause,
  CAUSE,
  ownCauses,
  PENDING_REASON,
  PROMOTION,
  UNRATED_WHY,
} from "@/lib/results";
import { cn } from "@/lib/utils";

/** The subjects at fault, a line per cause. */
export function Causes({ missing }: { missing: (ResultCause | PrimaryCause)[] }) {
  if (missing.length === 0) return null;
  return (
    <ul className="grid gap-0.5">
      {byCause(missing).map(({ cause, names }) => (
        <li key={cause}>
          <span className="text-ink-3">{labelOf(CAUSE, cause)}:</span> {names}
        </li>
      ))}
    </ul>
  );
}

/** A titled list of terms and values. */
export function Group({
  id,
  title,
  className,
  columns = "grid-cols-[6.5rem_minmax(0,1fr)]",
  children,
}: {
  id: string;
  title: string;
  className?: string;
  columns?: string;
  children: ReactNode;
}) {
  return (
    <div role="group" aria-labelledby={id} className={cn("grid content-start gap-1", className)}>
      <p id={id} className="font-semibold text-ink-3">
        {title}
      </p>
      <dl className={cn("grid gap-x-3 gap-y-1", columns)}>{children}</dl>
    </div>
  );
}

export function Value({ term, children }: { term: ReactNode; children: ReactNode }) {
  return (
    <>
      <dt className="text-ink-3">{term}</dt>
      <dd>{children}</dd>
    </>
  );
}

/** A rating of the class results, or of a report card, whose snapshot names no subjects at fault. */
type Rating = Omit<LearningRating, "missing"> & { missing?: ResultCause[] };

export function Learning({ rating, shared = [] }: { rating: Rating; shared?: ResultCause[] }) {
  if (rating.state === "final")
    return (
      <>
        <span className="font-semibold">{conductLabel(rating.level)}</span>
        {rating.lifted && (
          <span className="block text-ink-3">đã điều chỉnh lên một mức (Điều 9.3)</span>
        )}
      </>
    );
  if (rating.state === "left") return "Không xếp loại: đã rời lớp trước cuối học kỳ";
  if (rating.state === "unavailable")
    return `Chưa xếp loại được: ${labelOf(UNRATED_WHY, rating.reason ?? "")}`;
  if (rating.reason === "few_scored")
    return "Chưa đủ dữ liệu: lớp chưa đủ số môn chấm điểm để xếp loại";
  return (
    <>
      <span className="font-semibold">Chưa đủ dữ liệu</span>
      <Causes missing={ownCauses(rating.missing ?? [], shared)} />
    </>
  );
}

export function Year({
  year,
  arrived = false,
  shared,
}: {
  year: Omit<YearResult, "learning"> & { learning: Rating };
  arrived?: boolean;
  shared?: ResultCause[];
}) {
  const { learning, conduct, absent_sessions: absent, promotion, award } = year;
  return (
    <>
      <Value term="Học tập">
        <Learning rating={learning} shared={shared} />
      </Value>
      <Value term="Rèn luyện">
        {conduct.level ? (
          <>
            <span className="font-semibold">{conductLabel(conduct.level)}</span>
            {conduct.excepted && " (sau rèn luyện hè)"}
          </>
        ) : (
          `Chưa có${conduct.reason ? ` (${labelOf(YEAR_WHY, conduct.reason)})` : ""}`
        )}
      </Value>
      <Value term="Số buổi nghỉ">
        {absent === null ? (
          "Chưa tính được"
        ) : (
          <>
            <span className="tabular-nums">{absent}</span>
            {arrived && <span className="text-ink-3"> (chưa tính trước ngày chuyển đến)</span>}
          </>
        )}
      </Value>
      <Value term="Kết quả">
        {promotion.result === null ? (
          "Chưa xét được"
        ) : (
          <span className={cn(promotion.result !== "unavailable" && "font-semibold")}>
            {labelOf(PROMOTION, promotion.result)}
          </span>
        )}
        {promotion.reasons.length > 0 && (
          <ul className="list-disc pl-5">
            {promotion.reasons.map((reason) => (
              <li key={reason}>{labelOf(PENDING_REASON, reason)}</li>
            ))}
          </ul>
        )}
      </Value>
      {/* Without a result yet, no award is not "none". */}
      {promotion.result !== null && (
        <Value term="Danh hiệu">
          {award ? (
            <span className={cn(award !== "unavailable" && "font-semibold")}>
              {labelOf(AWARD, award)}
            </span>
          ) : (
            "Không có"
          )}
        </Value>
      )}
    </>
  );
}
