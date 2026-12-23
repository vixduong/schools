import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type Pin = "open" | "waiting" | "locked" | "alert";

const PIN_COLOUR: Record<Pin, string> = {
  open: "var(--color-pin-open)",
  waiting: "var(--color-pin-waiting)",
  locked: "var(--color-pin-locked)",
  alert: "var(--color-pin-alert)",
};

// One drawn frame, turned four ways by what the card says, so 7A's and 7B's seldom match.
const TURNS = ["", "after:-scale-x-100", "after:-scale-y-100", "after:rotate-180"];

export function Ticket({
  pin,
  state,
  reference,
  children,
  className,
}: {
  pin: Pin;
  state: string;
  reference?: string;
  children?: ReactNode;
  className?: string;
}) {
  const turn = [...state, ...(reference ?? "")].reduce((n, c) => n + c.charCodeAt(0), 0) % 4;
  return (
    <article
      className={cn(
        "relative isolate mr-1.5 mb-1.5 grid gap-1 px-4 pt-5 pb-4 [&_[data-slot=button].underline]:-ml-1",
        "before:absolute before:inset-0 before:-z-10 before:translate-x-1.5 before:translate-y-2 before:rounded-[var(--radius-hand)] before:bg-[var(--shade)] before:content-['']",
        "after:sketch after:absolute after:inset-0 after:-z-10 after:bg-card after:content-['']",
        TURNS[turn],
        className,
      )}
    >
      <span
        aria-hidden="true"
        className="absolute -top-[7px] left-1/2 size-3.5 -translate-x-1/2 rotate-12 rounded-[46%_54%_58%_42%/56%_44%_54%_46%] border border-foreground shadow-[inset_-2px_-3px_0_color-mix(in_oklab,var(--color-ink)_25%,transparent)]"
        style={{ background: PIN_COLOUR[pin] }}
      />
      {reference && <p className="text-xs text-ink-3">{reference}</p>}
      <p className="font-serif text-xl leading-tight font-bold">{state}</p>
      {children}
    </article>
  );
}
