import { Molecule } from "openchemlib";
import { editStructure, structurePicture } from "@/components/content/structure-drawing";
import { FormFailure } from "@/lib/messages";

/** The library's own editor needs a canvas: this one has its elements, and holds a molecule. */
const made = vi.hoisted(() => ({ editor: undefined as unknown }));
type Listener = (event: { type: string; isUserEvent: boolean }) => void;
type Fake = { molecule: Molecule; canvas: HTMLCanvasElement; tell: Listener; pasted: number };
vi.mock("openchemlib", async (original) => {
  const library = await original<typeof import("openchemlib")>();
  class CanvasEditor {
    molecule = new library.Molecule(0, 0);
    canvas = document.createElement("canvas");
    pasted = 0;
    tell: Listener = () => {};
    constructor(host: HTMLElement) {
      made.editor = this;
      const root = document.createElement("div");
      const shadow = root.attachShadow({ mode: "open" });
      shadow.adoptedStyleSheets = [];
      const area = document.createElement("div");
      area.append(this.canvas);
      area.addEventListener("paste", () => this.pasted++);
      shadow.append(document.createElement("canvas"), area);
      host.append(root);
    }
    setMolecule(molecule: Molecule) {
      this.molecule = molecule;
    }
    getMolecule() {
      return this.molecule;
    }
    setOnChangeListener(listener: Listener) {
      this.tell = listener;
    }
    destroy() {}
  }
  return { ...library, CanvasEditor };
});

const onChange = vi.fn();
const onPaste = vi.fn();
let editor: ReturnType<typeof editStructure>;
let fake: Fake;
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal(
    "CSSStyleSheet",
    class {
      replaceSync() {}
    },
  ); // jsdom makes none
  const host = document.createElement("div");
  document.body.replaceChildren(host);
  editor = editStructure(host, "Khung vẽ", { onChange, onPaste });
  fake = made.editor as Fake;
});
afterEach(() => {
  editor.free();
  vi.unstubAllGlobals();
});

const refusalOf = (act: () => unknown) => {
  try {
    act();
  } catch (error) {
    if (error instanceof FormFailure) return error.fields["structure-text"];
    throw error;
  }
  return "nothing refused";
};
const atomLine = (x = 0, symbol = "C") =>
  `${x.toFixed(4).padStart(10)}    0.0000    0.0000 ${symbol.padEnd(3)} 0  0`;
const fileOf = (atoms: string[], counted = atoms.length, title = "") =>
  [
    title,
    "  ChemDraw12252600002D",
    "",
    `${String(counted).padStart(3)}  0  0  0  0  0            999 V2000`,
    ...atoms,
    "M  END",
    "",
  ].join("\n");

// --- what is typed, pasted or opened --------------------------------------------------------------

