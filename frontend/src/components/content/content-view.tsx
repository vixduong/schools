import { createContext, type ReactNode, useContext, useEffect, useRef } from "react";
import { Formula } from "@/components/content/formula";
import { SubjectBlock } from "@/components/content/subject-block";
import { isBlock } from "@/lib/blocks";
import {
  type ContentDocument,
  type ContentNode,
  imageUrl,
  isKnown,
  linkHost,
  type Profile,
  type Tone,
  TONES,
} from "@/lib/content";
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

const SCROLLS = ".tableWrapper, .formula-block, p:has(.formula)"; // each alone (`content.css`)

/** Chrome and Firefox let the keyboard into a box that scrolls, Safari only into one with a
 * tabindex. It has one while it is too wide: else every formula would be a stop on the way. */
function useScrollStops(document: ContentDocument) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const boxes = [...(root.current?.querySelectorAll<HTMLElement>(SCROLLS) ?? [])];
    // In an option's label a press on such a box would no longer choose the option.
    if (boxes.length === 0 || root.current?.closest("label")) return;
    const mark = () => {
      for (const box of boxes)
        if (box.scrollWidth > box.clientWidth) box.tabIndex = 0;
        else box.removeAttribute("tabindex");
    };
    mark();
    const sizes = new ResizeObserver(mark);
    for (const box of boxes) sizes.observe(box);
    return () => sizes.disconnect();
  }, [document]);
  return root;
}

/** Whether a block may be opened. In a question it is display only, so a test loads no library. */
const Opened = createContext(false);

/** In place of a document that this page does not know. */
export const NotShown = () => (
  <p className="italic text-ink-3">Nội dung này không hiển thị được. Tải lại trang để thử lại.</p>
);

/** Rich content to read, as React elements of the allow-list (`isKnown`). What it does not know it
 * shows none of: a question with a part missing would ask something else. */
export function ContentView({
  document,
  profile,
  className,
}: {
  document: ContentDocument;
  profile?: Profile;
  className?: string;
}) {
  const root = useScrollStops(document);
  if (!isKnown(document, profile, true)) return <NotShown />;
  return (
    <Opened value={profile === "lesson"}>
      <div ref={root} className={cn("content", className)}>
        {children(document)}
      </div>
    </Opened>
  );
}

const headingId = (place: number) => `section-${place}`;

/** The headings of a lesson, each leading to its place in the `ContentView` on the same page. */
export function ContentOutline({ document }: { document: ContentDocument }) {
  const headings = (document.content ?? []).flatMap((node, place) =>
    node.type === "heading" ? [{ node, place }] : [],
  );
  if (headings.length < 2 || !isKnown(document, "lesson")) return null;
  return (
    <nav aria-label="Các phần của bài">
      <ol className="grid">
        {headings.map(({ node, place }) => (
          <li key={place} className={cn(node.attrs?.level === 3 && "pl-5 text-sm")}>
            <a
              href={`#${headingId(place)}`}
              className="inline-block py-1 underline underline-offset-4"
            >
              {/* Not `children`: a link in the heading would be a link in this one. */}
              {node.content?.map((child, i) => (
                <Node key={i} node={child} place={i} />
              ))}
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}

const hrefOf = (node?: ContentNode) =>
  node?.marks?.find((mark) => mark.type === "link")?.attrs?.href;

function children(node: ContentNode) {
  const all = node.content ?? [];
  const shown: ReactNode[] = [];
  for (let i = 0; i < all.length; i++) {
    // Nothing moves within a document that is read: the place is the key.
    const start = i;
    const inner = [<Node key={i} node={all[i] as ContentNode} place={i} />];
    const href = hrefOf(all[i]);
    const host = linkHost(href);
    if (!host) {
      shown.push(inner);
      continue;
    }
    // Words of one link that are marked differently are nodes apart: one link, one host.
    while (hrefOf(all[i + 1]) === href) {
      i++;
      inner.push(<Node key={i} node={all[i] as ContentNode} place={i} />);
    }
    shown.push(
      <span key={`link-${start}`}>
        <a href={String(href)} target="_blank" rel="noopener noreferrer nofollow">
          {inner}
        </a>{" "}
        ({host})
      </span>,
    );
  }
  return shown;
}

function Node({ node, place }: { node: ContentNode; place: number }) {
  const inner = <Unmarked node={node} place={place} />;
  return (node.marks ?? []).reduce((marked, { type }) => {
    const Mark = MARK_TAGS[type];
    return Mark ? <Mark>{marked}</Mark> : marked; // a link is drawn round all its nodes
  }, inner);
}

function Unmarked({ node, place }: { node: ContentNode; place: number }) {
  const opened = useContext(Opened);
  if (isBlock(node.type))
    return <SubjectBlock type={node.type} attrs={node.attrs ?? {}} opened={opened} />;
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
        <div className="tableWrapper">
          <table>
            <tbody>{children(node)}</tbody>
          </table>
        </div>
      );
    case "heading": {
      const Heading = node.attrs?.level === 2 ? "h2" : "h3";
      return <Heading id={headingId(place)}>{children(node)}</Heading>;
    }
    case "callout": {
      const tone = node.attrs?.tone as Tone;
      return (
        <div role="note" aria-label={TONES[tone]} data-callout={tone} data-name={TONES[tone]}>
          {children(node)}
        </div>
      );
    }
  }
  const Tag = TAGS[node.type] ?? "div";
  return <Tag>{children(node)}</Tag>;
}
