import {
  useIsFetching,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  type SessionMark,
  type SessionSheet,
  type SessionStudent,
  activityQuery,
  sessionQuery,
} from "@/api/activities";
import { api } from "@/api/client";
import { meQuery } from "@/api/queries";
import { FormError, formMessage } from "@/components/auth-page";
import { ConflictChoice, DraftBanner, GoneNote } from "@/components/draft-controls";
import { PageHead } from "@/components/page-head";
import { type Edits, keyOf, LevelRadios } from "@/components/rating-sheet";
import { Button } from "@/components/ui/button";
import { SESSION_MARKS, sessionFailure, sessionText } from "@/lib/activities";
import { shiftDay } from "@/lib/attendance";
import {
  confirmDraft,
  readDraft,
  sessionDraftKey,
  useDraftedEdits,
  useGoneStudents,
} from "@/lib/drafts";
import { FormFailure } from "@/lib/messages";
import { schoolClock } from "@/lib/timetable";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/activities/$activityId_/sessions/$sessionId")({
  component: Screen,
});

function Screen() {
  const { activityId, sessionId } = Route.useParams();
  const {
    data: sheet,
    isPending,
    isError,
  } = useQuery(sessionQuery(Number(activityId), Number(sessionId)));
  return (
    <section className="grid gap-6">
      <p>
        <Link
          to="/activities/$activityId"
          params={{ activityId }}
          className="text-sm wrap-anywhere underline underline-offset-4"
        >
          {sheet?.title ?? "Hoạt động"}
        </Link>
      </p>
      <PageHead
        title="Điểm danh"
        lead={sheet && sessionText({ ...sheet, id: sheet.session })}
        art="attendance"
      />
      {isPending && <p className="italic text-ink-3">Đang tải danh sách…</p>}
      {isError && !sheet && (
        <p role="alert" className="text-destructive">
          Không mở được bảng điểm danh. Kiểm tra mạng rồi tải lại trang; nếu vẫn lỗi, bạn có thể
          không có quyền điểm danh hoạt động này.
        </p>
      )}
      {sheet && <Sheet key={`${activityId}-${sessionId}`} sheet={sheet} />}
    </section>
  );
}

const PART = "mark";
const typedIn = (edits: Edits, student: SessionStudent) => edits[keyOf(student.id, PART)];
const seenNow = (student: SessionStudent) => student.mark?.id ?? null;
const labelOf = (status?: string) =>
  SESSION_MARKS.find((m) => m.value === status)?.label ?? "Chưa điểm danh";

/** One session, as the day of a Preschool class: a student shows what is chosen, else the server's
 * mark, else present; what is chosen is kept, against the mark it was chosen over (`expected`),
 * until the server confirms it. A student of a locked semester is only read, and not sent. */
