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
import { LevelRadios } from "@/components/rating-sheet";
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
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/api/client";
import { viDate } from "@/lib/attendance";
import { useUnkeptText } from "@/lib/drafts";
import {
  type Condition,
  conditionFailure,
  conditionText,
  forgetMarks,
  KINDS,
  SEEN_WHEN_READ,
  sameWords,
  type Words,
} from "@/lib/health";
import { FormFailure } from "@/lib/messages";
import { schoolClock } from "@/lib/timetable";
import { useFocusBack } from "@/lib/use-focus-back";

/** One child's conditions: where they are on the screen, how they are read again and written. The
 * School's staff and the family each have their own. */
export type ConditionsSource = {
  child: { id: number; name: string };
  list: Condition[];
  /** Of the query that holds them as `conditions`. */
  queryKey: QueryKey;
  /** Reads them now, without the wait of a query that is offline. */
  read: () => Promise<{ conditions: Condition[] }>;
  write: (
    words: Words,
    corrects: number | null,
  ) => Promise<{ data?: Condition; response: Response; error?: unknown }>;
};

/** The section that holds the list, and its heading: where the focus goes back to. */
export const CONDITIONS = "conditions";
const HEADING = `${CONDITIONS}-title`;
const rowOf = (row: Condition) => `condition-${row.id}`;

