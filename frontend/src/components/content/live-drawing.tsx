import { useEffect, useRef, useState } from "react";
import type { Molecule } from "@/components/content/molecule-drawing";
import { Button } from "@/components/ui/button";
import { type Board, boardShape, type MoleculeFormat, type MoleculeStyle } from "@/lib/blocks";

/** A box that a library draws in. The library is loaded here and nowhere before; `onDrawn` says
 * whether it could. */
type Told = { onDrawn: (drawn: boolean) => void };

export function LiveBoard({ spec, alt, onDrawn }: Told & { spec: Board; alt: string }) {
  const host = useRef<HTMLDivElement>(null);
  const told = useRef(onDrawn);
  told.current = onDrawn;
  useEffect(() => {
    let away = false;
    let free: (() => void) | undefined;
    import("@/components/content/board-drawing")
      .then(({ drawBoard }) => {
        if (away || !host.current) return;
        free = drawBoard(host.current, spec, alt);
        told.current(true);
      })
      .catch(() => away || told.current(false));
    return () => {
      away = true;
      free?.();
    };
  }, [spec, alt]);
  return (
    <div
      ref={host}
      className="block-live w-full max-w-160"
      style={{ aspectRatio: boardShape(spec.box) }}
    />
  );
}

export function LiveMolecule({
  text,
  alt,
  format,
  style,
  spin,
  onDrawn,
}: Told & {
  text: string;
  alt: string;
  format: MoleculeFormat;
  style: MoleculeStyle;
  spin: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const told = useRef(onDrawn);
  told.current = onDrawn;
  const [molecule, setMolecule] = useState<Molecule | null>(null);
  const [spinning, setSpinning] = useState(false);
  useEffect(() => {
    let away = false;
    let drawn: Molecule | undefined;
    import("@/components/content/molecule-drawing")
      .then(({ drawMolecule }) => {
        if (away || !host.current) return;
        drawn = drawMolecule(host.current, text, format, style, () => told.current(false));
        setMolecule(drawn);
        told.current(true);
      })
      .catch(() => away || told.current(false));
    return () => {
      away = true;
      drawn?.free();
      setMolecule(null);
    };
  }, [text, format, style]);
  useEffect(() => {
    setSpinning(spin && !matchMedia("(prefers-reduced-motion: reduce)").matches);
  }, [spin]);
  useEffect(() => molecule?.spin(spinning), [molecule, spinning]);
  return (
    <div className="grid w-lg max-w-full gap-2">
      {/* A finger on it turns it: beside it there is always some of the page to scroll by. */}
      <div
        ref={host}
        role="img"
        aria-label={alt}
        className="block-live relative aspect-4/3 max-h-[60svh]"
      />
      {molecule && (
        <div role="group" aria-label="Xoay và phóng to phân tử" className="flex flex-wrap gap-2">
          {(
            [
              ["Xoay sang trái", "←", () => molecule.turn("y", -1)],
              ["Xoay sang phải", "→", () => molecule.turn("y", 1)],
              ["Xoay lên", "↑", () => molecule.turn("x", -1)],
              ["Xoay xuống", "↓", () => molecule.turn("x", 1)],
              ["Phóng to", "+", () => molecule.zoom(1.25)],
              ["Thu nhỏ", "−", () => molecule.zoom(0.8)],
            ] as const
          ).map(([name, sign, act]) => (
            <Button
              key={name}
              type="button"
              variant="secondary"
              size="icon"
              aria-label={name}
              title={name}
              onClick={act}
            >
              {sign}
            </Button>
          ))}
          <Button type="button" variant="secondary" onClick={() => setSpinning(!spinning)}>
            {spinning ? "Dừng quay" : "Cho quay"}
          </Button>
        </div>
      )}
    </div>
  );
}