function Sheet({ sheet }: { sheet: SessionSheet }) {
  const { activity, session, on } = sheet;
  const students = sheet.students.filter((s) => !s.locked);
  const editable = sheet.can_take && students.length > 0;
  const queryClient = useQueryClient();
  const { data: me } = useSuspenseQuery(meQuery);
  const { queryKey } = sessionQuery(activity, session);
  const draftId = sessionDraftKey(me.account.id, session);
  const list = useRef<HTMLOListElement>(null);
  const [savedAt, setSavedAt] = useState<string>();
  const { day: today } = schoolClock(useNow());
  // What the sheet takes changes with the day: a page left open reads it again.
  const readOn = useRef(today);
  useEffect(() => {
    if (readOn.current === today) return;
    readOn.current = today;
    void queryClient.invalidateQueries({ queryKey: sessionQuery(activity, session).queryKey });
  }, [today, queryClient, activity, session]);
  const { data: about } = useQuery({ ...activityQuery(activity), enabled: !sheet.can_take });

  /** Whether the server already says what is chosen: a lost answer may have been saved. */
  const settled = (student: SessionStudent, edits: Edits) =>
    !!student.mark && typedIn(edits, student)?.text === student.mark.status;
  const { edits, setEdits, pending, setPending } = useDraftedEdits({
    draftId,
    editable,
    openParts: () => {
      const stored = readDraft(draftId) ?? {};
      return new Set(students.filter((s) => !settled(s, stored)).map((s) => keyOf(s.id, PART)));
    },
    leaveMessage: (typed) =>
      `Còn ${Object.keys(typed).length} học sinh chưa lưu. Những gì đã nhập còn trong bản nháp trên máy này, nhưng chưa được lưu. Rời trang?`,
  });
  const [gone, setGone] = useGoneStudents({ students, edits, setEdits, editable });
  const drop = (done: SessionStudent[]) =>
    setEdits((current) => {
      const next = { ...current };
      for (const student of done) delete next[keyOf(student.id, PART)];
      return next;
    });
  useEffect(() => {
    const done = students.filter((s) => settled(s, edits));
    if (done.length) drop(done);
  });

  const statusOf = (student: SessionStudent) =>
    (typedIn(edits, student)?.text ?? student.mark?.status ?? "present") as SessionMark;
  /** A change keeps the mark it was first chosen against: a refetch must not move it. */
  const seenBy = (student: SessionStudent) =>
    (typedIn(edits, student) ?? { expected: seenNow(student) }).expected;
  const choose = (student: SessionStudent, text: string, expected: number | null) =>
    setEdits((current) => ({ ...current, [keyOf(student.id, PART)]: { text, expected } }));
  const conflicts = students.filter((s) => seenBy(s) !== seenNow(s) && !settled(s, edits));

  const mutationKey = ["session-marks", activity, session];
  const save = useMutation({
    mutationKey,
    mutationFn: async (_sent: Edits) => {
      const { data, response, error } = await api.PUT(
        "/api/setup/activities/{id}/sessions/{session}/marks/",
        {
          params: { path: { id: activity, session } },
          body: {
            marks: students.map((s) => ({
              student: s.id,
              status: statusOf(s),
              expected: seenBy(s),
            })),
          },
        },
      );
      if (!data) throw sessionFailure(response.status, error, students);
      return data;
    },
    onSuccess: async (saved, sent) => {
      await queryClient.cancelQueries({ queryKey }); // a read from before the save
      queryClient.setQueryData(queryKey, saved);
      confirmDraft(draftId, sent); // also when the page was left meanwhile
      setGone([]);
      setSavedAt(schoolClock(new Date()).time);
    },
    // Said at once, without waiting for the read.
    onError: () => void queryClient.invalidateQueries({ queryKey }),
  });
  // A save whose answer was lost may be on the server: the form waits until the sheet is read
  // again. A read paused offline does not hold it.
  const reading = useIsFetching({ queryKey, exact: true }) > 0;
  const busy = save.isPending || (save.isError && reading);

  const showFirstConflict = () =>
    list.current?.querySelector<HTMLElement>('[aria-invalid="true"] input:checked')?.focus();
  const refused = save.error instanceof FormFailure;
  const shown = useRef<Error>(null); // once per refusal: a later read must not move the focus
  useEffect(() => {
    if (!refused || busy || !conflicts.length || shown.current === save.error) return;
    shown.current = save.error;
    showFirstConflict();
  }, [refused, busy, save.error, conflicts.length]);

  const unsaved = students.filter((s) => !s.mark || typedIn(edits, s)).length;
  let status = savedAt ? `Đã lưu lúc ${savedAt}.` : "Đã điểm danh.";
  if (save.isPending) status = "Đang lưu…";
  else if (pending) status = "Chọn Khôi phục hoặc Bỏ bản nháp ở đầu danh sách trước khi lưu.";
  else if (conflicts.length) status = `${conflicts.length} học sinh cần xem lại.`;
  else if (unsaved) status = `Chưa lưu ${unsaved} học sinh.`;

  let readOnly = "Buổi này chỉ xem được.";
  if (sheet.can_take) readOnly = "Học kỳ đã khóa nên chỉ xem được.";
  else if (about?.status === "cancelled") readOnly = "Hoạt động đã hủy nên chỉ xem được.";
  else if (on > today) readOnly = "Buổi này chưa đến ngày nên chưa điểm danh được.";
  else if (on < shiftDay(today, -14)) readOnly = "Đã quá 14 ngày nên chỉ xem được.";

  if (sheet.students.length === 0)
    return <p className="italic text-ink-3">Buổi này không có học sinh nào có chỗ.</p>;
  return (
    <form
      noValidate
      className="grid max-w-3xl gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        // `isMutating`: two presses may come before the first is drawn.
        if (busy || pending || queryClient.isMutating({ mutationKey })) return;
        if (conflicts.length) showFirstConflict();
        else save.mutate(edits);
      }}
    >
      {!editable && <p className="italic text-ink-3">{readOnly}</p>}
      {editable && pending && (
        <DraftBanner
          label="Bản nháp chưa lưu"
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
          Còn {Object.keys(pending).length} học sinh chưa lưu từ lần trước
        </DraftBanner>
      )}
      <ol
        ref={list}
        tabIndex={-1}
        aria-label="Học sinh của buổi"
        // What takes the focus is not left under the bar below or the header.
        className="divide-y divide-border outline-none [&_button]:scroll-my-40 [&_input]:scroll-my-40"
      >
        {sheet.students.map((student) =>
          editable && !student.locked ? (
            <Row
              key={student.id}
              student={student}
              status={statusOf(student)}
              conflict={conflicts.includes(student)}
              busy={busy}
              onChange={(status) => choose(student, status, seenBy(student))}
              onKeepMine={() => choose(student, statusOf(student), seenNow(student))}
              onTakeTheirs={() => drop([student])}
            />
          ) : (
            <li
              key={student.id}
              className={cn(
                "grid gap-x-4 py-3",
                editable ? "sm:grid-cols-[minmax(0,1fr)_auto]" : "sm:grid-cols-2",
              )}
            >
              <Name student={student} />
              <span className={cn(!student.mark && "italic text-ink-3")}>
                {labelOf(student.mark?.status)}
                {editable && <span className="text-ink-3"> · Học kỳ đã khóa</span>}
              </span>
            </li>
          ),
        )}
      </ol>
      {/* In reach of the thumb, and a failure in sight, wherever the list is scrolled to. */}
      <div className="sticky bottom-0 z-[var(--z-raised)] -mx-2 grid gap-2 border-t-[1.5px] border-foreground bg-background px-2 py-3 empty:hidden">
        {/* Without an answer, the sheet read again says whether it was saved. */}
        <FormError message={refused || unsaved > 0 ? formMessage(save.error) : undefined} />
        <GoneNote ref={null} names={gone} why="Không điểm danh được nữa ở buổi này nên chưa lưu" />
        {editable && (
          <div className="flex items-center gap-4">
            <Button
              type="submit"
              className="max-sm:h-11"
              disabled={busy || !!pending || unsaved === 0}
            >
              Lưu
            </Button>
            <p
              role="status"
              className={cn("text-sm italic", conflicts.length ? "text-destructive" : "text-ink-3")}
            >
              {status}
            </p>
          </div>
        )}
      </div>
    </form>
  );
}

