// The schoolyard at the end of the day, 1600 x 900 units, as the layers /login stacks.
// The sun is low behind the gate: everything is lit from there and every shadow runs away from it.
import { dab, ink, leaves, mix, pick, rnd, shape, wash } from "./brush.js";
import { boy, castShadow, father, girl, teacher, walker } from "./people.js";

const SEPIA = "#6d4020";
const DARK = "#3a241a";
const SUN = [905, 292];
const HORIZON = 395;
const GOLD_LEAF = {
  light: ["#ffe08a", "#f8d06c", "#f3c95e"],
  mid: ["#e2b24a", "#cdb052", "#dfa045"],
  dark: ["#b98f3c", "#a08f3f", "#c07c36"],
  line: "#7a4c1e",
};
const FLAME_TREE = {
  light: ["#f0d468", "#dfcf62", "#f6dc7c"],
  mid: ["#b9b14b", "#a4a748", "#cbb44c"],
  dark: ["#7d8b40", "#8b8a3c", "#6d7c3c"],
  line: "#59431a",
  flowers: ["#e8512f", "#f2703a", "#d8402c", "#f58a4a"],
};

function sky(g) {
  const base = g.createLinearGradient(0, 0, 0, 460);
  for (const [t, c] of [
    [0, "#f3b09a"],
    [0.3, "#f8bd8c"],
    [0.58, "#fcd07e"],
    [0.8, "#ffe28c"],
    [1, "#ffe9a6"],
  ])
    base.addColorStop(t, c);
  g.fillStyle = base;
  g.fillRect(0, 0, 1600, 900);
  // Wet-in-wet blooms.
  for (let i = 0; i < 90; i++) {
    const [x, y, r] = [rnd(-100, 1700), rnd(-60, 330), rnd(60, 240)];
    const c = pick(
      y < 150
        ? ["#f09a8c", "#f7c39a", "#eea07c", "#ffd9ac"]
        : ["#fbc56c", "#ffdf94", "#f6b070", "#fff0b4"],
    );
    const bloom = g.createRadialGradient(x, y, 0, x, y, r);
    bloom.addColorStop(0, c + "66");
    bloom.addColorStop(0.7, c + "33");
    bloom.addColorStop(1, c + "00");
    g.fillStyle = bloom;
    g.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
  // Flat washes laid over each other, each with the darker rim it dried with.
  for (const [x, y, rx, ry, c] of [
    [250, 60, 420, 70, "#f0a08a"],
    [820, 30, 380, 48, "#f3ab8c"],
    [1330, 70, 400, 80, "#ef9d86"],
    [420, 190, 380, 46, "#f8c07c"],
    [1240, 200, 330, 50, "#f6b57a"],
    [760, 330, 520, 40, "#ffd98a"],
  ])
    wash(g, ellipse(x, y, rx, ry), {
      color: c,
      a: 0.34,
      loose: 26,
      edge: 0.42,
      vary: 0.5,
      tooth: 0.5,
      blend: "source-over",
    });
  for (const [r, stops] of [
    [560, ["#fff0a0cc", "#ffe07a66", "#ffd06a00"]],
    [170, ["#fffbe0ff", "#fff2a8cc", "#ffe98a00"]],
  ]) {
    const glow = g.createRadialGradient(...SUN, 0, ...SUN, r);
    stops.forEach((c, i) => glow.addColorStop([0, 0.4, 1][i], c));
    g.fillStyle = glow;
    g.fillRect(0, 0, 1600, 900);
  }
  g.filter = "blur(7px)";
  for (let i = 0; i < 9; i++)
    dab(g, SUN[0] + rnd(-13, 13), SUN[1] + rnd(-9, 9), rnd(12, 24), "#fffdf0", 0.6, 0.9);
  g.filter = "none";
}

function clouds(g) {
  const bank = (cx, cy, w, n) => {
    for (let i = 0; i < n; i++) {
      const u = rnd(-1, 1);
      const [x, y] = [cx + u * w, cy + rnd(-1, 1) * 15 * (1 - u * u) + rnd(-3, 3)];
      const near = Math.max(0, 1 - Math.hypot(x - SUN[0], y - SUN[1]) / 420);
      dab(
        g,
        x,
        y,
        rnd(10, 30) * (1.1 - 0.6 * Math.abs(u)),
        mix(pick(["#ee9c78", "#e98e74", "#f4ab7c"]), "#ffd370", near * 0.7),
        rnd(0.12, 0.34),
        0.4,
      );
    }
    for (let i = 0; i < n / 9; i++) {
      const x = cx + rnd(-0.8, 0.8) * w;
      const y = cy + rnd(-10, 14);
      ink(
        g,
        [
          [x - 16, y],
          [x, y - 3],
          [x + 18, y + 1],
        ],
        { w: 1.1, color: "#cf7a55", alpha: 0.5, dry: 0.3 },
      );
    }
  };
  bank(180, 120, 190, 80);
  bank(700, 176, 130, 62);
  bank(1080, 232, 120, 52);
  bank(1150, 78, 210, 84);
  bank(1480, 160, 150, 50);
  bank(470, 262, 130, 44);
}

function farLand(g) {
  const ridge = (pts, fill, a) => {
    const base = [...pts, [pts.at(-1)[0], 440], [pts[0][0], 440]];
    wash(g, base, {
      color: fill,
      a,
      sharp: false,
      loose: 3,
      edge: 0.2,
      vary: 0.45,
      tint: ["#f4c27a"],
      blend: "source-over",
    });
    ink(g, pts, { w: 2.2, color: "#8f4a28", dry: 0.3, wobble: 3, alpha: 0.85 });
  };
  ridge(
    [
      [-40, 330],
      [120, 268],
      [260, 300],
      [420, 244],
      [600, 318],
      [760, 344],
      [880, 362],
      [1010, 330],
      [1150, 286],
      [1290, 318],
      [1660, 270],
    ],
    "#efae84",
    0.9,
  );
  ridge(
    [
      [-40, 370],
      [150, 332],
      [340, 356],
      [560, 346],
      [740, 374],
      [900, 382],
      [1080, 364],
      [1240, 350],
      [1660, 366],
    ],
    "#e4a062",
    0.9,
  );
  for (let i = 0; i < 90; i++) {
    const x = rnd(0, 1250);
    const y = rnd(345, 385);
    ink(
      g,
      [
        [x - 6, y],
        [x - 1, y - 5],
        [x + 6, y - 1],
      ],
      { w: 1.1, color: "#a8592f", dry: 0.1, alpha: 0.6 },
    );
  }
  // Fields and terraces hatched on the slopes.
  for (let i = 0; i < 70; i++) {
    const [x, y] = [rnd(-10, 1100), rnd(300, 362)];
    ink(
      g,
      [
        [x, y],
        [x + rnd(8, 22), y + rnd(3, 9)],
      ],
      { w: 1.3, color: "#9c5530", dry: 0.25, alpha: 0.6 },
    );
  }
  // Rice fields catching the light.
  wash(
    g,
    [
      [-20, 380],
      [1300, 378],
      [1300, 450],
      [-20, 450],
    ],
    { color: "#f3cf62", a: 1, sharp: true, tint: ["#d8bf5a", "#ffe894"], blend: "source-over" },
  );
  for (let i = 0; i < 40; i++) {
    const [x, y] = [rnd(0, 1250), rnd(386, 402)];
    ink(
      g,
      [
        [x, y],
        [x + rnd(20, 70), y + rnd(-1, 1)],
      ],
      { w: 1.2, color: "#c08a34", dry: 0.35, alpha: 0.6 },
    );
  }
  const house = (x, y, k) => {
    shape(
      g,
      [
        [x, y],
        [x, y - 22 * k],
        [x + 58 * k, y - 22 * k],
        [x + 58 * k, y],
      ],
      { sharp: true, fill: "#f3cc86", w: 1.5, line: SEPIA },
    );
    shape(
      g,
      [
        [x - 7 * k, y - 20 * k],
        [x + 9 * k, y - 42 * k],
        [x + 50 * k, y - 42 * k],
        [x + 66 * k, y - 20 * k],
      ],
      { sharp: true, fill: "#d57f52", w: 1.6, line: SEPIA },
    );
    for (let i = 1; i < 7; i++)
      ink(
        g,
        [
          [x + (6 + i * 6.6) * k, y - 41 * k],
          [x + (-6 + i * 10) * k, y - 21 * k],
        ],
        { w: 0.9, color: SEPIA, dry: 0.3 },
      );
    shape(
      g,
      [
        [x + 22 * k, y],
        [x + 22 * k, y - 14 * k],
        [x + 32 * k, y - 14 * k],
        [x + 32 * k, y],
      ],
      { sharp: true, fill: "#a8683c", w: 1.1, line: SEPIA },
    );
  };
  house(716, 402, 0.95);
  house(792, 398, 0.7);
  house(1012, 400, 0.85);
  for (const [x, y, rx, ry] of [
    [690, 382, 34, 26],
    [845, 386, 24, 16],
    [985, 380, 26, 26],
    [1085, 372, 42, 36],
    [560, 372, 60, 34],
    [440, 366, 70, 42],
    [300, 370, 70, 36],
    [120, 362, 110, 48],
  ]) {
    leaves(g, x, y, rx, ry, { ...GOLD_LEAF, size: 6 });
  }
}

function ground(g) {
  wash(
    g,
    [
      [-20, 432],
      [1620, 432],
      [1620, 920],
      [-20, 920],
    ],
    {
      color: "#fbe3a8",
      a: 1,
      paper: null,
      sharp: true,
      edge: 0,
      loose: 2,
      vary: 0.4,
      tint: ["#fff3cc", "#ffeab8", "#f6cf8e"],
      blend: "source-over",
      tooth: 0.05,
    },
  );
  // The path of light from the gate.
  for (const [w, a] of [
    [330, "55"],
    [170, "77"],
  ]) {
    const beam = g.createRadialGradient(905, 440, 10, 905, 560, w * 1.6);
    beam.addColorStop(0, "#fffbe0" + a);
    beam.addColorStop(1, "#fff6cc00");
    g.fillStyle = beam;
    g.fillRect(300, 432, 1250, 480);
  }
  for (let i = 0; i < 150; i++) {
    const y = 445 + 455 * rnd() ** 1.3;
    const k = (y - 380) / 520;
    const x = rnd(0, 1600);
    ink(
      g,
      [
        [x, y],
        [x + 10 * k, y + 2 * k],
        [x + rnd(16, 60) * k, y],
      ],
      { w: 1 + 1.7 * k, color: "#9a5f34", dry: 0.35, alpha: 0.7 },
    );
  }
  // Pebbles and scuffs.
  for (let i = 0; i < 90; i++) {
    const y = 455 + 440 * rnd() ** 1.2;
    const k = 0.3 + (y - 380) / 520;
    const x = rnd(0, 1600);
    ink(
      g,
      [
        [x - 4 * k, y],
        [x, y - 3.4 * k],
        [x + 4 * k, y],
      ],
      { w: 1.5 * k, color: SEPIA, dry: 0, alpha: 0.7 },
    );
  }
}

function gate(g) {
  const wall = (x0, x1) => {
    shape(
      g,
      [
        [x0, 442],
        [x0, 407],
        [x1, 407],
        [x1, 442],
      ],
      { sharp: true, fill: "#efc073", a: 0.9, w: 1.7, line: SEPIA },
    );
    ink(
      g,
      [
        [x0, 411],
        [x1, 411],
      ],
      { w: 1.3, color: SEPIA, dry: 0.3 },
    );
    for (let x = x0 + 20; x < x1; x += rnd(30, 60))
      ink(
        g,
        [
          [x, 412],
          [x + 1, 440],
        ],
        { w: 1, color: SEPIA, dry: 0.4, alpha: 0.6 },
      );
    // Coping, cracks in the plaster, grass at the foot.
    for (let x = x0 + 6; x < x1; x += rnd(7, 19)) {
      const y = rnd(414, 434);
      ink(
        g,
        [
          [x, y],
          [x + rnd(3, 9), y + rnd(-2, 3)],
        ],
        { w: 1.3, color: SEPIA, dry: 0.1, alpha: 0.75 },
      );
      ink(
        g,
        [
          [x, 444],
          [x + rnd(-4, 4), 444 - rnd(5, 12)],
        ],
        { w: 1.4, color: "#6f5a2a", dry: 0, alpha: 0.85 },
      );
    }
  };
  wall(-20, 842);
  wall(968, 1210);
  for (const x of [842, 950]) {
    shape(
      g,
      [
        [x, 446],
        [x, 342],
        [x + 20, 342],
        [x + 20, 446],
      ],
      { sharp: true, fill: "#e8a95e", w: 2, line: DARK, shift: x < 900 ? [-2, 0] : [2, 0] },
    );
    shape(
      g,
      [
        [x - 5, 343],
        [x + 10, 330],
        [x + 25, 343],
      ],
      { sharp: true, fill: "#c8663f", w: 1.8, line: DARK },
    );
  }
  shape(
    g,
    [
      [836, 358],
      [870, 347],
      [905, 343],
      [942, 347],
      [976, 358],
      [976, 372],
      [942, 361],
      [905, 357],
      [870, 361],
      [836, 372],
    ],
    { fill: "#c8663f", w: 2, line: DARK },
  );
  // Gate leaves, open.
  for (const [a, b] of [
    [862, 878],
    [932, 948],
  ]) {
    for (let i = 0; i < 4; i++)
      ink(
        g,
        [
          [a + ((b - a) * i) / 3, 384],
          [a + ((b - a) * i) / 3, 446],
        ],
        { w: 1.7, color: "#4d6f63", dry: 0 },
      );
    ink(
      g,
      [
        [a, 390],
        [b, 386],
      ],
      { w: 1.6, color: "#4d6f63", dry: 0 },
    );
    ink(
      g,
      [
        [a, 436],
        [b, 440],
      ],
      { w: 1.6, color: "#4d6f63", dry: 0 },
    );
  }
}

/** The classroom wing: every line runs to one point on the horizon left of the picture's sun. */
function building(g) {
  const V = [850, HORIZON];
  const z = (x, k) => V[1] + (x - V[0]) * k; // height of a line of slope k at x
  const quad = (x0, x1, top, bottom) => [
    [x0, z(x0, top)],
    [x1, z(x1, top)],
    [x1, z(x1, bottom)],
    [x0, z(x0, bottom)],
  ];
  const L = 1130;
  const E = 1640;
  // Gable end, plinth and wall.
  shape(g, quad(L, E, -0.37, 0.27), {
    sharp: true,
    fill: "#f2c263",
    a: 0.95,
    w: 2.2,
    line: DARK,
    tint: ["#f8d885", "#e8a850"],
  });
  // Shade under the eave falls in a band, deepest at the top.
  wash(g, quad(L, E, -0.37, -0.23), { color: "#b9776a", a: 0.6, sharp: true, edge: 0.1 });
  const xs = [1130, 1174, 1228, 1296, 1382, 1494, 1640];
  for (let i = 0; i < xs.length - 1; i++) {
    const [a, b] = [xs[i], xs[i + 1]];
    const m = (t) => a + (b - a) * t;
    if (i % 2 === 0) {
      shape(g, quad(m(0.3), m(0.72), -0.17, 0.235), {
        sharp: true,
        paper: "#8f6a4a",
        fill: "#5b4a48",
        a: 0.7,
        w: 1.8,
        line: DARK,
      });
      shape(g, quad(m(0.2), m(0.32), -0.175, 0.24), {
        sharp: true,
        fill: "#6fa08c",
        w: 1.7,
        line: DARK,
      });
      shape(g, quad(m(0.7), m(0.84), -0.175, 0.24), {
        sharp: true,
        fill: "#6fa08c",
        w: 1.7,
        line: DARK,
      });
    } else {
      shape(g, quad(m(0.3), m(0.72), -0.15, 0.08), {
        sharp: true,
        paper: "#ffe9a8",
        fill: "#f7c65c",
        a: 0.8,
        w: 1.8,
        line: DARK,
      });
      ink(
        g,
        [
          [m(0.51), z(m(0.51), -0.15)],
          [m(0.51), z(m(0.51), 0.08)],
        ],
        { w: 1.6, color: DARK, dry: 0 },
      );
      ink(
        g,
        [
          [m(0.3), z(m(0.3), -0.04)],
          [m(0.72), z(m(0.72), -0.04)],
        ],
        { w: 1.6, color: DARK, dry: 0 },
      );
      for (const [p, q] of [
        [0.14, 0.3],
        [0.72, 0.9],
      ]) {
        shape(g, quad(m(p), m(q), -0.155, 0.085), {
          sharp: true,
          fill: "#6fa08c",
          w: 1.7,
          line: DARK,
        });
        for (let k = -0.13; k < 0.07; k += 0.032)
          ink(
            g,
            [
              [m(p + 0.02), z(m(p), k)],
              [m(q - 0.02), z(m(q), k)],
            ],
            { w: 1, color: "#39564b", dry: 0.1 },
          );
      }
    }
  }
  // Floor of the corridor, then the posts in front of it.
  shape(
    g,
    [
      [L - 26, z(L - 26, 0.3)],
      [E, z(E, 0.27)],
      [E, z(E, 0.36)],
      [L - 34, z(L - 34, 0.37)],
    ],
    { sharp: true, fill: "#e9c491", w: 2.2, line: DARK, tint: ["#ffe9b8"] },
  );
  ink(
    g,
    [
      [L - 30, z(L - 30, 0.325)],
      [E, z(E, 0.315)],
    ],
    { w: 1.5, color: DARK, dry: 0.25 },
  );
  for (const x of [1112, 1158, 1216, 1290, 1384, 1508]) {
    const w = (x - V[0]) * 0.042;
    wash(
      g,
      [
        [x + w, z(x, 0.31)],
        [x + w * 2.8, z(x, 0.31)],
        [x + w * 5.5, z(x, -0.1)],
        [x + w * 4, z(x, -0.1)],
      ],
      { color: "#b9776a", a: 0.4, sharp: true, edge: 0 },
    );
    shape(
      g,
      [
        [x, z(x, -0.35)],
        [x + w, z(x + w, -0.35)],
        [x + w, z(x + w, 0.32)],
        [x, z(x, 0.32)],
      ],
      {
        sharp: true,
        paper: "#fff3cf",
        fill: "#f6cd80",
        a: 0.75,
        shift: [w * 0.35, 0],
        w: 2,
        line: DARK,
      },
    );
  }
  // Roof: courses of clay tile.
  const eave = [
    [L - 44, z(L - 44, -0.345)],
    [E, z(E, -0.4)],
  ];
  const top = [
    [L + 30, z(L + 30, -0.52)],
    [E, z(E, -0.63)],
  ];
  shape(g, [eave[0], top[0], top[1], eave[1]], {
    sharp: true,
    paper: "#ffd9a0",
    fill: "#cf6f45",
    a: 0.95,
    w: 2.6,
    line: DARK,
    tint: ["#e08a52", "#b85a3c", "#eea065"],
  });
  const along = (p, q, t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
  for (let r = 1; r < 6; r++)
    ink(g, [along(eave[0], top[0], r / 6), along(eave[1], top[1], r / 6)], {
      w: 1.5,
      color: "#7d3a22",
      dry: 0.28,
      wobble: 1.4,
    });
  for (let i = 0; i <= 46; i++) {
    const t = (i / 46) ** 1.45;
    for (let r = 0; r < 6; r++) {
      if (rnd() < 0.22) continue;
      const at = (s) => along(along(eave[0], eave[1], s), along(top[0], top[1], s), r / 6);
      const [a, b] = [at(t), at(Math.min(1, ((i + 0.85) / 46) ** 1.45))];
      const sag = 3 + 7 * t;
      ink(g, [a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + sag], b], {
        w: 1.2 + 0.7 * t,
        color: "#7d3a22",
        dry: 0.1,
        alpha: 0.85,
      });
    }
  }
  for (let i = 0; i < 40; i++) {
    const [a, b] = [
      along(eave[0], eave[1], (i / 40) ** 1.45),
      along(eave[0], eave[1], ((i + 0.8) / 40) ** 1.45),
    ];
    ink(g, [a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + 5 * (0.3 + i / 40)], b], {
      w: 1.7,
      color: DARK,
      dry: 0,
    });
  }
  ink(
    g,
    [
      [top[0][0] - 4, top[0][1] - 4],
      [top[1][0], top[1][1] - 5],
    ],
    { w: 5, color: "#a34f33", dry: 0.03 },
  );
}

