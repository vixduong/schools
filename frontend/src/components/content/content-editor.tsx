import type { Node as EditorNode } from "@tiptap/pm/model";
import { Selection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import {
  type CommandProps,
  type Editor,
  EditorContent,
  useEditor,
  useEditorState,
} from "@tiptap/react";
import {
  BoldIcon,
  Heading2Icon,
  Heading3Icon,
  ImagePlusIcon,
  ItalicIcon,
  LightbulbIcon,
  LinkIcon,
  ListIcon,
  ListOrderedIcon,
  type LucideIcon,
  PinIcon,
  ShapesIcon,
  SigmaIcon,
  StickyNoteIcon,
  SubscriptIcon,
  SuperscriptIcon,
  TableIcon,
  UnderlineIcon,
} from "lucide-react";
import { Toolbar } from "radix-ui";
import { useMemo, useRef, useState } from "react";
import { BoardDialog } from "@/components/content/board-dialog";
import { FormulaDialog, ImageDialog, LinkDialog } from "@/components/content/content-dialogs";
import { ContentView } from "@/components/content/content-view";
import { extensions, pasted, toggleCallout } from "@/components/content/extensions";
import { LabelledImageDialog } from "@/components/content/labelled-image-dialog";
import { MoleculeDialog } from "@/components/content/molecule-dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  type ContentDocument,
  type ContentNode,
  isKnown,
  type Profile,
  toDocument,
  type Tone,
  TONES,
} from "@/lib/content";
import { cn } from "@/lib/utils";

type Props = {
  id: string;
  label: string;
  /** What it opens with. What is typed later is told by `onChange` and never put back: that would
   * break a letter still being composed. Another document needs another `key`. */
  initial: ContentDocument;
  onChange: (document: ContentDocument) => void;
  /** A lesson has headings, callouts and links as well. */
  profile?: Profile;
  /** One field among many: no lists and no table on its toolbar. */
  compact?: boolean;
  /** Where the server takes no image. */
  noImages?: boolean;
  error?: string;
};

export function ContentEditor(props: Props) {
  // The editor would drop what it does not know, and a save would then lose it.
  if (!isKnown(props.initial, props.profile))
    return <ContentView document={props.initial} profile={props.profile} />;
  return <Editing {...props} />;
}

/** The dialog of each kind of node. The structure of a molecule has none: `molecule` is kept as it
 * is and shown by its picture (docs/slices/4-slice-2.md, Part B). */
const DIALOGS = {
  formula: FormulaDialog,
  image: ImageDialog,
  board: BoardDialog,
  molecule3d: MoleculeDialog,
  labelledImage: LabelledImageDialog,
};
type NodeKind = keyof typeof DIALOGS;
/** What "Chèn hình" puts in. */
const BLOCKS: [NodeKind, string][] = [
  ["board", "Hình học và đồ thị"],
  ["molecule3d", "Phân tử 3D"],
  ["labelledImage", "Hình có chú thích"],
];

type Asked =
  | { kind: NodeKind; pos: number; node: EditorNode | null }
  /** `href`: of the link the caret is in; `words`: some are chosen, to be the link. */
  | { kind: "link"; href: string | null; words: boolean };
const FORMULAS = ["mathInline", "mathBlock"];
const kindOf = ({ type: { name } }: EditorNode): NodeKind | null =>
  FORMULAS.includes(name) ? "formula" : Object.hasOwn(DIALOGS, name) ? (name as NodeKind) : null;

/** The caret after what is selected, which the next letter would replace. */
const caretAfter = ({ tr }: CommandProps) =>
  !!tr.setSelection(Selection.near(tr.selection.$to, -1));

