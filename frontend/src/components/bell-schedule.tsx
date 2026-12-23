import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { useRef, useState } from "react";
import { api } from "@/api/client";
import { type BellPeriod, bellPeriodsQuery } from "@/api/timetable";
import {
  Field,
  FormError,
  fieldError,
  formMessage,
  invalidProps,
  useFocusRefused,
} from "@/components/auth-page";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { FormFailure, refusal } from "@/lib/messages";
import { hhmm, inSchoolOrder, periodName, SESSIONS } from "@/lib/timetable";
import { cn } from "@/lib/utils";

const GENERIC = "Không lưu được giờ học. Kiểm tra giờ bắt đầu và giờ kết thúc rồi thử lại.";

/** The 400 of a bell period in Vietnamese: a clash of numbers or times out of order. */
function bellFailure(status: number, body: unknown) {
  const constraint = (body as { constraint?: string[] } | undefined)?.constraint?.[0];
  if (constraint === "bellperiod_ends_after_start")
    return new FormFailure(undefined, { ends_at: "Giờ kết thúc phải sau giờ bắt đầu." });
  if (constraint === "bellperiod_no_overlap")
    return new FormFailure(
      "Giờ học trùng với tiết khác: tiết sau bắt đầu khi tiết trước đã kết thúc.",
      {},
    );
  if (status === 400 && (body as { non_field_errors?: unknown } | undefined)?.non_field_errors)
    return new FormFailure("Tiết này đã có rồi.", {});
  return refusal(status, body, GENERIC);
}

type Fields = { starts_at: string; ends_at: string };

function TimesForm({
  id,
  period,
  schoolYear,
  canEdit,
  labelled = true,
}: {
  id: string;
  period?: BellPeriod;
  schoolYear: number;
  canEdit: boolean;
  /** Whether the field labels show; under the first row they are read out only. */
  labelled?: boolean;
}) {
  const queryClient = useQueryClient();
  const form = useRef<HTMLFormElement>(null);
  const save = useMutation({
    mutationFn: async (body: Fields & { session: BellPeriod["session"]; number: number }) => {
      const { response, error } = period
        ? await api.PATCH("/api/setup/bell-periods/{id}/", {
            params: { path: { id: period.id } },
            body: { starts_at: body.starts_at, ends_at: body.ends_at },
          })
        : await api.POST("/api/setup/bell-periods/", {
            // `id` is read-only: the schema keeps it in the request type, the server ignores it.
            body: { school_year: schoolYear, ...body } as BellPeriod,
          });
      if (!response.ok) throw bellFailure(response.status, error);
    },
    onSuccess: () => {
      form.current?.reset();
      return queryClient.invalidateQueries({ queryKey: bellPeriodsQuery(schoolYear).queryKey });
    },
  });
  useFocusRefused(form, save.error);

  return (
    <form
      ref={form}
      aria-label={period ? periodName(period) : "Thêm tiết"}
      className={cn(
        "grid items-end gap-2 sm:grid-cols-[10rem_1fr_1fr_7rem]",
        !labelled && "sm:[&_label]:sr-only",
      )}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        save.mutate({
          starts_at: String(data.get("starts_at")),
          ends_at: String(data.get("ends_at")),
          session: String(data.get("session")) === "afternoon" ? "afternoon" : "morning",
          number: Number(data.get("number") ?? 1),
        });
      }}
    >
      {period ? (
        <span className="font-semibold sm:py-1.5">{periodName(period)}</span>
      ) : (
        <div className="flex gap-2">
          <NativeSelect name="session" aria-label="Buổi">
            {SESSIONS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect name="number" aria-label="Tiết số">
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </NativeSelect>
        </div>
      )}
      <Field id={`${id}-starts_at`} label="Bắt đầu" error={fieldError(save.error, "starts_at")}>
        <Input
          id={`${id}-starts_at`}
          name="starts_at"
          type="time"
          required
          disabled={!canEdit}
          defaultValue={period ? hhmm(period.starts_at) : ""}
          {...invalidProps(save.error, "starts_at")}
        />
      </Field>
      <Field id={`${id}-ends_at`} label="Kết thúc" error={fieldError(save.error, "ends_at")}>
        <Input
          id={`${id}-ends_at`}
          name="ends_at"
          type="time"
          required
          disabled={!canEdit}
          defaultValue={period ? hhmm(period.ends_at) : ""}
          {...invalidProps(save.error, "ends_at")}
        />
      </Field>
      {canEdit && (
        <Button type="submit" variant="secondary" className="self-end" disabled={save.isPending}>
          {period ? "Lưu giờ" : "Thêm tiết"}
        </Button>
      )}
      {save.error && (
        <div className="sm:col-span-4">
          <FormError message={formMessage(save.error)} />
        </div>
      )}
    </form>
  );
}

/** The bell schedule of a school year, under the week: set once a year, so it stays folded once
 * there are periods. */
export function BellSchedule({
  periods,
  schoolYear,
  canEdit,
}: {
  periods: BellPeriod[];
  schoolYear: number;
  canEdit: boolean;
}) {
  const [startsOpen] = useState(periods.length === 0);
  const ordered = inSchoolOrder(periods);
  const [first, last] = [ordered[0], ordered.at(-1)];
  return (
    <details open={startsOpen} className="group max-w-3xl">
      <summary className="flex w-fit cursor-pointer flex-wrap items-baseline gap-x-4 rounded-md">
        <h2 className="font-serif text-2xl font-bold underline decoration-1 underline-offset-8">
          Giờ học
        </h2>
        <ChevronDown size={18} aria-hidden="true" className="self-center group-open:rotate-180" />
        {first && last && (
          <span className="text-sm tabular-nums text-ink-3">
            {ordered.length} tiết, từ {hhmm(first.starts_at)} đến {hhmm(last.ends_at)}
          </span>
        )}
      </summary>
      <div className="grid gap-3 pt-5">
        {!first && (
          <p className="italic text-ink-3">
            Chưa có tiết nào trong năm học này.
            {canEdit ? " Thêm các tiết dưới đây rồi xếp thời khóa biểu." : ""}
          </p>
        )}
        {ordered.map((period, i) => (
          <TimesForm
            key={`${period.id}-${period.starts_at}-${period.ends_at}`}
            id={`bell-${period.id}`}
            period={period}
            schoolYear={schoolYear}
            canEdit={canEdit}
            labelled={i === 0}
          />
        ))}
        {canEdit && (
          <div className="border-t border-border pt-4">
            <TimesForm id="bell-new" schoolYear={schoolYear} canEdit />
          </div>
        )}
      </div>
    </details>
  );
}
