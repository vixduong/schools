import { useQuery } from "@tanstack/react-query";
import { type ReactNode, type RefObject, useEffect, useRef } from "react";
import { schoolQuery } from "@/api/queries";
import { SchoolScene } from "@/components/school-scene";
import { FormFailure, NETWORK } from "@/lib/messages";

export function AuthPage({ lead, children }: { lead: string; children: ReactNode }) {
  const school = useQuery(schoolQuery);
  return (
    <main className="relative flex min-h-dvh flex-col lg:flex-row lg:items-center">
      <div className="auth-card sketch relative z-10 -mt-7 mb-10 grid w-[calc(100%-2rem)] max-w-[26rem] gap-4 self-center bg-card py-7 pr-6 pl-12 lg:my-10 lg:ml-[clamp(2rem,6vw,7rem)] lg:self-auto [&_[data-slot=button]]:h-11 [&_[data-slot=input]]:h-11">
        <p className="text-sm text-secondary-foreground">{window.location.host}</p>
        <h1 className="font-serif text-4xl leading-tight font-bold [overflow-wrap:break-word]">
          {school.data?.name ?? (school.isError ? "Không tìm thấy trường" : " ")}
        </h1>
        <p className="text-ink-3">{lead}</p>
        {children}
        <p className="text-sm text-ink-3">
          Sai trường? Mỗi trường có địa chỉ riêng. Kiểm tra lại địa chỉ trên thanh trình duyệt.
        </p>
      </div>
      {/* After the form in the document, so the form is first in tab order. */}
      <SchoolScene className="relative order-first h-[max(11rem,38svh)] w-full lg:fixed lg:inset-0 lg:h-auto" />
    </main>
  );
}

export function Field({
  id,
  label,
  error,
  children,
}: {
  id: string;
  label: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-2">
      <label htmlFor={id} className="text-sm font-semibold">
        {label}
      </label>
      {children}
      {error && (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

export function FormError({ message }: { message?: string }) {
  if (!message) return null;
  return (
    <p
      role="alert"
      className="rounded-md bg-[var(--color-error-wash)] px-3 py-2 text-sm text-destructive"
    >
      {message}
    </p>
  );
}

/** The form-level message of a failed submit: the API's refusal, or a server problem. */
export function formMessage(error: Error | null): string | undefined {
  if (!error) return undefined;
  return error instanceof FormFailure ? error.form : NETWORK;
}

/** Props marking `name` invalid and pointing at its message, when the API refused it. */
export function invalidProps(error: Error | null, name: string) {
  return error instanceof FormFailure && error.fields[name]
    ? { "aria-invalid": true as const, "aria-describedby": `${name}-error` }
    : {};
}

/** The first field marked as refused; of a group of radios, which takes no focus itself, a radio. */
function refusedField(form: HTMLElement | null) {
  const field = form?.querySelector<HTMLElement>('[aria-invalid="true"]');
  return field?.matches('[role="radiogroup"]') ? field.querySelector("input") : field;
}

/** After a refused submit, focus the first field the API refused (its message is read with it).
 * One who has gone on to another field, or typed on, keeps the focus: half of what is typed would
 * land in the refused field. */
export function useFocusRefused(form: RefObject<HTMLElement | null>, error: Error | null) {
  const submittedIn = useRef<Element | null>(null); // the field of an Enter, until typed in again
  const refused = useRef<Error | null>(null);
  const owed = useRef(false); // the field of the refusal is still to have the focus
  const goneOn = useRef(false); // to another field since the refusal
  useEffect(() => {
    const onField = ({ target }: Event) => {
      if (
        (target as Element).matches("input, select, textarea") &&
        target !== refusedField(form.current)
      )
        goneOn.current = true;
    };
    const onSubmit = () => {
      submittedIn.current = document.activeElement;
    };
    const onInput = () => {
      submittedIn.current = null;
    };
    document.addEventListener("submit", onSubmit, true);
    document.addEventListener("input", onInput, true);
    document.addEventListener("focusin", onField);
    return () => {
      document.removeEventListener("submit", onSubmit, true);
      document.removeEventListener("input", onInput, true);
      document.removeEventListener("focusin", onField);
    };
  }, [form]);
  useEffect(() => {
    if (error !== refused.current) {
      refused.current = error;
      owed.current = !!error;
      goneOn.current = false;
    }
    const field = refusedField(form.current);
    // Held while a list is read again: a disabled field takes no focus, and loses the one it has.
    if (error && field?.matches(":disabled")) owed.current = true;
    else if (owed.current) {
      owed.current = false;
      const at = document.activeElement;
      // A button that is disabled while it saves leaves the focus on the page or the dialog.
      const free =
        !at ||
        at === submittedIn.current ||
        at.contains(form.current) ||
        at.matches('[type="submit"]');
      if (!free) goneOn.current = true;
      if (!goneOn.current) field?.focus();
    }
  });
}

export function fieldError(error: Error | null, name: string): string | undefined {
  return error instanceof FormFailure ? error.fields[name] : undefined;
}
