import { readFileSync } from "node:fs";
import path from "node:path";
import { audienceOf } from "@/lib/activities";
import { AGE_GROUPS, gradeInText, gradeName, isAgeGroup } from "@/lib/age-groups";

test("the age groups are named as the backend names them", () => {
  const file = path.resolve(import.meta.dirname, "../../../backend/schools/models.py");
  const models = readFileSync(file, "utf8");
  const block = /^AGE_GROUPS = \{\n([\s\S]*?)^\}/m.exec(models)?.[1] ?? "";
  const named = [...block.matchAll(/(\d+): "(.+)",/g)].map(([, number, name]) => [number, name]);
  expect(named).toHaveLength(6);
  expect(AGE_GROUPS).toEqual(Object.fromEntries(named));
});

test("a Grade reads by its number, an age group by its name", () => {
  expect(gradeName(7)).toBe("Khối 7");
  expect(gradeInText(7)).toBe("khối 7");
  expect(gradeName(104)).toBe("Mẫu giáo 3-4 tuổi");
  expect(gradeInText(101)).toBe("nhà trẻ 3-12 tháng");
  expect([12, 101, 106].map(isAgeGroup)).toEqual([false, true, true]);
});

test("whom an activity is for names age groups apart from Grades", () => {
  expect(audienceOf({ grades: [6, 7] })).toBe("Khối 6, 7");
  expect(audienceOf({ grades: [1, 2, 105, 106] })).toBe(
    "Khối 1, 2, Mẫu giáo 4-5 tuổi, Mẫu giáo 5-6 tuổi",
  );
});
