// The people of the picture. Each is drawn in its own small space: feet at (0, 0), up is negative.
import { dab, ink, rnd, shape, wash } from "./brush.js";

const INK = "#231712";
const SKIN = "#fbdcb8";
const RED = "#d8402f";
const NAVY = "#46506e";
const WHITE = "#fffaf0";
const LINE = { color: INK, dry: 0.08 };

/** The scarf every pupil ties: khăn quàng đỏ. */
function scarf(g, y, k = 1) {
  const p = (pts) => pts.map(([a, b]) => [a * k, y + b * k]);
  shape(
    g,
    p([
      [-24, -6],
      [0, 3],
      [24, -6],
      [20, 5],
      [4, 13],
      [-5, 13],
      [-21, 4],
    ]),
    { fill: RED, a: 1, edge: 0.4, vary: 0.25, tooth: 0.15, w: 1.9, line: INK },
  );
  shape(
    g,
    p([
      [-3, 10],
      [-15, 31],
      [-7, 36],
      [1, 14],
    ]),
    { fill: RED, a: 1, vary: 0.25, tooth: 0.15, w: 1.8, line: INK },
  );
  shape(
    g,
    p([
      [2, 10],
      [10, 33],
      [18, 28],
      [6, 10],
    ]),
    { fill: RED, a: 1, vary: 0.25, tooth: 0.15, w: 1.8, line: INK },
  );
  shape(
    g,
    p([
      [-5, 7],
      [5, 7],
      [5, 15],
      [-5, 15],
    ]),
    { fill: RED, a: 1, vary: 0.2, tooth: 0.1, w: 1.8, line: INK },
  );
}

function blush(g, x, y, s = 1) {
  dab(g, x, y, 9 * s, "#f4937c", 0.4, 0.7);
  for (const i of [-1, 0, 1])
    ink(
      g,
      [
        [x + i * 4 * s + 1, y - 4 * s],
        [x + i * 4 * s - 1.5, y + 4 * s],
      ],
      { w: 1.2 * s, color: "#dd5f4c", dry: 0, wobble: 0.3 },
    );
}

function eye(g, x, y, s = 1) {
  g.fillStyle = INK;
  g.beginPath();
  g.ellipse(x, y, 3.6 * s, 6.6 * s, 0.05, 0, 7);
  g.fill();
}
const smileEye = (g, x, y, s = 1) =>
  ink(
    g,
    [
      [x - 7 * s, y + 3 * s],
      [x, y - 4 * s],
      [x + 7 * s, y + 3 * s],
    ],
    { w: 2.4 * s, ...LINE, dry: 0, wobble: 0.3 },
  );

function strands(g, from, to, n, bend = 0) {
  for (let i = 0; i <= n; i++) {
    const t = (i + rnd(-0.25, 0.25)) / n;
    const m = ([p, q]) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
    const [a, b] = [m(from), m(to)];
    const cut = rnd(0, 0.35);
    ink(
      g,
      [
        [a[0] + (b[0] - a[0]) * cut, a[1] + (b[1] - a[1]) * cut],
        [(a[0] + b[0]) / 2 + bend * (t - 0.5), (a[1] + b[1]) / 2],
        b,
      ],
      { w: 1.3, color: "#0f0907", dry: 0.1, wobble: 0.4, alpha: 0.8 },
    );
  }
}

/** An open hand, wrist at (x, y): one outline round the palm, four fingers and the thumb. */
function hand(g, x, y, { k = 1, turn = 0, thumb = 1 } = {}) {
  g.save();
  g.translate(x, y);
  g.rotate(turn);
  g.scale(k, k);
  g.lineCap = "round";
  const lines = [
    [-4.5, -10, -10.5, -19, 5.6],
    [-1.6, -12, -4, -23.5, 5.8],
    [1.6, -12, 3, -23.5, 5.8],
    [4.5, -10, 9.5, -19.5, 5.4],
    [6, -4, 14, -10, 6],
    [0, 2, 0, -7, 15],
  ];
  for (const [color, grow] of [
    [INK, 3.8],
    [SKIN, 0],
  ]) {
    g.strokeStyle = color;
    for (const [x0, y0, x1, y1, w] of lines) {
      g.lineWidth = w + (grow && grow + rnd(-0.8, 0.8));
      g.beginPath();
      g.moveTo(x0 * thumb, y0);
      g.lineTo(x1 * thumb, y1);
      g.stroke();
    }
  }
  // Skin runs on into the arm, so no line closes the wrist.
  g.lineWidth = 10.5;
  g.beginPath();
  g.moveTo(0, 0);
  g.lineTo(0, 11);
  g.stroke();
  dab(g, 0, -3, 4.5, "#f2b48c", 0.45, 0.7);
  g.restore();
}

