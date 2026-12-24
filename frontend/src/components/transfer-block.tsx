import { useIsFetching, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { api } from "@/api/client";
import { type Child, type ChildTransferConsent, childTransferConsentsQuery } from "@/api/portal";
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
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { reachesStudent } from "@/lib/capabilities";
import { DRF_DENIED } from "@/lib/grades";
import { FormFailure, refusal } from "@/lib/messages";
import { sentDay } from "@/lib/notices";

const MAX_SCHOOL = 200;

/** A refused consent or withdrawal in Vietnamese. */
function consentFailure(status: number, body: unknown): Error {
  const refused = body as { detail?: string; constraint?: string[] } | undefined;
  if (status === 404 || (status === 403 && refused?.detail === DRF_DENIED))
    return new FormFailure("Bạn không còn quyền với việc này. Tải lại trang để xem.", {});
  if (status !== 400) return refusal(status, body, "");
  return new FormFailure(undefined, {
    to_school: refused?.constraint?.includes("transferconsent_one_in_force")
      ? "Đã có đồng ý gửi học bạ đến trường này, xem ở danh sách bên dưới. Nếu đồng ý đó không còn hiệu lực, bấm “Rút lại” rồi đồng ý lại."
      : `Cần nhập tên trường, tối đa ${MAX_SCHOOL} ký tự.`,
  });
}

/** A write to the child's consents, held after a failure until the list is read again: its answer
 * may be lost. A paused read (offline) does not hold. */
function useConsentWrite<T>(
  child: Child,
  write: (
    input: T,
  ) => Promise<{ data?: ChildTransferConsent; error?: unknown; response: Response }>,
  onSaved: () => void,
) {
  const queryClient = useQueryClient();
  const { queryKey } = childTransferConsentsQuery(child.id);
  // Set at the press: the screen knows of the write only a moment later.
  const sending = useRef(false);
  const save = useMutation({
    mutationFn: async (input: T) => {
      const { data, response, error } = await write(input);
      if (!data) throw consentFailure(response.status, error);
      return data;
    },
    onSuccess: async (data) => {
      // A read sent before the write must not land on top of its answer, nor a failed one hide it.
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, (list = []) =>
        list.some((c) => c.id === data.id)
          ? list.map((c) => (c.id === data.id ? data : c))
          : [data, ...list],
      );
      onSaved();
    },
    onSettled: () => {
      sending.current = false;
      void queryClient.invalidateQueries({ queryKey });
    },
  });
  const reading = useIsFetching({ queryKey, exact: true }) > 0;
  const busy = save.isPending || (save.isError && reading);
  const send = (input: T) => {
    if (busy || sending.current) return;
    sending.current = true;
    save.mutate(input);
  };
  return { save, busy, send };
}

/** Chuyển học bạ, for a child the member may consent for: a linked Guardian, or the student from
 * the day they turn 18. */
export function TransferBlock({ child }: { child: Child }) {
  const { data: me } = useQuery(meQuery);
  if (!me || !reachesStudent(me, "transfer_consent.give", child.id)) return null;
  return <Transfer child={child} />;
}

function Transfer({ child }: { child: Child }) {
  const consents = useQuery(childTransferConsentsQuery(child.id));
  return (
    <section aria-labelledby="transfer" className="mt-8 grid max-w-xl gap-4">
      <h2 id="transfer" className="font-serif text-2xl font-bold">
        Chuyển học bạ
      </h2>
      <p>
        Khi học sinh chuyển trường, nhà trường chỉ gửi học bạ sang trường mới nếu phụ huynh, hoặc
        học sinh từ đủ 18 tuổi, đồng ý. Đọc các điều sau trước khi đồng ý:
      </p>
      <dl className="grid gap-3 [&_dt]:font-semibold">
        <div>
          <dt>Gửi gì</dt>
          <dd>
            Các học bạ trường đã phát hành cho {child.name}, kể cả học bạ phát hành sau ngày bạn
            đồng ý. Mỗi học bạ là một tệp PDF và một tệp XML, trong đó có họ tên, ngày sinh, giới
            tính, mã học sinh, số định danh, điểm, nhận xét, số buổi nghỉ và kết quả năm học.
          </dd>
        </div>
        <div>
          <dt>Gửi cho ai</dt>
          <dd>
            Chỉ trường bạn ghi tên dưới đây. Nhà trường tự giao tệp cho trường đó. Trường mới không
            xem được gì khác ở trường này.
          </dd>
        </div>
        <div>
          <dt>Rút lại thế nào</dt>
          <dd>
            Bấm “Rút lại” ở danh sách bên dưới. Từ lúc đó nhà trường không tạo hay tải được gói học
            bạ cho trường đó nữa, nhưng không lấy lại được tệp đã giao. Phụ huynh nào, hoặc học sinh
            từ đủ 18 tuổi, cũng rút lại được, kể cả đồng ý do người khác cho.
          </dd>
        </div>
      </dl>
      <ConsentForm child={child} given={consents.data} />
      {consents.isPending && <p className="italic text-ink-3">Đang tải…</p>}
      {consents.isError && (
        <p role="alert" className="text-destructive">
          Không tải được các đồng ý đã cho. Kiểm tra mạng rồi tải lại trang.
        </p>
      )}
      {consents.data?.length === 0 && <p className="italic text-ink-3">Chưa có đồng ý nào.</p>}
      {!!consents.data?.length && (
        <ul aria-label="Các đồng ý đã cho" className="divide-y divide-border">
          {consents.data.map((consent) => (
            <Given key={consent.id} child={child} consent={consent} />
          ))}
        </ul>
      )}
    </section>
  );
}

