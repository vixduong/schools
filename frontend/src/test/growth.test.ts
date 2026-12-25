import { farText, figuresOf, problemsOf, typedOf } from "@/lib/growth";

const typed = (height_cm: string, weight_kg: string) => ({ height_cm, weight_kg });
const LAST = { on: "2026-11-25", height_cm: "89.0", weight_kg: "13.5" };
const far = (height_cm: string, weight_kg: string, on = "2026-12-25") =>
  farText(LAST, { height_cm, weight_kg }, on);

test("a comma or a point, and what the server keeps reads as it was typed", () => {
  expect(figuresOf(typed(" 95,5 ", "14"))).toEqual({ height_cm: "95.5", weight_kg: "14.0" });
  expect(typedOf({ height_cm: "95.5", weight_kg: "14.0" })).toEqual(typed("95,5", "14,0"));
  expect(problemsOf(typed("95.5", "14,2"))).toEqual({});
});

test.each([
  ["0,95", "14", "height_cm", /Nhập số/], // metres
  ["29", "14", "height_cm", /từ 30 đến 150 cm/],
  ["95", "14200", "weight_kg", /Nhập số/], // grams
  ["95,55", "14", "height_cm", /một chữ số/], // not rounded
  ["95", "", "weight_kg", /Nhập cả cân nặng/],
  ["", "14", "height_cm", /Nhập cả chiều cao/],
  ["95 cm", "14", "height_cm", /Nhập số/],
  ["14,2", "95", "height_cm", /nhầm ô/],
  ["9,8", "78", "height_cm", /nhầm ô/], // 78 would do as a weight
] as const)("%s cm and %s kg are no measurement", (tall, heavy, field, text) => {
  expect(problemsOf(typed(tall, heavy))[field]).toMatch(text);
});

test("figures close to the last ones are not asked about", () => {
  expect(far("89.5", "13.8")).toBeUndefined();
  expect(far("94.0", "15.0", "2027-05-25")).toBeUndefined();
});

test.each([
  ["98.0", "13.8", "Chiều cao khác nhiều"], // 98 for 89
  ["80.0", "13.5", "Chiều cao khác nhiều"],
  ["89.0", "29.8", "Cân nặng khác nhiều"], // pounds
  ["89.0", "10.5", "Cân nặng khác nhiều"],
  ["110.0", "20.0", "Chiều cao và cân nặng khác nhiều"], // another child's
])("%s cm and %s kg a month later are asked about", (tall, heavy, text) => {
  expect(far(tall, heavy)).toContain(text);
  expect(far(tall, heavy)).toContain("Ngày 25/11/2026: 89,0 cm · 13,5 kg.");
});
