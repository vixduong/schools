import type { DayMedicine, MedicineGiven } from "@/api/preschool";
import { viDate } from "@/lib/attendance";
import { DRF_DENIED } from "@/lib/grades";
import { FormFailure, refusal } from "@/lib/messages";
import { hhmm, schoolClock } from "@/lib/timetable";

/** "2026-12-25T05:00:00Z" as "12:00 ngày 25/12/2026", by the School's clock. */
export function momentText(iso: string): string {
  const { day, time } = schoolClock(new Date(iso));
  return `${time} ngày ${viDate(day)}`;
}

/** The same without the day when it is `on`: "12:00". */
export const momentOn = (moment: string | number, on: string): string => {
  const { day, time } = schoolClock(new Date(moment));
  return day === on ? time : `${time} ngày ${viDate(day)}`;
};

/** A giving on the class's page of `on`: "Đã cho lúc 11:30 · Cô Mai ghi". A correction may have
 * moved it to another day. */
export function givenText(given: MedicineGiven, on: string): string {
  const day = given.on === on ? "" : ` ngày ${viDate(given.on)}`;
  const what = given.was_given
    ? `Đã cho lúc ${hhmm(given.time)}${day}`
    : "Không cho. Lần ghi trước là ghi nhầm, đã sửa";
  const mended = given.was_given && given.corrected ? " · Đã sửa lại" : "";
  return `${what} · ${given.by_name} ghi${mended}`;
}

/** The same giving to the family, who are told what a correction put right. */
export function givenToFamily(given: MedicineGiven): string {
  const day = viDate(given.on);
  if (!given.was_given)
    return `${day}: không cho. Trước đó giáo viên ghi nhầm là đã cho, nay đã sửa. ${given.by_name} ghi.`;
  const mended = given.corrected ? " Đây là lần ghi đã sửa lại cho đúng." : "";
  return `${day}: đã cho lúc ${hhmm(given.time)}, ${given.by_name} ghi.${mended}`;
}

/** Why a medicine is not to be given any more; undefined while it is. */
export function endedText({
  in_force,
  withdrawn_at,
}: Pick<DayMedicine, "in_force" | "withdrawn_at">): string | undefined {
  if (withdrawn_at) return `Phụ huynh đã rút yêu cầu lúc ${momentText(withdrawn_at)}.`;
  return in_force ? undefined : "Người gửi không còn là phụ huynh của trẻ. Không cho thuốc.";
}

export type Rules = Record<string, [field: string | undefined, text: string]>;

/** A refusal in Vietnamese by the `constraint` it names, for its field or for the whole form. */
export function byRule(
  status: number,
  body: unknown,
  rules: Rules,
  denied: string,
  generic: string,
) {
  const refused = (body ?? {}) as { detail?: string; constraint?: string[] };
  if (status === 404 || (status === 403 && refused.detail === DRF_DENIED))
    return new FormFailure(denied, {});
  if (status !== 400) return refusal(status, body, generic);
  const [field, text] = rules[refused.constraint?.[0] ?? ""] ?? [undefined, generic];
  return field ? new FormFailure(undefined, { [field]: text }) : new FormFailure(text, {});
}

const GIVEN_RULES: Rules = {
  medicinegiven_not_in_the_future: ["time", "Giờ này chưa đến."],
  medicinegiven_not_withdrawn: [
    undefined,
    "Phụ huynh đã rút yêu cầu trước giờ này. Chỉ ghi được lần đã cho trước khi rút.",
  ],
  medicinegiven_open_for_7_days: [undefined, "Chưa lưu: chỉ ghi được đến hết 7 ngày sau ngày đó."],
  medicinegiven_child_is_present: [
    undefined,
    "Trẻ chưa được điểm danh có mặt. Điểm danh trẻ rồi ghi lại.",
  ],
  medicinegiven_guardian_is_linked: [
    undefined,
    "Người gửi không còn là phụ huynh của trẻ. Không cho thuốc.",
  ],
  medicinegiven_once_per_request_day: [
    undefined,
    "Thuốc này đã được ghi cho ngày này. Đóng lại để xem ai đã ghi và lúc nào.",
  ],
  medicinegiven_corrected_once: [
    undefined,
    "Người khác đã sửa lần ghi này. Đóng lại để xem bản mới.",
  ],
};

/** A refused giving in Vietnamese: nothing was recorded. */
export const givenFailure = (status: number, body: unknown): Error =>
  byRule(
    status,
    body,
    GIVEN_RULES,
    "Bạn không còn quyền ghi thuốc cho trẻ này.",
    "Chưa ghi được. Kiểm tra lại rồi ghi lại.",
  );

const REQUEST_RULES: Rules = {
  medicinerequest_from_today: ["medicine-from", "Chỉ nhờ được từ hôm nay trở đi."],
  medicinerequest_student_in_class: ["medicine-from", "Trẻ chưa học ở lớp nào vào ngày này."],
  medicinerequest_preschool_class: ["medicine-from", "Trẻ chưa học ở lớp nào vào ngày này."],
  medicinerequest_inside_school_year: ["medicine-from", "Ngày này nằm ngoài năm học."],
  medicinerequest_to_on_after_from_on: [
    "medicine-to",
    "Ngày kết thúc không được trước ngày bắt đầu.",
  ],
  medicinerequest_at_most_14_days: ["medicine-to", "Một yêu cầu tối đa 14 ngày."],
  medicinerequest_guardian_is_linked: [
    undefined,
    "Bạn không còn là phụ huynh của trẻ này ở trường nên không gửi được.",
  ],
  medicinerequest_not_sent_twice: [
    undefined,
    "Yêu cầu giống hệt đã có trong những ngày này. Xem trong danh sách các yêu cầu đã gửi.",
  ],
};

/** A refused request for medicine, or its withdrawal, in Vietnamese. */
export const requestFailure = (status: number, body: unknown): Error =>
  byRule(
    status,
    body,
    REQUEST_RULES,
    "Bạn không còn quyền nhờ trường cho trẻ này dùng thuốc.",
    "Chưa gửi được. Kiểm tra lại các ô rồi gửi lại.",
  );
