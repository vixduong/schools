import { type CommandProps, Mark, Node } from "@tiptap/core";
import Subscript from "@tiptap/extension-subscript";
import Superscript from "@tiptap/extension-superscript";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import { findWrapping } from "@tiptap/pm/transform";
import StarterKit from "@tiptap/starter-kit";
import { BAD_FORMULA, formulaBox, formulaHtml } from "@/components/content/formula";
import { BLOCK_ATTRIBUTES, isBlock, isKnownBlock, type Label, snapshotUrl } from "@/lib/blocks";
import { imageUrl, isTone, linkHost, type Profile, type Tone, TONES } from "@/lib/content";

/** A formula: its LaTeX, drawn by KaTeX. Copied out it is the LaTeX as text. */
const formula = (name: string, block: boolean) =>
  Node.create({
    name,
    group: block ? "block" : "inline",
    inline: !block,
    atom: true,
    addAttributes: () => ({
      latex: { default: "", parseHTML: (element) => element.getAttribute("data-latex") },
    }),
    parseHTML: () => [{ tag: `${block ? "div" : "span"}[data-latex]` }],
    renderHTML: ({ node }) => [
      block ? "div" : "span",
      { "data-latex": node.attrs.latex },
      String(node.attrs.latex),
    ],
    renderText: ({ node }) => String(node.attrs.latex),
    addNodeView:
      () =>
      ({ node }) => {
        const dom = document.createElement(block ? "div" : "span");
        const html = formulaHtml(node.attrs.latex, block);
        dom.className = formulaBox(block);
        if (html === null) {
          dom.classList.add("formula-bad");
          dom.textContent = `${BAD_FORMULA} ${node.attrs.latex}`;
        } else dom.innerHTML = html;
        return { dom };
      },
  });

const OURS = /^\/api\/content\/images\/(\d+)\/$/;

/** An uploaded picture by its id. Of a paste only a picture of ours is one. */
const Image = Node.create({
  name: "image",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes: () => ({ id: { default: 0 }, alt: { default: "" } }),
  parseHTML: () => [
    {
      tag: "img[src][alt]",
      getAttrs: (element) => {
        const id = OURS.exec(element.getAttribute("src") ?? "")?.[1];
        const alt = element.getAttribute("alt")?.trim();
        return id && alt ? { id: Number(id), alt } : false;
      },
    },
  ],
  renderHTML: ({ node }) => ["img", { src: imageUrl(node.attrs.id), alt: node.attrs.alt }],
});

/** The attributes that a figure carries, of this editor or of a page that shows it (`SubjectBlock`);
 * null where they are no block's. */
function attributesOf({ dataset: { block = "", attrs = "" } }: HTMLElement) {
  try {
    const read = JSON.parse(attrs);
    return isBlock(block) && isKnownBlock(block, read) ? read : null;
  } catch {
    return null;
  }
}

/** A subject block: its picture here, its source beside it so that it can be cut and pasted whole. */
const subjectBlock = (name: string) =>
  Node.create({
    name,
    group: "block",
    atom: true,
    draggable: true,
    addAttributes: () =>
      Object.fromEntries(
        // Not read each from the figure's own of that name, which nobody checked.
        Object.keys(BLOCK_ATTRIBUTES[name] ?? {}).map((key) => [
          key,
          { rendered: false, parseHTML: () => null },
        ]),
      ),
    parseHTML: () => [
      {
        tag: `figure[data-block="${name}"]`,
        priority: 60, // before the picture in it
        getAttrs: (element) => attributesOf(element) ?? false,
      },
    ],
    renderHTML: ({ node: { attrs } }) => {
      const labels: Label[] = attrs.labels ?? [];
      return [
        "figure",
        { "data-block": name, "data-attrs": JSON.stringify(attrs) },
        [
          "div",
          { class: "block-picture" },
          ["img", { src: snapshotUrl(name, attrs), alt: attrs.alt }],
          ...labels.map(({ x, y }, i) => [
            "span",
            { class: "block-mark", style: `left:${x * 100}%;top:${y * 100}%` },
            String(i + 1),
          ]),
        ],
        ...(labels.length ? [["ol", {}, ...labels.map(({ text }) => ["li", {}, text])]] : []),
      ];
    },
  });

