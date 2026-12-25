import { useIsFetching, useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "@/api/client";
import { type HealthNote, type LogSheet, logQuery, readLog } from "@/api/preschool";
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
import { Textarea } from "@/components/ui/textarea";
import { viDate } from "@/lib/attendance";
import { noteFailure } from "@/lib/day-log";
import { useUnkeptText } from "@/lib/drafts";
import { FormFailure } from "@/lib/messages";
import { hhmm, schoolClock } from "@/lib/timetable";
import { useFocusBack } from "@/lib/use-focus-back";

/** The health notes of a child on a day, in the order of the day. One put right stays, marked;
 * with `onCorrect`, those that stand can be. */
export function HealthNotes({
  notes,
  name,
  onCorrect,
}: {
  notes: HealthNote[];
  name: string;
  onCorrect?: (note: HealthNote) => void;
}) {
  if (notes.length === 0) return null;
  return (
    <ul aria-label={`Sức khỏe, ${name}`} className="grid gap-1 border-l-2 border-foreground pl-3">
      {notes.map((note) => (
        <li key={note.id} className="text-sm">
          <p className="wrap-anywhere whitespace-pre-line">
            <span className="font-semibold tabular-nums">{hhmm(note.time)}</span> {note.text}
          </p>
          <p className="text-ink-3">
            {note.by_name} ghi
            {note.corrects !== null && " · Ghi lại cho đúng"}
            {note.corrected && (
              <span className="font-semibold text-foreground"> · Đã được sửa lại</span>
            )}
            {onCorrect && !note.corrected && (
              <Button
                type="button"
                variant="quiet"
                className="ml-2 max-sm:h-11"
                aria-label={`Sửa ghi nhận lúc ${hhmm(note.time)}, ${name}`}
                onClick={() => onCorrect(note)}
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

const notesOf = (sheet: LogSheet, child: number) =>
  sheet.students.find((s) => s.id === child)?.health_notes ?? [];

/** Writes a health note of one child, or one that puts `corrects` right. No draft keeps the text:
 * it is of a child's health, on a device that is shared. */
export function HealthNoteDialog({
  rowId,
  otherwiseId,
  child,
  corrects,
  sheet,
  onClose,
}: {
  /** Where the focus goes back to, as `useFocusBack` takes it. */
  rowId: string;
  otherwiseId: string;
  child: { id: number; name: string };
  corrects?: HealthNote;
  sheet: LogSheet;
  onClose: () => void;
}) {
  const { school_class: classId, class_name, on } = sheet;
  const queryClient = useQueryClient();
  const { queryKey } = logQuery(classId, on);
  const form = useRef<HTMLFormElement>(null);
  const known = useRef(new Set(notesOf(sheet, child.id).map((note) => note.id)));
  // The last one sent, while nobody knows whether it was saved.
  const sent = useRef<{ time: string; text: string }>(undefined);
  const [isToday] = useState(() => schoolClock(new Date()).day === on);
  const [time, setTime] = useState(() =>
    corrects ? hhmm(corrects.time) : isToday ? schoolClock(new Date()).time : "",
  );
  const [text, setText] = useState(corrects?.text ?? "");
  const mayGo = useUnkeptText(
    text !== (corrects?.text ?? ""),
    "Ghi nhận sức khỏe này chưa lưu. Bỏ những gì đã nhập?",
  );

  /** The note sent without an answer is in what was read: it was saved. */
  const isIn = (read: LogSheet) =>
    notesOf(read, child.id).some(
      (note) =>
        !known.current.has(note.id) &&
        note.text === sent.current?.text &&
        hhmm(note.time) === sent.current.time,
    );
  const sameAsSent = () => sent.current?.text === text.trim() && sent.current.time === time;
  const save = useMutation({
    mutationFn: async () => {
      const missing = {
        ...(!time && { time: "Nhập giờ." }),
        ...(!text.trim() && { text: "Nhập nội dung." }),
      };
      if (Object.keys(missing).length) throw new FormFailure(undefined, missing);
      // The server takes the same note twice, and the family would read it twice.
      if (sent.current) {
        const read = await readLog(classId, on);
        queryClient.setQueryData(queryKey, read);
        if (isIn(read)) {
          if (sameAsSent()) return undefined;
          throw new FormFailure(
            "Lần lưu trước đã thành công với nội dung cũ. Đóng lại rồi bấm Sửa ở ghi nhận đó.",
            {},
          );
        }
      }
      sent.current = { time, text: text.trim() };
      const { data, response, error } = await api.POST(
        "/api/preschool/students/{id}/health-notes/",
        {
          params: { path: { id: child.id } },
          body: { on, time, text: text.trim(), corrects: corrects?.id ?? null } as HealthNote,
        },
      );
      if (response.status < 500) sent.current = undefined;
      if (!data) throw noteFailure(response.status, error);
      return data;
    },
    onSuccess: (created) => {
      if (created)
        queryClient.setQueryData(
          queryKey,
          (read) =>
            read && {
              ...read,
              students: read.students.map((s) =>
                s.id !== child.id
                  ? s
                  : {
                      ...s,
                      health_notes: [
                        ...s.health_notes.map((note) =>
                          note.id === created.corrects ? { ...note, corrected: true } : note,
                        ),
                        created,
                      ],
                    },
              ),
            },
          // The rest of the sheet, with the children's allergies, was not read again.
          { updatedAt: queryClient.getQueryState(queryKey)?.dataUpdatedAt },
        );
      onClose();
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey }),
  });
  const reading = useIsFetching({ queryKey, exact: true }) > 0;
  const busy = save.isPending || (save.isError && reading);
  // Saved after all, though the answer was lost.
  const saved = save.isError && sameAsSent() && isIn(sheet);
  useEffect(() => {
    if (saved) onClose();
  }, [saved, onClose]);
  useFocusRefused(form, save.error);

  const unchanged =
    !!corrects && time === hhmm(corrects.time) && text.trim() === corrects.text.trim();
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
          noValidate
          autoComplete="off"
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) save.mutate();
          }}
        >
          <DialogHeader>
            <DialogTitle className="wrap-anywhere">
              {corrects ? "Sửa ghi nhận sức khỏe của" : "Ghi sức khỏe của"} {child.name}
            </DialogTitle>
            <DialogDescription>
              Lớp {class_name}, ngày {viDate(on)}
              {!isToday && ", không phải hôm nay"}. Phụ huynh thấy ngay khi lưu.{" "}
              {corrects
                ? "Bản cũ vẫn còn, kèm chữ đã được sửa lại."
                : "Đã lưu thì không xóa được, chỉ ghi lại cho đúng."}
            </DialogDescription>
          </DialogHeader>
          <Field id="time" label="Giờ" error={fieldError(save.error, "time")}>
            <Input
              id="time"
              type="time"
              autoComplete="off"
              className="w-32 tabular-nums max-sm:h-11"
              value={time}
              disabled={busy}
              onChange={(event) => setTime(event.target.value)}
              {...invalidProps(save.error, "time")}
            />
          </Field>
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
          <FormError message={saved ? undefined : formMessage(save.error)} />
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
            <Button type="submit" className="max-sm:h-11" disabled={busy || unchanged}>
              Lưu, phụ huynh thấy ngay
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
