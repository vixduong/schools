import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { classPointsQuery, type StudentPoints } from "@/api/activities";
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
import { StudentActivities } from "@/components/activity-points";
import { Field, FormError, fieldError, formMessage } from "@/components/auth-page";
import { ConflictChoice } from "@/components/draft-controls";
import { PageHead } from "@/components/page-head";
import {
  type Edits,
  keyOf,
  LevelRadios,
  RatingForm,
  TermPickers,
  throwRefusedRows,
  useRatingSheet,
  useTermSheet,
} from "@/components/rating-sheet";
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
import { reach } from "@/lib/capabilities";
import {
  CONDUCT_LEVELS,
  conductFailure,
  conductLabel,
  labelOf,
  ROW_PROBLEM,
  YEAR_WHY,
} from "@/lib/conduct";
import { conductDraftKey } from "@/lib/drafts";
import { stamp } from "@/lib/grades";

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
  const query = conductQuery(classId, asked);
  const found = useTermSheet<ConductSheet>(query, asked, [...GRADEBOOK_KEY, "conduct", classId]);
  const { known, data, terms, term } = found;
  const firstTerm = terms[0] && terms[0].id !== term?.id ? terms[0].id : undefined;

  return (
    <section className="grid gap-6">
      <PageHead
        title={`Rèn luyện${known ? ` lớp ${known.class_name}` : ""}`}
        lead="Kết quả rèn luyện của từng học sinh trong học kỳ."
        art="gradebook"
      />
      <TermPickers
        sheet={found}
        failure="Không tải được bảng rèn luyện. Kiểm tra mạng rồi tải lại trang; nếu vẫn lỗi, bạn có thể không có quyền xem lớp này."
        onTerm={(picked) => navigate({ search: { term: picked } })}
      />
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

/** What a student's row can change: this term's rating, and semester 1 from the previous School. */
type Part = "level" | "comment" | "first";
type Problem = ConductRowError["code"] | "no_level";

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
  const { data: me } = useSuspenseQuery(meQuery);
  const editable = sheet.can_rate && !sheet.locked;
  // For the teacher to read beside the ratings: nothing of it goes into them, and the sheet does
  // not wait for it.
  const points = useQuery({
    ...classPointsQuery(classId, term.id),
    enabled: !!reach(me, "activity.view_participants"),
  });
  const tookPart = points.data?.students.some((s) => s.activities.length > 0);
  const [excepting, setExcepting] = useState<ConductStudent | null>(null);
  const state = useRatingSheet<ConductSheet, Part, Problem>({
    draftId: conductDraftKey(me.account.id, classId, term.id),
    editable,
    sheet,
    sheetKey,
    parts: (s) => [
      ...(s.rateable ? (["level", "comment"] as const) : []),
      ...(s.first_semester?.can_carry ? (["first"] as const) : []),
    ],
    sameRating: (part) => (part === "first" ? ["first"] : ["level", "comment"]),
    saved,
    shut,
    // A comment typed on its own has no level to go with.
    incomplete: (s, edits) =>
      edits[keyOf(s.id, "comment")] && !edits[keyOf(s.id, "level")] && !s.rating
        ? "no_level"
        : undefined,
    put: async (sent) => {
      const { data, response, error } = await api.PUT("/api/setup/conduct/", {
        body: { term: term.id, school_class: classId, ratings: toRatings(sheet, sent, firstTerm) },
      });
      if (data) return data;
      throwRefusedRows(response.status, error?.ratings);
      throw conductFailure(response.status, error);
    },
  });

  return (
    <>
      {tookPart && (
        <p className="text-sm text-ink-3">
          Hoạt động và điểm hoạt động để tham khảo, không tự xếp loại rèn luyện.
        </p>
      )}
      {points.isError && !points.data && (
        <p className="text-sm text-ink-3">
          Không tải được điểm hoạt động. Vẫn xếp loại được như thường.
        </p>
      )}
      <RatingForm state={state} locked={sheet.locked} canRate={sheet.can_rate}>
        {sheet.students.map((student) => (
          <Row
            key={student.id}
            refs={state.rows.current}
            student={student}
            termName={term.name}
            edits={state.edits}
            open={editable && student.rateable}
            canCarry={editable && !!student.first_semester?.can_carry}
            firstTerm={firstTerm}
            canExcept={
              sheet.can_except &&
              sheet.locked &&
              (!!student.year?.exception || student.year?.level === "fail")
            }
            busy={state.busy}
            problem={state.problemOf(student)}
            stale={state.stale(student)}
            onChange={(part, text) => state.change(student, part, text)}
            onDiscard={(parts) => state.discard(student.id, parts)}
            onKeepMine={() => state.keepMine(student)}
            onExcept={() => setExcepting(student)}
            activities={
              tookPart ? points.data?.students.find((s) => s.id === student.id) : undefined
            }
          />
        ))}
      </RatingForm>
      <ExceptionDialog
        classId={classId}
        student={excepting}
        onClose={() => setExcepting(null)}
        returnFocus={(student) => {
          const row = state.rows.current.get(student);
          (
            row?.querySelector<HTMLElement>('[aria-haspopup="dialog"]') ??
            row?.querySelector<HTMLElement>("h2")
          )?.focus();
        }}
      />
    </>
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
  activities,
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
  activities: StudentPoints | undefined;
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
            <LevelRadios
              label={`Rèn luyện, ${name}`}
              name={`level-${student.id}`}
              options={CONDUCT_LEVELS}
              value={typed("level")}
              disabled={busy}
              onChange={(level) => onChange("level", level)}
              {...invalid(badRating)}
            />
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
              <ConflictChoice
                name={name}
                takeLabel="Dùng mức đang có"
                disabled={busy}
                onKeep={onKeepMine}
                onTake={() => onDiscard(stale)}
              />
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
        {/* Last: after a refusal the first button of a row takes the focus. */}
        {activities && <StudentActivities {...activities} />}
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
    // Not awaited: a failure is said at once.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: GRADEBOOK_KEY });
    },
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