function Editing({
  id,
  label,
  initial,
  onChange,
  profile = "question",
  compact = false,
  noImages,
  error,
}: Props) {
  const [opened] = useState(initial);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [leftOut, setLeftOut] = useState<string[]>([]);

  // One object while nothing in it changes: another would be set on the editor at every render.
  const editorProps = useMemo(
    () => ({
      attributes: {
        id,
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": label,
        class: cn(
          "content outline-none",
          compact ? "px-3 py-1.5" : "min-h-32 px-3 py-2",
          profile === "lesson" && "content-page",
        ),
        ...(error && { "aria-invalid": "true", "aria-describedby": `${id}-error` }),
      },
      transformPastedHTML(html: string, view: EditorView) {
        const kept = pasted(html, profile, view.state.selection.$from.depth > 1);
        setLeftOut(kept.leftOut);
        return kept.html;
      },
      handlePaste(_: unknown, { clipboardData: data }: ClipboardEvent) {
        if (!data?.files.length || data.getData("text/html") || data.getData("text/plain"))
          return false;
        setLeftOut(["hình"]);
        return true;
      },
      handleDrop(_: unknown, { dataTransfer }: DragEvent) {
        if (!dataTransfer?.files.length) return false;
        setLeftOut(["hình"]);
        return true; // or the browser would leave the page for the file
      },
      handleClickOn(
        _view: unknown,
        _pos: number,
        node: EditorNode,
        pos: number,
        _event: unknown,
        direct: boolean,
      ) {
        const kind = direct && kindOf(node);
        if (kind) setAsked({ kind, pos, node });
        return false;
      },
      handleKeyDown({ state: { selection } }: { state: Editor["state"] }, event: KeyboardEvent) {
        const node = "node" in selection ? (selection.node as EditorNode) : null;
        const kind = node && kindOf(node);
        if (event.key !== "Enter" || !kind) return false;
        setAsked({ kind, pos: selection.from, node });
        return true;
      },
    }),
    [id, label, compact, profile, error],
  );

  const editor = useEditor({
    extensions: extensions[profile],
    content: opened,
    editorProps,
    // Text is what was typed: "1. " or "**" turns into nothing else, also while composing.
    enableInputRules: false,
    enablePasteRules: false,
    onUpdate: ({ editor: changed }) => onChange(toDocument(changed.getJSON() as ContentNode)),
  });

  /** Its own dialog for a node of the kind that is selected, else a new one after the caret. */
  function ask(kind: Asked["kind"]) {
    const { selection, doc } = editor.state;
    if (kind === "link") {
      const href = editor.isActive("link") ? String(editor.getAttributes("link").href) : null;
      const chosen = doc.textBetween(selection.from, selection.to, " ").trim();
      return setAsked({ kind, href, words: !!href || !!chosen });
    }
    const node = "node" in selection ? (selection.node as EditorNode) : null;
    if (node && kindOf(node) === kind) setAsked({ kind, pos: selection.from, node });
    else setAsked({ kind, pos: selection.to, node: null });
  }

  /** Its address put on the chosen words or the link the caret is in, else on `text`, put in. */
  function link(href: string, text: string) {
    const mark = { type: "link", attrs: { href } };
    if (text) {
      const node = { type: "text", text, marks: [mark] };
      editor.commands.insertContentAt(editor.state.selection.to, node);
    } else
      editor.chain().extendMarkRange("link").setMark("link", mark.attrs).command(caretAfter).run();
    setAsked(null);
  }

  const Asking = asked && asked.kind !== "link" ? DIALOGS[asked.kind] : null;
  const closed = () => !editor.isDestroyed && editor.commands.focus();
  return (
    <div className="grid min-w-0 gap-2">
      <div
        className={cn(
          "min-w-0 rounded-[var(--radius-hand)] border-[1.5px] border-input bg-card shadow-xs",
          "has-[[contenteditable]:focus-visible]:border-ring has-[[contenteditable]:focus-visible]:ring-2 has-[[contenteditable]:focus-visible]:ring-ring has-[[contenteditable]:focus-visible]:ring-inset",
          "has-[[aria-invalid=true]]:border-destructive has-[[aria-invalid=true]]:bg-[var(--color-error-wash)]",
          compact && "flex flex-wrap items-start",
        )}
      >
        {!compact && (
          <Tools
            editor={editor}
            label={label}
            lesson={profile === "lesson"}
            noImages={noImages}
            onAsk={ask}
          />
        )}
        {/* Before the text: Tab moves between cells, so only Shift+Tab leaves a table. */}
        {!compact && <TableTools editor={editor} label={label} />}
        <EditorContent editor={editor} className={cn("min-w-0", compact && "flex-[1_1_12rem]")} />
        {compact && <Tools editor={editor} label={label} compact onAsk={ask} />}
      </div>
      <p role="status" className="text-sm text-ink-2 empty:hidden">
        {leftOut.length > 0 &&
          `Khi dán đã bỏ: ${leftOut.join(", ")}.${leftOut.includes("hình") && !noImages ? " Thêm hình bằng nút Hình ảnh." : ""}`}
      </p>
      {error && (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {error}
        </p>
      )}
      {asked?.kind === "link" && (
        <LinkDialog
          href={asked.href}
          words={asked.words}
          onDone={link}
          onRemove={() => {
            editor.chain().extendMarkRange("link").unsetMark("link").command(caretAfter).run();
            setAsked(null);
          }}
          onClose={() => setAsked(null)}
          onClosed={closed}
        />
      )}
      {Asking && asked && asked.kind !== "link" && (
        <Asking
          node={asked.node?.toJSON() ?? null}
          onClose={() => setAsked(null)}
          onClosed={closed}
          onDone={(node) => {
            const to = asked.pos + (asked.node?.nodeSize ?? 0);
            editor.commands.insertContentAt({ from: asked.pos, to }, node);
            // A block of its own stays selected, and the next letter typed would replace it. Apart from
            // the insert: only now is there a line below the last one.
            editor.commands.command(
              ({ tr }) => !!tr.setSelection(Selection.near(tr.selection.$to)),
            );
            setAsked(null);
          }}
        />
      )}
    </div>
  );
}

