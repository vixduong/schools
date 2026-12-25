import { compile, RESERVED } from "@/lib/expressions";

/** Subject blocks as the server keeps them (`backend/content/blocks.py`): a node with its source and
 * its picture, which is shown first and stays when the library cannot be loaded. */

type Common = { id: string; label: string; color: BoardColor };
export type BoardElement = Common &
  (
    | { kind: "point" | "text"; x: number; y: number }
    | { kind: "line" | "segment" | "vector"; from: string; to: string }
    | { kind: "circle"; center: string; through: string }
    | { kind: "polygon"; points: string[] }
    | { kind: "function"; expression: string }
    | {
        kind: "slider";
        x1: number;
        y1: number;
        x2: number;
        y2: number;
        min: number;
        start: number;
        max: number;
      }
  );
export type BoardKind = BoardElement["kind"];
export type Board = {
  /** The upper left corner, then the lower right one. */
  box: [number, number, number, number];
  axis: boolean;
  grid: boolean;
  elements: BoardElement[];
};
export type Label = { x: number; y: number; text: string };

/** Light tokens of `styles/tokens.css`, written out: a picture has no tokens, and is on paper in
 * dark mode too. */
export const PAPER = "#fefcf7";
export const COLORS = {
  ink: "#332219",
  muted: "#6b5648",
  accent: "#433889",
  error: "#b71a18",
  success: "#206b38",
};
export type BoardColor = keyof typeof COLORS;

export const MAX_ELEMENTS = 100;
export const MAX_LABELS = 30;
export const MAX_ALT_LENGTH = 500;
const MAX_NUMBER = 1e6;
const MAX_LABEL_LENGTH = 100;

const POINT = { x: "number", y: "number" };
const PAIR = { from: "string", to: "string" };
/** What each kind has beside its id, label and colour. */
const KEYS: Record<BoardKind, Record<string, string>> = {
  point: POINT,
  text: POINT,
  line: PAIR,
  segment: PAIR,
  vector: PAIR,
  circle: { center: "string", through: "string" },
  polygon: { points: "object" },
  function: { expression: "string" },
  slider: {
    x1: "number",
    y1: "number",
    x2: "number",
    y2: "number",
    min: "number",
    start: "number",
    max: "number",
  },
};
/** The keys of a kind that name a point. */
export const PARENTS: Partial<Record<BoardKind, string[]>> = {
  line: ["from", "to"],
  segment: ["from", "to"],
  vector: ["from", "to"],
  circle: ["center", "through"],
};

type Attributes = Record<string, unknown>;
const isObject = (value: unknown): value is Attributes =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const listOf = (value: unknown, of: string) =>
  Array.isArray(value) && value.every((one) => typeof one === of);
/** `value` has each of these keys with a value of that type. */
const has = (value: unknown, keys: Record<string, string>): value is Attributes =>
  isObject(value) && Object.entries(keys).every(([name, type]) => typeof value[name] === type);

const isElement = (value: unknown) =>
  has(value, { id: "string", kind: "string", label: "string", color: "string" }) &&
  Object.hasOwn(COLORS, value.color as string) &&
  Object.hasOwn(KEYS, value.kind as string) &&
  has(value, KEYS[value.kind as BoardKind]) &&
  (value.kind !== "polygon" || listOf(value.points, "string"));

const isBoard = (value: unknown) =>
  has(value, { axis: "boolean", grid: "boolean" }) &&
  listOf(value.box, "number") &&
  (value.box as number[]).length === 4 &&
  Array.isArray(value.elements) &&
  value.elements.every(isElement);

/** Each block with its attributes, in the order they are sent. */
export const BLOCK_ATTRIBUTES: Record<string, Record<string, string>> = {
  board: { v: "number", spec: "object", alt: "string", snapshot: "number" },
  molecule: { v: "number", ket: "object", molfile: "string", alt: "string", snapshot: "number" },
  molecule3d: {
    v: "number",
    file: "number",
    format: "string",
    style: "string",
    spin: "boolean",
    alt: "string",
    snapshot: "number",
  },
  labelledImage: { v: "number", image: "number", labels: "object", alt: "string" },
};
export const isBlock = (type: string) => Object.hasOwn(BLOCK_ATTRIBUTES, type);

/** What each block draws with; their names as they are shown. */
export const STYLES = { stick: "Que", sphere: "Quả cầu", cartoon: "Dải (protein)" };
export type MoleculeStyle = keyof typeof STYLES;
export type MoleculeFormat = "pdb" | "sdf";

/** A block of a version this page knows, whose source has the parts that its screens read. What is
 * in them the server has checked, and each library's own module checks again. */
export function isKnownBlock(type: string, attrs: Attributes = {}): boolean {
  // `ket` is the source of a structure drawn in Ketcher: one drawn here has its molfile alone.
  if (!has({ ket: null, ...attrs }, BLOCK_ATTRIBUTES[type] ?? {}) || attrs.v !== 1) return false;
  if (type === "board") return isBoard(attrs.spec);
  if (type === "molecule") return attrs.ket == null || isObject(attrs.ket);
  if (type === "molecule3d")
    return Object.hasOwn(STYLES, attrs.style as string) && /^(pdb|sdf)$/.test(String(attrs.format));
  return (
    Array.isArray(attrs.labels) &&
    attrs.labels.every((label) => has(label, { x: "number", y: "number", text: "string" }))
  );
}

