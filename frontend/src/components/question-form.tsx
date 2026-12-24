import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDownIcon, XIcon } from "lucide-react";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { api } from "@/api/client";
import { meQuery } from "@/api/queries";
import {
  chaptersQuery,
  type Difficulty,
  type Question,
  type QuestionKind,
  type QuestionOption,
  QUESTION_SAVE_KEY,
  QUESTIONS_KEY,
  questionQuery,
  useAuthoredSubjects,
} from "@/api/questions";
import {
  Field,
  FormError,
  fieldError,
  formMessage,
  invalidProps,
  useFocusRefused,
} from "@/components/auth-page";
import { ContentEditor } from "@/components/content/content-editor";
import { ConflictChoice, DraftBanner, UnsureSaved } from "@/components/draft-controls";
import { QuestionDetail } from "@/components/question-detail";
import { LevelRadios } from "@/components/rating-sheet";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { type ContentDocument, isEmpty } from "@/lib/content";
import { CHANGED, questionFailure } from "@/lib/content-failures";
import {
  adoptNewDraft,
  confirmDraft,
  type DraftEdit,
  questionDraftKey,
  useDraftedEdits,
} from "@/lib/drafts";
import { FormFailure } from "@/lib/messages";
import {
  blankOption,
  blankQuestion,
  DIFFICULTIES,
  GRADES,
  isReadable,
  KINDS,
  letterOf,
  MAX_ACCEPTED,
  MAX_OPTIONS,
  type TypedQuestion,
  typedQuestion,
  versionBody,
} from "@/lib/questions";

const LEAVE =
  "Câu hỏi chưa lưu. Những gì đã nhập còn trong bản nháp trên máy này, nhưng chưa được lưu. Rời trang?";
const LEAVE_LOCKED =
  "Câu hỏi chưa lưu và bạn không còn quyền sửa. Chép lại phần cần giữ trước khi đi. Rời trang?";
const TRUTHS = [
  { value: "true", label: "Đúng" },
  { value: "false", label: "Sai" },
];

/** A question being written: a new one, or the next version of `question`. What is typed is one
 * draft, with the number of the version it was typed over, until the server confirms it. Somebody
 * who may not edit `question` reads it, unless the right went while they were typing. */
