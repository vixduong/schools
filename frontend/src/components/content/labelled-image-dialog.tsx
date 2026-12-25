import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { uploadImage } from "@/api/content";
import {
  Field,
  FormError,
  fieldError,
  formMessage,
  invalidProps,
  useFocusRefused,
} from "@/components/auth-page";
import { AltField, NO_ALT, NumberField, SAVING } from "@/components/content/block-fields";
import { Frame, type NodeDialogProps } from "@/components/content/content-dialogs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { type Label, MAX_LABELS, plainFault, storedUrl } from "@/lib/blocks";
import { FILE_REFUSED, MAX_IMAGE_BYTES } from "@/lib/content-failures";
import { FormFailure } from "@/lib/messages";

/** `key` ties what is typed to its label while others are removed. */
type Typed = Label & { key: number };

/** In hundredths, as it is typed: 0.07 * 100 is not 7. */
const percent = (part: number) => Number((part * 100).toFixed(2));

export function LabelledImageDialog({ node, onDone, onClose, onClosed }: NodeDialogProps) {
  const [file, setFile] = useState<File>();
  const [labels, setLabels] = useState<Typed[]>(() =>
    ((node?.attrs?.labels ?? []) as Label[]).map((label, key) => ({ ...label, key })),
  );
  const [alt, setAlt] = useState(String(node?.attrs?.alt ?? ""));
  const [chosen, setChosen] = useState<string>();
  useEffect(() => {
    if (!file) return setChosen(undefined);
    const url = URL.createObjectURL(file);
    setChosen(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const src = chosen ?? (node ? storedUrl("images", node.attrs?.image) : undefined);
  const fields = useRef<HTMLDivElement>(null);
  const save = useMutation({
    mutationFn: async () => {
      const refused: Record<string, string> = {};
      if (!node && !file) refused["image-file"] = FILE_REFUSED.required ?? "";
      if (file && file.size > MAX_IMAGE_BYTES) refused["image-file"] = FILE_REFUSED.too_large ?? "";
      if (labels.length === 0) refused["labels-add"] = "Thêm ít nhất một chú thích.";
      for (const { key, x, y, text } of labels) {
        const words = text.trim() ? plainFault(text) : "Cần nhập chữ.";
        if (words) refused[`label-${key}`] = words;
        for (const [name, part] of Object.entries({ x, y }))
          if (!(part >= 0 && part <= 1))
            refused[`label-${key}-${name}`] = "Nhập một số từ 0 đến 100.";
      }
      if (!alt.trim()) refused["labelled-alt"] = NO_ALT;
      if (Object.keys(refused).length) throw new FormFailure(undefined, refused);
      const image = file ? await uploadImage(file) : Number(node?.attrs?.image);
      return {
        type: "labelledImage",
        attrs: {
          v: 1,
          image,
          labels: labels.map(({ x, y, text }) => ({ x, y, text: text.trim() })),
          alt: alt.trim(),
        },
      };
    },
  });
  useFocusRefused(fields, save.error);

  const added = useRef<number>(undefined);
  function add(x: number, y: number) {
    if (labels.length >= MAX_LABELS) return;
    added.current = Math.max(-1, ...labels.map((label) => label.key)) + 1;
    setLabels([...labels, { x, y, text: "", key: added.current }]);
  }
  useEffect(() => {
    if (added.current === undefined) return;
    document.getElementById(`label-${added.current}`)?.focus();
    added.current = undefined;
  }, [labels]);
  const change = (key: number, part: Partial<Label>) =>
    setLabels(labels.map((label) => (label.key === key ? { ...label, ...part } : label)));

  return (
    <Frame
      title="Hình có chú thích"
      description="Chọn hình rồi bấm vào chỗ cần chú thích. Chữ hiện thành danh sách dưới hình."
      submit={save.isPending ? SAVING : node ? "Sửa" : "Chèn"}
      pending={save.isPending}
      wide
      onSubmit={() => save.mutate(undefined, { onSuccess: onDone })}
      onClose={onClose}
      onClosed={onClosed}
    >
      <fieldset disabled={save.isPending} className="min-w-0">
        <div ref={fields} className="grid min-w-0 gap-6 md:grid-cols-2 md:items-start">
          <div className="grid min-w-0 gap-4">
            <Field
              id="image-file"
              label={`Tệp hình${node ? " khác" : ""} (PNG, JPEG hoặc WebP, tối đa 5 MB)`}
              error={fieldError(save.error, "image-file")}
            >
              <Input
                id="image-file"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={(event) => setFile(event.target.files?.[0])}
                {...invalidProps(save.error, "image-file")}
              />
            </Field>
            {src && (
              <div className="block-picture">
                <button
                  type="button"
                  aria-label="Thêm chú thích vào hình"
                  className="block cursor-crosshair"
                  onClick={(event) => {
                    if (event.detail === 0) return add(0.5, 0.5); // by a key, which is nowhere
                    const box = event.currentTarget.getBoundingClientRect();
                    const part = (at: number) => Math.min(1, Math.max(0, Number(at.toFixed(4))));
                    add(
                      part((event.clientX - box.left) / box.width),
                      part((event.clientY - box.top) / box.height),
                    );
                  }}
                >
                  <img src={src} alt="" className="block max-w-full" />
                </button>
                {labels.map(
                  ({ key, x, y }, i) =>
                    x >= 0 &&
                    y >= 0 && (
                      <span
                        key={key}
                        aria-hidden="true"
                        className="block-mark pointer-events-none"
                        style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
                      >
                        {i + 1}
                      </span>
                    ),
                )}
              </div>
            )}
          </div>
          <div className="grid min-w-0 gap-4">
            <ol className="grid min-w-0 gap-4 empty:hidden">
              {labels.map(({ key, x, y, text }, i) => {
                const name = `Chú thích ${i + 1}`;
                return (
                  <li key={key} className="grid min-w-0 gap-2 border-b border-border pb-4">
                    <Field
                      id={`label-${key}`}
                      label={name}
                      error={fieldError(save.error, `label-${key}`)}
                    >
                      <Input
                        id={`label-${key}`}
                        autoComplete="off"
                        value={text}
                        onChange={(event) => change(key, { text: event.target.value })}
                        {...invalidProps(save.error, `label-${key}`)}
                      />
                    </Field>
                    <div className="grid grid-cols-2 items-start gap-3">
                      <NumberField
                        id={`label-${key}-x`}
                        label={`Ngang ${i + 1} (%)`}
                        value={percent(x)}
                        error={save.error}
                        onChange={(value) => change(key, { x: value / 100 })}
                      />
                      <NumberField
                        id={`label-${key}-y`}
                        label={`Dọc ${i + 1} (%)`}
                        value={percent(y)}
                        error={save.error}
                        onChange={(value) => change(key, { y: value / 100 })}
                      />
                    </div>
                    <Button
                      type="button"
                      variant="quiet"
                      className="justify-self-start"
                      aria-label={`Xóa chú thích ${i + 1}`}
                      onClick={() => setLabels(labels.filter((label) => label.key !== key))}
                    >
                      Xóa
                    </Button>
                  </li>
                );
              })}
            </ol>
            <div className="grid gap-2">
              <Button
                type="button"
                variant="secondary"
                className="justify-self-start"
                disabled={labels.length >= MAX_LABELS}
                onClick={() => add(0.5, 0.5)}
                {...invalidProps(save.error, "labels-add")}
              >
                Thêm chú thích
              </Button>
              {fieldError(save.error, "labels-add") && (
                <p id="labels-add-error" className="text-sm text-destructive">
                  {fieldError(save.error, "labels-add")}
                </p>
              )}
            </div>
            <AltField id="labelled-alt" value={alt} error={save.error} onChange={setAlt} />
            <FormError message={formMessage(save.error)} />
          </div>
        </div>
      </fieldset>
    </Frame>
  );
}