/** No cell is merged or sized: a table's plugin needs the three, so they are always the defaults. */
const plainCell = {
  addAttributes: () => ({
    colspan: { default: 1, rendered: false, parseHTML: () => 1 },
    rowspan: { default: 1, rendered: false, parseHTML: () => 1 },
    colwidth: { default: null, rendered: false, parseHTML: () => null },
  }),
};

const STARTER = {
  blockquote: false,
  code: false,
  codeBlock: false,
  heading: false,
  horizontalRule: false,
  link: false,
  strike: false,
} as const;

/** What questions and lessons share. */
const common = [
  Subscript,
  Superscript,
  Table.configure({ renderWrapper: true }),
  TableRow.extend({ content: "(tableCell | tableHeader)+" }), // the server refuses an empty row
  TableCell.extend(plainCell),
  TableHeader.extend(plainCell),
  formula("mathInline", false),
  formula("mathBlock", true),
  Image,
  ...Object.keys(BLOCK_ATTRIBUTES).map(subjectBlock),
];

/** A lesson's document: headings and callouts are of a group of their own, so that no list, cell or
 * callout takes one (the server refuses it there). */
const LessonDoc = Node.create({
  name: "doc",
  topNode: true,
  content: "(block | lessonBlock)+",
});

const Heading = Node.create({
  name: "heading",
  group: "lessonBlock",
  content: "inline*",
  defining: true,
  addAttributes: () => ({ level: { default: 2, rendered: false } }),
  // The page's title is the first level.
  parseHTML: () => [
    { tag: "h1, h2", attrs: { level: 2 } },
    { tag: "h3, h4, h5, h6", attrs: { level: 3 } },
  ],
  renderHTML: ({ node }) => [`h${node.attrs.level}`, 0],
});

const Callout = Node.create({
  name: "callout",
  group: "lessonBlock",
  content: "block+",
  defining: true,
  addAttributes: () => ({ tone: { default: "note", rendered: false } }),
  parseHTML: () => [
    {
      tag: "div[data-callout]",
      getAttrs: (element) => {
        const tone = element.getAttribute("data-callout");
        return isTone(tone) && { tone };
      },
    },
  ],
  renderHTML: ({ node }) => [
    "div",
    { "data-callout": node.attrs.tone, "data-name": TONES[node.attrs.tone as Tone] },
    0,
  ],
});

/** A callout round the whole block the caret is in; another tone for the one it is in; or, of the
 * same tone, taken off. */
export const toggleCallout =
  (tone: Tone) =>
  ({ tr, state, dispatch }: CommandProps) => {
    const { $from, $to } = tr.selection;
    if ($from.depth === 0) return false;
    const around = $from.node(1);
    if (around.type.name === "callout") {
      if (!dispatch) return true;
      const range = tr.doc.resolve($from.start(1)).blockRange(tr.doc.resolve($from.end(1)));
      if (around.attrs.tone !== tone) tr.setNodeAttribute($from.before(1), "tone", tone);
      else if (range) tr.lift(range, 0);
      return true;
    }
    const last = $to.depth === 0 ? $to.pos : $to.after(1);
    const range = tr.doc.resolve($from.before(1)).blockRange(tr.doc.resolve(last));
    const callout = state.schema.nodes.callout;
    const wrapping = range && callout && findWrapping(range, callout, { tone });
    if (!wrapping) return false; // a heading is among them
    if (dispatch) tr.wrap(range, wrapping);
    return true;
  };

/** An address the server takes; typing after it is no part of it. */
const Link = Mark.create({
  name: "link",
  inclusive: false,
  addAttributes: () => ({ href: { default: "" } }),
  parseHTML: () => [
    {
      tag: "a[href]",
      getAttrs: (element) => {
        const href = element.getAttribute("href");
        return linkHost(href) ? { href } : false;
      },
    },
  ],
  renderHTML: ({ mark }) => ["a", { href: mark.attrs.href, title: mark.attrs.href }, 0],
});

