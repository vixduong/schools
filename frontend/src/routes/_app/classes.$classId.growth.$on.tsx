import {
  useIsFetching,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { api } from "@/api/client";
import { classGrowthQuery, type Growth, type GrowthSheet, readHealthRecord } from "@/api/preschool";
import { meQuery } from "@/api/queries";
import { Field, FormError, formMessage } from "@/components/auth-page";
import { ConflictChoice, DraftBanner, GoneNote } from "@/components/draft-controls";
import { Question } from "@/components/growth-record";
import { PageHead } from "@/components/page-head";
import { type Edits, keyOf } from "@/components/rating-sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { shiftDay, viDate } from "@/lib/attendance";
import {
  confirmDraft,
  type DraftEdit,
  growthDraftKey,
  readDraft,
  useDraftedEdits,
  useGoneStudents,
} from "@/lib/drafts";
import {
  classGrowthFailure,
  type FigureName,
  FIGURES,
  type Figures,
  farText,
  figuresOf,
  figuresText,
  isMeasured,
  lastBefore,
  problemsOf,
  type TypedFigures,
  typedOf,
} from "@/lib/growth";
import { FormFailure } from "@/lib/messages";
import { schoolClock } from "@/lib/timetable";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/classes/$classId/growth/$on")({ component: Screen });

function Screen() {
  const { classId, on } = Route.useParams();
  const growth = useQuery(classGrowthQuery(Number(classId), on));
  const { day: today } = schoolClock(useNow());
  const unread = growth.isError || growth.isPaused; // offline a read waits, and says nothing
  return (
    <section className="grid gap-6">
      <PageHead
        title="Sức khỏe và cân đo"
        lead={`${growth.data ? `Lớp ${growth.data.class_name} · ` : ""}${on === today ? "Hôm nay, " : "Ngày "}${viDate(on)}`}
        art="gradebook"
      />
      <nav aria-label="Ngày" className="flex max-w-3xl flex-wrap justify-between gap-4">
        <Button asChild variant="secondary" className="max-sm:h-11">
          <Link to="/classes/$classId/growth/$on" params={{ classId, on: shiftDay(on, -1) }}>
            Ngày trước
          </Link>
        </Button>
        {on < today && (
          <Button asChild variant="secondary" className="max-sm:h-11">
            <Link to="/classes/$classId/growth/$on" params={{ classId, on: shiftDay(on, 1) }}>
              Ngày sau
            </Link>
          </Button>
        )}
      </nav>
      <p>
        <Link
          to="/classes/$classId/days/$on"
          params={{ classId, on }}
          className="underline underline-offset-4"
        >
          Điểm danh và nhật ký của ngày này
        </Link>
      </p>
      {growth.isPending && !unread && <p className="italic text-ink-3">Đang tải danh sách lớp…</p>}
      {unread && (
        <p role="alert" className="text-destructive">
          {growth.data
            ? "Không đọc lại được bảng cân đo. Dưới đây là bản đọc trước đó, có thể đã cũ. Kiểm tra mạng rồi tải lại trang."
            : "Không mở được bảng cân đo của ngày này. Kiểm tra mạng rồi tải lại trang; nếu vẫn lỗi, ngày này có thể nằm ngoài năm học của lớp, hoặc bạn không có quyền xem lớp này."}
        </p>
      )}
      {growth.data && <Sheet key={`${classId}-${on}`} sheet={growth.data} today={today} />}
    </section>
  );
}

type Student = GrowthSheet["students"][number];
const PART = "growth";
const partOf = (student: Student) => keyOf(student.id, PART);
/** What is typed for a child, kept in a draft as text; `expected` is the measurement it was typed
 * over. */
const typedIn = (edits: Edits, student: Student) => {
  const edit = edits[partOf(student)];
  return edit && (JSON.parse(edit.text) as TypedFigures);
};
const seenNow = (student: Student) => student.measured?.id ?? null;
const fieldOf = (student: Student, name: FigureName) => `${name}-${student.id}`;
const questionId = (student: Student) => `question-${student.id}`;

/** Whether the server already says what is typed: a lost answer may have been saved. */
const isSettled = (student: Student, edits: Edits) => {
  const typed = typedIn(edits, student);
  if (!typed || Object.keys(problemsOf(typed)).length) return false;
  const none = { height_cm: null, weight_kg: null };
  return figuresText(figuresOf(typed)) === figuresText(student.measured ?? none);
};

/** The heights and weights of the class on one day. A child shows what is typed, else what the
 * server has; what is typed is kept until the server confirms it. */
function Sheet({ sheet, today }: { sheet: GrowthSheet; today: string }) {
  const { school_class: classId, on, students, can_write: editable } = sheet;
  const queryClient = useQueryClient();
  const { data: me } = useSuspenseQuery(meQuery);
  const { queryKey } = classGrowthQuery(classId, on);
  const draftId = growthDraftKey(me.account.id, classId, on);
  const list = useRef<HTMLOListElement>(null);
  const [savedAt, setSavedAt] = useState<string>();
  const { edits, setEdits, pending, setPending } = useDraftedEdits({
    draftId,
    editable,
    openParts: () => {
      const stored = readDraft(draftId) ?? {};
      return new Set(students.filter((s) => !isSettled(s, stored)).map(partOf));
    },
    leaveMessage: (typed) =>
      `Còn số đo của ${Object.keys(typed).length} trẻ chưa lưu. Những gì đã nhập còn trong bản nháp trên máy này, nhưng chưa được lưu. Rời trang?`,
  });
  const [gone, setGone] = useGoneStudents({ students, edits, setEdits, editable });
  const drop = (done: Student[]) =>
    setEdits((current) =>
      Object.fromEntries(
        Object.entries(current).filter(([part]) => !done.some((s) => partOf(s) === part)),
      ),
    );
  // As the sheet is read, not as it is typed: "95" on the way to "95,5" is what the server has.
  const read = useRef(students);
  useEffect(() => {
    if (read.current === students) return;
    read.current = students;
    const done = students.filter((s) => isSettled(s, edits));
    if (done.length) drop(done);
  });

  const set = (student: Student, typed: TypedFigures, expected: number | null) => {
    const edit: DraftEdit = { text: JSON.stringify(typed), expected };
    setEdits((current) => ({ ...current, [partOf(student)]: edit }));
  };
  const shownIn = (student: Student) => typedIn(edits, student) ?? typedOf(student.measured);
  /** A change keeps the measurement it was first typed over: a refetch must not move it. */
  const change = (student: Student, name: FigureName, text: string) => {
    const edit = edits[partOf(student)];
    const typed = { ...shownIn(student), [name]: text };
    const was = typedOf(student.measured);
    // Put back as it was: nothing is unsaved.
    if (
      edit?.expected === seenNow(student) &&
      FIGURES.every((figure) => typed[figure.name] === was[figure.name])
    )
      return drop([student]);
    set(student, typed, edit ? edit.expected : seenNow(student));
  };
  const dirty = students.filter((s) => edits[partOf(s)] && !isSettled(s, edits));
  const conflicts = dirty.filter((s) => edits[partOf(s)]!.expected !== seenNow(s));

  /** What was refused as it was typed, by child: another figure is looked at again. */
  const [refusedAs, setRefusedAs] = useState<Record<number, string>>({});
  const problemsIn = (student: Student) => {
    const text = edits[partOf(student)]?.text;
    return text && refusedAs[student.id] === text ? problemsOf(shownIn(student)) : {};
  };
  /** The figures looked at, and what there is to ask of them. */
  const [looked, setLooked] = useState<Record<number, { text: string; question?: string }>>({});
  const isLooked = (student: Student) => looked[student.id]?.text === edits[partOf(student)]?.text;
  const questionOf = (student: Student) =>
    dirty.includes(student) && isLooked(student) ? looked[student.id]?.question : undefined;

  // Of each child measured here, read once: every opening of a record is an entry of the audit log.
  const lastOf = useRef(new Map<number, Growth | undefined>());
  async function ask(student: Student, now: Figures): Promise<string | undefined> {
    if (!isMeasured(now))
      return isMeasured(student.measured)
        ? `Bỏ số đo đã lưu: ${figuresText(student.measured)}. Phụ huynh sẽ thấy là đã bỏ.`
        : undefined;
    if (!lastOf.current.has(student.id))
      try {
        const { growth } = await readHealthRecord(student.id);
        lastOf.current.set(student.id, lastBefore(growth, on));
      } catch (error) {
        if (error instanceof TypeError) throw error; // no connection: nothing can be saved either
        return `Không đọc được lần đo trước nên chưa so được. Lần này: ${figuresText(now)}. Xem lại số vừa nhập.`;
      }
    const last = lastOf.current.get(student.id);
    return last && farText(last, now, on);
  }

  const save = useMutation({
    /** The sheet as saved; or nothing sent, with the questions to answer first. */
    mutationFn: async (typed: Edits) => {
      const rows = dirty.map((student) => ({
        student,
        text: typed[partOf(student)]!.text,
        figures: figuresOf(typedIn(typed, student)!),
      }));
      const asked = await Promise.all(
        rows
          .filter(({ student }) => !isLooked(student))
          .map(async ({ student, text, figures }) => {
            const question = await ask(student, figures);
            return [student.id, { text, question }] as const;
          }),
      );
      setLooked((current) => ({ ...current, ...Object.fromEntries(asked) }));
      if (asked.some(([, { question }]) => question)) return undefined;
      const { data, response, error } = await api.PUT("/api/preschool/classes/{id}/growth/", {
        params: { path: { id: classId }, query: { on } },
        body: {
          measurements: rows.map(({ student, figures }) => ({
            student: student.id,
            ...figures,
            expected: typed[partOf(student)]!.expected,
          })),
        },
      });
      if (!data) throw classGrowthFailure(response.status, error, students);
      return data;
    },
    onSuccess: async (saved, sent) => {
      if (!saved) return;
      await queryClient.cancelQueries({ queryKey }); // a read from before the save
      queryClient.setQueryData(queryKey, saved);
      confirmDraft(draftId, sent); // also when the page was left meanwhile
      queryClient.removeQueries({ queryKey: ["preschool", "health"] }); // the children's records
      setGone([]);
      setSavedAt(schoolClock(new Date()).time);
    },
    // Said at once, without waiting for the read.
    onError: () => void queryClient.invalidateQueries({ queryKey }),
  });
  // A save whose answer was lost may be on the server: the form waits until the day is read again.
  // A read paused offline does not hold it.
  const reading = useIsFetching({ queryKey, exact: true }) > 0;
  const busy = save.isPending || (save.isError && reading);

  const focusIn = (student: Student | undefined, name: FigureName = "height_cm") =>
    student && document.getElementById(fieldOf(student, name))?.focus();
  const refused = save.error instanceof FormFailure;
  const shown = useRef<unknown>(looked); // once each: a later read must not move the focus
  const firstAsked = dirty.find(questionOf);
  useEffect(() => {
    if (busy) return;
    if (shown.current !== looked) {
      shown.current = looked;
      // Not the button nor a field: there a second Enter would pass the question.
      if (firstAsked) document.getElementById(questionId(firstAsked))?.focus();
    }
  });
  function submit() {
    if (busy || pending) return;
    if (conflicts.length)
      return list.current?.querySelector<HTMLElement>("[data-conflict] button")?.focus();
    const wrong = dirty.filter((s) => Object.keys(problemsOf(shownIn(s))).length);
    setRefusedAs(Object.fromEntries(wrong.map((s) => [s.id, edits[partOf(s)]!.text])));
    const [first] = wrong;
    if (first)
      return focusIn(first, FIGURES.find(({ name }) => problemsOf(shownIn(first))[name])?.name);
    if (dirty.length) save.mutate(edits);
  }

  const asked = dirty.filter(questionOf);
  const questions = asked.length;
  const removals = asked.filter((s) => !isMeasured(figuresOf(shownIn(s)))).length;
  let submitText = "Lưu, phụ huynh thấy ngay";
  if (removals) submitText = removals === questions ? "Bỏ số đo, lưu" : "Đã xem lại, lưu";
  else if (questions) submitText = "Số đo đúng, lưu";
  let status = savedAt ? `Đã lưu lúc ${savedAt}.` : "";
  if (save.isPending) status = "Đang lưu…";
  else if (pending) status = "Chọn Khôi phục hoặc Bỏ bản nháp ở đầu danh sách trước khi lưu.";
  else if (conflicts.length) status = `${conflicts.length} trẻ cần xem lại.`;
  else if (questions) status = `Chưa lưu. Xem lại số đo của ${questions} trẻ.`;
  else if (dirty.length) status = `Chưa lưu ${dirty.length} trẻ.`;

  let readOnly = "Bạn chỉ xem được bảng cân đo này.";
  if (on > today) readOnly = "Ngày này chưa đến nên chưa ghi được.";
  else if (on < shiftDay(today, -7))
    readOnly = "Đã quá 7 ngày nên chỉ xem được. Số đo sai thì sửa trong hồ sơ sức khỏe của trẻ.";

  if (students.length === 0)
    return <p className="italic text-ink-3">Lớp chưa có trẻ nào vào ngày này.</p>;
  if (!editable)
    return (
      <div className="grid max-w-3xl gap-4">
        <p className="italic text-ink-3">{readOnly}</p>
        <ol aria-label="Trẻ trong lớp" className="divide-y divide-border">
          {students.map((student) => (
            <li key={student.id} className="grid gap-1 py-3">
              <Name student={student} />
              <p
                className={cn("tabular-nums", !isMeasured(student.measured) && "italic text-ink-3")}
              >
                {isMeasured(student.measured) ? figuresText(student.measured) : "Chưa đo"}
              </p>
              <WrittenBy measured={student.measured} />
            </li>
          ))}
        </ol>
      </div>
    );
  return (
    <form
      noValidate
      autoComplete="off"
      className="grid max-w-3xl gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <p className="text-ink-3">
        Chỉ nhập cho trẻ được đo; trẻ chưa đo thì để trống. Phụ huynh thấy ngay khi lưu.
      </p>
      {pending && (
        <DraftBanner
          label="Bản nháp số đo chưa lưu"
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
          Còn số đo của {Object.keys(pending).length} trẻ chưa lưu từ lần trước
        </DraftBanner>
      )}
      <ol
        ref={list}
        tabIndex={-1}
        aria-label="Trẻ trong lớp"
        // What takes the focus is not left under the bar below or the header.
        className="divide-y divide-border outline-none [&_[role=alert]]:scroll-my-40 [&_button]:scroll-my-40 [&_input]:scroll-my-40"
      >
        {students.map((student) => {
          const problems = problemsIn(student);
          const question = questionOf(student);
          const typed = shownIn(student);
          const row = `growth-row-${student.id}`;
          return (
            <li key={student.id} id={row} className="py-3">
              <fieldset disabled={busy} className="grid min-w-0 gap-2">
                <legend className="sr-only">Cân đo, {student.name}</legend>
                <Name student={student} />
                <div className="grid max-w-md grid-cols-2 items-start gap-4">
                  {FIGURES.map(({ name, what, unit }) => {
                    const id = fieldOf(student, name);
                    return (
                      <Field key={name} id={id} label={`${what} (${unit})`} error={problems[name]}>
                        <Input
                          id={id}
                          inputMode="decimal"
                          autoComplete="off"
                          className="tabular-nums max-sm:h-11"
                          value={typed[name]}
                          onChange={(event) => change(student, name, event.target.value)}
                          // "95" for the "95,0" there was: seen as the same once it is left.
                          onBlur={() => isSettled(student, edits) && drop([student])}
                          {...(problems[name] && {
                            "aria-invalid": true,
                            "aria-describedby": `${id}-error`,
                          })}
                        />
                      </Field>
                    );
                  })}
                </div>
                <WrittenBy measured={student.measured} />
                {question && <Question id={questionId(student)}>{question}</Question>}
                {conflicts.includes(student) && (
                  <div data-conflict className="text-sm">
                    <p className="text-destructive">
                      Người khác đã lưu:{" "}
                      {isMeasured(student.measured) ? figuresText(student.measured) : "đã bỏ số đo"}
                      .
                    </p>
                    <ConflictChoice
                      name={student.name}
                      takeLabel="Dùng số đo đang có"
                      disabled={busy}
                      // The buttons go once used: the focus stays on the row.
                      onKeep={() => {
                        set(student, typed, seenNow(student));
                        focusIn(student);
                      }}
                      onTake={() => {
                        drop([student]);
                        focusIn(student);
                      }}
                    />
                  </div>
                )}
              </fieldset>
            </li>
          );
        })}
      </ol>
      {/* In reach of the thumb, and a failure in sight, wherever the list is scrolled to. */}
      <div className="sticky bottom-0 z-[var(--z-raised)] -mx-2 grid gap-2 border-t-[1.5px] border-foreground bg-background px-2 py-3">
        {/* Without an answer, the day read again says whether it was saved. */}
        <FormError message={refused || dirty.length > 0 ? formMessage(save.error) : undefined} />
        <GoneNote ref={null} names={gone} />
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button
            type="submit"
            className="max-sm:h-11"
            disabled={busy || !!pending || dirty.length === 0}
            // The second press of a double click is no answer to a question.
            onClick={(event) => event.detail > 1 && event.preventDefault()}
          >
            {submitText}
          </Button>
          <p
            role="status"
            className={cn("text-sm italic", conflicts.length ? "text-destructive" : "text-ink-3")}
          >
            {status}
          </p>
        </div>
      </div>
    </form>
  );
}

function Name({ student: { id, name } }: { student: Student }) {
  return (
    <p className="flex flex-wrap items-baseline justify-between gap-x-4">
      <span className="min-w-0 font-semibold wrap-anywhere">{name}</span>
      <Link
        to="/students/$studentId/health"
        params={{ studentId: String(id) }}
        className="py-2 text-sm underline underline-offset-4"
        aria-label={`Hồ sơ sức khỏe, ${name}`}
      >
        Hồ sơ sức khỏe
      </Link>
    </p>
  );
}

function WrittenBy({ measured }: { measured: Growth | null }) {
  if (!measured) return null;
  let what = "";
  if (!isMeasured(measured)) what = " · Đã bỏ số đo";
  else if (measured.corrected) what = " · Đã sửa lại";
  return (
    <p className="text-sm text-ink-3">
      {measured.by_name} ghi
      {what}
    </p>
  );
}
