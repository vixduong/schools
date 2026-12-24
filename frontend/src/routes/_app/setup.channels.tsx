import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useRef, useState } from "react";
import {
  type Channel,
  CHANNELS_KEY,
  type ChannelSend,
  type ChannelSetting,
  channelSettingsQuery,
  channelUsageQuery,
} from "@/api/channels";
import { api } from "@/api/client";
import { meQuery } from "@/api/queries";
import {
  Field,
  FormError,
  fieldError,
  invalidProps,
  useFocusRefused,
} from "@/components/auth-page";
import { PageHead } from "@/components/page-head";
import { SendState } from "@/components/paid-channels-dialog";
import { Value } from "@/components/result-parts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { reach } from "@/lib/capabilities";
import {
  CHANGE_LOST,
  CHANNEL,
  dong,
  isFresh,
  MAX_LIMIT,
  NOT_CONNECTED,
  parseDong,
  readFailure,
  settingFailure,
} from "@/lib/channels";
import { FormFailure } from "@/lib/messages";
import { audienceLabel } from "@/lib/notices";
import { schoolClock } from "@/lib/timetable";
import { useFocusBack } from "@/lib/use-focus-back";

export const Route = createFileRoute("/_app/setup/channels")({ component: Screen });

const TITLE = "Tin nhắn Zalo và SMS";

function Screen() {
  const { data: me } = useSuspenseQuery(meQuery);
  const access = reach(me, "channel.configure");
  if (!access)
    return <PageHead title={TITLE} lead="Bạn không có quyền xem phần này." art="notices" />;
  return <Channels canEdit={access === "write"} />;
}

function Channels({ canEdit }: { canEdit: boolean }) {
  const settings = useQuery(channelSettingsQuery);
  const unread = readFailure(settings);
  return (
    <section className="grid gap-8">
      <PageHead
        title={TITLE}
        lead={`Báo cho phụ huynh đã đồng ý rằng có thông báo mới. Trường trả tiền cho mỗi tin.${canEdit ? "" : " Chỉ để xem."}`}
        art="notices"
      />
      {settings.isPending && !unread && <p className="italic text-ink-3">Đang tải…</p>}
      {unread && (
        <p role="alert" className="text-destructive">
          {settings.data
            ? "Chưa đọc lại được dữ liệu nên các số dưới đây có thể đã cũ."
            : "Không tải được dữ liệu."}{" "}
          {unread}
        </p>
      )}
      {settings.data && (
        <div className="grid gap-x-16 gap-y-8 lg:grid-cols-2">
          {settings.data.map((setting) => (
            <Setting
              key={setting.channel}
              setting={setting}
              canEdit={canEdit}
              held={!isFresh(settings)}
              unread={unread}
            />
          ))}
        </div>
      )}
      <Usage />
    </section>
  );
}

const rowOf = (channel: Channel) => `setting-${channel}`;

type Change = { enabled: boolean } | { monthly_limit: number };
/** A change with the setting as it was shown when it was asked for: a later read does not change what
 * is being confirmed. */
type Asked = { change: Change; shown: ChannelSetting };

