import { queryOptions } from "@tanstack/react-query";
import { api } from "./client";
import type { components } from "./schema";
import { ok } from "./timetable";

export type DaySheet = components["schemas"]["DaySheet"];
export type DayStudent = components["schemas"]["DaySheetStudent"];
export type DayMark = components["schemas"]["DayMark"];
export type HealthMark = components["schemas"]["HealthMark"];
export type HealthCondition = components["schemas"]["HealthCondition"];
export type HealthRecord = components["schemas"]["HealthRecord"];
export type Growth = components["schemas"]["Growth"];
export type GrowthSheet = components["schemas"]["GrowthSheet"];
export type LogSheet = components["schemas"]["LogSheet"];
export type LogStudent = components["schemas"]["LogSheetStudent"];
export type StaffLog = components["schemas"]["StaffLog"];
export type HealthNote = components["schemas"]["HealthNote"];
export type DayMedicine = components["schemas"]["DayMedicine"];
export type MedicineGiven = components["schemas"]["MedicineGiven"];
export type PickupSheet = components["schemas"]["PickupSheet"];
export type PickupChild = components["schemas"]["PickupChild"];
export type PickupBar = components["schemas"]["PickupBar"];
export type HandOver = components["schemas"]["HandOver"];
export type MenuWeek = components["schemas"]["MenuWeek"];
export type MenuMeal = components["schemas"]["Meal"];

export type StaffMenuWeek = components["schemas"]["StaffMenuWeek"];

/** Only a lost connection (what `fetch` throws) is worth another try. */
export const whenDisconnected = (count: number, error: Error) =>
  error instanceof TypeError && count < 2;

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

/** A child's whole health record. Every read of it is an entry of the audit log that names the child:
 * it is neither polled nor read ahead, nor read again as the page is come back to. */
export const readHealthRecord = (student: number) =>
  ok(
    api.GET("/api/preschool/students/{id}/health/", { params: { path: { id: student } } }),
    "health record",
  );
export const healthRecordQuery = (student: number) =>
  queryOptions({
    queryKey: ["preschool", "health", student],
    queryFn: () => readHealthRecord(student),
    retry: whenDisconnected,
    refetchOnWindowFocus: false,
  });

/** The heights and weights of a class's children on a day. */
export const classGrowthQuery = (schoolClass: number, on: string) =>
  queryOptions({
    queryKey: ["preschool", "growth", schoolClass, on],
    queryFn: () =>
      ok(
        api.GET("/api/preschool/classes/{id}/growth/", {
          params: { path: { id: schoolClass }, query: { on } },
        }),
        "class growth",
      ),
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

/** The children of a class going home on a day and, today, who may collect each. Every read of
 * today's is an entry of the audit log: only an open hand-over reads it again by itself. */
export const pickupQuery = (schoolClass: number, on: string) =>
  queryOptions({
    queryKey: ["preschool", "pickup", schoolClass, on],
    queryFn: () =>
      ok(
        api.GET("/api/preschool/classes/{id}/days/{on}/pickup/", {
          params: { path: { id: schoolClass, on } },
        }),
        "pick-up",
      ),
    retry: whenDisconnected,
  });

/** For the `bodySerializer` of a request with a file: a form of the fields that have something. */
export const asForm = (fields: Record<string, string | File | undefined>) => () => {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) if (value) form.set(name, value);
  return form;
};

/** The School's menu of the week of `week`. */
export const readMenu = (week: string) =>
  ok(api.GET("/api/preschool/menu/", { params: { query: { week } } }), "menu");
export const menuQuery = (week: string) =>
  queryOptions({
    queryKey: ["preschool", "menu", week],
    queryFn: () => readMenu(week),
    retry: whenDisconnected,
  });
