import katex from "katex";
import "katex/contrib/mhchem";
import "katex/dist/katex.min.css";
import { useMemo } from "react";
import { cn } from "@/lib/utils";
import "./content.css";

export const BAD_FORMULA = "Công thức viết chưa đúng:";

/** KaTeX writes what it cannot read, or will not trust, in this colour; nobody sees it. */
const REFUSED = "#cc0001";

/** KaTeX's HTML of a formula, or null when it cannot be read or asks for a link, a picture or a
 * style. The server refuses those too; this is the second of the two locks. */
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
    return html.includes(REFUSED) ? null : html;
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
