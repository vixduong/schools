import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { createFileRoute, Link, useBlocker } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { api } from "@/api/client";
import {
  type ConductLevel,
  type ConductRatingInput,
  type ConductRowError,
  type ConductSheet,
  type ConductStudent,
  conductQuery,
  GRADEBOOK_KEY,
} from "@/api/grades";
import { meQuery } from "@/api/queries";
import { Field, FormError, fieldError, formMessage } from "@/components/auth-page";
import { PageHead } from "@/components/page-head";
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
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { viDate } from "@/lib/attendance";
import {
  CONDUCT_LEVELS,
  conductFailure,
  conductLabel,
  labelOf,
  LOCKED_REFUSAL,
  ROW_PROBLEM,
  YEAR_WHY,
} from "@/lib/conduct";
import {
  conductDraftKey,
  confirmDraft,
  type DraftEdit,
  readDraft,
  useConfirmedDraft,
  writeDraft,
} from "@/lib/drafts";
import { stamp } from "@/lib/grades";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/classes/$classId/conduct")({
  validateSearch: (search: Record<string, unknown>): { term?: number } => ({
    term: Number(search.term) || undefined,
  }),
  component: Screen,
});

function Screen() {
  const classId = Number(Route.useParams().classId);
  const asked = Route.useSearch().term;
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const query = conductQuery(classId, asked);
  const sheet = useQuery({ ...query, placeholderData: keepPreviousData });
  // The class's name and terms stay while another term loads or fails to.
  const known =
    sheet.data ??
    queryClient
      .getQueriesData<ConductSheet>({ queryKey: [...GRADEBOOK_KEY, "conduct", classId] })
      .find(([, cached]) => cached)?.[1];
  const data = sheet.isPlaceholderData ? undefined : sheet.data;
  const terms = known?.terms ?? [];
  const term = terms.find((t) => t.id === (asked ?? known?.term));
  const firstTerm = terms[0] && terms[0].id !== term?.id ? terms[0].id : undefined;

  return (
    <section className="grid gap-6">
      <PageHead
        title={`Rèn luyện${known ? ` lớp ${known.class_name}` : ""}`}
        lead="Kết quả rèn luyện của từng học sinh trong học kỳ."
        art="gradebook"
      />
      {sheet.isError && (
        <p role="alert" className="text-destructive">
          Không tải được bảng rèn luyện. Kiểm tra mạng rồi tải lại trang; nếu vẫn lỗi, bạn có thể
          không có quyền xem lớp này.
        </p>
      )}
      {!data && !sheet.isError && <p className="italic text-ink-3">Đang tải…</p>}
      {data && terms.length === 0 && (
        <p className="italic text-ink-3">Năm học của lớp chưa có học kỳ nào.</p>
      )}
      {term && (
        <div className="max-w-64">
          <Field id="term" label="Học kỳ">
            <NativeSelect
              id="term"
              value={term.id}
              // In the URL, so changing it asks about unsaved ratings as leaving does.
              onChange={(e) => navigate({ search: { term: Number(e.target.value) } })}
            >
              {terms.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </NativeSelect>
          </Field>
        </div>
      )}
      {term && (
        <Link
          to="/classes/$classId/results"
          params={{ classId: String(classId) }}
          search={{ term: term.id }}
          className="w-fit underline underline-offset-4"
        >
          Kết quả lớp
        </Link>
      )}
      {term && data && (
        <Sheet
          key={`${classId}-${term.id}`}
          classId={classId}
          term={term}
          firstTerm={firstTerm}
          sheet={data}
          sheetKey={query.queryKey}
        />
      )}
    </section>
  );
}

type Edits = Record<string, DraftEdit>;
/** What a student's row can change: this term's rating, and semester 1 from the previous School. */
type Part = "level" | "comment" | "first";
type Problem = ConductRowError["code"] | "no_level";

const keyOf = (student: number, part: Part) => `${student}:${part}`;
const studentOf = (key: string) => Number(key.split(":")[0]);
const studentsIn = (edits: Edits) => new Set(Object.keys(edits).map(studentOf));

/** Why what is typed for a row can no longer be saved: the sheet stopped offering that part. */
function shut(student: ConductStudent, edits: Edits): Problem | undefined {
  const typed = (part: Part) => edits[keyOf(student.id, part)] !== undefined;
  if (!student.rateable && (typed("level") || typed("comment"))) return "not_in_class";
  if (!student.first_semester?.can_carry && typed("first")) return "not_arrived";
  return undefined;
}

/** The server's value of a part, and the id of the rating it belongs to. */
function saved(student: ConductStudent, part: Part) {
  const rating = part === "first" ? student.first_semester : student.rating;
  const value = part === "comment" ? student.rating?.comment : rating?.level;
  return { value: value ?? "", id: rating?.id ?? null };
}

/** `ratings` of a 400 is also the field errors of a malformed body: those name no student and
 * get the form's message. */
function isRowErrors(rows: unknown): rows is ConductRowError[] {
  return (
    Array.isArray(rows) && rows.length > 0 && rows.every((r) => typeof r?.student === "number")
  );
}

/** The save was refused: these rows. */
class RowsRefused extends Error {
  constructor(readonly rows: ConductRowError[]) {
    super("rows");
  }
}

function toRatings(sheet: ConductSheet, edits: Edits, firstTerm: number | undefined) {
  return sheet.students.flatMap((student) => {
    const level = edits[keyOf(student.id, "level")];
    const comment = edits[keyOf(student.id, "comment")];
    const first = edits[keyOf(student.id, "first")];
    const rows: ConductRatingInput[] = [];
    const own = level ?? comment;
    if (own)
      rows.push({
        student: student.id,
        level: (level?.text ?? saved(student, "level").value) as ConductLevel,
        comment: (comment?.text ?? saved(student, "comment").value).trim(),
        expected: own.expected,
      });
    if (first && firstTerm !== undefined)
      rows.push({
        student: student.id,
        level: first.text as ConductLevel,
        comment: "",
        expected: first.expected,
        carried_term: firstTerm,
      });
    return rows;
  });
}

/** One class and term. Typed ratings are kept in `edits` until the server confirms them. */
function Sheet({
  classId,
  term,
  firstTerm,
  sheet,
  sheetKey,
}: {
  classId: number;
  term: { id: number; name: string };
  firstTerm: number | undefined;
  sheet: ConductSheet;
  sheetKey: ReturnType<typeof conductQuery>["queryKey"];
}) {
  const queryClient = useQueryClient();
  const { data: me } = useSuspenseQuery(meQuery);
  const editable = sheet.can_rate && !sheet.locked;
  const draftId = conductDraftKey(me.account.id, classId, term.id);

  const [edits, setEdits] = useState<Edits>({});
  const [problems, setProblems] = useState<Record<number, Problem>>({});
  const [excepting, setExcepting] = useState<ConductStudent | null>(null);
  const [refused, setRefused] = useState<number[] | null>(null);
  const [gone, setGone] = useState<string[]>([]);
  const rows = useRef(new Map<number, HTMLLIElement>());
  const latest = useRef(edits);
  latest.current = edits;
  const list = useRef<HTMLOListElement>(null);
  const goneNote = useRef<HTMLDivElement>(null);
  const names = useRef(new Map<number, string>()); // of every student the sheet has listed
  for (const s of sheet.students) names.current.set(s.id, s.name);

  // The stored draft, offered (never applied) until the person chooses: only the parts that can
  // still be changed.
  function storedDraft() {
    const open = new Set(
      sheet.students.flatMap((s) => [
        ...(s.rateable ? [keyOf(s.id, "level"), keyOf(s.id, "comment")] : []),
        ...(s.first_semester?.can_carry ? [keyOf(s.id, "first")] : []),
      ]),
    );
    const usable = Object.entries(readDraft(draftId) ?? {}).filter(([key]) => open.has(key));
    return usable.length ? Object.fromEntries(usable) : null;
  }
  const [pending, setPending] = useState<Edits | null>(() => (editable ? storedDraft() : null));
  const [wasEditable, setWasEditable] = useState(editable);
  if (editable !== wasEditable) {
    setWasEditable(editable);
    if (editable) setPending(storedDraft());
  }

  // Locked meanwhile: nothing typed can be saved and the leave prompt must not hold it; the
  // stored draft stays.
  useEffect(() => {
    if (editable) return;
    setEdits((current) => (Object.keys(current).length ? {} : current));
    setProblems((current) => (Object.keys(current).length ? {} : current));
  }, [editable]);

  useConfirmedDraft(draftId, setEdits, setPending);

  // A student a refetch took off the sheet: what was typed for them can no longer be sent.
  useEffect(() => {
    if (!editable) return;
    const here = new Set(sheet.students.map((s) => s.id));
    const missing = [...studentsIn(edits)].filter((id) => !here.has(id));
    if (!missing.length) return;
    setEdits((current) =>
      Object.fromEntries(Object.entries(current).filter(([key]) => here.has(studentOf(key)))),
    );
    setGone(missing.map((id) => names.current.get(id) ?? ""));
  }, [sheet, edits, editable]);

  // Nothing is written on the mount or as the sheet turns writable: the edits are empty then.
  const couldWrite = useRef(false);
  useEffect(() => {
    if (editable && couldWrite.current) writeDraft(draftId, { ...pending, ...edits });
    couldWrite.current = editable;
  }, [edits, pending, editable, draftId]);

  const dirty = studentsIn(edits).size;
  useBlocker({
    // A session that ends goes to /login and keeps the draft; leaving otherwise asks first.
    shouldBlockFn: ({ next }) =>
      next.pathname !== "/login" &&
      !window.confirm(
        `Còn ${dirty} học sinh chưa lưu. Những gì đã nhập còn trong bản nháp trên máy này, nhưng chưa được lưu. Rời trang?`,
      ),
    enableBeforeUnload: dirty > 0,
    disabled: dirty === 0,
  });

  function change(student: ConductStudent, part: Part, text: string) {
    const key = keyOf(student.id, part);
    setEdits((current) => {
      if (text === saved(student, part).value) {
        const { [key]: _gone, ...rest } = current;
        return rest;
      }
      // An edit keeps the rating it was typed against: a refetch must not move it, or someone
      // else's rating would be overwritten without a conflict. Level and comment are one rating.
      const typed =
        part === "first"
          ? current[key]
          : (current[keyOf(student.id, "level")] ?? current[keyOf(student.id, "comment")]);
      const expected = typed ? typed.expected : saved(student, part).id;
      return { ...current, [key]: { text, expected } };
    });
    setProblems(({ [student.id]: _gone, ...rest }) => rest);
  }

  /** Drop what is typed for these parts of a row. */
  function discard(student: number, parts: Part[]) {
    setEdits((current) => {
      const next = { ...current };
      for (const part of parts) delete next[keyOf(student, part)];
      return next;
    });
    setProblems(({ [student]: _gone, ...rest }) => rest);
  }

  /** Keep what is typed, over the rating someone else saved. */
  function keepMine(student: ConductStudent) {
    setEdits((current) => {
      const next = { ...current };
      for (const part of ["level", "comment", "first"] as const) {
        const key = keyOf(student.id, part);
        const typed = next[key];
        if (typed) next[key] = { ...typed, expected: saved(student, part).id };
      }
      return next;
    });
    setProblems(({ [student.id]: _gone, ...rest }) => rest);
  }

  /** The parts typed against a rating that is no longer the current one. */
  function stale(student: ConductStudent): Part[] {
    if (shut(student, edits)) return [];
    return (["level", "comment", "first"] as const).filter((part) => {
      const typed = edits[keyOf(student.id, part)];
      return typed !== undefined && typed.expected !== saved(student, part).id;
    });
  }

  /** The row's buttons go once used: the focus stays on the row. */
  function focusRow(student: number) {
    rows.current.get(student)?.querySelector("h2")?.focus();
  }

  const save = useMutation({
    mutationFn: async (sent: Edits) => {
      const { data, response, error } = await api.PUT("/api/setup/conduct/", {
        body: { term: term.id, school_class: classId, ratings: toRatings(sheet, sent, firstTerm) },
      });
      if (data) return data;
      const refused: unknown = error?.ratings;
      if (response.status === 400 && isRowErrors(refused)) throw new RowsRefused(refused);
      throw conductFailure(response.status, error);
    },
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
      setProblems(Object.fromEntries(marked.map((r) => [r.student, r.code])));
      setRefused(marked.length ? marked.map((r) => r.student) : null);
    },
    // Done or not, the sheet and the lock list are the server's word.
    onSettled: () => queryClient.invalidateQueries({ queryKey: GRADEBOOK_KEY }),
  });

  // A sheet that turns writable again (unlocked) drops the refusal that said it was locked.
  const { reset } = save;
  useEffect(() => {
    if (editable) reset();
  }, [editable, reset]);

  function submit() {
    if (!editable || save.isPending || dirty === 0) return;
    setGone([]);
    // One row that cannot be saved as it stands holds the save: a stale comment would otherwise
    // go with a level picked since, and overwrite what the row shows as newer.
    const held = sheet.students.find((s) => shut(s, edits) || stale(s).length);
    if (held) {
      setRefused([held.id]);
      return;
    }
    const unrated = sheet.students.filter(
      (s) => edits[keyOf(s.id, "comment")] && !edits[keyOf(s.id, "level")] && !s.rating,
    );
    if (unrated.length) {
      setProblems(Object.fromEntries(unrated.map((s) => [s.id, "no_level" as const])));
      setRefused(unrated.map((s) => s.id));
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

  const failed = sheet.students.filter(
    (s) => problems[s.id] || shut(s, edits) || stale(s).length,
  ).length;
  let status = "Đã lưu";
  if (save.isPending) status = "Đang lưu…";
  else if (failed) status = `Lỗi ${failed} học sinh`;
  else if (dirty) status = `Chưa lưu ${dirty} học sinh`;
  else if (gone.length) status = "Chưa lưu";
  const failure = save.error instanceof RowsRefused ? undefined : formMessage(save.error);

  return (
    <div className="grid max-w-4xl gap-4">
      {sheet.locked && (
        <p className="font-semibold">
          Học kỳ đã khóa.
          {/* Unless the refused save already says so. */}
          {failure !== LOCKED_REFUSAL &&
            readDraft(draftId) !== null &&
            " Những gì chưa lưu còn trong bản nháp trên máy này."}
        </p>
      )}
      {!sheet.locked && !sheet.can_rate && (
        <p className="italic text-ink-3">Bạn chỉ xem được bảng này.</p>
      )}
      {editable && pending && (
        <section
          aria-label="Bản nháp chưa lưu"
          className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm italic text-ink-3"
        >
          <span>Còn {studentsIn(pending).size} học sinh chưa lưu từ lần trước</span>
          {/* Not while saving: a success clears the edits, which would take these with it. */}
          <Button
            variant="quiet"
            disabled={save.isPending}
            onClick={() => {
              setEdits((current) => ({ ...pending, ...current }));
              setPending(null);
              const restored = studentsIn(pending);
              const first = sheet.students.find((s) => restored.has(s.id));
              if (first) focusRow(first.id);
              else list.current?.focus();
            }}
          >
            Khôi phục
          </Button>
          <Button
            variant="quiet"
            disabled={save.isPending}
            onClick={() => {
              setPending(null);
              list.current?.focus();
            }}
          >
            Bỏ
          </Button>
        </section>
      )}
      {sheet.students.length === 0 && (
        <p className="italic text-ink-3">Lớp chưa có học sinh nào trong học kỳ này.</p>
      )}
      <form
        noValidate
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <ol ref={list} tabIndex={-1} aria-label="Học sinh" className="divide-y divide-border">
          {sheet.students.map((student) => (
            <Row
              key={student.id}
              refs={rows.current}
              student={student}
              termName={term.name}
              edits={edits}
              open={editable && student.rateable}
              canCarry={editable && !!student.first_semester?.can_carry}
              firstTerm={firstTerm}
              canExcept={
                sheet.can_except &&
                sheet.locked &&
                (!!student.year?.exception || student.year?.level === "fail")
              }
              busy={save.isPending}
              problem={shut(student, edits) ?? problems[student.id]}
              stale={stale(student)}
              onChange={(part, text) => change(student, part, text)}
              onDiscard={(parts) => {
                discard(student.id, parts);
                focusRow(student.id);
              }}
              onKeepMine={() => {
                keepMine(student);
                focusRow(student.id);
              }}
              onExcept={() => setExcepting(student)}
            />
          ))}
        </ol>
        <FormError message={failure} />
        {gone.length > 0 && (
          <div ref={goneNote} tabIndex={-1}>
            <FormError
              message={`Không còn trong lớp nên chưa lưu được: ${gone.join(", ")}. Những gì đã nhập cho các học sinh đó đã bỏ.`}
            />
          </div>
        )}
        {editable && sheet.students.length > 0 && (
          <div className="flex items-center gap-4">
            <Button type="submit" disabled={save.isPending || dirty === 0}>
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
      <ExceptionDialog
        classId={classId}
        student={excepting}
        onClose={() => setExcepting(null)}
        returnFocus={(student) => {
          const row = rows.current.get(student);
          (
            row?.querySelector<HTMLElement>('[aria-haspopup="dialog"]') ??
            row?.querySelector<HTMLElement>("h2")
          )?.focus();
        }}
      />
    </div>
  );
}

function Row({
  refs,
  student,
  termName,
  edits,
  open,
  canCarry,
  firstTerm,
  canExcept,
  busy,
  problem,
  stale,
  onChange,
  onDiscard,
  onKeepMine,
  onExcept,
}: {
  refs: Map<number, HTMLLIElement>;
  student: ConductStudent;
  termName: string;
  edits: Edits;
  open: boolean;
  canCarry: boolean;
  firstTerm: number | undefined;
  canExcept: boolean;
  busy: boolean; // a save is in flight: what was sent must not change under it
  problem: Problem | undefined;
  stale: Part[];
  onChange: (part: Part, text: string) => void;
  onDiscard: (parts: Part[]) => void;
  onKeepMine: () => void;
  onExcept: () => void;
}) {
  const { name, rating, first_semester: first, year } = student;
  const typed = (part: Part) => edits[keyOf(student.id, part)]?.text ?? saved(student, part).value;
  const dirty = (["level", "comment", "first"] as const).filter(
    (part) => edits[keyOf(student.id, part)],
  );
  const badFirst = problem === "not_arrived" || stale.includes("first");
  const badRating =
    (problem !== undefined && problem !== "not_arrived" && !(badFirst && problem === "conflict")) ||
    stale.includes("level") ||
    stale.includes("comment");
  const bad = problem !== undefined || stale.length > 0;
  const problemId = `conduct-problem-${student.id}`;
  const invalid = (is: boolean) =>
    is ? { "aria-invalid": true as const, "aria-describedby": problemId } : {};
  const firstId = `first-${student.id}`;
  let note: string | undefined;
  if (student.left_on) note = `Rời lớp ngày ${viDate(student.left_on)}`;
  else if (!student.rateable) note = "Chưa xếp loại được ở lớp này";

  return (
    <li
      ref={(el) => {
        if (el) refs.set(student.id, el);
        else refs.delete(student.id);
      }}
      className="grid gap-2 py-4 md:grid-cols-[minmax(10rem,14rem)_minmax(0,1fr)] md:gap-4"
    >
      <div>
        <h2 tabIndex={-1} className="font-sans font-semibold wrap-anywhere">
          {name}
        </h2>
        {note && <p className="text-sm italic text-ink-3">{note}</p>}
      </div>
      <div className="grid gap-2 text-sm">
        {first &&
          (canCarry && firstTerm !== undefined ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <label htmlFor={firstId}>Trường cũ, học kỳ I</label>
              <NativeSelect
                id={firstId}
                aria-label={`Trường cũ, học kỳ I của ${name}`}
                className="w-40"
                disabled={busy}
                value={typed("first")}
                onChange={(e) => onChange("first", e.target.value)}
                {...invalid(badFirst)}
              >
                {first.id === null && <option value="">Chưa nhập</option>}
                {CONDUCT_LEVELS.map((l) => (
                  <option key={l.value} value={l.value}>
                    {l.label}
                  </option>
                ))}
              </NativeSelect>
            </div>
          ) : (
            <p>
              Học kỳ I: <span className="font-semibold">{conductLabel(first.level)}</span>
              {first.carried && " (trường cũ)"}
            </p>
          ))}
        {open && first && <p>Học kỳ II</p>}
        {open ? (
          <div className="flex flex-wrap items-start gap-3">
            <div
              role="radiogroup"
              aria-label={`Rèn luyện, ${name}`}
              className="flex w-fit overflow-hidden rounded-[var(--radius-hand)] border-[1.5px] border-foreground aria-invalid:border-destructive"
              {...invalid(badRating)}
            >
              {CONDUCT_LEVELS.map((level) => {
                const checked = typed("level") === level.value;
                return (
                  <label
                    key={level.value}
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
                      name={`level-${student.id}`}
                      value={level.value}
                      checked={checked}
                      disabled={busy}
                      onChange={() => onChange("level", level.value)}
                    />
                    {level.label}
                  </label>
                );
              })}
            </div>
            <Textarea
              aria-label={`Nhận xét, ${name}`}
              placeholder="Nhận xét"
              rows={1}
              maxLength={500}
              className="field-sizing-content min-h-9 min-w-56 flex-1 basis-56 py-1.5"
              disabled={busy}
              value={typed("comment")}
              onChange={(e) => onChange("comment", e.target.value)}
            />
          </div>
        ) : (
          <div>
            <p>
              {first ? "Học kỳ II" : termName}:{" "}
              <span className="font-semibold">{conductLabel(rating?.level)}</span>
            </p>
            {rating?.comment && <p className="wrap-anywhere text-ink-3">{rating.comment}</p>}
          </div>
        )}
        {year && (
          <div>
            <p>
              Cả năm:{" "}
              {year.level ? (
                <>
                  <span className="font-semibold">{conductLabel(year.level)}</span>
                  {year.exception && " (sau rèn luyện hè)"}
                </>
              ) : (
                `chưa có${year.reason ? ` (${labelOf(YEAR_WHY, year.reason)})` : ""}`
              )}
            </p>
            {year.exception && (
              <p className="wrap-anywhere text-ink-3">
                {year.exception.reason} · {year.exception.by_name}, {stamp(year.exception.at)}
              </p>
            )}
          </div>
        )}
        {canExcept && (
          <Button
            type="button"
            variant="secondary"
            aria-haspopup="dialog"
            aria-label={`Xếp loại lại sau rèn luyện hè, ${name}`}
            className="h-auto justify-self-start whitespace-normal"
            onClick={onExcept}
          >
            Xếp loại lại sau rèn luyện hè
          </Button>
        )}
        {bad && (
          <div id={problemId} className="grid gap-1 text-destructive">
            {/* A conflict says itself below, with what the other person saved. */}
            {problem && (problem !== "conflict" || stale.length === 0) && (
              <p>{ROW_PROBLEM[problem]}</p>
            )}
            {(stale.includes("level") || stale.includes("comment")) && rating && (
              <p className="wrap-anywhere">
                Đã có xếp loại mới hơn: {conductLabel(rating.level)} · {rating.rated_by_name},{" "}
                {stamp(rating.rated_at)}
                {rating.comment && `. Nhận xét: ${rating.comment}`}
              </p>
            )}
            {stale.includes("first") && (
              <p>Đã có xếp loại học kỳ I mới hơn: {conductLabel(first?.level)}</p>
            )}
            {stale.length > 0 && (
              <div className="flex flex-wrap gap-x-4">
                <Button
                  type="button"
                  variant="quiet"
                  disabled={busy}
                  aria-label={`Giữ của tôi, ${name}`}
                  onClick={onKeepMine}
                >
                  Giữ của tôi
                </Button>
                <Button
                  type="button"
                  variant="quiet"
                  disabled={busy}
                  aria-label={`Dùng mức đang có, ${name}`}
                  onClick={() => onDiscard(stale)}
                >
                  Dùng mức đang có
                </Button>
              </div>
            )}
          </div>
        )}
        {dirty.length > 0 && stale.length === 0 && (
          <Button
            type="button"
            variant="quiet"
            disabled={busy}
            aria-label={`Bỏ thay đổi, ${name}`}
            className="justify-self-start"
            onClick={() => onDiscard(dirty)}
          >
            Bỏ thay đổi
          </Button>
        )}
      </div>
    </li>
  );
}

/** The principal board's re-rating after summer training, with its reason. */
function ExceptionDialog({
  classId,
  student,
  onClose,
  returnFocus,
}: {
  classId: number;
  student: ConductStudent | null;
  onClose: () => void;
  returnFocus: (student: number) => void;
}) {
  const queryClient = useQueryClient();
  const [level, setLevel] = useState<ConductLevel | "">("");
  const [reason, setReason] = useState("");
  const [missing, setMissing] = useState<"level" | "reason">();
  const levelField = useRef<HTMLSelectElement>(null);
  const reasonField = useRef<HTMLInputElement>(null);
  const asked = useRef(0); // whose button gets the focus back

  if (student) asked.current = student.id;

  const enter = useMutation({
    mutationFn: async (body: { student: number; level: ConductLevel; reason: string }) => {
      const { data, response, error } = await api.POST("/api/setup/conduct/exceptions/", {
        body: { school_class: classId, ...body },
      });
      if (data) return data;
      throw conductFailure(response.status, error, false);
    },
    onSuccess: () => close(),
    onSettled: () => queryClient.invalidateQueries({ queryKey: GRADEBOOK_KEY }),
  });

  function close() {
    enter.reset();
    setLevel("");
    setReason("");
    setMissing(undefined);
    onClose();
  }

  function send() {
    if (!student) return;
    if (!level || !reason.trim()) {
      setMissing(level ? "reason" : "level");
      (level ? reasonField : levelField).current?.focus();
      return;
    }
    enter.mutate({ student: student.id, level, reason: reason.trim() });
  }

  const refusedLevel = missing === "level" ? "Cần chọn mức." : undefined;
  const refusedReason = missing === "reason" ? "Cần ghi lý do." : fieldError(enter.error, "reason");

  return (
    // A request in flight cannot be called back, so nothing offers to.
    <Dialog open={student !== null} onOpenChange={(to) => !to && !enter.isPending && close()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        showCloseButton={!enter.isPending}
        // No trigger element for Radix to return to; after a save the button may be gone.
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus(asked.current);
        }}
      >
        <DialogHeader>
          <DialogTitle>Xếp loại lại sau rèn luyện hè</DialogTitle>
          <DialogDescription>
            Thay xếp loại rèn luyện cả năm của {student?.name}. Lý do được lưu lại.
          </DialogDescription>
        </DialogHeader>
        <Field id="except-level" label="Mức xếp loại cả năm" error={refusedLevel}>
          <NativeSelect
            id="except-level"
            ref={levelField}
            value={level}
            onChange={(e) => {
              setLevel(e.target.value as ConductLevel);
              setMissing(undefined);
            }}
            {...(refusedLevel
              ? { "aria-invalid": true, "aria-describedby": "except-level-error" }
              : {})}
          >
            <option value="">Chọn mức</option>
            {CONDUCT_LEVELS.map((l) => (
              <option key={l.value} value={l.value}>
                {l.label}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field id="except-reason" label="Lý do" error={refusedReason}>
          <Input
            id="except-reason"
            ref={reasonField}
            maxLength={500}
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
              setMissing(undefined);
            }}
            {...(refusedReason
              ? { "aria-invalid": true, "aria-describedby": "except-reason-error" }
              : {})}
          />
        </Field>
        <FormError message={formMessage(enter.error)} />
        <DialogFooter>
          <Button variant="secondary" disabled={enter.isPending} onClick={close}>
            Hủy
          </Button>
          <Button disabled={enter.isPending} onClick={send}>
            Lưu xếp loại
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
