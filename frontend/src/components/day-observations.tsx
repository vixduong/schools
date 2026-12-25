import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { api } from "@/api/client";
import {
  type Domain,
  dayNotesQuery,
  NOTES_KEY,
  type Observation,
  readChildNotes,
} from "@/api/observation";
import type { DaySheet } from "@/api/preschool";
import { meQuery } from "@/api/queries";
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
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { shiftDay, viDate } from "@/lib/attendance";
import { writesClass } from "@/lib/capabilities";
import { useUnkeptText } from "@/lib/drafts";
import { FormFailure } from "@/lib/messages";
import { DOMAINS, domainNames, observationFailure } from "@/lib/observation";
import { useFocusBack } from "@/lib/use-focus-back";

type Child = { id: number; name: string };
const rowOf = (child: Child) => `observed-${child.id}`;
const LIST = "observed";

/** What the teachers noted of the children of a Preschool class on a day, a row per child. */
export function DayObservations({ sheet, today }: { sheet: DaySheet; today: string }) {
  const { school_class: classId, on, students } = sheet;
  const { data: me } = useSuspenseQuery(meQuery);
  const notes = useQuery(dayNotesQuery(classId, on));
  const [writing, setWriting] = useState<{ child: Child; mending?: Observation }>();
  const writes =
    writesClass(me, "observation.write", classId) && on <= today && on >= shiftDay(today, -7);
  const unread = notes.isError || notes.isPaused; // offline a read waits, and says nothing
  return (
    <div className="grid max-w-3xl gap-4">
      <p>
        <Link
          to="/classes/$classId/stages"
          params={{ classId: String(classId) }}
          className="underline underline-offset-4"
        >
          Đánh giá theo giai đoạn
        </Link>
      </p>
      {notes.isPending && !unread && <p className="italic text-ink-3">Đang tải các quan sát…</p>}
      {unread && (
        <p role="alert" className="text-destructive">
          Không tải được các quan sát. Kiểm tra mạng rồi tải lại trang.
        </p>
      )}
      {students.length === 0 && (
        <p className="italic text-ink-3">Lớp chưa có trẻ nào vào ngày này.</p>
      )}
      <ol
        id={LIST}
        tabIndex={-1}
        aria-label="Quan sát từng trẻ"
        className="divide-y divide-border outline-none"
      >
        {students.map((child) => (
          <li key={child.id} id={rowOf(child)} aria-label={child.name} className="grid gap-2 py-3">
            <div className="flex flex-wrap items-center justify-between gap-x-4">
              <p className="min-w-0 font-semibold wrap-anywhere">{child.name}</p>
              {writes && (
                <Button
                  variant="quiet"
                  className="max-sm:h-11"
                  aria-label={`Ghi quan sát, ${child.name}`}
                  onClick={() => setWriting({ child })}
                >
                  Ghi quan sát
                </Button>
              )}
            </div>
            <Notes
              notes={notes.data?.filter((note) => note.student === child.id)}
              none={
                on === today
                  ? "Chưa có quan sát nào"
                  : // The class's list leaves out a child who has changed class since.
                    "Không có quan sát nào bạn đọc được"
              }
              onMend={writes ? (mending) => setWriting({ child, mending }) : undefined}
            />
          </li>
        ))}
      </ol>
      {writing && (
        <NoteDialog
          {...writing}
          sheet={sheet}
          today={today}
          onClose={() => setWriting(undefined)}
        />
      )}
    </div>
  );
}

/** Who may read a note, in words. */
export const readersOf = ({ for_family }: Pick<Observation, "for_family">) =>
  for_family ? (
    <span className="font-semibold whitespace-nowrap text-foreground">Phụ huynh đọc được</span>
  ) : (
    <span className="whitespace-nowrap">Chỉ trong trường</span>
  );

function Notes({
  notes,
  none,
  onMend,
}: {
  /** None when they are not read. */
  notes?: Observation[];
  /** What is said when there are none to read. */
  none: string;
  onMend?: (note: Observation) => void;
}) {
  if (!notes) return null;
  if (notes.length === 0) return <p className="text-sm italic text-ink-3">{none}</p>;
  return (
    <ul className="grid gap-3 text-sm">
      {notes.map((note) => (
        <li key={note.id}>
          <p className="font-semibold">{domainNames(note.domains)}</p>
          <p className="wrap-anywhere whitespace-pre-line">{note.text}</p>
          <p className="text-ink-3">
            {note.by_name} ghi · {readersOf(note)}
            {onMend && note.can_edit && (
              <Button
                variant="quiet"
                className="ml-2 max-sm:h-11"
                aria-label={`Sửa quan sát của ${note.student_name}: ${note.text.slice(0, 40)}`}
                onClick={() => onMend(note)}
              >
                Sửa
              </Button>
            )}
          </p>
        </li>
      ))}
    </ul>
  );
}

type Words = Pick<Observation, "domains" | "text" | "for_family">;
const sameWords = (a: Words, b: Words) =>
  a.text === b.text &&
  a.for_family === b.for_family &&
  domainNames(a.domains) === domainNames(b.domains);

/** Writes a note of one child on the day of the page, or changes `mending`. No draft keeps the
 * text: it is of a child, on a device that is shared. */