function leg(g, x, dx, top, sock = -30) {
  shape(
    g,
    [
      [x - 7, top],
      [x - 6 + dx * 0.6, sock],
      [x - 6 + dx, -8],
      [x + 6 + dx, -8],
      [x + 7 + dx * 0.6, sock],
      [x + 8, top],
    ],
    { fill: SKIN, a: 0.8, edge: 0.15, shift: [1.5, 0], w: 1.9, line: INK },
  );
  shape(
    g,
    [
      [x - 7 + dx * 0.8, sock + 6],
      [x - 6 + dx, -8],
      [x + 6 + dx, -8],
      [x + 8 + dx * 0.8, sock + 6],
    ],
    { paper: WHITE, w: 1.7, line: INK },
  );
  shape(
    g,
    [
      [x - 9 + dx, -11],
      [x + 8 + dx, -11],
      [x + 11 + dx, -2],
      [x + 2 + dx, 2],
      [x - 12 + dx, 1],
    ],
    { fill: "#3a2a26", a: 1, vary: 0.15, w: 2, line: INK },
  );
}

/** A girl with two braids, waving; a school notebook under her other arm. wave: 0..1. */
export function girl(g, wave = 0) {
  // Satchel behind the back.
  shape(
    g,
    [
      [-37, -140],
      [37, -142],
      [43, -84],
      [-42, -82],
    ],
    { fill: "#c98a3c", a: 0.95, w: 2.2, line: INK },
  );
  leg(g, -14, -3, -72);
  leg(g, 15, 5, -72);
  shape(
    g,
    [
      [-29, -104],
      [29, -104],
      [45, -60],
      [22, -55],
      [0, -58],
      [-22, -54],
      [-45, -60],
    ],
    { fill: NAVY, a: 1, vary: 0.3, shift: [1.5, 0], w: 2.4, line: INK },
  );
  for (const x of [-22, -8, 7, 21])
    ink(
      g,
      [
        [x * 0.8, -98],
        [x * 1.35, -62],
      ],
      { w: 1.5, ...LINE, dry: 0.25 },
    );
  shape(
    g,
    [
      [-25, -156],
      [25, -156],
      [34, -128],
      [31, -98],
      [0, -95],
      [-31, -98],
      [-34, -128],
    ],
    { paper: WHITE, fill: "#f3dfc0", a: 0.45, edge: 0.05, shift: [9, 3], w: 2.4, line: INK },
  );
  ink(
    g,
    [
      [8, -118],
      [7, -100],
    ],
    { w: 1.2, ...LINE },
  );
  // Waving arm (picture left).
  const h = [-86 - 9 * wave, -186 - 12 * wave];
  shape(
    g,
    [
      [-30, -138],
      [-52, -141],
      [h[0] - 6, h[1] + 10],
      [h[0] + 8, h[1] + 2],
      [-50, -160],
      [-24, -152],
    ],
    { fill: SKIN, a: 0.8, edge: 0.1, w: 2.1, line: INK },
  );
  hand(g, h[0], h[1] + 4, { turn: -0.4 + 0.3 * wave });
  shape(
    g,
    [
      [-22, -156],
      [-39, -164],
      [-52, -154],
      [-43, -139],
      [-28, -134],
    ],
    { paper: WHITE, w: 2.2, line: INK },
  );
  // Notebook, hand and sleeve (picture right).
  shape(
    g,
    [
      [14, -132],
      [47, -138],
      [54, -95],
      [21, -89],
    ],
    { sharp: true, paper: "#fff", fill: "#7fa6b8", a: 0.95, shift: [1.5, 0], w: 2.2, line: INK },
  );
  shape(
    g,
    [
      [23, -126],
      [40, -129],
      [42, -117],
      [25, -114],
    ],
    { sharp: true, paper: "#fff8e6", w: 1.4, line: INK },
  );
  shape(
    g,
    [
      [33, -138],
      [45, -126],
      [44, -106],
      [30, -100],
      [27, -108],
      [35, -114],
      [31, -130],
    ],
    { fill: SKIN, a: 0.8, edge: 0.1, w: 2, line: INK },
  );
  shape(
    g,
    [
      [22, -156],
      [38, -153],
      [49, -135],
      [38, -125],
      [26, -133],
    ],
    { paper: WHITE, w: 2.2, line: INK },
  );
  for (const [x, y] of [
    [-20, 1],
    [20, 1],
  ])
    ink(
      g,
      [
        [x, -156 + y],
        [x * 1.05, -128 + y],
        [x * 1.3, -104],
      ],
      { w: 4.6, color: "#a5662a", dry: 0 },
    );
  // Braids go behind the face, in front of the shirt.
  for (const s of [-1, 1]) {
    for (let i = 0; i < 4; i++) {
      const [x, y, r] = [s * (57 + i * 2.6), -186 + i * 13, 10.5 - i * 1.2];
      shape(
        g,
        [
          [x - r, y - 7],
          [x + r, y - 7],
          [x + r * 0.8, y + 7],
          [x, y + 9],
          [x - r * 0.8, y + 7],
        ],
        { paper: "#4a342a", fill: "#33221c", a: 0.7, tooth: 0.1, w: 1.8, line: INK },
      );
    }
    const [bx, by] = [s * 67, -133];
    shape(
      g,
      [
        [bx, by],
        [bx - 10, by - 6],
        [bx - 9, by + 6],
      ],
      { fill: RED, a: 1, tooth: 0.1, w: 1.6, line: INK },
    );
    shape(
      g,
      [
        [bx, by],
        [bx + 10, by - 6],
        [bx + 9, by + 6],
      ],
      { fill: RED, a: 1, tooth: 0.1, w: 1.6, line: INK },
    );
    for (const q of [-3, 0, 3])
      ink(
        g,
        [
          [bx, by + 2],
          [bx + q, by + 17],
        ],
        { w: 2, ...LINE, dry: 0 },
      );
  }
  scarf(g, -156);
  // Head.
  shape(
    g,
    [
      [-52, -214],
      [-47, -186],
      [-28, -167],
      [0, -162],
      [28, -167],
      [47, -186],
      [52, -214],
      [36, -252],
      [0, -262],
      [-36, -252],
    ],
    {
      paper: "#fff1dd",
      fill: SKIN,
      a: 0.55,
      edge: 0.05,
      tooth: 0.15,
      shift: [5, 2],
      w: 2.6,
      line: INK,
    },
  );
  const hair = [
    [-54, -196],
    [-61, -222],
    [-52, -256],
    [-27, -278],
    [0, -283],
    [28, -278],
    [53, -256],
    [62, -222],
    [55, -196],
    [48, -216],
    [40, -238],
    [24, -250],
    [8, -238],
    [-12, -227],
    [-32, -220],
    [-47, -208],
  ];
  shape(g, hair, {
    paper: "#7a5a45",
    fill: "#3b2922",
    a: 0.92,
    vary: 0.35,
    tooth: 0.12,
    shift: [4, 2],
    w: 2.8,
    line: INK,
  });
  strands(
    g,
    [
      [18, -279],
      [24, -256],
    ],
    [
      [-54, -232],
      [-6, -230],
    ],
    10,
    10,
  );
  strands(
    g,
    [
      [28, -276],
      [28, -256],
    ],
    [
      [56, -228],
      [42, -236],
    ],
    4,
  );
  eye(g, -20, -202);
  eye(g, 18, -202);
  blush(g, -34, -188);
  blush(g, 33, -188);
  ink(
    g,
    [
      [-7, -186],
      [-1, -181],
      [6, -186],
    ],
    { w: 2, ...LINE, dry: 0, wobble: 0.3 },
  );
}

