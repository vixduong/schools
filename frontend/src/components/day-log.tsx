import {
  useIsFetching,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "@/api/client";
import {
  dayMedicineQuery,
  type HealthNote,
  type LogSheet,
  type LogStudent,
  logQuery,
} from "@/api/preschool";
import { meQuery } from "@/api/queries";
import { Field, FormError, formMessage } from "@/components/auth-page";
import { ConflictChoice, DraftBanner, GoneNote } from "@/components/draft-controls";
import { HealthMarks } from "@/components/health-marks";
import { HealthNoteDialog, HealthNotes } from "@/components/health-notes";
import { type Edits, keyOf, LevelRadios, studentsIn } from "@/components/rating-sheet";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { viDate } from "@/lib/attendance";
import {
  BLANK_LOG,
  CHOICES,
  isBlank,
  LOG_PARTS,
  type LogPart,
  type LogValues,
  logFailure,
  logText,
  napText,
  NOTE_LABEL,
  partText,
  SENT_MEANWHILE,
  SentMeanwhile,
  textOf,
  withText,
} from "@/lib/day-log";
import {
  confirmDraft,
  logDraftKey,
  readDraft,
  useDraftedEdits,
  useGoneStudents,
} from "@/lib/drafts";
import { momentOn } from "@/lib/medicine";
import { FormFailure } from "@/lib/messages";
import { schoolClock } from "@/lib/timetable";
import { cn } from "@/lib/utils";

/** The daily log of a Preschool class, once `dayQuery` said that the class is one. `notes`: the
 * member may write a health note, and the day is open. */
export function DayLog({
  classId,
  on,
  today,
  notes,
}: {
  classId: number;
  on: string;
  today: string;
  notes: boolean;
}) {
  const log = useQuery(logQuery(classId, on));
  const unread = log.isError || log.isPaused; // offline a read waits, and says nothing
  if (log.isPending && !unread) return <p className="italic text-ink-3">Đang tải nhật ký…</p>;
  if (!log.data)
    return (
      <p role="alert" className="text-destructive">
        Không mở được nhật ký. Kiểm tra mạng rồi tải lại trang.
      </p>
    );
  return <Sheet sheet={log.data} unread={unread} today={today} notes={notes} />;
}

/** What is typed in one field of a child's log, kept in a draft as text: over which text of the
 * server, and whether the family already saw the log then. */
type Typed = { value: string; was: string; sent: boolean };
const typedIn = (edits: Edits, student: LogStudent, part: LogPart) => {
  const edit = edits[keyOf(student.id, part)];
  return edit && (JSON.parse(edit.text) as Typed);
};
const savedText = (student: LogStudent, part: LogPart) => textOf(student.log ?? BLANK_LOG, part);
const rowOf = (student: LogStudent) => `log-${student.id}`;
const isPresent = (student: LogStudent) => student.attendance === "present";
const isAbsent = (student: LogStudent) => !!student.attendance && !isPresent(student);

/** "3 trẻ chưa ghi gì: An, Bình, Cún."; a long list is only counted. */
const counted = (children: LogStudent[], what: string) =>
  `${children.length} trẻ ${what}${children.length <= 5 ? `: ${children.map((c) => c.name).join(", ")}` : ""}.`;

/** The log of the day, a row per present child. A row shows the server's log with what is typed
 * over it, field by field, so that two teachers of a class write beside each other. */
function Sheet({
  sheet,
  unread,
  today,
  notes,
}: {
  sheet: LogSheet;
  /** The last try to read it did not work. */
  unread: boolean;
  today: string;
  notes: boolean;
}) {
  const { school_class: classId, on, students, sent, can_write: editable } = sheet;
  const queryClient = useQueryClient();
  const { data: me } = useSuspenseQuery(meQuery);
  const { queryKey } = logQuery(classId, on);
  const draftId = logDraftKey(me.account.id, classId, on);
  const list = useRef<HTMLOListElement>(null);
  const sentNote = useRef<HTMLParagraphElement>(null);
  const [savedAt, setSavedAt] = useState<string>();
  const [asking, setAsking] = useState(false);
  const [warned, setWarned] = useState(false); // that a save now publishes
  const [noting, setNoting] = useState<{ child: LogStudent; corrects?: HealthNote }>();
  /** What was last set for the whole class, by field, while the class is the same: for a child who
   * comes, the same tap is needed again. */
  const [forAll, setForAll] = useState<Partial<Record<LogPart, string>>>({});
  const present = students
    .filter(isPresent)
    .map((s) => s.id)
    .join();
  const [setFor, setSetFor] = useState(present);
  if (present !== setFor) {
    setSetFor(present);
    setForAll({});
  }
  /** The children whose field the class's taps filled, and nobody has set by hand since. */
  const [filled, setFilled] = useState<Partial<Record<LogPart, number[]>>>({});
  const byHand = (student: LogStudent, parts: LogPart[]) =>
    setFilled((current) => ({
      ...current,
      ...Object.fromEntries(
        parts.map((part) => [part, current[part]?.filter((id) => id !== student.id)]),
      ),
    }));

  /** Whether the family sees at once what is saved for the child. */
  const isSeen = (student: LogStudent) => !!sent || !!student.log?.sent;
  /** Whether the server already says what is typed: a lost answer may have been saved. */
  const settled = (student: LogStudent, part: LogPart, edits: Edits) =>
    typedIn(edits, student, part)?.value === savedText(student, part);
  const settledKeys = (edits: Edits) =>
    students.flatMap((s) =>
      LOG_PARTS.filter((part) => settled(s, part, edits)).map((part) => keyOf(s.id, part)),
    );
  const { edits, setEdits, pending, setPending } = useDraftedEdits({
    draftId,
    editable,
    openParts: () => {
      const done = new Set(settledKeys(readDraft(draftId) ?? {}));
      const keys = students.flatMap((s) => LOG_PARTS.map((part) => keyOf(s.id, part)));
      return new Set(keys.filter((key) => !done.has(key)));
    },
    leaveMessage: (typed) =>
      `Còn nhật ký của ${studentsIn(typed).size} trẻ chưa lưu. Những gì đã nhập còn trong bản nháp trên máy này, nhưng chưa được lưu. Rời trang?`,
  });
  const [gone, setGone] = useGoneStudents({ students, edits, setEdits, editable });
  const drop = (keys: string[]) =>
    setEdits((current) =>
      Object.fromEntries(Object.entries(current).filter(([key]) => !keys.includes(key))),
    );
  useEffect(() => {
    const done = settledKeys(edits);
    if (done.length) drop(done);
  });

  const valuesOf = (student: LogStudent, from = edits): LogValues =>
    LOG_PARTS.reduce((values: LogValues, part) => {
      const typed = typedIn(from, student, part);
      return typed ? withText(values, part, typed.value) : values;
    }, student.log ?? BLANK_LOG);
  /** The fields typed over a text that somebody else has changed since. */
  const conflictsOf = (student: LogStudent) =>
    LOG_PARTS.filter((part) => {
      const typed = typedIn(edits, student, part);
      return typed && typed.was !== savedText(student, part) && !settled(student, part, edits);
    });
  /** `current` with a field set. It keeps the text it was first typed over: a refetch must not
   * move it. */
  const typedOver = (current: Edits, student: LogStudent, part: LogPart, value: string): Edits => {
    const { [keyOf(student.id, part)]: _before, ...rest } = current;
    if (value === savedText(student, part)) return rest;
    const { was, sent: seen } = typedIn(current, student, part) ?? {
      was: savedText(student, part),
      sent: isSeen(student),
    };
    const typed: Typed = { value, was, sent: seen };
    return {
      ...rest,
      [keyOf(student.id, part)]: { text: JSON.stringify(typed), expected: null },
    };
  };
  const change = (student: LogStudent, part: LogPart, value: string) => {
    byHand(student, [part]);
    setEdits((current) => typedOver(current, student, part, value));
  };
  /** Keeps what is typed, over the text somebody else saved. */
  const keepMine = (student: LogStudent) => {
    byHand(student, conflictsOf(student));
    setEdits((current) =>
      Object.fromEntries(
        Object.entries(current).map(([key, edit]) => {
          const part = conflictsOf(student).find((p) => keyOf(student.id, p) === key);
          if (!part) return [key, edit];
          const typed = { ...typedIn(current, student, part)!, was: savedText(student, part) };
          return [key, { ...edit, text: JSON.stringify(typed) }];
        }),
      ),
    );
  };
  /** Fills the field of each present child who has none, and mends those that a tap filled; what
   * else is written there, saved or typed, stays. */
  function fill(part: LogPart, value: string) {
    const children = students.filter(
      (s) =>
        isPresent(s) &&
        (textOf(valuesOf(s), part) === "" ||
          (typedIn(edits, s, part) && filled[part]?.includes(s.id))),
    );
    setForAll({ ...forAll, [part]: value });
    setFilled({ ...filled, [part]: children.map((s) => s.id) });
    setEdits((current) =>
      children.reduce((next, student) => typedOver(next, student, part, value), current),
    );
  }

  const typedFor = studentsIn(edits);
  const dirty = students.filter((s) => typedFor.has(s.id));
  const conflicts = dirty.filter((s) => conflictsOf(s).length > 0);
  const rows = students.filter(
    (s) => isPresent(s) || s.log || s.health_notes.length > 0 || typedFor.has(s.id),
  );
  const unmarked = students.filter((s) => s.attendance === null);
  const publishes = dirty.some(isSeen);
  const unaware = dirty.some(
    (s) => isSeen(s) && LOG_PARTS.some((part) => typedIn(edits, s, part)?.sent === false),
  );

  const save = useMutation({
    mutationFn: async (typed: Edits) => {
      const ids = studentsIn(typed);
      const { data, response, error } = await api.PUT(
        "/api/preschool/classes/{id}/days/{on}/log/",
        {
          params: { path: { id: classId, on } },
          body: {
            sent: !!sent,
            logs: students
              .filter((s) => ids.has(s.id))
              .map((s) => {
                const { meal, sleep_minutes, toilet, mood, note } = valuesOf(s, typed);
                return {
                  student: s.id,
                  meal,
                  sleep_minutes,
                  toilet,
                  mood,
                  note,
                  expected: s.log?.at ?? null,
                  sent: !!s.log?.sent,
                };
              }),
          },
        },
      );
      if (!data) throw logFailure(response.status, error, students);
      return data;
    },
    onSuccess: async (read, typed) => {
      await queryClient.cancelQueries({ queryKey }); // a read from before the save
      queryClient.setQueryData(queryKey, read);
      confirmDraft(draftId, typed); // also when the page was left meanwhile
      setGone([]);
      setWarned(false);
      setForAll({}); // as for a child who comes
      setFilled({});
      void queryClient.invalidateQueries({ queryKey: dayMedicineQuery(classId, on).queryKey });
      setSavedAt(schoolClock(new Date()).time);
    },
    // Said at once, without waiting for the read.
    onError: (error) => {
      if (error instanceof SentMeanwhile) setWarned(true);
      void queryClient.invalidateQueries({ queryKey });
    },
  });
  // A save whose answer was lost may be on the server: the form waits until the day is read again.
  // A read paused offline does not hold it.
  const reading = useIsFetching({ queryKey, exact: true }) > 0;
  const busy = save.isPending || (save.isError && reading);

  const showFirstConflict = () =>
    list.current?.querySelector<HTMLElement>("[data-conflict] button")?.focus();
  function submit() {
    if (busy) return;
    if (conflicts.length) return showFirstConflict();
    if (unaware && !warned) return setWarned(true);
    // As the server keeps a text, or a lost answer would not be known again.
    const trimmed = dirty.reduce((next, s) => {
      const typed = typedIn(next, s, "note");
      return typed ? typedOver(next, s, "note", typed.value.trim()) : next;
    }, edits);
    setEdits(trimmed);
    if (Object.keys(trimmed).length) save.mutate(trimmed);
  }

  const refused = save.error instanceof FormFailure;
  let failure = refused || dirty.length > 0 ? formMessage(save.error) : undefined;
  if (warned && unaware) failure = SENT_MEANWHILE;
  let status = savedAt ? `Đã lưu lúc ${savedAt}.` : "";
  if (save.isPending) status = "Đang lưu…";
  else if (pending)
    status = `Chọn Khôi phục hoặc Bỏ bản nháp trước khi lưu${sent ? "" : " hoặc gửi"}.`;
  else if (conflicts.length) status = `${conflicts.length} trẻ cần xem lại.`;
  else if (dirty.length)
    status = `Chưa lưu ${dirty.length} trẻ.${sent ? "" : " Lưu trước khi gửi."}`;

  if (students.length === 0)
    return <p className="italic text-ink-3">Lớp chưa có trẻ nào vào ngày này.</p>;
  const form = (
    <form
      noValidate
      autoComplete="off"
      className="grid max-w-3xl gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {sent ? (
        <p ref={sentNote} tabIndex={-1} className="outline-none">
          <span className="font-semibold">Đã gửi phụ huynh lúc {momentOn(sent.at, on)}</span>,{" "}
          {sent.by_name} gửi.
          {editable && " Sửa từ bây giờ thì phụ huynh thấy ngay, kèm chữ đã sửa."}
        </p>
      ) : (
        <p className="italic text-ink-3">
          Chưa gửi phụ huynh.
          {editable ? "" : " Bạn chỉ xem được nhật ký này."}
        </p>
      )}
      {unmarked.length > 0 && (
        <p>{counted(unmarked, "chưa điểm danh")} Điểm danh có mặt rồi trẻ mới có trong nhật ký.</p>
      )}
      {editable && pending && (
        <DraftBanner
          label="Bản nháp nhật ký chưa lưu"
          disabled={busy}
          onRestore={() => {
            setEdits((current) => ({ ...pending, ...current }));
            setPending(null);
            list.current?.focus();
          }}
          onDrop={() => {
            setPending(null);
            list.current?.focus();
          }}
        >
          Còn {studentsIn(pending).size} trẻ chưa lưu từ lần trước
        </DraftBanner>
      )}
      {editable && students.some(isPresent) && (
        <fieldset disabled={busy || !!pending} className="grid gap-3 bg-card px-3 py-3 sm:px-4">
          <legend className="sr-only">Cả lớp</legend>
          <p>
            <span className="font-semibold">Cả lớp.</span> Chỉ điền cho trẻ có mặt chưa ghi; trẻ đã
            ghi giữ nguyên.
          </p>
          {CHOICES.map(({ part, label, options }) => (
            <div
              key={part}
              className="grid gap-1 text-sm max-sm:[&_[role=radiogroup]]:w-full max-sm:[&_label]:flex-auto max-sm:[&_label]:px-1 max-sm:[&_label]:py-3 max-sm:[&_label]:text-center sm:grid-cols-[6rem_auto] sm:items-center"
            >
              <span aria-hidden="true">{label}</span>
              <LevelRadios
                label={`${label}, cả lớp`}
                name={`all-${part}`}
                options={options}
                value={forAll[part] ?? ""}
                disabled={busy || !!pending}
                onChange={(value) => fill(part, value)}
              />
            </div>
          ))}
        </fieldset>
      )}
      <ol
        ref={list}
        id="log-rows"
        tabIndex={-1}
        aria-label="Nhật ký từng trẻ"
        className="divide-y divide-border outline-none [&_button]:scroll-my-40 [&_select]:scroll-my-40 [&_textarea]:scroll-my-40"
      >
        {rows.map((student) => (
          <Row
            key={student.id}
            student={student}
            on={on}
            values={valuesOf(student)}
            conflicts={conflictsOf(student)}
            editable={editable}
            busy={busy}
            onChange={(part, value) => change(student, part, value)}
            onKeepMine={() => keepMine(student)}
            onTakeTheirs={() => drop(conflictsOf(student).map((part) => keyOf(student.id, part)))}
            onNote={notes ? (corrects) => setNoting({ child: student, corrects }) : undefined}
          />
        ))}
      </ol>
      {rows.length === 0 && (
        <p className="italic text-ink-3">Chưa có trẻ nào được điểm danh có mặt.</p>
      )}
      {editable && (
        // In reach of the thumb, and a failure in sight, wherever the list is scrolled to.
        <div className="sticky bottom-0 z-[var(--z-raised)] -mx-2 grid gap-2 border-t-[1.5px] border-foreground bg-background px-2 py-3">
          <FormError message={failure} />
          <GoneNote ref={null} names={gone} />
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Button
              type="submit"
              className="max-sm:h-11"
              disabled={busy || dirty.length === 0 || !!pending}
              aria-label={publishes ? undefined : "Lưu nhật ký"}
            >
              {publishes ? "Lưu, phụ huynh thấy ngay" : "Lưu"}
            </Button>
            {!sent && (
              <Button
                type="button"
                variant="secondary"
                className="max-sm:h-11"
                disabled={busy || dirty.length > 0 || !!pending}
                onClick={() => {
                  void queryClient.invalidateQueries({ queryKey }); // what is sent is the server's
                  setAsking(true);
                }}
              >
                Gửi phụ huynh
              </Button>
            )}
            <p
              role="status"
              className={cn("text-sm italic", conflicts.length ? "text-destructive" : "text-ink-3")}
            >
              {status}
            </p>
          </div>
        </div>
      )}
    </form>
  );
  return (
    <>
      {form}
      {/* Beside the form: a dialog's own submit would reach it. */}
      {asking && (
        <SendDialog
          sheet={sheet}
          today={today}
          rows={rows}
          unmarked={unmarked}
          reading={reading}
          unread={unread}
          onClose={() => setAsking(false)}
          onClosed={() => sentNote.current?.focus()}
        />
      )}
      {noting && (
        <HealthNoteDialog
          {...noting}
          rowId={rowOf(noting.child)}
          otherwiseId="log-rows"
          sheet={sheet}
          onClose={() => setNoting(undefined)}
        />
      )}
    </>
  );
}

