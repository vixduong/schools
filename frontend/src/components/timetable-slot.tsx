import { Plus } from "lucide-react";
import { useId, useState } from "react";
import type { components } from "@/api/schema";
import { Field } from "@/components/auth-page";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { viDate } from "@/lib/attendance";
import { cn } from "@/lib/utils";

export type Subject = components["schemas"]["Subject"];
export type Room = components["schemas"]["Room"];
export type Person = components["schemas"]["Membership"];

/** One period of the draft week: ids as the form fields hold them ("" for none). */
export type Cell = { subject: string; teacher: string; room: string };

/** The chalk a subject is written in; six sticks, so far subjects may share one. */
export const chalkOf = (subject: number) => `var(--chalk-${subject % 6})`;

/** What a filled period says: subject, teacher, room. */
function Lesson({
  cell,
  names,
  changed,
}: {
  cell: Cell;
  names: { subject: string; teacher: string; room: string };
  changed: boolean;
}) {
  return (
    <>
      <span className="block font-semibold" style={{ color: chalkOf(Number(cell.subject)) }}>
        {names.subject}
      </span>
      <span className={cn("block text-xs", cell.teacher ? "text-ink-3" : "text-destructive")}>
        {names.teacher || "Chưa chọn giáo viên"}
      </span>
      {names.room && <span className="block text-xs text-ink-3">{names.room}</span>}
      {changed && <span className="block text-xs italic">đã đổi</span>}
    </>
  );
}

/** One period of the week. It reads as text; who may edit opens its form by pressing it. */
export function TimetableSlot({
  label,
  hours,
  cell,
  names,
  changed,
  refused,
  subjects,
  teachersOf,
  from,
  rooms,
  counts,
  canEdit,
  onPick,
  onChange,
}: {
  label: string;
  hours: string;
  cell?: Cell;
  names: { subject: string; teacher: string; room: string };
  changed: boolean;
  refused: boolean;
  subjects: Subject[];
  teachersOf: (subject: string) => Person[];
  /** The day the week applies from, which `teachersOf` answers for. */
  from: string;
  rooms: Room[];
  /** Periods a week per subject in the draft. */
  counts: Map<string, number>;
  canEdit: boolean;
  onPick: (subject: string) => void;
  /** The new state of the period; undefined clears it. */
  onChange: (cell: Cell | undefined) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const lesson = cell && <Lesson cell={cell} names={names} changed={changed} />;
  if (!canEdit) return <div className="p-2 empty:hidden">{lesson}</div>;

  const active = subjects.filter((s) => s.is_active || String(s.id) === cell?.subject);
  const offered = active.filter(
    (s) => String(s.id) === cell?.subject || teachersOf(String(s.id)).length > 0,
  );
  const untaught = active.filter((s) => !offered.includes(s));
  const teachers = cell ? teachersOf(cell.subject) : [];
  const said = [
    ...(cell ? [names.subject, names.teacher || "chưa chọn giáo viên", names.room] : ["trống"]),
    changed && "đã đổi",
    refused && "cần sửa",
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={`${label}: ${said}`}
        aria-invalid={refused || undefined}
        className={cn(
          "flex h-full min-h-16 scroll-mb-56 w-full cursor-pointer flex-col items-start rounded-[var(--radius-hand)] border-[1.5px] border-transparent p-2 text-left hover:bg-[var(--color-select)] data-[state=open]:border-primary data-[state=open]:bg-[var(--color-select)]",
          "aria-invalid:border-destructive aria-invalid:bg-[var(--color-error-wash)]",
          !cell && "items-center justify-center text-ink-3",
        )}
      >
        {lesson ??
          (changed ? <span className="text-xs italic">đã bỏ tiết</span> : <Plus size={16} />)}
      </PopoverTrigger>
      <PopoverContent
        aria-label={label}
        collisionPadding={16}
        onOpenAutoFocus={(event) => {
          // The first radio would take the focus; the chosen subject should.
          const chosen = (event.currentTarget as HTMLElement).querySelector<HTMLElement>(
            ":checked",
          );
          if (!chosen) return;
          event.preventDefault();
          chosen.focus();
        }}
        className="grid max-h-(--radix-popover-content-available-height) w-[min(22rem,calc(100vw-2rem))] gap-4 overflow-y-auto"
      >
        <p className="flex flex-wrap items-baseline gap-x-3">
          <span className="font-serif text-2xl font-bold">{label}</span>
          <span className="text-sm tabular-nums text-ink-3">{hours}</span>
        </p>
        <fieldset>
          <legend className="mb-2 text-sm font-semibold">Môn</legend>
          <div className="grid grid-cols-2 gap-1.5">
            {offered.map((s) => {
              const value = String(s.id);
              const checked = cell?.subject === value;
              const count = counts.get(value) ?? 0;
              return (
                <label
                  key={s.id}
                  className={cn(
                    "relative flex cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-hand)] border-[1.5px] border-input px-2.5 py-1.5 text-sm leading-tight has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-popover",
                    checked
                      ? "border-primary bg-primary text-primary-foreground"
                      : "hover:bg-secondary",
                  )}
                >
                  <input
                    type="radio"
                    className="sr-only"
                    name={`${id}-subject`}
                    value={value}
                    checked={checked}
                    onChange={() => onPick(value)}
                  />
                  <span>{s.name}</span>
                  {count > 0 && (
                    <span className="text-xs whitespace-nowrap tabular-nums">{count} tiết</span>
                  )}
                </label>
              );
            })}
          </div>
          {untaught.length > 0 && (
            <p className="mt-2 text-xs text-ink-3">
              Chưa có giáo viên ở lớp này từ {viDate(from)}:{" "}
              {untaught.map((s) => s.name).join(", ")}.
            </p>
          )}
        </fieldset>
        {cell && (
          <>
            <Field id={`${id}-teacher`} label="Giáo viên">
              <NativeSelect
                id={`${id}-teacher`}
                value={cell.teacher}
                onChange={(e) => onChange({ ...cell, teacher: e.target.value })}
              >
                <option value="">Chọn giáo viên</option>
                {teachers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.display_name}
                  </option>
                ))}
                {cell.teacher && !teachers.some((p) => String(p.id) === cell.teacher) && (
                  <option value={cell.teacher}>{names.teacher}</option>
                )}
              </NativeSelect>
            </Field>
            <Field id={`${id}-room`} label="Phòng">
              <NativeSelect
                id={`${id}-room`}
                value={cell.room}
                onChange={(e) => onChange({ ...cell, room: e.target.value })}
              >
                <option value="">Không ghi phòng</option>
                {rooms
                  .filter((r) => r.is_active || String(r.id) === cell.room)
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
              </NativeSelect>
            </Field>
            <Button
              variant="quiet"
              className="justify-self-start"
              onClick={() => {
                setOpen(false);
                onChange(undefined);
              }}
            >
              Bỏ tiết này
            </Button>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