/** A boy laughing, both arms up after letting a paper plane go. hop: 0..1. */
export function boy(g, hop = 0) {
  shape(
    g,
    [
      [-38, -138],
      [38, -138],
      [44, -78],
      [-43, -78],
    ],
    { fill: "#5f8f86", a: 1, w: 2.2, line: INK },
  );
  leg(g, -16, -7, -70);
  leg(g, 16, 7, -70);
  shape(
    g,
    [
      [-29, -104],
      [29, -104],
      [37, -56],
      [5, -56],
      [0, -78],
      [-5, -56],
      [-37, -56],
    ],
    { fill: NAVY, a: 1, vary: 0.3, shift: [1.5, 0], w: 2.4, line: INK },
  );
  shape(
    g,
    [
      [-26, -154],
      [26, -154],
      [34, -126],
      [32, -97],
      [0, -94],
      [-32, -97],
      [-34, -126],
    ],
    { paper: WHITE, fill: "#f3dfc0", a: 0.45, edge: 0.05, shift: [9, 3], w: 2.4, line: INK },
  );
  for (const s of [-1, 1]) {
    const [x, y] = [s * (70 + hop * 5), -186 - hop * 9];
    shape(
      g,
      [
        [s * 28, -140],
        [s * 50, -152],
        [x + s * 7, y + 9],
        [x - s * 7, y + 2],
        [s * 42, -166],
        [s * 22, -152],
      ],
      { fill: SKIN, a: 0.8, edge: 0.1, w: 2.1, line: INK },
    );
    hand(g, x, y + 4, { turn: s * 0.4, thumb: -s });
    shape(
      g,
      [
        [s * 21, -154],
        [s * 38, -162],
        [s * 54, -153],
        [s * 45, -136],
        [s * 29, -131],
      ],
      { paper: WHITE, w: 2.2, line: INK },
    );
    ink(
      g,
      [
        [s * 20, -154],
        [s * 21, -128],
        [s * 27, -102],
      ],
      { w: 4.6, color: "#3f6a63", dry: 0 },
    );
  }
  scarf(g, -154);
  for (const s of [-1, 1])
    shape(
      g,
      [
        [s * 50, -212],
        [s * 61, -212],
        [s * 60, -196],
        [s * 48, -192],
      ],
      { fill: SKIN, a: 0.8, w: 2.1, line: INK },
    );
  shape(
    g,
    [
      [-51, -212],
      [-46, -184],
      [-27, -166],
      [0, -161],
      [27, -166],
      [46, -184],
      [51, -212],
      [36, -250],
      [0, -260],
      [-36, -250],
    ],
    {
      paper: "#fff1dd",
      fill: SKIN,
      a: 0.6,
      edge: 0.05,
      tooth: 0.15,
      shift: [5, 2],
      w: 2.6,
      line: INK,
    },
  );
  shape(
    g,
    [
      [-52, -208],
      [-58, -236],
      [-44, -264],
      [-18, -277],
      [-6, -288],
      [2, -278],
      [28, -273],
      [49, -256],
      [58, -232],
      [52, -208],
      [45, -228],
      [32, -241],
      [18, -233],
      [2, -242],
      [-16, -233],
      [-32, -241],
      [-45, -228],
    ],
    { paper: "#7a5a45", fill: "#3b2922", a: 0.92, tooth: 0.12, shift: [4, 2], w: 2.7, line: INK },
  );
  strands(
    g,
    [
      [-14, -272],
      [18, -272],
    ],
    [
      [-42, -236],
      [42, -236],
    ],
    10,
    26,
  );
  smileEye(g, -20, -205);
  smileEye(g, 20, -205);
  blush(g, -35, -190);
  blush(g, 35, -190);
  shape(
    g,
    [
      [-10, -192],
      [10, -192],
      [5, -180],
      [-5, -180],
    ],
    { paper: "#fff", fill: "#d9503f", a: 0.95, w: 1.9, line: INK },
  );
}

