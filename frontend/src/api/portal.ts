import { queryOptions } from "@tanstack/react-query";
import { api } from "./client";
import type { components } from "./schema";
import { whenDisconnected } from "./preschool";
import { ok } from "./timetable";
import { ASK_THE_SCHOOL } from "@/lib/pickup";

export type Child = components["schemas"]["Child"];
export type ChildPeriod = components["schemas"]["ChildPeriod"];
export type ChildGradebook = components["schemas"]["ChildGradebook"];
export type ChildResults = components["schemas"]["ChildResults"];
export type PrimaryChildResults = components["schemas"]["PrimaryChildResults"];
export type ChildTrait = components["schemas"]["ChildTrait"];
export type ChildAverage = components["schemas"]["ChildAverage"];
export type ChildTransferConsent = components["schemas"]["ChildTransferConsent"];
export type ChildReportCard = components["schemas"]["ChildReportCard"];
export type ChildActivity = components["schemas"]["ChildActivity"];
export type ChildDayLog = components["schemas"]["ChildDayLog"];
export type ChildCondition = components["schemas"]["ChildCondition"];
export type ChildMedicine = components["schemas"]["ChildMedicine"];
export type ChannelConsent = components["schemas"]["ChannelConsent"];
export type ChildNote = components["schemas"]["ChildNote"];
export type ChildStage = components["schemas"]["ChildStage"];
export type Collector = components["schemas"]["Collector"];
export type DayPermission = components["schemas"]["DayPermission"];

/** Every portal key starts here, so one invalidation refreshes them all. */
export const PORTAL_KEY = ["portal"] as const;

/** The member's children: their own student record and the students linked to them. */
export const childrenQuery = queryOptions({
  queryKey: [...PORTAL_KEY, "children"],
  queryFn: () => ok(api.GET("/api/portal/children/"), "children"),
});

/** The child's periods on the School's day, with the child's mark per period. */
export const childDayQuery = (id: number) =>
  queryOptions({
    queryKey: [...PORTAL_KEY, "today", id],
    queryFn: () =>
      ok(api.GET("/api/portal/children/{id}/today/", { params: { path: { id } } }), "child day"),
  });

/** The same while it is of `today`: that of an earlier day is null, and read again until it is. */
export const childTodayQuery = (id: number, today: string) =>
  queryOptions({
    ...childDayQuery(id),
    select: (day) => (day.on === today ? day : null),
    refetchInterval: ({ state }) => state.data !== undefined && state.data.on !== today && 30_000,
  });

/** The child's released scores of the term in force, per gradebook. */
export const childScoresQuery = (id: number) =>
  queryOptions({
    queryKey: [...PORTAL_KEY, "scores", id],
    queryFn: () =>
      ok(
        api.GET("/api/portal/children/{id}/scores/", { params: { path: { id } } }),
        "child scores",
      ),
  });

/** The child's results of a term of their latest school year here; without `term`, of the latest
 * locked one, else the current one. */
export const childResultsQuery = (id: number, term?: number) =>
  queryOptions({
    queryKey: [...PORTAL_KEY, "results", id, term],
    queryFn: () =>
      ok(
        api.GET("/api/portal/children/{id}/results/", {
          params: { path: { id }, query: { term } },
        }),
        "child results",
      ),
  });

/** The consents to hand the child's report cards to another School, newest first. */
export const childTransferConsentsQuery = (id: number) =>
  queryOptions({
    queryKey: [...PORTAL_KEY, "transfer-consents", id],
    queryFn: () =>
      ok(
        api.GET("/api/portal/children/{id}/transfer-consents/", { params: { path: { id } } }),
        "child transfer consents",
      ),
  });

/** The child's issued report cards, of every year. */
export const childReportCardsQuery = (id: number) =>
  queryOptions({
    queryKey: [...PORTAL_KEY, "report-cards", id],
    queryFn: () =>
      ok(
        api.GET("/api/portal/children/{id}/report-cards/", { params: { path: { id } } }),
        "child report cards",
      ),
  });

/** The activities the child may join now, and those they asked for. */
export const childActivitiesQuery = (id: number) =>
  queryOptions({
    queryKey: [...PORTAL_KEY, "activities", id],
    queryFn: () =>
      ok(
        api.GET("/api/portal/children/{id}/activities/", { params: { path: { id } } }),
        "child activities",
      ),
  });

/** Whether the member, not a child of theirs, agreed to messages on each paid channel. */
export const channelConsentsQuery = queryOptions({
  queryKey: [...PORTAL_KEY, "channels"],
  queryFn: () => ok(api.GET("/api/portal/channels/"), "channel consents"),
});

/** The child's released results of online tests, the latest first. */
export const childTestResultsQuery = (id: number) =>
  queryOptions({
    queryKey: [...PORTAL_KEY, "test-results", id],
    queryFn: () =>
      ok(
        api.GET("/api/portal/children/{id}/test-results/", { params: { path: { id } } }),
        "child test results",
      ),
  });

