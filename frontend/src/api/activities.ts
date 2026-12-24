import { queryOptions } from "@tanstack/react-query";
import { api } from "./client";
import type { components } from "./schema";
import { ok } from "./timetable";

export type Activity = components["schemas"]["Activity"];
export type Registration = components["schemas"]["Registration"];
export type Session = components["schemas"]["Session"];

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

/** Whom an activity may be put in charge of; refused to who makes none. */
export const leadsQuery = queryOptions({
  queryKey: ["activity-leads"],
  queryFn: () => ok(api.GET("/api/setup/activities/leads/"), "leads"),
});