/** The school drum on its stand; it starts and ends every period. */
export function drum(g) {
  for (const s of [-1, 1]) {
    ink(
      g,
      [
        [s * 34, 0],
        [s * 24, -70],
      ],
      { w: 7, color: "#7a4526", dry: 0 },
    );
    ink(
      g,
      [
        [s * 30, -30],
        [s * 12, -30],
      ],
      { w: 5, color: "#7a4526", dry: 0 },
    );
  }
  shape(
    g,
    [
      [-36, -100],
      [-28, -128],
      [28, -128],
      [36, -100],
      [28, -58],
      [-28, -58],
    ],
    { fill: "#c8452f", a: 1, w: 2.8, line: DARK, shift: [2, 0] },
  );
  for (const x of [-20, 0, 20])
    ink(
      g,
      [
        [x * 0.9, -124],
        [x * 1.25, -94],
        [x * 0.9, -62],
      ],
      { w: 1.5, color: "#7a2418", dry: 0.15 },
    );
  shape(
    g,
    [
      [-30, -128],
      [0, -138],
      [30, -128],
      [0, -118],
    ],
    { fill: "#f6dcae", a: 0.9, w: 2.4, line: DARK },
  );
  for (const y of [-116, -68])
    for (let x = -26; x <= 26; x += 7.5) dab(g, x, y + Math.abs(x) * -0.08, 1.9, DARK, 0.9, 1);
}