function NoteDialog({
  child,
  mending,
  sheet: { class_name, on },
  today,
  onClose,
}: {
  child: Child;
  mending?: Observation;
  sheet: DaySheet;
  today: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const form = useRef<HTMLFormElement>(null);
  const [domains, setDomains] = useState<Domain[]>(mending?.domains ?? []);
  const [text, setText] = useState(mending?.text ?? "");
  const [forFamily, setForFamily] = useState(mending?.for_family ?? false);
  const mayGo = useUnkeptText(
    !sameWords(
      { domains, text, for_family: forFamily },
      mending ?? { domains: [], text: "", for_family: false },
    ),
    "Quan sát này chưa lưu. Bỏ những gì đã nhập?",
  );
  // The last new one sent, while nobody knows whether it was saved.
  const sent = useRef<Words>(undefined);
  const words: Words = {
    domains: DOMAINS.map(({ code }) => code).filter((code) => domains.includes(code)),
    text: text.trim(),
    for_family: forFamily,
  };

  const save = useMutation({
    mutationFn: async () => {
      const missing = {
        ...(!words.domains.length && { domains: "Chọn ít nhất một lĩnh vực." }),
        ...(!words.text && { text: "Nhập nội dung." }),
      };
      if (Object.keys(missing).length) throw new FormFailure(undefined, missing);
      if (mending) {
        const { data, response, error } = await api.PUT("/api/preschool/observations/{id}/", {
          params: { path: { id: mending.id } },
          body: words,
        });
        if (!data) throw observationFailure(response.status, error);
        return;
      }
      // The server takes the same note twice, and the family would read it twice.
      if (sent.current) {
        const { current: before } = sent;
        const there = await readChildNotes(child.id, on, on);
        if (there.some((note) => note.can_edit && sameWords(note, before))) {
          if (sameWords(words, before)) return;
          throw new FormFailure(
            "Lần trước đã lưu với nội dung cũ. Đóng lại rồi bấm Sửa ở quan sát đó.",
            {},
          );
        }
      }
      sent.current = words;
      const { data, response, error } = await api.POST(
        "/api/preschool/students/{id}/observations/",
        { params: { path: { id: child.id } }, body: { on, ...words } as Observation },
      );
      if (response.status < 500) sent.current = undefined;
      if (!data) throw observationFailure(response.status, error);
    },
    onSuccess: onClose,
    onSettled: () => void queryClient.invalidateQueries({ queryKey: NOTES_KEY }),
  });
  const busy = save.isPending;
  useFocusRefused(form, save.error);
  const focusBack = useFocusBack(rowOf(child), LIST);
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
          className="grid min-w-0 gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) save.mutate();
          }}
        >
          <DialogHeader>
            <DialogTitle className="wrap-anywhere">
              {mending ? "Sửa quan sát của" : "Ghi quan sát của"} {child.name}
            </DialogTitle>
            <DialogDescription>
              Lớp {class_name}, ngày {viDate(on)}
              {on !== today && ", không phải hôm nay"}. Sửa được đến hết ngày{" "}
              {viDate(shiftDay(on, 7))}, không xóa được.
            </DialogDescription>
          </DialogHeader>
          <fieldset
            disabled={busy}
            className="grid gap-2"
            {...(fieldError(save.error, "domains") && { "aria-describedby": "domains-error" })}
          >
            <legend className="mb-2 text-sm font-semibold">Lĩnh vực</legend>
            {DOMAINS.map(({ code, name }) => (
              <div key={code} className="flex items-center gap-2 max-sm:min-h-11">
                <Checkbox
                  id={`domain-${code}`}
                  checked={domains.includes(code)}
                  onCheckedChange={(checked) =>
                    setDomains((current) => [
                      ...current.filter((one) => one !== code),
                      ...(checked === true ? [code] : []),
                    ])
                  }
                  {...invalidProps(save.error, "domains")}
                />
                <label htmlFor={`domain-${code}`}>{name}</label>
              </div>
            ))}
            {fieldError(save.error, "domains") && (
              <p id="domains-error" className="text-sm text-destructive">
                {fieldError(save.error, "domains")}
              </p>
            )}
          </fieldset>
          <Field id="text" label="Nội dung" error={fieldError(save.error, "text")}>
            <Textarea
              id="text"
              autoComplete="off"
              maxLength={1000}
              value={text}
              disabled={busy}
              onChange={(event) => setText(event.target.value)}
              {...invalidProps(save.error, "text")}
            />
          </Field>
          <div className="grid gap-2">
            <p className="text-sm font-semibold">Ai đọc được</p>
            <LevelRadios
              label="Ai đọc được"
              name="for-family"
              options={[
                { value: "no", label: "Chỉ trong trường" },
                { value: "yes", label: "Cả phụ huynh" },
              ]}
              value={forFamily ? "yes" : "no"}
              disabled={busy}
              onChange={(value) => setForFamily(value === "yes")}
            />
            <p className="text-sm wrap-anywhere">
              {forFamily
                ? `Phụ huynh của ${child.name} đọc được ngay khi lưu.`
                : "Phụ huynh không đọc được. Giáo viên chủ nhiệm và ban giám hiệu đọc được."}
              {mending?.for_family && !forFamily && " Phụ huynh có thể đã đọc bản trước."}
            </p>
          </div>
          <FormError message={formMessage(save.error)} />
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
              disabled={busy || (!!mending && sameWords(words, mending))}
            >
              {forFamily ? "Lưu, phụ huynh thấy ngay" : "Lưu, chỉ trong trường"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