test("a SMILES becomes a molfile that the server takes, with none of the library's words over it", () => {
  expect(editor.put(" CC(=O)Oc1ccccc1C(=O)O\n")).toBe("C9H8O4");
  const molfile = editor.read();
  const lines = molfile.split("\n");
  expect(lines.slice(0, 3)).toEqual(["", "", ""]);
  expect(lines[3]).toMatch(/^ 13 13[ 0-9]*V2000$/);
  expect(lines).toContain("M  END");
  expect(molfile).toMatch(/^[\n !-%'-;=?-~]+$/); // `_check_molfile` of the server
});

test("a file's title, which can name the answer, is not kept", () => {
  editor.put(fileOf([atomLine(), atomLine(1.5, "O")], 2, "Đáp án: metanol"));
  expect(editor.read()).not.toMatch(/metanol|ChemDraw/);
  expect(Molecule.fromMolfile(editor.read()).toSmiles()).toBe("C.O");
});

test("a file whose blank lines at the top were lost in copying is read, with Windows' line ends too", () => {
  const file = fileOf([atomLine(), atomLine(1.5, "O")])
    .split("\n")
    .slice(3)
    .join("\r\n");
  expect(editor.put(file)).toBe("CH6O");
});

test("a file of too many atoms is refused before the library reads it", () => {
  const read = vi.spyOn(Molecule, "fromMolfile");
  const many = fileOf(Array.from({ length: 201 }, (_, i) => atomLine(i)));
  expect(refusalOf(() => editor.put(many))).toMatch(/quá 200 nguyên tử/);
  expect(read).not.toHaveBeenCalled();
  read.mockRestore();
});

test("of a file of many structures the first is read", () => {
  const file = fileOf([atomLine()]);
  expect(editor.put(`${file}$$$$\n${fileOf([atomLine(0, "O")])}`)).toBe("CH4");
});

const V3000 = [
  "",
  "",
  "",
  "  0  0  0  0  0  0              0 V3000",
  "M  V30 BEGIN CTAB",
  "M  V30 COUNTS 999999999 999999999 0 0 0",
  "M  V30 BEGIN ATOM",
  "M  V30 999999999 C 0 0 0 0",
  "M  V30 END ATOM",
  "M  V30 END CTAB",
  "M  END",
].join("\n");
test.each([
  ["a name", "etanol", /^Chưa đọc được/],
  ["a SMILES cut short", "CC(=O", /^Chưa đọc được/],
  ["brackets of nothing", "(((((", /^Chưa đọc được/],
  ["a reaction", "CCO>>CC=O", /^Chưa đọc được/],
  ["a SMILES of 501 letters", "C".repeat(501), /^SMILES dài quá 500/],
  ["201 atoms", fileOf(Array.from({ length: 201 }, (_, i) => atomLine(i))), /quá 200 nguyên tử/],
  ["a file that is too long", `${fileOf([atomLine()])}${" ".repeat(50_000)}`, /lớn quá/],
  // Read by the library, it takes all the memory there is.
  ["a V3000 file of a billion atoms", V3000, /V3000/],
  ["a file that counts more atoms than it has", fileOf([atomLine()], 150), /^Chưa đọc được/],
  [
    "a file with a letter for a number",
    fileOf([atomLine().replace("0.0000", "0.xxxx")]),
    /^Chưa đọc được/,
  ],
])("%s is refused in words, and what was drawn stays", (_, text, words) => {
  editor.put("CO");
  expect(refusalOf(() => editor.put(text))).toMatch(words);
  expect(Molecule.fromMolfile(editor.read()).toSmiles()).toBe("CO");
});

// --- what is drawn --------------------------------------------------------------------------------

test("nothing drawn is no structure", () => {
  expect(refusalOf(() => editor.read())).toMatch(/^Chưa có hình/);
});

test("a drawing larger than what can be read again is refused", () => {
  fake.molecule = Molecule.fromSmiles("C".repeat(201));
  expect(refusalOf(() => editor.read())).toMatch(/quá 200 nguyên tử/);
});

test("a label that the server takes is kept, another is said", () => {
  fake.molecule = Molecule.fromSmiles("CO");
  fake.molecule.setAtomCustomLabel(0, "R12");
  expect(Molecule.fromMolfile(editor.read()).getAtomCustomLabel(0)).toBe("R12");
  for (const label of ["nhóm", "a<b", "a&b"]) {
    fake.molecule.setAtomCustomLabel(0, label);
    expect(refusalOf(() => editor.read())).toMatch(/^Nhãn/);
  }
});

test("a letter typed over an atom is in what is read once it is settled", () => {
  fake.molecule = Molecule.fromSmiles("CC");
  fake.canvas.addEventListener("keydown", (event) => {
    if (event.key === "Enter") fake.molecule = Molecule.fromSmiles("CO");
  });
  expect(editor.settle()).toBe(true); // the library tells of it only later
  expect(Molecule.fromMolfile(editor.read()).toSmiles()).toBe("CO");
  expect(editor.settle()).toBe(false);
});

test("only a change by a person is told", () => {
  fake.tell({ type: "molecule", isUserEvent: false });
  fake.tell({ type: "highlight-atom", isUserEvent: true });
  expect(onChange).not.toHaveBeenCalled();
  fake.tell({ type: "molecule", isUserEvent: true });
  expect(onChange).toHaveBeenCalledOnce();
});

test("what is pasted on the drawing does not reach the library unread", () => {
  const event = new Event("paste", { bubbles: true, composed: true, cancelable: true });
  fake.canvas.dispatchEvent(Object.assign(event, { clipboardData: { getData: () => V3000 } }));
  expect(fake.pasted).toBe(0);
  expect(onPaste).toHaveBeenCalledExactlyOnceWith(V3000);
});

test("Escape in the drawing is the library's: the dialog round it is not closed", () => {
  const dialog = vi.fn();
  const library = vi.fn();
  document.addEventListener("keydown", dialog, true);
  fake.canvas.addEventListener("keydown", library);
  const press = (at: Element) =>
    at.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }),
    );
  press(fake.canvas);
  expect(dialog).not.toHaveBeenCalled();
  expect(library).toHaveBeenCalledOnce();
  press(document.body);
  expect(dialog).toHaveBeenCalledOnce();
  document.removeEventListener("keydown", dialog, true);
});

test("the drawing has a name", () => {
  expect(fake.canvas).toHaveAttribute("aria-label", "Khung vẽ");
});

test("the picture says no more of a structure than was drawn: not whether it is R or S", async () => {
  let drawn = "";
  vi.stubGlobal(
    "Image",
    class {
      set src(address: string) {
        drawn = decodeURIComponent(address);
      }
      decode = () => Promise.reject(new Error("seen"));
    },
  );
  editor.put("C[C@H](N)C(=O)O");
  await expect(structurePicture(editor.read())).rejects.toThrow("seen");
  const words = new DOMParser().parseFromString(
    drawn.slice(drawn.indexOf("<svg")),
    "image/svg+xml",
  );
  const letters = [...words.querySelectorAll("text")].map((text) => text.textContent).join(" ");
  expect(letters).toMatch(/O/);
  expect(letters).not.toMatch(/abs|S|R|enantiomer/);
  // Nor, in a colour of its own, a centre that was left open.
  const colours = () =>
    [...new Set(drawn.match(/rgb\([^)]*\)/g))].map((colour) => colour.replace(/ /g, "")).sort();
  const known = colours();
  editor.put("CC(N)C(=O)O");
  await expect(structurePicture(editor.read())).rejects.toThrow("seen");
  expect(colours()).toEqual(known);
});
