import {
  useIsFetching,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { api } from "@/api/client";
import { type Child, type ChildMedicine, childMedicineQuery, medicineSendKey } from "@/api/portal";
import { meQuery } from "@/api/queries";
import {
  Field,
  FormError,
  fieldError,
  formMessage,
  invalidProps,
  useFocusRefused,
} from "@/components/auth-page";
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
import { shiftDay } from "@/lib/attendance";
import { reachesStudent } from "@/lib/capabilities";
import { leaveDays } from "@/lib/leave";
import { givenToFamily, momentText, requestFailure } from "@/lib/medicine";
import { schoolClock } from "@/lib/timetable";
import { useFocusBack } from "@/lib/use-focus-back";
import { useNow } from "@/lib/use-now";

const SHOWN = 3; // requests before the older ones are asked for

/** The medicine the School is asked to give one Preschool child, and each time it was given. Keyed
 * by child where it is used: what is typed is for one child. */
export function ChildMedicineBlock({
  child,
  shown,
  onTyped,
}: {
  child: Child;
  /** Whether its part of the page is open. */
  shown: boolean;
  /** Whether a request is typed and not sent: no draft keeps it. */
  onTyped: (typed: boolean) => void;
}) {
  const { data: me } = useSuspenseQuery(meQuery);
  const today = schoolClock(useNow()).day;
  const requests = useQuery(childMedicineQuery(child.id));
  const [all, setAll] = useState(false);
  const [withdrawing, setWithdrawing] = useState<ChildMedicine>();
  const asks = reachesStudent(me, "medicine.request", child.id);
  const list = requests.data ?? [];
  return (
    <section aria-labelledby="child-medicine" className="mt-8 grid max-w-xl gap-4">
      <h2 id="child-medicine" tabIndex={-1} className="font-serif text-2xl font-bold outline-none">
        Nhờ trường cho thuốc
      </h2>
      {requests.isPending && <p className="italic text-ink-3">Đang tải…</p>}
      {requests.isError && (
        <p role="alert" className="text-destructive">
          Không tải được các yêu cầu cho thuốc. Kiểm tra mạng rồi tải lại trang.
        </p>
      )}
      {requests.data?.length === 0 && <p className="italic text-ink-3">Chưa có yêu cầu nào.</p>}
      {list.length > 0 && (
        <ul aria-label="Các yêu cầu đã gửi" className="divide-y divide-border">
          {list.slice(0, all ? undefined : SHOWN).map((request) => (
            <Request
              key={request.id}
              request={request}
              today={today}
              onWithdraw={asks ? () => setWithdrawing(request) : undefined}
            />
          ))}
        </ul>
      )}
      {!all && list.length > SHOWN && (
        <Button
          variant="quiet"
          className="justify-self-start max-sm:h-11"
          onClick={() => setAll(true)}
        >
          Xem thêm {list.length - SHOWN} yêu cầu
        </Button>
      )}
      {/* After the list: what is given today is what a family looks for first. */}
      {asks && <RequestForm child={child} today={today} onTyped={onTyped} />}
      {withdrawing && (
        <WithdrawDialog
          child={child}
          shown={shown}
          request={withdrawing}
          withdrawn={list.some((r) => r.id === withdrawing.id && r.status === "withdrawn")}
          onClose={() => setWithdrawing(undefined)}
        />
      )}
    </section>
  );
}

const rowOf = (request: ChildMedicine) => `request-${request.id}`;

/** Whether the School gives it, and why not. */
function stateOf({ withdrawn_at, in_force, from_on, to_on }: ChildMedicine, today: string) {
  if (withdrawn_at) return `Đã rút lúc ${momentText(withdrawn_at)}. Trường không cho nữa.`;
  if (to_on < today) return "Đã hết những ngày nhờ cho.";
  if (!in_force)
    return "Không còn hiệu lực: người gửi không còn là phụ huynh của trẻ nên trường không cho thuốc này. Nếu vẫn cần, gửi yêu cầu mới.";
  if (from_on > today) return "Chưa đến ngày cho.";
  return "Đang nhờ trường cho, mỗi ngày một lần.";
}

function Request({
  request,
  today,
  onWithdraw,
}: {
  request: ChildMedicine;
  today: string;
  onWithdraw?: () => void;
}) {
  const { medicine, dose, when_to_give, given, in_force, status, from_on, to_on } = request;
  const holds = in_force && from_on <= today && today <= to_on;
  return (
    <li id={rowOf(request)} className="grid gap-1 py-3 wrap-anywhere">
      <h3 className="font-semibold">{medicine}</h3>
      <p>
        Liều: {dose}
        <br />
        {when_to_give}
      </p>
      <p className="text-sm tabular-nums">{leaveDays(request)}</p>
      <p className="text-sm font-semibold">{stateOf(request, today)}</p>
      {given.map((giving) => (
        <p key={giving.id} className="text-sm whitespace-pre-line tabular-nums">
          {givenToFamily(giving)}
          {giving.note && ` ${giving.note}`}
        </p>
      ))}
      {holds && !given.some((giving) => giving.on === today) && (
        <p className="text-sm">Hôm nay: giáo viên chưa ghi là đã cho.</p>
      )}
      {onWithdraw && status === "open" && to_on >= today && (
        <Button
          variant="quiet"
          className="justify-self-start max-sm:h-11"
          aria-label={`Rút yêu cầu: ${medicine}`}
          onClick={onWithdraw}
        >
          Rút yêu cầu
        </Button>
      )}
    </li>
  );
}

function RequestForm({
  child,
  today,
  onTyped,
}: {
  child: Child;
  today: string;
  onTyped: (typed: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const form = useRef<HTMLFormElement>(null);
  const { queryKey } = childMedicineQuery(child.id);
  const [fromOn, setFromOn] = useState(today);
  const [toOn, setToOn] = useState(today);
  const [words, setWords] = useState({ medicine: "", dose: "", when_to_give: "" });
  const typed = Object.values(words).some(Boolean);
  useEffect(() => {
    onTyped(typed);
    return () => onTyped(false);
  }, [typed, onTyped]);

  const send = useMutation({
    mutationKey: medicineSendKey(child.id),
    gcTime: 0, // a refusal is told while this form stands
    mutationFn: async () => {
      const { data, response, error } = await api.POST("/api/portal/children/{id}/medicine/", {
        params: { path: { id: child.id } },
        body: {
          from_on: fromOn,
          to_on: toOn,
          medicine: words.medicine.trim(),
          dose: words.dose.trim(),
          when_to_give: words.when_to_give.trim(),
        } as ChildMedicine,
      });
      if (!data) throw requestFailure(response.status, error);
      return data;
    },
    onSuccess: () => setWords({ medicine: "", dose: "", when_to_give: "" }),
    // After a lost answer the list says whether it was sent.
    onSettled: () => void queryClient.invalidateQueries({ queryKey }),
  });
  const reading = useIsFetching({ queryKey, exact: true }) > 0;
  const busy = send.isPending || (send.isError && reading);
  useFocusRefused(form, send.error);

  const word = (name: keyof typeof words, label: string, maxLength: number) => (
    <Field id={`medicine-${name}`} label={label}>
      <Input
        id={`medicine-${name}`}
        required
        autoComplete="off"
        maxLength={maxLength}
        className="max-sm:h-11"
        value={words[name]}
        disabled={busy}
        onChange={(event) => setWords({ ...words, [name]: event.target.value })}
      />
    </Field>
  );
  return (
    <form
      ref={form}
      autoComplete="off"
      className="grid gap-4"
      onChange={() => send.isSuccess && send.reset()} // "Đã gửi" is of the one before
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) send.mutate();
      }}
    >
      <p>
        Mỗi yêu cầu được cho một lần mỗi ngày. Cần cho hai lần một ngày thì gửi hai yêu cầu, ghi rõ
        lúc cho của từng lần. Gửi rồi thì không sửa được: ghi sai thì rút và gửi lại.
      </p>
      {word("medicine", "Tên thuốc", 150)}
      {word("dose", "Liều mỗi lần", 150)}
      {word("when_to_give", "Khi nào cho", 200)}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="medicine-from" label="Từ ngày" error={fieldError(send.error, "medicine-from")}>
          <Input
            id="medicine-from"
            type="date"
            lang="vi"
            required
            min={today}
            className="max-sm:h-11"
            value={fromOn}
            disabled={busy}
            onChange={(event) => {
              setFromOn(event.target.value);
              if (toOn < event.target.value) setToOn(event.target.value);
            }}
            {...invalidProps(send.error, "medicine-from")}
          />
        </Field>
        <Field id="medicine-to" label="Đến hết ngày" error={fieldError(send.error, "medicine-to")}>
          <Input
            id="medicine-to"
            type="date"
            lang="vi"
            required
            min={fromOn || today}
            max={fromOn ? shiftDay(fromOn, 13) : undefined}
            className="max-sm:h-11"
            value={toOn}
            disabled={busy}
            onChange={(event) => setToOn(event.target.value)}
            {...invalidProps(send.error, "medicine-to")}
          />
        </Field>
      </div>
      <FormError message={formMessage(send.error)} />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button
          type="submit"
          className="h-auto min-h-9 py-1.5 whitespace-normal max-sm:min-h-11"
          disabled={busy}
        >
          Gửi yêu cầu cho {child.name}
        </Button>
        {send.isSuccess && (
          <p role="status" className="text-sm italic text-ink-3">
            Đã gửi. Giáo viên của lớp thấy yêu cầu trong những ngày đã chọn.
          </p>
        )}
      </div>
    </form>
  );
}

