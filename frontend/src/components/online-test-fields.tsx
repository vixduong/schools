import type { TestKind } from "@/api/online-tests";
import { Field, fieldError, invalidProps } from "@/components/auth-page";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { TEST_KINDS, type TypedTest } from "@/lib/online-tests";

/** A test's title, term, kind, time, attempts and shuffling, of a new test and of one edited. */
export function TestFields({
  typed,
  onChange,
  error,
  terms,
  termsError,
}: {
  typed: TypedTest;
  onChange: (part: Partial<TypedTest>) => void;
  error: Error | null;
  terms: (readonly [number, string])[];
  termsError?: string;
}) {
  const field = (name: string) => ({
    id: `test-${name}`,
    ...invalidProps(error, `test-${name}`),
  });
  const said = (name: string) => fieldError(error, `test-${name}`);
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="sm:col-span-2">
        <Field id="test-title" label="Tên bài" error={said("title")}>
          <Input
            {...field("title")}
            maxLength={150}
            value={typed.title}
            onChange={(event) => onChange({ title: event.target.value })}
          />
        </Field>
      </div>
      <Field id="test-term" label="Học kỳ" error={said("term") ?? termsError}>
        <NativeSelect
          {...field("term")}
          value={typed.term}
          onChange={(event) => onChange({ term: event.target.value })}
        >
          <option value="">Chọn học kỳ</option>
          {terms.map(([term, name]) => (
            <option key={term} value={term}>
              {name}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <Field id="test-kind" label="Loại bài">
        <NativeSelect
          id="test-kind"
          value={typed.kind}
          onChange={(event) => onChange({ kind: event.target.value as TestKind })}
        >
          {Object.entries(TEST_KINDS).map(([kind, name]) => (
            <option key={kind} value={kind}>
              {name}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <Field id="test-minutes" label="Thời gian làm bài (phút)" error={said("minutes")}>
        <Input
          {...field("minutes")}
          inputMode="numeric"
          value={typed.minutes}
          onChange={(event) => onChange({ minutes: event.target.value })}
        />
      </Field>
      {typed.kind === "regular" ? (
        <Field id="test-attempts" label="Số lần làm" error={said("attempts")}>
          <NativeSelect
            {...field("attempts")}
            value={typed.attempts}
            onChange={(event) => onChange({ attempts: event.target.value })}
          >
            {[1, 2, 3, 4, 5].map((times) => (
              <option key={times} value={times}>
                {times}
              </option>
            ))}
          </NativeSelect>
        </Field>
      ) : (
        <p className="self-end text-sm text-ink-3">Bài giữa kỳ, cuối kỳ chỉ làm một lần.</p>
      )}
      <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm sm:col-span-2">
        {(
          [
            ["shuffle_questions", "Xáo trộn câu hỏi"],
            ["shuffle_options", "Xáo trộn phương án"],
          ] as const
        ).map(([name, label]) => (
          <label key={name} htmlFor={`test-${name}`} className="flex items-center gap-2">
            <Checkbox
              id={`test-${name}`}
              checked={typed[name]}
              onCheckedChange={(checked) => onChange({ [name]: checked === true })}
            />
            {label}
          </label>
        ))}
      </div>
    </div>
  );
}