/** The teacher in a plain áo dài, the class register held to her chest. About five heads tall. */
export function teacher(g, wave = 0) {
  const dress = "#e9dcf0";
  // Trousers and shoes under the panels.
  for (const s of [-1, 1]) {
    shape(
      g,
      [
        [s * 2, -90],
        [s * 16, -90],
        [s * 19, -8],
        [s * 3, -8],
      ],
      { paper: WHITE, fill: "#f1e3cf", a: 0.5, w: 1.7, line: INK },
    );
    shape(
      g,
      [
        [s * 2, -9],
        [s * 18, -9],
        [s * 21, 0],
        [s * 4, 2],
      ],
      { fill: "#7c4a3a", a: 1, w: 1.6, line: INK },
    );
  }
  shape(
    g,
    [
      [-19, -168],
      [19, -168],
      [25, -120],
      [33, -62],
      [29, -24],
      [6, -30],
      [-4, -20],
      [-31, -26],
      [-31, -64],
      [-23, -120],
    ],
    { paper: WHITE, fill: dress, a: 0.85, edge: 0.15, shift: [6, 2], w: 2, line: INK },
  );
  ink(
    g,
    [
      [18, -132],
      [13, -84],
      [17, -32],
    ],
    { w: 1.4, ...LINE, dry: 0.25 },
  );
  ink(
    g,
    [
      [-15, -118],
      [-19, -70],
    ],
    { w: 1.2, ...LINE, dry: 0.3 },
  );
  shape(
    g,
    [
      [-23, -212],
      [23, -212],
      [27, -190],
      [19, -164],
      [0, -160],
      [-19, -164],
      [-27, -190],
    ],
    { paper: WHITE, fill: dress, a: 0.85, edge: 0.15, shift: [5, 1], w: 2, line: INK },
  );
  // Raised arm.
  const [hx, hy] = [-50 - wave * 5, -244 - wave * 4];
  shape(
    g,
    [
      [-22, -210],
      [-32, -206],
      [-47, -214],
      [hx - 4, hy + 10],
      [hx + 6, hy + 9],
      [-38, -224],
      [-20, -196],
    ],
    { paper: WHITE, fill: dress, a: 0.8, w: 1.9, line: INK },
  );
  hand(g, hx + 1, hy + 8, { k: 0.72, turn: -0.15 - 0.2 * wave });
  // The register, red-brown boards with a white label.
  shape(
    g,
    [
      [-4, -204],
      [27, -208],
      [31, -166],
      [1, -162],
    ],
    { sharp: true, fill: "#b5533c", a: 1, w: 1.9, line: INK },
  );
  shape(
    g,
    [
      [5, -196],
      [20, -198],
      [21, -187],
      [6, -185],
    ],
    { sharp: true, paper: "#fff6df", w: 1.1, line: INK },
  );
  shape(
    g,
    [
      [24, -210],
      [35, -196],
      [33, -174],
      [12, -168],
      [9, -176],
      [23, -183],
      [20, -200],
    ],
    { paper: WHITE, fill: dress, a: 0.8, w: 1.9, line: INK },
  );
  shape(
    g,
    [
      [13, -177],
      [3, -178],
      [2, -170],
      [12, -167],
    ],
    { fill: SKIN, a: 0.8, w: 1.5, line: INK },
  );
  for (const y of [-175, -172])
    ink(
      g,
      [
        [2, y],
        [8, y + 0.5],
      ],
      { w: 1.2, ...LINE, dry: 0, wobble: 0.2 },
    );
  // Hair falls behind the neck to one side.
  shape(
    g,
    [
      [-31, -240],
      [-33, -270],
      [-14, -291],
      [8, -292],
      [30, -274],
      [35, -244],
      [38, -208],
      [34, -176],
      [26, -178],
      [27, -210],
      [20, -226],
    ],
    { paper: "#7a5a45", fill: "#33231d", a: 0.95, tooth: 0.12, w: 2.1, line: INK },
  );
  shape(
    g,
    [
      [-7, -226],
      [7, -226],
      [9, -210],
      [-9, -210],
    ],
    { fill: SKIN, a: 0.8, w: 1.5, line: INK },
  );
  shape(
    g,
    [
      [-10, -217],
      [10, -217],
      [11, -209],
      [-11, -209],
    ],
    { paper: WHITE, fill: dress, a: 0.8, w: 1.5, line: INK },
  );
  shape(
    g,
    [
      [-29, -252],
      [-24, -233],
      [-9, -222],
      [7, -222],
      [22, -232],
      [28, -252],
      [14, -276],
      [-12, -276],
    ],
    {
      paper: "#fff1dd",
      fill: SKIN,
      a: 0.55,
      edge: 0.05,
      tooth: 0.15,
      shift: [3, 1],
      w: 2,
      line: INK,
    },
  );
  shape(
    g,
    [
      [-31, -246],
      [-33, -268],
      [-16, -289],
      [8, -291],
      [30, -273],
      [34, -244],
      [26, -256],
      [15, -270],
      [-2, -262],
      [-20, -262],
    ],
    { paper: "#7a5a45", fill: "#33231d", a: 0.95, tooth: 0.12, w: 2, line: INK },
  );
  strands(
    g,
    [
      [-2, -286],
      [20, -282],
    ],
    [
      [-24, -266],
      [29, -262],
    ],
    6,
    8,
  );
  smileEye(g, -12, -245, 0.6);
  smileEye(g, 11, -245, 0.6);
  blush(g, -18, -236, 0.55);
  blush(g, 18, -236, 0.55);
  ink(
    g,
    [
      [-5, -234],
      [0, -231],
      [5, -234],
    ],
    { w: 1.5, ...LINE, dry: 0, wobble: 0.2 },
  );
}

