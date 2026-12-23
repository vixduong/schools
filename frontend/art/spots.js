// The small drawings that head each screen: one school object per job, 260 x 190 units.
import { dab, ink, pick, rnd, shape, wash } from "./brush.js";
import { boy, father, girl } from "./people.js";
import { drum } from "./school.js";

const DARK = "#3a241a";
const PETALS = ["#e8512f", "#f2703a", "#d8402c"];
const at = (g, x, y, k, draw, frame) => {
  g.save();
  g.translate(x, y);
  g.scale(k, k);
  draw(g, frame);
  g.restore();
};

/** A patch of afternoon light under the subject; it also carries the ink on a dark page. */
function light(g) {
  const blot = Array.from({ length: 11 }, (_, i) => {
    const q = (i / 11) * Math.PI * 2;
    return [130 + Math.cos(q) * 118 * rnd(0.9, 1.02), 104 + Math.sin(q) * 76 * rnd(0.9, 1.02)];
  });
  shape(g, blot, {
    paper: "#fff0c8",
    fill: "#fce2a0",
    line: null,
    a: 1,
    loose: 6,
    edge: 0.12,
    vary: 0.5,
    tint: ["#ffd27c", "#fff0c4", "#f9bf8c"],
    tooth: 0.08,
  });
}
function shade(g, x, y, rx, ry = 7) {
  wash(
    g,
    Array.from({ length: 10 }, (_, i) => [
      x + Math.cos(i * 0.628) * rx,
      y + Math.sin(i * 0.628) * ry,
    ]),
    { color: "#c08a6a", a: 0.6, edge: 0.1 },
  );
}
function petals(g, n, x0, x1, y0, y1) {
  for (let i = 0; i < n; i++)
    dab(g, rnd(x0, x1), rnd(y0, y1), rnd(1.6, 3.4), pick(PETALS), 0.9, 0.55);
}

function today(g) {
  light(g);
  shade(g, 140, 172, 66);
  at(g, 128, 172, 1.02, drum);
  ink(
    g,
    [
      [176, 62],
      [200, 40],
      [222, 24],
    ],
    { w: 6, color: "#8a5230", dry: 0 },
  );
  shape(
    g,
    [
      [166, 66],
      [172, 56],
      [182, 58],
      [182, 70],
      [172, 74],
    ],
    { fill: "#f0cf9a", w: 2, line: DARK },
  );
  for (const [r, a] of [
    [14, 0],
    [22, 0.1],
  ])
    ink(
      g,
      [
        [82 - r, 52 + r * 0.5],
        [80 - r * 0.6, 40 - r * 0.2],
        [90 - r * 0.2, 32 - r * 0.6],
      ],
      { w: 2, color: DARK, dry: a },
    );
  petals(g, 14, 40, 220, 160, 182);
}

function attendance(g) {
  light(g);
  at(g, 92, 206, 0.62, girl, 1);
  at(g, 182, 206, 0.6, boy, 0);
  shape(
    g,
    [
      [14, 132],
      [244, 128],
      [250, 142],
      [10, 146],
    ],
    { sharp: true, fill: "#d99a58", w: 2.4, line: DARK, shift: [0, 1] },
  );
  shape(
    g,
    [
      [18, 146],
      [242, 142],
      [241, 191],
      [20, 192],
    ],
    { sharp: true, fill: "#c07f45", w: 2.4, line: DARK },
  );
  for (const x of [70, 130, 188])
    ink(
      g,
      [
        [x, 147],
        [x + 1, 190],
      ],
      { w: 1.4, color: DARK, dry: 0.25 },
    );
  shape(
    g,
    [
      [112, 137],
      [118, 128],
      [152, 127],
      [150, 136],
    ],
    { sharp: true, fill: "#fff8e6", w: 1.7, line: DARK },
  );
}

