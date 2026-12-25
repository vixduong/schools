import { createViewer, type GLViewer } from "3dmol";
import { type MoleculeFormat, type MoleculeStyle, PAPER } from "@/lib/blocks";

/** The one place that loads 3Dmol.js, by `import()` only. It gets the text of a file, never an
 * address or an id, which it would fetch from another host. */

const LOOK = {
  // An atom without a bond has no stick: the small ball shows it.
  stick: { stick: { radius: 0.15 }, sphere: { scale: 0.25 } },
  sphere: { sphere: {} },
  cartoon: { cartoon: { color: "spectrum" } },
};
const TURN = 15; // degrees at a press

/** What the buttons beside a molecule do. */
export type Molecule = {
  free: () => void;
  turn: (axis: "x" | "y", way: 1 | -1) => void;
  zoom: (factor: number) => void;
  spin: (on: boolean) => void;
};

function build(host: HTMLElement, text: string, format: MoleculeFormat, style: MoleculeStyle) {
  const viewer: GLViewer | undefined = createViewer(host, { backgroundColor: PAPER });
  if (!viewer) throw new Error("nothing to draw in");
  viewer.addModel(text, format);
  viewer.setStyle({}, LOOK[style]);
  viewer.zoomTo();
  viewer.render();
  return viewer;
}

/** Draw a molecule to be turned, in an empty box on the page. `onLost`: it stands still from now on,
 * for the browser took its WebGL context back. */
export function drawMolecule(
  host: HTMLElement,
  text: string,
  format: MoleculeFormat,
  style: MoleculeStyle,
  onLost: () => void,
): Molecule {
  const viewer = build(host, text, format, style);
  // The library listens on the canvas of the page, but draws on one that is not on it.
  const drawnOn: OffscreenCanvas = viewer["renderer"].getContext().canvas;
  drawnOn.addEventListener("webglcontextlost", onLost);
  // The wheel moves the page; the buttons zoom.
  const page = (event: Event) => event.stopPropagation();
  host.addEventListener("wheel", page, true);
  // Out of sight it is not drawn. The library's own `only_when_visable` does not see scrolling.
  let spinning = false;
  let inSight = true;
  const spin = () => viewer.spin(spinning && inSight ? "y" : false);
  const sight = new IntersectionObserver((seen) => {
    inSight = seen.at(-1)?.isIntersecting ?? inSight;
    spin();
  });
  sight.observe(host);
  return {
    free: () => {
      sight.disconnect();
      host.removeEventListener("wheel", page, true);
      drawnOn.removeEventListener("webglcontextlost", onLost);
      viewer.destroy();
    },
    turn: (axis, way) => {
      viewer.rotate(way * TURN, axis);
    },
    zoom: (factor) => {
      viewer.zoom(factor);
    },
    spin: (on) => {
      spinning = on;
      spin();
    },
  };
}

/** The picture of a molecule as it is written: drawn anew, not taken from one that was turned. Null
 * where the style draws nothing of it: a structure that is no protein has no ribbon. */
export async function moleculePicture(
  text: string,
  format: MoleculeFormat,
  style: MoleculeStyle,
): Promise<Blob | null> {
  if (format === "sdf" && style === "cartoon") return null; // the library throws at it
  const host = document.createElement("div");
  host.style.cssText = "position:absolute;left:-9999px;width:640px;height:480px";
  document.body.append(host);
  try {
    const viewer = build(host, text, format, style);
    const drawn = viewer.getCanvas();
    // On a canvas of its own: the viewer's can be read only until it is put away.
    const copy = document.createElement("canvas");
    copy.width = drawn.width;
    copy.height = drawn.height;
    const paint = copy.getContext("2d");
    if (!paint) throw new Error("no canvas");
    viewer.pngURI(); // draws what is still to be drawn
    paint.drawImage(drawn, 0, 0);
    viewer.destroy();
    if (isBlank(paint.getImageData(0, 0, copy.width, copy.height).data)) return null;
    return await new Promise((resolve, reject) =>
      copy.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("no picture")))),
    );
  } finally {
    host.remove();
  }
}

/** Every pixel is as the first one. */
export const isBlank = (pixels: Uint8ClampedArray) =>
  pixels.every((value, i) => value === pixels[i % 4]);
