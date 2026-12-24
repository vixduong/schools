import {
  keepPreviousData,
  type QueryKey,
  useIsFetching,
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryOptions,
} from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { GRADEBOOK_KEY } from "@/api/grades";
import { Field, FormError, formMessage } from "@/components/auth-page";
import { DraftBanner, GoneNote } from "@/components/draft-controls";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { LOCKED_REFUSAL } from "@/lib/conduct";
import {
  confirmDraft,
  type DraftEdit,
  readDraft,
  useDraftedEdits,
  useGoneStudents,
} from "@/lib/drafts";
import { cn } from "@/lib/utils";

/* What the conduct page and the qualities and competencies page share: one sheet of a class and a
 * term, a row per student, saved together. */

export type Edits = Record<string, DraftEdit>;

/** A typed part of a student's row; its key starts with the student's id (`useGoneStudents`). */
export const keyOf = (student: number, part: string) => `${student}:${part}`;
const studentOf = (key: string) => Number(key.split(":")[0]);
export const studentsIn = (edits: Edits) => new Set(Object.keys(edits).map(studentOf));

type RowError = { student: number; code: string };

/** `ratings` of a 400 is also the field errors of a malformed body: those name no student and
 * get the form's message. */
function isRowErrors(rows: unknown): rows is RowError[] {
  return (
    Array.isArray(rows) && rows.length > 0 && rows.every((r) => typeof r?.student === "number")
  );
}

/** The save was refused: these rows. */
class RowsRefused extends Error {
  constructor(readonly rows: RowError[]) {
    super("rows");
  }
}

/** For a sheet's `put`: throws the rows a 400 refused, when it names any. */
export function throwRefusedRows(status: number, rows: unknown) {
  if (status === 400 && isRowErrors(rows)) throw new RowsRefused(rows);
}

/** A sheet of a class for a term; while another loads, or fails to, the last one still names the
 * class and its terms. */
export function useTermSheet<
  S extends { term: number | null; terms: { id: number; name: string }[] },
>(query: UseQueryOptions<S, Error, S, any>, asked: number | undefined, everySheet: QueryKey) {
  const queryClient = useQueryClient();
  const sheet = useQuery({ ...query, placeholderData: keepPreviousData });
  const known: S | undefined =
    sheet.data ??
    queryClient.getQueriesData<S>({ queryKey: everySheet }).find(([, cached]) => cached)?.[1];
  const data: S | undefined = sheet.isPlaceholderData ? undefined : sheet.data;
  const terms = known?.terms ?? [];
  const term = terms.find((t) => t.id === (asked ?? known?.term));
  return { known, data, terms, term, failed: sheet.isError };
}

