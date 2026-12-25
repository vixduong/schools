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
import { api } from "@/api/client";
import {
  type DaySheet,
  type DayStudent,
  dayMedicineQuery,
  dayQuery,
  logQuery,
} from "@/api/preschool";
import { meQuery } from "@/api/queries";
import { FormError, formMessage } from "@/components/auth-page";
import { DayLog } from "@/components/day-log";
import { DayMedicineList } from "@/components/day-medicine";
import { DayObservations } from "@/components/day-observations";
import { DayPickup } from "@/components/day-pickup";
import { ConflictChoice, DraftBanner, GoneNote } from "@/components/draft-controls";
import { ClassHealthMarks, HealthMarks } from "@/components/health-marks";
import { PageHead } from "@/components/page-head";
import { type Edits, keyOf, LevelRadios } from "@/components/rating-sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { shiftDay, viDate } from "@/lib/attendance";
import { reach } from "@/lib/capabilities";
import {
  confirmDraft,
  type DraftEdit,
  dayDraftKey,
  readDraft,
  useDraftedEdits,
  useGoneStudents,
} from "@/lib/drafts";
import { FormFailure } from "@/lib/messages";
import { DAY_STATUSES, dayFailure, type Entry, markText, sameEntry } from "@/lib/preschool";
import { hhmm, schoolClock } from "@/lib/timetable";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/classes/$classId/days/$on")({ component: Screen });

function Screen() {
  const { classId, on } = Route.useParams();
  const day = useQuery(dayQuery(Number(classId), on));
  const sheet = day.data?.sheet;
  const { day: today } = schoolClock(useNow());
  const weekday = new Date(`${on}T00:00:00`).toLocaleDateString("vi-VN", { weekday: "long" });
  return (
    <section className="grid gap-6">
      <PageHead
        title="Ngày của lớp"
        lead={`${sheet ? `Lớp ${sheet.class_name} · ` : ""}${on === today ? "Hôm nay, " : ""}${weekday} ${viDate(on)}`}
        art="attendance"
      />
      {day.data?.preschool !== false && (
        <nav aria-label="Ngày" className="flex max-w-3xl justify-between gap-4">
          <Button asChild variant="secondary" className="max-sm:h-11">
            <Link to="/classes/$classId/days/$on" params={{ classId, on: shiftDay(on, -1) }}>
              Ngày trước
            </Link>
          </Button>
          {on < today && (
            <Button asChild variant="secondary" className="max-sm:h-11">
              <Link to="/classes/$classId/days/$on" params={{ classId, on: shiftDay(on, 1) }}>
                Ngày sau
              </Link>
            </Button>
          )}
        </nav>
      )}
      {day.isPending && <p className="italic text-ink-3">Đang tải danh sách lớp…</p>}
      {day.isError && !day.data && (
        <p role="alert" className="text-destructive">
          Không mở được bảng điểm danh. Kiểm tra mạng rồi tải lại trang; nếu vẫn lỗi, bạn có thể
          không có quyền xem lớp này.
        </p>
      )}
      {day.data?.preschool === false && (
        <p className="italic text-ink-3">Lớp này điểm danh theo từng tiết.</p>
      )}
      {day.data?.preschool && !sheet && (
        <p className="italic text-ink-3">Ngày này nằm ngoài năm học của lớp.</p>
      )}
      {sheet && <ClassDay key={`${classId}-${on}`} sheet={sheet} today={today} />}
    </section>
  );
}

/** The day of a Preschool class: its medicine above, then the attendance, the daily log and who
 * collects the children, for whoever may read them. */
