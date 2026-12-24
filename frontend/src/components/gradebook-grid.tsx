import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import { History } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/api/client";
import {
  type CellError,
  type CellInput,
  type CurrentEntry,
  cellHistoryQuery,
  type EmptyCell,
  GRADEBOOK_KEY,
  type GradebookCell,
  type GradebookColumn,
  type GradebookDetail,
  type GradebookRow,
  gradebookQuery,
} from "@/api/grades";
import { meQuery } from "@/api/queries";
import { FormError, formMessage } from "@/components/auth-page";
import { GradebookComments } from "@/components/gradebook-comments";
import { ReturnNote, StepActions, StepList } from "@/components/gradebook-steps";
import { TransferDialog } from "@/components/transfer-dialog";
import { viDate } from "@/lib/attendance";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  confirmDraft,
  type DraftEdit,
  draftKey,
  readDraft,
  unsavedText,
  useConfirmedDraft,
  useKeptOnLeave,
  writeDraft,
} from "@/lib/drafts";
import {
  type Average,
  CELL_ERROR,
  choicesOf,
  columnLabel,
  describeAverage,
  formatScore,
  INCOMPLETE,
  isLevel,
  LEVELS,
  NOT_A_NUMBER,
  type Parsed,
  parseScore,
  resultLabel,
  stamp,
} from "@/lib/grades";
import { FormFailure, NETWORK } from "@/lib/messages";
import { cn } from "@/lib/utils";

const GENERIC =
  "Không lưu được điểm. Danh sách lớp có thể đã thay đổi: tải lại trang rồi lưu lại; các ô bạn nhập vẫn còn.";
const SEMESTER_LOCKED =
  "Học kỳ đã khóa nên chưa lưu được. Các ô bạn nhập còn trong bản nháp trên máy này.";

type Edit = DraftEdit;
/** What a cell is picked from; null where a score is typed (`choicesOf`). */
type Choices = ReturnType<typeof choicesOf>;
type Problem = {
  code: CellError["code"] | "invalid" | "incomplete";
  current?: CurrentEntry | null;
};

const keyOf = (column: number, student: number) => `${column}:${student}`;

/** A cell's saved text: "7,5" for a score, else the picked result ("pass", "done", …). */
function savedText(cell: GradebookCell | undefined, choices: Choices): string {
  if (!cell) return "";
  return choices ? (cell.result ?? "") : formatScore(cell.value);
}

const resultOf = (choices: NonNullable<Choices>, text: string) =>
  choices.find((c) => c.value === text)?.value ?? null;

/** The server refused the save cell by cell. */
class CellsRefused extends Error {
  constructor(readonly cells: CellError[]) {
    super("cells");
  }
}

/** A body is a cell-by-cell refusal only when every item names a cell and a code we can word:
 * anything else under `cells` (a malformed request) is the generic message. */
function isCellErrors(cells: unknown): cells is CellError[] {
  return (
    Array.isArray(cells) &&
    cells.length > 0 &&
    cells.every(
      (c) =>
        typeof c?.column === "number" && typeof c?.student === "number" && c.code in CELL_ERROR,
    )
  );
}

/** The enrolled students a column still lacks a score for. */
class Incomplete extends Error {
  constructor(readonly names: string[]) {
    super("incomplete");
  }
}

function cellInput(key: string, edit: Edit, parsed: Parsed, choices: Choices): CellInput {
  const [column, student] = key.split(":").map(Number) as [number, number];
  if (choices) {
    const result = resultOf(choices, edit.text);
    return { column, student, value: null, result, expected: edit.expected };
  }
  return {
    column,
    student,
    value: parsed.kind === "value" ? parsed.value : null,
    expected: edit.expected,
  };
}

/** Typed cells are kept in `edits` until the server confirms them; a failed save never clears them. */
/** A Primary book's columns, grouped by when the student is assessed. */
const CHECKPOINTS: [string, GradebookColumn["kind"][]][] = [
  ["Giữa kỳ", ["mid_level", "mid_test"]],
  ["Cuối kỳ", ["end_level", "end_test"]],
];

