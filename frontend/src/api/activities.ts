import { queryOptions } from "@tanstack/react-query";
import { api } from "./client";
import { conductQuery, termsQuery } from "./grades";
import type { components } from "./schema";
import { classesQuery, ok } from "./timetable";

export type Activity = components["schemas"]["Activity"];
export type Registration = components["schemas"]["Registration"];
export type Session = components["schemas"]["Session"];
export type ActivityPoints = components["schemas"]["ActivityPoints"];
export type StudentPoints = components["schemas"]["StudentPoints"];
export type SessionSheet = components["schemas"]["SessionSheet"];
export type SessionStudent = components["schemas"]["SessionStudent"];
export type SessionMark = components["schemas"]["ActivityMarkStatusEnum"];

/** Only a lost connection (what `fetch` throws) is worth another try. */
const retryLost = (count: number, error: Error) => error instanceof TypeError && count < 2;

/** Every staff activity key starts here, so one invalidation refreshes them all. */
export const ACTIVITIES_KEY = ["activities"] as const;

/** The activities the member runs, is in charge of or has students in, the latest first. */
export const activitiesQuery = queryOptions({
  queryKey: [...ACTIVITIES_KEY, "list"],
  queryFn: () => ok(api.GET("/api/setup/activities/"), "activities"),
});

export const activityQuery = (id: number) =>
  queryOptions({
    queryKey: [...ACTIVITIES_KEY, "one", id],
    queryFn: () =>
      ok(api.GET("/api/setup/activities/{id}/", { params: { path: { id } } }), "activity"),
  });

/** Who asked to take part, first asked first. */
export const registrationsQuery = (id: number) =>
  queryOptions({
    queryKey: [...ACTIVITIES_KEY, "registrations", id],
    queryFn: () =>
      ok(
        api.GET("/api/setup/activities/{id}/registrations/", { params: { path: { id } } }),
        "registrations",
      ),
  });

/** The attendance of one session: those who had a place in it, each with their mark. */
export const sessionQuery = (activity: number, session: number) =>
  queryOptions({
    queryKey: [...ACTIVITIES_KEY, "session", activity, session],
    queryFn: () =>
      ok(
        api.GET("/api/setup/activities/{id}/sessions/{session}/marks/", {
          params: { path: { id: activity, session } },
        }),
        "session attendance",
      ),
    retry: retryLost,
  });

/** What the students a class rates for a term did in the activities that end in it. */
export const classPointsQuery = (schoolClass: number, term: number) =>
  queryOptions({
    queryKey: [...ACTIVITIES_KEY, "points", schoolClass, term],
    queryFn: () =>
      ok(
        api.GET("/api/setup/activities/points/", {
          params: { query: { school_class: schoolClass, term } },
        }),
        "activity points",
      ),
    retry: retryLost,
  });

/** What one participant has of an activity now; null without a session they were present at. The
 * API gives points by class and term alone, so it is looked for in the terms of the year:
 * `readsSetup` for the principal board, who may list classes and terms; a homeroom teacher has the
 * terms of the own class with its conduct sheet. */
export const participantPointsQuery = (
  { id, school_class, school_year }: Activity,
  { student, class_name }: Registration,
  readsSetup: boolean,
) =>
  queryOptions({
    queryKey: [...ACTIVITIES_KEY, "participant-points", id, student],
    queryFn: async ({ client }): Promise<ActivityPoints | null> => {
      const schoolClass =
        school_class ??
        (await client.fetchQuery(classesQuery)).find(
          (c) => c.school_year === school_year && c.name === class_name,
        )?.id;
      if (!schoolClass) throw new Error("class of the participant");
      const terms = readsSetup
        ? (await client.fetchQuery(termsQuery)).filter((t) => t.school_year === school_year)
        : (await client.fetchQuery(conductQuery(schoolClass))).terms;
      const points = await Promise.all(
        terms.map((term) => client.fetchQuery(classPointsQuery(schoolClass, term.id))),
      );
      const activities = points
        .flatMap((p) => p.students)
        .filter((s) => s.id === student)
        .flatMap((s) => s.activities);
      return activities.find((a) => a.id === id) ?? null;
    },
    retry: retryLost,
    gcTime: 0, // each dialog starts from what the server says now
  });

/** Whom an activity may be put in charge of; refused to who makes none. */
export const leadsQuery = queryOptions({
  queryKey: ["activity-leads"],
  queryFn: () => ok(api.GET("/api/setup/activities/leads/"), "leads"),
});
