import type { components } from "@/api/schema";
import { DRF_DENIED } from "@/lib/grades";
import { FormFailure, refusal } from "@/lib/messages";
import { pointsText, sentPoints } from "@/lib/online-tests";

/** One who lost the right meanwhile, or null when the refusal is about something else. */
const denied = (status: number, body: unknown) =>
  status === 403 && (body as { detail?: string } | undefined)?.detail === DRF_DENIED
    ? new FormFailure("Bạn không còn quyền chấm bài của lớp này. Tải lại trang để xem.", {})
    : null;

const NOT_RELEASED = "Kết quả của lớp đang không được trả. Tải lại trang để xem.";
const RELEASE: Record<string, string> = {
  onlinetestrelease_window_open: "Lớp chưa hết giờ làm bài. Đợi bài đóng rồi trả.",
  onlinetestrelease_attempt_running: "Còn học sinh đang làm bài. Đợi các bạn nộp rồi trả.",
  onlinetestrelease_unmarked: "Còn câu chưa có điểm. Chấm hết rồi trả bài.",
  onlinetestrelease_not_released: NOT_RELEASED,
};
/** The refusal of a release or of its withdrawal (`ReleaseTestRefusedSerializer`). */
export function releaseFailure(status: number, body: unknown): Error {
  const [rule] = (body as { constraint?: string[] } | undefined)?.constraint ?? [];
  if (status === 400 && rule && RELEASE[rule]) return new FormFailure(RELEASE[rule], {});
  return denied(status, body) ?? refusal(status, body, "Chưa làm được. Tải lại trang rồi thử lại.");
}

/** A mark as it is typed. */
export type TypedMark = { points: string; comment: string };
type SeenMark = { points: string; comment: string } | null;
export const typedMark = (mark: SeenMark): TypedMark => ({
  points: mark ? pointsText(mark.points) : "",
  comment: mark?.comment ?? "",
});
/** Is what is typed the mark that counts already? */
export const isSame = (typed: TypedMark, mark: SeenMark) => {
  const seen = typedMark(mark);
  return (
    typed.comment.trim() === seen.comment &&
    (typed.points.trim() === seen.points ||
      (!!mark &&
        isPoints(typed.points) &&
        Number(sentPoints(typed.points)) === Number(mark.points)))
  );
};
/** Two decimals at the most, as the server takes them: more would have to be rounded unasked. */
export const isPoints = (text: string) => /^\d{1,3}([.,]\d{1,2})?$/.test(text.trim());

type Refused = components["schemas"]["MarkRefused"];
/** `marks` of a 400 is also DRF's own field errors, which name no question. */
export const refusedMarks = (body: unknown): Refused[] | undefined => {
  const marks = (body as { marks?: unknown } | undefined)?.marks;
  const rows = Array.isArray(marks) && marks.length > 0 && marks.every((m) => m?.code && m.item);
  return rows ? (marks as Refused[]) : undefined;
};
export type Problem = Refused["code"] | "not_points"; // the last is found before it is sent
export const MARK_REFUSED: Record<Problem, string> = {
  not_points: "Nhập điểm bằng số, tối đa 2 số lẻ.",
  changed_meanwhile: "Người khác vừa chấm câu này.",
  too_many_points: "Điểm quá điểm của câu.",
  comment_required: "Cần ghi lý do sửa điểm máy chấm.",
};
/** A refused marking that names no question. */
export const markFailure = (status: number, body: unknown): Error =>
  denied(status, body) ??
  refusal(status, body, "Chưa lưu được điểm. Tải lại trang rồi thử lại; điểm đã nhập vẫn còn.");

/** The refusal of a corrected key (`KeyRefusedSerializer`). */
export function keyFailure(status: number, body: unknown): Error {
  const error = (status === 400 && body ? body : {}) as Record<string, unknown>;
  if (error.expected)
    return new FormFailure(
      "Đáp án câu này vừa được sửa ở nơi khác. Đóng hộp này để xem đáp án mới.",
      {},
    );
  if (error.status) return new FormFailure("Bài không còn phát hành nên không sửa được.", {});
  if (error.answer) return new FormFailure("Đáp án chưa đủ hoặc không hợp lệ.", {});
  return denied(status, body) ?? refusal(status, body, "Chưa sửa được đáp án. Thử lại.");
}

export const BOOK_CLOSED =
  "Sổ điểm đã nộp hoặc đã khóa nên không ghi điểm được. Rút lại hoặc mở lại sổ rồi đưa điểm vào.";

/** A push that was refused whole, with the students whose cells it was refused for. */
export class PushFailure extends FormFailure {
  constructor(
    form: string,
    readonly students: number[] = [],
  ) {
    super(form, {});
  }
}
/** The refusal of a push (`PushRefusedSerializer`): nothing was written. */
export function pushFailure(status: number, body: unknown): Error {
  if (status !== 400) return denied(status, body) ?? refusal(status, body, "");
  const {
    cells,
    gradebook,
    column,
    status: test,
  } = (body ?? {}) as components["schemas"]["PushRefused"];
  const students = Array.isArray(cells) ? cells.flatMap((c) => c?.student ?? []) : [];
  if (students.length)
    return new PushFailure(
      "Chưa ghi gì: sổ điểm hoặc kết quả vừa đổi. Xem lại bảng mới rồi bấm ghi lần nữa.",
      students,
    );
  if (gradebook) return new PushFailure(BOOK_CLOSED);
  if (test) return new PushFailure(NOT_RELEASED);
  if (column?.includes("nothing_to_push")) return new PushFailure("Không có điểm nào để ghi.");
  if (column) return new PushFailure("Cột này không hợp với bài. Chọn cột khác.");
  return new PushFailure("Chưa ghi được vào sổ điểm. Tải lại trang rồi thử lại.");
}
