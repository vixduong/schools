import type { ResultCause, YearResult } from "@/api/results";

/** Why a subject keeps a rating open. */
export const CAUSE: Record<ResultCause["cause"], string> = {
  not_approved: "Sổ chưa được duyệt",
  not_opened: "Chưa mở sổ",
  no_load: "Chưa nhập số tiết",
  missing: "Còn thiếu điểm",
  split: "Điểm nằm ở hai sổ do đổi lớp",
  unavailable: "Quy định thiếu cách tính điểm trung bình",
  one_semester: "Chỉ học một học kỳ",
};

/** The subjects at fault, one line per cause, in the order the causes first appear. */
export function byCause(missing: ResultCause[]) {
  const lines = new Map<ResultCause["cause"], string[]>();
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