/** The nodes and marks of `backend/content/schema.py`, and nothing else. */
export const extensions = {
  question: [StarterKit.configure(STARTER), ...common],
  lesson: [
    StarterKit.configure({ ...STARTER, document: false }),
    LessonDoc,
    ...common,
    Heading,
    Callout,
    Link,
  ],
};

const MATH = "math, .katex, mjx-container";
const HEADINGS = "h1, h2, h3, h4, h5, h6";
const CALLOUTS = "[data-callout]";
const LEFT_OUT: [selector: string, name: string][] = [
  ["img, svg, video, audio, canvas, iframe, object", "hình"],
  [MATH, "công thức"],
  ["a[href]", "liên kết"],
  [
    "[colspan]:not([colspan='1']), [rowspan]:not([rowspan='1'])",
    "ô gộp (kiểm tra lại các cột của bảng)",
  ],
  [HEADINGS, "cỡ chữ của đề mục"],
  [CALLOUTS, "khung"],
  ["s, strike, del", "chữ gạch ngang"],
];

/** Blank cells where a merged one reached, so that the others keep their columns. */
function splitMergedCells(table: HTMLTableElement) {
  const rows = [...table.rows];
  const blankLike = (cell: HTMLTableCellElement) =>
    document.createElement(cell.localName) as HTMLTableCellElement;
  // Across first: each blank reaches as far down as its cell, and down is then one column each.
  for (const cell of rows.flatMap((row) => [...row.cells]))
    for (let n = 1; n < cell.colSpan; n++) {
      const blank = blankLike(cell);
      blank.rowSpan = cell.rowSpan;
      cell.after(blank);
    }
  rows.forEach((row, r) =>
    [...row.cells].forEach((cell, column) => {
      for (const below of rows.slice(r + 1, r + cell.rowSpan))
        below.insertBefore(blankLike(cell), below.cells[column] ?? null);
    }),
  );
}

/** Pasted HTML as the editor may read it, and what of it the schema has no place for. Fonts and
 * colours are not named: every paste from Word has them. `inside`: it goes into a list, a table or a
 * callout. */
export function pasted(
  html: string,
  profile: Profile = "question",
  inside = false,
): { html: string; leftOut: string[] } {
  const { body } = new DOMParser().parseFromString(html, "text/html");
  const math = [...body.querySelectorAll(MATH)];
  // A drawn formula holds its text two or three times over: none is better than all.
  for (const element of math) element.replaceChildren();
  // A student's question shows a block without its source: its picture alone would be another thing.
  const ours = (figure: HTMLElement | null) => isBlock(figure?.dataset.block ?? "");
  const bare = [...body.querySelectorAll<HTMLElement>("figure[data-block]")].filter(
    (figure) => ours(figure) && !attributesOf(figure),
  );
  for (const figure of bare) figure.remove();
  const stays = (element: Element) =>
    OURS.test(element.getAttribute("src") ?? "") ||
    ours(element.closest<HTMLElement>("figure[data-block]")) ||
    (profile === "lesson" &&
      (element.matches(`${HEADINGS}, ${CALLOUTS}`)
        ? !inside && !element.parentElement?.closest(`li, td, th, ${CALLOUTS}`)
        : !!linkHost(element.getAttribute("href"))));
  const leftOut = LEFT_OUT.filter(([selector]) =>
    [...body.querySelectorAll(selector)].some((element) => !stays(element)),
  ).map(([, name]) => name);
  if (bare.length) leftOut.push("hình vẽ");
  // As they are they would break the table, list or callout they are in apart.
  const [lines = [], callouts = []] = [HEADINGS, CALLOUTS].map((selector) =>
    [...body.querySelectorAll(selector)].filter((element) => !stays(element)),
  );
  for (const heading of lines) {
    const line = document.createElement("p");
    line.append(...heading.childNodes);
    heading.replaceWith(line);
  }
  for (const callout of callouts) callout.replaceWith(...callout.childNodes);
  const tables = body.querySelectorAll("table");
  tables.forEach(splitMergedCells);
  const changed = bare.length || math.length || tables.length || lines.length || callouts.length;
  return { html: changed ? body.innerHTML : html, leftOut };
}
