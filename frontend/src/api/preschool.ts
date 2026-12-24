import { queryOptions } from "@tanstack/react-query";
import { api } from "./client";
import type { components } from "./schema";

export type DaySheet = components["schemas"]["DaySheet"];
export type DayStudent = components["schemas"]["DaySheetStudent"];
export type DayMark = components["schemas"]["DayMark"];

/** The attendance of a Preschool class on a day. A class of another Level refuses it, which is an
 * answer here: `preschool` false. A Preschool class without a `sheet` is asked for a day outside
 * its School year. */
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