const TOOL =
  "inline-flex h-9 min-w-9 items-center justify-center gap-1.5 rounded-md px-2 text-sm hover:bg-secondary focus-visible:-outline-offset-2 aria-pressed:bg-secondary aria-pressed:text-primary aria-pressed:shadow-[inset_0_-2px_0_currentColor] disabled:cursor-not-allowed disabled:text-ink-3 disabled:opacity-50";

function Tool({
  name,
  icon: Icon,
  words = false,
  ...props
}: {
  name: string;
  icon: LucideIcon;
  /** The name is written beside the drawing. */
  words?: boolean;
  onClick: () => void;
  disabled?: boolean;
  "aria-pressed"?: boolean;
}) {
  return (
    <Toolbar.Button
      className={TOOL}
      {...(!words && { "aria-label": name, title: name })}
      {...props}
    >
      <Icon aria-hidden="true" className="size-4" />
      {words && name}
    </Toolbar.Button>
  );
}

const TONE_ICONS = { note: StickyNoteIcon, example: LightbulbIcon, remember: PinIcon };

function Tools({
  editor,
  label,
  compact = false,
  lesson = false,
  noImages,
  onAsk,
}: {
  editor: Editor;
  label: string;
  compact?: boolean;
  lesson?: boolean;
  noImages?: boolean;
  onAsk: (kind: Asked["kind"]) => void;
}) {
  const on = useEditorState({
    editor,
    selector: ({ editor: now }) => ({
      bold: now.isActive("bold"),
      italic: now.isActive("italic"),
      underline: now.isActive("underline"),
      subscript: now.isActive("subscript"),
      superscript: now.isActive("superscript"),
      bulletList: now.isActive("bulletList"),
      orderedList: now.isActive("orderedList"),
      table: now.isActive("table"),
      ...(lesson && {
        heading: now.isActive("heading") ? Number(now.getAttributes("heading").level) : 0,
        // A heading stands at the top of the document only: from a list or a callout it would leave.
        line: now.state.selection.$from.depth === 1,
        tone: String(now.getAttributes("callout").tone),
        callout: now.can().command(toggleCallout("note")),
        link: now.isActive("link"),
      }),
    }),
  });
  const chain = () => editor.chain().focus();
  return (
    <Toolbar.Root
      aria-label={`Định dạng: ${label}`}
      className={cn(
        "flex flex-wrap",
        // All seven on one line beside an option on a phone.
        compact ? "max-sm:[&>button]:min-w-8" : "border-b border-border px-1",
      )}
    >
      <Tool
        name="Chữ đậm"
        icon={BoldIcon}
        aria-pressed={on.bold}
        onClick={() => chain().toggleBold().run()}
      />
      <Tool
        name="Chữ nghiêng"
        icon={ItalicIcon}
        aria-pressed={on.italic}
        onClick={() => chain().toggleItalic().run()}
      />
      <Tool
        name="Gạch chân"
        icon={UnderlineIcon}
        aria-pressed={on.underline}
        onClick={() => chain().toggleUnderline().run()}
      />
      <Tool
        name="Chỉ số dưới"
        icon={SubscriptIcon}
        aria-pressed={on.subscript}
        onClick={() => chain().unsetSuperscript().toggleSubscript().run()}
      />
      <Tool
        name="Chỉ số trên"
        icon={SuperscriptIcon}
        aria-pressed={on.superscript}
        onClick={() => chain().unsetSubscript().toggleSuperscript().run()}
      />
      {!compact && (
        <>
          <Tool
            name="Danh sách chấm"
            icon={ListIcon}
            aria-pressed={on.bulletList}
            onClick={() => chain().toggleBulletList().run()}
          />
          <Tool
            name="Danh sách số"
            icon={ListOrderedIcon}
            aria-pressed={on.orderedList}
            onClick={() => chain().toggleOrderedList().run()}
          />
          <Tool
            name="Bảng"
            icon={TableIcon}
            disabled={on.table}
            onClick={() => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}
          />
        </>
      )}
      {lesson && (
        <>
          {(
            [
              ["Đề mục lớn", Heading2Icon, 2],
              ["Đề mục nhỏ", Heading3Icon, 3],
            ] as const
          ).map(([name, icon, level]) => (
            <Tool
              key={name}
              name={name}
              icon={icon}
              aria-pressed={on.heading === level}
              disabled={!on.line}
              onClick={() => chain().toggleNode("heading", "paragraph", { level }).run()}
            />
          ))}
          <Tool
            name="Liên kết"
            icon={LinkIcon}
            words
            aria-pressed={on.link}
            onClick={() => onAsk("link")}
          />
        </>
      )}
      <Tool name="Công thức" icon={SigmaIcon} words={!compact} onClick={() => onAsk("formula")} />
      {!noImages && (
        <Tool
          name="Hình ảnh"
          icon={ImagePlusIcon}
          words={!compact}
          onClick={() => onAsk("image")}
        />
      )}
      {!noImages && !compact && <BlockMenu onAsk={onAsk} />}
      {lesson &&
        (Object.keys(TONES) as Tone[]).map((tone) => (
          <Tool
            key={tone}
            name={TONES[tone]}
            icon={TONE_ICONS[tone]}
            words
            aria-pressed={on.tone === tone}
            disabled={!on.callout}
            onClick={() => chain().command(toggleCallout(tone)).run()}
          />
        ))}
    </Toolbar.Root>
  );
}

