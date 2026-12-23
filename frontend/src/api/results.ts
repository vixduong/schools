import { queryOptions } from "@tanstack/react-query";
import { api } from "./client";
import { GRADEBOOK_KEY } from "./grades";
import type { components } from "./schema";
import { ok } from "./timetable";

export type ClassResults = components["schemas"]["ClassResults"];
export type StudentResults = components["schemas"]["StudentResults"];
export type LearningRating = components["schemas"]["LearningRating"];
export type YearResult = components["schemas"]["YearResult"];
export type ResultCause = components["schemas"]["ResultCause"];
export type ResultScheme = components["schemas"]["ResultScheme"];
export type InternalRating = components["schemas"]["InternalRating"];
export type RatingScheme = components["schemas"]["RatingScheme"];
export type RatingLevel = components["schemas"]["RatingLevel"];

export const ratingSchemesQuery = queryOptions({
  queryKey: ["setup", "rating-schemes"],
  queryFn: () => ok(api.GET("/api/setup/rating-schemes/"), "rating schemes"),
});

/** Of a secondary class: a Primary one, which answers with its own `form`, has no screen yet. */
export const classResultsQuery = (schoolClass: number, term: number) =>
  queryOptions({
    queryKey: [...GRADEBOOK_KEY, "class-results", schoolClass, term],
    queryFn: async () => {
      const results = await ok(
        api.GET("/api/setup/class-results/", {
          params: { query: { term, school_class: schoolClass } },
        }),
        "class results",
      );
      if ("form" in results) throw new Error("class results of a Primary class");
      return results;
    },
  });
