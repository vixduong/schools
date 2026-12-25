import type { QueryClient } from "@tanstack/react-query";
import type { ChildCondition } from "@/api/portal";
import type { HealthCondition, HealthMark } from "@/api/preschool";
import { byRule, type Rules } from "@/lib/medicine";

/** A condition as staff read it, or without the names as the family does. */
export type Condition = ChildCondition & Partial<HealthCondition>;
/** What is written of a condition. */
export type Words = Pick<Condition, "kind" | "what" | "what_to_do" | "from_on">;

export const KINDS: { value: HealthMark["kind"]; label: string }[] = [
  { value: "allergy", label: "Dị ứng" },
  { value: "condition", label: "Bệnh" },
  { value: "diet", label: "Chế độ ăn" },
];

/** "Dị ứng: trứng". */
export const conditionText = ({ kind, what }: Pick<HealthMark, "kind" | "what">): string =>
  `${KINDS.find((k) => k.value === kind)?.label ?? "Lưu ý"}: ${what}`;

/** For the family: the class's page reads again every few minutes, not as something is told. */
export const SEEN_WHEN_READ =
  "Lớp thấy cạnh tên trẻ khi mở hoặc đọc lại trang. Nếu trẻ sắp ăn hoặc uống thuốc, gọi ngay cho giáo viên.";

export const sameWords = (a: Words, b: Words): boolean =>
  a.kind === b.kind &&
  a.what === b.what &&
  a.what_to_do === b.what_to_do &&
  a.from_on === b.from_on;

/** After a condition was written, or may have been: the class's pages are read anew, never shown
 * again as they were before it. */
export function forgetMarks(queryClient: QueryClient) {
  queryClient.removeQueries({ queryKey: ["preschool", "day"] });
  queryClient.removeQueries({ queryKey: ["preschool", "log"] });
}

const NOT_IN_CLASS = "Trẻ hiện không ở lớp mầm non nào của trường nên không ghi thêm được.";
const RULES: Rules = {
  healthcondition_not_in_the_future: ["from_on", "Ngày này chưa đến."],
  healthcondition_student_in_class: [undefined, NOT_IN_CLASS],
  healthcondition_preschool_class: [undefined, NOT_IN_CLASS],
  healthcondition_inside_school_year: [undefined, NOT_IN_CLASS],
  healthcondition_guardian_is_linked: [
    undefined,
    "Bạn không còn là phụ huynh của trẻ này ở trường nên không gửi được.",
  ],
  healthcondition_corrects_one_in_force: [
    undefined,
    "Ghi nhận này đã hết hiệu lực hoặc đã có người sửa. Đóng lại để xem bản đang có.",
  ],
  healthcondition_ended_once: [
    undefined,
    "Ghi nhận này đã hết hiệu lực nên không xác nhận được nữa.",
  ],
};

/** A refused condition, its ending or its acceptance, in Vietnamese: nothing changed. */
export const conditionFailure = (status: number, body: unknown): Error =>
  byRule(
    status,
    body,
    RULES,
    "Bạn không còn quyền ghi sức khỏe của trẻ này.",
    "Chưa lưu được. Kiểm tra lại rồi lưu lại.",
  );
