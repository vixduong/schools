import JXG from "jsxgraph";
import { boardFigure, drawBoard } from "@/components/content/board-drawing";
import type { Board, BoardElement } from "@/lib/blocks";
import { SPEC } from "./block-fixtures";

// jsdom lays nothing out: every box is as large as the figure is drawn.
beforeEach(() => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 640, 640));
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const box = () => document.body.appendChild(document.createElement("div"));
const figure = (spec: Board) =>
  new DOMParser().parseFromString(boardFigure(spec), "image/svg+xml").documentElement;
/** As a reader moves it: jsdom has no coordinates for a key to move it by. */
function moveSlider(host: HTMLElement) {
  const boards = Object.values(JXG.boards as Record<string, JXG.Board>);
  const board = boards.find((one) => one.containerObj === host) as JXG.Board;
  const drawn = Object.values(board.objects as Record<string, JXG.GeometryElement>);
  const slider = drawn.find((one) => one.elType === "slider") as JXG.Slider;
  slider.setValue(2.5);
  board.update();
}
const words = (svg: Element) => [...svg.querySelectorAll("text")].map((text) => text.textContent);

test("the figure of a board has every element, in what the server keeps of an SVG", () => {
  const svg = figure(SPEC);
  expect(svg.namespaceURI).toBe("http://www.w3.org/2000/svg");
  expect(svg.getAttribute("viewBox")).toBe("0 0 640 640");
  expect(words(svg)).toEqual(expect.arrayContaining(["A", "B", "C", "F", "(P)", "Tam giác ABC"]));
  expect(words(svg)).toContain("a = 1,00"); // the slider, where it starts
  // The graph: a curve of many points, not the "M 0 0" of a function that was not read.
  const paths = [...svg.querySelectorAll("path")].map((path) => path.getAttribute("d") ?? "");
  expect(Math.max(...paths.map((d) => d.split("L").length))).toBeGreaterThan(20);
  // Two axes and one vector end in a head that is a path.
  expect(paths.filter((d) => /^M \S+ \S+ L \S+ \S+ L \S+ \S+ Z$/.test(d))).toHaveLength(3);
  expect(svg.querySelectorAll("marker, foreignObject, use, image, script, [style]")).toHaveLength(
    0,
  );
  expect(svg.outerHTML).not.toMatch(/marker-end|NaN|oklch|var\(/);
  for (const text of svg.querySelectorAll("text"))
    expect(text.getAttribute("font-size")).toMatch(/^1[36]px$/);
});

test.each([
  ["of tenths", 1, "0,2"],
  ["of tenths of thousandths", 0.0004, "0,0002"],
  ["of thousands", 40_000, "20000"],
])("the numbers on axes %s are written as here, and whole", (_, side, number) => {
  const said = words(figure({ ...SPEC, box: [-side, side, side, -side], elements: [] }));
  expect(said).toContain(number);
  expect(said.join(" ")).not.toContain(".");
});

test("nothing of a board is read as code, and no string is compiled", () => {
  const read = vi.spyOn(JXG.JessieCode.prototype, "parse");
  const snippet = vi.spyOn(JXG.JessieCode.prototype, "snippet");
  const label = "x_1 = {a} {{b}} `c` alert(1) $(d)";
  const text = { id: "t", kind: "text", label, color: "ink", x: 0, y: 0 } as BoardElement;
  const point = { ...SPEC.elements[0], label } as BoardElement;
  const svg = figure({
    ...SPEC,
    elements: [...SPEC.elements.slice(1, 4), point, text, ...SPEC.elements.slice(9)],
  });
  expect(words(svg).filter((word) => word === label)).toHaveLength(2);
  expect(read).not.toHaveBeenCalled();
  expect(snippet).not.toHaveBeenCalled();
});

test("a board that is not right is not drawn at all", () => {
  const code = { ...SPEC.elements[9], expression: "alert(1)" } as BoardElement;
  const host = box();
  expect(() => drawBoard(host, { ...SPEC, elements: [code] }, "")).toThrow();
  expect(host.childElementCount).toBe(0);
  expect(() => boardFigure({ ...SPEC, elements: [code] })).toThrow();
  expect(document.body.childElementCount).toBe(1); // nothing left behind
});

test("an element may be called constructor", () => {
  const slider = { ...SPEC.elements[3], id: "constructor", label: "k" } as BoardElement;
  const graph = { ...SPEC.elements[9], expression: "constructor*x" } as BoardElement;
  expect(words(figure({ ...SPEC, elements: [slider, graph] }))).toContain("k = 1,00");
});

test("what can be moved is on the keyboard's way, by name, and nothing else", () => {
  const host = box();
  const free = drawBoard(host, SPEC, "Tam giác ABC");
  const stops = [...host.querySelectorAll('[tabindex="0"]')];
  expect(stops.map((stop) => stop.getAttribute("aria-label"))).toEqual([
    "Điểm A, di chuyển bằng phím mũi tên",
    "Điểm B, di chuyển bằng phím mũi tên",
    "Điểm C, di chuyển bằng phím mũi tên",
    "Thanh trượt a",
  ]);
  expect(stops[3]?.getAttribute("role")).toBe("slider");
  expect(stops[3]?.getAttribute("aria-valuenow")).toBe("1");
  moveSlider(host);
  expect(stops[3]?.getAttribute("aria-valuenow")).toBe("2.5");
  expect(host.getAttribute("aria-label")).toBe("Tam giác ABC");
  free();
  expect(host.childElementCount).toBe(0);
});

test("the figure is of the board as written, not of one that was moved", () => {
  const host = box();
  const free = drawBoard(host, SPEC, "");
  moveSlider(host);
  expect(words(host)).toContain("a = 2,50");
  expect(words(figure(SPEC))).toContain("a = 1,00");
  free();
});
