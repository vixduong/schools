import { Node } from "@tiptap/core";
import Subscript from "@tiptap/extension-subscript";
import Superscript from "@tiptap/extension-superscript";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import StarterKit from "@tiptap/starter-kit";
import { BAD_FORMULA, formulaBox, formulaHtml } from "@/components/content/formula";
import { imageUrl } from "@/lib/content";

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

/** No cell is merged or sized: a table's plugin needs the three, so they are always the defaults. */
const plainCell = {
  addAttributes: () => ({
    colspan: { default: 1, rendered: false, parseHTML: () => 1 },
    rowspan: { default: 1, rendered: false, parseHTML: () => 1 },
    colwidth: { default: null, rendered: false, parseHTML: () => null },
  }),
};

/** The nodes and marks of `backend/content/schema.py`, and nothing else. */
export const extensions = [
  StarterKit.configure({
    blockquote: false,
    code: false,
    codeBlock: false,
    heading: false,
    horizontalRule: false,
    link: false,
    strike: false,
  }),
  Subscript,
  Superscript,
  Table,
  TableRow.extend({ content: "(tableCell | tableHeader)+" }), // the server refuses an empty row
  TableCell.extend(plainCell),
  TableHeader.extend(plainCell),
  formula("mathInline", false),
  formula("mathBlock", true),
  Image,
];

const MATH = "math, .katex, mjx-container";
const LEFT_OUT: [selector: string, name: string][] = [
  ["img, svg, video, audio, canvas, iframe, object", "hình"],
  [MATH, "công thức"],
  ["a[href]", "liên kết"],
  [
    "[colspan]:not([colspan='1']), [rowspan]:not([rowspan='1'])",
    "ô gộp (kiểm tra lại các cột của bảng)",
  ],
  ["h1, h2, h3, h4, h5, h6", "cỡ chữ của đề mục"],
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
 * colours are not named: every paste from Word has them. */
export function pasted(html: string): { html: string; leftOut: string[] } {
  const { body } = new DOMParser().parseFromString(html, "text/html");
  const math = [...body.querySelectorAll(MATH)];
  // A drawn formula holds its text two or three times over: none is better than all.
  for (const element of math) element.replaceChildren();
  const leftOut = LEFT_OUT.filter(([selector]) =>
    [...body.querySelectorAll(selector)].some(
      (element) => !OURS.test(element.getAttribute("src") ?? ""),
    ),
  ).map(([, name]) => name);
  const tables = body.querySelectorAll("table");
  tables.forEach(splitMergedCells);
  return { html: math.length || tables.length ? body.innerHTML : html, leftOut };
}