function plant(g, x, y, k, bloom) {
  shape(
    g,
    [
      [x - 20 * k, y - 34 * k],
      [x + 20 * k, y - 34 * k],
      [x + 14 * k, y],
      [x - 14 * k, y],
    ],
    { fill: "#c9774a", w: 2, line: DARK, shift: [2, 0] },
  );
  ink(
    g,
    [
      [x - 23 * k, y - 34 * k],
      [x + 23 * k, y - 34 * k],
    ],
    { w: 5 * k, color: "#8d4a2c", dry: 0 },
  );
  leaves(g, x, y - 62 * k, 32 * k, 30 * k, { ...FLAME_TREE, size: 7 * k, flowers: bloom });
}

function tufts(g, x0, x1, y, k, n) {
  for (let i = 0; i < n; i++) {
    const [x, b] = [rnd(x0, x1), y + rnd(-7, 7) * k];
    dab(g, x, b - 4 * k, 9 * k, pick(["#c9b350", "#e2c565", "#a6a148"]), 0.5, 0.5);
    for (let j = 0; j < 4; j++) {
      const lean = rnd(-9, 9) * k;
      ink(
        g,
        [
          [x + j * 2 * k, b],
          [x + j * 2 * k + lean * 0.4, b - 9 * k],
          [x + j * 2 * k + lean, b - rnd(12, 20) * k],
        ],
        { w: 1.8 * k, color: pick(["#6f6a2c", "#8b7a30", "#59431a"]), dry: 0 },
      );
    }
  }
}