function gradebook(g) {
  light(g);
  shade(g, 134, 160, 100, 9);
  shape(
    g,
    [
      [26, 66],
      [128, 78],
      [232, 62],
      [240, 146],
      [130, 164],
      [20, 150],
    ],
    { sharp: true, fill: "#a94f3a", a: 1, w: 2.6, line: DARK },
  );
  shape(
    g,
    [
      [34, 60],
      [84, 58],
      [129, 74],
      [130, 154],
      [84, 138],
      [30, 142],
    ],
    { fill: "#fff3cf", a: 0.4, w: 2.2, line: DARK, edge: 0.05 },
  );
  shape(
    g,
    [
      [129, 74],
      [176, 54],
      [226, 56],
      [231, 138],
      [178, 136],
      [130, 154],
    ],
    { fill: "#fff3cf", a: 0.4, w: 2.2, line: DARK, edge: 0.05 },
  );
  for (let i = 0; i < 6; i++) {
    const y = 72 + i * 12;
    ink(
      g,
      [
        [40, y],
        [82, y - 2],
        [122, y + 11],
      ],
      { w: 1, color: "#7a86b8", dry: 0.1 },
    );
    ink(
      g,
      [
        [137, y + 11],
        [178, y - 5],
        [222, y - 4],
      ],
      { w: 1, color: "#7a86b8", dry: 0.1 },
    );
    if (i < 5) {
      ink(
        g,
        [
          [46, y + 7],
          [54, y + 5],
          [68, y + 7],
        ],
        { w: 1.8, color: DARK, dry: 0.1 },
      );
      ink(
        g,
        [
          [186, y + 3],
          [190, y + 7],
          [198, y - 2],
        ],
        { w: 2, color: "#d8402c", dry: 0 },
      );
    }
  }
  ink(
    g,
    [
      [92, 60],
      [92, 140],
    ],
    { w: 1.4, color: "#d8402c", dry: 0.05 },
  );
  ink(
    g,
    [
      [172, 58],
      [174, 136],
    ],
    { w: 1.4, color: "#d8402c", dry: 0.05 },
  );
  shape(
    g,
    [
      [196, 122],
      [236, 40],
      [246, 45],
      [206, 127],
    ],
    { sharp: true, fill: "#d8402c", a: 1, w: 2.2, line: DARK },
  );
  shape(
    g,
    [
      [196, 122],
      [206, 127],
      [194, 136],
    ],
    { sharp: true, fill: "#f0cf9a", w: 1.8, line: DARK },
  );
}

function notices(g) {
  light(g);
  ink(
    g,
    [
      [128, 190],
      [129, 110],
      [127, 22],
    ],
    { w: 9, color: "#8a6a4c", dry: 0 },
  );
  ink(
    g,
    [
      [133, 188],
      [133, 110],
      [131, 24],
    ],
    { w: 2, color: DARK, dry: 0.1 },
  );
  for (const s of [-1, 1]) {
    const x = (v) => 129 + s * v;
    shape(
      g,
      [
        [x(10), 62],
        [x(34), 58],
        [x(74), 34],
        [x(80), 66],
        [x(76), 100],
        [x(34), 76],
        [x(10), 74],
      ],
      { fill: "#9fb0a4", a: 0.95, w: 2.6, line: DARK, tint: ["#c9d2bb"] },
    );
    shape(
      g,
      [
        [x(74), 33],
        [x(84), 48],
        [x(86), 68],
        [x(82), 90],
        [x(75), 101],
        [x(69), 84],
        [x(67), 66],
        [x(69), 48],
      ],
      { paper: "#6b6a5c", fill: "#59594d", a: 0.6, w: 2.4, line: DARK },
    );
    for (const r of [0, 11])
      ink(
        g,
        [
          [x(97 + r), 46 - r * 0.6],
          [x(103 + r * 1.2), 67],
          [x(97 + r), 88 + r * 0.6],
        ],
        { w: 2.2, color: DARK, dry: 0.05 },
      );
  }
  ink(
    g,
    [
      [112, 66],
      [146, 66],
    ],
    { w: 8, color: "#6d4020", dry: 0 },
  );
  shape(
    g,
    [
      [100, 116],
      [160, 113],
      [162, 162],
      [102, 165],
    ],
    { sharp: true, fill: "#fff3cf", a: 0.4, w: 2, line: DARK },
  );
  for (const y of [128, 138, 148])
    ink(
      g,
      [
        [110, y],
        [130, y - 1],
        [152 - (y === 148 ? 16 : 0), y - 1],
      ],
      { w: 1.7, color: DARK, dry: 0.12 },
    );
  dab(g, 130, 116, 4, "#d8402c", 1, 1);
}

