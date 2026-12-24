import type {
  CardDetail,
  FrozenAverage,
  FrozenPrimarySubject,
  PrimarySnapshot,
  Snapshot,
} from "@/api/report-cards";
import { Group, Learning, Value, Year } from "@/components/result-parts";
import { viDate } from "@/lib/attendance";
import { conductLabel, labelOf } from "@/lib/conduct";
import { LEVELS, resultLabel } from "@/lib/grades";
import { sourceName } from "@/lib/messages";
import { ANNUAL_RATING, PRIMARY_AWARD, PROMOTION, TRAIT_GROUP, TRAIT_LEVEL } from "@/lib/results";

/** Everything a card says, as it was frozen: whoever signs the whole card signs all of it, so
 * nothing of the snapshot is left out here. */
export function ReportCardContent({ card }: { card: CardDetail }) {
  const { snapshot } = card;
  const { student, profile_version: rules } = snapshot;
  const key = (part: string) => `card-${card.id}-${part}`;
  return (
    <div className="grid gap-5 text-sm">
      <div className="grid gap-4 md:grid-cols-2">
        <Group id={key("student")} title="Học sinh">
          <Value term="Họ và tên">
            <span className="font-semibold wrap-anywhere">{student.full_name}</span>
          </Value>
          <Value term="Ngày sinh">{viDate(student.date_of_birth)}</Value>
          <Value term="Giới tính">{student.gender === "female" ? "Nữ" : "Nam"}</Value>
          <Value term="Mã học sinh">{student.ministry_student_id ?? "Chưa có"}</Value>
          <Value term="Số định danh">{student.national_id ?? "Chưa có"}</Value>
        </Group>
        <Group id={key("card")} title="Học bạ">
          <Value term="Số">
            <span className="wrap-anywhere">{card.number}</span>
          </Value>
          <Value term="Trường">{snapshot.school_name}</Value>
          <Value term="Năm học">{snapshot.school_year}</Value>
          <Value term="Lớp">{snapshot.class_name}</Value>
          <Value term="Chủ nhiệm">{snapshot.homeroom_teachers.join(", ") || "Chưa ghi"}</Value>
          <Value term="Quy định">
            {sourceName(rules.source)} (bản {rules.id})
          </Value>
        </Group>
      </div>
      {"form" in snapshot ? (
        <Primary card={card} snapshot={snapshot} />
      ) : (
        <Secondary card={card} snapshot={snapshot} />
      )}
    </div>
  );
}

/** What a secondary class's card says below its head. */
function Secondary({ card, snapshot }: { card: CardDetail; snapshot: Snapshot }) {
  const key = (part: string) => `card-${card.id}-${part}`;
  return (
    <>
      <table aria-label={`Kết quả các môn của ${card.student_name}`} className="w-full max-w-3xl">
        <thead>
          <tr className="border-b-[1.5px] border-foreground text-left align-bottom">
            <th scope="col" className="py-1.5 pr-3">
              Môn
            </th>
            <AverageHeads />
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {snapshot.subjects.map((subject) => (
            <tr key={subject.subject} className="align-top">
              <th scope="row" className="py-1.5 pr-3 text-left font-normal">
                {subject.subject_name}
                <span className="block text-ink-3">
                  {subject.teachers.join(", ") || "Chưa ghi giáo viên"}
                </span>
              </th>
              <AverageCells result={subject} />
            </tr>
          ))}
        </tbody>
      </table>
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {(["semester_1", "semester_2"] as const).map((part) => {
          const { learning, conduct } = snapshot[part];
          return (
            <Group
              key={part}
              id={key(part)}
              title={part === "semester_1" ? "Học kỳ I" : "Học kỳ II"}
            >
              <Value term="Học tập">
                {learning ? <Learning rating={learning} /> : "Không học học kỳ này ở trường"}
              </Value>
              <Value term="Rèn luyện">
                <span className="font-semibold">{conductLabel(conduct?.level)}</span>
                {conduct?.carried && " (từ trường cũ)"}
              </Value>
              <Value term="Nhận xét">
                <span className="wrap-anywhere">{conduct?.comment || "Không có"}</span>
              </Value>
            </Group>
          );
        })}
        <Group id={key("year")} title="Cả năm">
          <Year year={snapshot.year} />
        </Group>
      </div>
    </>
  );
}

/** What a Primary class's card says below its head (docs/slices/2-slice-4.md): the end of the year
 * only. The traits are grouped by the snapshot's own rows, so none of them can be left out. */
