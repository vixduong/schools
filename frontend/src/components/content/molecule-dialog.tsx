import { useMutation } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { moleculeText, uploadImage, uploadMolecule } from "@/api/content";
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
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { type MoleculeFormat, type MoleculeStyle, STYLES } from "@/lib/blocks";
import { MAX_MOLECULE_BYTES, MOLECULE_REFUSED } from "@/lib/content-failures";
import { FormFailure } from "@/lib/messages";

const NO_WEBGL =
  "Trình duyệt này không vẽ được hình 3D nên chưa lưu. Thử lại bằng trình duyệt khác hoặc máy khác.";

/** The picture of a molecule, stored; a refusal where there is none to store. */
async function storePicture(text: string, format: MoleculeFormat, style: MoleculeStyle) {
  const { moleculePicture } = await import("@/components/content/molecule-drawing").catch(() => {
    throw new FormFailure(NOT_DRAWN, {});
  });
  const picture = await moleculePicture(text, format, style).catch(() => {
    throw new FormFailure(NO_WEBGL, {});
  });
  if (!picture)
    throw new FormFailure(undefined, {
      "molecule-style": "Kiểu này không vẽ được gì với tệp này. Chọn kiểu khác.",
    });
  return uploadImage(new File([picture], "molecule.png", { type: "image/png" }), "");
}

export function MoleculeDialog({ node, onDone, onClose, onClosed }: NodeDialogProps) {
  const [file, setFile] = useState<File>();
  const [pasted, setPasted] = useState("");
  const [style, setStyle] = useState((node?.attrs?.style ?? "stick") as MoleculeStyle);
  const [spin, setSpin] = useState(node?.attrs?.spin === true);
  const [alt, setAlt] = useState(String(node?.attrs?.alt ?? ""));
  const fields = useRef<HTMLDivElement>(null);
  const save = useMutation({
    mutationFn: async () => {
      const given = pasted.trim() ? new Blob([pasted]) : file;
      const refused: Record<string, string> = {};
      if (!node && !given) refused["molecule-file"] = MOLECULE_REFUSED.required ?? "";
      if (given && given.size > MAX_MOLECULE_BYTES)
        refused["molecule-file"] = MOLECULE_REFUSED.too_large ?? "";
      if (!alt.trim()) refused["molecule-alt"] = NO_ALT;
      if (Object.keys(refused).length) throw new FormFailure(undefined, refused);

      const stored = given
        ? await uploadMolecule(given)
        : { id: Number(node?.attrs?.file), format: node?.attrs?.format as MoleculeFormat };
      const picture = async () =>
        storePicture(
          given ? await given.text() : await moleculeText(stored.id),
          stored.format,
          style,
        );
      const same = !given && style === node?.attrs?.style;
      const snapshot = same ? Number(node.attrs?.snapshot) : await picture();
      return {
        type: "molecule3d",
        attrs: {
          v: 1,
          file: stored.id,
          format: stored.format,
          style,
          spin,
          alt: alt.trim(),
          snapshot,
        },
      };
    },
  });
  useFocusRefused(fields, save.error);
  return (
    <Frame
      title="Phân tử 3D"
      description="Người không nhìn được hình sẽ nghe phần mô tả."
      submit={save.isPending ? SAVING : node ? "Sửa" : "Chèn"}
      pending={save.isPending}
      // Passed here: closed meanwhile, the picture goes nowhere.
      onSubmit={() => save.mutate(undefined, { onSuccess: onDone })}
      onClose={onClose}
      onClosed={onClosed}
    >
      <fieldset disabled={save.isPending} className="min-w-0">
        <div ref={fields} className="grid min-w-0 gap-4">
          <Field
            id="molecule-file"
            label={`Tệp phân tử${node ? " khác" : ""} (PDB hoặc SDF, tối đa 1 MB)`}
            error={fieldError(save.error, "molecule-file")}
          >
            <Input
              id="molecule-file"
              type="file"
              accept=".pdb,.ent,.sdf,.mol"
              onChange={(event) => setFile(event.target.files?.[0])}
              {...invalidProps(save.error, "molecule-file")}
            />
          </Field>
          <Field id="molecule-text" label="Hoặc dán nội dung của tệp">
            <Textarea
              id="molecule-text"
              className="max-h-40 min-h-20 font-mono"
              spellCheck={false}
              value={pasted}
              onChange={(event) => setPasted(event.target.value)}
            />
          </Field>
          <Field
            id="molecule-style"
            label="Kiểu vẽ"
            error={fieldError(save.error, "molecule-style")}
          >
            <NativeSelect
              id="molecule-style"
              value={style}
              onChange={(event) => setStyle(event.target.value as MoleculeStyle)}
              {...invalidProps(save.error, "molecule-style")}
            >
              {Object.entries(STYLES).map(([value, name]) => (
                <option key={value} value={value}>
                  {name}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <label htmlFor="molecule-spin" className="flex w-fit items-center gap-2 text-sm">
            <Checkbox
              id="molecule-spin"
              checked={spin}
              onCheckedChange={(checked) => setSpin(checked === true)}
            />
            Tự quay khi mở hình tương tác
          </label>
          <AltField id="molecule-alt" value={alt} error={save.error} onChange={setAlt} />
          <FormError message={formMessage(save.error)} />
        </div>
      </fieldset>
    </Frame>
  );
}
