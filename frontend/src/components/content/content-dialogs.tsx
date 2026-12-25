import { useMutation } from "@tanstack/react-query";
import { type FormEvent, type ReactNode, useRef, useState } from "react";
import { uploadImage } from "@/api/content";
import {
  Field,
  FormError,
  fieldError,
  formMessage,
  invalidProps,
  useFocusRefused,
} from "@/components/auth-page";
import { Formula, formulaHtml } from "@/components/content/formula";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { type ContentNode, linkHost, MAX_LATEX_LENGTH, MAX_LINK_LENGTH } from "@/lib/content";
import { FILE_REFUSED, MAX_IMAGE_BYTES } from "@/lib/content-failures";
import { FormFailure } from "@/lib/messages";
import { cn } from "@/lib/utils";

export type NodeDialogProps = {
  /** The node to change, or null to put a new one in. */
  node: ContentNode | null;
  onDone: (node: ContentNode) => void;
  onClose: () => void;
  /** Once closed: the focus goes back to the text, not to the button that opened this. */
  onClosed: () => void;
};

export function Frame({
  title,
  description,
  submit,
  pending = false,
  wide = false,
  other,
  onSubmit,
  onClose,
  onClosed,
  children,
}: {
  title: string;
  description: string;
  submit: string;
  pending?: boolean;
  wide?: boolean;
  other?: ReactNode; // a third button
  onSubmit: () => void;
  onClose: () => void;
  onClosed: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className={cn(
          "max-h-[calc(100dvh-2rem)] overflow-y-auto",
          wide && "sm:max-w-[min(64rem,calc(100%-2rem))]",
        )}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed();
        }}
      >
        <form
          noValidate
          className="grid min-w-0 gap-4"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            event.stopPropagation(); // React passes it on to the form the editor is in
            if (!pending) onSubmit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          {children}
          <DialogFooter>
            {other}
            <Button type="button" variant="secondary" onClick={onClose}>
              Huỷ
            </Button>
            <Button type="submit" disabled={pending}>
              {submit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const EXAMPLES = [
  { name: "Phân số", latex: "\\frac{a}{b}" },
  { name: "Căn", latex: "\\sqrt{x}" },
  { name: "Hóa học", latex: "\\ce{H2SO4}" },
];

export function FormulaDialog({ node, onDone, onClose, onClosed }: NodeDialogProps) {
  const [latex, setLatex] = useState(String(node?.attrs?.latex ?? ""));
  const [block, setBlock] = useState(node?.type === "mathBlock");
  const [refused, setRefused] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const blank = !latex.trim();
  const readable = !blank && formulaHtml(latex, block) !== null;

  /** An example goes in where the caret is. */
  function add(example: string) {
    const { selectionStart: from, selectionEnd: to } = field.current ?? {};
    setLatex(latex.slice(0, from) + example + latex.slice(to));
    setRefused(false);
    field.current?.focus();
  }

  return (
    <Frame
      title="Công thức"
      description="Viết bằng LaTeX; công thức hóa học đặt trong \ce{…}."
      submit={node ? "Sửa" : "Chèn"}
      onSubmit={() => {
        if (readable) return onDone({ type: block ? "mathBlock" : "mathInline", attrs: { latex } });
        setRefused(true);
        field.current?.focus();
      }}
      onClose={onClose}
      onClosed={onClosed}
    >
      <Field
        id="formula-latex"
        label="Công thức (LaTeX)"
        error={
          refused && !readable
            ? blank
              ? "Cần nhập công thức."
              : "Công thức viết chưa đúng. Kiểm tra dấu ngoặc { } và tên lệnh."
            : undefined
        }
      >
        <Textarea
          id="formula-latex"
          ref={field}
          className="min-h-20 font-mono"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={MAX_LATEX_LENGTH}
          value={latex}
          onChange={(event) => setLatex(event.target.value)}
          {...(refused &&
            !readable && { "aria-invalid": true, "aria-describedby": "formula-latex-error" })}
        />
      </Field>
      <div className="flex flex-wrap items-center gap-x-4 text-sm">
        <span className="text-ink-3">Mẫu:</span>
        {EXAMPLES.map((example) => (
          <Button
            key={example.name}
            type="button"
            variant="quiet"
            onClick={() => add(example.latex)}
          >
            {example.name}
          </Button>
        ))}
      </div>
      <div className="grid gap-2">
        <p className="text-sm font-semibold">Xem trước</p>
        <div className="content min-h-16 rounded-md border border-border bg-card px-3 py-2">
          {blank ? (
            <p className="text-sm italic text-ink-3">Công thức hiện ở đây khi bạn viết.</p>
          ) : readable ? (
            <Formula latex={latex} block={block} />
          ) : (
            <p className="text-sm italic text-ink-3">Chưa đọc được công thức.</p>
          )}
        </div>
      </div>
      <label htmlFor="formula-block" className="flex w-fit items-center gap-2 text-sm">
        <Checkbox
          id="formula-block"
          checked={block}
          onCheckedChange={(checked) => setBlock(checked === true)}
        />
        Đặt riêng một dòng
      </label>
    </Frame>
  );
}

/** The address of a link and, where no words are chosen for it, its words. */
export function LinkDialog({
  href,
  words,
  onDone,
  onRemove,
  onClose,
  onClosed,
}: Pick<NodeDialogProps, "onClose" | "onClosed"> & {
  href: string | null; // of the link to change
  words: boolean;
  onDone: (href: string, text: string) => void;
  onRemove: () => void;
}) {
  const [address, setAddress] = useState(href ?? "");
  const [text, setText] = useState("");
  const [refused, setRefused] = useState<FormFailure | null>(null);
  const fields = useRef<HTMLDivElement>(null);
  useFocusRefused(fields, refused);
  return (
    <Frame
      title="Liên kết"
      description="Trang mở ở thẻ mới; học sinh thấy tên trang ngay sau liên kết."
      submit={href ? "Sửa" : "Chèn"}
      other={
        href && (
          <Button type="button" variant="quiet" className="sm:mr-auto" onClick={onRemove}>
            Bỏ liên kết
          </Button>
        )
      }
      onSubmit={() => {
        const wrong: Record<string, string> = {};
        if (!linkHost(address.trim()))
          wrong["link-href"] =
            address.trim().length > MAX_LINK_LENGTH
              ? "Địa chỉ tối đa 2.000 ký tự. Tìm địa chỉ ngắn hơn của trang này."
              : "Địa chỉ phải bắt đầu bằng https:// và không có khoảng trắng. Chép cả địa chỉ từ trình duyệt.";
        if (!words && !text.trim()) wrong["link-text"] = "Cần nhập chữ hiện ra.";
        if (Object.keys(wrong).length) return setRefused(new FormFailure(undefined, wrong));
        onDone(address.trim(), text.trim());
      }}
      onClose={onClose}
      onClosed={onClosed}
    >
      <div ref={fields} className="grid gap-4">
        <Field id="link-href" label="Địa chỉ (https://…)" error={fieldError(refused, "link-href")}>
          <Input
            id="link-href"
            type="url"
            autoComplete="off"
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            {...invalidProps(refused, "link-href")}
          />
        </Field>
        {!words && (
          <Field id="link-text" label="Chữ hiện ra" error={fieldError(refused, "link-text")}>
            <Input
              id="link-text"
              value={text}
              onChange={(event) => setText(event.target.value)}
              {...invalidProps(refused, "link-text")}
            />
          </Field>
        )}
      </div>
    </Frame>
  );
}

export function ImageDialog({ node, onDone, onClose, onClosed }: NodeDialogProps) {
  const [file, setFile] = useState<File>();
  const [alt, setAlt] = useState(String(node?.attrs?.alt ?? ""));
  const fields = useRef<HTMLDivElement>(null);
  const save = useMutation({
    mutationFn: async () => {
      const refused: Record<string, string> = {};
      if (!node && !file) refused["image-file"] = FILE_REFUSED.required ?? "";
      // Asked here first: the server cuts a larger upload off, which reads as a lost network.
      if (file && file.size > MAX_IMAGE_BYTES) refused["image-file"] = FILE_REFUSED.too_large ?? "";
      if (!alt.trim()) refused["image-alt"] = "Cần mô tả hình.";
      if (Object.keys(refused).length) throw new FormFailure(undefined, refused);
      return file ? uploadImage(file) : Number(node?.attrs?.id);
    },
  });
  useFocusRefused(fields, save.error);

  return (
    <Frame
      title="Hình ảnh"
      description="Người không nhìn được hình sẽ nghe phần mô tả."
      submit={save.isPending ? "Đang tải lên…" : node ? "Sửa" : "Chèn"}
      pending={save.isPending}
      // Passed here: closed meanwhile, the picture goes nowhere.
      onSubmit={() =>
        save.mutate(undefined, {
          onSuccess: (id) => onDone({ type: "image", attrs: { id, alt: alt.trim() } }),
        })
      }
      onClose={onClose}
      onClosed={onClosed}
    >
      <div ref={fields} className="grid gap-4">
        {!node && (
          <Field
            id="image-file"
            label="Tệp hình (PNG, JPEG hoặc WebP, tối đa 5 MB)"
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
        )}
        <Field id="image-alt" label="Mô tả hình" error={fieldError(save.error, "image-alt")}>
          <Input
            id="image-alt"
            maxLength={500}
            value={alt}
            onChange={(event) => setAlt(event.target.value)}
            {...invalidProps(save.error, "image-alt")}
          />
        </Field>
        <FormError message={formMessage(save.error)} />
      </div>
    </Frame>
  );
}
