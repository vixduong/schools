import katex from "katex";
import "katex/contrib/mhchem";
import "katex/dist/katex.min.css";
import { useMemo } from "react";
import { cn } from "@/lib/utils";
import "./content.css";

export const BAD_FORMULA = "Công thức viết chưa đúng:";

/** KaTeX writes what it cannot read, or will not trust, in this colour; nobody sees it. */
const REFUSED = "#cc0001";

/** `maxSize` caps no size below zero, nor lines piled up: `\raisebox{-9999em}{x}` makes a box
 * 190,000 px high. */
const MAX_HEIGHT_EM = 100;
/** The vertical lengths KaTeX writes in styles (`margin-top` and `min-height` among them). Not the
 * strut alone: `\smash` and `\\[-9999em]` leave it small. */
const LENGTHS = /(?:height|top|bottom|vertical-align):-?([\d.]+(?:e\+\d+)?)em/g;

/** The largest length of each line of the formula, added up. */
const tooHigh = (html: string) =>
  html
    .split("katex-newline")
    .reduce(
      (sum, line) => sum + Math.max(0, ...[...line.matchAll(LENGTHS)].map((m) => Number(m[1]))),
      0,
    ) > MAX_HEIGHT_EM;

/** KaTeX's HTML of a formula, or null when it cannot be read, is pages high, or asks for a link, a
 * picture or a style. The server refuses those three too; this is the second of the two locks. */
export function formulaHtml(latex: string, block: boolean): string | null {
  try {
    const html = katex.renderToString(latex, {
      displayMode: block,
      throwOnError: false,
      errorColor: REFUSED,
      trust: false,
      maxSize: 20,
      maxExpand: 1000,
      strict: "ignore", // Vietnamese letters in a formula are no mistake
    });
    return html.includes(REFUSED) || tooHigh(html) ? null : html;
  } catch {
    return null; // not a mistake KaTeX knows, such as braces nested past the stack
  }
}

/** The box a formula is drawn in; `content.css` keeps what it draws inside. */
export const formulaBox = (block: boolean) => (block ? "formula-block" : "formula");

export function Formula({ latex, block }: { latex: string; block: boolean }) {
  const html = useMemo(() => formulaHtml(latex, block), [latex, block]);
  const Box = block ? "div" : "span";
  if (html === null)
    return (
      <Box className={cn(formulaBox(block), "formula-bad")}>
        {BAD_FORMULA} {latex}
      </Box>
    );
  return <Box className={formulaBox(block)} dangerouslySetInnerHTML={{ __html: html }} />;
}
