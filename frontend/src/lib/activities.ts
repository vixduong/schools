import type { Activity, Session, SessionMark, SessionStudent } from "@/api/activities";
import type { ChildActivity } from "@/api/portal";
import { gradeName } from "@/lib/age-groups";
import { viDate } from "@/lib/attendance";
import { DRF_DENIED } from "@/lib/grades";
import { FormFailure, refusal } from "@/lib/messages";
import { hhmm, schoolClock } from "@/lib/timetable";

/** In the order the list shows them. */
export const ACTIVITY_STATES: Record<Activity["status"], string> = {
  open: "Đang nhận đăng ký",
  draft: "Bản nháp",
  closed: "Đã đóng đăng ký",
  cancelled: "Đã hủy",
};

/** Whom an activity is for: "Lớp 7A", "Khối 6, 7" or "Toàn trường". */
export function audienceOf(activity: { class_name?: string | null; grades?: number[] }): string {
  if (activity.class_name) return `Lớp ${activity.class_name}`;
  return activity.grades?.length ? gradeName(...activity.grades) : "Toàn trường";
}

/** "18/20 chỗ, 3 đang chờ, 2 chờ phụ huynh đồng ý"; what is nobody is left out. */
export function countsOf(activity: Activity): string {
  const { accepted, capacity, waiting, awaiting_consent: awaiting } = activity;
  return [
    capacity == null ? `${accepted} học sinh tham gia` : `${accepted}/${capacity} chỗ`,
    waiting > 0 && `${waiting} đang chờ`,
    awaiting > 0 && `${awaiting} chờ phụ huynh đồng ý`,
  ]
    .filter(Boolean)
    .join(", ");
}

/** "Thứ Sáu 09/01/2027, 08:00–11:00" */
export function sessionText(session: Session): string {
  const weekday = new Date(`${session.on}T00:00:00`).toLocaleDateString("vi-VN", {
    weekday: "long",
  });
  return `${weekday} ${viDate(session.on)}, ${hhmm(session.starts_at)}–${hhmm(session.ends_at)}`;
}

/** Whether the School's day is past the last one to register. */
export const isOver = (activity: { registers_until: string }) =>
  activity.registers_until < schoolClock(new Date()).day;

const NO_RIGHT = "Bạn không còn quyền với hoạt động này. Tải lại trang để xem.";
const GENERIC = "Không lưu được. Kiểm tra lại rồi thử lại.";
const MOVED = "Hoạt động vừa đổi trạng thái. Đóng lại, xem hoạt động rồi làm tiếp.";

type Refused = Record<string, unknown> & { constraint?: string[]; detail?: string };

/** A refusal that is not about what was typed: the right is gone, or the server's own trouble. */
function notTheForm(status: number, body: unknown): Error {
  const denied = status === 403 && (body as Refused | undefined)?.detail === DRF_DENIED;
  return denied || status === 404 ? new FormFailure(NO_RIGHT, {}) : refusal(status, body, GENERIC);
}

