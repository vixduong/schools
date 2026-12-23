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

export const classResultsQuery = (schoolClass: number, term: number) =>
  queryOptions({
    queryKey: [...GRADEBOOK_KEY, "class-results", schoolClass, term],
    queryFn: () =>
      ok(
        api.GET("/api/setup/class-results/", {
          params: { query: { term, school_class: schoolClass } },
        }),
        "class results",
      ),
  });
