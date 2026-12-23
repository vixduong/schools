import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Fragment, useEffect, useRef, useState } from "react";
import { api } from "@/api/client";
import type { components } from "@/api/schema";
import { type BellPeriod, classTimetableQuery, type TimetableEntry } from "@/api/timetable";
import {
  Field,
  FormError,
  fieldError,
  formMessage,
  invalidProps,
  useFocusRefused,
} from "@/components/auth-page";
import {
  type Cell,
  chalkOf,
  type Person,
  type Room,
  type Subject,
  TimetableSlot,
} from "@/components/timetable-slot";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { viDate } from "@/lib/attendance";
import { FormFailure, refusal } from "@/lib/messages";
import { hhmm, inSchoolOrder, periodName, SESSIONS, WEEKDAYS } from "@/lib/timetable";
import { cn } from "@/lib/utils";

type Assignment = components["schemas"]["RoleAssignmentSetup"];
type Week = Record<string, Cell>;
const BREAK_MINUTES = 15; // a gap this long between two periods is the recess
const keyOf = (weekday: number, bellPeriod: number) => `${weekday}-${bellPeriod}`;

const GENERIC = "Không lưu được thời khóa biểu. Kiểm tra mạng rồi thử lại.";
const FROM_DATE: Record<string, string> = {
  not_after_today: "Ngày áp dụng phải sau hôm nay.",
  outside_school_year: "Ngày áp dụng phải nằm trong năm học của lớp.",
};
const CLASH_WHAT: Record<string, string> = {
  timetableentry_class_clash: "Lớp",
  timetableentry_teacher_clash: "Giáo viên",
  timetableentry_room_clash: "Phòng",
};

type Clash = {
  weekday: number;
  bell_period: number;
  class: number;
  subject: number;
  teacher: number;
  room: number | null;
};

/** The 400 of a replace in Vietnamese: a clash names the other entry; other refusals read plain. */
function replaceFailure(
  status: number,
  body: unknown,
  name: (kind: "class" | "subject" | "teacher" | "room" | "slot", id: number) => string,
) {
  const error = body as { constraint?: string[]; clash?: Clash; valid_from?: string[] } | undefined;
  const constraint = error?.constraint?.[0];
  if (status === 400 && constraint && constraint in CLASH_WHAT) {
    const c = error?.clash;
    const slot = c ? `${WEEKDAYS[c.weekday - 1]?.label ?? ""}, ${name("slot", c.bell_period)}` : "";
    return new FormFailure(
      c
        ? `${CLASH_WHAT[constraint]} đã có tiết vào ${slot}: lớp ${name("class", c.class)}, môn ${name("subject", c.subject)}, ${name("teacher", c.teacher)}${c.room ? `, phòng ${name("room", c.room)}` : ""}.`
        : `${CLASH_WHAT[constraint]} bị trùng tiết trong tuần này.`,
      {},
    );
  }
  if (status === 400 && constraint === "timetableentry_teacher_teaches")
    return new FormFailure("Giáo viên chưa được phân công dạy môn này ở lớp này.", {});
  const code = error?.valid_from?.[0];
  if (status === 400 && code && FROM_DATE[code])
    return new FormFailure(undefined, { valid_from: FROM_DATE[code] });
  return refusal(status, body, GENERIC);
}

/** The earliest day a replacement can start: a new week never rewrites today's periods. */
function tomorrow() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const sameCell = (a?: Cell, b?: Cell) =>
  a?.subject === b?.subject && a?.teacher === b?.teacher && a?.room === b?.room;

/** The week of one class on the blackboard: bell periods as rows, Thứ 2 to Thứ 7 as columns (one
 * day at a time on a phone). It reads as text; pressing a period opens its subject, a teacher who
 * teaches it in this class, and a room. `entries` are the last planned week (today's for who only reads); a saved one is applied
 * from "Áp dụng từ ngày". `onUnsaved` hears how many periods differ from the last saved week. */
