import { infiniteQueryOptions, queryOptions, useQuery } from "@tanstack/react-query";
import type { ContentDocument } from "@/lib/content";
import { api } from "./client";
import { myGradebooksQuery } from "./grades";
import type { Rich } from "./questions";
import type { components } from "./schema";
import { ok } from "./timetable";

export type TestStatus = components["schemas"]["OnlineTestStatusEnum"];
export type TestKind = components["schemas"]["OnlineTestKindEnum"];
export type StudentAttempts = components["schemas"]["StudentAttempts"];
export type OnlineTest = components["schemas"]["OnlineTest"];
export type ChosenQuestion = Rich<components["schemas"]["ChosenQuestion"]> & {
  solution: ContentDocument | null;
};
export type OnlineTestDetail = Omit<
  components["schemas"]["OnlineTestDetail"],
  "items" | "instructions"
> & { items: ChosenQuestion[]; instructions: ContentDocument | null };

/** Every list and test: a write refreshes them all. */
export const TESTS_KEY = ["tests"] as const;

/** The tests the member may read, newest first, 50 a page. */
export const testsQuery = (status?: TestStatus) =>
  infiniteQueryOptions({
    queryKey: [...TESTS_KEY, "list", status ?? "all"],
    queryFn: async ({ pageParam }) => {
      const query = { status, cursor: pageParam };
      const page = await ok(api.GET("/api/online-tests/tests/", { params: { query } }), "tests");
      return { next: page.next, results: page.results };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: ({ next }) =>
      (next && new URL(next, location.origin).searchParams.get("cursor")) || undefined,
  });

/** A published test is read again each minute: windows open and close, students sit it. */
const EACH_MINUTE = 60_000;

export const testQuery = (id: number) =>
  queryOptions({
    queryKey: [...TESTS_KEY, id],
    queryFn: async () =>
      (await ok(
        api.GET("/api/online-tests/tests/{id}/", { params: { path: { id } } }),
        "test",
      )) as OnlineTestDetail,
    refetchInterval: ({ state }) => (state.data?.status === "published" ? EACH_MINUTE : false),
  });

/** Per class, how far each student is with it. */
export const testAttemptsQuery = (id: number) =>
  queryOptions({
    queryKey: [...TESTS_KEY, id, "attempts"],
    queryFn: () =>
      ok(
        api.GET("/api/online-tests/tests/{id}/attempts/", { params: { path: { id } } }),
        "test attempts",
      ),
    refetchInterval: EACH_MINUTE,
  });

/** The periodic tests that wait for this member, oldest first. */
export const testsToApproveQuery = queryOptions({
  queryKey: [...TESTS_KEY, "to-approve"],
  queryFn: () => ok(api.GET("/api/online-tests/tests/to-approve/"), "tests to approve"),
});

/** This year's terms and classes of a subject, as the member teaches it: a subject teacher may not
 * read the setup lists. A class's Grade is not in it; the server refuses a wrong one. */
export function useTeaching(subject: number) {
  const mine = useQuery(myGradebooksQuery);
  const pairs = (mine.data ?? []).filter((pair) => pair.subject === subject);
  const terms = new Map(pairs.flatMap((p) => p.terms.map((t) => [t.term, t.term_name])));
  const named = (p: (typeof pairs)[number]) => ({ id: p.school_class, name: p.class_name });
  const classesOf = (term: number) =>
    pairs.filter((p) => p.terms.some((t) => t.term === term)).map(named);
  return {
    terms: [...terms],
    classes: pairs.map(named),
    classesOf,
    isPending: mine.isPending,
    isError: mine.isError,
  };
}
