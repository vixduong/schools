import { readFileSync } from "node:fs";
import { compile } from "@/lib/expressions";

// One table for the server's parser (content/tests/test_expressions.py) and this one.
const cases = JSON.parse(
  readFileSync("../backend/content/tests/expression_cases.json", "utf8"),
) as {
  sliders: Record<string, number>;
  points: number[];
  accepted: { text: string; values: (number | null)[] }[];
  refused: string[];
};
const names = new Set(Object.keys(cases.sliders));
const slider = (name: string) => cases.sliders[name] as number;

test.each(cases.accepted)("$text has the values of the table", ({ text, values }) => {
  const f = compile(text, names);
  cases.points.forEach((x, i) => {
    const wanted = values[i];
    if (typeof wanted === "number") expect(f?.(x, slider)).toBeCloseTo(wanted, 9);
    else expect(f?.(x, slider)).toBeNaN();
  });
});

test.each(cases.refused)("%j is no function", (text) => {
  expect(compile(text, names)).toBeNull();
});
