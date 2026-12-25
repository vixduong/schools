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
import { AltField, NO_ALT, NOT_DRAWN, SAVING } from "@/components/content/block-fields";
import { Frame, type NodeDialogProps } from "@/components/content/content-dialogs";
import type { StructureEditor } from "@/components/content/structure-drawing";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { snapshotUrl } from "@/lib/blocks";
import { MAX_STRUCTURE_BYTES, STRUCTURE_REFUSED } from "@/lib/content-failures";
import { FormFailure } from "@/lib/messages";

const DRAWING =
  "Khung vẽ công thức. Vẽ bằng chuột hoặc ngón tay; dùng bàn phím thì nhập SMILES ở ô bên cạnh.";
const TOO_LARGE = new FormFailure(undefined, { "structure-text": STRUCTURE_REFUSED.too_large });

/** The picture of a molfile, stored; a refusal where there is none to store. */
async function storePicture(molfile: string) {
  const picture = await import("@/components/content/structure-drawing")
    .then(({ structurePicture }) => structurePicture(molfile))
    .catch(() => {
      throw new FormFailure(NOT_DRAWN, {});
    });
  return uploadImage(new File([picture], "structure.png", { type: "image/png" }), "");
}

export function StructureDialog({ node, onDone, onClose, onClosed }: NodeDialogProps) {
  const [text, setText] = useState("");
  const [alt, setAlt] = useState(String(node?.attrs?.alt ?? ""));
  const [state, setState] = useState<"opening" | "open" | "unread" | "failed">("opening");
  const [said, setSaid] = useState("");
  const [refused, setRefused] = useState<Error | null>(null);
  const fields = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<StructureEditor>(null);
  const changed = useRef(false); // until then the stored source and picture are kept as they are
  const [stored] = useState(node?.attrs?.molfile);

  /** Into the drawing, in place of what is there. */
  function put(given: string) {
    if (!editor.current) throw new FormFailure(NOT_DRAWN, {});
    const formula = editor.current.put(given);
    changed.current = true;
    setText("");
    setState("open");
    setSaid(`Đã đưa vào khung vẽ: ${formula}.`);
  }
  function tryPut(given: string) {
    setSaid("");
    try {
      put(given);
      setRefused(null);
      save.reset();
    } catch (error) {
      setText(given);
      setRefused(error as Error);
    }
  }
  const pasted = useRef(tryPut);
  pasted.current = tryPut;

  useEffect(() => {
    let away = false;
    import("@/components/content/structure-drawing")
      .then(({ editStructure }) => {
        if (away || !host.current) return;
        editor.current = editStructure(host.current, DRAWING, {
          onChange: () => {
            changed.current = true;
          },
          onPaste: (given) => pasted.current(given),
        });
        try {
          if (typeof stored === "string") editor.current.put(stored);
          setState("open");
        } catch {
          setState("unread");
        }
      })
      .catch(() => away || setState("failed"));
    return () => {
      away = true;
      editor.current?.free();
      editor.current = null;
    };
  }, [stored]);

  const save = useMutation({
    mutationFn: async () => {
      const wrong: Record<string, string> = {};
      if (!alt.trim()) wrong["structure-alt"] = NO_ALT;
      let molfile: string | undefined;
      if (editor.current?.settle()) changed.current = true;
      try {
        if (text.trim()) put(text);
        if (!node || changed.current) {
          if (!editor.current) throw new FormFailure(NOT_DRAWN, {});
          molfile = editor.current.read();
        }
      } catch (error) {
        if (!(error instanceof FormFailure) || error.form) throw error;
        Object.assign(wrong, error.fields);
      }
      if (Object.keys(wrong).length) throw new FormFailure(undefined, wrong);
      return {
        type: "molecule",
        attrs:
          molfile === undefined
            ? { ...node?.attrs, alt: alt.trim() }
            : { v: 1, molfile, alt: alt.trim(), snapshot: await storePicture(molfile) },
      };
    },
  });
  const error = refused ?? save.error;
  useFocusRefused(fields, error);
  return (
    <Frame
      title="Công thức cấu tạo"
      description="Người không nhìn được hình sẽ nghe phần mô tả."
      submit={save.isPending ? SAVING : node ? "Sửa" : "Chèn"}
      pending={save.isPending}
      wide
      // Passed here: closed meanwhile, the picture goes nowhere.
      onSubmit={() => {
        setRefused(null);
        save.mutate(undefined, { onSuccess: onDone });
      }}
      onClose={onClose}
      onClosed={onClosed}
    >
      <fieldset disabled={save.isPending} className="min-w-0">
        <div
          ref={fields}
          className="grid min-w-0 items-start gap-4 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]"
        >
          <div className="grid min-w-0 gap-2">
            {state === "opening" && <p className="text-sm text-ink-2">Đang mở khung vẽ…</p>}
            {state === "unread" && (
              <p className="text-sm text-ink-2">
                Không đọc được hình đã lưu để sửa. Hình đó vẫn giữ nguyên cho đến khi bạn vẽ hình
                khác.
              </p>
            )}
            {state === "failed" && (
              <FormError message="Không mở được khung vẽ. Kiểm tra mạng rồi tải lại trang để thử lại." />
            )}
            {node && (state === "unread" || state === "failed") && (
              <img
                src={snapshotUrl("molecule", node.attrs ?? {})}
                alt={String(node.attrs?.alt)}
                className="max-h-60 w-fit bg-white"
              />
            )}
            {/* The library draws dark on white in both modes. */}
            <div
              ref={host}
              inert={save.isPending}
              hidden={state === "failed"}
              className="block-live h-104 bg-white focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring"
            />
          </div>
          <div className="grid min-w-0 gap-4">
            <div className="grid gap-2">
              <Field
                id="structure-text"
                label="SMILES hoặc molfile"
                error={fieldError(error, "structure-text")}
              >
                <Textarea
                  id="structure-text"
                  className="max-h-40 min-h-20 font-mono"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                  {...invalidProps(error, "structure-text")}
                />
              </Field>
              <p className="text-sm text-ink-3">
                Ví dụ: CCO là etanol, c1ccccc1 là benzen. Hình trong khung sẽ được thay.
              </p>
              <Button
                type="button"
                variant="secondary"
                className="w-fit"
                disabled={!text.trim()}
                onClick={() => tryPut(text)}
              >
                Đưa vào khung vẽ
              </Button>
              <p role="status" className="text-sm text-ink-2 empty:hidden">
                {said}
              </p>
            </div>
            <Field id="structure-file" label="Hoặc mở tệp molfile (.mol, .sdf, tối đa 50 kB)">
              <Input
                id="structure-file"
                type="file"
                accept=".mol,.sdf"
                onChange={async ({ target }) => {
                  const file = target.files?.[0];
                  if (!file) return;
                  if (file.size > MAX_STRUCTURE_BYTES) return setRefused(TOO_LARGE);
                  tryPut(await file.text());
                }}
              />
            </Field>
            <AltField id="structure-alt" value={alt} error={error} onChange={setAlt} />
            <FormError message={formMessage(error)} />
          </div>
        </div>
      </fieldset>
    </Frame>
  );
}
