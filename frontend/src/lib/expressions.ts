/** The function of a board's graph: the grammar of `backend/content/expressions.py`, read here once
 * more. It becomes a closure and never a string that a library reads as code.
 *
 *     sum      = product { ("+" | "-") product }
 *     product  = signed { ("*" | "/") signed }
 *     signed   = "-" signed | power
 *     power    = atom [ "^" signed ]
 *     atom     = number | "x" | slider | function "(" sum ")" | "(" sum ")" */

/** Its value at `x`; NaN where any step is not finite. `slider` gives a slider's value now. */
export type Compiled = (x: number, slider: (id: string) => number) => number;

const FUNCTIONS = new Map<string, (value: number) => number>([
  ["sin", Math.sin],
  ["cos", Math.cos],
  ["tan", Math.tan],
  ["sqrt", Math.sqrt],
  ["abs", Math.abs],
  ["ln", Math.log],
  ["log", Math.log10],
  ["exp", Math.exp],
]);
const OPERATORS: Record<string, (a: number, b: number) => number> = {
  "+": (a, b) => a + b,
  "-": (a, b) => a - b,
  "*": (a, b) => a * b,
  "/": (a, b) => a / b,
  "^": (a, b) => (Number.isNaN(b) ? b : a ** b), // where `a` is NaN: `step`
};
/** No element of a board has one of these as its id. */
export const RESERVED: ReadonlySet<string> = new Set(["x", ...FUNCTIONS.keys()]);
export const MAX_EXPRESSION_LENGTH = 200;
const MAX_DEPTH = 20;
const TOKEN = / *(?:([0-9]+(?:\.[0-9]+)?)|([A-Za-z][A-Za-z0-9]*|[-+*/^()]))/y;

class Refused extends Error {}

const finite = (value: number) => (Number.isFinite(value) ? value : Number.NaN);
const step =
  (operator: string, left: Compiled, right: Compiled): Compiled =>
  (x, slider) => {
    const a = left(x, slider);
    // JavaScript's NaN ** 0 is 1.
    return Number.isNaN(a) ? a : finite(OPERATORS[operator]?.(a, right(x, slider)) ?? Number.NaN);
  };

/** What the text says, or null when it is not of the grammar; `sliders` are the ids it may name
 * beside `x`. */
export function compile(text: string, sliders: ReadonlySet<string>): Compiled | null {
  if (text.length > MAX_EXPRESSION_LENGTH) return null;
  const tokens: string[] = [];
  const written = text.replace(/ +$/, "");
  TOKEN.lastIndex = 0;
  for (let at = 0; at < written.length; at = TOKEN.lastIndex) {
    const found = TOKEN.exec(written);
    if (!found) return null;
    tokens.push(found[1] ?? found[2] ?? "");
  }
  let next = 0;
  const take = (...symbols: string[]) =>
    symbols.includes(tokens[next] ?? "") ? tokens[next++] : undefined;

  function sum(depth: number): Compiled {
    if (depth > MAX_DEPTH) throw new Refused();
    let left = product(depth);
    for (let sign = take("+", "-"); sign; sign = take("+", "-"))
      left = step(sign, left, product(depth));
    return left;
  }
  function product(depth: number): Compiled {
    let left = signed(depth);
    for (let sign = take("*", "/"); sign; sign = take("*", "/"))
      left = step(sign, left, signed(depth));
    return left;
  }
  function signed(depth: number): Compiled {
    if (depth > MAX_DEPTH) throw new Refused();
    if (take("-")) {
      const inner = signed(depth + 1);
      return (x, slider) => -inner(x, slider);
    }
    const left = atom(depth);
    return take("^") ? step("^", left, signed(depth + 1)) : left;
  }
  function atom(depth: number): Compiled {
    const token = tokens[next++] ?? "";
    if (/^[0-9]/.test(token)) {
      const value = Number(token);
      return () => value;
    }
    if (token === "x") return (x) => x;
    if (sliders.has(token)) return (_, slider) => slider(token);
    const named = FUNCTIONS.get(token);
    if (token !== "(" && !(named && take("("))) throw new Refused();
    const inner = sum(depth + 1);
    if (!take(")")) throw new Refused();
    return named ? (x, slider) => finite(named(inner(x, slider))) : inner;
  }

  try {
    const read = sum(0);
    return next === tokens.length ? read : null;
  } catch (error) {
    if (error instanceof Refused) return null;
    throw error;
  }
}