/** The days of a month (yyyy-mm) the School wrote something of a Preschool child, latest first. */
export const childMonthQuery = (id: number, month: string) =>
  queryOptions({
    queryKey: [...PORTAL_KEY, "days", id, month],
    queryFn: () =>
      ok(
        api.GET("/api/portal/children/{id}/days/", {
          params: { path: { id }, query: { month } },
        }),
        "child days",
      ),
  });

/** The allergies, conditions, diets and measurements of a Preschool child. */
export const readChildHealth = (id: number) =>
  ok(api.GET("/api/portal/children/{id}/health/", { params: { path: { id } } }), "child health");
export const childHealthQuery = (id: number) =>
  queryOptions({
    queryKey: [...PORTAL_KEY, "health", id],
    queryFn: () => readChildHealth(id),
    retry: whenDisconnected,
  });

/** The medicine asked for a Preschool child, newest first, and each time it was given. */
export const childMedicineQuery = (id: number) =>
  queryOptions({
    queryKey: [...PORTAL_KEY, "medicine", id],
    queryFn: () =>
      ok(
        api.GET("/api/portal/children/{id}/medicine/", { params: { path: { id } } }),
        "child medicine",
      ),
  });

/** Of a request for medicine being sent. */
export const medicineSendKey = (id: number) => [...PORTAL_KEY, "medicine", id, "send"] as const;

/** What the School shows of a child's observations in a School year in the Preschool, by default the
 * latest: the notes marked for the family and the released stages, the latest first. It names those
 * years, none for a child who never was there. */
export const childObservationsQuery = (id: number, year?: number) =>
  queryOptions({
    queryKey: [...PORTAL_KEY, "observations", id, year],
    queryFn: () =>
      ok(
        api.GET("/api/portal/children/{id}/observations/", {
          params: { path: { id }, query: { year } },
        }),
        "child observations",
      ),
    retry: whenDisconnected,
    gcTime: 0, // a stage may be withdrawn before the page is opened again
  });

/** The child's attendance of a School year in the Preschool, by default the latest, latest first. */
export const childAttendanceQuery = (id: number, year?: number) =>
  queryOptions({
    queryKey: [...PORTAL_KEY, "attendance", id, year],
    queryFn: () =>
      ok(
        api.GET("/api/portal/children/{id}/attendance/", {
          params: { path: { id }, query: { year } },
        }),
        "child attendance",
      ),
    retry: whenDisconnected,
  });

/** The School's menu of the week of `week`, for a Preschool child. */
export const childMenuQuery = (id: number, week: string) =>
  queryOptions({
    queryKey: [...PORTAL_KEY, "menu", id, week],
    queryFn: () =>
      ok(
        api.GET("/api/portal/children/{id}/menu/", {
          params: { path: { id }, query: { week } },
        }),
        "child menu",
      ),
    retry: whenDisconnected,
  });

/** Null when the School does not let this Guardian collect the child, which is an answer: it says
 * to ask the School, and what was read before must not stay on show. */
async function orAskTheSchool<T>(request: Promise<{ data?: T; error?: unknown }>, what: string) {
  const { data, error } = await request;
  if (data) return data;
  if ((error as { detail?: string } | undefined)?.detail === ASK_THE_SCHOOL) return null;
  throw new Error(what);
}

/** Every list of who collects a child starts here: a change of one shows in the others. */
export const childPickupKey = (id: number) => [...PORTAL_KEY, "pickup", id] as const;

/** Who may collect a Preschool child beside their Guardians, whoever listed them. */
export const collectorsQuery = (id: number) =>
  queryOptions({
    queryKey: [...childPickupKey(id), "collectors"],
    queryFn: () =>
      orAskTheSchool(
        api.GET("/api/portal/children/{id}/collectors/", { params: { path: { id } } }),
        "collectors",
      ),
    retry: whenDisconnected,
  });

/** Who may collect the child on one day, today or later, without those withdrawn. */
export const dayPermissionsQuery = (id: number) =>
  queryOptions({
    queryKey: [...childPickupKey(id), "permissions"],
    queryFn: () =>
      orAskTheSchool(
        api.GET("/api/portal/children/{id}/day-permissions/", { params: { path: { id } } }),
        "day permissions",
      ),
    retry: whenDisconnected,
  });

/** To whom the child was handed in the last 30 days, latest first, with what was corrected. */
export const handOversQuery = (id: number) =>
  queryOptions({
    queryKey: [...childPickupKey(id), "handovers"],
    queryFn: () =>
      orAskTheSchool(
        api.GET("/api/portal/children/{id}/handovers/", { params: { path: { id } } }),
        "hand-overs",
      ),
    retry: whenDisconnected,
  });
