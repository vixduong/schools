/** The age groups of a Preschool Level, by the number of their Grade, which never reaches a screen:
 * the twin of `AGE_GROUPS` in backend/schools/models.py (a test compares them). */
export const AGE_GROUPS: Record<number, string> = {
  101: "Nhà trẻ 3-12 tháng",
  102: "Nhà trẻ 12-24 tháng",
  103: "Nhà trẻ 24-36 tháng",
  104: "Mẫu giáo 3-4 tuổi",
  105: "Mẫu giáo 4-5 tuổi",
  106: "Mẫu giáo 5-6 tuổi",
};

export const isAgeGroup = (grade: number) => grade in AGE_GROUPS;

/** "Khối 7", "Khối 6, 7", or an age group by its name. */
export function gradeName(...numbers: number[]): string {
  const grades = numbers.filter((n) => !isAgeGroup(n));
  const groups = numbers.filter(isAgeGroup).map((n) => AGE_GROUPS[n]);
  return [...(grades.length ? [`Khối ${grades.join(", ")}`] : []), ...groups].join(", ");
}

/** The same inside a sentence: "khối 7". */
export function gradeInText(number: number): string {
  const name = gradeName(number);
  return name.charAt(0).toLowerCase() + name.slice(1);
}
