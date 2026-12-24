import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import {
  CHANNELS_KEY,
  type ChannelSend,
  type NoticeChannel,
  noticeChannelsQuery,
} from "@/api/channels";
import { api } from "@/api/client";
import type { SentNotice } from "@/api/notices";
import { FormError } from "@/components/auth-page";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  CHANNEL,
  dong,
  grouped,
  MESSAGE_STATUS,
  isFresh,
  NOT_CONNECTED,
  peopleText,
  readFailure,
  SEND_STATUS,
  sendFailure,
} from "@/lib/channels";
import { FormFailure } from "@/lib/messages";
import { sayTime } from "@/lib/online-tests";
import { useFocusBack } from "@/lib/use-focus-back";

/** What a confirmation is given on. */
const figures = (row: NoticeChannel) =>
  [
    row.enabled,
    row.price,
    row.recipients,
    row.without_number,
    row.not_agreed,
    row.estimated_cost,
    row.remaining,
    row.send?.id,
  ].join(":");

/** Sends a notice on a paid channel too: first who would get it and what it costs at most, then a
 * confirmation of those very figures, then what became of it. */
export function PaidChannelsDialog({
  notice,
  rowId,
  onClose,
}: {
  notice: SentNotice;
  rowId: string; // of the button that opened it
  onClose: () => void;
}) {
  const focusBack = useFocusBack(rowId, rowId);
  const queryClient = useQueryClient();
  const query = noticeChannelsQuery(notice.id);
  const rows = useQuery(query);
  // The row as it was shown: its figures are confirmed and sent, not those of a later read.
  const [asked, setAsked] = useState<NoticeChannel>();
  // Set at the press: the screen knows of the request only a moment later.
  const sending = useRef(false);
  const send = useMutation({
    mutationFn: async ({ channel, estimated_cost, recipients }: NoticeChannel) => {
      const { data, response, error } = await api.POST(
        "/api/setup/notices/{id}/channels/{channel}/",
        { params: { path: { id: notice.id, channel } }, body: { estimated_cost, recipients } },
      );
      if (!data) throw sendFailure(channel, response.status, error);
      return data;
    },
    onSuccess: async (data) => {
      // A read sent before the send must not land on top of its answer.
      await queryClient.cancelQueries({ queryKey: query.queryKey });
      queryClient.setQueryData(query.queryKey, (list) =>
        list?.map((row) => (row.channel === data.channel ? { ...row, send: data } : row)),
      );
      void queryClient.invalidateQueries({ queryKey: CHANNELS_KEY });
    },
    // Refused, or the answer is lost: the old figures go, and nothing is sent before new ones are
    // here and confirmed.
    onError: () => void queryClient.resetQueries({ queryKey: query.queryKey }),
    onSettled: () => {
      sending.current = false;
      setAsked(undefined);
    },
  });
  const { isPending } = send;
  const live = rows.data?.find((row) => row.channel === asked?.channel);
  const changed = !!asked && !isPending && !!live && figures(live) !== figures(asked);
  const refused = send.data?.status === "refused_limit";
  let problem: string | undefined;
  if (changed) problem = "Các số vừa đổi. Quay lại để xem số mới.";
  else if (refused) problem = "Không gửi tin nào: chi phí vượt hạn mức còn lại của tháng.";
  else if (send.error instanceof FormFailure) problem = send.error.form;
  else if (send.isError)
    problem =
      "Không nhận được trả lời của máy chủ nên chưa rõ đã gửi hay chưa. Xem tình trạng dưới đây trước khi gửi lại.";
  // One rule for both buttons: figures read again, or that could not be, are not to be sent.
  const held = !isFresh(rows);
  const unread = readFailure(rows, "mở lại");
  const unconnected = rows.data?.every((row) => !row.connected && !row.send);

  return (
    // A request in flight cannot be called back, so nothing offers to.
    <Dialog open onOpenChange={(open) => !open && !sending.current && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        showCloseButton={!isPending}
        onCloseAutoFocus={focusBack}
      >
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">
            {asked
              ? `Gửi qua ${CHANNEL[asked.channel]} cho ${grouped(asked.recipients)} phụ huynh?`
              : "Gửi thêm qua Zalo / SMS"}
          </DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {asked
              ? "Trường trả tiền cho mỗi tin. Yêu cầu đã gửi thì không rút lại được."
              : `“${notice.title}”. Tin chỉ báo là có thông báo mới và nơi xem, không ghi tiêu đề hay nội dung.`}
          </DialogDescription>
        </DialogHeader>
        <FormError message={problem} />
        {/* Always there, so that it is read out. */}
        <p role="status" className="empty:sr-only">
          {send.data &&
            !refused &&
            `Đã nhận yêu cầu gửi qua ${CHANNEL[send.data.channel]} cho ${grouped(send.data.recipients)} phụ huynh, tối đa ${dong(send.data.estimated_cost)}.`}
        </p>
        {unread && !isPending && (
          <p role="alert" className="text-destructive">
            Không tải được số người nhận và chi phí. {unread}
          </p>
        )}
        {asked ? (
          <Estimate row={asked} />
        ) : (
          <>
            {rows.isPending && !unread && (
              <p className="italic text-ink-3">Đang tải số người nhận và chi phí…</p>
            )}
            {unconnected ? (
              <p>{NOT_CONNECTED}</p>
            ) : (
              <div className="divide-y divide-border">
                {rows.data?.map((row) => (
                  <ChannelRow
                    key={row.channel}
                    row={row}
                    held={held}
                    onAsk={() => {
                      send.reset();
                      setAsked(row);
                    }}
                  />
                ))}
              </div>
            )}
          </>
        )}
        <DialogFooter>
          {asked ? (
            <>
              <Button variant="secondary" disabled={isPending} onClick={() => setAsked(undefined)}>
                Quay lại
              </Button>
              <Button
                disabled={isPending || changed || held}
                onClick={(event) => {
                  // The second press of a double click on the button before, whose place this one
                  // takes: nobody has read the figures yet.
                  if (event.detail > 1 || sending.current) return;
                  sending.current = true;
                  send.mutate(asked);
                }}
              >
                Gửi cho {grouped(asked.recipients)} phụ huynh
              </Button>
            </>
          ) : (
            <Button variant="secondary" onClick={onClose}>
              Đóng
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Estimate({ row }: { row: NoticeChannel }) {
  return (
    <div className="grid gap-1 tabular-nums">
      <p>{peopleText(row)}</p>
      {row.recipients > 0 && (
        <p>
          Ước tính tối đa <strong>{dong(row.estimated_cost)}</strong>. Tháng này còn{" "}
          {dong(row.remaining)}.
        </p>
      )}
    </div>
  );
}

function ChannelRow({
  row,
  held,
  onAsk,
}: {
  row: NoticeChannel;
  held: boolean;
  onAsk: () => void;
}) {
  const { channel, connected, enabled, recipients, estimated_cost, remaining, send } = row;
  const name = CHANNEL[channel];
  const id = `channel-${channel}`;
  // One the limit refused sent nothing and may be asked for again.
  const asked = send !== null && send.status !== "refused_limit";
  const offered = !asked && connected && enabled;
  // What keeps a send from being asked for, or its waiting messages from going out.
  const concerned = !asked || send.messages.queued > 0;
  return (
    <section aria-labelledby={id} className="grid justify-items-start gap-2 py-4">
      <h3 id={id} className="font-semibold">
        {name}
      </h3>
      {send && <SendState send={send} />}
      {concerned && !connected && <p>{NOT_CONNECTED}</p>}
      {concerned && connected && !enabled && (
        <p>Kênh đang tắt. Ban giám hiệu bật được ở phần Thiết lập.</p>
      )}
      {offered && <Estimate row={row} />}
      {offered &&
        recipients > 0 &&
        (estimated_cost > remaining ? (
          <p className="font-semibold">Vượt hạn mức còn lại của tháng nên không gửi được.</p>
        ) : (
          <Button disabled={held} onClick={onAsk}>
            Gửi qua {name}
          </Button>
        ))}
    </section>
  );
}

/** What became of a send, as far as is known: how many messages and what they cost, never to
 * whom. */
export function SendState({ send }: { send: ChannelSend }) {
  const { messages, cost, recipients, estimated_cost } = send;
  // Turning the channel off skips what waits at once; the send is `done` at its next turn only.
  const over = send.status !== "refused_limit" && messages.queued + messages.sending === 0;
  const status = over ? "done" : send.status;
  return (
    <div className="grid gap-1 tabular-nums">
      <p className="font-semibold">{SEND_STATUS[status]}</p>
      <p className="text-sm text-ink-3 wrap-anywhere">
        {send.asked_by_name} yêu cầu lúc {sayTime(send.created_at)}
      </p>
      {status === "refused_limit" ? (
        <p>
          Cần tối đa {dong(estimated_cost)} cho {grouped(recipients)} phụ huynh.
        </p>
      ) : (
        <>
          <ul>
            {MESSAGE_STATUS.filter(([key]) => messages[key] > 0).map(([key, label]) => (
              <li key={key}>
                {grouped(messages[key])} tin {label}
              </li>
            ))}
          </ul>
          <p>
            {status === "done" ? "Chi phí tính đến nay" : "Chi phí tối đa"} {dong(cost)}.
          </p>
        </>
      )}
      {messages.queued > 0 && <p>Tin chỉ được gửi từ 7:00 đến 21:00.</p>}
    </div>
  );
}