function WithdrawDialog({
  child,
  shown,
  request,
  withdrawn,
  onClose,
}: {
  child: Child;
  shown: boolean;
  request: ChildMedicine;
  withdrawn: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const { queryKey } = childMedicineQuery(child.id);
  const withdraw = useMutation({
    mutationFn: async () => {
      const { data, response, error } = await api.POST(
        "/api/portal/children/{id}/medicine/{medicine}/withdraw/",
        { params: { path: { id: child.id, medicine: request.id } } },
      );
      if (!data) throw requestFailure(response.status, error);
      return data;
    },
    onSuccess: (data) =>
      queryClient.setQueryData(queryKey, (list) => list?.map((r) => (r.id === data.id ? data : r))),
    onError: () => void queryClient.invalidateQueries({ queryKey }),
  });
  const reading = useIsFetching({ queryKey, exact: true }) > 0;
  const busy = withdraw.isPending || (withdraw.isError && reading);
  // By this dialog, whose answer may have been lost, or by the other Guardian.
  useEffect(() => {
    if (withdrawn) onClose();
  }, [withdrawn, onClose]);
  // With its part, by the browser's Back; one already sent stays to tell what became of it.
  const leave = useEffectEvent(() => {
    if (!withdraw.isPending) onClose();
  });
  useEffect(() => {
    if (!shown) leave();
  }, [shown]);
  const focusBack = useFocusBack(rowOf(request), "child-medicine");
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        showCloseButton={false}
        onCloseAutoFocus={focusBack}
      >
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">Rút yêu cầu cho {child.name}?</DialogTitle>
          <DialogDescription>
            Trường sẽ không cho thuốc này nữa. Rút rồi thì không mở lại được; vẫn cần thì gửi yêu
            cầu mới.
          </DialogDescription>
        </DialogHeader>
        <p className="wrap-anywhere">
          <span className="font-semibold">{request.medicine}</span>
          <br />
          Liều: {request.dose}
          <br />
          {request.when_to_give}
        </p>
        <FormError message={formMessage(withdraw.error)} />
        <DialogFooter>
          <Button variant="secondary" className="max-sm:h-11" disabled={busy} onClick={onClose}>
            Đóng
          </Button>
          <Button
            variant="destructive"
            className="max-sm:h-11"
            disabled={busy}
            onClick={() => withdraw.mutate()}
          >
            Rút yêu cầu
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
