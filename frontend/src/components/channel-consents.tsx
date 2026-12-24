import {
  useIsFetching,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { useRef, useState } from "react";
import { api } from "@/api/client";
import { type ChannelConsent, channelConsentsQuery } from "@/api/portal";
import { meQuery } from "@/api/queries";
import { FormError } from "@/components/auth-page";
import { Button } from "@/components/ui/button";
import { reach } from "@/lib/capabilities";
import { CHANGE_LOST, CHANNEL, readFailure } from "@/lib/channels";
import { DRF_DENIED } from "@/lib/grades";
import { FormFailure, refusal } from "@/lib/messages";

function consentFailure(status: number, body: unknown): Error {
  const generic = "Chưa đổi được. Tải lại trang rồi thử lại.";
  if (status !== 403) return refusal(status, body, generic);
  const denied = (body as { detail?: string } | undefined)?.detail === DRF_DENIED;
  return new FormFailure(
    denied ? "Bạn không còn quyền với việc này. Tải lại trang để xem." : generic,
    {},
  );
}

/** Messages on the paid channels, which a Guardian agrees to for themself, not for a child. Whoever
 * agreed can take it back, also when no student is linked to them any more. */
export function ChannelConsents() {
  const { data: me } = useSuspenseQuery(meQuery);
  const agrees = reach(me, "channel.consent") === "write";
  const consents = useQuery(channelConsentsQuery);
  const unread = readFailure(consents);
  // Stays after the last one is taken back, to say that it was.
  const [gave, setGave] = useState(false);
  if (!gave && consents.data?.some((consent) => consent.given)) setGave(true);
  if (!agrees && !gave) return null;
  return (
    <section aria-labelledby="channels" className="mt-8 grid max-w-xl gap-4">
      <h2 id="channels" className="font-serif text-2xl font-bold">
        Nhận tin qua Zalo, SMS
      </h2>
      <p>
        Ngoài ứng dụng này, nhà trường có thể nhắn cho bạn khi có thông báo mới. Nhà trường chỉ nhắn
        nếu bạn đồng ý, và bạn thôi nhận lúc nào cũng được. Bạn không phải trả tiền cho các tin này.
      </p>
      <dl className="grid gap-3 [&_dt]:font-semibold">
        <div>
          <dt>Gửi gì</dt>
          <dd>
            Tên trường, tên gọi của học sinh, câu “có thông báo mới từ nhà trường” và địa chỉ trang
            của trường. Không có tiêu đề hay nội dung thông báo.
          </dd>
        </div>
        <div>
          <dt>Cho học sinh nào</dt>
          <dd>
            Lựa chọn của bạn dùng chung cho mọi học sinh liên kết với tài khoản này. Mỗi tin chỉ nêu
            tên một học sinh, kể cả khi thông báo dành cho nhiều em.
          </dd>
        </div>
        <div>
          <dt>Gửi đến số nào</dt>
          <dd>
            Số điện thoại của tài khoản bạn đang dùng. Nhà trường đưa số này cho dịch vụ gửi tin.
            Tài khoản không có số điện thoại thì không nhận được tin.
          </dd>
        </div>
      </dl>
      {consents.isPending && !unread && <p className="italic text-ink-3">Đang tải…</p>}
      {unread && (
        <p role="alert" className="text-destructive">
          Không tải được các đồng ý đã cho. {unread}
        </p>
      )}
      <ul className="divide-y divide-border">
        {consents.data?.map((consent) => (
          <Consent key={consent.channel} consent={consent} agrees={agrees} unread={!!unread} />
        ))}
      </ul>
    </section>
  );
}

function Consent({
  consent: { channel, connected, given },
  agrees,
  unread,
}: {
  consent: ChannelConsent;
  agrees: boolean;
  unread: boolean; // the last read failed, or waits for the network
}) {
  const queryClient = useQueryClient();
  const { queryKey } = channelConsentsQuery;
  const name = CHANNEL[channel];
  // Set at the press: the screen knows of the request only a moment later.
  const sending = useRef(false);
  const change = useMutation({
    mutationFn: async (to: boolean) => {
      const { data, response, error } = await api.PUT("/api/portal/channels/{channel}/", {
        params: { path: { channel } },
        body: { given: to },
      });
      if (!data) throw consentFailure(response.status, error);
      return data;
    },
    onSuccess: async (data) => {
      // A read sent before the change must not land on top of its answer.
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, (list) =>
        list?.map((row) => (row.channel === data.channel ? data : row)),
      );
    },
    onSettled: () => {
      sending.current = false;
      void queryClient.invalidateQueries({ queryKey });
    },
  });
  const reading = useIsFetching({ queryKey, exact: true }) > 0;
  const busy = change.isPending || (change.isError && reading);
  let state = given ? "Bạn đang đồng ý nhận tin." : "Bạn chưa đồng ý nhận tin.";
  // The answer may be lost: what was read before the change is not claimed.
  if (change.isError && reading) state = "Đang xem lại trạng thái…";
  else if (change.isError && unread) state = "Chưa xem lại được trạng thái. Tải lại trang để xem.";
  let problem: string | undefined;
  if (change.error instanceof FormFailure) problem = change.error.form;
  else if (change.isError) problem = `${CHANGE_LOST} Xem trạng thái ở dưới.`;
  return (
    <li
      aria-label={name}
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3"
    >
      {problem && (
        <div className="basis-full">
          <FormError message={problem} />
        </div>
      )}
      <div className="min-w-0 flex-1 basis-56">
        <p className="font-semibold">{name}</p>
        <p role="status">{state}</p>
        {!connected && (
          <p className="text-sm text-ink-3">
            Trường chưa kết nối dịch vụ gửi tin nên hiện không gửi tin nào.
          </p>
        )}
      </div>
      {(given || (agrees && connected)) && (
        <Button
          variant={given ? "secondary" : "default"}
          // Not `disabled`: it would drop the keyboard focus.
          aria-disabled={busy || undefined}
          className="aria-disabled:opacity-50"
          onClick={(event) => {
            // The second press of a double click would take back what the first one agreed to.
            if (event.detail > 1 || busy || sending.current) return;
            sending.current = true;
            change.mutate(!given);
          }}
        >
          {given ? "Thôi nhận tin" : "Đồng ý nhận tin"} {name}
        </Button>
      )}
    </li>
  );
}
