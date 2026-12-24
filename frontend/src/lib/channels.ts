import type { Me } from "@/api/client";
import type { Channel, ChannelSend, NoticeChannel } from "@/api/channels";
import type { SentNotice } from "@/api/notices";
import { DRF_DENIED } from "@/lib/grades";
import { FormFailure, refusal } from "@/lib/messages";

export const CHANNEL: Record<Channel, string> = { zalo: "Zalo", sms: "SMS" };
export const NOT_CONNECTED = "Trường chưa kết nối dịch vụ gửi tin.";
export const CHANGE_LOST = "Không nhận được trả lời của máy chủ nên chưa rõ đã đổi hay chưa.";
export const MAX_LIMIT = 1_000_000_000;

type Read = { fetchStatus: string; isError: boolean; isPaused: boolean; error: Error | null };

/** Money is asked for on figures as the server has them now: not while they are read again, wait for
 * the network or could not be read. */
export const isFresh = (read: Read) => read.fetchStatus === "idle" && !read.isError;

/** Why a read did not come and what to do, when it did not: a refused one is not the network's. */
export function readFailure(read: Read, then = "tải lại trang"): string | undefined {
  if (read.isError && read.error?.cause === 403)
    return "Bạn không còn quyền xem phần này hoặc đã đăng xuất. Tải lại trang để kiểm tra.";
  return read.isError || read.isPaused ? `Kiểm tra mạng rồi ${then}.` : undefined;
}

/** 1342 as "1.342". */
export const grouped = (count: number) => count.toLocaleString("vi-VN");
/** 42600 as "42.600 đ", never broken over two lines. */
export const dong = (amount: number) => `${grouped(amount)}\xa0đ`;

/** An amount as typed: plain digits, or thousands parted by points as `dong` writes them. Anything
 * else is no amount: "2.00" is as likely a slip for 200 as for 2.000. */
export function parseDong(text: string): number | undefined {
  if (!/^(\d+|\d{1,3}(\.\d{3})+)$/.test(text.trim())) return undefined;
  return Number(text.replaceAll(".", ""));
}

// The matrix cell that sends a notice to an audience; to another audience nobody does.
const SEND_SCOPE: Partial<Record<SentNotice["audience"], string>> = {
  school: "school",
  homeroom_guardians: "homeroom_class",
};

/** Whether the member may also send such a notice on a paid channel. Of a class that is no longer
 * theirs only the server knows. */
export const sendsOnChannels = (me: Me, audience: SentNotice["audience"]) =>
  !!me.capabilities
    .find((c) => c.action === "channel.send")
    ?.scopes.some((s) => s.access === "write" && s.kind === SEND_SCOPE[audience]);

/** "142 phụ huynh sẽ nhận, 9 không có số điện thoại, 12 chưa đồng ý nhận." */
export function peopleText({ recipients, without_number, not_agreed }: NoticeChannel) {
  const all = [
    recipients > 0 ? `${grouped(recipients)} phụ huynh sẽ nhận` : "Chưa có phụ huynh nào nhận được",
    without_number > 0 && `${grouped(without_number)} không có số điện thoại`,
    not_agreed > 0 && `${grouped(not_agreed)} chưa đồng ý nhận`,
  ];
  return `${all.filter(Boolean).join(", ")}.`;
}

export const SEND_STATUS: Record<ChannelSend["status"], string> = {
  queued: "Đang chờ gửi, chưa gửi tin nào",
  sending: "Đang gửi, chưa xong",
  done: "Đã xử lý hết các tin", // which says nothing of how: the counts do
  refused_limit: "Không gửi vì vượt hạn mức tháng",
};

/** What is known of a send's messages. `failed` also counts those whose answer never came. */
export const MESSAGE_STATUS: [keyof ChannelSend["messages"], string][] = [
  ["delivered", "đã đến máy"],
  ["sent", "được dịch vụ gửi tin nhận, chưa báo đến máy"],
  ["sending", "đang chuyển cho dịch vụ gửi tin"],
  ["queued", "đang chờ gửi"],
  ["failed", "không gửi được hoặc chưa rõ kết quả"],
  ["skipped", "bị bỏ qua, không tính tiền"],
];

/** A send the server refused, in Vietnamese. Any other error leaves it unknown whether it went
 * through. */
export function sendFailure(channel: Channel, status: number, body: unknown): Error {
  const generic = "Chưa gửi tin nào. Tải lại trang rồi thử lại.";
  if (status === 403) {
    const denied = (body as { detail?: string } | undefined)?.detail === DRF_DENIED;
    return new FormFailure(
      denied ? "Bạn không có quyền gửi thông báo này qua Zalo hoặc SMS." : generic,
      {},
    );
  }
  if (status === 409)
    return new FormFailure("Trường chưa kết nối dịch vụ gửi tin nên chưa gửi tin nào.", {});
  if (status !== 400) return refusal(status, body, generic);
  const refused = body as Record<string, string[] | undefined> | undefined;
  const why: Partial<Record<string, string>> = {
    off: "Kênh này vừa bị tắt nên chưa gửi tin nào.",
    already_sent: `Đã có yêu cầu gửi thông báo này qua ${CHANNEL[channel]}, nên không gửi lần nữa.`,
    changed: "Giá hoặc số người nhận vừa đổi nên chưa gửi tin nào. Xem số mới rồi gửi.",
    none: "Không còn phụ huynh nào nhận được tin nên chưa gửi tin nào.",
  };
  const code = (refused?.status ?? refused?.estimated_cost ?? refused?.recipients)?.[0];
  return new FormFailure(why[code ?? ""] ?? generic, {});
}

/** A refused change of a channel's settings, in Vietnamese. */
export function settingFailure(status: number, body: unknown): Error {
  const generic = "Chưa đổi được. Tải lại trang rồi thử lại.";
  if (status === 403) {
    const denied = (body as { detail?: string } | undefined)?.detail === DRF_DENIED;
    return new FormFailure(denied ? "Bạn không có quyền đổi phần này." : generic, {});
  }
  if (status === 409)
    return new FormFailure("Trường chưa kết nối dịch vụ gửi tin nên chưa đổi được.", {});
  if (status !== 400) return refusal(status, body, generic);
  const refused = body as { monthly_limit?: string[] } | undefined;
  return new FormFailure(
    refused?.monthly_limit?.[0] === "changed"
      ? "Hạn mức vừa được đổi nên chưa lưu. Đóng để xem số mới rồi hãy đổi lại."
      : generic,
    {},
  );
}
