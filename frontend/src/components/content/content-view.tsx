import { Formula } from "@/components/content/formula";
import { type ContentDocument, type ContentNode, imageUrl, isKnown } from "@/lib/content";
import { cn } from "@/lib/utils";

const TAGS: Record<string, "p" | "ul" | "ol" | "li" | "tr" | "th" | "td"> = {
  paragraph: "p",
  bulletList: "ul",
  orderedList: "ol",
  listItem: "li",
  tableRow: "tr",
  tableHeader: "th",
  tableCell: "td",
};
const MARK_TAGS: Record<string, "strong" | "em" | "u" | "sub" | "sup"> = {
  bold: "strong",
  italic: "em",
  underline: "u",
  subscript: "sub",
  superscript: "sup",
};

/** Rich content to read, as React elements of the allow-list (`isKnown`). What it does not know it
 * shows none of: a question with a part missing would ask something else. */
export function ContentView({
  document,
  className,
}: {
  document: ContentDocument;
  className?: string;
}) {
  if (!isKnown(document))
    return (
      <p className="italic text-ink-3">
        Nội dung này không hiển thị được. Tải lại trang để thử lại.
      </p>
    );
  return <div className={cn("content", className)}>{children(document)}</div>;
}

const children = (node: ContentNode) =>
  // Nothing moves within a document that is read: the place is the key.
  node.content?.map((child, i) => <Node key={i} node={child} />);

function Node({ node }: { node: ContentNode }) {
  const inner = <Unmarked node={node} />;
  return (node.marks ?? []).reduce((marked, { type }) => {
    const Mark = MARK_TAGS[type] ?? "span";
    return <Mark>{marked}</Mark>;
  }, inner);
}

function Unmarked({ node }: { node: ContentNode }) {
  switch (node.type) {
    case "text":
      return node.text;
    case "hardBreak":
      return <br />;
    case "mathInline":
    case "mathBlock":
      return <Formula latex={String(node.attrs?.latex)} block={node.type === "mathBlock"} />;
    case "image":
      return (
        <img src={imageUrl(Number(node.attrs?.id))} alt={String(node.attrs?.alt)} loading="lazy" />
      );
    case "table":
      return (
        <table>
          <tbody>{children(node)}</tbody>
        </table>
      );
  }
  const Tag = TAGS[node.type] ?? "div";
  return <Tag>{children(node)}</Tag>;
}