export function QuestionForm({
  question,
  fixed,
  onSaved,
}: {
  question?: Question;
  /** A new question written from a test: of its subject and Grade, and the page stays. */
  fixed?: { subject: number; grade: number };
  onSaved?: (question: Question) => void;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { data: me } = useSuspenseQuery(meQuery);
  const { subjects, isError: noSubjects } = useAuthoredSubjects();
  const [newId] = useState(() => `new-${crypto.randomUUID()}` as const);
  const draftId = questionDraftKey(me.account.id, question?.id ?? newId);
  // Before the draft is read below.
  useState(() => !question && adoptNewDraft(me.account.id, "question", draftId));
  const locked = !!question && !question.can.edit;
  const { edits, setEdits, pending, setPending } = useDraftedEdits({
    draftId,
    editable: true, // also when locked: what is typed must not vanish
    openParts: () => new Set(["question"]),
    leaveMessage: () => (locked ? LEAVE_LOCKED : LEAVE),
  });
  const [blank] = useState(blankQuestion);
  const saved = useMemo(() => (question ? typedQuestion(question) : blank), [question, blank]);
  const draft = edits.question;
  const typed = useMemo<TypedQuestion>(
    () => (draft ? JSON.parse(draft.text) : saved),
    [draft, saved],
  );
  // A teacher of one subject need not choose it. A test's wins over what a draft names.
  const only = subjects.length === 1 ? String(subjects[0]?.id) : "";
  const subject = fixed ? String(fixed.subject) : typed.subject || only;
  const grade = fixed ? String(fixed.grade) : typed.grade;

  function change(update: (current: TypedQuestion) => TypedQuestion) {
    setEdits(({ question: current }): Record<string, DraftEdit> => {
      const text = JSON.stringify(update(current ? JSON.parse(current.text) : saved));
      if (text === JSON.stringify(saved)) return {};
      // The version it was typed over stays: a refetch must not move it past somebody's saving.
      const expected = current ? current.expected : (question?.latest ?? null);
      return { question: { text, expected } };
    });
  }
  const set = (part: Partial<TypedQuestion>) => change((current) => ({ ...current, ...part }));

  const save = useMutation({
    mutationKey: QUESTION_SAVE_KEY,
    mutationFn: async (sent: Record<string, DraftEdit>) => {
      const body = versionBody(typed);
      const { data, response, error } = question
        ? await api.POST("/api/online-tests/questions/{id}/versions/", {
            params: { path: { id: question.id } },
            body: { ...body, expected: sent.question?.expected ?? question.latest },
          })
        : await api.POST("/api/online-tests/questions/", {
            body: { ...body, subject: Number(subject), grade_number: Number(grade) },
          });
      if (!data) throw questionFailure(response.status, error, typed.kind);
      return data as Question;
    },
    onSuccess: (data, sent) => {
      queryClient.setQueryData(questionQuery(data.id).queryKey, data);
      confirmDraft(draftId, sent); // also when the page was left meanwhile
      queryClient.invalidateQueries({ queryKey: QUESTIONS_KEY });
    },
    onError: (error) => {
      // Saved elsewhere: read that version, which the choice below is about.
      if (formMessage(error) === CHANGED)
        queryClient.invalidateQueries({ queryKey: QUESTIONS_KEY });
    },
  });
  const form = useRef<HTMLFormElement>(null);
  useFocusRefused(form, save.error);

  // Rows come and go: the new one takes the focus, or the list when one went. After the render: an
  // editor put in the page is moved once more, which would drop the caret.
  const focusSoon = (id: string) => setTimeout(() => document.getElementById(id)?.focus());

  const place = useRef<HTMLDivElement>(null);
  const stale = !!question && !!draft && draft.expected !== question.latest;
  const unreadable = !isReadable(typed);
  // A new one whose answer was lost waits for its author's word; one just saved, for its page.
  const lost = !question && !!save.error && !(save.error instanceof FormFailure);
  const held = save.isPending || lost || (!question && save.isSuccess);
  const refused = (field: string) => fieldError(save.error, field);
  // Editors keep what is typed themselves: another version opens them anew.
  const version = draft?.expected ?? question?.latest ?? 0;

  /** The chosen kind's options or statements, one changed. */
  const setOption = (list: "options" | "statements", id: string, part: object) =>
    change((current) => ({
      ...current,
      [list]: current[list].map((o) => (o.id === id ? { ...o, ...part } : o)),
    }));

  const optionEditor = (list: "options" | "statements", option: QuestionOption, i: number) => (
    <ContentEditor
      key={version}
      id={`option-${i}`}
      label={`${list === "options" ? "Phương án" : "Ý"} ${letterOf(typed.kind, i)}`}
      compact
      initial={option.content}
      error={refused(`option-${i}`)}
      onChange={(content) => setOption(list, option.id, { content })}
    />
  );

  if (locked && !draft) return <QuestionDetail question={question} />;

  return (
    <div ref={place} tabIndex={-1} className="max-w-3xl outline-none">
      {pending ? (
        <div className="grid gap-6">
          <DraftBanner
            label="Bản nháp câu hỏi chưa lưu"
            disabled={false}
            onRestore={() => {
              setEdits(pending);
              setPending(null);
              place.current?.focus();
            }}
            onDrop={() => {
              setPending(null);
              place.current?.focus();
            }}
          >
            Còn một câu hỏi chưa lưu từ lần trước. Khôi phục hoặc bỏ để viết tiếp.
          </DraftBanner>
          {question && <QuestionDetail question={question} />}
        </div>
      ) : (
        <form
          ref={form}
          noValidate
          className="grid gap-6"
          onSubmit={(event) => {
            event.preventDefault();
            if (held || stale || locked || unreadable) return;
            save.mutate(edits, {
              // Passed here: a page left meanwhile is not left again. Nothing is unsaved now.
              onSuccess: (data) => {
                if (question) return;
                if (onSaved) return onSaved(data);
                navigate({
                  to: "/questions/$questionId",
                  params: { questionId: String(data.id) },
                  replace: true,
                  ignoreBlocker: true,
                });
              },
            });
          }}
        >
          {/* Nothing is typed while it is being saved: it would be left out of what is saved. */}
          <div inert={held} className="grid gap-6">
            <div className="grid gap-4 sm:grid-cols-2">
              {!question && !fixed && (
                <>
                  <Field
                    id="subject"
                    label="Môn"
                    error={
                      refused("subject") ??
                      (noSubjects ? "Không tải được các môn bạn dạy. Tải lại trang." : undefined)
                    }
                  >
                    <NativeSelect
                      id="subject"
                      value={subject}
                      onChange={(event) => set({ subject: event.target.value })}
                      {...invalidProps(save.error, "subject")}
                    >
                      <option value="">Chọn môn</option>
                      {subjects.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </NativeSelect>
                  </Field>
                  <Field id="grade_number" label="Khối" error={refused("grade_number")}>
                    <NativeSelect
                      id="grade_number"
                      value={typed.grade}
                      onChange={(event) => set({ grade: event.target.value })}
                      {...invalidProps(save.error, "grade_number")}
                    >
                      <option value="">Chọn khối</option>
                      {GRADES.map((grade) => (
                        <option key={grade} value={grade}>
                          {grade}
                        </option>
                      ))}
                    </NativeSelect>
                  </Field>
                </>
              )}
              <Field id="kind" label="Dạng">
                <NativeSelect
                  id="kind"
                  value={typed.kind}
                  onChange={(event) => {
                    save.reset(); // what was refused was of the other kind
                    set({ kind: event.target.value as QuestionKind });
                  }}
                >
                  {Object.entries(KINDS).map(([kind, name]) => (
                    <option key={kind} value={kind}>
                      {name}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              <Field id="difficulty" label="Mức độ">
                <NativeSelect
                  id="difficulty"
                  value={typed.difficulty}
                  onChange={(event) => set({ difficulty: event.target.value as Difficulty })}
                >
                  {Object.entries(DIFFICULTIES).map(([difficulty, name]) => (
                    <option key={difficulty} value={difficulty}>
                      {name}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              <ChapterField
                subject={Number(subject)}
                grade={Number(grade)}
                value={typed.chapter}
                error={save.error}
                onChange={(chapter) => set({ chapter })}
              />
            </div>

            <div className="grid gap-2">
              <p className="text-sm font-semibold">Nội dung</p>
              <ContentEditor
                key={version}
                id="content"
                label="Nội dung"
                initial={typed.content}
                error={refused("content")}
                onChange={(content) => set({ content })}
              />
            </div>

            {typed.kind === "single_choice" && (
              <Answers
                title="Các phương án"
                hint="Đánh dấu ô tròn trước phương án đúng."
                error={save.error}
              >
                {typed.options.map((option, i) => {
                  const letter = letterOf("single_choice", i);
                  return (
                    <div
                      key={option.id}
                      className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-2"
                    >
                      <label className="flex h-9 cursor-pointer items-center gap-2 font-semibold">
                        <input
                          type="radio"
                          name="right"
                          className="size-4 accent-[var(--color-accent)]"
                          aria-label={`Phương án ${letter} là đáp án đúng`}
                          checked={typed.right === option.id}
                          onChange={() => set({ right: option.id })}
                        />
                        <span aria-hidden="true" className="w-5">
                          {letter}.
                        </span>
                      </label>
                      {optionEditor("options", option, i)}
                      <RemoveButton
                        name={`Bỏ phương án ${letter}`}
                        disabled={typed.options.length <= 2}
                        onClick={() => {
                          save.reset(); // what was refused is named by its place
                          change((current) => ({
                            ...current,
                            options: current.options.filter((o) => o.id !== option.id),
                          }));
                          focusSoon("answer");
                        }}
                      />
                    </div>
                  );
                })}
                {typed.options.length < MAX_OPTIONS && (
                  <AddButton
                    onClick={() => {
                      set({ options: [...typed.options, blankOption()] });
                      focusSoon(`option-${typed.options.length}`);
                    }}
                  >
                    Thêm phương án
                  </AddButton>
                )}
              </Answers>
            )}

            {typed.kind === "true_false" && (
              <Answers title="Bốn ý" hint="Mỗi ý chọn đúng hoặc sai." error={save.error}>
                {typed.statements.map((statement, i) => {
                  const letter = letterOf("true_false", i);
                  return (
                    <div
                      key={statement.id}
                      className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-2 sm:grid-cols-[auto_minmax(0,1fr)_auto]"
                    >
                      <span aria-hidden="true" className="flex h-9 w-5 items-center font-semibold">
                        {letter})
                      </span>
                      {optionEditor("statements", statement, i)}
                      <div className="text-sm max-sm:col-start-2">
                        <LevelRadios
                          label={`Ý ${letter} đúng hay sai`}
                          name={`truth-${statement.id}`}
                          options={TRUTHS}
                          value={statement.truth}
                          disabled={false}
                          onChange={(truth) => setOption("statements", statement.id, { truth })}
                        />
                      </div>
                    </div>
                  );
                })}
              </Answers>
            )}

            {typed.kind === "short_answer" && (
              <Answers
                title="Các đáp án được nhận"
                hint="Mỗi hàng là một cách viết đúng, ví dụ 12,5 và 12.5."
                error={save.error}
              >
                {typed.accepted.map((accepted, i) => (
                  // Rows are only text: the place is the key.
                  <div key={i} className="flex max-w-md items-center gap-2">
                    <Input
                      id={`accepted-${i}`}
                      aria-label={`Đáp án ${i + 1}`}
                      maxLength={100}
                      value={accepted}
                      onChange={(event) =>
                        set({ accepted: typed.accepted.with(i, event.target.value) })
                      }
                    />
                    <RemoveButton
                      name={`Bỏ đáp án ${i + 1}`}
                      disabled={typed.accepted.length <= 1}
                      onClick={() => {
                        set({ accepted: typed.accepted.toSpliced(i, 1) });
                        focusSoon("answer");
                      }}
                    />
                  </div>
                ))}
                {typed.accepted.length < MAX_ACCEPTED && (
                  <AddButton
                    onClick={() => {
                      set({ accepted: [...typed.accepted, ""] });
                      focusSoon(`accepted-${typed.accepted.length}`);
                    }}
                  >
                    Thêm đáp án
                  </AddButton>
                )}
                <label htmlFor="match-case" className="flex w-fit items-center gap-2 text-sm">
                  <Checkbox
                    id="match-case"
                    checked={typed.matchCase}
                    onCheckedChange={(checked) => set({ matchCase: checked === true })}
                  />
                  Phân biệt chữ hoa và chữ thường
                </label>
              </Answers>
            )}

            <Solution
              key={`solution-${version}`}
              document={typed.solution}
              error={refused("solution")}
            >
              <ContentEditor
                id="solution"
                label="Lời giải"
                initial={typed.solution}
                error={refused("solution")}
                onChange={(solution) => set({ solution })}
              />
            </Solution>
          </div>

          {(locked || unreadable) && (
            <p role="alert" className="text-sm text-destructive">
              {locked
                ? "Bạn không còn quyền sửa câu hỏi này nên chưa lưu được. Chép lại phần cần giữ trước khi rời trang."
                : "Câu hỏi này có phần trang chưa đọc được, lưu sẽ làm mất phần đó. Tải lại trang rồi sửa."}
            </p>
          )}
          {stale && !locked && (
            <section aria-label="Câu hỏi đã đổi" className="grid gap-1 text-sm">
              <p role="alert" className="text-destructive">
                {CHANGED} Giữ nội dung đang viết để lưu đè lên, hoặc lấy bản mới.
              </p>
              <ConflictChoice
                name="câu hỏi"
                takeLabel="Lấy bản mới"
                disabled={save.isPending}
                onKeep={() => {
                  setEdits({ question: { ...draft, expected: question.latest } });
                  save.reset();
                  place.current?.focus();
                }}
                onTake={() => {
                  setEdits({});
                  save.reset();
                  place.current?.focus();
                }}
              />
            </section>
          )}
          {lost && (
            <UnsureSaved
              name="câu hỏi"
              to="/questions"
              onMissing={() => {
                save.reset();
                place.current?.focus();
              }}
            />
          )}
          {!stale && !locked && !lost && <FormError message={formMessage(save.error)} />}
          <div className="flex flex-wrap items-center gap-4">
            <Button
              type="submit"
              disabled={held || stale || locked || unreadable || (!!question && !draft)}
            >
              Lưu câu hỏi
            </Button>
            <p role="status" className="text-sm text-ink-3">
              {save.isPending ? "Đang lưu…" : draft ? "Chưa lưu" : save.isSuccess ? "Đã lưu" : ""}
            </p>
          </div>
        </form>
      )}
    </div>
  );
}

/** The chapter, with those the bank already uses in this subject and Grade to pick from. */
export function ChapterField({
  subject,
  grade,
  value,
  error,
  onChange,
}: {
  subject: number;
  grade: number;
  value: string;
  error: Error | null;
  onChange: (chapter: string) => void;
}) {
  const chapters = useQuery({
    ...chaptersQuery({ subject, grade }),
    enabled: subject > 0 && grade > 0,
  });
  return (
    <div className="sm:col-span-2">
      <Field id="chapter" label="Chương" error={fieldError(error, "chapter")}>
        <Input
          id="chapter"
          list="chapters"
          maxLength={200}
          autoComplete="off"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          {...invalidProps(error, "chapter")}
        />
      </Field>
      <datalist id="chapters">
        {chapters.data?.map((chapter) => (
          <option key={chapter} value={chapter} />
        ))}
      </datalist>
    </div>
  );
}

/** The rows of a kind's answers, and what the server said of them together. */
function Answers({
  title,
  hint,
  error,
  children,
}: {
  title: string;
  hint: string;
  error: Error | null;
  children: ReactNode;
}) {
  return (
    <div
      id="answer"
      role="group"
      aria-label={title}
      tabIndex={-1}
      className="grid gap-3 outline-none"
      {...invalidProps(error, "answer")}
    >
      <div>
        <p className="text-sm font-semibold">{title}</p>
        <p className="text-sm text-ink-3">{hint}</p>
      </div>
      {fieldError(error, "answer") && (
        <p id="answer-error" className="text-sm text-destructive">
          {fieldError(error, "answer")}
        </p>
      )}
      {children}
    </div>
  );
}

/** Folded until it is asked for, or refused. */
function Solution({
  document,
  error,
  children,
}: {
  document: ContentDocument;
  error?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details
      open={open || !!error}
      className="group"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="flex w-fit cursor-pointer items-center gap-2 rounded-md">
        <span className="font-semibold underline underline-offset-4">Lời giải</span>
        <span className="text-ink-3">{isEmpty(document) ? "chưa có" : "đã có"}</span>
        <ChevronDownIcon aria-hidden="true" className="size-4 shrink-0 group-open:rotate-180" />
      </summary>
      <div className="pt-3">{children}</div>
    </details>
  );
}

function AddButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <Button type="button" variant="quiet" className="justify-self-start" onClick={onClick}>
      {children}
    </Button>
  );
}

function RemoveButton({
  name,
  disabled,
  onClick,
}: {
  name: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label={name}
      title={name}
      disabled={disabled}
      onClick={onClick}
    >
      <XIcon aria-hidden="true" className="size-4" />
    </Button>
  );
}