function leave(g) {
  light(g);
  shade(g, 128, 166, 92, 8);
  shape(
    g,
    [
      [48, 78],
      [196, 68],
      [204, 154],
      [56, 164],
    ],
    { sharp: true, fill: "#f3c98a", a: 0.85, w: 2.5, line: DARK },
  );
  shape(
    g,
    [
      [66, 26],
      [184, 20],
      [188, 104],
      [128, 122],
      [70, 110],
    ],
    { sharp: true, fill: "#fff3cf", a: 0.35, w: 2.2, line: DARK },
  );
  ink(
    g,
    [
      [98, 38],
      [126, 35],
      [152, 35],
    ],
    { w: 2.8, color: "#4a4a86", dry: 0.05 },
  );
  for (const y of [54, 66, 78, 90])
    ink(
      g,
      [
        [82, y + 1],
        [126, y - 1],
        [172 - (y === 90 ? 40 : 0), y - 2],
      ],
      { w: 1.6, color: "#4a4a86", dry: 0.14 },
    );
  shape(
    g,
    [
      [56, 164],
      [126, 116],
      [204, 154],
    ],
    { sharp: true, fill: "#f7d9a0", a: 0.8, w: 2.4, line: DARK },
  );
  ink(
    g,
    [
      [48, 78],
      [126, 124],
      [196, 68],
    ],
    { w: 2.2, color: DARK, sharp: true, dry: 0.05 },
  );
  shape(
    g,
    [
      [206, 146],
      [228, 66],
      [238, 69],
      [216, 149],
    ],
    { sharp: true, fill: "#5a5a9a", a: 1, w: 2.2, line: DARK },
  );
  shape(
    g,
    [
      [206, 146],
      [216, 149],
      [208, 162],
    ],
    { sharp: true, fill: "#e9b040", w: 1.8, line: DARK },
  );
}

function timetable(g) {
  light(g);
  for (const [a, b] of [
    [66, 40],
    [196, 222],
  ])
    ink(
      g,
      [
        [a, 120],
        [b, 186],
      ],
      { w: 7, color: "#8a5230", dry: 0 },
    );
  shape(
    g,
    [
      [26, 22],
      [236, 18],
      [238, 142],
      [24, 146],
    ],
    { sharp: true, fill: "#b87a45", a: 1, w: 2.6, line: DARK },
  );
  shape(
    g,
    [
      [36, 32],
      [226, 28],
      [228, 132],
      [34, 136],
    ],
    { sharp: true, paper: "#6f8f80", fill: "#4d7566", a: 0.85, w: 2.2, line: DARK, tooth: 0.2 },
  );
  const chalk = { w: 1.9, color: "#fff9e6", dry: 0.1 };
  for (const x of [70, 108, 148, 187])
    ink(
      g,
      [
        [x, 38],
        [x + 1, 130],
      ],
      chalk,
    );
  for (const y of [54, 80, 106])
    ink(
      g,
      [
        [42, y + 2],
        [130, y],
        [222, y - 1],
      ],
      chalk,
    );
  for (let c = 0; c < 5; c++) {
    for (let r = 0; r < 4; r++) {
      if (r && rnd() < 0.25) continue;
      const [x, y] = [46 + c * 38, 46 + r * 26 - (r ? 3 : 0)];
      ink(
        g,
        [
          [x, y],
          [x + 7, y - 4],
          [x + 11, y + 2],
          [x + rnd(15, 20), y - 2],
        ],
        { w: 2.4, color: r ? pick(["#ffe08a", "#fff9e6", "#f7b59a"]) : "#fff9e6", dry: 0 },
      );
    }
  }
  shape(
    g,
    [
      [178, 138],
      [200, 137],
      [200, 145],
      [178, 146],
    ],
    { sharp: true, paper: "#fff", w: 1.7, line: DARK },
  );
}