function BlockMenu({ onAsk }: { onAsk: (kind: NodeKind) => void }) {
  const [open, setOpen] = useState(false);
  const chosen = useRef(false);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        chosen.current = false;
        setOpen(next);
      }}
    >
      <Toolbar.Button asChild className={TOOL}>
        <PopoverTrigger>
          <ShapesIcon aria-hidden="true" className="size-4" />
          Chèn hình
        </PopoverTrigger>
      </Toolbar.Button>
      <PopoverContent
        align="start"
        aria-label="Chèn hình"
        className="grid w-fit p-2"
        // The dialog that opens takes the focus.
        onCloseAutoFocus={(event) => chosen.current && event.preventDefault()}
      >
        {BLOCKS.map(([kind, name]) => (
          <button
            key={kind}
            type="button"
            className={cn(TOOL, "justify-start")}
            onClick={() => {
              chosen.current = true;
              setOpen(false);
              onAsk(kind);
            }}
          >
            {name}
          </button>
        ))}
      </PopoverContent>
    </Popover>
  );
}

/** The rows and columns of the table the caret is in. Shown while the text has a table at all: a row
 * that appeared as the caret went in would move another cell under a pressed mouse, and select it. */
function TableTools({ editor, label }: { editor: Editor; label: string }) {
  const at = useEditorState({
    editor,
    selector: ({ editor: now }) => ({
      table: !!now.$node("table"),
      inside: now.isActive("table"),
    }),
  });
  if (!at.table) return null;
  const chain = () => editor.chain().focus();
  return (
    <Toolbar.Root
      aria-label={`Bảng: ${label}`}
      className="flex flex-wrap border-b border-border px-1"
    >
      {(
        [
          ["Thêm hàng", () => chain().addRowAfter().run()],
          ["Thêm cột", () => chain().addColumnAfter().run()],
          ["Xóa hàng", () => chain().deleteRow().run()],
          ["Xóa cột", () => chain().deleteColumn().run()],
          ["Xóa bảng", () => chain().deleteTable().run()],
        ] as const
      ).map(([name, act]) => (
        <Toolbar.Button key={name} className={TOOL} disabled={!at.inside} onClick={act}>
          {name}
        </Toolbar.Button>
      ))}
    </Toolbar.Root>
  );
}
