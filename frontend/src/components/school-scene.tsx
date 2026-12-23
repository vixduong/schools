import { type CSSProperties, useState } from "react";
import layers from "@/art/scene.json";

const urls = import.meta.glob<string>("../art/*.webp", {
  eager: true,
  query: "?url",
  import: "default",
});
const [W, H] = [1600, 900]; // the picture's own units (art/school.js)

// Where each petal lets go (percent of the width), how long it falls, and its head start.
const PETALS = [
  [27, 11, -3],
  [34, 14, -9],
  [41, 12, -6],
  [47, 16, -1],
  [52, 13, -11],
  [59, 15, -5],
  [88, 13, -8],
] as const;

/** School is out: the yard in the last sun. A picture only, so nothing in it is announced. */
export function SchoolScene({ className }: { className?: string }) {
  const [still, setStill] = useState(false);
  return (
    <div className={className}>
      <div aria-hidden="true" className="scene size-full" data-still={still || undefined}>
        <div className="scene-stage">
          {layers.map(({ name, box: [x, y, w, h], frames }) => (
            <div key={name} className="contents">
              {/* The light falls over the yard and the tree, behind the people in front. */}
              {name === "teacher" && (
                <>
                  <div className="scene-glow" />
                  <div className="scene-rays" />
                </>
              )}
              <div
                className={`scene-layer scene-${name}`}
                style={
                  {
                    left: `${((x ?? 0) / W) * 100}%`,
                    top: `${((y ?? 0) / H) * 100}%`,
                    width: `${((w ?? 0) / W) * 100}%`,
                    height: `${((h ?? 0) / H) * 100}%`,
                    backgroundImage: `url("${urls[`../art/${name}.webp`]}")`,
                    "--frames": frames,
                  } as CSSProperties
                }
              />
            </div>
          ))}
          <div className="scene-plane" />
          {PETALS.map(([left, fall, wait]) => (
            <div
              key={left}
              className="scene-petal"
              style={
                { left: `${left}%`, "--fall": `${fall}s`, "--wait": `${wait}s` } as CSSProperties
              }
            />
          ))}
        </div>
      </div>
      <button
        type="button"
        aria-pressed={still}
        onClick={() => setStill(!still)}
        className="absolute right-3 max-lg:top-3 lg:bottom-3 rounded-[var(--radius-hand)] bg-card px-3 py-1.5 text-sm text-foreground not-aria-pressed:hover:bg-secondary focus-visible:-outline-offset-4 aria-pressed:bg-primary aria-pressed:text-primary-foreground aria-pressed:focus-visible:outline-primary-foreground motion-reduce:hidden"
      >
        Dừng hình
      </button>
    </div>
  );
}