/** Why there is no sheet, and the pickers of the one shown: the term, then `children`. */
export function TermPickers({
  sheet: { data, terms, term, failed },
  failure,
  onTerm,
  children,
}: {
  sheet: {
    data: unknown;
    terms: { id: number; name: string }[];
    term: { id: number } | undefined;
    failed: boolean;
  };
  failure: string;
  onTerm: (term: number) => void;
  children?: ReactNode;
}) {
  return (
    <>
      {failed && (
        <p role="alert" className="text-destructive">
          {failure}
        </p>
      )}
      {!data && !failed && <p className="italic text-ink-3">Đang tải…</p>}
      {!!data && terms.length === 0 && (
        <p className="italic text-ink-3">Năm học của lớp chưa có học kỳ nào.</p>
      )}
      {term && (
        <div className="flex flex-wrap gap-4">
          <div className="w-full max-w-64">
            <Field id="term" label="Học kỳ">
              <NativeSelect
                id="term"
                value={term.id}
                // In the URL, so changing it asks about unsaved ratings as leaving does.
                onChange={(e) => onTerm(Number(e.target.value))}
              >
                {terms.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          </div>
          {children}
        </div>
      )}
    </>
  );
}

/** One level of a few, as joined buttons. */
export function LevelRadios({
  label,
  name,
  options,
  value,
  disabled,
  onChange,
  ...invalid
}: {
  label: string;
  name: string;
  options: { value: string; label: string }[];
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
  "aria-invalid"?: true;
  "aria-describedby"?: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="flex w-fit overflow-hidden rounded-[var(--radius-hand)] border-[1.5px] border-foreground aria-invalid:border-destructive"
      {...invalid}
    >
      {options.map((option) => {
        const checked = value === option.value;
        return (
          <label
            key={option.value}
            className={cn(
              "cursor-pointer px-3 py-1.5 whitespace-nowrap has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-ring",
              checked
                ? "bg-primary font-semibold text-primary-foreground has-[:focus-visible]:ring-primary-foreground"
                : "hover:bg-secondary",
            )}
          >
            <input
              type="radio"
              className="sr-only"
              name={name}
              value={option.value}
              checked={checked}
              disabled={disabled}
              onChange={() => onChange(option.value)}
            />
            {option.label}
          </label>
        );
      })}
    </div>
  );
}

/** The typed ratings of one sheet, kept as draft `draftId` until the server confirms them: what
 * is typed, its conflicts, the save and the refused rows. A row is a `li` with an `h2`, put in
 * `rows`. */
export function useRatingSheet<
  S extends { students: { id: number; name: string }[] },
  Part extends string,
  Problem extends string,
>({
  draftId,
  editable,
  sheet,
  sheetKey,
  parts,
  sameRating,
  saved,
  shut,
  incomplete,
  put,
  onReveal,
}: {
  draftId: string;
  editable: boolean;
  sheet: S;
  sheetKey: QueryKey;
  /** The parts of a row that can still be changed. */
  parts: (student: S["students"][number]) => Part[];
  /** The parts saved as one rating with this one: they share the rating they were typed against. */
  sameRating: (part: Part) => Part[];
  /** The server's value of a part, and the id of the rating it belongs to. */
  saved: (student: S["students"][number], part: Part) => { value: string; id: number | null };
  /** Why what is typed for a row can no longer be saved: the sheet stopped offering that part. */
  shut: (student: S["students"][number], edits: Edits) => Problem | undefined;
  /** What keeps a row from being sent as it stands. */
  incomplete?: (student: S["students"][number], edits: Edits) => Problem | undefined;
  /** Send what is typed; the answer is the new sheet. */
  put: (sent: Edits) => Promise<S>;
  /** A row the teacher must look at: restored from the draft, or refused. */
  onReveal?: (student: number) => void;
}) {
  type Student = S["students"][number];
  const queryClient = useQueryClient();
  const students: Student[] = sheet.students;

  const [problems, setProblems] = useState<Record<number, Problem>>({});
  const [refused, setRefused] = useState<number[] | null>(null);
  const rows = useRef(new Map<number, HTMLLIElement>());
  const list = useRef<HTMLOListElement>(null);
  const goneNote = useRef<HTMLDivElement>(null);

  const { edits, setEdits, pending, setPending } = useDraftedEdits({
    draftId,
    editable,
    openParts: () => new Set(students.flatMap((s) => parts(s).map((part) => keyOf(s.id, part)))),
    leaveMessage: (typed) =>
      `Còn ${studentsIn(typed).size} học sinh chưa lưu. Những gì đã nhập còn trong bản nháp trên máy này, nhưng chưa được lưu. Rời trang?`,
  });
  const latest = useRef(edits);
  latest.current = edits;
  const [gone, setGone] = useGoneStudents({ students, edits, setEdits, editable });

  useEffect(() => {
    if (editable) return;
    setProblems((current) => (Object.keys(current).length ? {} : current));
  }, [editable]);

  const dirty = studentsIn(edits).size;

  /** The parts of a row that have something typed. */
  const typedParts = (student: number, from: Edits = edits) =>
    Object.keys(from)
      .filter((key) => studentOf(key) === student)
      .map((key) => key.slice(key.indexOf(":") + 1) as Part);

  const forget = (student: number) => setProblems(({ [student]: _gone, ...rest }) => rest);

  function change(student: Student, part: Part, text: string) {
    const key = keyOf(student.id, part);
    setEdits((current) => {
      // Spaces over an empty value are no change: nothing to keep, and no row to write.
      const { value } = saved(student, part);
      if (text === value || (!value && !text.trim())) {
        const { [key]: _gone, ...rest } = current;
        return rest;
      }
      // An edit keeps the rating it was typed against: a refetch must not move it, or someone
      // else's rating would be overwritten without a conflict.
      const typed = sameRating(part)
        .map((p) => current[keyOf(student.id, p)])
        .find(Boolean);
      const expected = typed ? typed.expected : saved(student, part).id;
      return { ...current, [key]: { text, expected } };
    });
    forget(student.id);
  }

  /** The row's buttons go once used: the focus stays on the row. */
  function focusRow(student: number) {
    const heading = rows.current.get(student)?.querySelector("h2");
    (heading?.querySelector("button") ?? heading)?.focus();
  }

  /** Drop what is typed for these parts of a row. */
  function discard(student: number, dropped: Part[]) {
    setEdits((current) => {
      const next = { ...current };
      for (const part of dropped) delete next[keyOf(student, part)];
      return next;
    });
    forget(student);
    focusRow(student);
  }

  /** Keep what is typed, over the rating someone else saved. */
  function keepMine(student: Student) {
    setEdits((current) => {
      const next = { ...current };
      for (const part of typedParts(student.id, current)) {
        const key = keyOf(student.id, part);
        next[key] = { ...next[key]!, expected: saved(student, part).id };
      }
      return next;
    });
    forget(student.id);
    focusRow(student.id);
  }

  /** The parts typed against a rating that is no longer the current one. */
  function stale(student: Student): Part[] {
    if (shut(student, edits)) return [];
    return typedParts(student.id).filter(
      (part) => edits[keyOf(student.id, part)]!.expected !== saved(student, part).id,
    );
  }

  const save = useMutation({
    mutationFn: put,
    onSuccess: (data, sent) => {
      queryClient.setQueryData(sheetKey, data);
      confirmDraft(draftId, sent); // also when the page or the term was left meanwhile
      setProblems({});
      setGone([]);
    },
    onError: (error) => {
      if (!(error instanceof RowsRefused)) return;
      // A row with nothing typed any more (an earlier save confirmed it) has nothing to mark.
      const typed = studentsIn(latest.current);
      const marked = error.rows.filter((r) => typed.has(r.student));
      setProblems(Object.fromEntries(marked.map((r) => [r.student, r.code as Problem])));
      setRefused(marked.length ? marked.map((r) => r.student) : null);
      if (marked[0]) onReveal?.(marked[0].student);
    },
    // Done or not, the sheet and the lock list are the server's word. Awaited only for refused
    // rows, whose focus needs the sheet read again; any other failure is said at once.
    onSettled: (_, error) => {
      const read = queryClient.invalidateQueries({ queryKey: GRADEBOOK_KEY });
      return error instanceof RowsRefused || !error ? read : undefined;
    },
  });

  // A save whose answer was lost may be on the server: until the sheet is read again, the old
  // value typed back would pass for no change. A paused read (offline) does not hold.
  const reading = useIsFetching({ queryKey: sheetKey, exact: true }) > 0;
  const busy = save.isPending || (save.isError && reading);

  // A sheet that turns writable again (unlocked) drops the refusal that said it was locked.
  const { reset } = save;
  useEffect(() => {
    if (editable) reset();
  }, [editable, reset]);

  function refuse(ids: number[]) {
    setRefused(ids);
    if (ids[0] !== undefined) onReveal?.(ids[0]);
  }

  function submit() {
    if (!editable || busy || dirty === 0) return;
    setGone([]);
    // One row that cannot be saved as it stands holds the save: a stale comment would otherwise
    // go with a level picked since, and overwrite what the row shows as newer.
    const held = students.find((s) => shut(s, edits) || stale(s).length);
    if (held) {
      refuse([held.id]);
      return;
    }
    const missing = students.flatMap((s) => {
      const problem = incomplete?.(s, edits);
      return problem ? [{ id: s.id, problem }] : [];
    });
    if (missing.length) {
      setProblems(Object.fromEntries(missing.map((m) => [m.id, m.problem])));
      refuse(missing.map((m) => m.id));
      return;
    }
    save.mutate(edits);
  }

  // After a refusal the first refused row takes focus, once its fields take input again; when the
  // refused students are no longer listed, the message naming them.
  useEffect(() => {
    // The refetch after a refusal can land in the cache before it is rendered here.
    if (refused === null || save.isPending || queryClient.getQueryData(sheetKey) !== sheet) return;
    const row = refused.map((id) => rows.current.get(id)).find(Boolean);
    const marked = row?.querySelector<HTMLElement>('[aria-invalid="true"]');
    const target = row
      ? (marked?.querySelector<HTMLElement>("input:checked") ??
        marked?.querySelector<HTMLElement>("input") ??
        marked ??
        row.querySelector<HTMLElement>("button"))
      : goneNote.current;
    if (!target && gone.length === 0) return; // the message is not up yet
    target?.focus();
    setRefused(null);
  }, [refused, save.isPending, gone, sheet, sheetKey, queryClient]);

  const failed = students.filter((s) => problems[s.id] || shut(s, edits) || stale(s).length).length;
  let status = "Đã lưu";
  if (save.isPending) status = "Đang lưu…";
  else if (failed) status = `Lỗi ${failed} học sinh`;
  else if (dirty) status = `Chưa lưu ${dirty} học sinh`;
  else if (gone.length) status = "Chưa lưu";

  return {
    students,
    editable,
    draftId,
    edits,
    dirty,
    gone,
    busy,
    failed,
    status,
    failure: save.error instanceof RowsRefused ? undefined : formMessage(save.error),
    rows,
    list,
    goneNote,
    problemOf: (student: Student): Problem | undefined =>
      shut(student, edits) ?? problems[student.id],
    stale,
    change,
    discard,
    keepMine,
    submit,
    pending,
    restore() {
      if (!pending) return;
      setEdits((current) => ({ ...pending, ...current }));
      setPending(null);
      const restored = studentsIn(pending);
      const first = students.find((s) => restored.has(s.id));
      if (first) {
        onReveal?.(first.id);
        focusRow(first.id);
      } else list.current?.focus();
    },
    dropPending() {
      setPending(null);
      list.current?.focus();
    },
  };
}

/** The sheet around its rows (`children`): the lock, an offered draft, the save. */
export function RatingForm({
  state,
  locked,
  canRate,
  children,
}: {
  state: ReturnType<typeof useRatingSheet<any, any, any>>;
  locked: boolean;
  canRate: boolean;
  children: ReactNode;
}) {
  const { students, editable, pending, busy, failure, failed, status, dirty } = state;
  return (
    <div className="grid max-w-4xl gap-4">
      {locked && (
        <p className="font-semibold">
          Học kỳ đã khóa.
          {/* Unless the refused save already says so. */}
          {failure !== LOCKED_REFUSAL &&
            readDraft(state.draftId) !== null &&
            " Những gì chưa lưu còn trong bản nháp trên máy này."}
        </p>
      )}
      {!locked && !canRate && <p className="italic text-ink-3">Bạn chỉ xem được bảng này.</p>}
      {editable && pending && (
        <DraftBanner
          label="Bản nháp chưa lưu"
          disabled={busy}
          onRestore={state.restore}
          onDrop={state.dropPending}
        >
          Còn {studentsIn(pending).size} học sinh chưa lưu từ lần trước
        </DraftBanner>
      )}
      {students.length === 0 && (
        <p className="italic text-ink-3">Lớp chưa có học sinh nào trong học kỳ này.</p>
      )}
      <form
        noValidate
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          state.submit();
        }}
      >
        <ol ref={state.list} tabIndex={-1} aria-label="Học sinh" className="divide-y divide-border">
          {children}
        </ol>
        <FormError message={failure} />
        <GoneNote ref={state.goneNote} names={state.gone} />
        {editable && students.length > 0 && (
          <div className="flex items-center gap-4">
            <Button type="submit" disabled={busy || dirty === 0}>
              Lưu
            </Button>
            <p
              role="status"
              className={cn("text-sm italic", failed ? "text-destructive" : "text-ink-3")}
            >
              {status}
            </p>
          </div>
        )}
      </form>
    </div>
  );
}