const ellipse = (x, y, a, b) =>
  Array.from({ length: 24 }, (_, i) => [
    x + Math.cos((i * Math.PI) / 12) * a,
    y + Math.sin((i * Math.PI) / 12) * b,
  ]);

/** Ô ăn quan, the pebble game, scratched on the yard with a bit of brick. */
function game(g) {
  const chalk = { w: 2.2, color: "#bf6a48", dry: 0.05, wobble: 0.8, alpha: 0.8 }; // a piece of soft brick
  const at = (u, v) => [842 + u * 128 - v * 44, 668 + v * 46 + u * 6];
  for (const v of [0, 0.5, 1]) ink(g, [at(0, v), at(0.5, v), at(1, v)], chalk);
  for (let i = 0; i <= 5; i++) ink(g, [at(i / 5, 0), at(i / 5, 1)], chalk);
  for (const [u, s] of [
    [0, -1],
    [1, 1],
  ])
    ink(g, [at(u, 0), at(u + s * 0.17, 0.25), at(u + s * 0.17, 0.75), at(u, 1)], chalk);
  for (let i = 0; i < 26; i++) {
    const [x, y] = at(
      (Math.floor(rnd(5)) + rnd(0.3, 0.7)) / 5,
      pick([0.25, 0.75]) + rnd(-0.1, 0.1),
    );
    dab(g, x, y, 2.6, pick(["#8b6a58", "#6d4a3c", "#a9806a"]), 1, 0.7);
  }
}

