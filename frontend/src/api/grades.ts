import { queryOptions } from "@tanstack/react-query";
import { api } from "./client";
import type { components } from "./schema";
import { ok } from "./timetable";

export type GradebookDetail = components["schemas"]["GradebookDetail"];
export type GradebookColumn = components["schemas"]["Column"];
export type GradebookRow = components["schemas"]["Row"];
export type GradebookCell = components["schemas"]["Cell"];
export type CellInput = components["schemas"]["CellInput"];
export type CellError = components["schemas"]["CellError"];
export type CurrentEntry = components["schemas"]["CurrentEntry"];
export type MyPair = components["schemas"]["MyPair"];
export type HistoryEntry = components["schemas"]["HistoryEntry"];
export type SubjectLoad = components["schemas"]["SubjectLoad"];
export type Term = components["schemas"]["Term"];
export type Grade = components["schemas"]["Grade"];
export type GradebookStep = components["schemas"]["Step"];
export type StepAction = components["schemas"]["GradebookStepActionEnum"];
export type EmptyCell = components["schemas"]["EmptyCell"];
export type ReviewItem = components["schemas"]["ReviewItem"];
export type SemesterLock = components["schemas"]["SemesterLock"];
export type SemesterSubject = components["schemas"]["SemesterSubject"];
export type SemesterAction = components["schemas"]["SemesterLockActionEnum"];

export type CommentRowError = components["schemas"]["CommentError"];
export type ConductSheet = components["schemas"]["ConductSheet"];
export type ConductStudent = components["schemas"]["ConductStudent"];
export type ConductLevel = components["schemas"]["ConductLevelEnum"];
export type ConductRatingInput = components["schemas"]["ConductRatingInput"];
export type ConductRowError = components["schemas"]["ConductError"];

export type TraitSheet = components["schemas"]["TraitSheet"];
export type TraitStudent = components["schemas"]["TraitStudent"];
export type TraitRatingInput = components["schemas"]["TraitRatingInput"];
export type TraitRowError = components["schemas"]["TraitError"];
export type Checkpoint = TraitSheet["checkpoint"];

export const GRADEBOOK_KEY = ["gradebook"] as const;

/** A class's conduct sheet for a term; without one, of the term the server picks, which a refetch
 * then keeps: a newer term must not swap the sheet under what is typed. Under `GRADEBOOK_KEY`: a
 * lock turns it read only, and a save moves the lock list's `unrated`. */
export const conductQuery = (schoolClass: number, term?: number) =>
  queryOptions({
    queryKey: [...GRADEBOOK_KEY, "conduct", schoolClass, term ?? "current"],
    queryFn: ({ client, queryKey }): Promise<ConductSheet> => {
      const kept = term ?? client.getQueryData<ConductSheet>(queryKey)?.term ?? undefined;
      return ok(
        api.GET("/api/setup/conduct/", {
          params: { query: { term: kept, school_class: schoolClass } },
        }),
        "conduct",
      );
    },
  });

/** A Primary class's qualities and competencies at a checkpoint of a term, as `conductQuery`. */
export const traitQuery = (schoolClass: number, checkpoint: Checkpoint, term?: number) =>
  queryOptions({
    queryKey: [...GRADEBOOK_KEY, "traits", schoolClass, checkpoint, term ?? "current"],
    queryFn: ({ client, queryKey }): Promise<TraitSheet> => {
      const kept = term ?? client.getQueryData<TraitSheet>(queryKey)?.term ?? undefined;
      return ok(
        api.GET("/api/setup/traits/", {
          params: { query: { term: kept, school_class: schoolClass, checkpoint } },
        }),
        "traits",
      );
    },
  });

/** The signed-in teacher's teaching pairs this year, each with its terms' gradebooks. */
export const myGradebooksQuery = queryOptions({
  queryKey: [...GRADEBOOK_KEY, "mine"],
  queryFn: () => ok(api.GET("/api/setup/gradebooks/mine/"), "my gradebooks"),
});

/** The submitted gradebooks this member may review, newest submit first. */
export const gradebooksToReviewQuery = queryOptions({
  queryKey: [...GRADEBOOK_KEY, "to-review"],
  queryFn: () =>
    ok(api.GET("/api/setup/gradebooks/", { params: { query: { to_review: 1 } } }), "to review"),
});

export const gradebookQuery = (id: number) =>
  queryOptions({
    queryKey: [...GRADEBOOK_KEY, id],
    queryFn: () =>
      ok(api.GET("/api/setup/gradebooks/{id}/", { params: { path: { id } } }), "gradebook"),
  });

/** Every entry of a cell, oldest first. */
export const cellHistoryQuery = (id: number, column: number, student: number) =>
  queryOptions({
    queryKey: [...GRADEBOOK_KEY, id, "history", column, student],
    queryFn: () =>
      ok(
        api.GET("/api/setup/gradebooks/{id}/history/", {
          params: { path: { id }, query: { column, student } },
        }),
        "cell history",
      ),
  });

export const termsQuery = queryOptions({
  queryKey: ["setup", "terms"],
  queryFn: () => ok(api.GET("/api/setup/terms/"), "terms"),
});

export const gradesQuery = queryOptions({
  queryKey: ["setup", "grades"],
  queryFn: () => ok(api.GET("/api/setup/grades/"), "grades"),
});

export const subjectLoadsQuery = (schoolYear: number) =>
  queryOptions({
    queryKey: ["setup", "subject-loads", schoolYear],
    queryFn: () =>
      ok(
        api.GET("/api/setup/subject-loads/", { params: { query: { school_year: schoolYear } } }),
        "subject loads",
      ),
  });

/** Every class of the term's year that has gradebooks: secondary, and Primary once a Primary
 * profile is in force. Under `GRADEBOOK_KEY`: a gradebook step moves a
 * class's count, and a lock moves what its gradebooks offer. */
export const semesterLocksQuery = (term: number) =>
  queryOptions({
    queryKey: [...GRADEBOOK_KEY, "semester-locks", term],
    queryFn: () =>
      ok(api.GET("/api/setup/semester-locks/", { params: { query: { term } } }), "semester locks"),
  });
