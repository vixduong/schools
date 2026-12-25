import JXG from "jsxgraph";
import {
  type Board,
  type BoardElement,
  boardFaults,
  boardShape,
  COLORS,
  PAPER,
} from "@/lib/blocks";
import { compile } from "@/lib/expressions";

/** The one place that loads JSXGraph, by `import()` only. The library gets numbers, closures and the
 * elements it made itself, never a string that it would read as its own language: every text has
 * `parse: false`, and is drawn in the SVG. */

type Drawn = JXG.GeometryElement;
const FIGURE_WIDTH = 640;
const FONT_SIZE = 16;
const TEXT = { display: "internal", parse: false, fontSize: FONT_SIZE, highlight: false } as const;
/** A finger on the paper moves the page; on a point, the point. (The library's types lack these.) */
const MOVING = { browserPan: true, keyboard: { enabled: true, panShift: false } };
/** "0,5" as it is written here. Without the dot of thousands, which could be read as this comma. */
const written = (options: Intl.NumberFormatOptions) => ({
  intl: { enabled: true, locale: "vi-VN", options: { useGrouping: false, ...options } },
});
let boards = 0;

function attributesOf({ label, color }: BoardElement) {
  const paint = COLORS[color];
  return {
    name: label,
    withLabel: label !== "",
    label: { ...TEXT, strokeColor: paint },
    strokeWidth: 2,
    strokeColor: paint,
    fillColor: paint,
    fixed: true,
    highlight: false,
    transitionDuration: 0,
    tabindex: null, // only what can be moved is on the keyboard's way
  };
}

/** Said when the keyboard reaches it. */
function named(drawn: Drawn, attributes: Record<string, string | number>) {
  for (const [name, value] of Object.entries(attributes))
    drawn.rendNode.setAttribute(name, String(value));
}

/** The board as it is written, before anybody moved a thing of it. */
function build(host: HTMLElement, spec: Board, alt: string) {
  if (Object.keys(boardFaults(spec)).length) throw new Error("not a board");
  host.id = `board-${++boards}`; // the library finds its elements by it
  const [left, top, right, bottom] = spec.box;
  const axis = {
    strokeColor: COLORS.muted,
    highlight: false,
    ticks: {
      strokeColor: COLORS.muted,
      majorHeight: 8,
      minorTicks: 0,
      drawZero: false,
      ...written({ maximumFractionDigits: 11 }), // as the library rounds
      label: { ...TEXT, fontSize: 13, strokeColor: COLORS.muted },
    },
  };
  const board = JXG.JSXGraph.initBoard(host, {
    boundingbox: [left, top, right, bottom],
    keepAspectRatio: false, // `boardShape` gives it
    axis: spec.axis,
    defaultAxes: { x: axis, y: axis },
    grid: spec.grid,
    title: alt,
    renderer: "svg",
    showCopyright: false,
    showNavigation: false,
    showInfobox: false,
    ...MOVING,
    pan: { enabled: false },
    zoom: { wheel: false },
  });
  const made = new Map<string, Drawn>(); // an id may be "constructor"
  const point = (id: string) => made.get(id) as JXG.Point;
  const slider = (id: string) => (made.get(id) as JXG.Slider).Value();
  const sliders = new Set<string>();
  for (const element of spec.elements) {
    const look = attributesOf(element);
    // Beside the middle: at its end is the name of a point.
    const line = { ...look, label: { ...look.label, position: "0.5fr left", distance: 1 } };
    const name = element.label || element.id;
    let drawn: Drawn;
    switch (element.kind) {
      case "point":
        drawn = board.create("point", [element.x, element.y], {
          ...look,
          fixed: false,
          size: 3,
          tabindex: 0,
        });
        named(drawn, { role: "img", "aria-label": `Điểm ${name}, di chuyển bằng phím mũi tên` });
        break;
      case "text":
        drawn = board.create("text", [element.x, element.y, element.label], { ...look, ...TEXT });
        break;
      case "line":
      case "segment":
        drawn = board.create(element.kind, [point(element.from), point(element.to)], line);
        break;
      case "vector":
        drawn = board.create("arrow", [point(element.from), point(element.to)], line);
        break;
      case "circle":
        drawn = board.create("circle", [point(element.center), point(element.through)], {
          ...look,
          fillColor: "none",
        });
        break;
      case "polygon":
        drawn = board.create("polygon", element.points.map(point), {
          ...look,
          fillOpacity: 0.15,
          borders: { ...look, name: "", withLabel: false },
        });
        break;
      case "slider": {
        const { x1, y1, x2, y2, min, start, max } = element;
        const quiet = { ...look, name: "", withLabel: false };
        const ends = [
          [x1, y1],
          [x2, y2],
          [min, start, max],
        ];
        const handle = board.create("slider", ends, {
          ...look,
          withLabel: true,
          fixed: false,
          size: 6,
          tabindex: 0,
          baseline: quiet,
          highline: quiet,
          withTicks: false,
          ...written({ minimumFractionDigits: 2, maximumFractionDigits: 2 }),
        }) as JXG.Slider;
        sliders.add(element.id);
        const say = () => named(handle, { "aria-valuenow": Number(handle.Value().toFixed(2)) });
        named(handle, {
          role: "slider",
          "aria-label": `Thanh trượt ${name}`,
          "aria-valuemin": min,
          "aria-valuemax": max,
        });
        say();
        board.on("update", say);
        drawn = handle;
        break;
      }
      case "function": {
        const f = compile(element.expression, sliders);
        if (!f) throw new Error("not a function");
        // Not `functiongraph`: that one says its x as the text "x", which JessieCode compiles.
        const curve = board.create(
          "curve",
          [(x: number) => x, (x: number) => f(x, slider), left, right],
          { ...look, fillColor: "none" },
        );
        // As `functiongraph` is drawn, with its gaps where the function has none.
        curve.visProp.curvetype = "functiongraph";
        drawn = curve;
      }
    }
    made.set(element.id, drawn);
  }
  board.fullUpdate();
  return board;
}