function Primary({ card, snapshot }: { card: CardDetail; snapshot: PrimarySnapshot }) {
  const key = (part: string) => `card-${card.id}-${part}`;
  const { year } = snapshot;
  const groups = [...new Set(snapshot.traits.map((trait) => trait.group))];
  return (
    <>
      <table
        aria-label={`Kết quả các môn của ${card.student_name}`}
        className="w-full max-w-3xl divide-y divide-border"
      >
        <thead>
          <tr className="border-b-[1.5px] border-foreground text-left align-bottom">
            <th scope="col" className="py-1.5 pr-3">
              Môn
            </th>
            <PrimaryHeads />
          </tr>
        </thead>
        {snapshot.subjects.map((subject) => (
          <tbody key={subject.subject}>
            <tr className="align-top">
              <th scope="rowgroup" className="pt-1.5 pr-3 text-left font-normal wrap-anywhere">
                {subject.subject_name}
                <span className="block text-ink-3">
                  {subject.teachers.join(", ") || "Chưa ghi giáo viên"}
                </span>
                {subject.carried && <Carried />}
              </th>
              <PrimaryCells result={subject} />
            </tr>
            <tr>
              <Comment text={subject.comment} columns={3} />
            </tr>
          </tbody>
        ))}
      </table>
      <div className="grid items-start gap-4 md:grid-cols-2 lg:grid-cols-3">
        {groups.map((group) => (
          <Group
            key={group}
            id={key(group)}
            title={labelOf(TRAIT_GROUP, group)}
            columns="grid-cols-[minmax(0,1fr)_auto]"
          >
            {snapshot.traits
              .filter((trait) => trait.group === group)
              .map((trait) => (
                <Value key={trait.code} term={trait.name}>
                  <span className="font-semibold">{labelOf(TRAIT_LEVEL, trait.level)}</span>
                </Value>
              ))}
          </Group>
        ))}
        <Group id={key("comments")} title="Nhận xét">
          <Value term="Phẩm chất">
            <span className="wrap-anywhere whitespace-pre-line">
              {snapshot.qualities_comment || "Không có"}
            </span>
          </Value>
          <Value term="Năng lực">
            <span className="wrap-anywhere whitespace-pre-line">
              {snapshot.competencies_comment || "Không có"}
            </span>
          </Value>
        </Group>
        <Group id={key("year")} title="Cả năm">
          <Value term="Xếp loại">
            <span className="font-semibold">{labelOf(ANNUAL_RATING, year.rating ?? "")}</span>
          </Value>
          <Value term="Số buổi nghỉ">
            <span className="tabular-nums">{year.absent_sessions}</span>
          </Value>
          <Value term="Kết quả">
            <span className="font-semibold">{labelOf(PROMOTION, year.completion ?? "")}</span>
          </Value>
          <Value term="Danh hiệu">
            {year.award ? (
              <span className="font-semibold">{labelOf(PRIMARY_AWARD, year.award)}</span>
            ) : (
              "Không có"
            )}
          </Value>
        </Group>
      </div>
    </>
  );
}

export function PrimaryHeads() {
  return (
    <>
      <th scope="col" className="w-24 py-1.5 pr-2 sm:w-40">
        Mức đạt được
      </th>
      <th scope="col" className="w-16 py-1.5 pr-2 sm:w-32">
        Điểm kiểm tra
      </th>
    </>
  );
}

/** A Primary subject's level and end-of-year test score; a subject without a test has none. */
export function PrimaryCells({ result }: { result: FrozenPrimarySubject }) {
  return (
    <>
      <td className="pt-1.5 pr-2">
        {LEVELS.find((level) => level.value === result.level)?.name ?? "Không rõ"}
      </td>
      <td className="pt-1.5 pr-2 tabular-nums">{result.test ?? "—"}</td>
    </>
  );
}

/** A Primary subject's comment, on a line of its own: a long one has the table's width. */
export function Comment({ text, columns }: { text: string; columns: number }) {
  return (
    <td colSpan={columns} className="pt-0.5 pb-1.5 wrap-anywhere whitespace-pre-line">
      <span className="text-ink-3">Nhận xét:</span> {text || "Không có"}
    </td>
  );
}

/** Beside the subject, not one value: the level or the score may be the previous School's. */
export function Carried() {
  return <span className="block text-xs text-ink-3">từ trường cũ</span>;
}

const PERIODS = [
  ["semester_1", "HK I"],
  ["semester_2", "HK II"],
  ["year", "Cả năm"],
] as const;

export function AverageHeads() {
  return PERIODS.map(([period, label]) => (
    <th key={period} scope="col" className="w-13 py-1.5 pr-2 sm:w-24">
      {label}
    </th>
  ));
}

/** A subject's result on a card, for each semester and the year. */
export function AverageCells({
  result,
}: {
  result: Record<(typeof PERIODS)[number][0], FrozenAverage | null>;
}) {
  return PERIODS.map(([period]) => {
    const average = result[period];
    return (
      <td key={period} className="py-1.5 pr-2 tabular-nums">
        {average?.value?.replace(".", ",") ?? (resultLabel(average?.result) || "—")}
        {average?.carried && <span className="block text-xs text-ink-3">từ trường cũ</span>}
      </td>
    );
  });
}
