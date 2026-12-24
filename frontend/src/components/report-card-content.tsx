import type { CardDetail, FrozenAverage } from "@/api/report-cards";
import { Group, Learning, Value, Year } from "@/components/result-parts";
import { viDate } from "@/lib/attendance";
import { conductLabel } from "@/lib/conduct";
import { resultLabel } from "@/lib/grades";
import { sourceName } from "@/lib/messages";

/** Everything a card says, as it was frozen: whoever signs the whole card signs all of it, so
 * nothing of the snapshot is left out here. */
export function ReportCardContent({ card }: { card: CardDetail }) {
  const { snapshot } = card;
  if ("form" in snapshot) return null; // a Primary card: Part B of docs/slices/2-slice-4.md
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
    </div>
  );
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