/** A block a question can show: its picture and its words are there. A student is given no more of
 * it (`SHOWN_OF_BLOCK` of `backend/online_tests/serializers.py`). */
export const isShownBlock = (type: string, attrs: Attributes = {}): boolean =>
  attrs.v === 1 &&
  typeof attrs.alt === "string" &&
  (type === "labelledImage" ? isKnownBlock(type, attrs) : typeof attrs.snapshot === "number");

/** An uploaded picture, figure or molecule by its id. */
export const storedUrl = (kind: "images" | "figures" | "files", id: unknown) =>
  `/api/content/${kind}/${Number(id)}/`;

/** The picture of a block. */
export const snapshotUrl = (type: string, attrs: Attributes) =>
  type === "board"
    ? storedUrl("figures", attrs.snapshot)
    : storedUrl("images", type === "labelledImage" ? attrs.image : attrs.snapshot);

// `check_plain` of the server: a few words that a library may draw, with nothing in them that is or
// folds to a tag, an entity or an escape.
const PLAIN = /^[ \p{L}\p{M}\p{N}\p{P}\p{S}]*$/u;
const FILLERS = /[\u{115f}\u{1160}\u{3164}\u{ffa0}]/u;
/** Why the words cannot be drawn, or undefined. */
export function plainFault(text: string): string | undefined {
  if ([...text].length > MAX_LABEL_LENGTH) return "Chữ trên hình tối đa 100 ký tự.";
  if (/[<>&\\]/.test(text.normalize("NFKC")))
    return "Chữ trên hình không dùng được các dấu < > & \\.";
  if (!PLAIN.test(text) || FILLERS.test(text)) return "Chữ trên hình có ký tự không dùng được.";
  return undefined;
}

const isNumber = (value: number) => Math.abs(value) <= MAX_NUMBER; // false for NaN too
const NOT_A_NUMBER = "Nhập một số từ −1000000 đến 1000000.";
export const slidersOf = ({ elements }: Pick<Board, "elements">) =>
  new Set(elements.filter((e) => e.kind === "slider").map((e) => e.id));

/** What is wrong with a board, by the element and the key it is in: `["A", "x"] -> "…"`, written
 * `A-x`. The box is `box`. The server refuses the same (`blocks.py`). */
export function boardFaults(board: Board): Record<string, string> {
  const faults: Record<string, string> = {};
  const [left, top, right, bottom] = board.box;
  if (!board.box.every(isNumber)) faults.box = NOT_A_NUMBER;
  else if (!(left < right && top > bottom))
    faults.box = "Số bên trái phải nhỏ hơn số bên phải, số bên dưới nhỏ hơn số bên trên.";
  const kinds = new Map<string, BoardKind>();
  const isPoint = (id: string) => kinds.get(id) === "point";
  for (const element of board.elements) {
    const at = (key: string, words: string) => {
      faults[`${element.id}-${key}`] ??= words;
    };
    if (
      RESERVED.has(element.id) ||
      kinds.has(element.id) ||
      !/^[A-Za-z][A-Za-z0-9]{0,19}$/.test(element.id)
    )
      at("label", "Hình này không dùng được. Xóa rồi thêm lại.");
    const words = plainFault(element.label);
    if (words) at("label", words);
    if (element.kind === "text" && !element.label.trim()) at("label", "Cần nhập chữ.");
    const values = element as unknown as Record<string, number | string>;
    for (const [key, type] of Object.entries(KEYS[element.kind]))
      if (type === "number" && !isNumber(values[key] as number)) at(key, NOT_A_NUMBER);
    const parents = PARENTS[element.kind] ?? [];
    for (const key of parents)
      if (!isPoint(String(values[key]))) at(key, "Chọn một điểm.");
      else if (parents.some((other) => other < key && values[other] === values[key]))
        at(key, "Chọn hai điểm khác nhau.");
    if (element.kind === "polygon")
      if (new Set(element.points.filter(isPoint)).size !== element.points.length)
        at("points", "Mỗi đỉnh là một điểm khác nhau.");
      else if (element.points.length < 3) at("points", "Chọn ít nhất 3 điểm.");
    if (
      element.kind === "function" &&
      !compile(
        element.expression,
        new Set([...kinds].filter(([, kind]) => kind === "slider").map(([id]) => id)),
      )
    )
      at("expression", "Chưa đọc được công thức. Xem cách viết ở dưới ô.");
    if (element.kind === "slider") {
      if (element.x1 === element.x2 && element.y1 === element.y2)
        at("x2", "Hai đầu thanh trượt phải khác nhau.");
      if (!(element.min < element.max)) at("max", "Số lớn nhất phải lớn hơn số nhỏ nhất.");
      else if (!(element.min <= element.start && element.start <= element.max))
        at("start", "Giá trị lúc đầu phải ở giữa số nhỏ nhất và số lớn nhất.");
    }
    kinds.set(element.id, element.kind);
  }
  return faults;
}

/** Width over height of a board: that of its box, so that a circle is round, but never longer than
 * two to one, where the axes are then of different scales. */
export function boardShape([left, top, right, bottom]: Board["box"]): number {
  return Math.min(2, Math.max(0.5, (right - left) / (top - bottom)));
}