function trunk(g) {
  const bark = {
    paper: "#ffdf9e",
    fill: "#94633f",
    a: 0.95,
    w: 3,
    line: DARK,
    tint: ["#d89a55", "#6a4636", "#b9824c"],
    shift: [-6, 0],
    vary: 0.75,
    edge: 0.6,
    loose: 2,
  };
  const limb = (pts, w0, w1, w = 2.6) => {
    const side = (s) =>
      pts.map(([x, y], i) => {
        const [a, b] = [pts[Math.max(0, i - 1)], pts[Math.min(pts.length - 1, i + 1)]];
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const r = (s * (w0 + ((w1 - w0) * i) / (pts.length - 1))) / 2;
        return [x - ((b[1] - a[1]) / l) * r, y + ((b[0] - a[0]) / l) * r];
      });
    shape(g, [...side(1), ...side(-1).reverse()], { ...bark, w });
  };
  wash(g, ellipse(671, 590, 146, 23), { color: "#d09a62", a: 0.8, edge: 0.3 });
  ink(g, ellipse(671, 588, 148, 24).slice(12), { w: 2, color: DARK, dry: 0.12 });
  // Upright limbs first; the trunk's own fork covers where they start.
  limb(
    [
      [668, 380],
      [676, 300],
      [660, 210],
      [676, 120],
      [662, 50],
    ],
    30,
    7,
  );
  limb(
    [
      [618, 330],
      [592, 260],
      [596, 190],
      [566, 100],
    ],
    22,
    5,
  );
  limb(
    [
      [728, 320],
      [764, 240],
      [778, 170],
      [822, 90],
    ],
    22,
    5,
  );
  shape(
    g,
    [
      [560, 594],
      [600, 572],
      [622, 532],
      [630, 474],
      [622, 420],
      [606, 366],
      [566, 304],
      [508, 250],
      [420, 214],
      [336, 190],
      [338, 182],
      [424, 198],
      [520, 226],
      [590, 278],
      [626, 326],
      [650, 356],
      [666, 370],
      [682, 350],
      [712, 306],
      [762, 250],
      [850, 204],
      [946, 168],
      [948, 176],
      [858, 222],
      [782, 272],
      [738, 330],
      [712, 382],
      [702, 436],
      [708, 500],
      [724, 548],
      [752, 578],
      [782, 594],
      [734, 588],
      [704, 600],
      [672, 588],
      [636, 602],
      [604, 588],
    ],
    bark,
  );
  // Bark runs with the trunk and into the roots.
  for (let i = 0; i < 80; i++) {
    const t = rnd();
    const y = 372 + 200 * t;
    const half = 34 + 26 * Math.max(0, t - 0.62) * 2.4;
    const u = rnd(-0.85, 0.85);
    const x = 667 + u * half;
    const lean = u * 16 * Math.max(0.1, t - 0.5);
    ink(
      g,
      [
        [x, y],
        [x + lean * 0.5 + rnd(-3, 3), y + rnd(8, 16)],
        [x + lean, y + rnd(18, 34)],
      ],
      { w: rnd(1, 2.4), color: DARK, dry: 0.2, alpha: 0.7 },
    );
  }
  shape(
    g,
    [
      [640, 440],
      [652, 426],
      [662, 442],
      [654, 462],
      [642, 458],
    ],
    { paper: "#94633f", fill: "#6a4636", w: 1.8, line: DARK },
  );
  // The brick ring pupils sit on.
  const ring = (y, a, b, from, end) =>
    Array.from({ length: 25 }, (_, i) => from + ((end - from) * i) / 24).map((q) => [
      671 + Math.cos(q) * a,
      y + Math.sin(q) * b,
    ]);
  shape(g, [...ring(588, 148, 24, 0, Math.PI), ...ring(618, 146, 24, Math.PI, 0)], {
    fill: "#cf7f55",
    a: 0.95,
    w: 2.4,
    line: DARK,
    tint: ["#e8a673", "#b5623f"],
  });
  for (const [row, off] of [
    [0, 0],
    [1, 0.5],
  ]) {
    for (let i = 1; i < 16; i++) {
      const q = ((i + off) / 16.5) * Math.PI;
      const [x, y] = [671 + Math.cos(q) * 147, 590 + row * 14 + Math.sin(q) * 24];
      ink(
        g,
        [
          [x, y],
          [x, y + 13],
        ],
        { w: 1.4, color: DARK, dry: 0.1 },
      );
    }
  }
  ink(g, ring(603, 147, 24, 0.05, Math.PI - 0.05), { w: 1.5, color: DARK, dry: 0.15 });
  tufts(g, 560, 780, 596, 0.8, 16);
}