function Row({
  student,
  on,
  values,
  conflicts,
  editable,
  busy,
  onChange,
  onKeepMine,
  onTakeTheirs,
  onNote,
}: {
  student: LogStudent;
  on: string;
  values: LogValues;
  conflicts: LogPart[];
  editable: boolean;
  busy: boolean;
  onChange: (part: LogPart, value: string) => void;
  onKeepMine: () => void;
  onTakeTheirs: () => void;
  onNote?: (corrects?: HealthNote) => void;
}) {
  const { id, name, log } = student;
  const [open, setOpen] = useState(false);
  const edit = useRef<HTMLButtonElement>(null);
  const problemId = `log-problem-${id}`;
  const invalid = (part: LogPart) =>
    conflicts.includes(part)
      ? { "aria-invalid": true as const, "aria-describedby": problemId }
      : {};
  const label = open ? "Thu gọn" : isBlank(values) ? "Ghi" : "Sửa";
  return (
    <li id={rowOf(student)} className="py-3">
      <fieldset className="grid min-w-0 gap-2">
        <legend className="sr-only">Nhật ký, {name}</legend>
        <div className="flex flex-wrap items-center justify-between gap-x-4">
          <p className="min-w-0 wrap-anywhere">
            <span className="font-semibold">{name}</span>
            {isAbsent(student) && <span className="ml-2 text-sm italic">Vắng</span>}
          </p>
          <span className="flex shrink-0 gap-4">
            {onNote && (
              <Button
                type="button"
                variant="quiet"
                className="max-sm:h-11"
                aria-label={`Ghi sức khỏe, ${name}`}
                onClick={() => onNote()}
              >
                Ghi sức khỏe
              </Button>
            )}
            {editable && (
              <Button
                ref={edit}
                type="button"
                variant="quiet"
                className="max-sm:h-11"
                aria-expanded={open}
                aria-label={`${label} nhật ký, ${name}`}
                onClick={() => setOpen(!open)}
              >
                {label}
              </Button>
            )}
          </span>
        </div>
        <HealthMarks child={id} name={name} />
        {isBlank(values) ? (
          <p className="text-sm italic text-ink-3">Chưa ghi gì</p>
        ) : (
          <div className="text-sm wrap-anywhere">
            <p>{logText(values)}</p>
            {values.note && !open && <p className="whitespace-pre-line">{values.note}</p>}
          </div>
        )}
        {log?.at && (
          <p className="text-sm text-ink-3">
            {log.by_name} ghi lúc {momentOn(log.at, on)}
            {log.corrected && " · Đã sửa sau khi gửi"}
          </p>
        )}
        {open && editable && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {CHOICES.map(({ part, label: field, options }) => (
              <Field key={part} id={`${part}-${id}`} label={field}>
                <NativeSelect
                  id={`${part}-${id}`}
                  className="max-sm:h-11"
                  value={textOf(values, part)}
                  disabled={busy}
                  onChange={(event) => onChange(part, event.target.value)}
                  {...invalid(part)}
                >
                  <option value="">Chưa ghi</option>
                  {part === "sleep_minutes"
                    ? napsWith(values.sleep_minutes).map((minutes) => (
                        <option key={minutes} value={minutes}>
                          {napText(minutes)}
                        </option>
                      ))
                    : options.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                </NativeSelect>
              </Field>
            ))}
            <div className="col-span-full">
              <Field id={`note-${id}`} label={NOTE_LABEL}>
                <Textarea
                  id={`note-${id}`}
                  autoComplete="off"
                  maxLength={500}
                  className="min-h-20"
                  value={values.note}
                  disabled={busy}
                  onChange={(event) => onChange("note", event.target.value)}
                  {...invalid("note")}
                />
              </Field>
            </div>
          </div>
        )}
        {conflicts.length > 0 && (
          <div data-conflict className="text-sm">
            <p id={problemId} className="wrap-anywhere text-destructive">
              Người khác đã ghi:{" "}
              {conflicts.map((part) => partText(part, savedText(student, part))).join("; ")}
            </p>
            <ConflictChoice
              name={name}
              takeLabel="Dùng nhật ký đang có"
              disabled={busy}
              // The buttons go once used: the focus stays on the row.
              onKeep={() => {
                onKeepMine();
                edit.current?.focus();
              }}
              onTake={() => {
                onTakeTheirs();
                edit.current?.focus();
              }}
            />
          </div>
        )}
        <HealthNotes notes={student.health_notes} name={name} onCorrect={onNote} />
      </fieldset>
    </li>
  );
}

