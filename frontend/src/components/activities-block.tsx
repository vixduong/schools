import { useIsFetching, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { api } from "@/api/client";
import { type Child, type ChildActivity, childActivitiesQuery } from "@/api/portal";
import { meQuery } from "@/api/queries";
import { FormError, formMessage } from "@/components/auth-page";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { isLive, isOver, registrationFailure, sessionText, TextChanged } from "@/lib/activities";
import { viDate } from "@/lib/attendance";
import { reachesStudent } from "@/lib/capabilities";

type Step = "register" | "consent" | "withdraw";
/** A step in the making. `activity` is as it was shown, so what was read is what is agreed to. */
type Asked = { step: Step; activity: ChildActivity };

/** "Hoạt động" of one child: what they may join, and what became of what they asked for. Keyed by
 * child where it is used: a dialog or a message is of one child. The step, its failure and its
 * dialog are held here, not in the row: a refused one often takes its row off the list. */
export function ActivitiesBlock({ child }: { child: Child }) {
  const queryClient = useQueryClient();
  const { data: me } = useQuery(meQuery);
  const { queryKey } = childActivitiesQuery(child.id);
  const activities = useQuery(childActivitiesQuery(child.id));
  const [asking, setAsking] = useState<Asked>();
  const title = useRef<HTMLHeadingElement>(null);
  const from = useRef<HTMLElement[]>([]); // the button that asked and its row's heading
  const agrees = !!me && reachesStudent(me, "activity.consent", child.id);
  const writes = !!me && reachesStudent(me, "activity.register", child.id);

  const save = useMutation({
    mutationFn: async ({ step, activity: shown }: Asked) => {
      const params = { path: { id: child.id, activity: shown.id } };
      const text_sha256 = shown.consent_text_sha256;
      const root = "/api/portal/children/{id}/activities/{activity}" as const;
      const { data, response, error } =
        step === "withdraw"
          ? await api.POST(`${root}/withdraw/`, { params })
          : step === "consent"
            ? await api.POST(`${root}/consent/`, { params, body: { given: true, text_sha256 } })
            : await api.POST(`${root}/register/`, {
                params,
                body: agrees && shown.needs_consent ? { consent: { text_sha256 } } : {},
              });
      if (!data) throw registrationFailure(response.status, error);
      return data;
    },
    onSuccess: (data) => {
      queryClient.setQueryData(queryKey, (list) => list?.map((a) => (a.id === data.id ? data : a)));
      setAsking(undefined);
      from.current[1]?.focus(); // the button pressed is gone
    },
    // The list is the server's word, also when the answer was lost. A failure does not wait for it.
    onSettled: () => void queryClient.invalidateQueries({ queryKey }),
  });
  // Until the list is read again nobody knows what a failed step did. A paused read (offline) does
  // not hold.
  const reading = useIsFetching({ queryKey, exact: true }) > 0;
  const busy = save.isPending || (save.isError && reading);
  const failure = formMessage(save.error);
  const failed = failure && !asking ? save.variables?.activity : undefined;

  function ask(asked: Asked, ...elements: HTMLElement[]) {
    save.reset();
    from.current = elements;
    // A registration that needs no agreement here has nothing to read first.
    if (asked.step === "register" && !(agrees && asked.activity.needs_consent)) save.mutate(asked);
    else setAsking(asked);
  }

  return (
    <section aria-labelledby="activities" className="mt-8 grid gap-3">
      <h2
        id="activities"
        ref={title}
        tabIndex={-1}
        className="font-serif text-2xl font-bold outline-none"
      >
        Hoạt động
      </h2>
      {activities.isPending && <p className="italic text-ink-3">Đang tải…</p>}
      {activities.isError && (
        <p role="alert" className="text-destructive">
          Không tải được các hoạt động. Kiểm tra mạng rồi tải lại trang.
        </p>
      )}
      {failed && !activities.data?.some((a) => a.id === failed.id) && (
        <FormError message={`${failed.title}: ${failure}`} />
      )}
      {activities.data?.length === 0 && (
        <p className="italic text-ink-3">Chưa có hoạt động nào đang nhận đăng ký.</p>
      )}
      {!!activities.data?.length && (
        <ul className="divide-y divide-border">
          {activities.data.map((activity) => (
            <Item
              key={activity.id}
              activity={activity}
              agrees={agrees}
              writes={writes}
              busy={busy}
              failure={activity.id === failed?.id ? failure : undefined}
              onAsk={ask}
            />
          ))}
        </ul>
      )}
      {asking && (
        <AskDialog
          asked={asking}
          child={child}
          busy={busy}
          failure={failure}
          stale={save.error instanceof TextChanged}
          onSend={() => save.mutate(asking)}
          onClose={() => setAsking(undefined)}
          onClosed={() =>
            [...from.current, title.current].find((element) => element?.isConnected)?.focus()
          }
        />
      )}
    </section>
  );
}

/** What became of the registration, in words; undefined before there is one. */
function stateOf({ status, cancel_reason, registration }: ChildActivity) {
  if (!registration) return undefined;
  if (status === "cancelled") return `Hoạt động đã hủy. Lý do: ${cancel_reason}`;
  if (registration.status === "removed")
    return `Nhà trường đã rút tên khỏi hoạt động. Lý do: ${registration.reason}`;
  // Before "withdrawn": that is also what the queue makes of a student who left.
  if (registration.left) return "Đã rời lớp nên không còn trong hoạt động.";
  if (registration.status === "withdrawn") return "Đã rút đăng ký.";
  if (registration.status === "awaiting_consent") return "Chờ phụ huynh đồng ý.";
  if (registration.status === "waiting")
    return `Đang chờ, thứ ${registration.queue_place} trong hàng.`;
  return registration.consent === "withdrawn"
    ? "Đã có chỗ, nhưng phụ huynh đã rút lại đồng ý."
    : "Đã có chỗ.";
}

function placesOf({ capacity, places_left }: ChildActivity) {
  if (capacity === null || places_left === null) return "Không giới hạn số chỗ";
  return places_left > 0
    ? `Còn ${places_left}/${capacity} chỗ`
    : "Hết chỗ, đăng ký thì vào hàng chờ";
}

function Item({
  activity,
  agrees,
  writes,
  busy,
  failure,
  onAsk,
}: {
  activity: ChildActivity;
  agrees: boolean;
  writes: boolean;
  busy: boolean;
  failure?: string;
  onAsk: (asked: Asked, ...from: HTMLElement[]) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [open, setOpen] = useState(false);

  const { registration, sessions } = activity;
  const live = isLive(registration) && !registration?.left && activity.status !== "cancelled";
  const over = isOver(activity) || activity.status === "closed";
  const asks = !registration || (registration.status === "withdrawn" && !registration.left);
  const mayAsk = writes && asks && activity.status === "open" && !over;
  // Until when and how many places: of use only while something is still to be done.
  const undecided = asks || (live && registration?.status === "awaiting_consent");
  const mayAgree = live && agrees && !over && registration?.status === "awaiting_consent";

  const ask = (step: Step, button: HTMLElement) =>
    onAsk({ step, activity }, button, ...(heading.current ? [heading.current] : []));
  const named = (label: string) => ({ "aria-label": `${label}: ${activity.title}` });
  const state = stateOf(activity);

  return (
    <li className="grid gap-1 py-4">
      <h3 ref={heading} tabIndex={-1} className="font-semibold wrap-anywhere outline-none">
        {activity.title}
      </h3>
      <p className="text-sm text-ink-3 wrap-anywhere">
        {[activity.class_name && `Lớp ${activity.class_name}`, activity.place]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {sessions[0] && (
        <p className="tabular-nums">
          {sessionText(sessions[0])}
          {sessions.length > 1 && ` và ${sessions.length - 1} buổi nữa`}
        </p>
      )}
      {activity.status === "open" && !over && undecided && (
        <p className="text-sm tabular-nums">
          Đăng ký đến hết ngày {viDate(activity.registers_until)} · {placesOf(activity)}
        </p>
      )}
      {/* Always there, so that a change is read out. */}
      <p role="status" className="font-semibold wrap-anywhere empty:sr-only">
        {state}
      </p>
      {/* 0 may be a session not taken yet: nothing to say. */}
      {!!registration?.sessions_present && (
        <p className="tabular-nums">
          Có mặt {registration.sessions_present}/{sessions.length} buổi, {registration.points} điểm
          hoạt động.
        </p>
      )}
      {activity.status !== "cancelled" && over && undecided && (
        <p className="text-sm text-ink-3">Đã hết hạn đăng ký.</p>
      )}
      {mayAsk && activity.needs_consent && !agrees && (
        <p className="text-sm text-ink-3">Cần phụ huynh đồng ý thì mới có chỗ.</p>
      )}
      {open && (
        <div className="grid gap-2 py-1">
          {sessions.length > 1 && (
            <ul className="tabular-nums">
              {sessions.map((session) => (
                <li key={session.id}>{sessionText(session)}</li>
              ))}
            </ul>
          )}
          {activity.description && (
            <p className="whitespace-pre-wrap wrap-anywhere">{activity.description}</p>
          )}
        </div>
      )}
      <FormError message={failure} />
      <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-2 empty:hidden">
        {mayAsk && (
          <Button
            disabled={busy}
            {...named(registration ? "Đăng ký lại" : "Đăng ký")}
            onClick={(event) => ask("register", event.currentTarget)}
          >
            {registration ? "Đăng ký lại" : "Đăng ký"}
          </Button>
        )}
        {mayAgree && (
          <Button
            disabled={busy}
            {...named("Đọc và đồng ý")}
            onClick={(event) => ask("consent", event.currentTarget)}
          >
            Đọc và đồng ý
          </Button>
        )}
        {live && writes && (
          <Button
            variant="secondary"
            disabled={busy}
            {...named("Rút đăng ký")}
            onClick={(event) => ask("withdraw", event.currentTarget)}
          >
            Rút đăng ký
          </Button>
        )}
        {(activity.description || sessions.length > 1) && (
          <Button
            variant="quiet"
            aria-expanded={open}
            {...named(open ? "Thu gọn" : "Xem chi tiết")}
            onClick={() => setOpen(!open)}
          >
            {open ? "Thu gọn" : "Xem chi tiết"}
          </Button>
        )}
      </div>
    </li>
  );
}

/** What withdrawing means: only a place among a counted number goes to the next. */
function withdrawalOf(activity: ChildActivity) {
  const { capacity, registration, status } = activity;
  return [
    registration?.status === "accepted" &&
      capacity !== null &&
      "Chỗ này sẽ dành cho học sinh tiếp theo trong hàng chờ.",
    isOver(activity) || status === "closed"
      ? "Đã hết hạn nên không đăng ký lại được."
      : capacity === null
        ? "Vẫn đăng ký lại được khi chưa hết hạn."
        : "Đăng ký lại thì xếp cuối hàng.",
  ]
    .filter(Boolean)
    .join(" ");
}

function AskDialog({
  asked: { step, activity },
  child,
  busy,
  failure,
  stale,
  onSend,
  onClose,
  onClosed,
}: {
  asked: Asked;
  child: Child;
  busy: boolean;
  failure?: string;
  stale: boolean;
  onSend: () => void;
  onClose: () => void;
  onClosed: () => void;
}) {
  const withdraw = step === "withdraw";
  return (
    // A request in flight cannot be called back, so nothing offers to.
    <Dialog open onOpenChange={(to) => !to && !busy && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        showCloseButton={!busy}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed();
        }}
      >
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">
            {withdraw ? `Rút ${child.name} khỏi “${activity.title}”?` : activity.title}
          </DialogTitle>
          <DialogDescription>
            {withdraw
              ? withdrawalOf(activity)
              : `Đọc hết nội dung dưới đây trước khi đồng ý cho ${child.name} tham gia.`}
          </DialogDescription>
        </DialogHeader>
        {!withdraw && (
          <p className="border-y border-border py-3 whitespace-pre-wrap wrap-anywhere">
            {activity.consent_text}
          </p>
        )}
        <FormError message={failure} />
        <DialogFooter>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            Đóng
          </Button>
          <Button
            variant={withdraw ? "destructive" : "default"}
            disabled={busy || stale}
            onClick={onSend}
          >
            {withdraw ? "Rút đăng ký" : step === "register" ? "Đồng ý và đăng ký" : "Đồng ý"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