function land(g) {
  farLand(g);
  ground(g);
  gate(g);
  // The father and his bicycle throw one shadow, from his shoes and both wheels.
  wash(
    g,
    [
      [874, 455],
      [929, 455],
      [938, 470],
      [926, 478],
      [900, 476],
      [886, 492],
      [868, 493],
    ],
    { color: "#b07b6c", a: 0.62, loose: 1, edge: 0.12, tint: ["#c98f6a", "#9a7286"] },
  );
  building(g);
  tufts(g, -10, 840, 446, 0.6, 46);
  tufts(g, 970, 1110, 446, 0.6, 14);
  // Shade of the trunk and the ring.
  wash(
    g,
    [
      [590, 640],
      [760, 640],
      [700, 720],
      [640, 790],
      [540, 822],
      [400, 800],
      [500, 722],
    ],
    { color: "#b9806c", a: 0.55, loose: 6, edge: 0.1, tint: ["#d09a72", "#9a7286"] },
  );
  // The drum stands in the yard, clear of the corridor.
  castShadow(g, 1208, 560, 100, 84, [905, 395]);
  g.save();
  g.translate(1208, 562);
  g.scale(0.84, 0.84);
  drum(g);
  g.restore();
  for (const [x, y, k] of [
    [1500, 700, 1.15],
    [1586, 748, 1.45],
  ]) {
    castShadow(g, x, y, 70 * k, 46 * k, [905, 395]);
    plant(g, x, y, k, k > 1.2 ? FLAME_TREE.flowers : ["#fff3df", "#f7d9c8"]);
  }
  game(g);
  // Fallen petals.
  for (let i = 0; i < 190; i++) {
    const y = 610 + 280 * rnd();
    dab(
      g,
      640 + rnd(-1, 1) * (230 + (y - 600)),
      y,
      rnd(1.6, 4.4) * (y / 700),
      pick(FLAME_TREE.flowers),
      0.8,
      0.5,
    );
  }
  tufts(g, -10, 420, 888, 2.1, 26);
  tufts(g, 1380, 1610, 890, 2.1, 18);
}

