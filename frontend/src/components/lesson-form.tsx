import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo, useRef, useState } from "react";
import { api } from "@/api/client";
import { type Lesson, LESSONS_KEY, lessonQuery } from "@/api/lessons";
import { meQuery } from "@/api/queries";
import { useAuthoredSubjects } from "@/api/questions";
import {
  Field,
  FormError,
  fieldError,
  formMessage,
  invalidProps,
  useFocusRefused,
} from "@/components/auth-page";
import { ContentEditor } from "@/components/content/content-editor";
import { ContentView } from "@/components/content/content-view";
import { ConflictChoice, DraftBanner, UnsureSaved } from "@/components/draft-controls";
import { ChapterField } from "@/components/question-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { isKnown } from "@/lib/content";
import {
  adoptNewDraft,
  confirmDraft,
  type DraftEdit,
  lessonDraftKey,
  useDraftedEdits,
} from "@/lib/drafts";
import { blankLesson, CHANGED, lessonFailure, type TypedLesson, typedLesson } from "@/lib/lessons";
import { FormFailure } from "@/lib/messages";
import { GRADES } from "@/lib/questions";

const LEAVE =
  "Bài giảng chưa lưu. Những gì đã nhập còn trong bản nháp trên máy này, nhưng chưa được lưu. Rời trang?";
const LEAVE_LOCKED =
  "Bài giảng chưa lưu và bạn không còn quyền sửa. Chép lại phần cần giữ trước khi đi. Rời trang?";

/** What is typed of a lesson, a new one or the next version of `lesson`: one draft, with the number
 * of the version it was typed over, until the server confirms it. */
export function useLessonDraft(lesson?: Lesson) {
  const { data: me } = useSuspenseQuery(meQuery);
  const [newId] = useState(() => `new-${crypto.randomUUID()}` as const);
  const draftId = lessonDraftKey(me.account.id, lesson?.id ?? newId);
  // Before the draft is read below.
  useState(() => !lesson && adoptNewDraft(me.account.id, "lesson", draftId));
  const locked = !!lesson && !lesson.can.edit;
  const drafted = useDraftedEdits({
    draftId,
    editable: true, // also when locked: what is typed must not vanish
    openParts: () => new Set(["lesson"]),
    leaveMessage: () => (locked ? LEAVE_LOCKED : LEAVE),
  });
  return { ...drafted, lesson, draftId, locked, draft: drafted.edits.lesson };
}

/** The lesson being written. Somebody who may not edit it reads it, unless the right went while
 * they were typing. `isFetching`: the lesson is being read. */