// The database's rules, by the field each is about.
const RULES: Record<string, [field: string, text: string]> = {
  activity_title_not_blank: ["title", "Cần nhập tên hoạt động."],
  activity_capacity_1_to_5000: ["capacity", "Nhập số chỗ từ 1 đến 5000, hoặc để trống."],
  activity_capacity_taken: ["capacity", "Số chỗ không được ít hơn số học sinh đã có chỗ."],
  activity_lead_is_staff: ["lead", "Người này không còn làm việc ở trường. Chọn người khác."],
  activity_consent_text_when_needed: ["consent_text", "Cần nhập nội dung để phụ huynh đồng ý."],
  activitysession_ends_after_start: ["sessions", "Giờ kết thúc phải sau giờ bắt đầu."],
  activitysession_marked: ["sessions", "Buổi đã điểm danh thì không đổi được ngày giờ."],
  activitysession_semester_open: ["sessions", "Học kỳ đã khóa nên không thêm hay đổi buổi được."],
};
// About the activity as a whole, not a field.
const FORM_RULES: Record<string, string> = {
  activity_has_session: "Cần có ít nhất một buổi trước khi mở đăng ký. Bấm Sửa để thêm.",
  activity_sessions_needed_held:
    "Số buổi cần có mặt nhiều hơn số buổi của hoạt động. Bấm Sửa để đổi.",
  registration_semester_open: "Học kỳ đã khóa nên không rút tên học sinh đã điểm danh được.",
};
// Refused because its status changed after the page was read.
const STATUS_RULES = [
  "activity_frozen",
  "activity_status_moves",
  "activitysession_kept",
  "activitysession_activity_live",
  "registration_activity_open",
];
const FIELDS: Record<string, string> = {
  title: "Cần nhập tên hoạt động, tối đa 150 ký tự.",
  place: "Địa điểm tối đa 150 ký tự.",
  description: "Mô tả tối đa 5000 ký tự.",
  consent_text: "Nội dung tối đa 5000 ký tự.",
  capacity: "Nhập số chỗ từ 1 đến 5000, hoặc để trống.",
  registers_until: "Chọn ngày cuối nhận đăng ký.",
  points: "Nhập điểm là số nguyên từ 0 đến 10.",
  sessions_needed: "Nhập số buổi từ 1 trở lên, hoặc để trống.",
  sessions: "Nhập đủ ngày và giờ của từng buổi.",
  reason: "Cần ghi lý do.",
};

/** A refused write of the staff in Vietnamese: a field's under that field, the rest the form's. */
export function activityFailure(status: number, body: unknown): Error {
  if (status !== 400) return notTheForm(status, body);
  const refused = (body ?? {}) as Refused;
  if (refused.expected)
    return new FormFailure(
      "Hoạt động đã được sửa từ lúc bạn mở, có thể là lần lưu vừa rồi của bạn. Bấm Hủy, xem bản mới rồi sửa lại.",
      {},
    );
  if (refused.status) return new FormFailure(MOVED, {});
  const rule = refused.constraint?.[0];
  if (rule && FORM_RULES[rule]) return new FormFailure(FORM_RULES[rule], {});
  if (rule) {
    const [field, text] = RULES[rule] ?? [];
    if (field && text) return new FormFailure(undefined, { [field]: text });
    return new FormFailure(STATUS_RULES.includes(rule) ? MOVED : GENERIC, {});
  }
  const fields = Object.fromEntries(
    Object.keys(refused).flatMap((name) => (FIELDS[name] ? [[name, FIELDS[name]]] : [])),
  );
  return new FormFailure(Object.keys(fields).length ? undefined : GENERIC, fields);
}

/** A refused removal of a student: `status` is then of the registration, not of the activity. */
export function removalFailure(status: number, body: unknown): Error {
  if (status === 400 && (body as Refused | undefined)?.status)
    return new FormFailure(
      "Học sinh này vừa rút đăng ký hoặc đã được rút tên. Bấm Quay lại để xem danh sách mới.",
      {},
    );
  return activityFailure(status, body);
}

/** The text a Guardian read is no longer the activity's: nothing was agreed to. */
export class TextChanged extends FormFailure {}

const FAMILY_RULES: Record<string, string> = {
  registration_deadline: "Đã hết hạn đăng ký.",
  registration_activity_open: "Hoạt động không còn nhận đăng ký.",
  registration_student_may_join: "Hoạt động này không còn dành cho lớp của học sinh.",
};

/** A refused registration, withdrawal or agreement in Vietnamese. */
export function registrationFailure(status: number, body: unknown): Error {
  // Closed or cancelled meanwhile: the activity is no longer the family's to see.
  if (status === 404) return new FormFailure(FAMILY_RULES.registration_activity_open, {});
  if (status !== 400) return notTheForm(status, body);
  const refused = (body ?? {}) as Refused;
  if (refused.text_sha256)
    return new TextChanged(
      "Nội dung đồng ý vừa thay đổi. Đóng lại rồi mở ra để đọc nội dung mới.",
      {},
    );
  if (refused.status)
    return new FormFailure("Đăng ký này vừa thay đổi. Xem lại trạng thái rồi làm tiếp.", {});
  return new FormFailure(FAMILY_RULES[refused.constraint?.[0] ?? ""] ?? GENERIC, {});
}