function subjects(g) {
  light(g);
  shade(g, 132, 172, 96, 8);
  const book = (x, y, w, h, fill, tilt) => {
    shape(
      g,
      [
        [x, y],
        [x + w, y + tilt],
        [x + w, y + h + tilt],
        [x, y + h],
      ],
      { sharp: true, fill, a: 1, w: 2.4, line: DARK, shift: [2, 0] },
    );
    shape(
      g,
      [
        [x + w - 5, y + 4 + tilt],
        [x + w + 5, y + 5 + tilt],
        [x + w + 5, y + h - 5 + tilt],
        [x + w - 5, y + h - 4 + tilt],
      ],
      { sharp: true, w: 1.5, line: DARK },
    );
    ink(
      g,
      [
        [x + 16, y + 3],
        [x + 16, y + h - 3],
      ],
      { w: 2, color: DARK, dry: 0.1 },
    );
  };
  book(42, 142, 168, 28, "#5f8f86", 0);
  book(54, 114, 150, 27, "#d8703f", 1);
  book(46, 88, 144, 25, "#e9b94f", -1);
  book(66, 64, 122, 23, "#7f86b8", 1);
  shape(
    g,
    [
      [196, 40],
      [212, 36],
      [240, 164],
      [224, 168],
    ],
    { sharp: true, fill: "#f3cf82", w: 2.2, line: DARK },
  );
  for (let i = 0; i < 11; i++)
    ink(
      g,
      [
        [198 + i * 2.5, 48 + i * 11],
        [(i % 5 ? 204 : 208) + i * 2.5, 46.5 + i * 11],
      ],
      { w: 1.4, color: DARK, dry: 0 },
    );
  shape(
    g,
    [
      [108, 62],
      [100, 46],
      [108, 32],
      [122, 35],
      [134, 31],
      [146, 45],
      [138, 61],
    ],
    { fill: "#d8402c", a: 1, w: 2.4, line: DARK, shift: [2, 0] },
  );
  ink(
    g,
    [
      [122, 36],
      [123, 25],
      [128, 20],
    ],
    { w: 3, color: DARK, dry: 0 },
  );
  shape(
    g,
    [
      [125, 28],
      [136, 18],
      [148, 20],
      [138, 29],
    ],
    { fill: "#8fa04c", w: 1.7, line: DARK },
  );
}

function guardian(g) {
  light(g);
  shade(g, 134, 176, 100, 8);
  at(g, 118, 174, 0.58, father);
  at(g, 54, 178, 0.42, girl, 0);
  petals(g, 10, 30, 236, 168, 184);
}

/** The school dog asleep in the sun: nothing to do here. */
function rest(g) {
  light(g);
  shade(g, 132, 152, 92, 11);
  const fur = {
    fill: "#e6a95c",
    a: 0.95,
    w: 2.8,
    line: DARK,
    tint: ["#f4c884", "#cf8a44"],
    shift: [2, 1],
  };
  shape(
    g,
    [
      [208, 138],
      [232, 126],
      [230, 104],
      [216, 98],
      [222, 112],
      [204, 124],
    ],
    fur,
  );
  shape(
    g,
    [
      [74, 148],
      [82, 112],
      [116, 88],
      [162, 84],
      [200, 102],
      [214, 132],
      [204, 152],
      [140, 156],
    ],
    fur,
  );
  shape(
    g,
    [
      [160, 152],
      [164, 128],
      [184, 122],
      [202, 134],
      [204, 153],
    ],
    fur,
  );
  shape(
    g,
    [
      [60, 154],
      [66, 146],
      [108, 144],
      [120, 150],
      [112, 158],
      [70, 159],
    ],
    fur,
  );
  shape(
    g,
    [
      [34, 136],
      [44, 112],
      [68, 98],
      [94, 106],
      [104, 128],
      [92, 148],
      [58, 152],
      [38, 148],
    ],
    { ...fur, fill: "#eab46a" },
  );
  shape(
    g,
    [
      [84, 100],
      [102, 102],
      [112, 126],
      [100, 134],
      [88, 120],
    ],
    { ...fur, fill: "#b87236" },
  );
  shape(
    g,
    [
      [33, 132],
      [42, 128],
      [46, 136],
      [38, 142],
    ],
    { paper: DARK, fill: DARK, w: 1.5, line: DARK },
  );
  ink(
    g,
    [
      [58, 124],
      [65, 129],
      [73, 125],
    ],
    { w: 2.6, color: DARK, dry: 0 },
  );
  ink(
    g,
    [
      [40, 144],
      [50, 147],
      [60, 143],
    ],
    { w: 2, color: DARK, dry: 0 },
  );
  for (const [x, y, k] of [
    [44, 82, 1],
    [58, 62, 1.35],
    [78, 40, 1.75],
  ])
    ink(
      g,
      [
        [x, y],
        [x + 8 * k, y - 1],
        [x + 1, y + 9 * k],
        [x + 9 * k, y + 8 * k],
      ],
      { w: 1.8 + k * 0.3, color: DARK, sharp: true, dry: 0 },
    );
  petals(g, 9, 70, 230, 146, 172);
}