function ClassDay({ sheet, today }: { sheet: DaySheet; today: string }) {
  const { school_class: classId, on } = sheet;
  const { data: me } = useSuspenseQuery(meQuery);
  const [tab, setTab] = useState("attendance");
  const [logOpened, setLogOpened] = useState(false);
  const readsHealth = !!reach(me, "child_health.view");
  const picksUp = !!reach(me, "pickup.record");
  const observes = !!reach(me, "observation.write");
  // The principal board too, whose log is only read: `can_take` and `can_write` are not theirs.
  const writesHealth =
    reach(me, "child_health.write") === "write" && on <= today && on >= shiftDay(today, -7);
  return (
    <ClassHealthMarks classId={classId} on={on} today={today}>
      {readsHealth && <DayMedicineList sheet={sheet} today={today} editable={writesHealth} />}
      {!reach(me, "day_log.write") ? (
        <Sheet sheet={sheet} today={today} />
      ) : (
        <Tabs
          value={tab}
          onValueChange={(to) => {
            setTab(to);
            if (to === "log") setLogOpened(true);
          }}
        >
          <TabsList variant="line" className="max-sm:h-11 max-sm:w-full">
            <TabsTrigger value="attendance">Điểm danh</TabsTrigger>
            <TabsTrigger value="log">Nhật ký</TabsTrigger>
            {picksUp && <TabsTrigger value="pickup">Đón trẻ</TabsTrigger>}
            {observes && <TabsTrigger value="observations">Quan sát</TabsTrigger>}
          </TabsList>
          {/* Both stay mounted, with what is typed. The log is read once it is opened: a read of
              health notes is an entry of the audit log. */}
          <TabsContent value="attendance" forceMount hidden={tab !== "attendance"} className="pt-4">
            <Sheet sheet={sheet} today={today} />
          </TabsContent>
          <TabsContent
            value="log"
            forceMount={logOpened || undefined}
            hidden={tab !== "log"}
            className="pt-4"
          >
            <DayLog classId={classId} on={on} today={today} notes={writesHealth} />
          </TabsContent>
          {/* Read each time it is opened: an old list is how a child goes with the wrong person. */}
          {picksUp && (
            <TabsContent value="pickup" className="pt-4">
              <DayPickup classId={classId} on={on} today={today} />
            </TabsContent>
          )}
          {observes && (
            <TabsContent value="observations" className="pt-4">
              <DayObservations sheet={sheet} today={today} />
            </TabsContent>
          )}
        </Tabs>
      )}
    </ClassHealthMarks>
  );
}

/** What is typed for a child, kept in a draft as text. `seen` is the `at` of the mark it was typed
 * against, as the server wrote it: another one since is another teacher's. */
type Typed = Entry & { seen: string | null };
const PART = "mark";
const typedIn = (edits: Edits, student: DayStudent) => {
  const edit = edits[keyOf(student.id, PART)];
  return edit && (JSON.parse(edit.text) as Typed);
};
const asEdit = (typed: Typed): DraftEdit => ({ text: JSON.stringify(typed), expected: null });

/** Where a child without a mark starts: at school, or away with an approved leave request. */
const startOf = (student: DayStudent): Entry => ({
  status: student.leave ? "absent_excused" : "present",
  arrived_at: null,
});

/** One day of the class. A child shows what is typed, else the server's mark, else where a day
 * starts; what is typed is kept until the server confirms it. */
