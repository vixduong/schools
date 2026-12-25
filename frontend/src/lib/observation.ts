import type { Domain, Stage, StageMark, StageSheet } from "@/api/observation";
import { viDate } from "@/lib/attendance";
import { byRule, momentText, type Rules } from "@/lib/medicine";
import { FormFailure } from "@/lib/messages";

/** The domains of the preschool curriculum in its order. */
export const DOMAINS: { code: Domain; name: string }[] = [
  { code: "physical", name: "Thể chất" },
  { code: "cognition", name: "Nhận thức" },
  { code: "language", name: "Ngôn ngữ" },
  { code: "social", name: "Tình cảm và kỹ năng xã hội" },
  { code: "aesthetic", name: "Thẩm mĩ" },
];

/** "Thể chất, Ngôn ngữ", in the curriculum's order. */
export const domainNames = (codes: Domain[]): string =>
  DOMAINS.filter(({ code }) => codes.includes(code))
    .map(({ name }) => name)
    .join(", ");

const NOTE_RULES: Rules = {
  observation_not_in_the_future: [undefined, "Chưa lưu: ngày này chưa đến."],
  observation_open_for_7_days: [
    undefined,
    "Chưa lưu: chỉ ghi và sửa được đến hết 7 ngày sau ngày quan sát.",
  ],
  observation_student_in_class: [undefined, "Chưa lưu: trẻ không ở lớp mầm non nào vào ngày này."],
  observation_preschool_class: [undefined, "Chưa lưu: trẻ không ở lớp mầm non nào vào ngày này."],
  observation_inside_school_year: [undefined, "Chưa lưu: ngày này nằm ngoài năm học của lớp."],
};

/** A refused note in Vietnamese: nothing of it was saved. */
export const observationFailure = (status: number, body: unknown): Error =>
  byRule(
    status,
    body,
    NOTE_RULES,
    "Bạn không còn quyền ghi quan sát của trẻ này.",
    "Chưa lưu được quan sát. Kiểm tra lại rồi lưu lại.",
  );

export const STAGE_KINDS: { value: Stage["kind"]; label: string }[] = [
  { value: "theme", label: "Chủ đề" },
  { value: "month", label: "Tháng" },
  { value: "year_end", label: "Cuối năm" },
];
export const MARKS: { value: StageMark; label: string }[] = [
  { value: "reached", label: "Đã đạt" },
  { value: "developing", label: "Đang phát triển" },
  { value: "needs_support", label: "Cần hỗ trợ" },
];
export const markName = (mark: StageMark | null | undefined): string | undefined =>
  MARKS.find(({ value }) => value === mark)?.label;

/** "Chủ đề · 05/12/2026 – 25/12/2026". */
export const stageDays = ({ kind, from_on, to_on }: Pick<Stage, "kind" | "from_on" | "to_on">) =>
  `${STAGE_KINDS.find(({ value }) => value === kind)?.label} · ${viDate(from_on)} – ${viDate(to_on)}`;

export const isReleased = ({ last_release }: Pick<Stage, "last_release">): boolean =>
  last_release?.action === "release";

/** Whether the family reads the stage now, in words. */
export function stageState({ last_release: last }: Pick<Stage, "last_release">): string {
  if (!last) return "Chưa công bố, phụ huynh không xem được";
  if (last.action === "release") return "Phụ huynh đang xem được";
  return "Đã thu hồi, phụ huynh không xem được";
}

/** "Cô Mai thu hồi lúc 16:30 ngày 25/12/2026. Lý do: viết nhầm"; nothing before the first release. */
export function lastStepText({ last_release: last }: Pick<Stage, "last_release">): string {
  if (!last?.at) return "";
  const done = `${last.by_name} ${last.action === "release" ? "công bố" : "thu hồi"} lúc ${momentText(last.at)}.`;
  return last.reason ? `${done} Lý do: ${last.reason}` : done;
}

const STAGE_RULES: Rules = {
  stage_no_overlap: ["to_on", "Những ngày này trùng ngày với một giai đoạn cùng loại của lớp."],
  stage_to_on_after_from_on: ["to_on", "Ngày kết thúc không được trước ngày bắt đầu."],
  stage_inside_school_year: ["to_on", "Giai đoạn phải nằm trong năm học của lớp."],
  stagerelease_from_its_last_day: [undefined, "Chưa công bố: chưa đến ngày cuối của giai đoạn."],
  stage_not_used_yet: [
    undefined,
    "Không đổi được nữa: đã có người ghi nhận xét hoặc công bố giai đoạn này.",
  ],
};
/** A refused stage, or change or removal of one, in Vietnamese. */
export const stageFailure = (status: number, body: unknown): Error =>
  byRule(
    status,
    body,
    STAGE_RULES,
    "Không còn giai đoạn này, hoặc bạn không còn quyền sửa. Tải lại trang để xem.",
    "Chưa lưu được giai đoạn. Kiểm tra lại các ô rồi lưu lại.",
  );

const ASSESSMENT_RULES: Rules = {
  stageassessment_not_while_released: [
    undefined,
    "Chưa lưu: giai đoạn vừa được công bố. Thu hồi trước khi sửa.",
  ],
  stageassessment_student_in_class: [
    undefined,
    "Chưa lưu: trẻ không còn được tính là ở lớp trong giai đoạn này.",
  ],
  stageassessment_marks_are_used: [
    undefined,
    "Chưa lưu: trường vừa tắt đánh dấu. Lưu lại để giữ phần nhận xét bằng chữ.",
  ],
};
/** A refused save of one child's assessments in Vietnamese: nothing of it was saved. */
export function assessmentFailure(status: number, body: unknown, child: string): Error {
  const stale = (body as { assessments?: { domain?: Domain }[] } | undefined)?.assessments;
  const names = domainNames(stale?.flatMap((row) => row.domain ?? []) ?? []);
  if (status === 400 && names)
    return new FormFailure(
      `Chưa lưu: người khác vừa ghi ${names} của ${child}. Xem lại rồi lưu lại.`,
      {},
    );
  return byRule(
    status,
    body,
    ASSESSMENT_RULES,
    "Bạn không còn quyền ghi nhận xét của trẻ này. Tải lại trang để xem.",
    "Chưa lưu được nhận xét. Kiểm tra lại rồi lưu lại.",
  );
}

/** Who was in the class on the stage's last day and lacks a text, and in which domains. */
export const gapsOf = ({ children, domains }: StageSheet) =>
  children
    .filter((child) => child.in_class_at_end)
    .map((child) => ({
      child,
      domains: domains.filter(
        ({ code }) => !child.assessments.some((one) => one.domain === code && one.text),
      ),
    }))
    .filter((gap) => gap.domains.length > 0);
