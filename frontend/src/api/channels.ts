import { queryOptions } from "@tanstack/react-query";
import { api } from "./client";
import type { components } from "./schema";
import { ok } from "./timetable";

export type Channel = components["schemas"]["ChannelEnum"];
export type ChannelSend = components["schemas"]["ChannelSend"];
export type NoticeChannel = components["schemas"]["NoticeChannel"];
export type ChannelSetting = components["schemas"]["ChannelSetting"];

/** Every staff query of the paid channels starts here: a send changes what is left of the month's
 * limit, a setting what a notice costs. */
export const CHANNELS_KEY = ["channels"] as const;

/** Both paid channels with their settings and what is used of this month's limit. */
export const channelSettingsQuery = queryOptions({
  queryKey: [...CHANNELS_KEY, "settings"],
  queryFn: () => ok(api.GET("/api/setup/channels/"), "channel settings"),
});

/** The sends asked for in a month of the School ("2026-12"), newest first. */
export const channelUsageQuery = (month: string) =>
  queryOptions({
    queryKey: [...CHANNELS_KEY, "usage", month],
    queryFn: () =>
      ok(api.GET("/api/setup/channels/usage/", { params: { query: { month } } }), "channel usage"),
  });

/** What sending a notice on each paid channel would take now, and what became of it. */
export const noticeChannelsQuery = (notice: number) =>
  queryOptions({
    queryKey: [...CHANNELS_KEY, "notice", notice],
    queryFn: () =>
      ok(
        api.GET("/api/setup/notices/{id}/channels/", { params: { path: { id: notice } } }),
        "notice channels",
      ),
  });
