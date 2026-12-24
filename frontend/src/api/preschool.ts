import { queryOptions } from "@tanstack/react-query";
import { api } from "./client";
import type { components } from "./schema";
import { ok } from "./timetable";

export type DaySheet = components["schemas"]["DaySheet"];
export type DayStudent = components["schemas"]["DaySheetStudent"];
export type DayMark = components["schemas"]["DayMark"];
export type LogSheet = components["schemas"]["LogSheet"];
export type LogStudent = components["schemas"]["LogSheetStudent"];
export type StaffLog = components["schemas"]["StaffLog"];
export type HealthNote = components["schemas"]["HealthNote"];
export type DayMedicine = components["schemas"]["DayMedicine"];
export type MedicineGiven = components["schemas"]["MedicineGiven"];

/** Only a lost connection (what `fetch` throws) is worth another try. */
const whenDisconnected = (count: number, error: Error) => error instanceof TypeError && count < 2;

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
    retry: whenDisconnected,
  });

/** The daily log of a Preschool class. Asked only once `dayQuery` said that the class is one. */
export const readLog = (schoolClass: number, on: string) =>
  ok(
    api.GET("/api/preschool/classes/{id}/days/{on}/log/", {
      params: { path: { id: schoolClass, on } },
    }),
    "day log",
  );
export const logQuery = (schoolClass: number, on: string) =>
  queryOptions({
    queryKey: ["preschool", "log", schoolClass, on],
    queryFn: () => readLog(schoolClass, on),
    retry: whenDisconnected,
  });

/** The medicine Guardians ask to be given to the class's children on a day. Every read of it is an
 * entry of the audit log: it is not polled. */
export const dayMedicineQuery = (schoolClass: number, on: string) =>
  queryOptions({
    queryKey: ["preschool", "medicine", schoolClass, on],
    queryFn: () =>
      ok(
        api.GET("/api/preschool/classes/{id}/days/{on}/medicine/", {
          params: { path: { id: schoolClass, on } },
        }),
        "day medicine",
      ),
    retry: whenDisconnected,
  });
