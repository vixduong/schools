import type { Growth } from "@/api/preschool";
import { viDate } from "@/lib/attendance";
import { DRF_DENIED, formatAverage } from "@/lib/grades";
import { byRule, type Rules } from "@/lib/medicine";
import { FormFailure, refusal } from "@/lib/messages";
import { childrenOf } from "@/lib/preschool";

/** `min` and `max` as the API takes them; `span` is the least the axis of a line runs over. */
export const FIGURES = [
  { name: "height_cm", what: "Chiều cao", unit: "cm", min: 30, max: 150, span: 5 },
  { name: "weight_kg", what: "Cân nặng", unit: "kg", min: 2, max: 80, span: 2 },
] as const;
export type FigureName = (typeof FIGURES)[number]["name"];
/** Both figures as the API has them, "95.0"; null in a measurement that was taken back. */
export type Figures = Pick<Growth, FigureName>;
/** The same as typed: "95,5", or empty. */
export type TypedFigures = Record<FigureName, string>;

export const isMeasured = (figures: Figures | null | undefined): figures is Figures =>
  !!figures && figures.height_cm !== null;

/** "95,0"; empty for none. */
export const figureText = (figure: string | null): string =>
  figure === null ? "" : formatAverage(Number(figure));

export const typedOf = (figures: Figures | null): TypedFigures => ({
  height_cm: figureText(figures?.height_cm ?? null),
  weight_kg: figureText(figures?.weight_kg ?? null),
});

/** "95,0 cm · 14,2 kg". */
export const figuresText = (figures: Figures): string =>
  FIGURES.map(({ name, unit }) => `${figureText(figures[name])} ${unit}`).join(" · ");

/** What was typed, as the API takes it: null when empty, undefined when it is no figure with at
 * most one decimal. Two are not rounded. */
function figureOf(text: string): string | null | undefined {
  const plain = text.trim().replace(",", ".");
  if (!plain) return null;
  return /^\d{1,3}(\.\d)?$/.test(plain) ? Number(plain).toFixed(1) : undefined;
}

/** Both as the API takes them, once `problemsOf` finds none. */
export const figuresOf = (typed: TypedFigures): Figures => ({
  height_cm: figureOf(typed.height_cm) ?? null,
  weight_kg: figureOf(typed.weight_kg) ?? null,
});

const isIn = (figure: string | null | undefined, { min, max }: { min: number; max: number }) =>
  !!figure && Number(figure) >= min && Number(figure) <= max;

/** Why what is typed is no measurement, by field. Both empty is none, and no problem here. */
export function problemsOf(typed: TypedFigures): Partial<Record<FigureName, string>> {
  const [height, weight] = FIGURES;
  const [tall, heavy] = [figureOf(typed.height_cm), figureOf(typed.weight_kg)];
  if (tall === null && heavy === null) return {};
  if (!isIn(tall, height) && isIn(tall, weight) && isIn(heavy, height))
    return {
      height_cm: "Có thể đã nhập nhầm ô: chiều cao tính bằng cm, cân nặng bằng kg.",
      weight_kg: "Có thể đã nhập nhầm ô.",
    };
  const problems: Partial<Record<FigureName, string>> = {};
  for (const { name, what, unit, min, max } of FIGURES) {
    const figure = figureOf(typed[name]);
    if (figure === null) problems[name] = `Nhập cả ${what.toLowerCase()}.`;
    else if (figure === undefined)
      problems[name] = "Nhập số, nhiều nhất một chữ số sau dấu phẩy, ví dụ 95,5.";
    else if (Number(figure) < min || Number(figure) > max)
      problems[name] = `${what} từ ${min} đến ${max} ${unit}.`;
  }
  return problems;
}

const MONTH_MS = 30 * 24 * 60 * 60 * 1000;

/** What to ask about figures far from the child's measurement before; undefined when they are not.
 * It is there to find a slip, a wrong unit or another child's figures, and says nothing of the
 * child: the bounds are wide of what a child grows, and only a question comes of them. */
export function farText(
  last: Pick<Growth, "on"> & Figures,
  now: Figures,
  on: string,
): string | undefined {
  const months = (Date.parse(on) - Date.parse(last.on)) / MONTH_MS;
  const [tall, heavy] = [Number(last.height_cm), Number(last.weight_kg)];
  const taller = Number(now.height_cm) - tall;
  const heavier = Number(now.weight_kg) - heavy;
  const slack = 0.5 + heavy / 10;
  const far = [
    (taller < -1 || taller > 3 + months) && "Chiều cao",
    (heavier < -slack || heavier > slack + 0.3 * months) && "Cân nặng",
  ].filter((what) => typeof what === "string");
  if (!far.length) return undefined;
  return `${far.join(" và ").replace(" Cân", " cân")} khác nhiều so với lần trước. Ngày ${viDate(last.on)}: ${figuresText(last)}. Lần này: ${figuresText(now)}. Xem lại số vừa nhập.`;
}

/** The latest measurement with figures before a day. */
export const lastBefore = (growth: Growth[], on: string): Growth | undefined =>
  growth.filter((g) => g.on < on && isMeasured(g)).sort((a, b) => b.on.localeCompare(a.on))[0];

const RULES: Rules = {
  growth_corrected_once: [
    undefined,
    "Người khác đã sửa số đo này. Đóng lại, xem bản mới rồi sửa bản đó nếu còn cần.",
  ],
  growth_student_in_class: [undefined, "Chưa lưu: trẻ không ở lớp mầm non nào vào ngày này."],
  growth_preschool_class: [undefined, "Chưa lưu: trẻ không ở lớp mầm non nào vào ngày này."],
};

/** A refused correction of a measurement in Vietnamese: nothing was saved. */
export const growthFailure = (status: number, body: unknown): Error =>
  byRule(
    status,
    body,
    RULES,
    "Bạn không còn quyền ghi sức khỏe của trẻ này.",
    "Chưa lưu được số đo. Kiểm tra lại rồi lưu lại.",
  );

const GENERIC = "Chưa lưu được số đo. Xem lại danh sách rồi lưu lại.";
const ON: Record<string, string> = {
  not_after_today: "Chưa lưu: ngày này chưa đến.",
  more_than_7_days_ago: "Chưa lưu: chỉ ghi được đến hết 7 ngày sau ngày đó.",
  outside_school_year: "Chưa lưu: ngày này nằm ngoài năm học của lớp.",
};

/** A refused sheet of the class in Vietnamese: nothing of it was saved. */
export function classGrowthFailure(
  status: number,
  body: unknown,
  students: { id: number; name: string }[],
): Error {
  const refused = (body ?? {}) as {
    detail?: string;
    on?: string[];
    students?: unknown;
    measurements?: { student?: number }[];
  };
  if (status === 403 && refused.detail === DRF_DENIED)
    return new FormFailure("Bạn không còn quyền ghi số đo của lớp này. Tải lại trang để xem.", {});
  if (status !== 400) return refusal(status, body, GENERIC);
  const on = ON[refused.on?.[0] ?? ""];
  if (on) return new FormFailure(on, {});
  if (refused.students)
    return new FormFailure(
      "Chưa lưu: danh sách lớp vừa thay đổi. Xem lại danh sách rồi lưu lại.",
      {},
    );
  const who = childrenOf(refused.measurements, students);
  if (who)
    return new FormFailure(
      `Chưa lưu: người khác vừa ghi cho ${who}. Xem lại danh sách rồi lưu lại.`,
      {},
    );
  return new FormFailure(GENERIC, {});
}
