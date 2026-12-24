import type { LogStudent, StaffLog } from "@/api/preschool";
import { DRF_DENIED } from "@/lib/grades";
import { FormFailure, refusal } from "@/lib/messages";
import { childrenOf } from "@/lib/preschool";

export type LogValues = Pick<StaffLog, "meal" | "sleep_minutes" | "toilet" | "mood" | "note">;
export type LogPart = keyof LogValues;

export const BLANK_LOG: LogValues = {
  meal: "",
  sleep_minutes: null,
  toilet: "",
  mood: "",
  note: "",
};

/** "45 phút", "1 giờ", "1 giờ 30 phút"; "Không ngủ" for none. */
export function napText(minutes: number): string {
  if (minutes === 0) return "Không ngủ";
  const hours = Math.floor(minutes / 60);
  return [hours > 0 && `${hours} giờ`, minutes % 60 > 0 && `${minutes % 60} phút`]
    .filter(Boolean)
    .join(" ");
}

/** A field with a few answers. `says` is the answer read alone, outside its field. */
export const CHOICES: {
  part: Exclude<LogPart, "note">;
  label: string;
  options: { value: string; label: string; says: string }[];
}[] = [
  {
    part: "meal",
    label: "Bữa ăn",
    options: [
      { value: "all", label: "Hết suất", says: "Ăn hết suất" },
      { value: "most", label: "Gần hết", says: "Ăn gần hết" },
      { value: "some", label: "Một ít", says: "Ăn một ít" },
      { value: "none", label: "Không ăn", says: "Không ăn" },
    ],
  },
  {
    part: "sleep_minutes",
    label: "Giấc ngủ",
    options: [
      { value: "0", label: "Không ngủ", says: "Không ngủ" },
      { value: "60", label: "1 giờ", says: "Ngủ 1 giờ" },
      { value: "90", label: "1 giờ 30", says: "Ngủ 1 giờ 30 phút" },
      { value: "120", label: "2 giờ", says: "Ngủ 2 giờ" },
    ],
  },
  {
    part: "toilet",
    label: "Vệ sinh",
    options: [
      { value: "normal", label: "Bình thường", says: "Đi vệ sinh bình thường" },
      { value: "unusual", label: "Khác thường", says: "Đi vệ sinh khác thường" },
    ],
  },
  {
    part: "mood",
    label: "Tâm trạng",
    options: [
      { value: "happy", label: "Vui", says: "Vui" },
      { value: "calm", label: "Bình thường", says: "Tâm trạng bình thường" },
      { value: "upset", label: "Khó chịu", says: "Khó chịu" },
    ],
  },
];
export const NOTE_LABEL = "Lời nhắn cho phụ huynh";
export const LOG_PARTS: LogPart[] = [...CHOICES.map((choice) => choice.part), "note"];

/** A field as its control holds it: text, empty when not filled in. */
export const textOf = (values: LogValues, part: LogPart): string => String(values[part] ?? "");
export const withText = (values: LogValues, part: LogPart, text: string): LogValues => ({
  ...values,
  [part]: part !== "sleep_minutes" ? text : text === "" ? null : Number(text),
});

/** One field in words: "Ăn hết suất", the text of a note, or "Bữa ăn: để trống". */
export function partText(part: LogPart, text: string): string {
  const choice = CHOICES.find((c) => c.part === part);
  if (!text) return `${choice?.label ?? NOTE_LABEL}: để trống`;
  if (!choice) return text;
  return (
    choice.options.find((option) => option.value === text)?.says ?? `Ngủ ${napText(Number(text))}`
  );
}

/** What is filled in but the note: "Ăn hết suất · Ngủ 1 giờ". */
export const logText = (values: LogValues): string =>
  CHOICES.map(({ part }) => ({ part, text: textOf(values, part) }))
    .filter(({ text }) => text)
    .map(({ part, text }) => partText(part, text))
    .join(" · ");

export const isBlank = (values: LogValues | null): boolean =>
  !values || LOG_PARTS.every((part) => !textOf(values, part));

export const SENT_MEANWHILE =
  "Nhật ký đã được gửi phụ huynh trong lúc bạn ghi. Phụ huynh sẽ thấy ngay những gì bạn lưu; bấm Lưu lần nữa nếu đúng ý.";

/** The day was sent after the page was read: saving again is to publish. */
export class SentMeanwhile extends FormFailure {}

const GENERIC = "Chưa lưu được nhật ký. Xem lại danh sách rồi lưu lại.";
const ON: Record<string, string> = {
  not_after_today: "ngày này chưa đến.",
  more_than_7_days_ago: "chỉ ghi được đến hết 7 ngày sau ngày đó.",
  outside_school_year: "ngày này nằm ngoài năm học của lớp.",
};

type Refused = {
  detail?: string;
  on?: string[];
  sent?: string[];
  students?: unknown;
  logs?: { student?: number }[];
};

/** A refused save or sending of a day's log in Vietnamese: nothing of it was done. */
export function logFailure(
  status: number,
  body: unknown,
  students: LogStudent[],
  not = "Chưa lưu",
): Error {
  const refused = (body ?? {}) as Refused;
  if (status === 403 && refused.detail === DRF_DENIED)
    return new FormFailure("Bạn không còn quyền ghi nhật ký lớp này. Tải lại trang để xem.", {});
  if (status !== 400) return refusal(status, body, GENERIC);
  if (refused.sent) return new SentMeanwhile(SENT_MEANWHILE, {});
  const on = ON[refused.on?.[0] ?? ""];
  if (on) return new FormFailure(`${not}: ${on}`, {});
  if (refused.students)
    return new FormFailure(
      `${not}: danh sách lớp vừa thay đổi. Xem lại danh sách rồi lưu lại.`,
      {},
    );
  const who = childrenOf(refused.logs, students);
  if (who)
    return new FormFailure(
      `${not}: người khác vừa ghi cho ${who}. Xem lại danh sách rồi lưu lại.`,
      {},
    );
  return new FormFailure(GENERIC, {});
}

const NOTE_RULES: Record<string, [field: string | undefined, text: string]> = {
  healthnote_not_in_the_future: ["time", "Giờ này chưa đến."],
  healthnote_open_for_7_days: [undefined, "Chưa lưu: chỉ ghi được đến hết 7 ngày sau ngày đó."],
  healthnote_student_in_class: [undefined, "Chưa lưu: trẻ không ở lớp mầm non nào vào ngày này."],
  healthnote_corrected_once: [
    undefined,
    "Người khác đã sửa ghi nhận này. Đóng lại, xem bản mới rồi sửa bản đó nếu còn cần.",
  ],
};
const NOTE_GENERIC = "Chưa lưu được ghi nhận sức khỏe. Kiểm tra lại rồi lưu lại.";

/** A refused health note in Vietnamese. */
export function noteFailure(status: number, body: unknown): Error {
  const refused = (body ?? {}) as { detail?: string; constraint?: string[] };
  if (status === 404 || (status === 403 && refused.detail === DRF_DENIED))
    return new FormFailure("Bạn không còn quyền ghi sức khỏe của trẻ này.", {});
  if (status !== 400) return refusal(status, body, NOTE_GENERIC);
  const [field, text] = NOTE_RULES[refused.constraint?.[0] ?? ""] ?? [undefined, NOTE_GENERIC];
  return field ? new FormFailure(undefined, { [field]: text }) : new FormFailure(text, {});
}
