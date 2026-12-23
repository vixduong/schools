// Ink and watercolour on Canvas 2D: every picture in the app is drawn with these four tools.
// Seeded, so the same script draws the same picture. Coordinates are picture units.

export const S = 1.5; // pixels per picture unit

let state = 1;
export function seed(n) {
  state = n >>> 0;
}
export function rnd(a = 1, b) {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  const u = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  return b === undefined ? u * a : a + u * (b - a);
}
export const pick = (list) => list[Math.floor(rnd(list.length))];

/** Smooth 1D noise in 0..1, its own curve per call. */
function curve() {
  const table = Array.from({ length: 256 }, () => rnd());
  return (x) => {
    const i = Math.floor(x);
    const f = x - i;
    const u = f * f * (3 - 2 * f);
    return table[i & 255] * (1 - u) + table[(i + 1) & 255] * u;
  };
}

export function layer(w, h) {
  const canvas = new OffscreenCanvas(Math.ceil(w * S), Math.ceil(h * S));
  const g = canvas.getContext("2d", { willReadFrequently: true }); // CPU canvas: hundreds of small ones
  g.scale(S, S);
  return g;
}

/** Points along a line through pts, about one every step units; sharp keeps the corners. */
export function trace(pts, { closed = false, sharp = false, step = 2.5 } = {}) {
  const out = [];
  const n = pts.length;
  const at = (i) => (closed ? pts[(i + n) % n] : pts[Math.max(0, Math.min(n - 1, i))]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const count = Math.max(1, Math.round(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / step));
    for (let k = 0; k < count; k++) {
      const t = k / count;
      out.push(
        [0, 1].map((a) =>
          sharp
            ? p1[a] + (p2[a] - p1[a]) * t
            : 0.5 *
              (2 * p1[a] +
                (p2[a] - p0[a]) * t +
                (2 * p0[a] - 5 * p1[a] + 4 * p2[a] - p3[a]) * t * t +
                (3 * p1[a] - p0[a] - 3 * p2[a] + p3[a]) * t * t * t),
        ),
      );
    }
  }
  if (!closed) out.push(pts[n - 1]);
  return out;
}

function fillPath(g, pts) {
  g.beginPath();
  pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.closePath();
  g.fill();
}

/** A brush line: its width swells and thins, it trembles, and it runs dry in places. */
export function ink(g, pts, options = {}) {
  const {
    w = 2,
    color = "#2a1c14",
    wobble = 1,
    dry = 0.16,
    closed = false,
    sharp,
    alpha = 1,
  } = options;
  const line = trace(pts, { closed, sharp, step: 1.6 });
  if (closed) line.push(line[0]);
  const [nx, ny, nw, nd] = [curve(), curve(), curve(), curve()];
  const start = rnd(200);
  let d = start;
  const total = line.length;
  let left = [];
  let right = [];
  g.fillStyle = color;
  g.globalAlpha = alpha;
  const flush = () => {
    if (left.length > 1) fillPath(g, left.concat(right.reverse()));
    left = [];
    right = [];
  };
  for (let i = 0; i < total; i++) {
    const a = line[Math.max(0, i - 1)];
    const b = line[Math.min(total - 1, i + 1)];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const ox = -(b[1] - a[1]) / len;
    const oy = (b[0] - a[0]) / len;
    d += 1.6;
    const ends = closed
      ? 1
      : Math.min(1, (Math.min(i, total - 1 - i) + 0.6) / Math.min(9, total / 3));
    const gap = nd(d / 26);
    if (gap < dry) {
      flush();
      continue;
    }
    const lift = Math.min(1, (gap - dry) * 9);
    const half = (w / 2) * (0.45 + 1.05 * nw(d / 34)) * ends * lift;
    const x = line[i][0] + (nx(d / 30) - 0.5) * 2 * wobble;
    const y = line[i][1] + (ny(d / 30) - 0.5) * 2 * wobble;
    const rough = w * 0.09;
    left.push([x + ox * (half + rnd(-rough, rough)), y + oy * (half + rnd(-rough, rough))]);
    right.push([x - ox * (half + rnd(-rough, rough)), y - oy * (half + rnd(-rough, rough))]);
  }
  flush();
  g.globalAlpha = 1;
}

