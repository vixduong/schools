import { infiniteQueryOptions, queryOptions, useQuery } from "@tanstack/react-query";
import { reach } from "@/lib/capabilities";
import type { ContentDocument } from "@/lib/content";
import { api, type Me } from "./client";
import { myGradebooksQuery } from "./grades";
import type { components, paths } from "./schema";
import { ok, subjectsQuery } from "./timetable";

export type QuestionKind = components["schemas"]["QuestionKindEnum"];
export type Difficulty = components["schemas"]["DifficultyEnum"];
export type QuestionOption = { id: string; content: ContentDocument };
// The schema says "an object" of a document; the server keeps nothing but `ContentDocument`s.
type Rich<T> = Omit<T, "content" | "options" | "solution"> & {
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

type Subject = { id: number; name: string };

/** The subjects the member writes questions for: the ids are the engine's, the names those of the
 * member's teaching. */
export function useAuthoredSubjects(me: Me) {
  const mine = useQuery(myGradebooksQuery);
  const ids = new Set(
    me.capabilities
      .find((c) => c.action === "question.author")
      ?.scopes.flatMap((scope) => scope.subjects ?? []),
  );
  const names = new Map(mine.data?.map((pair) => [pair.subject, pair.subject_name]));
  const subjects = [...names].filter(([id]) => ids.has(id)).map(([id, name]) => ({ id, name }));
  return { subjects, isError: mine.isError };
}

/** The subjects to filter the bank by. shortcut: no endpoint names the subjects of a teacher's
 * group, so another subject of it is listed once a question of the first page is in it; use an
 * endpoint for `question.view` when there is one. */
export function useBankSubjects(me: Me, seen: QuestionItem[]): Subject[] {
  const authored = useAuthoredSubjects(me).subjects;
  const all = useQuery({ ...subjectsQuery, enabled: !!reach(me, "school.configure") }).data ?? [];
  const names = new Map([
    ...all.filter((s) => s.is_active).map((s) => [s.id, s.name] as const),
    ...seen.map((q) => [q.subject, q.subject_name] as const),
    ...authored.map((s) => [s.id, s.name] as const),
  ]);
  return [...names]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name, "vi"));
}