/** The app icon: the drum in the evening light, edge to edge. */
function icon(g) {
  g.fillStyle = "#fbd98c";
  g.fillRect(0, 0, 342, 342);
  wash(
    g,
    [
      [-20, -20],
      [362, -20],
      [362, 362],
      [-20, 362],
    ],
    { color: "#fbcf7c", a: 1, sharp: true, edge: 0, vary: 0.6, tint: ["#f8b684", "#ffe9ae"] },
  );
  at(g, 171, 268, 1.55, drum);
}

/** Hand-ruled lines the CSS stretches: a frame in ink, the same in chalk, and one stroke. */
const frame = (color) => (g) => {
  const line = { w: 2.7, color, dry: 0.02, wobble: 1.1 };
  ink(
    g,
    [
      [3, 7],
      [240, 5.5],
      [478, 6.5],
    ],
    line,
  );
  ink(
    g,
    [
      [473.5, 3],
      [474.5, 150],
      [473, 297],
    ],
    line,
  );
  ink(
    g,
    [
      [477, 293.5],
      [240, 294.5],
      [2, 293],
    ],
    line,
  );
  ink(
    g,
    [
      [6.5, 297],
      [5.5, 150],
      [6.5, 2],
    ],
    line,
  );
};
const stroke = (g) =>
  ink(
    g,
    [
      [2, 6],
      [160, 4.5],
      [330, 7],
      [598, 5],
    ],
    { w: 5, color: "#000000", dry: 0.03, wobble: 1.4 },
  );

const swipe = (g) =>
  ink(
    g,
    [
      [1, 6],
      [26, 4],
      [52, 6],
      [79, 3.5],
    ],
    { w: 5, color: "#000000", dry: 0 },
  );

function plane(g) {
  shape(
    g,
    [
      [4, 18],
      [62, 4],
      [34, 34],
    ],
    { sharp: true, fill: "#fff3cf", a: 0.3, w: 2, line: DARK },
  );
  shape(
    g,
    [
      [62, 4],
      [34, 34],
      [30, 24],
    ],
    { sharp: true, fill: "#e9c491", a: 0.9, w: 1.8, line: DARK },
  );
  shape(
    g,
    [
      [62, 4],
      [30, 24],
      [28, 40],
    ],
    { sharp: true, fill: "#f7dfb4", a: 0.7, w: 1.8, line: DARK },
  );
}

export const EXTRAS = {
  icon: { box: [0, 0, 341.33, 341.33], draw: icon },
  frame: { box: [0, 0, 480, 300], draw: frame("#2f1f17") },
  "frame-chalk": { box: [0, 0, 480, 300], draw: frame("#f3f0e2") },
  stroke: { box: [0, 0, 600, 11], draw: stroke },
  swipe: { box: [0, 0, 80, 10], draw: swipe },
  plane: { box: [0, 0, 68, 46], draw: plane },
};

export const SPOTS = Object.fromEntries(
  Object.entries({
    today,
    attendance,
    gradebook,
    notices,
    leave,
    timetable,
    subjects,
    guardian,
    rest,
  }).map(([name, draw]) => [name, { box: [0, 0, 260, 194], draw }]),
);
