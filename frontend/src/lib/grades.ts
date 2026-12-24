import type {
  CellError,
  GradebookColumn,
  GradebookDetail,
  GradebookRow,
  SemesterSubject,
  StepAction,
} from "@/api/grades";
import { FormFailure, refusal } from "@/lib/messages";

const COLUMN_NAMES: Record<Exclude<GradebookColumn["kind"], "regular">, string> = {
  mid_term: "GK",
  end_term: "CK",
  mid_level: "Mức giữa kỳ",
  mid_test: "Điểm giữa kỳ",
  end_level: "Mức cuối kỳ",
  end_test: "Điểm cuối kỳ",
};

/** TX1…TXn for the regular columns, GK for mid-term, CK for end-term; a Primary book's columns
 * are its two checkpoints' level and test. */
export function columnLabel(column: Pick<GradebookColumn, "kind" | "index">): string {
  return column.kind === "regular" ? `TX${column.index}` : COLUMN_NAMES[column.kind];
}

/** A score as people write it in Vietnamese: 7,5. */
export function formatScore(value: number | null | undefined): string {
  return value === null || value === undefined ? "" : String(value).replace(".", ",");
}

/** An average as the School and its PDF write it, the one decimal always there: 8,0. */
export function formatAverage(value: number | null | undefined): string {
  return value === null || value === undefined ? "" : value.toFixed(1).replace(".", ",");
}

export type Parsed = { kind: "clear" } | { kind: "value"; value: number } | { kind: "invalid" };

/** What the text typed in a score cell means. Never `NaN`: JSON would send it as null, which
 * clears the cell. */
export function parseScore(text: string): Parsed {
  const trimmed = text.trim().replace(",", ".");
  if (trimmed === "") return { kind: "clear" };
  return /^\d{1,3}(\.\d*)?$/.test(trimmed)
    ? { kind: "value", value: Number(trimmed) }
    : { kind: "invalid" };
}

export const RESULTS = [
  { value: "pass", label: "Đạt" },
  { value: "fail", label: "Chưa đạt" },
] as const;

/** Primary's Achievement Levels, as written in a cell (Circular 27/2020). */
export const LEVELS = [
  { value: "well_done", label: "T", name: "Hoàn thành tốt" },
  { value: "done", label: "H", name: "Hoàn thành" },
  { value: "not_done", label: "C", name: "Chưa hoàn thành" },
] as const;

export function resultLabel(result: string | null | undefined): string {
  return [...RESULTS, ...LEVELS].find((r) => r.value === result)?.label ?? "";
}

export const isLevel = (kind: string) => kind === "mid_level" || kind === "end_level";

/** What a cell of this kind is picked from, or null where a score is typed. A Primary book's
 * columns decide by themselves: its subject's `assessment` is not read. */
export function choicesOf(
  book: Pick<GradebookDetail, "form" | "assessment">,
  kind: string,
): typeof RESULTS | typeof LEVELS | null {
  if (isLevel(kind)) return LEVELS;
  return book.form !== "primary" && book.assessment === "comment_only" ? RESULTS : null;
}

export type Average = NonNullable<GradebookRow["averages"]>["semester"];

export const NO_PREVIOUS_AVERAGE = "Chưa có TB học kỳ trước";

const AVERAGE_WHY = {
  left: "Học sinh đã rời lớp",
  split: "Học sinh đổi lớp trong học kỳ, điểm nằm ở hai sổ",
  rules: "Quy định đánh giá thiếu cách tính điểm trung bình",
} as const;

export function describeAverage(average: Average, commentOnly: boolean) {
  const { state, reason, missing } = average;
  if (state === "final" || state === "provisional") {
    const text = commentOnly ? resultLabel(average.result) : formatAverage(average.value);
    const provisional = state === "provisional";
    return {
      text,
      provisional,
      alert: false,
      why: undefined,
      spoken: provisional ? `${text} tạm` : text,
    };
  }
  const lacking = missing.length ? `Thiếu điểm ${missing.map(columnLabel).join(", ")}` : "";
  if (reason === "no_previous_average") {
    const why = [NO_PREVIOUS_AVERAGE, lacking].filter(Boolean).join(". ");
    return { text: NO_PREVIOUS_AVERAGE, provisional: false, alert: true, why, spoken: why };
  }
  // A year can be missing with no columns of its own: the semester 1 book still lacks scores.
  const why =
    state === "missing"
      ? lacking || "Sổ học kỳ trước còn thiếu điểm"
      : AVERAGE_WHY[(reason ?? state) as keyof typeof AVERAGE_WHY];
  return { text: "—", provisional: false, alert: false, why, spoken: `chưa có. ${why}` };
}

/** A carried result's field: a column's label, or the previous semester average. */
export function carriedLabel(carried: { kind: string; index: number }): string {
  return carried.kind === "previous_semester_average"
    ? "TB học kỳ trước"
    : columnLabel(carried as Pick<GradebookColumn, "kind" | "index">);
}