function Sheet({ sheet, today }: { sheet: DaySheet; today: string }) {
  const { school_class: classId, on, students, can_take: editable } = sheet;
  const queryClient = useQueryClient();
  const { data: me } = useSuspenseQuery(meQuery);
  const { queryKey } = dayQuery(classId, on);
  const draftId = dayDraftKey(me.account.id, classId, on);
  const list = useRef<HTMLOListElement>(null);
  const [savedAt, setSavedAt] = useState<string>();

  /** Whether the server already says what is typed: a lost answer may have been saved. */
  const settled = (student: DayStudent, edits: Edits) => {
    const typed = typedIn(edits, student);
    return !!typed && !!student.mark && sameEntry(typed, student.mark);
  };
  const { edits, setEdits, pending, setPending } = useDraftedEdits({
    draftId,
    editable,
    openParts: () => {
      const stored = readDraft(draftId) ?? {};
      return new Set(students.filter((s) => !settled(s, stored)).map((s) => keyOf(s.id, PART)));
    },
    leaveMessage: (typed) =>
      `Còn ${Object.keys(typed).length} trẻ chưa lưu. Những gì đã nhập còn trong bản nháp trên máy này, nhưng chưa được lưu. Rời trang?`,
  });
  const [gone, setGone] = useGoneStudents({ students, edits, setEdits, editable });
  const drop = (done: DayStudent[]) =>
    setEdits((current) => {
      const next = { ...current };
      for (const student of done) delete next[keyOf(student.id, PART)];
      return next;
    });
  useEffect(() => {
    const done = students.filter((s) => settled(s, edits));
    if (done.length) drop(done);
  });

  const entryOf = (student: DayStudent): Entry =>
    typedIn(edits, student) ?? student.mark ?? startOf(student);
  const seenNow = (student: DayStudent) => student.mark?.at ?? null;
  const conflicts = students.filter((s) => {
    const typed = typedIn(edits, s);
    return typed && typed.seen !== seenNow(s) && !settled(s, edits);
  });
  const type = (student: DayStudent, entry: Entry, seen: string | null) =>
    setEdits((current) => ({
      ...current,
      [keyOf(student.id, PART)]: asEdit({ ...entry, seen }),
    }));
  /** A change keeps the mark it was first typed against: a refetch must not move it. */
  const change = (student: DayStudent, entry: Entry) => {
    const typed = typedIn(edits, student);
    type(student, entry, typed ? typed.seen : seenNow(student));
  };

  const readsEnded = () => {
    const day = queryClient.getQueryState(queryKey);
    return day && day.dataUpdateCount + day.errorUpdateCount;
  };
  const readsAtFailure = useRef<number>(undefined);
  const save = useMutation({
    mutationFn: async (_sent: Edits) => {
      const { data, response, error } = await api.PUT(
        "/api/preschool/classes/{id}/days/{on}/attendance/",
        {
          params: { path: { id: classId, on } },
          body: {
            marks: students.map((s) => {
              const { status, arrived_at } = entryOf(s);
              // What was typed goes against the mark it was typed over: the server has the last word.
              const typed = typedIn(edits, s);
              return {
                student: s.id,
                status,
                arrived_at,
                expected: typed ? typed.seen : seenNow(s),
              };
            }),
          },
        },
      );
      if (!data) throw dayFailure(response.status, error, students);
      return data;
    },
    onSuccess: async (saved, sent) => {
      await queryClient.cancelQueries({ queryKey }); // a read from before the save
      queryClient.setQueryData(queryKey, { preschool: true, sheet: saved });
      confirmDraft(draftId, sent); // also when the page was left meanwhile
      // Its rows are the children marked present.
      void queryClient.invalidateQueries({ queryKey: logQuery(classId, on).queryKey });
      void queryClient.invalidateQueries({ queryKey: dayMedicineQuery(classId, on).queryKey });
      setGone([]);
      setSavedAt(schoolClock(new Date()).time);
    },
    // Said at once, without waiting for the read.
    onError: () => {
      readsAtFailure.current = readsEnded();
      void queryClient.invalidateQueries({ queryKey });
    },
  });
  // A save whose answer was lost may be on the server: the form waits until the day is read again.
  // A read paused offline does not hold it, nor does a later one: the day is read every few minutes.
  const reading = useIsFetching({ queryKey, exact: true }) > 0;
  const unanswered = save.isError && readsAtFailure.current === readsEnded();
  const busy = save.isPending || (unanswered && reading);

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
  else if (conflicts.length) status = `${conflicts.length} trẻ cần xem lại.`;
  else if (unsaved) status = `Chưa lưu ${unsaved} trẻ.`;

  let readOnly = "Bạn chỉ xem được bảng điểm danh này.";
  if (on > today) readOnly = "Ngày này chưa đến nên chưa điểm danh được.";
  else if (on < shiftDay(today, -7)) readOnly = "Đã quá 7 ngày nên chỉ xem được.";

  if (students.length === 0)
    return <p className="italic text-ink-3">Lớp chưa có trẻ nào vào ngày này.</p>;
  if (!editable)
    return (
      <div className="grid max-w-3xl gap-4">
        <p className="italic text-ink-3">{readOnly}</p>
        <ol aria-label="Trẻ trong lớp" className="divide-y divide-border">
          {students.map((student) => (
            <li key={student.id} className="grid gap-x-4 py-3 sm:grid-cols-2">
              <div className="grid content-start gap-1">
                <Name student={student} />
                <HealthMarks child={student.id} name={student.name} />
              </div>
              <span className={cn(!student.mark && "italic text-ink-3")}>
                {markText(student.mark)}
              </span>
            </li>
          ))}
        </ol>
      </div>
    );
  return (
    <form
      noValidate
      className="grid max-w-3xl gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || pending) return;
        // "07:--" reads as no time: it is not saved as one.
        const half = [...(list.current?.querySelectorAll("input") ?? [])].find(
          (input) => input.validity.badInput,
        );
        if (half) half.focus();
        else if (conflicts.length) showFirstConflict();
        else save.mutate(edits);
      }}
    >
      {pending && (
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
          Còn {Object.keys(pending).length} trẻ chưa lưu từ lần trước
        </DraftBanner>
      )}
      <ol
        ref={list}
        tabIndex={-1}
        aria-label="Trẻ trong lớp"
        // What takes the focus is not left under the bar below or the header.
        className="divide-y divide-border outline-none [&_button]:scroll-my-40 [&_input]:scroll-my-40"
      >
        {students.map((student) => (
          <Row
            key={student.id}
            student={student}
            entry={entryOf(student)}
            conflict={conflicts.includes(student)}
            on={on}
            isToday={on === today}
            busy={busy}
            onChange={(entry) => change(student, entry)}
            onKeepMine={() => type(student, entryOf(student), seenNow(student))}
            onTakeTheirs={() => drop([student])}
          />
        ))}
      </ol>
      {/* In reach of the thumb, and a failure in sight, wherever the list is scrolled to. */}
      <div className="sticky bottom-0 z-[var(--z-raised)] -mx-2 grid gap-2 border-t-[1.5px] border-foreground bg-background px-2 py-3">
        {/* Without an answer, the day read again says whether it was saved. */}
        <FormError message={refused || unsaved > 0 ? formMessage(save.error) : undefined} />
        <GoneNote ref={null} names={gone} />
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
      </div>
    </form>
  );
}