export function LessonForm({
  drafted: { lesson, draftId, locked, draft, edits, setEdits, pending, setPending },
  isFetching = false,
}: {
  drafted: ReturnType<typeof useLessonDraft>;
  isFetching?: boolean;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { subjects, isError: noSubjects } = useAuthoredSubjects();
  const [blank] = useState(blankLesson);
  const saved = useMemo(() => (lesson ? typedLesson(lesson) : blank), [lesson, blank]);
  const typed = useMemo<TypedLesson>(
    () => (draft ? JSON.parse(draft.text) : saved),
    [draft, saved],
  );
  // A teacher of one subject need not choose it.
  const only = subjects.length === 1 ? String(subjects[0]?.id) : "";
  const subject = typed.subject || only;

  const set = (part: Partial<TypedLesson>) =>
    setEdits(({ lesson: current }): Record<string, DraftEdit> => {
      const text = JSON.stringify({ ...(current ? JSON.parse(current.text) : saved), ...part });
      if (text === JSON.stringify(saved)) return {};
      // The version it was typed over stays: a refetch must not move it past somebody's saving.
      return { lesson: { text, expected: current ? current.expected : (lesson?.latest ?? null) } };
    });

  // The editor keeps what is typed itself: another version opens it anew, but one's own saving is
  // what it already holds, and leaves it the caret and the undo.
  const [own, setOwn] = useState<Record<number, number>>({});
  const version = draft?.expected ?? lesson?.latest ?? 0;
  const opened = own[version] ?? version;

  const save = useMutation({
    mutationFn: async (sent: Record<string, DraftEdit>) => {
      const { title, chapter, content } = typed;
      const body = { title: title.trim(), chapter: chapter.trim(), content };
      const { data, response, error } = lesson
        ? await api.POST("/api/lessons/{id}/versions/", {
            params: { path: { id: lesson.id } },
            body: { ...body, expected: sent.lesson?.expected ?? lesson.latest },
          })
        : await api.POST("/api/lessons/", {
            body: { ...body, subject: Number(subject), grade_number: Number(typed.grade) },
          });
      if (!data) throw lessonFailure(response.status, error);
      return data as Lesson;
    },
    onSuccess: (data, sent) => {
      queryClient.setQueryData(lessonQuery(data.id).queryKey, data);
      confirmDraft(draftId, sent); // also when the page was left meanwhile
      setOwn((current) => ({ ...current, [data.latest]: opened }));
    },
    // Saved or not, the lesson is the server's word. A failure is said without waiting for it.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: LESSONS_KEY });
    },
  });
  const form = useRef<HTMLFormElement>(null);
  useFocusRefused(form, save.error);
  const place = useRef<HTMLDivElement>(null);

  // After a refusal nothing was saved: the form is free at once. After a lost answer it waits for
  // the reading, a new one for its author's word. One just saved waits for its page.
  const unknown = !!save.error && !(save.error instanceof FormFailure);
  const lost = !lesson && unknown;
  const held = save.isPending || lost || (unknown && isFetching) || (!lesson && save.isSuccess);
  const stale = !!lesson && !!draft && draft.expected !== lesson.latest;
  const unreadable = !isKnown(typed.content, "lesson");
  const stopped = held || (save.isError && isFetching) || stale || locked || unreadable;
  const refused = (field: string) => fieldError(save.error, field);
  const reading = lesson && <ContentView document={lesson.content} profile="lesson" />;

  if (locked && !draft && !pending) return <div className="max-w-2xl min-w-0">{reading}</div>;

  return (
    <div ref={place} tabIndex={-1} className="max-w-3xl min-w-0 outline-none">
      {pending ? (
        <div className="grid gap-6">
          <DraftBanner
            label="Bản nháp bài giảng chưa lưu"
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
            Còn một bài giảng chưa lưu từ lần trước. Khôi phục hoặc bỏ để viết tiếp.
          </DraftBanner>
          {reading}
        </div>
      ) : (
        <form
          ref={form}
          noValidate
          className="grid gap-6"
          onSubmit={(event) => {
            event.preventDefault();
            if (stopped || (lesson && !draft)) return;
            save.mutate(edits, {
              // Passed here: a page left meanwhile is not left again. Nothing is unsaved now.
              onSuccess: ({ id }) => {
                if (lesson) return;
                navigate({
                  to: "/lessons/$lessonId",
                  params: { lessonId: String(id) },
                  replace: true,
                  ignoreBlocker: true,
                });
              },
            });
          }}
        >
          {/* Nothing is typed while it is being saved: it would be left out of what is saved. */}
          <div inert={held} className="grid min-w-0 gap-6">
            <div className="grid items-start gap-4 sm:grid-cols-2">
              {!lesson && (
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
              <div className="sm:col-span-2">
                <Field id="title" label="Tên bài" error={refused("title")}>
                  <Input
                    id="title"
                    maxLength={200}
                    autoComplete="off"
                    value={typed.title}
                    onChange={(event) => set({ title: event.target.value })}
                    {...invalidProps(save.error, "title")}
                  />
                </Field>
              </div>
              <ChapterField
                subject={Number(subject)}
                grade={Number(typed.grade)}
                value={typed.chapter}
                error={save.error}
                onChange={(chapter) => set({ chapter })}
              />
            </div>
            <div className="grid min-w-0 gap-2">
              <p className="text-sm font-semibold">Nội dung</p>
              <ContentEditor
                key={opened}
                id="content"
                label="Nội dung"
                profile="lesson"
                initial={typed.content}
                error={refused("content")}
                onChange={(content) => set({ content })}
              />
            </div>
          </div>

          {(locked || unreadable) && (
            <p role="alert" className="text-sm text-destructive">
              {locked
                ? "Bạn không còn quyền sửa bài giảng này nên chưa lưu được. Chép lại phần cần giữ trước khi rời trang."
                : "Bài giảng này có phần trang chưa đọc được, lưu sẽ làm mất phần đó. Tải lại trang rồi sửa."}
            </p>
          )}
          {stale && !locked && (
            <section aria-label="Bài giảng đã đổi" className="grid gap-1 text-sm">
              <p role="alert" className="text-destructive">
                {CHANGED} Giữ nội dung đang viết để lưu đè lên, hoặc lấy bản mới.
              </p>
              <ConflictChoice
                name="bài giảng"
                takeLabel="Lấy bản mới"
                disabled={held}
                onKeep={() => {
                  setEdits({ lesson: { ...draft, expected: lesson.latest } });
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
              name="bài giảng"
              to="/lessons"
              onMissing={() => {
                save.reset();
                place.current?.focus();
              }}
            />
          )}
          {!stale && !locked && !lost && <FormError message={formMessage(save.error)} />}
          <div className="flex flex-wrap items-center gap-4">
            <Button type="submit" disabled={stopped || (!!lesson && !draft)}>
              Lưu bài giảng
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