/** Canopy clumps, each its own layer so they sway out of step. */
const CLUMPS = {
  canopyBack: [
    [560, 96, 120, 56],
    [690, 66, 130, 56],
    [800, 100, 104, 50],
    [640, 170, 130, 50],
    [470, 170, 96, 44],
    [820, 176, 84, 34],
  ],
  canopyLeft: [
    [320, 196, 92, 44],
    [420, 132, 104, 52],
    [430, 232, 82, 30],
    [530, 176, 88, 42],
    [520, 58, 90, 40],
  ],
  canopyRight: [
    [930, 176, 84, 34],
    [890, 112, 96, 46],
    [780, 34, 96, 38],
    [780, 222, 72, 26],
    [700, 128, 86, 38],
  ],
};
const clump = (name) => (g) => {
  for (const [x, y, rx, ry] of CLUMPS[name]) {
    leaves(g, x, y, rx, ry, { ...FLAME_TREE, size: 11, dense: 0.95, sun: [0.55, 0.85] });
    // The bottom of every clump is inked, as the far trees are.
    for (let i = 0; i < rx / 9; i++) {
      const q = rnd(0.1, Math.PI - 0.1);
      const [px, py, r] = [x + Math.cos(q) * rx, y + Math.sin(q) * ry, rnd(6, 13)];
      ink(
        g,
        [
          [px - r, py - 2],
          [px - r * 0.3, py + 5],
          [px + r * 0.4, py + 1],
          [px + r, py + 4],
        ],
        { w: 1.9, color: FLAME_TREE.line, dry: 0.05, alpha: 0.8 },
      );
    }
  }
};

/** Shade of the crown, where the trunk's shadow ends, with the sun coming through the leaves. */
function dapple(g) {
  const at = (q, k) => [350 + Math.cos(q) * 420 * k, 838 + Math.sin(q) * 74 * k];
  const shade = { color: "#b9806c", a: 0.55, edge: 0.1, tint: ["#d09a72", "#9a7286"] };
  wash(
    g,
    Array.from({ length: 30 }, (_, i) => at((i / 30) * Math.PI * 2, rnd(0.8, 1.02))),
    { ...shade, loose: 9 },
  );
  const leaf = (x, y, r) => {
    g.beginPath();
    g.ellipse(x, y, r, r * 0.36, rnd(-0.35, 0.35), 0, 7);
    g.fill();
  };
  // Where the trunk's shadow (in land) comes in, one shade and not two.
  g.globalCompositeOperation = "destination-out";
  g.filter = "blur(5px)";
  g.beginPath();
  for (const p of [
    [500, 722],
    [700, 720],
    [640, 790],
    [540, 822],
    [400, 800],
  ])
    g.lineTo(...p);
  g.fill();
  g.filter = "none";
  g.globalCompositeOperation = "source-over";
  // Single leaves past the rim, then holes of light, thickest toward it.
  g.fillStyle = "#b9806c";
  g.globalAlpha = 0.45;
  for (let i = 0; i < 90; i++) leaf(...at(rnd(Math.PI * 2), rnd(1, 1.13)), rnd(5, 13));
  g.globalCompositeOperation = "destination-out";
  for (let i = 0; i < 46; i++) {
    const [x, y] = at(rnd(Math.PI * 2), Math.sqrt(rnd(0.08, 1)));
    for (let j = 0; j < 7; j++) {
      g.globalAlpha = rnd(0.6, 1);
      leaf(x + rnd(-34, 34), y + rnd(-9, 9), rnd(5, 15));
    }
  }
  g.globalAlpha = 1;
  g.globalCompositeOperation = "source-over";
}

function branch(g) {
  ink(
    g,
    [
      [1610, 20],
      [1500, 44],
      [1400, 34],
      [1318, 60],
    ],
    { w: 7, color: DARK, dry: 0 },
  );
  ink(
    g,
    [
      [1500, 44],
      [1440, 92],
      [1400, 118],
    ],
    { w: 4.5, color: DARK, dry: 0 },
  );
  for (const [x, y, rx, ry] of [
    [1560, 24, 80, 44],
    [1450, 30, 78, 34],
    [1360, 56, 58, 28],
    [1424, 104, 46, 26],
  ])
    leaves(g, x, y, rx, ry, { ...FLAME_TREE, size: 12, sun: [-0.8, 0.6] });
}

