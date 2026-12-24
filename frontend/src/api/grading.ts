import { queryOptions } from "@tanstack/react-query";
import type { ContentDocument } from "@/lib/content";
import { FormFailure } from "@/lib/messages";
import { api } from "./client";
import { TESTS_KEY } from "./online-tests";
import type { Rich } from "./questions";
import type { components } from "./schema";
import { ok } from "./timetable";

type Keyed<T> = Rich<T> & { solution: ContentDocument | null };
export type Given = components["schemas"]["PaperItem"]["given"];
export type ClassAttempts = components["schemas"]["ClassAttempts"];
export type ItemMark = components["schemas"]["ItemMark"];
export type PaperItem = Keyed<components["schemas"]["PaperItem"]>;
export type Paper = Omit<components["schemas"]["Paper"], "items"> & { items: PaperItem[] };
export type MarkingAnswer = components["schemas"]["MarkingAnswer"];
export type Marking = { item: Keyed<components["schemas"]["KeyedItem"]>; answers: MarkingAnswer[] };
export type PushPreview = components["schemas"]["PushPreview"];
export type PushLine = components["schemas"]["PushLine"];

const getPaper = (test: number, attempt: number) =>
  api.GET("/api/online-tests/tests/{id}/attempts/{attempt}/", {
    params: { path: { id: test, attempt } },
  });

/** A finished attempt beside its key, with its marks. */
export const paperQuery = (test: number, attempt: number) =>
  queryOptions({
    queryKey: [...TESTS_KEY, test, "papers", attempt],
    queryFn: async () => {
      const { data, response } = await getPaper(test, attempt);
      if (response.status === 403)
        throw new FormFailure("Bài này làm ở lớp khác, bạn không chấm lớp đó.", {});
      if (!data) throw new Error("paper");
      return data as Paper;
    },
    retry: (failures, error) => !(error instanceof FormFailure) && failures < 3,
  });

/** The questions of a test in their order, as papers hold them: a mark names a question by its id
 * in the test, which only a paper gives. One of `attempts` may have been sat in a class the member
 * does not mark: the next is asked. */
export const testItemsQuery = (test: number, attempts: number[]) =>
  queryOptions({
    queryKey: [...TESTS_KEY, test, "items", attempts],
    queryFn: async () => {
      for (const attempt of attempts) {
        const { data } = await getPaper(test, attempt);
        if (data) return data.items.map(({ id, kind }) => ({ id, kind }));
      }
      throw new Error("items");
    },
  });

/** Every reading of a question across a class. */
export const markingKey = (test: number) => [...TESTS_KEY, test, "marking"] as const;

/** A written question across a class; with the names hidden the reply has none. */
export const markingQuery = (
  test: number,
  query: { item: number; school_class: number; hide_names: boolean },
) =>
  queryOptions({
    queryKey: [...markingKey(test), query],
    queryFn: async () =>
      (await ok(
        api.GET("/api/online-tests/tests/{id}/marking/", {
          params: { path: { id: test }, query },
        }),
        "marking",
      )) as Marking,
  });

/** What a push would do to each student's cell, read each time it is asked for: what it says is
 * what the push is sent with. */
export const pushQuery = (test: number, schoolClass: number, column: number) =>
  queryOptions({
    queryKey: [...TESTS_KEY, test, "push", schoolClass, column],
    queryFn: () =>
      ok(
        api.GET("/api/online-tests/tests/{id}/classes/{school_class}/push/", {
          params: { path: { id: test, school_class: schoolClass }, query: { column } },
        }),
        "push preview",
      ),
    gcTime: 0,
  });
