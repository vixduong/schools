import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import type { ContentDocument } from "@/lib/content";
import { api } from "./client";
import type { components, paths } from "./schema";
import { ok } from "./timetable";

export type LessonItem = components["schemas"]["LessonItem"];
// The schema says "an object" of a document; the server keeps nothing but `ContentDocument`s.
type Written<T> = Omit<T, "content"> & { content: ContentDocument };
export type Lesson = Written<components["schemas"]["Lesson"]>;
export type LessonPublication = components["schemas"]["LessonPublication"];
export type MyLesson = Written<components["schemas"]["MyLesson"]>;
export type LessonFilters = Omit<
  NonNullable<paths["/api/lessons/"]["get"]["parameters"]["query"]>,
  "cursor" | "chapter"
>;

/** Every list and lesson of staff: a write refreshes them all. */
export const LESSONS_KEY = ["lessons"] as const;

/** The lessons the member may read, newest first, 50 a page. */
export const lessonsQuery = (filters: LessonFilters) =>
  infiniteQueryOptions({
    queryKey: [...LESSONS_KEY, "list", filters],
    queryFn: async ({ pageParam }) => {
      const query = { ...filters, cursor: pageParam };
      const page = await ok(api.GET("/api/lessons/", { params: { query } }), "lessons");
      return { next: page.next, results: page.results };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: ({ next }) =>
      (next && new URL(next, location.origin).searchParams.get("cursor")) || undefined,
  });

/** A lesson in the version named, or in its latest. */
export const lessonQuery = (id: number, version?: number) =>
  queryOptions({
    queryKey: [...LESSONS_KEY, id, "version", version ?? "latest"],
    queryFn: async () =>
      (await ok(
        api.GET("/api/lessons/{id}/", { params: { path: { id }, query: { version } } }),
        "lesson",
      )) as Lesson,
  });

/** What each class was given last. */
export const lessonPublicationsQuery = (id: number) =>
  queryOptions({
    queryKey: [...LESSONS_KEY, id, "publications"],
    queryFn: () =>
      ok(
        api.GET("/api/lessons/{id}/publications/", { params: { path: { id } } }),
        "lesson publications",
      ),
  });

/** The lessons the signed-in student's class is given, the latest day first. */
export const myLessonsQuery = queryOptions({
  queryKey: ["my-lessons"],
  queryFn: () => ok(api.GET("/api/my-lessons/"), "my lessons"),
});

/** One of them, or null when the class has it no more. */
export const myLessonQuery = (id: number) =>
  queryOptions({
    queryKey: ["my-lessons", id],
    queryFn: async () => {
      const { data, response } = await api.GET("/api/my-lessons/{id}/", {
        params: { path: { id } },
      });
      if (response.status === 404) return null;
      if (!data) throw new Error("my lesson");
      return data as MyLesson;
    },
  });
