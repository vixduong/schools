import type { HandOver, PickupBar, PickupChild } from "@/api/preschool";
import { viDate } from "@/lib/attendance";
import { FILE_REFUSED } from "@/lib/content-failures";
import { byRule, type Rules } from "@/lib/medicine";
import { FormFailure } from "@/lib/messages";
import { hhmm } from "@/lib/timetable";

/** What the API answers a Guardian the School does not let collect the child: why, only the School
 * says. */
export const ASK_THE_SCHOOL = "ask_the_school";

/** From here on a list is said to be old: whoever else may change it may have done so. */
export const OLD_AFTER_MS = 5 * 60_000;

export const RELATIONS: Record<string, string> = {
  mother: "Mẹ",
  father: "Bố",
  grandparent: "Ông bà",
  other: "Người giám hộ",
};

/** Somebody a child may be handed to: `kind` and `id` are what a hand-over names. */
export type Person = {
  kind: "guardian" | "collector" | "permission";
  id: number;
  name: string;
  phone: string | null;
  /** Who they are to the child, or who let them come. */
  about: string;
  photo?: string;
  mayCollect: boolean;
  /** The day a Collector may come from, when that is to come and nothing else is against it. */
  from?: string;
  sameNameAsBarred: boolean;
};

const guardianText = ({ relation, former }: PickupChild["guardians"][number]) =>
  `${RELATIONS[relation] ?? "Người giám hộ"}${former ? ", nay không còn là phụ huynh của trẻ ở trường" : ""}`;

/** Everyone named for the child on `today`, also who may not collect them. */
export const peopleOf = (child: PickupChild, today: string): Person[] => [
  ...child.guardians.map((one) => ({
    kind: "guardian" as const,
    id: one.id,
    name: one.name,
    phone: one.phone,
    about: guardianText(one),
    mayCollect: one.may_collect,
    sameNameAsBarred: one.same_name_as_barred,
  })),
  ...child.permissions.map(({ id, name, phone, given_by_name, same_name_as_barred }) => ({
    kind: "permission" as const,
    id,
    name,
    phone,
    about: `${given_by_name} cho phép đón hôm nay`,
    mayCollect: true,
    sameNameAsBarred: same_name_as_barred,
  })),
  ...child.collectors.map((one) => ({
    kind: "collector" as const,
    id: one.id,
    name: one.name,
    phone: one.phone,
    about: one.relation,
    photo: one.has_photo ? `/api/preschool/collectors/${one.id}/photo/` : undefined,
    mayCollect: one.may_collect,
    from: one.from_on > today && !one.ask_the_school ? one.from_on : undefined,
    sameNameAsBarred: one.same_name_as_barred,
  })),
];

/** "Bà Sáu (Bà ngoại), số điện thoại 0987654321". */
export const personText = ({ name, about, phone }: Person): string =>
  `${name} (${about}), ${phone ? `số điện thoại ${phone}` : "không có số điện thoại"}`;

/** "Không được đón: …", with the Guardian it names and the day it begins, when that is to come. */
export function barText({ who, guardian, from_on }: PickupBar, child: PickupChild, today: string) {
  const named = child.guardians.find((g) => g.id === guardian)?.name;
  const from = from_on > today ? ` từ ${viDate(from_on)}` : "";
  return `Không được đón${from}: ${who}${named ? ` (phụ huynh ${named})` : ""}`;
}

/** Whom the School does not let collect the child: by a bar, or by the link of a Guardian. The
 * server holds to a bar that names a Guardian; one in words it cannot tell from anybody. */
export const warningsOf = (
  child: PickupChild,
  today: string,
): { key: string; text: string; note?: string; bar?: PickupBar }[] => [
  ...child.bars.map((bar) => ({
    key: `bar-${bar.id}`,
    text: barText(bar, child, today),
    note: bar.guardian ? undefined : "Máy không tự chặn người này. Xem giấy tờ của người đến đón.",
    bar,
  })),
  ...child.guardians
    .filter(
      ({ id, may_collect }) =>
        !may_collect && !child.bars.some((bar) => bar.guardian === id && bar.from_on <= today),
    )
    .map((one) => ({
      key: `guardian-${one.id}`,
      text: `Không được đón: ${one.name} (${guardianText(one)})`,
    })),
];

/** The last word on who collected the child that day: a hand-over, or that there was none. */
export const lastOf = (child: PickupChild | undefined): HandOver | null | undefined =>
  child && (child.hand_over ?? child.taken_back);

const KINDS: Record<string, string> = {
  guardian: "phụ huynh",
  collector: "trong danh sách",
  permission: "được phép đón một ngày",
};

/** "Bà Sáu (trong danh sách) · Cô Mai ghi lúc 16:05". The hour is of the record: a correction has
 * the hour it was made. */
export const handOverText = ({ name, kind, by_name, time }: HandOver): string =>
  `${name} (${KINDS[kind ?? ""]}) · ${by_name} ghi lúc ${hhmm(time)}`;

/** A day of the family's list, of which `rows` are the records, latest first: who collected the
 * child as far as is known now, then what was recorded by mistake. */