function ConsentForm({ child, given }: { child: Child; given?: ChildTransferConsent[] }) {
  const form = useRef<HTMLFormElement>(null);
  const [typed, setTyped] = useState("");
  // The School that was agreed to, so that another name needs its own agreement.
  const [agreed, setAgreed] = useState<string>();
  const school = typed.trim();
  const agrees = !!school && agreed === school;

  const { save, busy, send } = useConsentWrite(
    child,
    (to_school: string) =>
      api.POST("/api/portal/children/{id}/transfer-consents/", {
        params: { path: { id: child.id } },
        // The read-only fields are in the request type; the server ignores them.
        body: { to_school } as ChildTransferConsent,
      }),
    () => {
      setTyped("");
      setAgreed(undefined);
    },
  );
  useFocusRefused(form, save.error);
  const recorded = given?.some((c) => c.id === save.data?.id && !c.withdrawn_at);

  return (
    <form
      ref={form}
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (agrees) send(school);
      }}
    >
      <Field id="to_school" label="Tên trường mới" error={fieldError(save.error, "to_school")}>
        <Input
          id="to_school"
          required
          maxLength={MAX_SCHOOL}
          value={typed}
          readOnly={busy}
          onChange={(event) => setTyped(event.target.value)}
          {...invalidProps(save.error, "to_school")}
        />
      </Field>
      <div className="flex items-start gap-3">
        <Checkbox
          id="transfer-agrees"
          className="mt-1"
          checked={agrees}
          disabled={busy || !school}
          onCheckedChange={(on) => setAgreed(on === true ? school : undefined)}
        />
        <label htmlFor="transfer-agrees" className="wrap-anywhere">
          Tôi đồng ý để nhà trường gửi học bạ của {child.name} cho{" "}
          {school ? <strong>{school}</strong> : "trường ghi ở trên"}.
        </label>
      </div>
      <FormError message={formMessage(save.error)} />
      <div className="flex flex-wrap items-center gap-4">
        <Button type="submit" disabled={busy || !agrees}>
          Đồng ý
        </Button>
        {/* Always there, so that it is read out. */}
        <p role="status" className="text-sm italic text-ink-3 empty:sr-only">
          {recorded && "Đã ghi nhận đồng ý. Nhà trường sẽ chuẩn bị học bạ."}
        </p>
      </div>
    </form>
  );
}

/** Why a consent does or does not count now, in words. */
function stateOf({ withdrawn_at, in_force }: ChildTransferConsent) {
  if (withdrawn_at) return `Đã rút lại ngày ${sentDay(withdrawn_at)}`;
  return in_force
    ? "Đang có hiệu lực"
    : "Hiện không có hiệu lực, vì người đồng ý không còn quyền đồng ý cho học sinh này. Nếu vẫn cần gửi, bấm “Rút lại” rồi đồng ý lại";
}

function Given({ child, consent }: { child: Child; consent: ChildTransferConsent }) {
  const item = useRef<HTMLLIElement>(null);
  const { save, busy, send } = useConsentWrite(
    child,
    () =>
      api.POST("/api/portal/children/{id}/transfer-consents/{consent}/withdraw/", {
        params: { path: { id: child.id, consent: consent.id } },
      }),
    () => item.current?.focus(), // the button pressed is gone
  );
  return (
    <li
      ref={item}
      tabIndex={-1}
      aria-label={consent.to_school}
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3 outline-none"
    >
      <div className="min-w-0 flex-1 basis-56">
        <p className="font-semibold wrap-anywhere">{consent.to_school}</p>
        <p className="text-sm text-ink-3 tabular-nums">Đồng ý ngày {sentDay(consent.given_at)}</p>
        <p className="text-sm tabular-nums">{stateOf(consent)}.</p>
      </div>
      {!consent.withdrawn_at && (
        <Button
          variant="secondary"
          // Not `disabled`: it would drop the keyboard focus.
          aria-disabled={busy || undefined}
          className="aria-disabled:opacity-50"
          aria-label={`Rút lại: ${consent.to_school}`}
          onClick={() => send(undefined)}
        >
          Rút lại
        </Button>
      )}
      {save.isError && (
        <div className="basis-full">
          <FormError message={formMessage(save.error)} />
        </div>
      )}
    </li>
  );
}