/** What a student is marked with in a session, worded as in attendance by period. */
export const SESSION_MARKS: { value: SessionMark; label: string }[] = [
  { value: "present", label: "Có mặt" },
  { value: "excused", label: "Vắng có phép" },
  { value: "absent", label: "Vắng không phép" },
];

const MARK_RULES: Record<string, string> = {
  activitymark_day_has_come: "Chưa lưu: buổi này chưa đến ngày.",
  activitymark_open_for_14_days: "Chưa lưu: chỉ điểm danh được đến hết 14 ngày sau buổi đó.",
  activitymark_activity_live: "Chưa lưu: hoạt động đã hủy.",
};

/** Refused attendance of a session in Vietnamese: nothing of it was saved. */
export function sessionFailure(status: number, body: unknown, students: SessionStudent[]): Error {
  if (status !== 400) return notTheForm(status, body);
  const refused = (body ?? {}) as {
    students?: unknown;
    marks?: { student?: number; code?: string }[];
    constraint?: string[];
  };
  if (refused.students)
    return new FormFailure(
      "Chưa lưu: danh sách của buổi vừa thay đổi. Xem lại danh sách rồi lưu lại.",
      {},
    );
  const who = (code: string) => {
    const names = students
      .filter((s) => refused.marks?.some((m) => m.student === s.id && m.code === code))
      .map((s) => s.name);
    // Too many names would hide the list.
    return names.length > 3 ? `${names.length} học sinh` : names.join(", ");
  };
  const locked = who("semester_locked");
  const changed = who("changed_meanwhile");
  if (locked || changed)
    return new FormFailure(
      [
        "Chưa lưu:",
        [locked && `học kỳ đã khóa với ${locked}`, changed && `người khác vừa điểm danh ${changed}`]
          .filter(Boolean)
          .join("; ") + ".",
        "Xem lại danh sách, còn gì cần sửa thì lưu lại.",
      ].join(" "),
      {},
    );
  const rule = MARK_RULES[refused.constraint?.[0] ?? ""];
  return new FormFailure(rule ?? "Chưa lưu được điểm danh. Xem lại danh sách rồi lưu lại.", {});
}

/** The points are no longer those the change was typed over: nothing was changed. */
export class PointsChanged extends FormFailure {}

const POINT_RULES: Record<string, string> = {
  activitypointadjustment_semester_open: "Học kỳ đã khóa nên không sửa điểm được.",
  activitypointadjustment_took_part: "Học sinh chưa có mặt ở buổi nào nên chưa có điểm để sửa.",
  activitypointadjustment_not_below_0: "Tổng điểm không xuống dưới 0. Chọn số điểm trừ ít hơn.",
};

/** A refused change of a student's points in Vietnamese. */
export function pointsFailure(status: number, body: unknown): Error {
  if (status !== 400) return notTheForm(status, body);
  const refused = (body ?? {}) as Refused;
  if (refused.expected) return new PointsChanged("Điểm vừa thay đổi.", {});
  const rule = POINT_RULES[refused.constraint?.[0] ?? ""];
  return new FormFailure(rule ?? GENERIC, {});
}

/** Whether a registration holds a place or waits for one. */
export const isLive = (registration: { status: string } | null) =>
  !!registration && ["awaiting_consent", "waiting", "accepted"].includes(registration.status);

/** What a family can still do about an activity: `live`, the child has a place in it or waits for
 * one; `over`, nobody registers or agrees any more; `awaits`, a Guardian can still agree. */
export function familyStateOf(activity: ChildActivity) {
  const { status, registration } = activity;
  const live = isLive(registration) && !registration?.left && status !== "cancelled";
  const over = isOver(activity) || status === "closed";
  return { live, over, awaits: live && !over && registration?.status === "awaiting_consent" };
}
