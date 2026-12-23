import type { ReactNode, Ref } from "react";
import { FormError } from "@/components/auth-page";
import { Button } from "@/components/ui/button";

/** An offered draft: what was typed last time and not saved. */
export function DraftBanner({
  label,
  disabled,
  onRestore,
  onDrop,
  children,
}: {
  label: string;
  disabled: boolean; // not while saving: a success clears the edits, which would take these with it
  onRestore: () => void;
  onDrop: () => void;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={label}
      className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm italic text-ink-3"
    >
      <span>{children}</span>
      <Button type="button" variant="quiet" disabled={disabled} onClick={onRestore}>
        Khôi phục
      </Button>
      <Button type="button" variant="quiet" disabled={disabled} onClick={onDrop}>
        Bỏ
      </Button>
    </section>
  );
}

/** Someone else saved meanwhile: keep what is typed over it, or take theirs. */
export function ConflictChoice({
  name,
  takeLabel,
  disabled,
  onKeep,
  onTake,
}: {
  name: string;
  takeLabel: string;
  disabled: boolean;
  onKeep: () => void;
  onTake: () => void;
}) {
  return (
    <div className="flex flex-wrap gap-x-4">
      <Button
        type="button"
        variant="quiet"
        disabled={disabled}
        aria-label={`Giữ của tôi, ${name}`}
        onClick={onKeep}
      >
        Giữ của tôi
      </Button>
      <Button
        type="button"
        variant="quiet"
        disabled={disabled}
        aria-label={`${takeLabel}, ${name}`}
        onClick={onTake}
      >
        {takeLabel}
      </Button>
    </div>
  );
}

/** The students taken off the list with something typed for them (`useGoneStudents`). */
export function GoneNote({ names, ref }: { names: string[]; ref: Ref<HTMLDivElement> }) {
  if (names.length === 0) return null;
  return (
    <div ref={ref} tabIndex={-1}>
      <FormError
        message={`Không còn trong lớp nên chưa lưu được: ${names.join(", ")}. Những gì đã nhập cho các học sinh đó đã bỏ.`}
      />
    </div>
  );
}