/** A pupil seen from behind on the way to the gate, a few strokes only. */
export function walker(g, { bag = "#c98a3c", braids = false, step = 1 } = {}) {
  for (const s of [-1, 1]) {
    const lift = s === step ? 12 : 0;
    ink(
      g,
      [
        [s * 9, -52],
        [s * 9, -22 - lift],
        [s * 10, -4 - lift],
      ],
      { w: 8, color: "#e9b98f", dry: 0 },
    );
    ink(
      g,
      [
        [s * 6, -2 - lift],
        [s * 15, -2 - lift],
      ],
      { w: 8, ...LINE, dry: 0 },
    );
    shape(
      g,
      [
        [s * 22, -120],
        [s * 38, -104],
        [s * 36, -74],
        [s * 27, -76],
        [s * 26, -100],
      ],
      { paper: WHITE, w: 3, line: INK },
    );
  }
  shape(
    g,
    [
      [-27, -88],
      [27, -88],
      [32, -46],
      [-32, -46],
    ],
    { fill: NAVY, a: 1, w: 3, line: INK },
  );
  shape(
    g,
    [
      [-25, -128],
      [25, -128],
      [30, -84],
      [-30, -84],
    ],
    { paper: WHITE, w: 3, line: INK },
  );
  shape(
    g,
    [
      [-22, -126],
      [22, -126],
      [27, -74],
      [-27, -74],
    ],
    { fill: bag, a: 1, w: 3, line: INK },
  );
  shape(
    g,
    [
      [-24, -132],
      [0, -124],
      [24, -132],
      [0, -114],
    ],
    { fill: RED, a: 1, w: 2.4, line: INK },
  );
  shape(
    g,
    [
      [-34, -152],
      [-38, -182],
      [-18, -206],
      [18, -206],
      [38, -182],
      [34, -152],
      [16, -134],
      [-16, -134],
    ],
    { paper: "#6b4d3c", fill: "#3b2922", a: 0.95, tooth: 0.1, w: 3, line: INK },
  );
  if (braids)
    for (const s of [-1, 1])
      ink(
        g,
        [
          [s * 30, -150],
          [s * 40, -132],
          [s * 38, -108],
        ],
        { w: 11, color: "#33221c", dry: 0 },
      );
}

