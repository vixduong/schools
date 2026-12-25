import { type QueryKey, queryOptions } from "@tanstack/react-query";
import { api } from "./client";
import type { components } from "./schema";

export type ExportKind = components["schemas"]["ExportKindEnum"];
export type ExportFormat = components["schemas"]["ExportFormatEnum"];
export type Export = components["schemas"]["Export"];

const POLL_MS = 5000;

export const inProgress = ({ status }: Export) => status === "queued" || status === "building";

/** The member's own export, read until it ends and only while a screen that shows it is open and
 * in front; null when it is gone. A ready one is given once the page's reading of what it was made
 * of, at `source`, is new again: only then can the two be compared. One that is gone may be so
 * because another version is shared, which that reading tells too, if it can be had. */
export const exportQuery = (id: number | undefined, source: QueryKey) =>
  queryOptions({
    queryKey: ["exports", id],
    queryFn: async ({ client }): Promise<Export | null> => {
      const { data, response } = await api.GET("/api/exports/{id}/", {
        params: { path: { id: id as number } },
      });
      if (response.status === 404) {
        await client.refetchQueries({ queryKey: source, exact: true });
        return null;
      }
      if (!data) throw new Error("export");
      if (data.status === "ready")
        await client.refetchQueries({ queryKey: source, exact: true }, { throwOnError: true });
      return data;
    },
    enabled: id !== undefined,
    refetchInterval: ({ state: { data } }) =>
      data === undefined || (data && inProgress(data)) ? POLL_MS : false,
  });