export function GradebookGrid({ book }: { book: GradebookDetail }) {
  const queryClient = useQueryClient();
  const { data: me } = useSuspenseQuery(meQuery);
  const primary = book.form === "primary";
  // A Primary book has no average: this words a secondary book's two average columns.
  const commentOnly = book.assessment === "comment_only";
  const choices = useMemo(
    () => new Map(book.columns.map((c) => [c.id, choicesOf(book, c.kind)])),
    [book],
  );
  const choicesAt = (key: string) => choices.get(Number(key.split(":")[0])) ?? null;
  const [unsavedComments, setUnsavedComments] = useState(0);
  const canEnter = book.can_enter;
  // Only a draft takes entries; a submitted or approved one locks its cells, as a semester lock does.
  const editable = canEnter && book.status === "draft" && !book.semester_locked;
  const draftId = draftKey(me.account.id, book.id);

  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [problems, setProblems] = useState<Record<string, Problem>>({});
  const [failure, setFailure] = useState<string>();
  const [historyOf, setHistoryOf] = useState<string | null>(null);
  const [releasing, setReleasing] = useState<GradebookColumn | null>(null);
  const [carrying, setCarrying] = useState<number | null>(null);
  const hasArrivals = book.students.some((s) => s.arrival);
  // The server sends a year average only in a semester 2 book; a year without exactly two terms
  // ("terms", the same for every row) gets no column.
  const hasYear = book.students.some((s) => s.averages?.year && s.averages.year.reason !== "terms");
  const averageHead = commentOnly ? "Kết quả" : "ĐTB";
  const carryingStudent = book.students.find((s) => s.id === carrying);
  const [refusedFirst, setRefusedFirst] = useState<string | null>(null);
  const inputs = useRef(new Map<string, HTMLInputElement | HTMLSelectElement>());
  const latest = useRef(edits);
  latest.current = edits;

  // The stored draft, offered (never applied) until the person chooses. Only the cells of
  // students still in the class and columns of this grid can be restored.
  function storedDraft() {
    const open = new Set(
      book.students
        .filter((s) => s.in_class)
        .flatMap((s) => book.columns.map((c) => keyOf(c.id, s.id))),
    );
    const usable = Object.entries(readDraft(draftId) ?? {}).filter(([key]) => open.has(key));
    return usable.length ? Object.fromEntries(usable) : null;
  }
  const [pending, setPending] = useState<Record<string, Edit> | null>(() =>
    editable ? storedDraft() : null,
  );
  // A grid that turns writable while open (unlocked, returned) offers the draft again. Set during
  // the render, so the effect below never sees it writable without it.
  const [wasEditable, setWasEditable] = useState(editable);
  if (editable !== wasEditable) {
    setWasEditable(editable);
    if (editable) {
      setPending(storedDraft());
      setFailure(undefined);
    }
  }

  useConfirmedDraft(draftId, setEdits, setPending);

  const saved = useMemo(
    () =>
      new Map(
        book.students.flatMap((s) => s.cells.map((c) => [keyOf(c.column, s.id), c] as const)),
      ),
    [book],
  );
  const names = useMemo(() => new Map(book.students.map((s) => [s.id, s.name])), [book]);
  const labels = useMemo(() => new Map(book.columns.map((c) => [c.id, columnLabel(c)])), [book]);

  // Locked meanwhile (another tab or a co-teacher submitted): the typed cells cannot be saved, and
  // the leave-page prompt must not hold them; the stored draft stays. Their verdicts go with them:
  // a conflict without its typed cell would offer to save a blank over the other score.
  useEffect(() => {
    if (editable) return;
    setEdits((current) => (Object.keys(current).length ? {} : current));
    setProblems((current) => (Object.keys(current).length ? {} : current));
  }, [editable]);

  const dirty = Object.keys(edits).length;
  const failed = Object.keys(problems).length;

  // Every change of the edits is kept in the browser until the server confirms the cells. Nothing
  // is written on the mount or as the grid turns writable: the edits are empty then, and writing
  // would renew an old draft's age or delete it.
  const couldWrite = useRef(false);
  useEffect(() => {
    if (editable && couldWrite.current) writeDraft(draftId, { ...pending, ...edits });
    couldWrite.current = editable;
  }, [edits, pending, editable, draftId]);

  const keep = useKeptOnLeave(draftId, edits, pending);
  // The one prompt of the page: the comments below leave theirs to it.
  const unsaved = dirty > 0 || unsavedComments > 0;
  useBlocker({
    // A session that ends goes to /login and keeps the draft; leaving otherwise asks first.
    shouldBlockFn: ({ next }) => {
      if (next.pathname === "/login") return false;
      keep();
      return !window.confirm(
        unsavedComments
          ? `Còn ${unsavedText(dirty, unsavedComments)} chưa lưu. Những gì đã nhập còn trong bản nháp trên máy này, nhưng chưa được lưu. Rời trang?`
          : `Còn ${dirty} ô chưa lưu vào sổ điểm. Các ô này còn trong bản nháp trên máy này, nhưng chưa được lưu. Rời trang?`,
      );
    },
    enableBeforeUnload: unsaved,
    disabled: !unsaved,
  });

  function change(key: string, text: string) {
    setEdits((current) => {
      if (text === savedText(saved.get(key), choicesAt(key))) {
        const { [key]: _gone, ...rest } = current;
        return rest;
      }
      // An edit keeps the entry it was typed against: a refetch must not move it, or a cell
      // someone else saved meanwhile would be overwritten without a conflict.
      const existing = current[key];
      const expected = existing ? existing.expected : (saved.get(key)?.entry ?? null);
      return { ...current, [key]: { text, expected } };
    });
    setProblems(({ [key]: _gone, ...rest }) => rest);
  }

  function discard(key: string) {
    setEdits(({ [key]: _gone, ...rest }) => rest);
    setProblems(({ [key]: _gone, ...rest }) => rest);
  }

  function restoreDraft() {
    setEdits((current) => ({ ...pending, ...current }));
    setPending(null);
  }

  const save = useMutation({
    mutationFn: async (sent: Record<string, Edit>) => {
      const cells = Object.entries(sent).map(([key, edit]) =>
        cellInput(key, edit, parseScore(edit.text), choicesAt(key)),
      );
      const { data, response, error } = await api.PUT("/api/setup/gradebooks/{id}/cells/", {
        params: { path: { id: book.id } },
        body: { cells },
      });
      if (data) return data;
      const body = error as unknown as { cells?: unknown; gradebook?: string[] } | undefined;
      if (response.status === 400 && isCellErrors(body?.cells)) throw new CellsRefused(body.cells);
      const locked = body?.gradebook?.includes("semester_locked");
      if (response.status === 400) throw new FormFailure(locked ? SEMESTER_LOCKED : GENERIC, {});
      throw new Error(`HTTP ${response.status}`);
    },
    onSuccess: (data, sent) => {
      // Show the saved cells at once; the refetch below is the server's word.
      queryClient.setQueryData(gradebookQuery(book.id).queryKey, (old) =>
        old ? applySaved(old, sent, data.cells) : old,
      );
      setEdits((current) => {
        const next = { ...current };
        for (const { column, student, entry } of data.cells) {
          const key = keyOf(column, student);
          const typed = next[key];
          if (!typed) continue;
          if (typed.text === sent[key]?.text) delete next[key];
          else next[key] = { ...typed, expected: entry };
        }
        return next;
      });
      // Also when the page was left meanwhile.
      const confirmed = data.cells.flatMap(({ column, student }) => {
        const key = keyOf(column, student);
        return sent[key] ? [[key, sent[key]] as const] : [];
      });
      confirmDraft(draftId, Object.fromEntries(confirmed));
      setProblems({});
      setFailure(undefined);
    },
    onError: (error, sent) => {
      if (error instanceof CellsRefused) {
        // Only for a cell still holding the text that was sent: a verdict on other text is stale.
        const refused = error.cells.filter((c) => {
          const key = keyOf(c.column, c.student);
          return latest.current[key]?.text === sent[key]?.text;
        });
        setProblems(
          Object.fromEntries(
            refused.map((c) => [keyOf(c.column, c.student), { code: c.code, current: c.current }]),
          ),
        );
        setRefusedFirst(refused[0] ? keyOf(refused[0].column, refused[0].student) : null);
        setFailure(undefined);
      } else {
        // A 400 that is no cell's verdict (a lock, a rule only the database holds) has its own
        // words; anything else is a server or network problem, not a verdict on what was typed.
        setFailure(formMessage(error));
      }
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: [...GRADEBOOK_KEY, book.id] }),
  });

  function submit() {
    if (!editable || save.isPending || dirty === 0) return;
    // Text that is no score is caught here: NaN would reach the server as null, a clearing.
    const invalid = Object.entries(edits).filter(
      ([key, edit]) => !choicesAt(key) && parseScore(edit.text).kind === "invalid",
    );
    if (invalid.length) {
      setProblems((current) => ({
        ...current,
        ...Object.fromEntries(invalid.map(([key]) => [key, { code: "invalid" as const }])),
      }));
      inputs.current.get(invalid[0]?.[0] ?? "")?.focus();
      return;
    }
    save.mutate(edits);
  }

  /** A refused submit named the empty cells: mark them and move to the first. */
  function markIncomplete(cells: EmptyCell[]) {
    setProblems(
      Object.fromEntries(cells.map((c) => [keyOf(c.column, c.student), { code: "incomplete" }])),
    );
    const first = cells[0];
    setRefusedFirst(first ? keyOf(first.column, first.student) : null);
  }

  function focusAt(row: number, column: number, step: [number, number]) {
    const [dr, dc] = step;
    let r = row + dr;
    let c = column + dc;
    while (r >= 0 && r < book.students.length && c >= 0 && c < book.columns.length) {
      const student = book.students[r];
      const col = book.columns[c];
      const input = student && col && inputs.current.get(keyOf(col.id, student.id));
      if (input) {
        input.focus();
        return;
      }
      r += dr;
      c += dc;
    }
  }

  function onKeyDown(event: React.KeyboardEvent, row: number, column: number, key: string) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      submit();
      return;
    }
    if (event.altKey && event.code === "KeyH") {
      event.preventDefault();
      if (saved.get(key)) setHistoryOf(key);
      return;
    }
    // Arrows move from a level select too: left to it, some browsers would pick the next level.
    // Alt+arrow still opens it; a Đ/CĐ select keeps its own arrows.
    const arrows =
      !(event.target instanceof HTMLSelectElement) || (choicesAt(key) === LEVELS && !event.altKey);
    const step: Record<string, [number, number] | undefined> = {
      Enter: [event.shiftKey ? -1 : 1, 0],
      ArrowDown: arrows ? [1, 0] : undefined,
      ArrowUp: arrows ? [-1, 0] : undefined,
      ArrowLeft: arrows ? [0, -1] : undefined,
      ArrowRight: arrows ? [0, 1] : undefined,
    };
    const move = step[event.key];
    if (!move) return;
    event.preventDefault();
    focusAt(row, column, move);
  }

  // After a refusal the first refused cell takes focus, once the grid is writable again (a
  // disabled select cannot hold it).
  useEffect(() => {
    if (refusedFirst && !save.isPending) {
      inputs.current.get(refusedFirst)?.focus();
      setRefusedFirst(null);
    }
  }, [refusedFirst, save.isPending]);

  let status = "Đã lưu";
  if (save.isPending) status = "Đang lưu…";
  else if (failed) status = `Lỗi ${failed} ô`;
  else if (dirty) status = `Chưa lưu ${dirty} ô`;

  const conflicts = Object.entries(problems).filter(([, p]) => p.code === "conflict");

  /** A column's head: its name, and its release or the button for it. */
  const columnHead = (column: GradebookColumn, name: string) => (
    <th key={column.id} scope="col" className="px-2 py-2 text-center align-bottom">
      <span className="font-semibold">{name}</span>
      {column.released_at ? (
        <span className="block text-xs font-normal italic text-ink-3">đã công bố</span>
      ) : (
        canEnter &&
        !book.semester_locked && (
          <Button
            variant="quiet"
            className="h-auto text-xs font-normal"
            disabled={dirty > 0 || save.isPending}
            title={dirty > 0 ? "Lưu các ô đã nhập trước khi công bố" : undefined}
            aria-label={`Công bố cột ${columnLabel(column)}`}
            onClick={() => setReleasing(column)}
          >
            Công bố cột
          </Button>
        )
      )}
    </th>
  );

  return (
    <div className="grid gap-4">
      {editable && pending && (
        <section
          aria-label="Bản nháp chưa lưu"
          className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm italic text-ink-3"
        >
          <span>Còn {Object.keys(pending).length} ô chưa lưu từ lần trước</span>
          <Button variant="quiet" onClick={restoreDraft}>
            Khôi phục
          </Button>
          <Button variant="quiet" onClick={() => setPending(null)}>
            Bỏ
          </Button>
        </section>
      )}
      <ReturnNote book={book} />
      {/* One scroll box in both directions: a sticky head and a pinned name column only work
          against the box that scrolls, so it is as tall as the window under the top bar. It is
          `relative` so the cells' sr-only text stays inside it instead of widening the page. */}
      <div className="relative max-h-[calc(100dvh-8rem)] overflow-auto">
        <table className="w-full border-collapse text-sm">
          <caption className="sr-only">
            Điểm {book.subject_name} lớp {book.class_name}, {book.term_name}
          </caption>
          <thead className="sticky top-0 z-20 bg-background">
            <tr className="border-b border-border">
              <th
                scope="col"
                rowSpan={primary ? 2 : undefined}
                className="sticky left-0 z-10 bg-background px-2 py-2 text-left font-semibold"
              >
                Học sinh
              </th>
              {primary
                ? CHECKPOINTS.map(([name, kinds]) => (
                    <th
                      key={name}
                      scope="colgroup"
                      colSpan={book.columns.filter((c) => kinds.includes(c.kind)).length}
                      className="border-l border-border px-2 pt-2 text-center font-semibold"
                    >
                      {name}
                    </th>
                  ))
                : book.columns.map((column) => columnHead(column, columnLabel(column)))}
              {!primary && (
                <th
                  scope="col"
                  className="border-l border-border px-2 py-2 text-center align-bottom font-semibold"
                >
                  {averageHead}
                </th>
              )}
              {hasYear && (
                <th scope="col" className="px-2 py-2 text-center align-bottom font-semibold">
                  Cả năm
                </th>
              )}
              {hasArrivals && (
                <th
                  scope="col"
                  rowSpan={primary ? 2 : undefined}
                  className="border-l border-border px-2 py-2 text-left align-bottom"
                >
                  Từ trường cũ
                </th>
              )}
            </tr>
            {primary && (
              <tr className="border-b border-border">
                {book.columns.map((column) =>
                  columnHead(column, isLevel(column.kind) ? "Mức" : "Điểm"),
                )}
              </tr>
            )}
          </thead>
          <tbody>
            {book.students.map((student, row) => (
              <tr
                key={student.id}
                className={cn("border-b border-border", !student.in_class && "text-ink-3")}
              >
                <th
                  scope="row"
                  // On a phone a long name wraps: pinned at full width it would cover the cells.
                  className="sticky left-0 z-[5] bg-background px-2 py-1 text-left font-normal whitespace-nowrap max-sm:max-w-36 max-sm:min-w-28 max-sm:whitespace-normal"
                >
                  {student.name}
                  {!student.in_class && (
                    <span className="block text-xs italic sm:ml-2 sm:inline">
                      đã rời lớp{student.left_on && ` từ ${viDate(student.left_on, false)}`}
                    </span>
                  )}
                  {student.arrival && (
                    <>
                      <span className="block w-fit rounded-full border border-foreground px-2 text-xs whitespace-nowrap sm:ml-2 sm:inline">
                        Chuyển đến {viDate(student.arrival.arrived_on, false)}
                      </span>
                      {student.arrival.source_school && (
                        <span className="block text-xs text-ink-3">
                          {student.arrival.source_school}
                          {" · "}
                          <a
                            className="underline"
                            href={`/api/setup/gradebooks/${book.id}/students/${student.id}/transfer/document/`}
                          >
                            Hồ sơ chuyển
                          </a>
                        </span>
                      )}
                    </>
                  )}
                </th>
                {book.columns.map((column, col) => {
                  const key = keyOf(column.id, student.id);
                  const cell = saved.get(key);
                  const edit = edits[key];
                  const picks = choices.get(column.id) ?? null;
                  const text = edit?.text ?? savedText(cell, picks);
                  const problem = problems[key];
                  const live = editable && student.in_class;
                  const label = `${student.name}, ${columnLabel(column)}`;
                  return (
                    <td key={column.id} className="group px-1 py-1 text-center align-top">
                      <div className="flex items-center justify-center gap-1">
                        {live ? (
                          <CellField
                            name={label}
                            choices={picks}
                            whole={primary}
                            text={text}
                            locked={save.isPending}
                            invalid={!!problem}
                            describedBy={problem ? `err-${key}` : undefined}
                            refs={inputs.current}
                            cellKey={key}
                            onChange={(value) => change(key, value)}
                            onKeyDown={(event) => onKeyDown(event, row, col, key)}
                          />
                        ) : edit ? (
                          // Typed text on a row that can no longer be scored: shown, never sent
                          // silently, and the person can drop it.
                          <>
                            <span className="inline-block min-w-12 px-2 italic tabular-nums">
                              {textOf(edit.text, picks)}
                            </span>
                            <Button
                              variant="quiet"
                              className="h-auto text-xs font-normal"
                              disabled={save.isPending}
                              aria-label={`Bỏ ô này, ${label}`}
                              onClick={() => discard(key)}
                            >
                              Bỏ ô này
                            </Button>
                          </>
                        ) : (
                          <ReadCell
                            label={label}
                            text={picks ? resultLabel(cell?.result) : formatScore(cell?.value)}
                            level={isLevel(column.kind) ? levelName(cell?.result) : undefined}
                          />
                        )}
                        {cell && (
                          <HistoryButton
                            book={book.id}
                            column={column.id}
                            student={student.id}
                            label={label}
                            open={historyOf === key}
                            onOpenChange={(open) => setHistoryOf(open ? key : null)}
                            changed={cell.changed_after_release}
                            tabbable={!live}
                            returnFocusTo={inputs.current.get(key)}
                          />
                        )}
                      </div>
                      {problem && (
                        <p id={`err-${key}`} className="text-xs text-destructive">
                          {problem.code === "invalid" && NOT_A_NUMBER}
                          {problem.code === "incomplete" &&
                            (isLevel(column.kind) ? "Chưa có mức" : INCOMPLETE)}
                          {problem.code !== "invalid" &&
                            problem.code !== "incomplete" &&
                            CELL_ERROR[problem.code]}
                          {problem.code === "conflict" && problem.current && (
                            <span className="block tabular-nums">
                              Hiện có: {currentText(problem.current, picks)}
                            </span>
                          )}
                        </p>
                      )}
                    </td>
                  );
                })}
                {student.averages && (
                  <AverageCell
                    label={`${student.name}, ${averageHead}`}
                    average={student.averages.semester}
                    commentOnly={commentOnly}
                    className="border-l border-border"
                  />
                )}
                {hasYear && student.averages?.year && (
                  <AverageCell
                    label={`${student.name}, Cả năm`}
                    average={student.averages.year}
                    commentOnly={commentOnly}
                  />
                )}
                {hasArrivals && (
                  <td className="border-l border-border px-2 py-1 align-top text-sm">
                    {student.arrival && (
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span aria-hidden className="tabular-nums">
                          {carriedText(student, book)}
                        </span>
                        <span className="sr-only">
                          {`Kết quả mang sang của ${student.name}: ${carriedText(student, book)}`}
                        </span>
                        {student.can_carry && (
                          <Button
                            variant="secondary"
                            className="h-auto px-2 py-1 text-xs"
                            aria-label={`Nhập kết quả mang sang, ${student.name}`}
                            onClick={() => setCarrying(student.id)}
                          >
                            Nhập kết quả mang sang
                          </Button>
                        )}
                      </div>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {book.students.length === 0 && (
        <p className="italic text-ink-3">Chưa có học sinh nào trong lớp trong học kỳ này.</p>
      )}
      {conflicts.length > 0 && (
        <ul className="grid gap-2" aria-label="Ô bị lưu trước">
          {conflicts.map(([key, problem]) => {
            const [column, student] = key.split(":").map(Number) as [number, number];
            const mine = edits[key];
            const current = problem.current;
            const level = choicesAt(key) === LEVELS;
            const keepLabel = level ? "Giữ mức của tôi" : "Giữ số của tôi";
            const takeLabel = level ? "Dùng mức đang có" : "Dùng số đang có";
            return (
              <li key={key} className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                <span className="text-destructive">
                  {names.get(student)}, {labels.get(column)}: có người vừa lưu{" "}
                  <span className="tabular-nums">
                    {current ? currentText(current, choicesAt(key)) : "ô trống"}
                  </span>
                  {current && ` (${current.entered_by_name}, ${stamp(current.entered_at)})`}. Bạn đã
                  nhập{" "}
                  <span className="tabular-nums">
                    {mine ? textOf(mine.text, choicesAt(key)) : "ô trống"}
                  </span>
                  .
                </span>
                <Button
                  variant="quiet"
                  disabled={save.isPending}
                  aria-label={`${keepLabel}, ${names.get(student)} ${labels.get(column)}`}
                  onClick={() => {
                    setEdits((c) => ({
                      ...c,
                      [key]: { text: mine?.text ?? "", expected: current?.entry ?? null },
                    }));
                    setProblems(({ [key]: _gone, ...rest }) => rest);
                  }}
                >
                  {keepLabel}
                </Button>
                <Button
                  variant="quiet"
                  disabled={save.isPending}
                  aria-label={`${takeLabel}, ${names.get(student)} ${labels.get(column)}`}
                  onClick={() => discard(key)}
                >
                  {takeLabel}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <FormError message={failure} />
      <div className="flex flex-wrap items-center gap-4">
        {editable && (
          <>
            <Button type="button" onClick={submit} disabled={save.isPending || dirty === 0}>
              Lưu
            </Button>
            <p
              role="status"
              className={cn("text-sm italic", failed ? "text-destructive" : "text-ink-3")}
            >
              {status}
            </p>
          </>
        )}
        <StepActions
          book={book}
          busy={dirty > 0 || save.isPending || unsavedComments > 0}
          onIncomplete={markIncomplete}
        />
      </div>
      {!canEnter && <p className="italic text-ink-3">Bạn chỉ xem được sổ điểm này.</p>}
      {canEnter && !editable && <p className="italic text-ink-3">Các ô đang khóa.</p>}
      {primary && <GradebookComments book={book} onUnsaved={setUnsavedComments} />}
      <StepList steps={book.steps} />
      <ReleaseDialog book={book} column={releasing} onClose={() => setReleasing(null)} />
      {carryingStudent && (
        <TransferDialog
          key={carryingStudent.id}
          book={book}
          student={carryingStudent}
          onClose={() => setCarrying(null)}
        />
      )}
    </div>
  );
}

function textOf(text: string, choices: Choices): string {
  if (choices) return resultLabel(text) || "ô trống";
  return text.trim() === "" ? "ô trống" : text.trim();
}

function currentText(current: CurrentEntry, choices: Choices): string {
  const text = choices ? resultLabel(current.result) : formatScore(current.value);
  return text || "ô trống";
}

const levelName = (result: string | null | undefined) =>
  LEVELS.find((l) => l.value === result)?.name;

/** A cell that takes no entry. A level's full name is read with its cell. */
function ReadCell({ label, text, level }: { label: string; text: string; level?: string }) {
  return (
    <span className="inline-block min-w-12 px-2 tabular-nums" title={level}>
      {level ? (
        <>
          <span aria-hidden>{text}</span>
          <span className="sr-only">{`${label}: ${level}`}</span>
        </>
      ) : (
        text
      )}
    </span>
  );
}

function CellField({
  name,
  choices,
  whole,
  text,
  locked,
  invalid,
  describedBy,
  refs,
  cellKey,
  onChange,
  onKeyDown,
}: {
  name: string;
  choices: Choices;
  whole: boolean; // a Primary test takes a whole number
  text: string;
  locked: boolean; // a save is in flight: what was sent must not change under it
  invalid: boolean;
  describedBy?: string;
  refs: Map<string, HTMLInputElement | HTMLSelectElement>;
  cellKey: string;
  onChange: (text: string) => void;
  onKeyDown: (event: React.KeyboardEvent) => void;
}) {
  const shared = {
    "aria-label": name,
    "aria-invalid": invalid || undefined,
    "aria-describedby": describedBy,
    onKeyDown,
  };
  const frame = cn(
    "h-8 rounded-md border border-input bg-transparent px-1 text-center tabular-nums outline-none",
    "focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
    "aria-invalid:border-destructive aria-invalid:bg-[var(--color-error-wash)] aria-invalid:text-destructive",
  );
  if (choices) {
    const level = levelName(text);
    const levels = choices === LEVELS;
    return (
      <select
        {...shared}
        aria-label={level ? `${name}: ${level}` : name}
        title={level}
        onKeyDown={(event) => {
          // T, H or C typed in either case. A select's own type-ahead is not relied on, and a
          // shortcut (Cmd+C, Alt+H) is no letter.
          const typed =
            levels && !event.ctrlKey && !event.metaKey && !event.altKey
              ? LEVELS.find((l) => l.label === event.key.toUpperCase())
              : undefined;
          if (!typed) return onKeyDown(event);
          event.preventDefault();
          onChange(typed.value);
        }}
        className={cn(frame, levels ? "w-16" : "w-24")}
        value={text}
        disabled={locked}
        ref={(el) => {
          if (el) refs.set(cellKey, el);
          else refs.delete(cellKey);
        }}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="" />
        {choices.map((r) => (
          <option key={r.value} value={r.value}>
            {r.label}
          </option>
        ))}
      </select>
    );
  }
  return (
    <input
      {...shared}
      className={cn(frame, "w-14")}
      inputMode={whole ? "numeric" : "decimal"}
      autoComplete="off"
      value={text}
      readOnly={locked}
      ref={(el) => {
        if (el) refs.set(cellKey, el);
        else refs.delete(cellKey);
      }}
      onFocus={(event) => event.target.select()}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

function HistoryButton({
  book,
  column,
  student,
  label,
  open,
  onOpenChange,
  changed,
  tabbable,
  returnFocusTo,
}: {
  book: number;
  column: number;
  student: number;
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  changed: boolean;
  tabbable: boolean; // no field to press Alt+H in: the button is the way in
  returnFocusTo: HTMLElement | undefined;
}) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          tabIndex={tabbable ? 0 : -1}
          aria-label={`Lịch sử ${label}`}
          title={changed ? "Đã sửa sau khi công bố" : "Lịch sử ô này"}
          className={cn(
            "rounded p-0.5 text-ink-3 hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring",
            changed
              ? "text-destructive"
              : "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100",
          )}
        >
          <History aria-hidden="true" className="size-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-80 text-sm"
        onCloseAutoFocus={(event) => {
          if (!returnFocusTo) return; // no field: the button gets the focus back
          event.preventDefault();
          returnFocusTo.focus();
        }}
      >
        <HistoryList
          book={book}
          column={column}
          student={student}
          label={label}
          changed={changed}
        />
      </PopoverContent>
    </Popover>
  );
}

function HistoryList({
  book,
  column,
  student,
  label,
  changed,
}: {
  book: number;
  column: number;
  student: number;
  label: string;
  changed: boolean;
}) {
  const history = useQuery(cellHistoryQuery(book, column, student));
  return (
    <div className="grid gap-2">
      <p className="font-semibold">Lịch sử: {label}</p>
      {changed && (
        <p className="text-xs italic text-destructive">Đã sửa sau khi công bố cột này.</p>
      )}
      {history.isPending && <p className="italic text-ink-3">Đang tải…</p>}
      {history.isError && (
        <p role="alert" className="text-destructive">
          Không tải được lịch sử.
        </p>
      )}
      <ol aria-label="Các lần nhập" className="grid gap-1">
        {history.data?.map((entry) => (
          <li key={entry.id} className="grid grid-cols-[3rem_1fr] gap-2">
            <span className="tabular-nums font-semibold">
              {entry.result ? resultLabel(entry.result) : formatScore(entry.value) || "trống"}
            </span>
            <span className="text-ink-3">
              {entry.entered_by_name}, {stamp(entry.entered_at)}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** Công bố cột: asks first (a release is once, and a change after it is flagged). */
function ReleaseDialog({
  book,
  column,
  onClose,
}: {
  book: GradebookDetail;
  column: GradebookColumn | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const release = useMutation({
    mutationFn: async (target: GradebookColumn) => {
      const { data, response, error } = await api.POST(
        "/api/setup/gradebooks/{id}/columns/{column}/release/",
        { params: { path: { id: book.id, column: target.id } } },
      );
      if (data) return data;
      const body = error as unknown as { students?: { name: string }[] } | undefined;
      if (response.status === 400 && Array.isArray(body?.students))
        throw new Incomplete(body.students.map((s) => s.name));
      if (response.status === 400)
        throw new FormFailure("Cột này đã được công bố hoặc không còn công bố được.", {});
      throw new Error(NETWORK);
    },
    onSuccess: () => close(),
    // Not awaited: a failure is said at once.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: [...GRADEBOOK_KEY, book.id] });
    },
  });
  // Every way out clears the last refusal, so the next column opens clean.
  function close() {
    release.reset();
    onClose();
  }
  const error = release.error;
  const label = column ? columnLabel(column) : "";
  return (
    <Dialog open={column !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Công bố cột {label}?</DialogTitle>
          <DialogDescription>
            Cột chỉ công bố một lần. Sau đó vẫn sửa được điểm, nhưng mỗi lần sửa đều được ghi lại và
            đánh dấu trong sổ.
          </DialogDescription>
        </DialogHeader>
        {error instanceof Incomplete ? (
          <FormError
            message={`Còn ${error.names.length} học sinh chưa có ${column && isLevel(column.kind) ? "mức ở" : "điểm"} cột ${label}: ${error.names.join(", ")}.`}
          />
        ) : (
          <FormError message={formMessage(error)} />
        )}
        <DialogFooter>
          <Button variant="secondary" onClick={close}>
            Hủy
          </Button>
          <Button disabled={release.isPending} onClick={() => column && release.mutate(column)}>
            Công bố
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The cached grid with the saved cells applied: what the server confirmed, until the refetch. */
function applySaved(
  old: GradebookDetail,
  sent: Record<string, Edit>,
  saved: { column: number; student: number; entry: number | null }[],
): GradebookDetail {
  const byStudent = new Map<number, typeof saved>();
  for (const cell of saved)
    byStudent.set(cell.student, [...(byStudent.get(cell.student) ?? []), cell]);
  const students = old.students.map((student): GradebookRow => {
    const changes = byStudent.get(student.id);
    if (!changes) return student;
    let cells = student.cells;
    for (const { column, entry } of changes) {
      const edit = sent[keyOf(column, student.id)];
      const before = cells.find((c) => c.column === column);
      cells = cells.filter((c) => c.column !== column);
      if (entry === null || !edit) continue;
      const parsed = parseScore(edit.text);
      const kind = old.columns.find((c) => c.id === column)?.kind ?? "";
      const choices = choicesOf(old, kind);
      cells.push({
        column,
        entry,
        value: !choices && parsed.kind === "value" ? parsed.value : null,
        result: choices ? resultOf(choices, edit.text) : null,
        changed_after_release: before?.changed_after_release ?? false,
      });
    }
    return { ...student, cells };
  });
  return { ...old, students };
}

/** A student's carried results for the Từ trường cũ cell, without the previous semester average. */
function carriedText(student: GradebookRow, book: GradebookDetail) {
  return (
    student.carried
      .filter(
        (c): c is typeof c & Pick<GradebookColumn, "kind"> =>
          c.kind !== "previous_semester_average",
      )
      .map(
        (c) =>
          `${columnLabel(c)} ${choicesOf(book, c.kind) ? resultLabel(c.result) : formatScore(c.value)}`,
      )
      .join(" · ") || "–"
  );
}

function AverageCell({
  label,
  average,
  commentOnly,
  className,
}: {
  label: string;
  average: Average;
  commentOnly: boolean;
  className?: string;
}) {
  const shown = describeAverage(average, commentOnly);
  return (
    <td className={cn("px-2 py-1 text-center align-middle tabular-nums", className)}>
      <span
        aria-hidden
        title={shown.why}
        className={cn(
          shown.provisional && "whitespace-nowrap italic",
          shown.alert && "text-destructive",
        )}
      >
        {shown.text}
        {shown.provisional && <span className="text-xs text-ink-3"> tạm</span>}
      </span>
      <span className="sr-only">{`${label}: ${shown.spoken}`}</span>
    </td>
  );
}
