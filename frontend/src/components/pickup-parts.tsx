import { type QueryKey, useIsFetching, useMutation, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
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
import { asForm } from "@/api/preschool";
import { FILE_REFUSED, MAX_IMAGE_BYTES } from "@/lib/content-failures";
import { useUnkeptText } from "@/lib/drafts";
import { FormFailure } from "@/lib/messages";
import { pickupFailure } from "@/lib/pickup";
import { useFocusBack } from "@/lib/use-focus-back";
import { cn } from "@/lib/utils";

/** The face of somebody on a child's list, or that there is none to see. Give it a `key` of the
 * person: a picture that is reused shows the last face until the next one has loaded. One that
 * failed is asked for again with each reading of the list (`readAt`). */
export function PersonPhoto({
  src,
  name,
  readAt,
  className,
}: {
  src?: string;
  name: string;
  readAt: number;
  className?: string;
}) {
  const [failedAt, setFailedAt] = useState<number>();
  const failed = failedAt === readAt;
  const box = cn("size-20 shrink-0 rounded-md border border-border", className);
  if (!src || failed)
    return (
      <span className={cn(box, "grid place-items-center p-1 text-center text-xs text-ink-3")}>
        {failed ? "Không tải được ảnh" : "Không có ảnh"}
      </span>
    );
  return (
    <img
      src={src}
      alt={`Ảnh của ${name}`}
      className={cn(box, "object-cover")}
      onError={() => setFailedAt(readAt)}
    />
  );
}

type Answer<T> = { data?: T; response: Response; error?: unknown };

/** A change of who may collect a child: its fields or its question (`children`), and one button.
 * It closes when the server has said yes, or when the list read again says that it is done. */
export function PickupDialog<T>({
  title,
  lead,
  label,
  describedBy,
  destructive,
  typed = false,
  queryKey,
  done = false,
  waits = false,
  blocked,
  send,
  onDone,
  onClose,
  rowId,
  otherwiseId,
  children,
}: {
  title: string;
  lead: ReactNode;
  label: string;
  /** The id of what is read back, for the button. */
  describedBy?: string;
  destructive?: boolean;
  /** Something is typed: no draft keeps it, it is of a person who does not know the app. */
  typed?: boolean;
  /** The list it changes. */
  queryKey: QueryKey;
  /** The list says so already, whoever did it. */
  done?: boolean;
  /** The list is still to be read again, as the press asked. */
  waits?: boolean;
  /** Why it cannot be done any more. */
  blocked?: string;
  /** Throws a `FormFailure` for what is refused before sending. */
  send: () => Promise<Answer<T>>;
  /** `saved`: the server's answer; none for one without a body, or one that was lost. */
  onDone: (saved?: T) => void;
  onClose: () => void;
  /** As `useFocusBack` takes them. */
  rowId: string;
  otherwiseId: string;
  children?: (error: Error | null, busy: boolean) => ReactNode;
}) {
  const queryClient = useQueryClient();
  const form = useRef<HTMLFormElement>(null);
  const mayGo = useUnkeptText(typed, "Những gì đã nhập chưa được lưu. Bỏ đi?");
  const save = useMutation({
    mutationFn: async () => {
      const { data, response, error } = await send();
      if (!response.ok) throw pickupFailure(response.status, error);
      return data;
    },
    onSuccess: (saved) => onDone(saved),
    onSettled: () => void queryClient.invalidateQueries({ queryKey }),
  });
  const reading = useIsFetching({ queryKey }) > 0;
  const busy = save.isPending || (save.isError && reading);
  const latest = useRef(onDone);
  latest.current = onDone;
  useEffect(() => {
    if (done) latest.current();
  }, [done]);
  useFocusRefused(form, save.error);
  /** After a lost answer the list says whether it was saved: while it is unread, a press reads it. */
  const press = () => {
    if (busy) return;
    const lost = save.isError && !(save.error instanceof FormFailure);
    const lists = queryClient.getQueryCache().findAll({ queryKey, type: "active" });
    const unread = lists.some(
      ({ state }) => state.status === "error" || state.fetchStatus === "paused",
    );
    if (lost && unread) void queryClient.invalidateQueries({ queryKey });
    else save.mutate();
  };
  const focusBack = useFocusBack(rowId, otherwiseId);
  const close = () => !busy && mayGo() && onClose();
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        showCloseButton={false}
        onCloseAutoFocus={focusBack}
      >
        <form
          ref={form}
          autoComplete="off"
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            press();
          }}
        >
          <DialogHeader>
            <DialogTitle className="wrap-anywhere">{title}</DialogTitle>
            <DialogDescription>{lead}</DialogDescription>
          </DialogHeader>
          {children?.(save.error, busy)}
          <FormError message={blocked ?? formMessage(save.error)} />
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              className="max-sm:h-11"
              disabled={busy}
              onClick={close}
            >
              Đóng
            </Button>
            <Button
              type="submit"
              variant={destructive ? "destructive" : "default"}
              className="max-sm:h-11"
              disabled={busy || waits || !!blocked}
              aria-describedby={describedBy}
            >
              {label}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A labelled input with the refusal of its field (`id` is the API's name of it). */
export function PickupInput({
  id,
  label,
  error,
  ...input
}: { id: string; label: string; error: Error | null } & React.ComponentProps<typeof Input>) {
  return (
    <Field id={id} label={label} error={fieldError(error, id)}>
      <Input
        id={id}
        autoComplete="off"
        className="max-sm:h-11"
        {...input}
        {...invalidProps(error, id)}
      />
    </Field>
  );
}

/** Puts somebody on a child's list, by the child's Guardian or, on a Guardian's word, by a teacher
 * (`send` says which). */
export function CollectorDialog<T>({
  child,
  firstDay,
  lead,
  send,
  ...dialog
}: {
  child: { id: number; name: string };
  /** The first day that may be chosen, and the one offered. */
  firstDay: string;
  lead: string;
  send: (form: () => FormData) => Promise<Answer<T>>;
} & Pick<
  React.ComponentProps<typeof PickupDialog<T>>,
  "queryKey" | "onDone" | "onClose" | "rowId" | "otherwiseId"
>) {
  const [words, setWords] = useState({ name: "", relation: "", phone: "" });
  const [fromOn, setFromOn] = useState(firstDay);
  const [photo, setPhoto] = useState<File>();
  const word = (id: keyof typeof words) => ({
    id,
    value: words[id],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
      setWords({ ...words, [id]: event.target.value }),
  });
  return (
    <PickupDialog
      {...dialog}
      title={`Thêm người đón ${child.name}`}
      lead={lead}
      label="Thêm vào danh sách"
      typed={!!photo || Object.values(words).some(Boolean)}
      send={() => {
        // Asked here first: the server cuts a larger upload off, which reads as a lost network.
        if (photo && photo.size > MAX_IMAGE_BYTES)
          throw new FormFailure(undefined, { photo: FILE_REFUSED.too_large! });
        return send(asForm({ ...words, from_on: fromOn, photo }));
      }}
    >
      {(error, busy) => (
        <>
          <PickupInput
            label="Họ tên"
            required
            maxLength={150}
            disabled={busy}
            error={error}
            {...word("name")}
          />
          <PickupInput
            label="Quan hệ với trẻ"
            required
            maxLength={50}
            disabled={busy}
            error={error}
            {...word("relation")}
          />
          <PickupInput
            label="Số điện thoại"
            type="tel"
            required
            maxLength={20}
            disabled={busy}
            error={error}
            {...word("phone")}
          />
          <PickupInput
            id="from_on"
            label="Được đón từ ngày"
            type="date"
            lang="vi"
            required
            min={firstDay}
            value={fromOn}
            disabled={busy}
            error={error}
            onChange={(event) => setFromOn(event.target.value)}
          />
          <PickupInput
            id="photo"
            label="Ảnh khuôn mặt (không bắt buộc; PNG, JPEG hoặc WebP, tối đa 5 MB)"
            type="file"
            accept="image/png,image/jpeg,image/webp"
            disabled={busy}
            error={error}
            onChange={(event) => setPhoto(event.target.files?.[0])}
          />
        </>
      )}
    </PickupDialog>
  );
}