function Setting({
  setting,
  canEdit,
  held,
  unread,
}: {
  setting: ChannelSetting;
  canEdit: boolean;
  held: boolean; // the settings are not as the server has them now
  unread?: string; // why they could not be read
}) {
  const { channel, connected, enabled, price } = setting;
  const name = CHANNEL[channel];
  const id = `channel-${channel}`;
  const limit = `limit-${channel}`;
  const form = useRef<HTMLFormElement>(null);
  const [typed, setTyped] = useState("");
  const [refused, setRefused] = useState<Error | null>(null);
  const [asked, setAsked] = useState<Asked>();
  const [saved, setSaved] = useState(false);
  useFocusRefused(form, refused);
  const ask = (change: Change) => {
    setSaved(false);
    setAsked({ change, shown: setting });
  };
  return (
    <section
      id={rowOf(channel)}
      aria-labelledby={id}
      className="grid content-start justify-items-start gap-3"
    >
      <h2 tabIndex={-1} id={id} className="font-serif text-2xl font-bold outline-none">
        {name}
      </h2>
      {price !== null && <p className="font-semibold">{enabled ? "Đang bật" : "Đang tắt"}</p>}
      {!connected && <p>{NOT_CONNECTED}</p>}
      {!connected && enabled && (
        <p>Tin đang chờ vẫn được giữ lại và tính vào hạn mức. Tắt kênh thì bỏ các tin đó.</p>
      )}
      {price !== null && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 tabular-nums">
          <Value term="Giá">
            {dong(price)} mỗi {channel === "sms" ? "phần tin" : "tin"}
          </Value>
          <Value term="Hạn mức tháng">{dong(setting.monthly_limit)}</Value>
          <Value term="Đã dùng tháng này">{dong(setting.used)}, gồm cả tin đang chờ</Value>
          <Value term="Tháng này còn">{dong(setting.remaining)}</Value>
        </dl>
      )}
      {price !== null && (
        <p className="max-w-md text-sm text-ink-3">
          {channel === "sms" && "Một tin SMS dài được tính thành nhiều phần. "}
          Giá do đơn vị vận hành phần mềm nhập, không đổi được ở đây.
        </p>
      )}
      {canEdit && connected && (
        <form
          ref={form}
          className="grid w-full max-w-64 justify-items-start gap-2 [&>div]:w-full"
          onSubmit={(event) => {
            event.preventDefault();
            const amount = parseDong(typed);
            if (amount === undefined || amount > MAX_LIMIT) {
              setRefused(
                new FormFailure(undefined, {
                  [limit]: `Nhập số tiền từ 0 đến ${dong(MAX_LIMIT)}, ví dụ 500.000.`,
                }),
              );
              return;
            }
            setRefused(null);
            ask({ monthly_limit: amount });
          }}
        >
          <Field id={limit} label="Hạn mức tháng mới (đồng)" error={fieldError(refused, limit)}>
            <Input
              id={limit}
              inputMode="numeric"
              autoComplete="off"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              {...invalidProps(refused, limit)}
            />
          </Field>
          <Button type="submit" variant="secondary">
            Đổi hạn mức {name}
          </Button>
        </form>
      )}
      {canEdit && (connected || enabled) && (
        <Button
          variant={enabled ? "destructive" : "default"}
          onClick={() => ask({ enabled: !enabled })}
        >
          {enabled ? "Tắt" : "Bật"} {name}
        </Button>
      )}
      {/* Always there, so that it is read out. */}
      <p role="status" className="text-sm italic text-ink-3 empty:sr-only">
        {saved && "Đã lưu."}
      </p>
      {asked && (
        <ChangeDialog
          asked={asked}
          held={held}
          unread={unread}
          onSaved={() => {
            setSaved(true);
            if ("monthly_limit" in asked.change) setTyped("");
          }}
          onClose={() => setAsked(undefined)}
        />
      )}
    </section>
  );
}

/** What the change does, said before it is made. */
function wording({ channel, monthly_limit: limit, used }: ChannelSetting, change: Change) {
  const name = CHANNEL[channel];
  if ("monthly_limit" in change) {
    const to = change.monthly_limit;
    let effect = "";
    if (to === 0) effect = " Hạn mức 0 đ thì không gửi thêm được thông báo nào.";
    else if (to <= used) effect = ` Tháng này đã dùng ${dong(used)} nên không gửi thêm được.`;
    if (to < limit) effect += " Tin đang chờ vẫn được gửi. Muốn bỏ các tin đó thì tắt kênh.";
    return {
      title: `Đổi hạn mức tháng của ${name}?`,
      text: `Từ ${dong(limit)} thành ${dong(to)}.${effect}`,
      action: `Đổi thành ${dong(to)}`,
    };
  }
  if (!change.enabled)
    return {
      title: `Tắt ${name}?`,
      text: "Không gửi được thông báo nào qua kênh này nữa. Tin đang chờ sẽ bị bỏ qua, không tính tiền và không gửi lại.",
      action: `Tắt ${name}`,
    };
  return {
    title: `Bật ${name}?`,
    text:
      limit === 0
        ? "Hạn mức tháng đang là 0 đ nên vẫn chưa gửi được tin nào. Đổi hạn mức để gửi."
        : `Ban giám hiệu và giáo viên chủ nhiệm gửi được thông báo qua kênh này, tối đa ${dong(limit)} mỗi tháng.`,
    action: `Bật ${name}`,
  };
}

