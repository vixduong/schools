import { queryOptions, useQueries, useQuery } from "@tanstack/react-query";
import { reach } from "@/lib/capabilities";
import { schoolClock } from "@/lib/timetable";
import { api, type Me } from "./client";
import { myGradebooksQuery } from "./grades";
import type { components } from "./schema";

export type DaySheet = components["schemas"]["DaySheet"];
export type DayStudent = components["schemas"]["DaySheetStudent"];
export type DayMark = components["schemas"]["DayMark"];

/** The attendance of a Preschool class on a day. No list a teacher may read tells a Preschool class
 * from the others, so the refusal is an answer here: `preschool` false. A Preschool class without
 * a `sheet` is asked for a day outside its School year. */
export const dayQuery = (schoolClass: number, on: string) =>
  queryOptions({
    queryKey: ["preschool", "day", schoolClass, on],
    queryFn: async (): Promise<{ preschool: boolean; sheet: DaySheet | null }> => {
      const { data, error } = await api.GET("/api/preschool/classes/{id}/days/{on}/attendance/", {
        params: { path: { id: schoolClass, on } },
      });
      if (data) return { preschool: true, sheet: data };
      if (error?.school_class?.includes("not_preschool")) return { preschool: false, sheet: null };
      if (error?.on?.includes("outside_school_year")) return { preschool: true, sheet: null };
      throw new Error("day attendance");
    },
    // Only a lost connection (what `fetch` throws) is worth another try.
    retry: (count, error) => error instanceof TypeError && count < 2,
  });

/** Whether the member teaches in Preschool classes alone, and so has no gradebook and no periods.
 * Undefined until it is known; a read that fails says no: nothing is taken from another teacher. */
export function usePreschoolOnly(me: Me | undefined): boolean | undefined {
  const roles = me?.role_assignments ?? [];
  const led = roles.filter((r) => r.role === "homeroom_teacher");
  const teaches = led.length < roles.length;
  const teacher =
    !!me &&
    roles.length > 0 &&
    // The question bank is of secondary classes: who has it teaches one, and is not asked about.
    !reach(me, "question.view") &&
    roles.every((r) => r.role === "homeroom_teacher" || r.role === "subject_teacher");
  const { day } = schoolClock(new Date());
  const classes = teacher ? [...new Set(led.flatMap((r) => r.school_class ?? []))] : [];
  // A class keeps its Level: once read, it is not asked again.
  const days = useQueries({
    queries: classes.map((id) => ({ ...dayQuery(id, day), staleTime: Number.POSITIVE_INFINITY })),
  });
  const allPreschool = days.every((d) => d.data?.preschool);
  // The list leaves Preschool classes out.
  const books = useQuery({ ...myGradebooksQuery, enabled: teacher && teaches && allPreschool });
  if (!teacher || days.some((d) => (d.data ? !d.data.preschool : d.isError))) return false;
  if (!allPreschool) return undefined;
  if (!teaches) return true;
  return books.data ? books.data.length === 0 : books.isError ? false : undefined;
}
