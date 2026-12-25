// Formulas for a PDF and a Word file, by the KaTeX of the screen: reads [[latex, block], ...] on
// stdin and answers a list with, for each, {html, tex} or null for one the screen would not show.
// Run by exports/formulas.py under Node's permission model: this folder is all it can read.
const fs = require("node:fs");
const path = require("node:path");
const katex = require("./katex.min.js");

const macros = {};
const define = katex.__defineMacro;
katex.__defineMacro = (name, body) => {
  macros[name] = body;
  define(name, body);
};
const mhchem = { exports: {} };
new Function("module", "exports", "require", fs.readFileSync(path.join(__dirname, "mhchem.min.js"), "utf8"))(
  mhchem,
  mhchem.exports,
  () => katex,
);

// KaTeX takes an accented letter apart unless it knows it: "ố" would be an "ô" with an acute beside
// it, and in a formula "ú" an italic one. As symbols of their own they are drawn whole, by our font.
for (let code = 0xc0; code <= 0x1eff; code++) {
  const letter = String.fromCharCode(code);
  if (/\p{Script=Latin}/u.test(letter) && letter.normalize("NFD") !== letter)
    for (const mode of ["math", "text"])
      katex.__defineSymbol(mode, "main", "textord", letter, letter);
}

// These, the limits and `tooHigh` as frontend/src/components/content/formula.tsx has them.
const REFUSED = "#cc0001";
const MAX_HEIGHT_EM = 100;
const LENGTHS = /(?:height|top|bottom|vertical-align):-?([\d.]+(?:e\+\d+)?)em/g;

const tooHigh = (html) =>
  html
    .split("katex-newline")
    .reduce(
      (sum, line) => sum + Math.max(0, ...[...line.matchAll(LENGTHS)].map((m) => Number(m[1]))),
      0,
    ) > MAX_HEIGHT_EM;

function draw(latex, block) {
  try {
    const html = katex.renderToString(latex, {
      displayMode: block,
      output: "html",
      throwOnError: false,
      errorColor: REFUSED,
      trust: false,
      maxSize: 20,
      maxExpand: 1000,
      strict: "ignore",
    });
    return html.includes(REFUSED) || tooHigh(html) ? null : html;
  } catch {
    return null;
  }
}

/** Where the argument that starts at `at` ends: past the `end` that closes it. */
function closed(tex, at, end) {
  for (let depth = 0; at < tex.length; at++) {
    if (tex[at] === "\\") at++;
    else if (depth === 0 && tex[at] === end) return at + 1;
    else if (tex[at] === "{") depth++;
    else if (tex[at] === "}") depth--;
  }
  return at + 1;
}

/** `tex` with each `command[option]{argument}` of a name in `commands` made what its function
 * answers to (argument, option). `strict`: throws for one that is not `command{argument}`, where
 * KaTeX takes the next letter as the argument, a "[" too. */
function replaced(tex, commands, strict = false) {
  let made = "";
  for (let at = 0; at < tex.length; ) {
    const [token, name = ""] = /^\\([a-zA-Z]+\*?|[^])?/.exec(tex.slice(at)) ?? [tex[at]];
    at += token.length;
    let start = at;
    let option = "";
    if (Object.hasOwn(commands, name) && tex[start] === "[") {
      start = closed(tex, start + 1, "]");
      option = tex.slice(at + 1, start - 1);
    }
    const braced = /^\s*\{/.test(tex.slice(start));
    if (strict && Object.hasOwn(commands, name) && (start !== at || !braced)) throw new Error(name);
    if (!Object.hasOwn(commands, name) || !braced) {
      made += token;
      continue;
    }
    start = tex.indexOf("{", start) + 1;
    at = closed(tex, start, "}");
    made += commands[name](tex.slice(start, at - 1), option);
  }
  return made;
}

const UNSEEN = "\0"; // where a box was that only holds a place on the screen
const NO_BASE = `{${UNSEEN}}`;
/** An arrow that Word's converter knows only without the words over and under it. */
const arrow = (symbol) => (over, under) => {
  const below = under ? `\\underset{${plain(under)}}{${symbol}}` : symbol;
  return over ? `\\overset{${plain(over)}}{${below}}` : `{${below}}`;
};
const alone = (inside) => `{${plain(inside)}}`;
const PLACED = {
  vphantom: () => UNSEEN,
  hphantom: () => UNSEEN,
  smash: alone,
  mathllap: alone,
  xrightarrow: arrow("\\longrightarrow"),
  xleftarrow: arrow("\\longleftarrow"),
  xrightleftharpoons: arrow("\\rightleftharpoons"),
  xrightleftarrows: arrow("\\rightleftarrows"),
  xleftrightarrow: arrow("\\leftrightarrow"),
};
const plain = (tex) => replaced(tex, PLACED);

/** What mhchem makes of its text, without what only places it on a screen: a small number belongs
 * to the symbol before it, and one before its symbol (an isotope's) to nothing. */
function chemistry(name, text) {
  const token = { text, loc: { start: 0, end: text.length } };
  const tex = plain(macros[name]({ consumeArgs: () => [[token]] }))
    .replaceAll(`${NO_BASE}^{${UNSEEN}}_{${UNSEEN}}${NO_BASE}`, "{}")
    .replaceAll(NO_BASE, "")
    .replaceAll(UNSEEN, "")
    .replace(/\\mathchoice\{\\textstyle(.+?)\}(?:\{\1\}){3}/g, "{$1}")
    .replaceAll("\\mskip2mu", "\\,")
    .replace(/\\mkern\d+mu/g, "\\ ");
  return `{${tex}}`;
}

// The lines between the rows and columns of an array.
const LINES = /\\h(?:dash)?line(?![a-zA-Z])|\\begin\s*\{d?array\}\s*\{[^{}]*[|:]/;

/** Word's converter knows no mhchem, and leaves a tag and the lines of an array out without a word:
 * the first two are written another way, for the third there is none. Null: print the source. */
function spelledOut(latex) {
  if (LINES.test(latex)) return null;
  try {
    const tex = replaced(
      latex,
      { ce: (text) => chemistry("\\ce", text), pu: (text) => chemistry("\\pu", text) },
      true,
    );
    const tags = {
      tag: (text) => `\\qquad\\text{(${text})}`,
      "tag*": (text) => `\\qquad\\text{${text}}`,
    };
    return replaced(tex, tags, true);
  } catch {
    return null;
  }
}

const asked = JSON.parse(fs.readFileSync(0, "utf8"));
const answer = asked.map(([sent, block]) => {
  const latex = sent.normalize("NFC");
  const html = draw(latex, block);
  // The lines of \cancel have their colour from the page's CSS, which a renderer of ours may not.
  return html && { html: html.replaceAll("<line ", '<line stroke="currentColor" '), tex: spelledOut(latex) };
});
process.stdout.write(JSON.stringify(answer));