function Name({ student }: { student: SessionStudent }) {
  return (
    <span className="min-w-0 wrap-anywhere">
      <span className="font-semibold">{student.name}</span>
      <span className="text-ink-3"> · {student.class_name ?? "đã rời lớp"}</span>
    </span>
  );
}

function Row({
  student,
  status,
  conflict,
  busy,
  onChange,
  onKeepMine,
  onTakeTheirs,
}: {
  student: SessionStudent;
  status: SessionMark;
  conflict: boolean;
  busy: boolean;
  onChange: (status: string) => void;
  onKeepMine: () => void;
  onTakeTheirs: () => void;
}) {
  const { id, name } = student;
  const problemId = `mark-problem-${id}`;
  const row = useRef<HTMLLIElement>(null);
  /** The buttons of a conflict go once used: the focus stays on the row. */
  const settle = (choice: () => void) => {
    flushSync(choice);
    row.current?.querySelector<HTMLElement>("input:checked")?.focus();
  };
  return (
    <li ref={row} className="py-3">
      <fieldset
        disabled={busy}
        className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-x-4"
      >
        <legend className="sr-only">{name}</legend>
        <Name student={student} />
        <div className="text-sm max-sm:[&_[role=radiogroup]]:w-full max-sm:[&_label]:flex-auto max-sm:[&_label]:px-2 max-sm:[&_label]:whitespace-normal max-sm:[&_label]:py-3 max-sm:[&_label]:text-center">
          <LevelRadios
            label={`Điểm danh, ${name}`}
            name={`mark-${id}`}
            options={SESSION_MARKS}
            value={status}
            disabled={busy}
            onChange={onChange}
            {...(conflict ? { "aria-invalid": true as const, "aria-describedby": problemId } : {})}
          />
        </div>
        {conflict && (
          <div className="text-sm sm:col-span-2">
            <p id={problemId} className="text-destructive">
              Người khác đã lưu: {labelOf(student.mark?.status)}.
            </p>
            <ConflictChoice
              name={name}
              takeLabel="Dùng điểm danh đang có"
              disabled={busy}
              onKeep={() => settle(onKeepMine)}
              onTake={() => settle(onTakeTheirs)}
            />
          </div>
        )}
      </fieldset>
    </li>
  );
}
