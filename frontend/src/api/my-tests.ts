import { queryOptions } from "@tanstack/react-query";
import { type Clock, clockOf, LIMIT, within } from "@/lib/attempts";
import type { ContentDocument } from "@/lib/content";
import { api } from "./client";
import type { Rich } from "./questions";
import type { components } from "./schema";
import { ok } from "./timetable";

/** A student's answer by the question's kind; null: none, or taken back. */
export type Given = components["schemas"]["SaveAnswer"]["answer"];
export type SentAnswer = components["schemas"]["SaveAnswer"];
export type SavedAnswers = components["schemas"]["Saved"];
type Instructed<T> = Omit<T, "instructions"> & { instructions: ContentDocument | null };
export type MyTest = Instructed<components["schemas"]["MyTest"]>;
export type TakeItem = Omit<Rich<components["schemas"]["TakeItem"]>, "solution">;
export type Take = Omit<Instructed<components["schemas"]["Take"]>, "items"> & {
  items: TakeItem[];
  clock: Clock;
};

/** The list and every attempt. The Account is part of each key: another one may have signed in in
 * another tab, and what is cached here is not theirs. */
export const MY_TESTS_KEY = ["my-tests"] as const;

/** The student's online tests. Whether one is open is the server's word: asked again each minute,
 * for one that opens while the list is on the screen. */
export const myTestsQuery = (account: number) =>
  queryOptions({
    queryKey: [...MY_TESTS_KEY, account],
    queryFn: async () =>
      (await within(LIMIT, ok(api.GET("/api/online-tests/my-tests/"), "my tests"))) as MyTest[],
    refetchInterval: 60_000,
  });

/** An attempt. Asked again each minute while it runs: the teacher may close the class early. Not
 * kept once its page is left: the answers in it would be old ones. */
export const attemptQuery = (account: number, id: number) =>
  queryOptions({
    queryKey: [...MY_TESTS_KEY, account, "attempts", id],
    queryFn: async () => {
      const asked = api.GET("/api/online-tests/my-attempts/{id}/", { params: { path: { id } } });
      const take = (await within(LIMIT, ok(asked, "attempt"))) as Omit<Take, "clock">;
      return { ...take, clock: clockOf(take) };
    },
    gcTime: 0,
    refetchInterval: ({ state }) => (state.data?.status === "running" ? 60_000 : false),
  });

type ResultItem = components["schemas"]["MyResultItem"];
export type MyResult = Omit<components["schemas"]["MyResult"], "items"> & {
  items: (Omit<ResultItem, "content" | "options" | "solution"> & {
    content: ContentDocument | null;
    options: TakeItem["options"] | null;
    solution: ContentDocument | null;
  })[];
};

/** The student's result of a test; null: none is released, or no more. Not kept once its page is
 * left, for the teacher may withdraw it. */
export const myResultQuery = (account: number, test: number) =>
  queryOptions({
    queryKey: [...MY_TESTS_KEY, account, "results", test],
    queryFn: async () => {
      const { data, response } = await api.GET("/api/online-tests/my-tests/{id}/result/", {
        params: { path: { id: test } },
      });
      if (response.status === 404) return null;
      if (!data) throw new Error("my result");
      return data as MyResult;
    },
    gcTime: 0,
  });
