import type { PrimaryCause, PrimaryYear, ResultCause, YearResult } from "@/api/results";
import { YEAR_WHY } from "@/lib/conduct";
import { DRF_DENIED } from "@/lib/grades";
import { FormFailure, refusal } from "@/lib/messages";

/** A subject that keeps a rating open, at either level. */
type Cause = { subject: number; subject_name: string; cause: string };

/** Why a subject keeps a rating open. */
export const CAUSE: Record<ResultCause["cause"] | PrimaryCause["cause"], string> = {
  not_approved: "Sổ chưa được duyệt",
  not_opened: "Chưa mở sổ",
  no_load: "Chưa nhập số tiết",
  missing: "Còn thiếu điểm hoặc TB học kỳ trước",
  split: "Điểm nằm ở hai sổ do đổi lớp",
  unavailable: "Quy định thiếu cách tính điểm trung bình",
  one_semester: "Chỉ học một học kỳ",
  no_level: "Chưa có mức đạt được cuối năm",
  no_test: "Chưa có điểm kiểm tra cuối năm",
};

/** Why a learning rating cannot be given at all. */
export const UNRATED_WHY = {
  terms: YEAR_WHY.terms,
  rules: "quy định đánh giá thiếu cách xếp loại",
};

const causeKey = ({ cause, subject }: Cause) => `${cause}:${subject}`;

/** The causes, each with its subject, that every one of `ratings` has: said once for the class.
 * None with fewer than two ratings, where nothing repeats. */
export function sharedCauses<C extends Cause>(ratings: C[][]): C[] {
  const [first = [], ...rest] = ratings;
  if (rest.length === 0) return [];
  const others = rest.map((missing) => new Set(missing.map(causeKey)));
  return first.filter((entry) => others.every((keys) => keys.has(causeKey(entry))));
}

/** What is one student's own: `missing` without what is said for the class. */
export function ownCauses<C extends Cause>(missing: C[], shared: C[]) {
  const said = new Set(shared.map(causeKey));
  return missing.filter((entry) => !said.has(causeKey(entry)));
}

/** The subjects at fault, one line per cause, in the order the causes first appear. */
export function byCause<C extends Cause>(missing: C[]) {
  const lines = new Map<C["cause"], string[]>();
  for (const { cause, subject_name } of missing)
    lines.set(cause, [...(lines.get(cause) ?? []), subject_name]);
  return [...lines].map(([cause, names]) => ({ cause, names: names.join(", ") }));
}

type Promotion = YearResult["promotion"];

export const PROMOTION: Record<NonNullable<Promotion["result"]>, string> = {
  promoted: "Được lên lớp",
  completed: "Hoàn thành chương trình",
  pending: "Chờ xét lại",
  unavailable: "Chưa xét được: quy định đánh giá thiếu điều kiện lên lớp",
};

export const PENDING_REASON: Record<Promotion["reasons"][number], string> = {
  learning: "Kết quả học tập chưa đạt",
  conduct: "Kết quả rèn luyện chưa đạt",
  absence: "Nghỉ học quá số buổi cho phép",
};

export const AWARD: Record<NonNullable<YearResult["award"]>, string> = {
  excellent: "Học sinh Xuất sắc",
  good: "Học sinh Giỏi",
  unavailable: "Chưa xét được: quy định đánh giá thiếu danh hiệu",
};

export const ANNUAL_RATING: Record<NonNullable<PrimaryYear["rating"]>, string> = {
  excellent: "Hoàn thành xuất sắc",
  well_done: "Hoàn thành tốt",
  done: "Hoàn thành",
  not_done: "Chưa hoàn thành",
};

/** The names of the Primary profile's awards (Circular 27/2020 Art. 13). */
export const PRIMARY_AWARD: Record<NonNullable<PrimaryYear["award"]>, string> = {
  excellent: "Học sinh Xuất sắc",
  outstanding: "Học sinh Tiêu biểu hoàn thành tốt trong học tập và rèn luyện",
  unavailable: AWARD.unavailable,
};

/** The groups of the qualities and competencies, and the levels given to them (Circular 27/2020).
 * A screen of the trait sheet takes the levels from the server; a report card holds only codes. */
export const TRAIT_GROUP: Record<string, string> = {
  quality: "Phẩm chất",
  general_competency: "Năng lực chung",
  specific_competency: "Năng lực đặc thù",
};
export const TRAIT_LEVEL: Record<string, string> = {
  good: "Tốt",
  met: "Đạt",
  needs_effort: "Cần cố gắng",
};

/** Why a Primary annual rating is not there, beyond the subjects and traits it lacks. */
export const ANNUAL_WHY: Record<NonNullable<PrimaryYear["reason"]>, string> = {
  ...UNRATED_WHY,
  no_subject: "không có môn nào được tính vào xếp loại",
  no_tested_subject: "không môn nào được tính có điểm kiểm tra",
};

/** A refused award in Vietnamese. */
export function awardFailure(status: number, body: unknown): Error {
  const generic = "Không lưu được đề nghị. Tải lại trang rồi thử lại.";
  if (status === 403) {
    const detail = (body as { detail?: string } | undefined)?.detail;
    const denied = "Bạn không còn quyền đề nghị danh hiệu cho lớp này. Tải lại trang để xem.";
    return new FormFailure(detail === DRF_DENIED ? denied : generic, {});
  }
  if (status !== 400) return refusal(status, body, generic);
  const refused = body as
    | { status?: string[]; student?: string[]; constraint?: string[] }
    | undefined;
  if (refused?.constraint?.includes("primaryaward_report_card_open"))
    return new FormFailure(
      "Học sinh này đang có học bạ của năm học. Nhờ ban giám hiệu thu hồi học bạ đó, rồi đề nghị lại.",
      {},
    );
  if (refused?.status?.includes("semester_open"))
    return new FormFailure(
      "Học kỳ đã mở khóa nên chưa đề nghị được. Đợi học kỳ được khóa lại rồi đề nghị.",
      {},
    );
  const why: Partial<Record<string, string>> = {
    not_in_class: "Học sinh không còn trong lớp vào cuối năm học.",
    not_well_done: "Xếp loại cả năm của học sinh này không còn được đề nghị danh hiệu.",
    changed_meanwhile: "Người khác vừa thay đổi đề nghị này. Xem lại rồi bấm lại nếu cần.",
  };
  return new FormFailure(why[refused?.student?.[0] ?? ""] ?? generic, {});
}