/** Draw a board to be moved, in an empty box on the page; gives what puts it away. */
export function drawBoard(host: HTMLElement, spec: Board, alt: string): () => void {
  const board = build(host, spec, alt);
  return () => JXG.JSXGraph.freeBoard(board);
}

const SVG = "http://www.w3.org/2000/svg";
/** What the library says in `style`, which the server leaves out, and what is said as an attribute. */
const STYLED = ["font-size", "font-family", "clip-path"];

/** The board as an SVG of its own that needs nothing from `style` and has no `<marker>`: what the
 * server keeps of a figure (`backend/content/figures.py`) looks the same. */
function standalone(drawn: SVGSVGElement, width: number, height: number): string {
  const svg = drawn.cloneNode(true) as SVGSVGElement;
  for (const element of svg.querySelectorAll<SVGElement>("*")) {
    if (element.getAttribute("display") === "none" || element.style.visibility === "hidden") {
      element.remove();
      continue;
    }
    for (const name of STYLED) {
      const value = element.style.getPropertyValue(name);
      if (value) element.setAttribute(name, value);
    }
    const marker = /#([^"')]+)/.exec(element.getAttribute("marker-end") ?? "")?.[1];
    if (marker) element.after(...arrowhead(element, svg.querySelector(`[id="${marker}"]`)));
    element.removeAttribute("marker-end");
    element.removeAttribute("style");
  }
  for (const element of svg.querySelectorAll("marker, filter, foreignObject")) element.remove();
  const paper = document.createElementNS(SVG, "rect");
  for (const [name, value] of Object.entries({ width, height, fill: PAPER }))
    paper.setAttribute(name, String(value));
  svg.prepend(paper);
  svg.removeAttribute("style");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  return new XMLSerializer().serializeToString(svg);
}

/** The head of an arrow as a path. The library ends the line where the head begins; the marker's own
 * is a triangle 10 by 10 in its viewBox. */
function arrowhead(line: SVGElement, marker: Element | null): SVGElement[] {
  const number = (from: Element | null, name: string) =>
    Number.parseFloat(from?.getAttribute(name) ?? "");
  const [x1, y1, x2, y2] = ["x1", "y1", "x2", "y2"].map((name) => number(line, name)) as [
    number,
    number,
    number,
    number,
  ];
  const box = Number(marker?.getAttribute("viewBox")?.split(/[ ,]+/)[2]);
  const size = (number(marker, "markerWidth") / box) * 10 * number(line, "stroke-width");
  const length = Math.hypot(x2 - x1, y2 - y1);
  if (!(size > 0 && length > 0)) return [];
  const [ux, uy] = [(x2 - x1) / length, (y2 - y1) / length];
  const at = (along: number, aside: number) =>
    `${(x2 + ux * along - uy * aside).toFixed(2)} ${(y2 + uy * along + ux * aside).toFixed(2)}`;
  const head = document.createElementNS(SVG, "path");
  head.setAttribute("d", `M ${at(0, size / 2)} L ${at(size, 0)} L ${at(0, -size / 2)} Z`);
  head.setAttribute("fill", line.getAttribute("stroke") ?? COLORS.ink);
  return [head];
}

/** The picture of a board as it is written: drawn anew, not taken from one that was moved. */
export function boardFigure(spec: Board): string {
  const height = Math.round(FIGURE_WIDTH / boardShape(spec.box));
  const host = document.createElement("div");
  host.style.cssText = `position:absolute;left:-9999px;width:${FIGURE_WIDTH}px;height:${height}px`;
  document.body.append(host);
  try {
    const board = build(host, spec, "");
    const svg = host.querySelector("svg");
    if (!svg) throw new Error("nothing drawn");
    const figure = standalone(svg, FIGURE_WIDTH, height);
    JXG.JSXGraph.freeBoard(board);
    return figure;
  } finally {
    host.remove();
  }
}