export function TimetableGrid({
  schoolClass,
  className,
  yearStartsOn,
  periods,
  entries,
  subjects,
  rooms,
  assignments,
  people,
  classNames,
  canEdit,
  onUnsaved,
}: {
  schoolClass: number;
  className: string;
  yearStartsOn: string;
  periods: BellPeriod[];
  entries: TimetableEntry[];
  subjects: Subject[];
  rooms: Room[];
  assignments: Assignment[];
  people: Person[];
  classNames: Map<number, string>;
  canEdit: boolean;
  onUnsaved: (periods: number) => void;
}) {
  const queryClient = useQueryClient();
  const form = useRef<HTMLFormElement>(null);
  const [saved, setSaved] = useState<Week>(() =>
    Object.fromEntries(
      entries.map((e) => [
        keyOf(e.weekday, e.bell_period),
        {
          subject: String(e.subject),
          teacher: String(e.teacher),
          room: e.room ? String(e.room) : "",
        },
      ]),
    ),
  );
  const [draft, setDraft] = useState(saved);
  const [refused, setRefused] = useState<string[]>([]);
  const startsOn = entries
    .map((e) => e.valid_from)
    .sort()
    .at(-1); // the week on the board
  const [picked, setFrom] = useState(
    () => [tomorrow(), yearStartsOn, startsOn ?? ""].sort().at(-1) ?? "",
  );
  const from = picked || tomorrow(); // a cleared date field
  const today = new Date().getDay() || 7;
  const [day, setDay] = useState(today === 7 ? 1 : today); // the one a phone shows

  const changed = new Set(
    Object.keys({ ...saved, ...draft }).filter((key) => !sameCell(saved[key], draft[key])),
  );
  useEffect(() => {
    onUnsaved(changed.size);
    return () => onUnsaved(0);
  }, [onUnsaved, changed.size]);
  const ordered = inSchoolOrder(periods);
  const counts = new Map<string, number>();
  for (const { subject } of Object.values(draft))
    counts.set(subject, (counts.get(subject) ?? 0) + 1);

  const personName = (id: number) => people.find((p) => p.id === id)?.display_name ?? `#${id}`;
  const names = (kind: "class" | "subject" | "teacher" | "room" | "slot", id: number) => {
    switch (kind) {
      case "class":
        return classNames.get(id) ?? `#${id}`;
      case "subject":
        return subjects.find((s) => s.id === id)?.name ?? `#${id}`;
      case "teacher":
        return personName(id);
      case "room":
        return rooms.find((r) => r.id === id)?.name ?? `#${id}`;
      case "slot": {
        const period = periods.find((p) => p.id === id);
        return period ? periodName(period) : `#${id}`;
      }
    }
  };

  /** Active members who hold a subject-teacher role for this subject in this class on the day
   * the grid applies from. */
  const teachersOf = (subject: string) => {
    const ids = new Set(
      assignments
        .filter(
          (a) =>
            a.role === "subject_teacher" &&
            a.status === "active" &&
            a.school_class === schoolClass &&
            String(a.subject) === subject &&
            a.valid_from <= from &&
            (!a.valid_to || a.valid_to >= from),
        )
        .map((a) => a.membership),
    );
    return people.filter((p) => p.status === "active" && ids.has(p.id));
  };

  /** Mark the periods a save was refused for. The first on the board takes the focus, so a phone
   * must show its day. */
  function refuse(keys: string[]) {
    setRefused(keys);
    const first = ordered
      .flatMap((p) => WEEKDAYS.map((d) => ({ day: d.number, key: keyOf(d.number, p.id) })))
      .find(({ key }) => keys.includes(key));
    if (first) setDay(first.day);
  }

  const save = useMutation({
    mutationFn: async ({ validFrom, week }: { validFrom: string; week: Week }) => {
      const slots = Object.entries(week);
      const unassigned = slots.filter(([, cell]) => !cell.teacher).map(([key]) => key);
      refuse(unassigned);
      if (unassigned.length)
        throw new FormFailure("Chọn giáo viên cho các tiết được đánh dấu rồi lưu lại.", {});
      const { response, error } = await api.POST("/api/setup/classes/{id}/timetable/", {
        params: { path: { id: schoolClass } },
        body: {
          valid_from: validFrom,
          entries: slots.map(([key, cell]) => {
            const [weekday = 0, bellPeriod = 0] = key.split("-").map(Number);
            return {
              weekday,
              bell_period: bellPeriod,
              subject: Number(cell.subject),
              teacher: Number(cell.teacher),
              room: cell.room ? Number(cell.room) : null,
            };
          }),
        },
      });
      if (!response.ok) {
        const { clash, constraint } = (error ?? {}) as { clash?: Clash; constraint?: string[] };
        if (clash) refuse([keyOf(clash.weekday, clash.bell_period)]);
        else if (constraint?.[0] === "timetableentry_teacher_teaches")
          refuse(
            slots
              .filter(([, c]) => !teachersOf(c.subject).some((p) => String(p.id) === c.teacher))
              .map(([key]) => key),
          );
        throw replaceFailure(response.status, error, names);
      }
    },
    onSuccess: (_, { week }) => {
      setSaved(week);
      return queryClient.invalidateQueries({ queryKey: classTimetableQuery(schoolClass).queryKey });
    },
  });
  useFocusRefused(form, save.error);

  function change(key: string, cell: Cell | undefined) {
    setRefused((keys) => keys.filter((k) => k !== key));
    setDraft((week) => {
      const next = { ...week };
      if (cell) next[key] = cell;
      else delete next[key];
      return next;
    });
  }

  /** A subject put in a period brings its teacher when there is only one, and an empty period
   * takes the room the class sits in most. */
  function pick(key: string, subject: string) {
    const [teacher, another] = teachersOf(subject);
    const sits = (id: number) =>
      Object.values(draft).filter((cell) => cell.room === String(id)).length;
    const usual = rooms
      .filter((r) => r.is_active && sits(r.id) > 0)
      .sort((a, b) => sits(b.id) - sits(a.id))[0];
    change(key, {
      subject,
      teacher: teacher && !another ? String(teacher.id) : "",
      room: draft[key]?.room ?? (usual ? String(usual.id) : ""),
    });
  }

  if (periods.length === 0)
    return (
      <p className="italic text-ink-3">
        Chưa có tiết nào để xếp.{canEdit ? " Thêm các tiết ở phần Giờ học bên dưới." : ""}
      </p>
    );

  const total = Object.keys(draft).length;
  return (
    <form
      ref={form}
      aria-label={`Thời khóa biểu lớp ${className}`}
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate({ validFrom: from, week: draft });
      }}
    >
      <div className="board sketch">
        <div
          data-mode="dark"
          className="grid gap-3 bg-background px-3 py-4 text-foreground sm:px-5 sm:py-5"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-x-6">
            <h2 id="week" className="font-serif text-3xl font-bold">
              Lớp {className}
            </h2>
            <p className="text-sm tabular-nums text-ink-3">
              {total ? `${total} tiết một tuần` : "Chưa xếp tiết nào"}
              {startsOn && `, áp dụng từ ${viDate(startsOn)}`}
            </p>
          </div>
          <fieldset className="grid grid-cols-6 gap-1 md:hidden">
            <legend className="sr-only">Ngày</legend>
            {WEEKDAYS.map((d) => (
              <button
                key={d.number}
                type="button"
                aria-label={d.label}
                aria-pressed={d.number === day}
                className="h-11 rounded-[var(--radius-hand)] border-[1.5px] border-input text-sm font-semibold aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground"
                onClick={() => setDay(d.number)}
              >
                T{d.number + 1}
              </button>
            ))}
          </fieldset>
          <table aria-labelledby="week" className="h-px w-full table-fixed border-collapse text-sm">
            <thead>
              <tr className="text-left">
                <th scope="col" className="w-24 p-2 font-semibold">
                  Tiết
                </th>
                {WEEKDAYS.map((d) => (
                  <th
                    key={d.number}
                    scope="col"
                    aria-current={d.number === today ? "date" : undefined}
                    className={cn("px-3.5 py-2 font-semibold", d.number !== day && "max-md:hidden")}
                  >
                    <span className={cn(d.number === today && "pen-under pb-1.5 text-primary")}>
                      {d.label}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            {SESSIONS.map((session) => {
              const rows = ordered.filter((p) => p.session === session.value);
              if (!rows.length) return null;
              return (
                <tbody key={session.value}>
                  <tr>
                    <th
                      scope="rowgroup"
                      colSpan={2}
                      className="px-2 pt-4 pb-1 text-left font-serif text-xl font-bold"
                    >
                      Buổi {session.label.toLowerCase()}
                    </th>
                  </tr>
                  {rows.map((period, i) => {
                    const before = rows[i - 1];
                    const gap = before ? minutes(period.starts_at) - minutes(before.ends_at) : 0;
                    const hours = `${hhmm(period.starts_at)}–${hhmm(period.ends_at)}`;
                    return (
                      <Fragment key={period.id}>
                        {gap >= BREAK_MINUTES && (
                          <tr aria-hidden="true" className="border-t border-border">
                            <td colSpan={2} className="px-2 py-1 text-xs text-ink-3 italic">
                              Ra chơi {gap} phút
                            </td>
                          </tr>
                        )}
                        <tr className="border-t border-border align-top">
                          <th scope="row" className="px-2 py-3 text-left font-normal">
                            <span className="font-semibold">Tiết {period.number}</span>
                            <span className="block text-xs whitespace-nowrap tabular-nums text-ink-3">
                              {hours}
                            </span>
                          </th>
                          {WEEKDAYS.map((d) => {
                            const key = keyOf(d.number, period.id);
                            const cell = draft[key];
                            return (
                              <td
                                key={d.number}
                                className={cn("h-full p-1", d.number !== day && "max-md:hidden")}
                              >
                                <TimetableSlot
                                  label={`${d.label}, ${periodName(period)}`}
                                  hours={hours}
                                  cell={cell}
                                  names={{
                                    subject: cell ? names("subject", Number(cell.subject)) : "",
                                    teacher: cell?.teacher ? personName(Number(cell.teacher)) : "",
                                    room: cell?.room ? names("room", Number(cell.room)) : "",
                                  }}
                                  changed={changed.has(key)}
                                  refused={refused.includes(key)}
                                  subjects={subjects}
                                  teachersOf={teachersOf}
                                  from={from}
                                  rooms={rooms}
                                  counts={counts}
                                  canEdit={canEdit}
                                  onPick={(subject) => pick(key, subject)}
                                  onChange={(next) => change(key, next)}
                                />
                              </td>
                            );
                          })}
                        </tr>
                      </Fragment>
                    );
                  })}
                </tbody>
              );
            })}
          </table>
          {total > 0 && (
            <ul
              aria-label="Số tiết mỗi môn trong tuần"
              className="flex flex-wrap gap-x-5 gap-y-1 border-t border-border pt-3 text-sm"
            >
              {subjects
                .filter((s) => counts.has(String(s.id)))
                .map((s) => (
                  <li key={s.id} className="flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className="h-1.5 w-5 rounded-full"
                      style={{ background: chalkOf(s.id) }}
                    />
                    {s.name}
                    <span className="tabular-nums text-ink-3">{counts.get(String(s.id))} tiết</span>
                  </li>
                ))}
            </ul>
          )}
        </div>
      </div>
      {canEdit && (
        <div
          className={cn(
            "grid gap-3 py-3",
            (changed.size > 0 || save.error) &&
              "sticky bottom-0 z-[var(--z-raised)] -mx-2 border-t-[1.5px] px-2 border-foreground bg-background",
          )}
        >
          <FormError message={formMessage(save.error)} />
          <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
            <Field
              id="valid_from"
              label="Áp dụng từ ngày"
              error={fieldError(save.error, "valid_from")}
            >
              <Input
                id="valid_from"
                name="valid_from"
                type="date"
                lang="vi"
                required
                min={tomorrow()}
                value={picked}
                onChange={(e) => setFrom(e.target.value)}
                {...invalidProps(save.error, "valid_from")}
              />
            </Field>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? "Đang lưu…" : "Lưu"}
            </Button>
            <p role="status" className="py-1.5 text-sm text-ink-3">
              {changed.size > 0
                ? `${changed.size} tiết đã đổi, chưa lưu.`
                : save.isSuccess
                  ? `Đã lưu thời khóa biểu, áp dụng từ ${viDate(save.variables.validFrom)}.`
                  : "Chưa có thay đổi."}
            </p>
          </div>
        </div>
      )}
    </form>
  );
}
