import { drawMolecule, isBlank, moleculePicture } from "@/components/content/molecule-drawing";

const viewer = vi.hoisted(() => ({
  addModel() {},
  setStyle() {},
  zoomTo() {},
  render() {},
  destroy() {},
  spin: vi.fn(),
  renderer: { getContext: () => ({ canvas: new EventTarget() }) },
}));
vi.mock("3dmol", () => ({ createViewer: () => viewer }));

afterEach(() => {
  vi.unstubAllGlobals();
  viewer.spin.mockReset();
});

/** A molecule on a page that is scrolled by `scroll`, which gives what the browser saw meanwhile. */
function onPage() {
  const watched = new Map<Element, (seen: { isIntersecting: boolean }[]) => void>();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private told: (seen: { isIntersecting: boolean }[]) => void) {}
      observe(host: Element) {
        watched.set(host, this.told);
      }
      disconnect() {
        for (const [host, told] of watched) if (told === this.told) watched.delete(host);
      }
    },
  );
  const host = document.createElement("div");
  const molecule = drawMolecule(host, "", "sdf", "stick", () => {});
  return {
    molecule,
    isWatched: () => watched.has(host),
    scroll: (...inSight: boolean[]) =>
      watched.get(host)?.(inSight.map((isIntersecting) => ({ isIntersecting }))),
    spins: () => (viewer.spin.mock.lastCall?.[0] ?? false) !== false,
  };
}

test("a spinning molecule stands still out of sight, and goes on when it is back", () => {
  const { molecule, scroll, spins } = onPage();
  scroll(true);
  molecule.spin(true);
  expect(spins()).toBe(true);
  scroll(false);
  expect(spins()).toBe(false);
  scroll(true);
  expect(spins()).toBe(true);
  scroll(true, false); // a quick scroll is told at once: the last is how it is now
  expect(spins()).toBe(false);
});

test("a molecule set to spin out of sight begins when it is seen", () => {
  const { molecule, scroll, spins } = onPage();
  scroll(false);
  molecule.spin(true);
  expect(spins()).toBe(false);
  scroll(true);
  expect(spins()).toBe(true);
});

test("a molecule that was stopped does not spin on coming back", () => {
  const { molecule, scroll, spins } = onPage();
  molecule.spin(true);
  molecule.spin(false);
  scroll(false);
  scroll(true);
  expect(spins()).toBe(false);
});

test("a molecule put away is watched no more", () => {
  const { molecule, isWatched } = onPage();
  expect(isWatched()).toBe(true);
  molecule.free();
  expect(isWatched()).toBe(false);
});

test("a structure file has no ribbon: its atoms are of no protein", async () => {
  expect(await moleculePicture("", "sdf", "cartoon")).toBeNull();
});

test("a picture of one colour is blank", () => {
  expect(isBlank(new Uint8ClampedArray([254, 252, 247, 255, 254, 252, 247, 255]))).toBe(true);
  expect(isBlank(new Uint8ClampedArray([254, 252, 247, 255, 254, 252, 246, 255]))).toBe(false);
});
