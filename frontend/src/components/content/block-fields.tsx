import { useState } from "react";
import { Field, fieldError, invalidProps } from "@/components/auth-page";
import { Input } from "@/components/ui/input";
import { MAX_ALT_LENGTH } from "@/lib/blocks";
import { FormFailure } from "@/lib/messages";

export const SAVING = "Đang lưu hình…";
export const NOT_DRAWN =
  "Chưa vẽ được hình nên chưa lưu. Kiểm tra mạng, tải lại trang rồi thử lại.";
export const NO_ALT = "Cần mô tả hình.";

export function AltField({
  id,
  value,
  error,
  onChange,
}: {
  id: string;
  value: string;
  error: Error | null;
  onChange: (alt: string) => void;
}) {
  return (
    <div className="grid gap-1">
      <Field id={id} label="Mô tả hình" error={fieldError(error, id)}>
        <Input
          id={id}
          maxLength={MAX_ALT_LENGTH}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-describedby={`${id}-hint`}
          {...invalidProps(error, id)}
        />
      </Field>
      <p id={`${id}-hint`} className="text-sm text-ink-3">
        Học sinh đọc được mô tả này khi làm bài kiểm tra.
      </p>
    </div>
  );
}

/** "10.000" is ten thousand here and ten elsewhere: it is asked, not guessed. */
const TWO_WAYS = /^([-−]?(?!0+\.)\d{1,3})\.(\d{3})$/;

/** "-1,5" and "-1.5" are both minus one and a half; NaN for what is no number. */
const read = (text: string) => {
  if (TWO_WAYS.test(text.trim())) return Number.NaN;
  const plain = text.trim().replace("−", "-").replace(",", ".");
  return /^-?\d+(\.\d+)?$/.test(plain) ? Number(plain) : Number.NaN;
};

/** A number as it is typed; `onChange` gets NaN while it is none. */
export function NumberField({
  id,
  label,
  value,
  error,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  error: Error | null;
  onChange: (value: number) => void;
}) {
  const [text, setText] = useState(Number.isNaN(value) ? "" : String(value).replace(".", ","));
  const [, whole, rest] = TWO_WAYS.exec(text.trim()) ?? [];
  const asked = `Số này có thể hiểu hai cách. Viết ${whole}${rest} hoặc ${whole},${rest}.`;
  const shown = whole ? new FormFailure(undefined, { [id]: asked }) : error;
  return (
    <Field id={id} label={label} error={fieldError(shown, id)}>
      <Input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        className="tabular-nums"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          onChange(read(event.target.value));
        }}
        {...invalidProps(shown, id)}
      />
    </Field>
  );
}