function ChangeDialog({
  asked: { change, shown },
  held,
  unread,
  onSaved,
  onClose,
}: {
  asked: Asked;
  held: boolean;
  unread?: string;
  onSaved: () => void;
  onClose: () => void;
}) {
  // The button that turned off a channel without a provider is gone: then the heading.
  const focusBack = useFocusBack(rowOf(shown.channel), `channel-${shown.channel}`);
  const queryClient = useQueryClient();
  const { queryKey } = channelSettingsQuery;
  // Set at the press: the screen knows of the request only a moment later.
  const sending = useRef(false);
  const save = useMutation({
    mutationFn: async () => {
      const { data, response, error } = await api.PATCH("/api/setup/channels/{channel}/", {
        params: { path: { channel: shown.channel } },
        // The other field may have changed meanwhile, so it is not sent. Turning a channel off is
        // not a matter of the limit, the rest is: it is what the School may spend.
        body:
          "enabled" in change && !change.enabled
            ? change
            : { ...change, shown_limit: shown.monthly_limit },
      });
      if (!data) throw settingFailure(response.status, error);
      return data;
    },
    onSuccess: async (data) => {
      // A read sent before the change must not land on top of its answer.
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, (list) =>
        list?.map((row) => (row.channel === data.channel ? data : row)),
      );
      onSaved();
      onClose();
    },
    onSettled: () => {
      sending.current = false;
      void queryClient.invalidateQueries({ queryKey: CHANNELS_KEY });
    },
  });
  const { title, text, action } = wording(shown, change);
  let problem: string | undefined;
  if (save.error instanceof FormFailure) problem = save.error.form;
  else if (save.isError) problem = `${CHANGE_LOST} Đóng để xem số đang có rồi hãy đổi lại.`;
  else if (unread && !save.isPending)
    problem = `Chưa đọc lại được số đang có nên chưa đổi được. ${unread}`;
  return (
    // A request in flight cannot be called back, so nothing offers to.
    <Dialog open onOpenChange={(open) => !open && !sending.current && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        showCloseButton={!save.isPending}
        onCloseAutoFocus={focusBack}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{text}</DialogDescription>
        </DialogHeader>
        <FormError message={problem} />
        <DialogFooter>
          <Button variant="secondary" disabled={save.isPending} onClick={onClose}>
            Huỷ
          </Button>
          <Button
            variant={"enabled" in change && !change.enabled ? "destructive" : "default"}
            // After a failure too: the settings tell whether it went through.
            disabled={save.isPending || held}
            onClick={(event) => {
              // The second press of a double click on the button that asked is no answer.
              if (event.detail > 1 || sending.current) return;
              sending.current = true;
              save.mutate();
            }}
          >
            {action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The School's last twelve months, this one first: "2026-12". */
function lastMonths() {
  const [year = 0, month = 0] = schoolClock(new Date()).day.split("-").map(Number);
  return Array.from({ length: 12 }, (_, back) => {
    const at = year * 12 + month - 1 - back;
    return `${Math.floor(at / 12)}-${String((at % 12) + 1).padStart(2, "0")}`;
  });
}

function Usage() {
  const [months] = useState(lastMonths);
  const [month, setMonth] = useState(months[0] ?? "");
  const sends = useQuery(channelUsageQuery(month));
  const unread = readFailure(sends);
  const costOf = (channel: Channel) =>
    dong(
      (sends.data ?? [])
        .filter((send) => send.channel === channel)
        .reduce((sum, send) => sum + send.cost, 0),
    );
  return (
    <section aria-labelledby="usage" className="grid max-w-2xl gap-3">
      <h2 id="usage" className="font-serif text-2xl font-bold">
        Các lần gửi theo tháng
      </h2>
      <div className="max-w-48">
        <Field id="month" label="Tháng">
          <NativeSelect id="month" value={month} onChange={(e) => setMonth(e.target.value)}>
            {months.map((value) => {
              const [year, number] = value.split("-");
              return (
                <option key={value} value={value}>
                  Tháng {Number(number)}/{year}
                </option>
              );
            })}
          </NativeSelect>
        </Field>
      </div>
      {sends.isPending && !unread && <p className="italic text-ink-3">Đang tải…</p>}
      {unread && (
        <p role="alert" className="text-destructive">
          Không tải được các lần gửi. {unread}
        </p>
      )}
      {sends.data?.length === 0 && (
        <p className="italic text-ink-3">Tháng này không có lần gửi nào.</p>
      )}
      {!!sends.data?.length && (
        <>
          <p className="font-semibold tabular-nums">
            Chi phí tối đa của các lần gửi trong tháng: Zalo {costOf("zalo")}, SMS {costOf("sms")}.
          </p>
          <p className="text-sm text-ink-3">
            Tính theo ngày yêu cầu gửi, nên có thể khác số đã dùng của tháng.
          </p>
          <ul aria-label="Các lần gửi" className="divide-y divide-border">
            {sends.data.map((send) => (
              <Send key={send.id} send={send} />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function Send({ send }: { send: ChannelSend }) {
  const id = `send-${send.id}`;
  return (
    <li aria-labelledby={id} className="grid gap-1 py-4">
      <h3 id={id} className="font-semibold wrap-anywhere">
        {CHANNEL[send.channel]} ·{" "}
        {audienceLabel({
          audience: send.audience,
          school_class: send.class_name ? { id: 0, name: send.class_name } : undefined,
        })}
      </h3>
      <SendState send={send} />
    </li>
  );
}