export function familyDay(rows: HandOver[], isToday: boolean): { now: string; mistakes: string[] } {
  const [last] = rows;
  const none = isToday ? "Chưa ghi ai đón." : "Không có ai được ghi là đã đón.";
  return {
    now: last?.was_handed_over
      ? `${last.name} (${KINDS[last.kind ?? ""]}) đã đón. ${last.by_name} ghi lúc ${hhmm(last.time)}.`
      : none,
    mistakes: rows.flatMap((row) => {
      const mended = rows.find((r) => r.corrects === row.id);
      if (!mended || !row.was_handed_over) return [];
      const left = mended.was_handed_over ? "" : " Lúc đó trẻ chưa được đón.";
      return [
        `Lần ghi lúc ${hhmm(row.time)} (${row.name} đón) là ghi nhầm, ${mended.by_name} đã sửa lúc ${hhmm(mended.time)}.${left}`,
      ];
    }),
  };
}

const RULES: Rules = {
  handover_once_per_child_day: [
    undefined,
    "Người khác vừa ghi lần đón của trẻ này. Đóng lại để xem.",
  ],
  handover_corrected_once: [
    undefined,
    "Người khác vừa ghi lại lần đón của trẻ này. Đóng lại để xem.",
  ],
  handover_corrects_the_days: [
    undefined,
    "Người khác vừa ghi lại lần đón của trẻ này. Đóng lại để xem.",
  ],
  handover_child_is_present: [
    undefined,
    "Trẻ chưa được điểm danh có mặt. Điểm danh trẻ rồi ghi lại.",
  ],
  handover_is_today: [undefined, "Chỉ ghi được trong ngày. Tải lại trang để xem hôm nay."],
  collector_from_today: ["from_on", "Chỉ chọn được từ hôm nay trở đi."],
  collector_by_the_school_from_tomorrow: [
    "from_on",
    "Giáo viên thêm người đón từ ngày mai. Cần đón ngay hôm nay thì phụ huynh cho phép trên trang của mình.",
  ],
  collector_preschool_child: [undefined, "Hôm nay trẻ không học ở lớp mầm non nào."],
  collector_adder_may: [
    undefined,
    "Bạn không thêm được người đón cho trẻ này. Hãy hỏi nhà trường.",
  ],
  collector_once_on_the_list: [
    "phone",
    "Số này đã có trong danh sách của trẻ. Muốn đổi thì bỏ người đó khỏi danh sách rồi thêm lại.",
  ],
  daypermission_within_14_days: ["on", "Chỉ chọn được từ hôm nay đến hết 14 ngày tới."],
  daypermission_preschool_child: [undefined, "Hôm nay trẻ không học ở lớp mầm non nào."],
  daypermission_giver_may: [undefined, "Bạn không cho phép được. Hãy hỏi nhà trường."],
  daypermission_not_given_twice: [
    "phone",
    "Số này đã được phép đón trong ngày đó. Xem trong danh sách.",
  ],
  daypermission_not_used: [
    undefined,
    "Không rút được: giấy phép này đã được ghi một lần. Đóng lại để xem ai đã đón.",
  ],
  pickupbar_preschool_child: [undefined, "Hôm nay trẻ không học ở lớp mầm non nào."],
  pickupbar_guardian_is_linked: ["guardian", "Người này không phải là phụ huynh của trẻ."],
};

const DOCUMENT_REFUSED: Record<string, string> = {
  too_large: "Tệp lớn hơn 10 MB. Chọn tệp nhỏ hơn.",
  unsupported_type: "Tệp này không phải PDF, JPEG hoặc PNG, hoặc đã hỏng.",
};
/** What is wrong with a field, by the code of its refusal, or whatever the code. */
const FIELDS: Record<string, string | Record<string, string>> = {
  name: "Nhập họ tên, tối đa 150 ký tự.",
  relation: "Nhập quan hệ với trẻ, tối đa 50 ký tự.",
  phone: "Số điện thoại chưa đúng. Nhập số di động Việt Nam, ví dụ 0912345678.",
  who: "Nhập người không được đón, tối đa 300 ký tự.",
  on: "Chọn ngày.",
  from_on: "Chọn ngày.",
  photo: FILE_REFUSED,
  document: DOCUMENT_REFUSED,
};

/** A refused hand-over or change of who may collect a child, in Vietnamese: nothing was saved. */
export function pickupFailure(status: number, body: unknown): Error {
  const refused = (body ?? {}) as { detail?: string } & Record<string, string[]>;
  if (status === 403 && refused.detail === ASK_THE_SCHOOL)
    return new FormFailure("Việc này cần hỏi nhà trường. Chưa có gì được lưu.", {});
  const fields: Record<string, string> = {};
  if (status === 400)
    for (const [name, words] of Object.entries(FIELDS)) {
      const code = refused[name]?.[0];
      if (code)
        fields[name] = typeof words === "string" ? words : (words[code] ?? "Chọn tệp khác.");
    }
  if (Object.keys(fields).length) return new FormFailure(undefined, fields);
  if (status === 400 && refused.student)
    return new FormFailure("Trẻ không còn ở lớp này. Tải lại trang để xem.", {});
  return byRule(
    status,
    body,
    RULES,
    "Bạn không còn quyền với việc này. Tải lại trang để xem.",
    "Chưa lưu được. Kiểm tra lại rồi thử lại.",
  );
}

/** Nobody hands a child over on this. */
export const mayNotText = (person: string, child: string): string =>
  `${person} không được đón ${child} lúc này. Không giao trẻ.`;

/** A refused hand-over of `child` to `person`. */
export const handOverFailure = (status: number, body: unknown, child: string, person?: string) =>
  person && (body as { constraint?: string[] })?.constraint?.some((r) => MAY_NOT.has(r))
    ? new FormFailure(`${mayNotText(person, child)} Đóng lại để xem danh sách mới.`, {})
    : pickupFailure(status, body);
const MAY_NOT = new Set(["handover_may_collect", "handover_permission_once"]);