function Name({ student }: { student: DayStudent }) {
  return (
    <span className="min-w-0 wrap-anywhere">
      <span className="font-semibold">{student.name}</span>
      {student.leave && <span className="ml-2 text-xs italic text-ink-3">Có đơn</span>}
    </span>
  );
}

function Row({
  student,
  entry,
  conflict,
  on,
  isToday,
  busy,
  onChange,
  onKeepMine,
  onTakeTheirs,
}: {
  student: DayStudent;
  entry: Entry;
  conflict: boolean;
  on: string;
  isToday: boolean;
  busy: boolean;
  onChange: (entry: Entry) => void;
  onKeepMine: () => void;
  onTakeTheirs: () => void;
}) {
  const { id, name } = student;
  const problemId = `day-problem-${id}`;
  // Today the field comes with the first tap, and stays while its time is typed anew.
  const [typing, setTyping] = useState(false);
  const timeBefore = useRef<string | null>(undefined); // what "absent" took off, for a slip
  const row = useRef<HTMLLIElement>(null);
  /** The buttons of a conflict go once used: the focus stays on the row. */
  const choose = (choice: () => void) => {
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
        <div className="grid min-w-0 gap-1">
          <div className="flex min-h-11 items-center justify-between gap-2 sm:min-h-9">
            <Name student={student} />
            {entry.status === "present" && (
              <span className="flex shrink-0 items-center gap-2">
                {(!isToday || typing || entry.arrived_at) && (
                  <Input
                    type="time"
                    aria-label={`Giờ đến, ${name}`}
                    className="w-28 tabular-nums max-sm:h-11"
                    value={hhmm(entry.arrived_at ?? "")}
                    onChange={(e) => {
                      setTyping(true);
                      onChange({ ...entry, arrived_at: e.target.value || null });
                    }}
                  />
                )}
                {isToday && (
                  // One button for both, so that the focus stays where it is.
                  <Button
                    type="button"
                    variant="quiet"
                    className="w-22 max-sm:h-11"
                    aria-label={`${entry.arrived_at ? "Bỏ giờ" : "Đến lúc này"}, ${name}`}
                    onClick={() => {
                      // Past midnight on a page left open, the time now is not of this day.
                      const now = schoolClock(new Date());
                      const late = !entry.arrived_at && now.day !== on;
                      setTyping(late);
                      onChange({
                        ...entry,
                        arrived_at: entry.arrived_at || late ? null : now.time,
                      });
                    }}
                  >
                    {entry.arrived_at ? "Bỏ giờ" : "Đến lúc này"}
                  </Button>
                )}
              </span>
            )}
          </div>
          <HealthMarks child={id} name={name} />
        </div>
        <div className="text-sm max-sm:[&_[role=radiogroup]]:w-full max-sm:[&_label]:flex-auto max-sm:[&_label]:py-3 max-sm:[&_label]:text-center">
          <LevelRadios
            label={`Điểm danh, ${name}`}
            name={`status-${id}`}
            options={DAY_STATUSES}
            value={entry.status}
            disabled={busy}
            onChange={(value) => {
              if (entry.status === "present") timeBefore.current = entry.arrived_at;
              const { current: before = student.mark?.arrived_at ?? null } = timeBefore;
              onChange({
                status: value as Entry["status"],
                arrived_at: value === "present" ? before : null,
              });
            }}
            {...(conflict ? { "aria-invalid": true as const, "aria-describedby": problemId } : {})}
          />
        </div>
        {conflict && (
          <div className="text-sm sm:col-span-2">
            <p id={problemId} className="text-destructive">
              Người khác đã lưu: {markText(student.mark)}.
            </p>
            <ConflictChoice
              name={name}
              takeLabel="Dùng điểm danh đang có"
              disabled={busy}
              onKeep={() => choose(onKeepMine)}
              onTake={() => choose(onTakeTheirs)}
            />
          </div>
        )}
      </fieldset>
    </li>
  );
}