export function ConditionsSection({
  list,
  empty,
  actions,
  children,
}: {
  list: Condition[];
  /** What to say of an empty list; nothing while it is not known to be empty. */
  empty?: string;
  /** What may be done with one in force. */
  actions?: (row: Condition) => ReactNode;
  children?: ReactNode;
}) {
  return (
    <section id={CONDITIONS} aria-labelledby={HEADING} className="mt-8 grid max-w-3xl gap-3">
      <h2 id={HEADING} tabIndex={-1} className="font-serif text-2xl font-bold outline-none">
        Dị ứng, bệnh và chế độ ăn
      </h2>
      {children}
      {list.length === 0 && empty && <p className="italic text-ink-3">{empty}</p>}
      {list.length > 0 && (
        <ul className="divide-y divide-border">
          {list.map((row) => (
            <Item
              key={row.id}
              row={row}
              replaced={list.some((other) => other.corrects === row.id)}
              actions={row.ended_on === null ? actions?.(row) : undefined}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function Item({
  row,
  replaced,
  actions,
}: {
  row: Condition;
  replaced: boolean;
  actions?: ReactNode;
}) {
  const { what_to_do, from_on, proposed, ended_on, by_name, accepted_by_name } = row;
  const says = [
    `Từ ${viDate(from_on)}`,
    by_name && `${by_name} ghi`,
    accepted_by_name && accepted_by_name !== by_name && `${accepted_by_name} xác nhận`,
  ];
  return (
    <li id={rowOf(row)} className="grid gap-1 py-3 wrap-anywhere">
      <h3 className={ended_on ? "text-ink-3" : "font-semibold"}>{conditionText(row)}</h3>
      {what_to_do && <p className="whitespace-pre-line">{what_to_do}</p>}
      {proposed && !ended_on && (
        <p className="text-sm font-semibold">Phụ huynh báo, chưa xác nhận. {SEEN_WHEN_READ}</p>
      )}
      <p className="text-sm text-ink-3">{says.filter(Boolean).join(" · ")}</p>
      {ended_on && (
        <p className="text-sm font-semibold">
          {replaced ? "Đã được sửa lại" : `Hết hiệu lực từ ${viDate(ended_on)}`}
          {row.ended_by_name && ` · ${row.ended_by_name} ghi`}
        </p>
      )}
      {actions && <div className="flex flex-wrap gap-x-4">{actions}</div>}
    </li>
  );
}

const today = () => schoolClock(new Date()).day;

/** Writes a condition of one child, or with `corrects` one that takes its place. No draft keeps the
 * words: they are of a child's health, on a device that may be shared. */
export function ConditionDialog({
  source,
  corrects,
  title,
  description,
  submit,
  onClose,
}: {
  source: ConditionsSource;
  corrects?: Condition;
  title: string;
  description: string;
  submit: string;
  onClose: () => void;
}) {
  const { list, queryKey } = source;
  const queryClient = useQueryClient();
  const form = useRef<HTMLFormElement>(null);
  const known = useRef(new Set(list.map((row) => row.id)));
  // The last one sent, while nobody knows whether it was saved.
  const sent = useRef<Words>(undefined);
  const [start] = useState(() => ({
    kind: corrects?.kind ?? ("" as const),
    what: corrects?.what ?? "",
    what_to_do: corrects?.what_to_do ?? "",
    from_on: corrects?.from_on ?? today(),
  }));
  const [typed, setTyped] = useState<Omit<Words, "kind"> & { kind: Words["kind"] | "" }>(start);
  const words = { ...typed, what: typed.what.trim(), what_to_do: typed.what_to_do.trim() };
  const isTyped =
    typed.kind !== start.kind ||
    typed.what !== start.what ||
    typed.what_to_do !== start.what_to_do ||
    typed.from_on !== start.from_on;
  const mayGo = useUnkeptText(isTyped, "Những gì đã nhập chưa được lưu. Bỏ đi?");
  const isIn = (rows: Condition[]) =>
    rows.some(
      (row) => !known.current.has(row.id) && !!sent.current && sameWords(row, sent.current),
    );
  const sameAsSent = () =>
    !!sent.current && !!words.kind && sameWords(words as Words, sent.current);

  const save = useMutation({
    mutationFn: async () => {
      // The server takes the same words twice, and the class would read them twice.
      if (sent.current) {
        const read = await source.read();
        queryClient.setQueryData(queryKey, read);
        if (isIn(read.conditions)) {
          if (sameAsSent()) return undefined;
          throw new FormFailure(
            "Lần lưu trước đã thành công với nội dung cũ. Đóng lại để xem.",
            {},
          );
        }
      }
      sent.current = words as Words;
      const { data, response, error } = await source.write(words as Words, corrects?.id ?? null);
      if (response.status < 500) sent.current = undefined;
      if (!data) throw conditionFailure(response.status, error);
      return data;
    },
    onSuccess: (created) => {
      if (created)
        queryClient.setQueryData<{ conditions: Condition[] }>(
          queryKey,
          (read) =>
            read && {
              ...read,
              conditions: [
                created,
                ...read.conditions.map((row) =>
                  row.id === corrects?.id ? { ...row, ended_on: today() } : row,
                ),
              ],
            },
          { updatedAt: queryClient.getQueryState(queryKey)?.dataUpdatedAt },
        );
      onClose();
    },
    onSettled: () => {
      forgetMarks(queryClient);
      void queryClient.invalidateQueries({ queryKey });
    },
  });
  const reading = useIsFetching({ queryKey, exact: true }) > 0;
  const busy = save.isPending || (save.isError && reading);
  // Saved after all, though the answer was lost.
  const saved = save.isError && sameAsSent() && isIn(list);
  useEffect(() => {
    if (saved) onClose();
  }, [saved, onClose]);
  /** Something is missing: said here, without a request. */
  const [incomplete, setIncomplete] = useState<FormFailure>();
  const refused = incomplete ?? save.error;
  useFocusRefused(form, refused);
  const kindError = fieldError(refused, "kind");
  function submitWords() {
    if (busy) return;
    const missing = {
      ...(!words.kind && { kind: "Chọn một loại." }),
      ...(!words.what && { what: "Nhập nội dung." }),
      ...(!words.from_on && { from_on: "Chọn ngày." }),
    };
    if (Object.keys(missing).length) return setIncomplete(new FormFailure(undefined, missing));
    setIncomplete(undefined);
    save.mutate();
  }
  const focusBack = useFocusBack(corrects ? rowOf(corrects) : CONDITIONS, HEADING);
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
          noValidate
          autoComplete="off"
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            submitWords();
          }}
        >
          <DialogHeader>
            <DialogTitle className="wrap-anywhere">{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2 text-sm">
            <LevelRadios
              label="Loại"
              name="kind"
              options={KINDS}
              value={typed.kind}
              disabled={busy}
              onChange={(kind) => setTyped({ ...typed, kind: kind as Words["kind"] })}
              {...invalidProps(refused, "kind")}
            />
            {kindError && (
              <p id="kind-error" className="text-destructive">
                {kindError}
              </p>
            )}
          </div>
          <Field id="what" label="Cụ thể là gì" error={fieldError(refused, "what")}>
            <Input
              id="what"
              autoComplete="off"
              maxLength={200}
              className="max-sm:h-11"
              value={typed.what}
              disabled={busy}
              onChange={(event) => setTyped({ ...typed, what: event.target.value })}
              {...invalidProps(refused, "what")}
            />
          </Field>
          <Field id="what-to-do" label="Cần làm gì (không bắt buộc)">
            <Textarea
              id="what-to-do"
              autoComplete="off"
              maxLength={1000}
              value={typed.what_to_do}
              disabled={busy}
              onChange={(event) => setTyped({ ...typed, what_to_do: event.target.value })}
            />
          </Field>
          <Field id="from_on" label="Từ ngày" error={fieldError(refused, "from_on")}>
            <Input
              id="from_on"
              type="date"
              lang="vi"
              max={today()}
              className="w-44 max-sm:h-11"
              value={typed.from_on}
              disabled={busy}
              onChange={(event) => setTyped({ ...typed, from_on: event.target.value })}
              {...invalidProps(refused, "from_on")}
            />
          </Field>
          {words.kind && words.what && (
            <p className="border-y border-border py-3 wrap-anywhere">
              Cạnh tên trẻ sẽ ghi:{" "}
              <span className="font-semibold">
                {conditionText({ kind: words.kind, what: words.what })}
              </span>
            </p>
          )}
          <FormError message={saved ? undefined : formMessage(refused)} />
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
              className="max-sm:h-11"
              disabled={busy || (!!corrects && sameWords(words as Words, corrects))}
            >
              {submit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Accepts what a Guardian said, or ends a condition for good: whose and what are read back above
 * the button. */
export function ChangeConditionDialog({
  source,
  row,
  change,
  onClose,
}: {
  source: ConditionsSource;
  row: Condition;
  change: "accept" | "end";
  onClose: () => void;
}) {
  const { child, list, queryKey } = source;
  const queryClient = useQueryClient();
  const ends = change === "end";
  const save = useMutation({
    mutationFn: async () => {
      const { response, error } = await api.POST(
        ends ? "/api/preschool/conditions/{id}/end/" : "/api/preschool/conditions/{id}/accept/",
        { params: { path: { id: row.id } } },
      );
      if (!response.ok) throw conditionFailure(response.status, error);
      // The answer says nothing of one that a colleague put in its place meanwhile.
      const read = await source.read().catch(() => undefined);
      if (read) queryClient.setQueryData(queryKey, read);
      else
        queryClient.setQueryData<{ conditions: Condition[] }>(
          queryKey,
          (old) =>
            old && {
              ...old,
              conditions: old.conditions.map((one) =>
                one.id !== row.id
                  ? one
                  : { ...one, ...(ends ? { ended_on: today() } : { proposed: false }) },
              ),
            },
          { updatedAt: queryClient.getQueryState(queryKey)?.dataUpdatedAt },
        );
      if (!read) void queryClient.invalidateQueries({ queryKey });
    },
    onError: () => void queryClient.invalidateQueries({ queryKey }),
    onSettled: () => forgetMarks(queryClient),
  });
  const reading = useIsFetching({ queryKey, exact: true }) > 0;
  const busy = save.isPending || (save.isError && reading);

  // As last read: changed by this dialog, whose answer may have been lost, or by a colleague.
  const now = list.find((one) => one.id === row.id);
  const instead = list.find((one) => one.corrects === row.id);
  const over = !!now?.ended_on;
  const done = ends ? over && !instead : !!now && !now.proposed && !over;
  useEffect(() => {
    if (done) onClose();
  }, [done, onClose]);
  let warning: string | undefined;
  if (instead)
    warning = `Người khác vừa sửa ghi nhận này. ${instead.ended_on ? "Đóng lại để xem." : `Bản mới vẫn còn hiệu lực: ${conditionText(instead)}.`}`;
  else if (over && !ends) warning = "Người khác vừa kết thúc ghi nhận này. Đóng lại để xem.";
  const focusBack = useFocusBack(rowOf(row), HEADING);
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        showCloseButton={false}
        onCloseAutoFocus={focusBack}
      >
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">
            {ends ? "Kết thúc ghi nhận của" : "Xác nhận cho"} {child.name}?
          </DialogTitle>
          <DialogDescription>
            {ends
              ? "Từ hôm nay ghi nhận này không còn hiện cạnh tên trẻ khi lớp cho ăn và cho thuốc. Không mở lại được; ghi nhầm chữ thì đóng lại rồi bấm Sửa."
              : "Phụ huynh đã báo điều này. Xác nhận khi trường đã hỏi lại phụ huynh hoặc đã xem giấy tờ."}
          </DialogDescription>
        </DialogHeader>
        <div className="border-y border-border py-3 wrap-anywhere">
          <p className="text-lg font-semibold">{conditionText(row)}</p>
          {row.what_to_do && <p className="whitespace-pre-line">{row.what_to_do}</p>}
        </div>
        <FormError message={warning ?? (done ? undefined : formMessage(save.error))} />
        <DialogFooter>
          <Button variant="secondary" className="max-sm:h-11" disabled={busy} onClick={onClose}>
            Đóng
          </Button>
          <Button
            variant={ends ? "destructive" : "default"}
            className="max-sm:h-11"
            disabled={busy || !!warning}
            onClick={() => save.mutate()}
          >
            {ends ? "Kết thúc ghi nhận này" : "Xác nhận"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
