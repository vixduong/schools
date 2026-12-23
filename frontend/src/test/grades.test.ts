import { columnLabel, parseScore, resultLabel } from "@/lib/grades";

test.each([
  ["regular", "TX1"],
  ["mid_term", "GK"],
  ["end_term", "CK"],
  ["mid_level", "Mức giữa kỳ"],
  ["mid_test", "Điểm giữa kỳ"],
  ["end_level", "Mức cuối kỳ"],
  ["end_test", "Điểm cuối kỳ"],
] as const)("a %s column is named %s", (kind, label) => {
  expect(columnLabel({ kind, index: 1 })).toBe(label);
});

test("an achievement level is written T, H or C", () => {
  expect(["well_done", "done", "not_done"].map(resultLabel)).toEqual(["T", "H", "C"]);
});

test.each([
  ["10", { kind: "value", value: 10 }],
  ["10.0", { kind: "value", value: 10 }],
  ["8.", { kind: "value", value: 8 }],
  [" 8,5 ", { kind: "value", value: 8.5 }],
  ["8,55", { kind: "value", value: 8.55 }], // one decimal is the server's rule, per cell
  ["0", { kind: "value", value: 0 }],
  [",5", { kind: "invalid" }],
  ["abc", { kind: "invalid" }],
  ["8,5,5", { kind: "invalid" }],
  ["-1", { kind: "invalid" }],
  ["", { kind: "clear" }],
  ["   ", { kind: "clear" }],
])("parseScore(%j) is %j", (text, parsed) => {
  expect(parseScore(text)).toEqual(parsed);
});