/** A father waiting at the gate with his bicycle. */
export function father(g) {
  for (const x of [8, 108]) {
    ink(
      g,
      Array.from({ length: 12 }, (_, i) => [
        x + 34 * Math.cos(i * 0.5236),
        -34 + 34 * Math.sin(i * 0.5236),
      ]),
      { closed: true, w: 4, ...LINE, dry: 0.05 },
    );
    for (const q of [0.3, 1.3, 2.3])
      ink(
        g,
        [
          [x - 32 * Math.cos(q), -34 - 32 * Math.sin(q)],
          [x + 32 * Math.cos(q), -34 + 32 * Math.sin(q)],
        ],
        { w: 1.2, ...LINE },
      );
  }
  ink(
    g,
    [
      [8, -34],
      [40, -84],
      [92, -88],
      [58, -34],
      [8, -34],
    ],
    { w: 4.5, color: "#3f6a63", sharp: true, dry: 0 },
  );
  ink(
    g,
    [
      [40, -84],
      [58, -34],
    ],
    { w: 4.5, color: "#3f6a63", dry: 0 },
  );
  ink(
    g,
    [
      [108, -34],
      [90, -104],
      [76, -110],
    ],
    { w: 4.5, ...LINE, dry: 0 },
  );
  ink(
    g,
    [
      [26, -92],
      [54, -92],
    ],
    { w: 9, ...LINE, dry: 0 },
  );
  for (const x of [-34, -12]) {
    shape(
      g,
      [
        [x - 11, -110],
        [x + 11, -110],
        [x + 9, -8],
        [x - 9, -8],
      ],
      { fill: "#8a7a5e", a: 1, w: 3, line: INK },
    );
    ink(
      g,
      [
        [x - 10, -4],
        [x + 12, -4],
      ],
      { w: 9, ...LINE, dry: 0 },
    );
  }
  shape(
    g,
    [
      [-48, -186],
      [2, -186],
      [8, -104],
      [-52, -104],
    ],
    { fill: "#8fa9b5", a: 0.95, w: 3, line: INK },
  );
  shape(
    g,
    [
      [-4, -182],
      [18, -160],
      [74, -118],
      [70, -106],
      [8, -136],
      [-8, -152],
    ],
    { fill: "#8fa9b5", a: 0.95, w: 3, line: INK },
  );
  shape(
    g,
    [
      [-46, -210],
      [-22, -188],
      [2, -210],
      [2, -232],
      [-22, -246],
      [-46, -232],
    ],
    { fill: SKIN, a: 0.9, w: 3, line: INK },
  );
  shape(
    g,
    [
      [-50, -222],
      [-46, -246],
      [-22, -256],
      [2, -246],
      [6, -222],
      [-4, -236],
      [-40, -236],
    ],
    { paper: "#6b4d3c", fill: "#3b2922", a: 0.95, w: 3, line: INK },
  );
  smileEye(g, -32, -220, 0.55);
  smileEye(g, -12, -220, 0.55);
  ink(
    g,
    [
      [-28, -207],
      [-22, -203],
      [-16, -207],
    ],
    { w: 2, ...LINE, dry: 0, wobble: 0.2 },
  );
}

/** Warm violet shade under someone, falling away from the sun at sun = [x, horizon]. */
export function castShadow(g, x, y, h, width, sun) {
  const len = Math.hypot(x - sun[0], y - sun[1]);
  const [ux, uy] = [(x - sun[0]) / len, (y - sun[1]) / len];
  const at = (along, across) => [
    x + ux * along - uy * across,
    y + uy * along * 0.8 + ux * across * 0.35,
  ];
  const w = width / 2;
  wash(
    g,
    [
      at(-4, -w * 0.5),
      at(h * 0.3, -w * 0.7),
      at(h * 0.62, -w * 0.9),
      at(h * 0.85, -w * 0.75),
      at(h * 1.05, -w * 0.3),
      at(h * 1.05, w * 0.4),
      at(h * 0.85, w * 0.8),
      at(h * 0.62, w * 0.9),
      at(h * 0.3, w * 0.7),
      at(-4, w * 0.5),
    ],
    {
      color: "#b07b6c",
      a: 0.62,
      loose: 3,
      edge: 0.12,
      vary: 0.3,
      tint: ["#c98f6a", "#9a7286"],
    },
  );
}
