import { queryOptions } from "@tanstack/react-query";
import { api } from "./client";
import type { components } from "./schema";
import { ok } from "./timetable";

export type Activity = components["schemas"]["Activity"];
export type Registration = components["schemas"]["Registration"];
export type Session = components["schemas"]["Session"];
export type ActivityPoints = components["schemas"]["ActivityPoints"];
export type ParticipantPoints = components["schemas"]["ParticipantPoints"];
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

/** What one participant has of an activity now, for whoever may adjust it. */
export const participantPointsQuery = (activity: number, registration: number) =>
  queryOptions({
    queryKey: [...ACTIVITIES_KEY, "participant-points", activity, registration],
    queryFn: () =>
      ok(
        api.GET("/api/setup/activities/{id}/registrations/{registration}/points/", {
          params: { path: { id: activity, registration } },
        }),
        "participant points",
      ),
    retry: retryLost,
    gcTime: 0, // each dialog starts from what the server says now
  });

/** Whom an activity may be put in charge of; refused to who makes none. */
export const leadsQuery = queryOptions({
  queryKey: ["activity-leads"],
  queryFn: () => ok(api.GET("/api/setup/activities/leads/"), "leads"),
});
