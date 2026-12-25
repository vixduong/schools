import { CanvasEditor, Molecule } from "openchemlib";
import { MAX_STRUCTURE_BYTES, STRUCTURE_REFUSED } from "@/lib/content-failures";
import { FormFailure } from "@/lib/messages";

/** The one place that loads OpenChemLib, by `import()` only. `registerCustomElement` is not used: it
 * puts a `<style>` in the page, which a strict `style-src` refuses. */

const MAX_SMILES_LENGTH = 500;
/** The library writes no more than 999 to be read again, and its drawing time grows with them. */
const MAX_ATOMS = 200;
/** Every bond beyond a tree closes a ring, so this limits the bonds too. The time to lay out rings
 * that share atoms grows many times over: 2 seconds for 20, 19 for 31, no end seen for 36. */
const MAX_RINGS = 20;
const COUNTS = /^([ \d]{3})([ \d]{3}).*V2000 *$/;

/** Under the field of the text: the canvas takes no message of its own. */
function refuse(why: keyof typeof STRUCTURE_REFUSED): never {
  throw new FormFailure(undefined, { "structure-text": STRUCTURE_REFUSED[why] });
}

/** What stands in a molfile, under a heading of ours: a title can name the answer. */
function molfileBody(text: string): string[] | undefined {
  const lines = text.split(/\r\n?|\n/);
  const start = lines.findIndex((line) => COUNTS.test(line));
  const end = lines.findIndex((line, i) => i > start && line.trimEnd() === "M  END");
  return start >= 0 && end > start ? [...lines.slice(start, end), "M  END"] : undefined;
}
const withHeading = (body: string[]) => ["", "", "", ...body, ""].join("\n");

const paired = (text: string, open: string, close: string) =>
  text.split(open).length === text.split(close).length;

/** How many bonds join two atoms that others join already. */
function ringsOf([counts = "", ...lines]: string[]): number {
  const [atoms = 0, bonds = 0] = (COUNTS.exec(counts)?.slice(1) ?? []).map(Number);
  const group = Array.from({ length: atoms + 1 }, (_, atom) => atom);
  let rings = 0;
  for (const line of lines.slice(atoms, atoms + bonds)) {
    const from = group[Number(line.slice(0, 3))] ?? 0;
    const to = group[Number(line.slice(3, 6))] ?? 0;
    if (from === to) rings++;
    else group.forEach((one, atom) => one === from && (group[atom] = to));
  }
  return rings;
}
/** In a SMILES a number stands at both ends of the bond that closes a ring. */
const ringsOfSmiles = (smiles: string) =>
  (smiles.replace(/\[[^\]]*\]/g, "").match(/%\(\d+\)|%\d\d|\d/g)?.length ?? 0) / 2;

/** A molecule of a text from anywhere, looked at before the library reads it: a V3000 file of a few
 * lines can ask for all the memory there is. */
