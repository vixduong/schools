import type { Board, BoardElement } from "@/lib/blocks";
import type { ContentNode } from "@/lib/content";

const point = (id: string, x: number, y: number): BoardElement => ({
  id,
  kind: "point",
  label: id,
  color: "ink",
  x,
  y,
});

/** One of every kind. */
export const SPEC: Board = {
  box: [-5, 5, 5, -5],
  axis: true,
  grid: false,
  elements: [
    point("A", 0, 0),
    point("B", 3, 0),
    point("C", 0, 2),
    {
      id: "a",
      kind: "slider",
      label: "a",
      color: "accent",
      x1: -4,
      y1: 4,
      x2: -1,
      y2: 4,
      min: 0,
      start: 1,
      max: 3,
    },
    { id: "d1", kind: "line", label: "", color: "muted", from: "A", to: "B" },
    { id: "d2", kind: "segment", label: "", color: "ink", from: "B", to: "C" },
    { id: "d3", kind: "vector", label: "F", color: "error", from: "A", to: "C" },
    { id: "d4", kind: "circle", label: "", color: "success", center: "A", through: "B" },
    { id: "d5", kind: "polygon", label: "", color: "accent", points: ["A", "B", "C"] },
    { id: "d6", kind: "function", label: "(P)", color: "accent", expression: "a*x^2-2" },
    { id: "d7", kind: "text", label: "Tam giác ABC", color: "ink", x: 1, y: -4 },
  ],
};

export const BOARD: ContentNode = {
  type: "board",
  attrs: { v: 1, spec: SPEC, alt: "Tam giác ABC vuông tại A", snapshot: 11 },
};
export const MOLECULE: ContentNode = {
  type: "molecule",
  attrs: {
    v: 1,
    ket: {
      header: { moleculeName: "Dap an ethanol" },
      root: { nodes: [{ $ref: "mol0" }] },
      mol0: { type: "molecule", atoms: [{ label: "C", location: [0, 0, 0] }] },
    },
    molfile: "Dap an ethanol\n",
    alt: "Công thức cấu tạo của một rượu",
    snapshot: 12,
  },
};
/** A structure drawn here: its molfile is its whole source. */
export const STRUCTURE: ContentNode = {
  type: "molecule",
  attrs: { v: 1, molfile: "ethanol", alt: "Công thức cấu tạo của etanol", snapshot: 16 },
};
export const MOLECULE_3D: ContentNode = {
  type: "molecule3d",
  attrs: {
    v: 1,
    file: 13,
    format: "sdf",
    style: "stick",
    spin: false,
    alt: "Phân tử nước",
    snapshot: 14,
  },
};
export const LABELLED: ContentNode = {
  type: "labelledImage",
  attrs: {
    v: 1,
    image: 15,
    labels: [
      { x: 0.25, y: 0.5, text: "Nhân" },
      { x: 0.75, y: 0.1, text: "Màng" },
    ],
    alt: "Tế bào động vật",
  },
};
export const EVERY_BLOCK = [BOARD, MOLECULE, STRUCTURE, MOLECULE_3D, LABELLED];