const place = (x, y, k, draw) => (g, frame) => {
  g.translate(x, y);
  g.scale(k, k);
  draw(g, frame);
};

function flag(g, frame) {
  const phase = (frame / 4) * Math.PI * 2;
  const wave = (u) => Math.sin(u * 5.2 - phase) * 5 * u;
  const edge = (y) =>
    Array.from({ length: 9 }, (_, i) => [(i / 8) * 92, y + wave(i / 8) + (i / 8) * 5]);
  shape(g, [...edge(0), ...edge(60).reverse()], {
    sharp: false,
    fill: "#dc3a2a",
    a: 1,
    tooth: 0.12,
    vary: 0.3,
    w: 2.4,
    line: DARK,
  });
  const [cx, cy] = [46, 32 + wave(0.5)];
  const star = Array.from({ length: 10 }, (_, i) => {
    const r = i % 2 ? 7 : 17;
    const q = -Math.PI / 2 + (i * Math.PI) / 5;
    return [cx + Math.cos(q) * r, cy + Math.sin(q) * r];
  });
  shape(g, star, { sharp: true, paper: "#ffd94f", fill: "#ffd23a", a: 0.8, w: 1, line: "#b9781e" });
}

function pole(g) {
  g.save();
  g.translate(-26, 0);
  ink(
    g,
    [
      [1052, 548],
      [1053, 330],
      [1052, 112],
    ],
    { w: 6, color: "#8a6a4c", dry: 0, wobble: 0.4 },
  );
  ink(
    g,
    [
      [1054.5, 546],
      [1055.5, 330],
      [1054, 114],
    ],
    { w: 2, color: DARK, dry: 0.12, wobble: 0.4 },
  );
  dab(g, 1052, 108, 6, "#e9b040", 1, 1);
  shape(
    g,
    [
      [1020, 560],
      [1030, 540],
      [1076, 540],
      [1088, 560],
    ],
    { sharp: true, fill: "#e6b780", w: 2, line: DARK },
  );
  shape(
    g,
    [
      [1006, 578],
      [1018, 558],
      [1090, 558],
      [1104, 578],
    ],
    { sharp: true, fill: "#dca871", w: 2.2, line: DARK },
  );
  g.restore();
}

const shadows = (g) => {
  wash(
    g,
    [
      [1022, 574],
      [1032, 574],
      [1172, 772],
      [1160, 774],
    ],
    { color: "#a9747a", a: 0.6, sharp: true, edge: 0.1 },
  );
  for (const [x, y, h, w] of [
    [1030, 578, 210, 24],
    [1115, 792, 230, 92],
    [1300, 742, 210, 84],
    [1412, 640, 150, 48],
  ]) {
    castShadow(g, x, y, h, w, [SUN[0], HORIZON]);
  }
};

/** Bottom to top. box: where the layer sits, in picture units; frames: how many drawings it has. */
export const LAYERS = {
  sky: { box: [0, 0, 1600, 900], opaque: true, draw: sky },
  clouds: { box: [0, 30, 1600, 280], draw: clouds },
  land: {
    box: [0, 0, 1600, 900],
    draw(g) {
      land(g);
      pole(g);
      shadows(g);
      place(888, 455, 0.36, father)(g);
    },
  },
  flag: {
    box: [1024, 110, 106, 86],
    frames: 4,
    draw: (g, frame) => place(1028, 120, 1, flag)(g, frame),
  },
  canopyBack: { box: [320, 0, 640, 260], draw: clump("canopyBack") },
  tree: { box: [330, 30, 640, 650], draw: trunk },
  canopyLeft: { box: [190, 0, 480, 270], draw: clump("canopyLeft") },
  canopyRight: { box: [590, 0, 450, 270], draw: clump("canopyRight") },
  dapple: { box: [-40, 600, 1020, 300], draw: dapple },
  walkers: {
    box: [912, 410, 120, 150],
    frames: 2,
    draw(g, frame) {
      for (const [x, y, look] of [
        [944, 500, { step: frame ? 1 : -1 }],
        [976, 508, { step: frame ? -1 : 1, bag: "#5f8f86", braids: true }],
      ]) {
        castShadow(g, x, y, 50, 20, [SUN[0], HORIZON]);
        g.save();
        place(x, y, 0.37, (h) => walker(h, look))(g);
        g.restore();
      }
    },
  },
  teacher: {
    box: [1342, 394, 130, 260],
    frames: 2,
    draw: (g, frame) => place(1412, 640, 0.74, teacher)(g, frame),
  },
  girl: {
    box: [990, 470, 220, 330],
    frames: 3,
    draw: (g, frame) => place(1115, 792, 1, girl)(g, [0, 0.5, 1][frame]),
  },
  boy: {
    box: [1198, 440, 210, 310],
    frames: 2,
    draw: (g, frame) => place(1300, 742, 0.94, boy)(g, frame),
  },
  branch: { box: [1270, 0, 330, 150], draw: branch },
};
