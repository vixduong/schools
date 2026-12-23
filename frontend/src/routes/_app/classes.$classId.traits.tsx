import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useState } from "react";
import { api } from "@/api/client";
import {
  type Checkpoint,
  GRADEBOOK_KEY,
  type TraitRatingInput,
  type TraitRowError,
  type TraitSheet,
  type TraitStudent,
  traitQuery,
} from "@/api/grades";
import { meQuery } from "@/api/queries";
import { Field } from "@/components/auth-page";
import { ConflictChoice } from "@/components/draft-controls";
import { PageHead } from "@/components/page-head";
import {
  type Edits,
  keyOf,
  LevelRadios,
  RatingForm,
  studentsIn,
  TermPickers,
  throwRefusedRows,
  useRatingSheet,
  useTermSheet,
} from "@/components/rating-sheet";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { viDate } from "@/lib/attendance";
import { conductFailure, labelOf, ROW_PROBLEM } from "@/lib/conduct";
import { traitDraftKey } from "@/lib/drafts";
import { stamp } from "@/lib/grades";
import { cn } from "@/lib/utils";

const CHECKPOINTS: { value: Checkpoint; label: string }[] = [
  { value: "mid_term", label: "Giữa học kỳ" },
  { value: "end_term", label: "Cuối học kỳ" },
];

export const Route = createFileRoute("/_app/classes/$classId/traits")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { term?: number; checkpoint?: Checkpoint } => ({
    term: Number(search.term) || undefined,
    checkpoint: CHECKPOINTS.find((c) => c.value === search.checkpoint)?.value,
  }),
  component: Screen,
});

