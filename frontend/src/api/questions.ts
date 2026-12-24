import { infiniteQueryOptions, queryOptions, useQuery } from "@tanstack/react-query";
import type { ContentDocument } from "@/lib/content";
import { api } from "./client";
import type { components, paths } from "./schema";
import { ok } from "./timetable";

export type QuestionKind = components["schemas"]["QuestionKindEnum"];
export type Difficulty = components["schemas"]["DifficultyEnum"];
export type QuestionOption = { id: string; content: ContentDocument };
// The schema says "an object" of a document; the server keeps nothing but `ContentDocument`s.
export type Rich<T> = Omit<T, "content" | "options" | "solution"> & {
  content: ContentDocument;
  options: QuestionOption[];
};
export type QuestionItem = Rich<components["schemas"]["QuestionItem"]>;
export type Question = Rich<components["schemas"]["Question"]> & {
  solution: ContentDocument | null;
};
export type QuestionFilters = Omit<
  NonNullable<paths["/api/online-tests/questions/"]["get"]["parameters"]["query"]>,
  "cursor" | "q"
>;

/** Every list and question of the bank: a write refreshes them all. */
export const QUESTIONS_KEY = ["questions"] as const;
/** A question being saved, for who must wait for it. */
export const QUESTION_SAVE_KEY = [...QUESTIONS_KEY, "save"] as const;

/** The questions the member may read, newest first, 50 a page. */
export const questionsQuery = (filters: QuestionFilters) =>
  infiniteQueryOptions({
    queryKey: [...QUESTIONS_KEY, "list", filters],
    queryFn: async ({ pageParam }) => {
      const query = { ...filters, cursor: pageParam };
      const page = await ok(
        api.GET("/api/online-tests/questions/", { params: { query } }),
        "questions",
      );
      return { next: page.next, results: page.results as QuestionItem[] };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: ({ next }) =>
      (next && new URL(next, location.origin).searchParams.get("cursor")) || undefined,
  });

export const questionQuery = (id: number) =>
  queryOptions({
    queryKey: [...QUESTIONS_KEY, id],
    queryFn: async () =>
      (await ok(
        api.GET("/api/online-tests/questions/{id}/", { params: { path: { id } } }),
        "question",
      )) as Question,
  });

/** The chapters named in the bank, to suggest and to filter by. */
export const chaptersQuery = (query: { subject?: number; grade?: number }) =>
  queryOptions({
    queryKey: [...QUESTIONS_KEY, "chapters", query],
    queryFn: async () =>
      (await ok(api.GET("/api/online-tests/chapters/", { params: { query } }), "chapters"))
        .chapters,
  });

/** The subjects whose questions the member may read, by name. */
export const bankSubjectsQuery = queryOptions({
  queryKey: [...QUESTIONS_KEY, "subjects"],
  queryFn: () => ok(api.GET("/api/online-tests/subjects/"), "subjects"),
});

/** Those the member writes questions and online tests for. */
export function useAuthoredSubjects() {
  const all = useQuery(bankSubjectsQuery);
  return { subjects: (all.data ?? []).filter((s) => s.can_author), isError: all.isError };
}
