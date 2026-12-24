import {
  useIsFetching,
  useMutation,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "@/api/client";
import {
  type CommentRowError,
  GRADEBOOK_KEY,
  type GradebookDetail,
  type GradebookRow,
  gradebookQuery,
} from "@/api/grades";
import { meQuery } from "@/api/queries";
import { FormError, formMessage } from "@/components/auth-page";
import { ConflictChoice, DraftBanner, GoneNote } from "@/components/draft-controls";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { viDate } from "@/lib/attendance";
import {
  commentDraftKey,
  confirmDraft,
  type DraftEdit,
  readDraft,
  useDraftedEdits,
  useGoneStudents,
} from "@/lib/drafts";
import { commentFailure, stamp } from "@/lib/grades";
import { cn } from "@/lib/utils";

type Edits = Record<string, DraftEdit>;

const NOT_ENROLLED = "Học sinh không còn trong lớp.";

/** A body names rows: `comments` of a 400 is also `["duplicate"]` and the field errors of a
 * malformed one, which get the form's message. */
function isRowErrors(rows: unknown): rows is CommentRowError[] {
  return (
    Array.isArray(rows) && rows.length > 0 && rows.every((r) => typeof r?.student === "number")
  );
}

/** The save was refused: these rows. */
class RowsRefused extends Error {
  constructor(readonly rows: CommentRowError[]) {
    super("rows");
  }
}

/** A Primary gradebook's one comment per student. Typed text is kept in `edits` until the server
 * confirms it. `onUnsaved`: how many are typed and unsaved, which the page asks about on leaving
 * and which hold the book's submit. */
export function GradebookComments({
  book,
  onUnsaved,
}: {
  book: GradebookDetail;
  onUnsaved: (count: number) => void;
}) {
  const queryClient = useQueryClient();
  const { data: me } = useSuspenseQuery(meQuery);
  const editable = book.can_enter && book.status === "draft" && !book.semester_locked;
  const draftId = commentDraftKey(me.account.id, book.id);
  const [refused, setRefused] = useState<number | null>(null);
  // Why the server refused a student's row, until the row changes.
  const [problems, setProblems] = useState<Record<number, CommentRowError["code"]>>({});
  const rows = useRef(new Map<number, HTMLLIElement>());
  const list = useRef<HTMLOListElement>(null);
  const goneNote = useRef<HTMLDivElement>(null);

  const { edits, setEdits, pending, setPending } = useDraftedEdits({
    draftId,
    editable,
    openParts: () => new Set(book.students.filter((s) => s.in_class).map((s) => String(s.id))),
  });
  const dirty = Object.keys(edits).length;
  const [gone, setGone] = useGoneStudents({
    students: book.students,
    edits,
    setEdits,
    editable,
  });

  useEffect(() => onUnsaved(dirty), [dirty, onUnsaved]);

  // Locked meanwhile: nothing typed is left, so neither is a refusal of it.
  useEffect(() => {
    if (!editable) setProblems((current) => (Object.keys(current).length ? {} : current));
  }, [editable]);

  /** Typed against a comment that is no longer the current one. */
  const stale = (student: GradebookRow) => {
    const typed = edits[student.id];
    return typed !== undefined && typed.expected !== (student.comment?.id ?? null);
  };

  /** Why a row's typed text cannot be saved as it stands, when it is not a newer comment. */
  const left = (student: GradebookRow) =>
    edits[student.id] !== undefined &&
    (!student.in_class || problems[student.id] === "not_enrolled");

  /** Refused as saved meanwhile, and the refetch that would show the newer one has not come. */
  const unseen = (student: GradebookRow) =>
    problems[student.id] === "changed_meanwhile" && !stale(student);

  const forget = (student: number) => setProblems(({ [student]: _gone, ...rest }) => rest);

  function change(student: GradebookRow, text: string) {
    forget(student.id);
    setEdits((current) => {
      if (text === (student.comment?.text ?? "")) {
        const { [student.id]: _gone, ...rest } = current;
        return rest;
      }
      // An edit keeps the comment it was typed against: a refetch must not move it, or someone
      // else's comment would be overwritten without a conflict.
      const typed = current[student.id];
      const expected = typed ? typed.expected : (student.comment?.id ?? null);
      return { ...current, [student.id]: { text, expected } };
    });
  }

  /** A row's field, or its button where it has none (a student who left). */
  const rowControl = (student: number) =>
    rows.current.get(student)?.querySelector<HTMLElement>("textarea, button");

  /** The row's buttons go once used: the focus stays on the row. */
  function discard(student: number) {
    setEdits(({ [student]: _gone, ...rest }) => rest);
    forget(student);
    // A row without a field loses its button with this: the list takes the focus.
    const field = rows.current.get(student)?.querySelector("textarea");
    (field ?? list.current)?.focus();
  }

  const save = useMutation({
    mutationFn: async (sent: Edits) => {
      const { data, response, error } = await api.PUT("/api/setup/gradebooks/{id}/comments/", {
        params: { path: { id: book.id } },
        body: {
          comments: Object.entries(sent).map(([student, edit]) => ({
            student: Number(student),
            text: edit.text.trim(),
            expected: edit.expected,
          })),
        },
      });
      if (data) return data;
      const rows: unknown = error?.comments;
      if (response.status === 400 && isRowErrors(rows)) throw new RowsRefused(rows);
      throw commentFailure(response.status, error);
    },
    onSuccess: (data, sent) => {
      queryClient.setQueryData(gradebookQuery(book.id).queryKey, data);
      confirmDraft(draftId, sent); // also when the page was left meanwhile
      setProblems({});
      setGone([]);
    },
    onError: (error) => {
      if (!(error instanceof RowsRefused)) return;
      setProblems(Object.fromEntries(error.rows.map((r) => [r.student, r.code])));
      setRefused(error.rows[0]?.student ?? null);
    },
    // Done or not, the gradebook is the server's word. Awaited only for refused rows, whose focus
    // needs the list read again; any other failure is said at once.
    onSettled: (_, error) => {
      const read = queryClient.invalidateQueries({ queryKey: [...GRADEBOOK_KEY, book.id] });
      return error instanceof RowsRefused || !error ? read : undefined;
    },
  });

  // A save whose answer was lost may be on the server: until the book is read again, the old
  // comment typed back would pass for no change. A paused read (offline) does not hold.
  const reading = useIsFetching({ queryKey: gradebookQuery(book.id).queryKey, exact: true }) > 0;
  const busy = save.isPending || (save.isError && reading);

  // After a refusal the first refused row takes focus, once its field takes input again; when
  // that student is no longer listed, the message naming them.
  useEffect(() => {
    // The refetch after a refusal can land in the cache before it is rendered here.
    const rendered = queryClient.getQueryData(gradebookQuery(book.id).queryKey) === book;
    if (refused === null || save.isPending || !rendered) return;
    const row = rows.current.get(refused);
    const target = row ? row.querySelector<HTMLElement>("textarea, button") : goneNote.current;
    if (!target) return; // the message is not up yet
    target.focus();
    setRefused(null);
  }, [refused, save.isPending, gone, book, queryClient]);

  // A book that turns writable again (unlocked, returned) drops the refusal that said it was not.
  const { reset } = save;
  useEffect(() => {
    if (editable) reset();
  }, [editable, reset]);

  const failed = book.students.filter((s) => stale(s) || left(s) || unseen(s)).length;

  function submit() {
    if (!editable || busy || dirty === 0) return;
    setGone([]);
    // A row that cannot be saved as it stands holds the save: the others would be refused with it.
    const held = book.students.find((s) => stale(s) || left(s));
    if (held) setRefused(held.id);
    else save.mutate(edits);
  }

  let status = "Đã lưu";
  if (save.isPending) status = "Đang lưu…";
  else if (failed) status = `Lỗi ${failed} học sinh`;
  else if (dirty) status = `Chưa lưu ${dirty} nhận xét`;
  else if (gone.length) status = "Chưa lưu";
  const failure = save.error instanceof RowsRefused ? undefined : formMessage(save.error);

  // The grid already says the class is empty: no heading over nothing.
  if (book.students.length === 0 && gone.length === 0) return null;
  return (
    <section aria-labelledby="comments" className="mt-4 grid max-w-4xl gap-3">
      <h2 id="comments" className="font-serif text-2xl font-bold">
        Nhận xét
      </h2>
      {/* Unless the refused save already says so. */}
      {!editable && !failure?.includes("bản nháp") && readDraft(draftId) !== null && (
        <p className="text-sm font-semibold">Những gì chưa lưu còn trong bản nháp trên máy này.</p>
      )}
      {editable && pending && (
        <DraftBanner
          label="Bản nháp nhận xét chưa lưu"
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
          Còn {Object.keys(pending).length} nhận xét chưa lưu từ lần trước
        </DraftBanner>
      )}
      <form
        noValidate
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <ol
          ref={list}
          tabIndex={-1}
          aria-label="Nhận xét từng học sinh"
          className="divide-y divide-border"
        >
          {book.students.map((student) => {
            const typed = edits[student.id];
            const newer = stale(student) && !left(student);
            const cannot = left(student);
            const refetching = unseen(student) && !cannot;
            const bad = newer || cannot || refetching;
            const saved = student.comment?.text ?? "";
            const problemId = `comment-problem-${student.id}`;
            return (
              <li
                key={student.id}
                ref={(el) => {
                  if (el) rows.current.set(student.id, el);
                  else rows.current.delete(student.id);
                }}
                className="grid gap-1 py-2 text-sm md:grid-cols-[minmax(10rem,14rem)_minmax(0,1fr)] md:gap-4"
              >
                <div>
                  <h3 className="font-sans font-semibold wrap-anywhere">{student.name}</h3>
                  {!student.in_class && (
                    <p className="italic text-ink-3">
                      đã rời lớp{student.left_on && ` từ ${viDate(student.left_on, false)}`}
                    </p>
                  )}
                </div>
                <div className="grid gap-1">
                  {editable && student.in_class ? (
                    <Textarea
                      aria-label={`Nhận xét, ${student.name}`}
                      aria-invalid={bad || undefined}
                      aria-describedby={bad ? problemId : undefined}
                      rows={1}
                      maxLength={1000}
                      className="field-sizing-content min-h-9 py-1.5"
                      disabled={busy}
                      value={typed?.text ?? saved}
                      onChange={(event) => change(student, event.target.value)}
                    />
                  ) : (
                    <p
                      className={cn(
                        "whitespace-pre-line wrap-anywhere",
                        !saved && "italic text-ink-3",
                      )}
                    >
                      {saved || "Chưa có nhận xét."}
                    </p>
                  )}
                  {bad && (
                    <div id={problemId} className="grid gap-1 text-destructive">
                      {refetching && <p>Đã có nhận xét mới hơn.</p>}
                      {newer && (
                        <p className="wrap-anywhere">
                          Đã có nhận xét mới hơn: {saved || "(đã xóa)"}
                          {student.comment &&
                            ` · ${student.comment.by_name}, ${stamp(student.comment.at)}`}
                        </p>
                      )}
                      {cannot && (
                        <p className="wrap-anywhere">
                          {NOT_ENROLLED} Bạn đã nhập: {typed?.text || "(để trống)"}
                        </p>
                      )}
                      {newer && (
                        <ConflictChoice
                          name={student.name}
                          takeLabel="Dùng nhận xét đang có"
                          disabled={busy}
                          onKeep={() => {
                            forget(student.id);
                            setEdits((current) => ({
                              ...current,
                              [student.id]: {
                                text: typed?.text ?? "",
                                expected: student.comment?.id ?? null,
                              },
                            }));
                            rowControl(student.id)?.focus();
                          }}
                          onTake={() => discard(student.id)}
                        />
                      )}
                    </div>
                  )}
                  {typed && !newer && (
                    <Button
                      type="button"
                      variant="quiet"
                      disabled={busy}
                      aria-label={`Bỏ thay đổi nhận xét, ${student.name}`}
                      className="justify-self-start"
                      onClick={() => discard(student.id)}
                    >
                      Bỏ thay đổi
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
        <FormError message={failure} />
        <GoneNote ref={goneNote} names={gone} />
        {editable && book.students.length > 0 && (
          <div className="flex items-center gap-4">
            <Button type="submit" disabled={busy || dirty === 0}>
              Lưu nhận xét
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
    </section>
  );
}