function Screen() {
  const classId = Number(Route.useParams().classId);
  const { term: asked, checkpoint = "mid_term" } = Route.useSearch();
  const navigate = Route.useNavigate();
  const query = traitQuery(classId, checkpoint, asked);
  const found = useTermSheet<TraitSheet>(query, asked, [...GRADEBOOK_KEY, "traits", classId]);
  const { known, data, term } = found;

  return (
    <section className="grid gap-6">
      <PageHead
        title={`Phẩm chất và năng lực${known ? ` lớp ${known.class_name}` : ""}`}
        lead="Đánh giá từng học sinh ở giữa và cuối mỗi học kỳ."
        art="gradebook"
      />
      <TermPickers
        sheet={found}
        failure="Không tải được bảng phẩm chất và năng lực. Kiểm tra mạng rồi tải lại trang; nếu vẫn lỗi, bạn có thể không có quyền xem lớp này."
        onTerm={(picked) => navigate({ search: { term: picked, checkpoint } })}
      >
        {term && (
          <div className="w-full max-w-64">
            <Field id="checkpoint" label="Thời điểm">
              <NativeSelect
                id="checkpoint"
                value={checkpoint}
                // The term goes too: without it a newer one that has started would take its place.
                onChange={(e) =>
                  navigate({
                    search: { term: term.id, checkpoint: e.target.value as Checkpoint },
                  })
                }
              >
                {CHECKPOINTS.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          </div>
        )}
      </TermPickers>
      {term && data && data.traits.length === 0 && (
        <p className="italic text-ink-3">
          Chưa có danh sách phẩm chất và năng lực cho năm học này.
        </p>
      )}
      {term && data && data.traits.length > 0 && (
        <Sheet
          key={`${classId}-${term.id}-${checkpoint}`}
          classId={classId}
          term={term.id}
          checkpoint={checkpoint}
          sheet={data}
          sheetKey={query.queryKey}
        />
      )}
    </section>
  );
}

const COMMENTS = ["qualities_comment", "competencies_comment"] as const;
type CommentPart = (typeof COMMENTS)[number];
const COMMENT_LABEL: Record<CommentPart, string> = {
  qualities_comment: "Nhận xét phẩm chất",
  competencies_comment: "Nhận xét năng lực",
};
/** The groups of a profile's traits, in the two columns the comments split them into. */
const COLUMNS = [
  { groups: ["quality"], comment: "qualities_comment" },
  { groups: ["general_competency", "specific_competency"], comment: "competencies_comment" },
] as const;
const GROUP_LABEL: Record<string, string> = {
  quality: "Phẩm chất",
  general_competency: "Năng lực chung",
  specific_competency: "Năng lực đặc thù",
};
/** The levels a teacher gives to most students at once. */
const FILL = ["good", "met"];
const NOT_ASSESSED = "Chưa đánh giá";

/** A trait's code or a comment: a student's whole checkpoint is one rating. */
type Part = string;
type Problem = TraitRowError["code"];

const isComment = (part: Part): part is CommentPart =>
  (COMMENTS as readonly string[]).includes(part);

/** The server's value of a part, and the id of the rating it belongs to. */
function saved(student: TraitStudent, part: Part) {
  const { rating } = student;
  const value = isComment(part) ? rating?.[part] : rating?.levels[part];
  return { value: value ?? "", id: rating?.id ?? null };
}

/** Why what is typed for a row can no longer be saved: the student left the class. */
function shut(student: TraitStudent, edits: Edits): Problem | undefined {
  if (!student.rateable && studentsIn(edits).has(student.id)) return "not_in_class";
  return undefined;
}

/** Each student with something typed, as the whole checkpoint: the typed parts over the saved. */
function toRatings(sheet: TraitSheet, edits: Edits): TraitRatingInput[] {
  const typed = studentsIn(edits);
  return sheet.students
    .filter((s) => typed.has(s.id))
    .map((student) => {
      const value = (part: Part) =>
        edits[keyOf(student.id, part)]?.text ?? saved(student, part).value;
      const [, edit] = Object.entries(edits).find(([key]) =>
        key.startsWith(keyOf(student.id, "")),
      )!;
      return {
        student: student.id,
        expected: edit.expected,
        levels: Object.fromEntries(
          sheet.traits.flatMap(({ code }) => (value(code) ? [[code, value(code)]] : [])),
        ),
        qualities_comment: value("qualities_comment").trim(),
        competencies_comment: value("competencies_comment").trim(),
      };
    });
}

/** One class, term and checkpoint: the list of students, one of them open. */
function Sheet({
  classId,
  term,
  checkpoint,
  sheet,
  sheetKey,
}: {
  classId: number;
  term: number;
  checkpoint: Checkpoint;
  sheet: TraitSheet;
  sheetKey: ReturnType<typeof traitQuery>["queryKey"];
}) {
  const { data: me } = useSuspenseQuery(meQuery);
  const canRate = sheet.can.includes("rate");
  const editable = canRate && !sheet.locked;
  const [open, setOpen] = useState<number | null>(null);
  const parts: Part[] = [...sheet.traits.map((t) => t.code), ...COMMENTS];
  const state = useRatingSheet<TraitSheet, Part, Problem>({
    draftId: traitDraftKey(me.account.id, classId, term, checkpoint),
    editable,
    sheet,
    sheetKey,
    parts: (s) => (s.rateable ? parts : []),
    sameRating: () => parts,
    saved,
    shut,
    put: async (sent) => {
      const { data, response, error } = await api.PUT("/api/setup/traits/", {
        body: { term, school_class: classId, checkpoint, ratings: toRatings(sheet, sent) },
      });
      if (data) return data;
      throwRefusedRows(response.status, error?.ratings);
      throw conductFailure(response.status, error);
    },
    onReveal: setOpen,
  });

  return (
    <RatingForm state={state} locked={sheet.locked} canRate={canRate}>
      {sheet.students.map((student) => (
        <Row
          key={student.id}
          refs={state.rows.current}
          student={student}
          sheet={sheet}
          edits={state.edits}
          pending={state.pending}
          open={open === student.id}
          editable={editable && student.rateable}
          busy={state.busy}
          problem={state.problemOf(student)}
          stale={state.stale(student)}
          onToggle={() => setOpen(open === student.id ? null : student.id)}
          onChange={(part, text) => state.change(student, part, text)}
          onDiscard={(dropped) => state.discard(student.id, dropped)}
          onKeepMine={() => state.keepMine(student)}
        />
      ))}
    </RatingForm>
  );
}

function Row({
  refs,
  student,
  sheet,
  edits,
  pending,
  open,
  editable,
  busy,
  problem,
  stale,
  onToggle,
  onChange,
  onDiscard,
  onKeepMine,
}: {
  refs: Map<number, HTMLLIElement>;
  student: TraitStudent;
  sheet: TraitSheet;
  edits: Edits;
  pending: Edits | null; // the offered draft, not restored yet
  open: boolean;
  editable: boolean;
  busy: boolean; // a save is in flight: what was sent must not change under it
  problem: Problem | undefined;
  stale: Part[];
  onToggle: () => void;
  onChange: (part: Part, text: string) => void;
  onDiscard: (parts: Part[]) => void;
  onKeepMine: () => void;
}) {
  const { name, rating } = student;
  const typed = (part: Part) => edits[keyOf(student.id, part)]?.text ?? saved(student, part).value;
  const dirty = [...sheet.traits.map((t) => t.code), ...COMMENTS].filter(
    (part) => edits[keyOf(student.id, part)],
  );
  const bad = problem !== undefined || stale.length > 0;
  const problemId = `trait-problem-${student.id}`;
  const summaryId = `trait-summary-${student.id}`;
  const invalid = (part: Part) =>
    stale.includes(part) ? { "aria-invalid": true as const, "aria-describedby": problemId } : {};
  const levels = Object.fromEntries(sheet.levels.map((l) => [l.code, l.name]));
  const levelName = (code: string) => (code ? labelOf(levels, code) : NOT_ASSESSED);
  const options = sheet.levels.map((l) => ({ value: l.code, label: l.name }));

  const missing = sheet.traits.filter((t) => !typed(t.code));
  const total = sheet.traits.length;
  let summary = `${total - missing.length}/${total}`;
  if (missing.length === total) summary = NOT_ASSESSED;
  else if (missing.length > 3) summary += ` · thiếu ${missing.length} mục`;
  else if (missing.length) summary += ` · thiếu ${missing.map((t) => t.name).join(", ")}`;
  let note: string | undefined;
  if (student.left_on) note = `Rời lớp ngày ${viDate(student.left_on)}`;
  else if (!student.rateable) note = "Chưa đánh giá được ở lớp này";

  /** Their value of a part typed here, as the conflict says it. */
  const theirs = (part: Part) => {
    const { value } = saved(student, part);
    if (isComment(part)) return `${COMMENT_LABEL[part]}: ${value || "để trống"}`;
    return `${sheet.traits.find((t) => t.code === part)?.name}: ${levelName(value)}`;
  };
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;

  return (
    <li
      ref={(el) => {
        if (el) refs.set(student.id, el);
        else refs.delete(student.id);
      }}
      className="grid gap-2 py-2 text-sm"
    >
      <div className="flex flex-wrap items-baseline gap-x-4">
        <h2 className="w-full min-w-0 font-sans text-base font-semibold md:w-64">
          <Button
            type="button"
            variant="ghost"
            className="h-auto min-h-9 max-w-full justify-start py-1 text-left text-base font-semibold whitespace-normal"
            aria-expanded={open}
            aria-describedby={bad ? `${summaryId} ${problemId}` : summaryId}
            onClick={onToggle}
          >
            <Chevron aria-hidden="true" className="size-4 shrink-0" />
            <span className="min-w-0 wrap-anywhere">{name}</span>
          </Button>
        </h2>
        <p id={summaryId} className="min-w-0 flex-1 basis-40 pl-6 tabular-nums md:pl-0">
          {summary}
          {dirty.length > 0 && <span className="font-semibold"> · Chưa lưu</span>}
          {note && <span className="block italic text-ink-3">{note}</span>}
        </p>
      </div>
      {/* Above the panel: at its foot it would be a screen away from the fields it is about. */}
      {bad && (
        <div id={problemId} className="grid gap-1 pl-6 text-destructive">
          {/* A conflict says itself below, with what the other person saved. */}
          {problem && (problem !== "changed_meanwhile" || stale.length === 0) && (
            <p>
              {problem === "not_in_class" ? ROW_PROBLEM.not_in_class : "Đã có đánh giá mới hơn."}
            </p>
          )}
          {stale.length > 0 && (
            <>
              {rating && (
                <div className="wrap-anywhere">
                  <p>
                    Đã có đánh giá mới hơn: {rating.by_name}, {stamp(rating.at)}
                  </p>
                  <ul className="list-disc pl-5">
                    {stale.map((part) => (
                      <li key={part}>{theirs(part)}</li>
                    ))}
                  </ul>
                </div>
              )}
              <ConflictChoice
                name={name}
                takeLabel="Dùng đánh giá đang có"
                disabled={busy}
                onKeep={onKeepMine}
                onTake={() => onDiscard(stale)}
              />
            </>
          )}
        </div>
      )}
      {open && (
        <div className="grid gap-4 pb-2 pl-6">
          {editable && (
            <div className="flex flex-wrap gap-2">
              {sheet.levels
                .filter((l) => FILL.includes(l.code))
                .map((level) => (
                  <Button
                    key={level.code}
                    type="button"
                    variant="secondary"
                    disabled={busy}
                    // Only the empty ones: what is chosen, saved or held by the offered draft stays.
                    onClick={() =>
                      missing
                        .filter((t) => !pending?.[keyOf(student.id, t.code)])
                        .forEach((t) => onChange(t.code, level.code))
                    }
                  >
                    Mục còn lại: {level.name}
                  </Button>
                ))}
            </div>
          )}
          <div className="grid items-start gap-x-10 gap-y-6 lg:grid-cols-2">
            {COLUMNS.map(({ groups, comment }) => (
              <div key={comment} className="grid max-w-md gap-4">
                {groups.map((group) => (
                  <fieldset key={group} className="min-w-0">
                    <legend className="mb-1 font-semibold">{GROUP_LABEL[group]}</legend>
                    <ul className="divide-y divide-border">
                      {sheet.traits
                        .filter((t) => t.group === group)
                        .map((trait) => (
                          <li
                            key={trait.code}
                            className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5"
                          >
                            {editable ? (
                              <>
                                {/* Wide enough that all traits stack, or none, at a given width. */}
                                <span className="min-w-40 flex-1">{trait.name}</span>
                                <LevelRadios
                                  label={`${trait.name}, ${name}`}
                                  name={`${trait.code}-${student.id}`}
                                  options={options}
                                  value={typed(trait.code)}
                                  disabled={busy}
                                  onChange={(level) => onChange(trait.code, level)}
                                  {...invalid(trait.code)}
                                />
                              </>
                            ) : (
                              <span>
                                {trait.name}:{" "}
                                <span
                                  className={cn(
                                    saved(student, trait.code).value && "font-semibold",
                                  )}
                                >
                                  {levelName(saved(student, trait.code).value)}
                                </span>
                              </span>
                            )}
                          </li>
                        ))}
                    </ul>
                  </fieldset>
                ))}
                {editable ? (
                  <Field id={`${comment}-${student.id}`} label={COMMENT_LABEL[comment]}>
                    <Textarea
                      id={`${comment}-${student.id}`}
                      rows={2}
                      maxLength={1000}
                      className="field-sizing-content min-h-16"
                      disabled={busy}
                      value={typed(comment)}
                      onChange={(e) => onChange(comment, e.target.value)}
                      {...invalid(comment)}
                    />
                  </Field>
                ) : (
                  <p className="wrap-anywhere whitespace-pre-line">
                    <span className="font-semibold">{COMMENT_LABEL[comment]}:</span>{" "}
                    {saved(student, comment).value || "Không có"}
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
      {dirty.length > 0 && stale.length === 0 && (
        <Button
          type="button"
          variant="quiet"
          disabled={busy}
          aria-label={`Bỏ thay đổi, ${name}`}
          className="ml-6 justify-self-start"
          onClick={() => onDiscard(dirty)}
        >
          Bỏ thay đổi
        </Button>
      )}
    </li>
  );
}
