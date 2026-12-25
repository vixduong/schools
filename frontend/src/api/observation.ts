import { queryOptions } from "@tanstack/react-query";
import { api } from "./client";
import { whenDisconnected } from "./preschool";
import type { components } from "./schema";
import { ok } from "./timetable";

export type Domain = components["schemas"]["ObservationDomainEnum"];
export type Observation = components["schemas"]["Observation"];
export type Stage = components["schemas"]["Stage"];
export type StageSheet = components["schemas"]["StageSheet"];
export type StageChild = components["schemas"]["StageChild"];
export type StageMark = components["schemas"]["StageMarkEnum"];

/** Every list of notes starts here: one saved shows in the class's day and beside a stage. */
export const NOTES_KEY = ["preschool", "observations"] as const;

/** What was noted in a Preschool class on a day. */
export const dayNotesQuery = (schoolClass: number, on: string) =>
  queryOptions({
    queryKey: [...NOTES_KEY, "class", schoolClass, on],
    queryFn: () =>
      ok(
        api.GET("/api/preschool/classes/{id}/observations/", {
          params: { path: { id: schoolClass }, query: { from: on, to: on } },
        }),
        "class observations",
      ),
    retry: whenDisconnected,
  });

/** The notes of one child in a period. */
export const readChildNotes = (child: number, from: string, to: string) =>
  ok(
    api.GET("/api/preschool/students/{id}/observations/", {
      params: { path: { id: child }, query: { from, to } },
    }),
    "child observations",
  );

export const childNotesQuery = (child: number, from: string, to: string) =>
  queryOptions({
    queryKey: [...NOTES_KEY, "child", child, from, to],
    queryFn: () => readChildNotes(child, from, to),
    retry: whenDisconnected,
  });

/** The stages of a Preschool class, the latest first. */
export const stagesQuery = (schoolClass: number) =>
  queryOptions({
    queryKey: ["preschool", "stages", "class", schoolClass],
    queryFn: () =>
      ok(
        api.GET("/api/preschool/classes/{id}/stages/", { params: { path: { id: schoolClass } } }),
        "stages",
      ),
    retry: whenDisconnected,
  });

/** A stage with its children, and what is written of each. */
export const readStage = (id: number) =>
  ok(
    api.GET("/api/preschool/stages/{id}/assessments/", { params: { path: { id } } }),
    "stage sheet",
  );
export const stageQuery = (id: number) =>
  queryOptions({
    queryKey: ["preschool", "stages", "sheet", id],
    queryFn: () => readStage(id),
    retry: whenDisconnected,
  });

/** Whether the School's stage assessments have marks. */
export const preschoolSettingQuery = queryOptions({
  queryKey: ["preschool", "settings"],
  queryFn: () => ok(api.GET("/api/preschool/settings/"), "preschool settings"),
  retry: whenDisconnected,
});
