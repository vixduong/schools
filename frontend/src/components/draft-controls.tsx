import { Link } from "@tanstack/react-router";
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

/** The answer to saving a new `name` was lost: only the list, at `to`, says whether it is there. */
export function UnsureSaved({
  name,
  to,
  again = "viết tiếp",
  onMissing,
}: {
  name: string;
  to: "/lessons" | "/questions";
  again?: string; // what `onMissing` does
  onMissing: () => void;
}) {
  return (
    <section aria-label={`Chưa rõ ${name} đã lưu`} className="grid gap-1 text-sm">
      <p role="alert" className="text-destructive">
        Không rõ {name} đã lưu chưa vì mất kết nối với máy chủ. Xem danh sách trước khi lưu lại; nếu
        đã có thì mở từ danh sách để sửa tiếp.
      </p>
      <div className="flex flex-wrap items-center gap-x-4">
        <Link to={to} target="_blank" className="underline underline-offset-4">
          Xem danh sách ở thẻ mới
        </Link>
        <Button type="button" variant="quiet" onClick={onMissing}>
          Chưa có, {again}
        </Button>
      </div>
    </section>
  );
}

/** The students taken off the list with something typed for them (`useGoneStudents`), and `why`. */
export function GoneNote({
  names,
  ref,
  why = "Không còn trong lớp nên chưa lưu được",
}: {
  names: string[];
  ref: Ref<HTMLDivElement>;
  why?: string;
}) {
  if (names.length === 0) return null;
  return (
    <div ref={ref} tabIndex={-1}>
      <FormError
        message={`${why}: ${names.join(", ")}. Những gì đã nhập cho các học sinh đó đã bỏ.`}
      />
    </div>
  );
}
