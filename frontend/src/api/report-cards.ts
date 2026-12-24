import { queryOptions } from "@tanstack/react-query";
import { api } from "./client";
import type { components } from "./schema";
import { ok } from "./timetable";

export type ClassCards = components["schemas"]["ClassCards"];
export type ReportCard = components["schemas"]["Card"];
export type CardStatus = components["schemas"]["ReportCardStatusEnum"];
export type CardDetail = components["schemas"]["CardDetail"];
export type BuildCounts = components["schemas"]["BuildCounts"];
export type FileKind = "pdf" | "xml";
export type CardEventKind = components["schemas"]["CardEventKindEnum"];
export type FrozenAverage = components["schemas"]["FrozenAverage"];
export type Snapshot = components["schemas"]["Snapshot"];
export type PrimarySnapshot = components["schemas"]["PrimarySnapshot"];
export type FrozenPrimarySubject = components["schemas"]["FrozenPrimarySubject"];
export type NotMade = components["schemas"]["NotMade"] | components["schemas"]["PrimaryNotMade"];
export type StudentName = components["schemas"]["StudentName"];
export type SignatureStep = components["schemas"]["SignatureStepEnum"];
export type ToSign = components["schemas"]["ToSign"];
export type SignerCredential = components["schemas"]["SignerCredential"];
export type SigningStatus = components["schemas"]["SigningRequestStatusEnum"];
export type TransferConsent = components["schemas"]["TransferConsent"];
export type TransferPackage = components["schemas"]["TransferPackage"];

export const classCardsQuery = (schoolClass: number) =>
  queryOptions({
    queryKey: ["report-cards", "class", schoolClass],
    queryFn: () =>
      ok(
        api.GET("/api/setup/report-cards/", { params: { query: { school_class: schoolClass } } }),
        "report cards",
      ),
  });

/** One card. Every read is an entry of its log (Circular 70/2026), so it is asked for when a person
 * opens it and never again behind their back. */
export const reportCardQuery = (id: number) =>
  queryOptions({
    queryKey: ["report-card", id],
    queryFn: () =>
      ok(api.GET("/api/setup/report-cards/{id}/", { params: { path: { id } } }), "report card"),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
  });

/** What the signed-in member may sign now; null when the School has no signing provider. */
export const toSignQuery = queryOptions({
  queryKey: ["report-cards", "to-sign"],
  queryFn: async (): Promise<ToSign[] | null> => {
    const { data, response } = await api.GET("/api/setup/report-cards/to-sign/");
    if (response.status === 409) return null;
    if (!data) throw new Error("to sign");
    return data;
  },
});

const POLL_MS = 5000; // the server asks the provider as often

/** The member's own signing request, read until it ends; only while a screen that shows it is open
 * and in front. */
export const signingRequestQuery = (id: number) =>
  queryOptions({
    queryKey: ["signing-request", id],
    queryFn: () =>
      ok(
        api.GET("/api/setup/signing-requests/{id}/", { params: { path: { id } } }),
        "signing request",
      ),
    refetchInterval: ({ state }) =>
      (state.data?.status ?? "waiting") === "waiting" ? POLL_MS : false,
  });

/** Whether this screen's own build, asked for with `asked` issued cards, has some left to do. The
 * counts alone do not say it: a class never built reads the same as one queued. */
export const building = (counts: BuildCounts | undefined, asked: number | undefined) =>
  !!counts && asked !== undefined && counts.built + counts.failed < Math.min(asked, counts.issued);

/** How far the files of the class's issued cards are, read again while a build runs. */
export const buildCountsQuery = (schoolClass: number, asked?: number) =>
  queryOptions({
    queryKey: ["report-cards", "build", schoolClass],
    queryFn: () =>
      ok(
        api.GET("/api/setup/report-cards/build-files/", {
          params: { query: { school_class: schoolClass } },
        }),
        "build counts",
      ),
    refetchInterval: ({ state }) => (building(state.data, asked) ? POLL_MS : false),
  });

/** The account name at the signing provider: the member's own, or the School's. */
export const signerCredentialQuery = (ofSchool: boolean) =>
  queryOptions({
    queryKey: ["signer-credential", ofSchool ? "school" : "own"],
    queryFn: () =>
      ok(
        ofSchool
          ? api.GET("/api/setup/signer-credential/school/")
          : api.GET("/api/setup/signer-credential/"),
        "signer credential",
      ),
  });

/** The consents to a transfer in force, oldest first, each with the student's issued cards. */
export const transferConsentsQuery = queryOptions({
  queryKey: ["transfer-consents"],
  queryFn: () => ok(api.GET("/api/setup/transfer-consents/"), "transfer consents"),
});
