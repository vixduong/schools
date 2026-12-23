import type { ConductLevel, ConductRowError, ConductStudent } from "@/api/grades";
import { DRF_DENIED } from "@/lib/grades";
import { FormFailure, refusal } from "@/lib/messages";

export const CONDUCT_LEVELS: { value: ConductLevel; label: string }[] = [
  { value: "good", label: "Tốt" },
  { value: "fair", label: "Khá" },
  { value: "pass", label: "Đạt" },
  { value: "fail", label: "Chưa đạt" },
];

export const NOT_RATED = "Chưa xếp loại";

const LEVEL_LABEL = Object.fromEntries(CONDUCT_LEVELS.map((l) => [l.value, l.label]));

/** The wording of a code from the server. One this build does not know is said to be unknown,
 * never left blank. */
export function labelOf(labels: Partial<Record<string, string>>, code: string): string {
  return labels[code] ?? "Không rõ";
}

export function conductLabel(level: string | null | undefined): string {
  return level ? labelOf(LEVEL_LABEL, level) : NOT_RATED;
}

export const YEAR_WHY: Record<
  NonNullable<NonNullable<ConductStudent["year"]>["reason"]>,
  string
> = {
  no_first: "thiếu học kỳ I",
  no_second: "thiếu học kỳ II",
  terms: "năm học không có đúng hai học kỳ",
  rules: "quy định đánh giá thiếu cách xếp loại cả năm",
};

/** Why a row was not saved: the API's codes, and `no_level` caught before sending. */
export const ROW_PROBLEM: Record<ConductRowError["code"] | "no_level", string> = {
  conflict: "Đã có xếp loại mới hơn.",
  not_in_class: "Học sinh không còn trong lớp trong học kỳ này.",
  not_arrived: "Không nhập được kết quả trường cũ cho học sinh này.",
  no_level: "Chọn mức trước khi lưu.",
};

export const LOCKED_REFUSAL =
  "Học kỳ đã khóa nên chưa lưu được. Thay đổi còn trong bản nháp trên máy này.";
const NO_RIGHT = "Bạn không còn quyền xếp loại lớp này. Tải lại trang để xem.";

/** A refused save or exception in Vietnamese. Refused rows are not one of these: each row says
 * its own. `drafted`: what was typed is kept in a draft, as ratings are and an exception is not. */
export function conductFailure(status: number, body: unknown, drafted = true): Error {
  const kept = drafted ? "; những gì bạn nhập chưa mất" : "";
  const generic = `Không lưu được. Tải lại trang rồi thử lại${kept}.`;
  if (status === 403) {
    const detail = (body as { detail?: string } | undefined)?.detail;
    return new FormFailure(detail === DRF_DENIED ? NO_RIGHT : generic, {});
  }
  if (status !== 400) return refusal(status, body, generic);
  const refused = body as
    | { status?: string[]; student?: string[]; reason?: string[]; constraint?: string[] }
    | undefined;
  if (refused?.status?.includes("semester_locked")) return new FormFailure(LOCKED_REFUSAL, {});
  if (refused?.status?.includes("semester_open"))
    return new FormFailure("Học kỳ đã mở khóa nên chưa xếp loại lại được.", {});
  if (refused?.student?.includes("year_not_failed"))
    return new FormFailure("Xếp loại cả năm không còn là Chưa đạt. Đóng lại để xem.", {});
  if (refused?.reason?.length)
    return new FormFailure(undefined, {
      reason: refused.reason.includes("too_long") ? "Lý do tối đa 500 ký tự." : "Cần ghi lý do.",
    });
  if (refused?.constraint?.includes("conductexception_report_card_open"))
    return new FormFailure(
      "Học sinh này đang có học bạ của năm học. Thu hồi học bạ đó trước, rồi xếp loại lại.",
      {},
    );
  const rule = `Không lưu được vì một quy định của hệ thống. Hãy liên hệ nhà trường${kept}.`;
  return new FormFailure(refused?.constraint?.length ? rule : generic, {});
}
