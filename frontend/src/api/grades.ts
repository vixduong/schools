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

export type ConductSheet = components["schemas"]["ConductSheet"];
export type ConductStudent = components["schemas"]["ConductStudent"];
export type ConductLevel = components["schemas"]["ConductLevelEnum"];
export type ConductRatingInput = components["schemas"]["ConductRatingInput"];
export type ConductRowError = components["schemas"]["ConductError"];

export const GRADEBOOK_KEY = ["gradebook"] as const;

/** A class's conduct sheet for a term. Under `GRADEBOOK_KEY`: a lock turns it read only, and a
 * save moves the lock list's `unrated`. */
export const conductQuery = (schoolClass: number, term: number) =>
  queryOptions({
    queryKey: [...GRADEBOOK_KEY, "conduct", schoolClass, term],
    queryFn: () =>
      ok(
        api.GET("/api/setup/conduct/", {
          params: { query: { term, school_class: schoolClass } },
        }),
        "conduct",
      ),
  });

/** The class's name, the terms of its year, and the one to open on. The board reads the setup
 * lists (`setup`); a teacher may not (`school.configure`), so theirs come from the class's
 * gradebooks and hold only the terms with one opened (docs/slices/1b-slice-3.md, as built). */
export const conductTermsQuery = (schoolClass: number, setup: boolean) =>
  queryOptions({
    queryKey: [...GRADEBOOK_KEY, "conduct-terms", schoolClass, setup],
    queryFn: async () => {
      if (!setup) {
        const books = await ok(
          api.GET("/api/setup/gradebooks/", { params: { query: { school_class: schoolClass } } }),
          "gradebooks",
        );
        const names = new Map(books.map((b) => [b.term, b.term_name]));
        const terms = [...names].map(([id, name]) => ({ id, name })).sort((a, b) => a.id - b.id);
        return { className: books[0]?.class_name, terms, current: terms.at(-1)?.id };
      }
      const [classes, all] = await Promise.all([
        ok(api.GET("/api/setup/classes/"), "classes"),
        ok(api.GET("/api/setup/terms/"), "terms"),
      ]);
      const klass = classes.find((c) => c.id === schoolClass);
      if (!klass) throw new Error("class");
      const today = new Date().toLocaleDateString("sv");
      const terms = all.filter((t) => t.school_year === klass.school_year);
      const started = terms.filter((t) => t.starts_on <= today);
      return { className: klass.name, terms, current: (started.at(-1) ?? terms[0])?.id };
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

/** Every secondary class of the term's year. Under `GRADEBOOK_KEY`: a gradebook step moves a
 * class's count, and a lock moves what its gradebooks offer. */
export const semesterLocksQuery = (term: number) =>
  queryOptions({
    queryKey: [...GRADEBOOK_KEY, "semester-locks", term],
    queryFn: () =>
      ok(api.GET("/api/setup/semester-locks/", { params: { query: { term } } }), "semester locks"),
  });
