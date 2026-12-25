import { BLOCK_ATTRIBUTES, isBlock, isKnownBlock, isShownBlock, storedUrl } from "@/lib/blocks";

/** Rich content as the server keeps it (`backend/content/schema.py`, ADR 0005): JSON of listed nodes
 * and marks, never HTML. */
export type ContentNode = {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  content?: ContentNode[];
};
export type ContentDocument = ContentNode & { v: number };

export const MAX_LATEX_LENGTH = 2000;
export const MAX_LINK_LENGTH = 2000;

/** What one use of rich content may hold, as the server's `PROFILES`. */
export type Profile = "question" | "lesson";

/** Every node, with the attributes it must have. */
const NODES: Record<string, Record<string, string>> = {
  doc: {},
  paragraph: {},
  text: {},
  hardBreak: {},
  bulletList: {},
  orderedList: {},
  listItem: {},
  table: {},
  tableRow: {},
  tableHeader: {},
  tableCell: {},
  mathInline: { latex: "string" },
  mathBlock: { latex: "string" },
  image: { id: "number", alt: "string" },
  heading: { level: "number" },
  callout: { tone: "string" },
  ...BLOCK_ATTRIBUTES,
};
const MARKS = new Set(["bold", "italic", "underline", "subscript", "superscript"]);

/** The kinds of callout, as they are named to the reader. */
export const TONES = { note: "Ghi chú", example: "Ví dụ", remember: "Ghi nhớ" };
export type Tone = keyof typeof TONES;
export const isTone = (value: unknown): value is Tone =>
  typeof value === "string" && Object.hasOwn(TONES, value);

// `_check_link` of the server: a host that is the one the browser opens, and nothing hidden.
const LINK =
  /^https:\/\/([\p{L}\p{N}][\p{L}\p{N}_-]*(?:\.[\p{L}\p{N}_-]+)*(?::(\d{1,5}))?)(?:[/?#].*)?$/u;
const HIDDEN = /[\\\p{C}\p{Z}\u{115f}\u{1160}\u{3164}\u{ffa0}]/u;
/** The host of an address as it is written, or undefined when it is none to link to. */
export function linkHost(href: unknown): string | undefined {
  if (typeof href !== "string" || href.length > MAX_LINK_LENGTH || HIDDEN.test(href))
    return undefined;
  const [, host, port = "0"] = LINK.exec(href) ?? [];
  return Number(port) > 65535 ? undefined : host;
}

export const imageUrl = (id: number) => storedUrl("images", id);

export const blankDocument = (): ContentDocument => ({
  v: 1,
  type: "doc",
  content: [{ type: "paragraph" }],
});

/** What only a lesson holds. A link's address is judged where it is drawn. */
const isLessons = ({ type, attrs }: ContentNode) =>
  type === "heading"
    ? attrs?.level === 2 || attrs?.level === 3
    : type === "callout" && isTone(attrs?.tone);

/** Everything in it is on the list; otherwise it was written by a newer version of this page.
 * `toRead`: a question's block may come without its source, which is never to be edited. */
export function isKnown(node: ContentNode, profile: Profile = "question", toRead = false): boolean {
  const lesson = profile === "lesson";
  const { type, attrs } = node;
  return (
    Object.hasOwn(NODES, node.type) &&
    (!["heading", "callout"].includes(node.type) || (lesson && isLessons(node))) &&
    (isBlock(type)
      ? (toRead && !lesson ? isShownBlock : isKnownBlock)(type, attrs)
      : Object.entries(NODES[type] ?? {}).every(([name, of]) => typeof attrs?.[name] === of)) &&
    (node.marks ?? []).every(
      (mark) =>
        MARKS.has(mark.type) ||
        (lesson && mark.type === "link" && typeof mark.attrs?.href === "string"),
    ) &&
    (node.content ?? []).every((child) => isKnown(child, profile, toRead))
  );
}

/** A block's source with its keys in one order: the database gives them back in its own. */
function ordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(ordered);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, inner]) => [key, ordered(inner)]),
  );
}

/** With the listed attributes only, always in one order, so that two can be compared as text. */
function cleaned({ type, text, attrs, marks, content }: ContentNode): ContentNode {
  // The editor holds null for what a block may be without.
  const names = Object.keys(NODES[type] ?? {}).filter((name) => attrs?.[name] != null);
  return {
    type,
    ...(names.length > 0 && {
      attrs: Object.fromEntries(names.map((n) => [n, ordered(attrs?.[n])])),
    }),
    ...(text !== undefined && { text }),
    ...(marks?.length && {
      marks: marks.map((mark) => ({
        type: mark.type,
        ...(mark.type === "link" && { attrs: { href: mark.attrs?.href } }),
      })),
    }),
    ...(content?.length && { content: content.map(cleaned) }),
  };
}

/** The document to send of what the editor holds: the server refuses Tiptap's own attributes and a
 * heading of nothing, and the empty lines the editor keeps at the end are not content. */
export function toDocument(root: ContentNode): ContentDocument {
  const content = (root.content ?? [])
    .map(cleaned)
    .filter((node) => node.type !== "heading" || node.content);
  if (content.length === 0) return blankDocument();
  while (content.length > 1 && content.at(-1)?.type === "paragraph" && !content.at(-1)?.content)
    content.pop();
  return { v: 1, type: "doc", content };
}

/** The text and the LaTeX, on one line. */
export const plainText = (node: ContentNode): string =>
  (node.text ?? String(node.attrs?.latex ?? "")) + (node.content ?? []).map(plainText).join(" ");

const hasPicture = ({ type, content }: ContentNode): boolean =>
  type === "image" || isBlock(type) || (content ?? []).some(hasPicture);
export const isEmpty = (node: ContentNode): boolean => !plainText(node).trim() && !hasPicture(node);