export const CELL_ERROR: Record<CellError["code"], string> = {
  conflict: "Người khác vừa lưu ô này.",
  out_of_range: "Điểm từ 0 đến 10.",
  too_many_decimals: "Điểm chỉ có một chữ số thập phân.",
  wrong_form: "Ô này không nhận kiểu điểm đó.",
  not_enrolled: "Học sinh không còn trong lớp.",
  not_a_level: "Ô này chỉ nhận mức T, H hoặc C.",
  not_a_test_score: "Điểm kiểm tra là số nguyên từ 1 đến 10.",
};

export const INCOMPLETE = "Chưa có điểm";

export const NOT_A_NUMBER = "Chưa phải số điểm.";

/** "2026-11-04T15:40:00Z" as "22:40 04/11/2026" in the browser's zone. */
export function stamp(iso: string): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
  return `${time} ${at.toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric" })}`;
}

export const LIFECYCLE: { status: GradebookDetail["status"]; label: string }[] = [
  { status: "draft", label: "Đang nhập" },
  { status: "submitted", label: "Chờ duyệt" },
  { status: "approved", label: "Đã khóa" },
];

/** A step as the list under the grid words it. */
export const STEP_LABEL: Record<StepAction, string> = {
  submit: "Đã nộp",
  withdraw: "Đã rút lại",
  return: "Trả lại",
  approve: "Đã duyệt",
  reopen: "Mở lại",
};

const STALE = "Sổ điểm vừa đổi trạng thái. Tải lại trang để xem.";
const OWN_SUBMISSION = "Bạn đã nộp sổ này nên không tự duyệt hoặc trả lại được. Nhờ người khác.";
export const DRF_DENIED = "You do not have permission to perform this action.";
const NO_RIGHT = "Bạn không còn quyền với bước này. Tải lại trang để xem.";
const NEEDS_TEXT = "Cần ghi lý do.";
const TOO_LONG = "Lý do tối đa 500 ký tự.";
const RULE = "Sổ điểm không đổi được vì một quy định của hệ thống. Hãy liên hệ nhà trường.";
const SEMESTER_LOCKED = "Học kỳ đã khóa nên không đổi được sổ. Tải lại trang để xem.";

/** A refused step in Vietnamese; a missing comment or reason comes back as a field of the body. */
export function stepFailure(status: number, body: unknown, generic: string): Error {
  // The role refusal is DRF's own 403; any other (a failed CSRF check) is not about the role.
  if (status === 403) {
    const detail = (body as { detail?: string } | undefined)?.detail;
    return new FormFailure(detail === DRF_DENIED ? NO_RIGHT : generic, {});
  }
  if (status !== 400) return refusal(status, body, generic);
  const refused = body as
    | { status?: string[]; comment?: string[]; reason?: string[]; constraint?: string[] }
    | undefined;
  if (refused?.status?.includes("own_submission")) return new FormFailure(OWN_SUBMISSION, {});
  if (refused?.status?.includes("semester_locked")) return new FormFailure(SEMESTER_LOCKED, {});
  if (refused?.status?.length) return new FormFailure(STALE, {});
  const text = [...(refused?.comment ?? []), ...(refused?.reason ?? [])];
  if (text.length)
    return new FormFailure(undefined, { text: text.includes("too_long") ? TOO_LONG : NEEDS_TEXT });
  // A student enrolled meanwhile: the book changed under the reviewer, as for a status change.
  if (refused?.constraint?.includes("gradebook_incomplete")) return new FormFailure(STALE, {});
  if (refused?.constraint?.length) return new FormFailure(RULE, {});
  return new FormFailure(generic, {});
}

export const MAX_DOCUMENT_MB = 10;

const CARRIED_FIELD: Record<string, string> = {
  required: "Cần điền.",
  too_long: "Quá dài.",
  too_large: `Tệp quá lớn (tối đa ${MAX_DOCUMENT_MB} MB).`,
  unsupported_type: "Chỉ nhận PDF, JPEG, PNG hoặc ZIP.",
};
const CARRIED_RESULT: Record<string, string> = {
  out_of_range: "Điểm từ 0 đến 10.",
  too_many_decimals: "Điểm chỉ có một chữ số thập phân.",
  wrong_form: "Ô này không nhận kiểu điểm đó.",
  unknown_column: "Sổ không có cột này.",
  not_a_level: CELL_ERROR.not_a_level,
  not_a_test_score: CELL_ERROR.not_a_test_score,
};

/** The refusal of the transfer record or of the carried results, in Vietnamese: a message per
 * field (`source_school`, `document`) or per result (`kind:index`, as the dialog keys them). */
