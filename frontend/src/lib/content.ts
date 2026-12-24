/** Rich content as the server keeps it (`backend/content/schema.py`, ADR 0005): JSON of listed nodes
 * and marks, never HTML. */
export type ContentNode = {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string }[];
  content?: ContentNode[];
};
export type ContentDocument = ContentNode & { v: number };

export const MAX_LATEX_LENGTH = 2000;

/** Every node, with the attributes it must have. */
const NODES: Record<string, Record<string, "string" | "number">> = {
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
};
const MARKS = new Set(["bold", "italic", "underline", "subscript", "superscript"]);

export const imageUrl = (id: number) => `/api/content/images/${id}/`;

export const blankDocument = (): ContentDocument => ({
  v: 1,
  type: "doc",
  content: [{ type: "paragraph" }],
});

/** Everything in it is on the list; otherwise it was written by a newer version of this page. */
export function isKnown(node: ContentNode): boolean {
  return (
    Object.hasOwn(NODES, node.type) &&
    Object.entries(NODES[node.type] ?? {}).every(
      ([name, type]) => typeof node.attrs?.[name] === type,
    ) &&
    (node.marks ?? []).every((mark) => MARKS.has(mark.type)) &&
    (node.content ?? []).every(isKnown)
  );
}

/** With the listed attributes only, always in one order, so that two can be compared as text. */
function cleaned({ type, text, attrs, marks, content }: ContentNode): ContentNode {
  const names = Object.keys(NODES[type] ?? {});
  return {
    type,
    ...(names.length > 0 && { attrs: Object.fromEntries(names.map((n) => [n, attrs?.[n]])) }),
    ...(text !== undefined && { text }),
    ...(marks?.length && { marks: marks.map((mark) => ({ type: mark.type })) }),
    ...(content?.length && { content: content.map(cleaned) }),
  };
}

/** The document to send of what the editor holds: the server refuses Tiptap's own attributes, and
 * the empty lines the editor keeps at the end are not content. */
export function toDocument(root: ContentNode): ContentDocument {
  const content = (root.content ?? []).map(cleaned);
  while (content.length > 1 && content.at(-1)?.type === "paragraph" && !content.at(-1)?.content)
    content.pop();
  return { v: 1, type: "doc", content };
}

/** The text and the LaTeX, on one line. */
export const plainText = (node: ContentNode): string =>
  (node.text ?? String(node.attrs?.latex ?? "")) + (node.content ?? []).map(plainText).join(" ");

export const isEmpty = (node: ContentNode): boolean =>
  !plainText(node).trim() && !JSON.stringify(node).includes('"type":"image"');