function readStructure(text: string): Molecule {
  if (text.length > MAX_STRUCTURE_BYTES) refuse("too_large");
  if (text.includes("V3000")) refuse("v3000");
  const body = molfileBody(text);
  const smiles = text.trim();
  // The library stops reading at a space, and says nothing of a bracket or a "%" with nothing after.
  if (!body && (/\s|%(?!\d\d|\()/.test(smiles) || !paired(smiles, "[", "]"))) refuse("unreadable");
  if (!body && smiles.length > MAX_SMILES_LENGTH) refuse("smiles_too_long");
  const counted = body && Number(COUNTS.exec(body[0] ?? "")?.[1]);
  if (counted && counted > MAX_ATOMS) refuse("too_many_atoms");
  if ((body ? ringsOf(body) : ringsOfSmiles(smiles)) > MAX_RINGS) refuse("too_many_rings");
  let molecule: Molecule | undefined;
  try {
    molecule = body ? Molecule.fromMolfile(withHeading(body)) : Molecule.fromSmiles(smiles);
  } catch {
    // said below
  }
  const atoms = molecule?.getAllAtoms();
  // The library also gives what it could read of a text, down to nothing.
  const whole = body ? atoms === counted : paired(smiles, "(", ")");
  if (!molecule || !atoms || !whole) refuse("unreadable");
  if (atoms > MAX_ATOMS) refuse("too_many_atoms");
  return molecule;
}

/** Its own questions (another element, a charge) would open where the page was before it scrolled,
 * and the drawing would not become narrower with its box. */
function sheet() {
  const rules = new CSSStyleSheet();
  rules.replaceSync(`
    dialog { position: fixed !important; inset: 0 !important; margin: auto !important; }
    div { min-width: 0; }
  `);
  return rules;
}

/** Put the library's editor in an empty box on the page. `onChange`: a person changed the drawing.
 * `onPaste`: a text was pasted on it, to be `put`. `put` gives the formula of what it read. */
export function editStructure(
  host: HTMLElement,
  label: string,
  { onChange, onPaste }: { onChange: () => void; onPaste: (text: string) => void },
) {
  const editor = new CanvasEditor(host);
  editor.setOnChangeListener(
    ({ type, isUserEvent }) => type === "molecule" && isUserEvent && onChange(),
  );
  const shadow = host.firstElementChild?.shadowRoot;
  shadow?.adoptedStyleSheets.push(sheet());
  // The library focuses its canvas when the pointer comes over it: a word typed in a field of ours
  // would go on as letters over an atom.
  shadow?.addEventListener(
    "pointerenter",
    (event) => shadow.activeElement || event.stopPropagation(),
    true,
  );
  const canvas = shadow?.querySelector("div > canvas");
  canvas?.setAttribute("aria-label", label);
  const press = (key: string) => canvas?.dispatchEvent(new KeyboardEvent("keydown", { key }));
  // The library reads whatever is pasted, of any size. Not so in a field of its own questions.
  const paste = (event: ClipboardEvent) => {
    if (event.composedPath()[0] instanceof HTMLInputElement) return;
    event.preventDefault();
    event.stopPropagation();
    onPaste(event.clipboardData?.getData("text") ?? "");
  };
  // Escape ends a letter or a question of the library: the dialog round it would close, and lose the
  // drawing. The dialog listens on the document, so this is before it.
  const escape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !event.composedPath().includes(host)) return;
    event.stopPropagation();
    if (event.composedPath()[0] === canvas) press("Escape");
  };
  host.addEventListener("paste", paste, true);
  window.addEventListener("keydown", escape, true);
  return {
    put: (text: string) => {
      const molecule = readStructure(text);
      const { formula } = molecule.getMolecularFormula();
      editor.setMolecule(molecule);
      return formula;
    },
    /** Puts a letter typed over an atom, so far only on the screen, in the molecule. Whether there
     * was one is told here: `onChange` comes later. */
    settle: () => {
      const before = editor.getMolecule().toMolfile();
      press("Enter");
      return editor.getMolecule().toMolfile() !== before;
    },
    /** The molfile of what is drawn, as the server takes it. */
    read: () => {
      const molecule = editor.getMolecule();
      const atoms = molecule.getAllAtoms();
      if (atoms === 0) refuse("empty");
      if (atoms > MAX_ATOMS) refuse("too_many_atoms");
      const written = molecule.toMolfile({ includeCustomAtomLabelsAsALines: true });
      const body = molfileBody(written) ?? [];
      if (ringsOf(body) > MAX_RINGS) refuse("too_many_rings");
      const molfile = withHeading(body);
      if (!/^[\n !-%'-;=?-~]+$/.test(molfile)) refuse("bad_label");
      if (molfile.length > MAX_STRUCTURE_BYTES) refuse("too_large");
      return molfile;
    },
    free: () => {
      host.removeEventListener("paste", paste, true);
      window.removeEventListener("keydown", escape, true);
      editor.destroy();
    },
  };
}
export type StructureEditor = ReturnType<typeof editStructure>;

const SCALE = 2; // for paper

/** The picture of a molfile: drawn from the text that is saved, never from the editor. */
export async function structurePicture(molfile: string): Promise<Blob> {
  // Without the chiral flag a wedge can mean either form, and `suppressESR` then leaves it out.
  const flagged = molfile.replace(/^(.{12})[ \d]{3}(?=.*V2000)/m, "$1  1");
  const svg = readStructure(flagged).toSVG(640, 480, undefined, {
    autoCrop: true,
    autoCropMargin: 12,
    // What names the structure would answer a question on it.
    suppressChiralText: true,
    suppressCIPParity: true,
    suppressESR: true,
    noStereoProblem: true,
  });
  const image = new Image();
  image.src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth * SCALE;
  canvas.height = image.naturalHeight * SCALE;
  const paint = canvas.getContext("2d");
  if (!paint) throw new Error("no canvas");
  paint.fillStyle = "white";
  paint.fillRect(0, 0, canvas.width, canvas.height);
  paint.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("no picture")))),
  );
}