const NAPS = Array.from({ length: 21 }, (_, n) => n * 15); // to the 300 minutes the server takes
/** The naps to choose from, with one that was saved in between. */
const napsWith = (minutes: number | null) =>
  minutes === null || NAPS.includes(minutes) ? NAPS : [...NAPS, minutes].sort((a, b) => a - b);

/** Sends the class's day to the Guardians: which class and day, and who has nothing written. */
function SendDialog({
  sheet,
  today,
  rows,
  unmarked,
  reading,
  unread,
  onClose,
  onClosed,
}: {
  sheet: LogSheet;
  today: string;
  rows: LogStudent[];
  unmarked: LogStudent[];
  reading: boolean;
  unread: boolean;
  onClose: () => void;
  onClosed: () => void;
}) {
  const { school_class: classId, class_name, on, sent } = sheet;
  const queryClient = useQueryClient();
  const { queryKey } = logQuery(classId, on);
  const send = useMutation({
    mutationFn: async () => {
      const { data, response, error } = await api.POST(
        "/api/preschool/classes/{id}/days/{on}/log/send/",
        { params: { path: { id: classId, on } } },
      );
      if (!data) throw logFailure(response.status, error, sheet.students, "Chưa gửi");
      return data;
    },
    onSuccess: async (read) => {
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, read);
      void queryClient.invalidateQueries({ queryKey: dayMedicineQuery(classId, on).queryKey });
    },
    onError: () => void queryClient.invalidateQueries({ queryKey }),
  });
  const isSent = !!sent; // by this dialog, whose answer may have been lost, or by a colleague
  useEffect(() => {
    if (isSent) onClose();
  }, [isSent, onClose]);
  const busy = send.isPending || reading;
  const old = unread && !busy; // what is on the screen may not be what would be sent
  const absent = rows.filter((s) => isAbsent(s) && !isBlank(s.log));
  const failure = [
    formMessage(send.error),
    old && "Không đọc lại được nhật ký. Kiểm tra mạng, đóng lại rồi bấm Gửi phụ huynh lần nữa.",
  ];
  const empty = rows.filter((s) => isBlank(s.log));
  return (
    <Dialog open onOpenChange={(open) => !open && !send.isPending && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        showCloseButton={false}
        onCloseAutoFocus={(event) => {
          if (!isSent) return;
          event.preventDefault(); // the button that asked is gone
          onClosed();
        }}
      >
        <DialogHeader>
          <DialogTitle>Gửi nhật ký lớp {class_name}?</DialogTitle>
          <DialogDescription>
            Nhật ký ngày {viDate(on)}
            {on !== today && ", không phải hôm nay"}. Gửi rồi thì không lấy lại được. Sửa sau đó thì
            phụ huynh thấy ngay, kèm chữ đã sửa.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-1 wrap-anywhere">
          <p>{rows.length - empty.length} trẻ có nhật ký.</p>
          {empty.length > 0 && <p>{counted(empty, "chưa ghi gì")}</p>}
          {absent.length > 0 && <p>{counted(absent, "vắng mà có nhật ký")}</p>}
          {unmarked.length > 0 && <p>{counted(unmarked, "chưa điểm danh")}</p>}
        </div>
        <FormError message={failure.filter(Boolean).join(" ") || undefined} />
        <DialogFooter>
          <Button
            type="button"
            variant="secondary"
            className="max-sm:h-11"
            disabled={send.isPending}
            onClick={onClose}
          >
            Đóng
          </Button>
          <Button
            type="button"
            className="max-sm:h-11"
            disabled={busy || old}
            onClick={() => send.mutate()}
          >
            Gửi phụ huynh
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