export function carriedFailure(status: number, body: unknown): Error {
  const generic = "Không lưu được. Tải lại trang rồi thử lại; những gì bạn nhập chưa mất.";
  if (status === 403)
    return new FormFailure("Bạn không có quyền nhập kết quả mang sang cho học sinh này.", {});
  if (status !== 400) return refusal(status, body, generic);
  const refused = body as
    | {
        student?: string[];
        gradebook?: string[];
        constraint?: string[];
        source_school?: string[];
        document?: string[];
        results?: ({ kind: string; index: number; code: string } | string)[];
      }
    | undefined;
  if (refused?.student?.length)
    return new FormFailure("Học sinh này không phải học sinh chuyển đến trong học kỳ này.", {});
  if (refused?.gradebook?.includes("semester_locked"))
    return new FormFailure("Học kỳ đã khóa, không sửa được.", {});
  if (refused?.gradebook?.length) return new FormFailure("Sổ đã nộp, không sửa được.", {});
  const fields: Record<string, string> = {};
  for (const name of ["source_school", "document"] as const) {
    const code = refused?.[name]?.[0];
    if (code) fields[name] = CARRIED_FIELD[code] ?? generic;
  }
  for (const item of refused?.results ?? [])
    if (typeof item !== "string")
      fields[`${item.kind}:${item.index}`] = CARRIED_RESULT[item.code] ?? generic;
  if (Object.keys(fields).length) return new FormFailure(undefined, fields);
  return new FormFailure(refused?.constraint?.length ? RULE : generic, {});
}

/** A refused save of comments that names no student. */
export function commentFailure(status: number, body: unknown): Error {
  const generic = "Không lưu được nhận xét. Tải lại trang rồi lưu lại; những gì bạn nhập vẫn còn.";
  if (status !== 400) return refusal(status, body, generic);
  const refused = (body as { gradebook?: string[] } | undefined)?.gradebook;
  const kept = "Những gì đã nhập còn trong bản nháp trên máy này.";
  if (refused?.includes("semester_locked"))
    return new FormFailure(`Học kỳ đã khóa nên chưa lưu được. ${kept}`, {});
  if (refused?.includes("not_draft"))
    return new FormFailure(`Sổ đã nộp nên chưa lưu được. ${kept}`, {});
  return new FormFailure(generic, {});
}

export const SEMESTER_STATE: Record<SemesterSubject["state"], string> = {
  approved: "Đã duyệt",
  draft: "Đang nhập",
  submitted: "Chờ duyệt",
  not_opened: "Chưa mở sổ",
  unused: "Sổ trống",
  not_taught: "Không có giáo viên dạy",
  no_load: "Chưa nhập số tiết",
};

const SEMESTER_REFUSED: Record<string, string> = {
  wrong_state: "Khóa học kỳ của lớp vừa đổi. Tải lại trang để xem.",
  earlier_term_open:
    "Học kỳ trước của năm học còn sổ đã có điểm mà chưa khóa. Khóa học kỳ đó trước.",
  later_term_locked: "Học kỳ sau đang khóa. Mở khóa học kỳ đó trước.",
  report_cards_live:
    "Lớp đang có học bạ của năm học này. Thu hồi các học bạ đó trước, rồi mở khóa.",
  no_gradebook: "Lớp chưa có sổ điểm nào được duyệt trong học kỳ này nên chưa khóa được.",
};

/** A refused lock or unlock in Vietnamese. A lock refused for its subjects is not one of these:
 * the dialog names them. */
export function semesterFailure(status: number, body: unknown): Error {
  const generic = "Không thực hiện được. Tải lại trang để xem.";
  if (status === 403) {
    const detail = (body as { detail?: string } | undefined)?.detail;
    return new FormFailure(detail === DRF_DENIED ? NO_RIGHT : generic, {});
  }
  if (status !== 400) return refusal(status, body, generic);
  const refused = body as
    | {
        status?: string[];
        reason?: string[];
        constraint?: string[];
        students?: { name: string; card_class: string }[];
      }
    | undefined;
  if (refused?.constraint?.length)
    return new FormFailure(
      "Không làm được vì một quy định của hệ thống. Hãy liên hệ nhà trường.",
      {},
    );
  if (refused?.reason?.length)
    return new FormFailure(undefined, {
      reason: refused.reason.includes("too_long") ? TOO_LONG : "Cần ghi lý do mở khóa.",
    });
  if (refused?.students?.length) {
    const held = refused.students.map((s) => `${s.name} (lớp ${s.card_class})`).join(", ");
    return new FormFailure(
      `Điểm của học kỳ này đang nằm trong học bạ lập ở lớp khác: ${held}. Thu hồi các học bạ đó trước, rồi mở khóa.`,
      {},
    );
  }
  return new FormFailure(SEMESTER_REFUSED[refused?.status?.[0] ?? ""] ?? generic, {});
}