export function mix(a, b, t) {
  const p = (c) => [1, 3, 5].map((i) => Number.parseInt(c.slice(i, i + 2), 16));
  const [x, y] = [p(a), p(b)];
  return (
    "#" +
    x
      .map((v, i) =>
        Math.round(v + (y[i] - v) * t)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}

let grainTile;
function grain() {
  if (grainTile) return grainTile;
  grainTile = new OffscreenCanvas(512, 512);
  const g = grainTile.getContext("2d");
  const image = g.createImageData(512, 512);
  for (let i = 3; i < image.data.length; i += 4) image.data[i] = rnd() ** 3 * 150;
  g.putImageData(image, 0, 0);
  // Coarser paper tooth over the fine speckle.
  g.filter = "blur(1.4px)";
  for (let i = 0; i < 5200; i++) {
    g.fillStyle = "rgba(0,0,0," + rnd(0.1, 0.5) + ")";
    g.fillRect(rnd(512), rnd(512), rnd(1, 4), rnd(1, 3));
  }
  return grainTile;
}

/** A watercolour patch: uneven pigment, a darker rim where it dried, paper showing through. */
export function wash(g, pts, options = {}) {
  const {
    color,
    a = 0.85,
    loose = 3,
    edge = 0.3,
    vary = 0.35,
    tint = [],
    tooth = 0.35,
    sharp,
    blend = "multiply",
  } = options;
  const line = trace(pts, { closed: true, sharp, step: 6 });
  const pad = loose * 3 + 8;
  const xs = line.map((p) => p[0]);
  const ys = line.map((p) => p[1]);
  const x0 = Math.min(...xs) - pad;
  const y0 = Math.min(...ys) - pad;
  const w = Math.max(...xs) + pad - x0;
  const h = Math.max(...ys) + pad - y0;
  const t = layer(w, h);
  t.translate(-x0, -y0);
  const shaped = (amount) => {
    const [nx, ny] = [curve(), curve()];
    return line.map(([x, y], i) => [
      x + (nx(i / 5) - 0.5) * 2 * amount,
      y + (ny(i / 5) - 0.5) * 2 * amount,
    ]);
  };
  const outline = shaped(loose);
  t.fillStyle = color;
  t.globalAlpha = a * 0.75;
  fillPath(t, outline);
  t.globalAlpha = a * 0.4;
  fillPath(t, shaped(loose * 1.6));
  t.globalCompositeOperation = "source-atop";
  const size = Math.sqrt(w * h);
  const hues = [
    mix(color, "#ffffff", 0.45),
    mix(color, "#fff2c0", 0.4),
    mix(color, "#6b3a3a", 0.3),
    ...tint,
    ...tint,
  ];
  for (let i = 0; i < Math.min(60, 10 + size / 14); i++) {
    const [x, y, r] = [x0 + rnd(w), y0 + rnd(h), size * rnd(0.08, 0.3) + 4];
    const c = pick(hues);
    const spot = t.createRadialGradient(x, y, 0, x, y, r);
    spot.addColorStop(0, c);
    spot.addColorStop(rnd(0.4, 0.8), c + "88");
    spot.addColorStop(1, c + "00");
    t.globalAlpha = vary * rnd(0.3, 1);
    t.fillStyle = spot;
    t.fillRect(x - r, y - r, r * 2, r * 2);
  }
  if (edge) {
    t.strokeStyle = mix(color, "#5a2a20", 0.35);
    t.lineJoin = "round";
    for (const [lw, al] of [
      [5, 0.35],
      [1.6, 0.8],
    ]) {
      t.globalAlpha = edge * al;
      t.lineWidth = lw;
      t.beginPath();
      outline.forEach(([x, y], i) => (i ? t.lineTo(x, y) : t.moveTo(x, y)));
      t.closePath();
      t.stroke();
    }
  }
  t.globalCompositeOperation = "destination-out";
  t.globalAlpha = tooth;
  t.fillStyle = t.createPattern(grain(), "repeat");
  t.fillRect(x0, y0, w, h);
  g.save();
  g.globalCompositeOperation = blend;
  g.drawImage(t.canvas, x0, y0, w, h);
  g.restore();
}

/** A thing with an outline: bare paper, a wash that stops short on the lit side, then the ink. */
export function shape(g, pts, options = {}) {
  const {
    paper = "#fff6df",
    fill,
    line,
    w = 2,
    shift = [0, 0],
    sharp,
    closed = true,
    ...rest
  } = options;
  g.fillStyle = paper;
  if (paper) fillPath(g, trace(pts, { closed: true, sharp }));
  if (fill) {
    wash(
      g,
      pts.map(([x, y]) => [x + shift[0], y + shift[1]]),
      { color: fill, sharp, loose: 1.5, ...rest },
    );
  }
  if (line !== null)
    ink(g, pts, { w, color: line, sharp, closed, wobble: rest.wobble ?? 1, dry: rest.dry });
}

/** One touch of a loaded brush: a small uneven blot. */
export function dab(g, x, y, r, color, alpha = 0.8, squash = 0.75) {
  const turn = rnd(Math.PI);
  const n = 7;
  const pts = Array.from({ length: n }, (_, i) => {
    const q = (i / n) * Math.PI * 2;
    const k = r * rnd(0.65, 1.2);
    const [px, py] = [Math.cos(q) * k, Math.sin(q) * k * squash];
    return [
      x + px * Math.cos(turn) - py * Math.sin(turn),
      y + px * Math.sin(turn) + py * Math.cos(turn),
    ];
  });
  g.fillStyle = color;
  g.globalAlpha = alpha;
  fillPath(g, trace(pts, { closed: true, step: 2 }));
  g.globalAlpha = 1;
}

/** A clump of leaves: pale blots first, darker ones on the side away from the light, pen ticks last. */
export function leaves(g, cx, cy, rx, ry, options = {}) {
  const {
    light,
    mid,
    dark,
    line = "#6b4a1e",
    size = 9,
    dense = 1,
    sun = [1, 0.4],
    flowers,
    ticks = 1,
  } = options;
  const area = (rx * ry) / (size * size);
  const spot = (spread) => {
    const q = rnd(Math.PI * 2);
    const k = Math.sqrt(rnd()) * spread * (0.86 + 0.2 * Math.sin(q * 5 + cx));
    return [Math.cos(q) * k, Math.sin(q) * k];
  };
  const lay = (count, colours, alpha, scale, bias) => {
    for (let i = 0; i < count; i++) {
      const [u, v] = spot(1);
      const lit = u * sun[0] + v * sun[1];
      if (bias && lit * bias < rnd(-0.75, 0.55)) continue;
      dab(
        g,
        cx + u * rx,
        cy + v * ry,
        size * scale * rnd(0.6, 1.4),
        pick(colours),
        alpha * rnd(0.55, 1),
      );
    }
  };
  lay(area * 1.5 * dense, light, 0.5, 1.9, 0);
  lay(area * 2.2 * dense, mid, 0.55, 1.05, 0);
  lay(area * 2.4 * dense, dark, 0.6, 0.85, -1);
  lay(area * 1.3 * dense, light, 0.75, 0.8, 1);
  for (let i = 0; i < area * 1.5 * dense * ticks; i++) {
    const [u, v] = spot(1.04);
    const [x, y, r, q] = [cx + u * rx, cy + v * ry, size * rnd(0.35, 0.8), rnd(-0.6, 0.9)];
    const c = [Math.cos(q), Math.sin(q)];
    ink(
      g,
      [
        [x - r * c[0], y - r * c[1]],
        [x + r * 0.4 * c[1], y - r * 0.55],
        [x + r * c[0], y + r * c[1]],
      ],
      {
        w: size * 0.14,
        color: line,
        wobble: 0.6,
        dry: 0,
        alpha: 0.75,
      },
    );
  }
  // Flowers come in flat sprays on the top and the outer edge, with plain green between them.
  if (!flowers) return;
  const sprays = Math.max(2, Math.round(rx / 30));
  for (let i = 0; i < sprays; i++) {
    const q = -Math.PI * ((i + rnd(0.2, 0.8)) / sprays);
    const [x, y] = [cx + Math.cos(q) * rx * 0.8, cy + Math.sin(q) * ry * rnd(0.45, 0.95)];
    for (let j = 0; j < 26; j++) {
      const u = rnd(-1, 1);
      dab(
        g,
        x + u * size * 2.9,
        y + rnd(-1, 1) * size * 0.95 * (1 - u * u) + u * u * size * 0.8,
        size * rnd(0.2, 0.8),
        pick(flowers),
        rnd(0.6, 0.95),
      );
    }
  }
}

/** The paper itself: a tile of fine tooth laid over a whole picture. */
export function paper(g, size) {
  g.fillStyle = "#6b3f22";
  for (let i = 0; i < size * 14; i++) {
    g.globalAlpha = rnd(0.1, 0.5);
    g.beginPath();
    g.ellipse(rnd(2, size - 2), rnd(2, size - 2), rnd(0.4, 1.3), rnd(0.3, 0.7), rnd(3), 0, 7);
    g.fill();
  }
  g.globalAlpha = 1;
}
