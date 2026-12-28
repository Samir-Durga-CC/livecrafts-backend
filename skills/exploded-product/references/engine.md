# Calibre working example

Bundle the scripts together with esbuild, replace relative Three.js imports with the installed equivalents. Insert bundled script and CSS at CODE and STYLE in the shell. Replace font placeholders with licensed faces and STYLE_CHOICE with a quoted balanced or airy setting.

## director.mjs

```
// Input: measured assembly dimensions and permitted disassembly directions.
// Local Z is the stack normal. Axial parts separate in physical order.
export function direct(parts, { aspect, spacing = 1.92, style = "balanced" }) {
  const stack = parts.filter((p) => p.axis === "z").sort((a, b) => a.z - b.z);
  if (!stack.length || new Set(parts.map((p) => p.id)).size !== parts.length)
    throw Error("Invalid assembly");
  const portrait = aspect <= 1;
  const result = Object.create(null);
  let cursor = 0;
  for (const [i, p] of stack.entries()) {
    const gap = i
      ? spacing *
        (0.22 + 0.18 * Math.min(p.radius, stack[i - 1].radius)) *
        (style === "airy" ? 1.18 : 1)
      : 0;
    cursor += p.clearance || 0;
    cursor += gap + p.depth / 2;
    result[p.id] = {
      center: cursor,
      delay: (Math.abs(i - (stack.length - 1) / 2) / stack.length) * 0.26,
    };
    cursor += p.depth / 2;
  }
  for (const p of parts) {
    if (p.axis === "z")
      result[p.id].dz = result[p.id].center - cursor / 2 - p.z;
    else
      result[p.id] = {
        dz: 0,
        delay: 0.03,
        dx: p.axis === "x" ? p.sign * (p.depth + 0.68) : 0,
        dy: p.axis === "y" ? p.sign * (p.depth + 0.56) : 0,
      };
  }
  for (const p of parts) {
    const path = result[p.id];
    if (p.axis === "radial") {
      const a = Math.atan2(p.vector[1], p.vector[0]);
      Object.assign(path, {
        dx: 0.2 * Math.cos(a),
        dy: 1.42 * Math.sin(a),
        dz: result[p.anchor].dz + 1,
        delay: 0.12,
      });
    }
    if (p.axis === "y") {
      const order = p.order ?? 0;
      path.dy = p.sign * 1.94 - (p.homeY || 0);
      path.dz = -p.sign * (0.86 + order * 0.47) - p.z;
      path.delay = 0.02 * order;
    }
    if (p.offset) [path.dx, path.dy, path.dz] = p.offset;
  }
  return {
    parts: result,
    span: cursor,
    roll: portrait ? 1.43 : 0.16,
    tilt: portrait ? 1.03 : 1.08,
    portrait,
  };
}
export const ease = (x) => {
  x = Math.max(0, Math.min(1, x));
  return x * x * (3 - 2 * x);
};
export function displacement(part, open) {
  const k = ease((open - part.delay) / (1 - part.delay));
  return [(part.dx || 0) * k, (part.dy || 0) * k, part.dz * k];
}

```

## watch.js

```
import * as T from "../perfume-demo/node_modules/three/build/three.module.js";
import { mergeGeometries } from "../perfume-demo/node_modules/three/examples/jsm/utils/BufferGeometryUtils.js";
import { RoundedBoxGeometry } from "../perfume-demo/node_modules/three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { direct, displacement, ease } from "./director.mjs";
const $ = (s) => document.querySelector(s),
  all = (s) => [...document.querySelectorAll(s)],
  pi = Math.PI,
  tau = 2 * pi;
const canvas = $("canvas"),
  scene = new T.Scene(),
  cam = new T.PerspectiveCamera(28, 1, 0.1, 100),
  root = new T.Group();
let renderer;
try {
  renderer = new T.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    powerPreference: "low-power",
  });
} catch (e) {
  $(".status").textContent = "Enable WebGL to explore the movement.";
  throw e;
}
scene.add(root);
cam.position.z = 15;
const finishes = [
  [
    "Juniper",
    "#125647",
    "#dec297",
    "#33564c",
    "Forest green with champagne indices.",
  ],
  [
    "Midnight",
    "#1c375f",
    "#d3e1f2",
    "#344964",
    "Deep blue with rhodium indices.",
  ],
  [
    "Sienna",
    "#843c27",
    "#f5b091",
    "#653d32",
    "Burnished copper with rose gold indices.",
  ],
];
function metal(hex, polish = 1) {
  return new T.ShaderMaterial({
    uniforms: { tint: { value: new T.Color(hex) }, gloss: { value: polish } },
    vertexShader: `
varying vec3 n; varying vec3 v;
void main(){vec4 p=modelViewMatrix*vec4(position,1.);n=normalMatrix*normal;v=-p.xyz;gl_Position=projectionMatrix*p;}`,
    fragmentShader: `
varying vec3 n; varying vec3 v; uniform vec3 tint; uniform float gloss;
float panel(float x,float center,float width,float feather){return 1.-smoothstep(width,width+feather,abs(x-center));}
void main(){
vec3 N=normalize(n), V=normalize(v), r=reflect(-V,N);
float a=r.x*.92+r.y*.37;
float f=.025+(1.-gloss)*.25;
float s=.045+.13*(r.y+1.)+.65*panel(a,-.53,.15,f)+1.45*panel(a,.55,.08,f)+1.25*panel(r.y,.85,.08,f)+.4*panel(a,-.02,.012,.09);
s*=1.-.84*panel(r.y,-.32,.15,f);
s+=.55*pow(1.-abs(dot(N,V)),3.);
vec3 c=tint*s*(.6+gloss*.45);
gl_FragColor=vec4(c,1.);
#include <colorspace_fragment>
}`,
  });
}
const steel = metal("#d1d4ce", 0.82),
  gold = metal("#dec297"),
  black = metal("#333b3b", 0.45),
  brass = metal("#d89b47", 0.72),
  ruby = metal("#de1746"),
  white = new T.MeshBasicMaterial({ color: "#fcf4db" });
const pieces = [],
  batches = new Map();
function piece(id, z, depth, radius, axis = "z", sign = 1, meta = {}) {
  const g = new T.Group();
  g.position.z = z;
  root.add(g);
  pieces.push({ id, z, depth, radius, axis, sign, g, ...meta });
  batches.set(g, new Map());
  return g;
}
function add(g, geo, mat, x = 0, y = 0, z = 0, rot = 0, ry = 0, rx = 0) {
  geo.rotateX(rx);
  geo.rotateY(ry);
  geo.rotateZ(rot);
  geo.translate(x, y, z);
  const m = batches.get(g);
  if (!m.has(mat)) m.set(mat, []);
  m.get(mat).push(geo.index ? geo.toNonIndexed() : geo);
}
function ring(g, r, w, h, mat, x = 0, y = 0, z = 0, seg = 96) {
  let a = r - w,
    b = Math.min(w * 0.27, h * 0.24, 0.02),
    d = h / 2;
  let pts = [
    [a, -d + b],
    [a + b, -d],
    [r - b, -d],
    [r, -d + b],
    [r, d - b],
    [r - b, d],
    [a + b, d],
    [a, d - b],
    [a, -d + b],
  ].map(([x, y]) => new T.Vector2(x, y));
  add(g, new T.LatheGeometry(pts, seg).rotateX(pi / 2), mat, x, y, z);
}
function disc(g, r, h, mat, x = 0, y = 0, z = 0, n = 64) {
  add(g, new T.CylinderGeometry(r, r, h, n).rotateX(pi / 2), mat, x, y, z);
}
function box(g, w, h, d, m, x, y, z, rz = 0, round = 0, rx = 0) {
  add(
    g,
    round
      ? new RoundedBoxGeometry(w, h, d, 1, round)
      : new T.BoxGeometry(w, h, d),
    m,
    x,
    y,
    z,
    rz,
    0,
    rx,
  );
}
function around(n, fn) {
  for (let i = 0; i < n; i++) {
    let a = (tau * i) / n;
    fn(Math.sin(a), Math.cos(a), -a, i);
  }
}
function screw(g, x, y, z, r = 0.048) {
  disc(g, r, 0.024, steel, x, y, z, 16);
  box(g, r * 1.6, 0.009, 0.006, black, x, y, z + 0.013, x * 9);
}
function wheel(g, x, y, r, z, m, n = 28) {
  ring(g, r, 0.13 * r, 0.036, m, x, y, z, 48);
  around(n, (s, c, a) =>
    box(g, (r * 3) / n, r * 0.12, 0.031, m, x + s * r, y + c * r, z, a),
  );
  around(6, (s, c, a) =>
    box(
      g,
      r * 0.105,
      r * 0.84,
      0.026,
      m,
      x + s * r * 0.49,
      y + c * r * 0.49,
      z,
      a,
    ),
  );
  disc(g, r * 0.22, 0.05, m, x, y, z, 24);
  disc(g, r * 0.102, 0.06, ruby, x, y, z, 18);
}
const back = piece("caseback", -0.32, 0.085, 1.01);
ring(back, 1.01, 0.22, 0.08, steel);
ring(back, 0.84, 0.054, 0.085, gold);
ring(back, 0.96, 0.02, 0.084, black);
around(8, (s, c) => screw(back, s * 0.9, c * 0.9, 0.04));
const rotor = piece("winding rotor", -0.24, 0.065, 0.87);
add(rotor, new T.RingGeometry(0.55, 0.865, 64, 1, pi, pi), gold);
box(rotor, 0.17, 0.72, 0.05, gold, 0, -0.33, 0, 0, 0.025);
ring(rotor, 0.85, 0.03, 0.04, steel);
ring(rotor, 0.18, 0.12, 0.065, brass);
const plate = piece("base plate", -0.175, 0.055, 0.87);
disc(plate, 0.875, 0.05, black);
ring(plate, 0.87, 0.046, 0.06, steel);
around(18, (s, c, a, i) => {
  ring(plate, 0.103, 0.012, 0.012, steel, s * 0.69, c * 0.69, 0.029, 20);
  if (i % 3 === 0) screw(plate, s * 0.79, c * 0.79, 0.04);
});
const train = [
  [-0.36, 0.29, 0.34, 0, brass, 40],
  [0.268, 0.32, 0.256, 0.004, steel],
  [0.39, -0.24, 0.27, 0, brass],
  [-0.1, -0.32, 0.19, 0.01, gold],
  [-0.54, -0.28, 0.16, 0.01, steel],
];
train.forEach(([x, y, r, h, m, n], i) => {
  const gear = piece("wheel " + i, -0.105, 0.072, r, "radial", 1, {
    anchor: "base plate",
  });
  pieces.at(-1).vector = [x, y];
  wheel(gear, 0, 0, r, h, m, n);
});
const bridge = piece("bridges", -0.046, 0.045, 0.83, "z", 1, {
  clearance: 1.1,
});
ring(bridge, 0.857, 0.092, 0.04, steel);
for (const [x, y, a] of [
  [-0.35, 0.29, 0.8],
  [0.39, -0.24, 0.45],
  [0.26, 0.32, -0.78],
]) {
  box(bridge, 0.21, 0.85, 0.047, gold, x, y, 0.002, a, 0.022);
  screw(bridge, x, y, 0.025, 0.07);
}
const balance = piece("balance", 0.01, 0.055, 0.79);
wheel(balance, -0.24, -0.29, 0.37, 0, gold, 36);
ring(balance, 0.32, 0.016, 0.035, steel, -0.24, -0.29, 0.01);
ring(balance, 0.24, 0.013, 0.035, brass, -0.24, -0.29, 0.01);
const casing = piece("middle case", 0, 0.48, 1.09);
ring(casing, 1.075, 0.2, 0.47, steel);
ring(casing, 1.09, 0.08, 0.045, gold, 0, 0, -0.16);
for (let sign of [-1, 1]) {
  for (let side of [-1, 1])
    box(
      casing,
      0.164,
      0.61,
      0.33,
      steel,
      0.54 * side,
      sign * 0.918,
      -0.03,
      side * sign * 0.07,
      0.064,
    );

  for (let j = 0; j < 8; j++) {
    let a = 0.13 + j * 0.22,
      y = sign * (1.06 + 1.55 * Math.sin(a)),
      z = 1.55 * (Math.cos(a) - 1) - 0.066;
    const strap = piece("link " + sign + " " + j, z, 0.45, 0.57, "y", sign, {
      order: j,
      homeY: y,
      linkAngle: -sign * a,
    });
    for (let k = -2; k <= 2; k++)
      box(
        strap,
        k === 0 ? 0.32 : Math.abs(k) === 1 ? 0.09 : 0.227,
        0.334,
        0.165,
        Math.abs(k) === 1 ? gold : steel,
        [-0.37, -0.207, 0, 0.207, 0.37][k + 2],
        0,
        0,
        0,
        0.035,
        0,
      );
  }
}
const crown = piece("crown", 0, 0.26, 0.15, "x", 1, {
  offset: [0.94, -1.72, 1.3],
});
box(crown, 0.34, 0.081, 0.081, steel, 1.16, 0, 0);
add(
  crown,
  new T.CylinderGeometry(0.144, 0.144, 0.16, 40).rotateZ(pi / 2),
  gold,
  1.2,
);
around(30, (s, c) =>
  box(crown, 0.148, 0.024, 0.024, steel, 1.2, s * 0.144, c * 0.144),
);
const dial = piece("dial", 0.105, 0.07, 0.938);
disc(dial, 0.946, 0.07, black);
const art = document.createElement("canvas");
art.width = art.height = 1024;
const ctx = art.getContext("2d"),
  map = new T.CanvasTexture(art);
map.colorSpace = T.SRGBColorSpace;
map.anisotropy = 4;
const dialMat = new T.MeshBasicMaterial({ map });
add(dial, new T.CircleGeometry(0.939, 112), dialMat, 0, 0, 0.036);
function drawDial(i) {
  let f = finishes[i];
  gold.uniforms.tint.value.set(f[2]);
  ctx.save();
  ctx.translate(512, 512);
  ctx.fillStyle = f[1];
  ctx.fillRect(-512, -512, 1024, 1024);
  let g = ctx.createConicGradient(0.2, 0, 0);
  for (let k = 0; k <= 8; k++)
    g.addColorStop(k / 8, ["#000b", "#ffffff33", "#0008", "#0002"][k % 4]);
  ctx.fillStyle = g;
  ctx.fillRect(-512, -512, 1024, 1024);
  for (let k = 0; k < 3000; k++) {
    ctx.rotate(tau / 3000);
    ctx.fillStyle =
      "rgba(255,255,235," + (0.03 + 0.04 * Math.sin(k * 47)) + ")";
    ctx.fillRect(-0.5, 0, 1, 540);
  }
  g = ctx.createRadialGradient(0, 0, 340, 0, 0, 512);
  g.addColorStop(0, "transparent");
  g.addColorStop(1, "#000b");
  ctx.fillStyle = g;
  ctx.fillRect(-512, -512, 1024, 1024);
  ctx.fillStyle = "#fff6dc";
  ctx.textAlign = "center";
  for (const [text, y, size] of [
    ["✧", -241, 68],
    ["V E S P E R", -179, 45],
    ["G E N È V E", -142, 18],
    ["AUTOMATIC", 195, 25],
    ["C A L I B R E   0 1", 230, 16],
    ["SWISS   MADE", 425, 14],
  ]) {
    ctx.font = size + "px Georgia";
    ctx.fillText(text, 0, y);
  }
  ctx.fillStyle = f[2];
  ctx.fillRect(294, -31, 81, 62);
  ctx.fillStyle = "#111818";
  ctx.fillRect(298, -27, 73, 54);
  ctx.fillStyle = "white";
  ctx.font = "32px Arial";
  ctx.fillText("24", 335, 11);
  ctx.restore();
  map.needsUpdate = true;
}
const marks = piece("indices", 0.166, 0.04, 0.93);
ring(marks, 0.94, 0.025, 0.04, gold);
around(60, (s, c, a, i) => {
  const big = i % 5 === 0;
  box(
    marks,
    big ? 0.045 : 0.009,
    big ? 0.17 : 0.043,
    big ? 0.034 : 0.009,
    big ? gold : white,
    s * (big ? 0.795 : 0.879),
    c * (big ? 0.795 : 0.879),
    0,
    a,
  );
  if (big)
    box(marks, 0.017, 0.111, 0.004, white, s * 0.796, c * 0.796, 0.018, a);
});
const bezel = piece("fluted bezel", 0.233, 0.114, 1.082);
ring(bezel, 1.082, 0.17, 0.108, steel);
ring(bezel, 0.949, 0.04, 0.11, gold);
around(132, (s, c, a) =>
  box(bezel, 0.032, 0.12, 0.062, steel, 1.008 * s, 1.008 * c, 0.037, a, 0.009),
);
for (let [id, z, a, l, w] of [
  ["hour", 0.193, 1.05, 0.54, 0.069],
  ["minute", 0.218, -0.97, 0.78, 0.047],
  ["seconds", 0.243, -2.75, 0.85, 0.013],
]) {
  let hand = piece(id, z, 0.018, l);
  box(
    hand,
    w,
    l + 0.11,
    0.016,
    gold,
    (-Math.sin(a) * (l - 0.11)) / 2,
    (Math.cos(a) * (l - 0.11)) / 2,
    0,
    a,
  );
  if (w > 0.02)
    box(
      hand,
      w * 0.44,
      l * 0.72,
      0.004,
      white,
      -Math.sin(a) * l * 0.53,
      Math.cos(a) * l * 0.53,
      0.009,
      a,
    );
  disc(hand, 0.054, 0.021, gold);
  if (id === "seconds") disc(hand, 0.027, 0.025, black);
}
const glass = piece("sapphire", 0.32, 0.04, 0.916);
ring(glass, 0.917, 0.009, 0.03, steel);
add(
  glass,
  new T.CircleGeometry(0.91, 96),
  new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    vertexShader:
      "varying vec2 u;void main(){u=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}",
    fragmentShader:
      "varying vec2 u;void main(){float k=u.x*.65+u.y;gl_FragColor=vec4(.83,.96,1.,.026+smoothstep(1.02,1.05,k)*.09+smoothstep(.47,.5,distance(u,vec2(.5)))*.15);}",
  }),
);
for (const [g, m] of batches)
  for (const [mat, arr] of m) {
    const geo = mergeGeometries(arr);
    g.add(new T.Mesh(geo, mat));
    arr.forEach((x) => x.dispose());
  }
batches.clear();

```

## runtime.js

```
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const mix = (a, b, t) => a + (b - a) * t,
  stops = [0, 0.265, 0.63, 1];
let plan,
  aspect,
  portrait,
  film = null,
  tween = null,
  phase = 0,
  look = 0,
  drag,
  tilt = 0,
  chapter = -1,
  last = performance.now(),
  spin = 0;
const limit = () => document.documentElement.scrollHeight - innerHeight;
function resize() {
  aspect = innerWidth / innerHeight;
  portrait = aspect <= 1;
  cam.aspect = aspect;
  cam.updateProjectionMatrix();
  plan = direct(pieces, { aspect, style: STYLE_CHOICE });
  renderer.setPixelRatio(
    Math.min(
      devicePixelRatio,
      1.75,
      Math.sqrt(2400000 / (innerWidth * innerHeight)),
    ),
  );
  renderer.setSize(innerWidth, innerHeight, false);
}
function scroll(p) {
  scrollTo(0, p * limit());
}
function stop() {
  film = tween = null;
  $("#movie").textContent = "▶  Play film";
}
function go(p) {
  stop();
  if (reduced) scroll(p);
  else
    tween = {
      p,
      from: phase,
      start: performance.now(),
      duration: Math.abs(p - phase) * 2500 + 430,
    };
  wake();
}
const chapters = ["Overview", "Dial", "Exploded view", "Finishes"];
chapters.forEach((label, i) => {
  let b = document.createElement("button");
  b.ariaLabel = label;
  b.onclick = () => go(stops[i]);
  $(".chapters").append(b);
});
$("#explore").onclick = () => go(0.63);
$("#finish").onclick = () => go(1);
$("#prev").onclick = () => go(stops[Math.max(0, chapter - 1)]);
$("#next").onclick = () => go(stops[Math.min(3, chapter + 1)]);
$("#again").onclick = () => {
  scroll(0.63);
  if (!reduced) play(0.63);
};
function play(p) {
  tween = null;
  film = performance.now() - p * 17000;
  $("#movie").textContent = "Ⅱ  Pause film";
  wake();
}
$("#movie").onclick = () => {
  if (film !== null) stop();
  else play(phase > 0.995 ? 0 : phase);
};
if (reduced) $("#movie").hidden = true;
function finish(i) {
  look = i;
  drawDial(i);
  document.body.style.setProperty("--glow", finishes[i][3]);
  $("#name").textContent = finishes[i][0];
  $("#desc").textContent = finishes[i][4];
  all(".swatches button").forEach((b, j) =>
    b.setAttribute("aria-pressed", i === j),
  );
  wake();
}
finishes.forEach(([name, color], i) => {
  let b = document.createElement("button");
  b.style.setProperty("--c", color);
  b.ariaLabel = name;
  b.onclick = () => finish(i);
  $(".swatches").append(b);
});
$(".labels").textContent =
  "Caseback   /   Rotor   /   Gears   /   Dial   /   Hands   /   Crystal";
function render(p, t) {
  const macro = ease(p / 0.23) * (1 - ease((p - 0.3) / 0.2)),
    open = ease((p - 0.36) / 0.21) * (1 - ease((p - 0.72) / 0.19)),
    exit = ease((p - 0.74) / 0.21);
  const mid = ease((p - 0.31) / 0.21) * (1 - exit);
  const width = 2 * cam.position.z * Math.tan((14 * pi) / 180) * aspect,
    height = width / aspect;
  let x = portrait ? 0.5 : mix(mix(0.69, 0.287, macro), 0.5, mid),
    y = portrait ? mix(0.56 + 0.07 * macro, 0.52, mid) : mix(0.5, 0.535, mid);
  let normal = Math.min(
    height * (portrait ? 0.17 : 0.302),
    width * (portrait ? 0.32 : 0.196),
  );
  let scale = mix(
    mix(
      normal,
      Math.min(width * (portrait ? 0.56 : 0.27), height * 0.52),
      macro,
    ),
    Math.min(
      (portrait ? height * 0.67 : width * 0.9) / (plan.span * 0.91 + 1.4),
      (portrait ? width * 0.95 : height * 0.54) / 4.22,
    ),
    open,
  );
  root.scale.setScalar(scale);
  root.position.set((x - 0.5) * width, (0.5 - y) * height, 0);
  root.rotation.order = "ZYX";
  root.rotation.set(
    mix(-0.16, 0.065, macro) + 0.15 * open,
    mix(mix(-0.44, 0.08, macro), plan.tilt, mid) +
      tilt * (1 - open * 0.84) +
      spin +
      0.12 * exit,
    mix(mix(-0.31, 0.12, macro), plan.roll, mid) + exit * 0.34,
  );
  for (const part of pieces) {
    const [dx, dy, dz] = displacement(plan.parts[part.id], open);
    const [ox, oy] = part.vector || [0, 0];
    part.g.position.set(ox + dx, oy + dy + (part.homeY || 0), dz + part.z);
    if (part.vector) part.g.rotation.z = open * 6 * (oy > 0 ? 1 : -1);
    if (part.axis === "y") part.g.rotation.x = mix(part.linkAngle, -1.25, open);
    if (part.id === "winding rotor") part.g.rotation.z = open * 2.4;
    if (part.id === "balance") part.g.rotation.z = open * 0.32;
  }
  document.body.style.setProperty("--x", x * 100 + "%");
  let idx = p < 0.145 ? 0 : p < 0.41 ? 1 : p < 0.85 ? 2 : 3;
  if (idx !== chapter) {
    chapter = idx;
    all(".chapters button").forEach((b, i) =>
      b.classList.toggle("active", i === idx),
    );
  }
  const alphas = [
    1 - ease((p - 0.05) / 0.09),
    ease((p - 0.16) / 0.06) * (1 - ease((p - 0.3) / 0.08)),
    ease((p - 0.49) / 0.07) * (1 - ease((p - 0.73) / 0.07)),
    ease((p - 0.89) / 0.07),
  ];
  all(".copy,.cut").forEach((el, i) => {
    el.style.opacity = alphas[i];
    el.style.visibility = alphas[i] > 0.01 ? "visible" : "hidden";
  });
  renderer.render(scene, cam);
}
let pending = false;
function wake() {
  if (!pending) {
    pending = true;
    requestAnimationFrame(frame);
  }
}
function frame(t) {
  pending = false;
  if (film !== null) {
    const k = Math.max(0, (t - film) / 17000);
    scroll(Math.min(1, k));
    if (k >= 1) stop();
  }
  if (tween) {
    let k = (t - tween.start) / tween.duration;
    scroll(mix(tween.from, tween.p, ease(k)));
    if (k >= 1) tween = null;
  }
  let dest = Math.min(1, Math.max(0, scrollY / limit()));
  if (reduced)
    dest = stops[dest < 0.145 ? 0 : dest < 0.41 ? 1 : dest < 0.85 ? 2 : 3];
  const dt = Math.min(50, t - last);
  last = t;
  phase =
    film !== null || reduced ? dest : mix(phase, dest, 1 - Math.exp(-dt / 80));
  if (Math.abs(dest - phase) < 0.0002) phase = dest;
  if (!drag && Math.abs(tilt) > 0.0002) tilt *= Math.exp(-dt / 190);
  else if (!drag) tilt = 0;
  spin = reduced ? 0 : Math.sin(ease((phase - 0.74) / 0.2) * pi) * 0.44;
  render(phase, t);
  if (phase !== dest || tween || film !== null || (!drag && tilt)) wake();
}
addEventListener("scroll", wake, { passive: true });
addEventListener("resize", () => {
  resize();
  wake();
});
for (const event of ["wheel", "touchstart", "keydown"])
  addEventListener(event, stop, { passive: true });
canvas.onpointerdown = (e) => {
  stop();
  drag = { x: e.clientX, tilt };
  canvas.setPointerCapture(e.pointerId);
};
canvas.onpointermove = (e) => {
  if (!drag) return;
  tilt = drag.tilt + (e.clientX - drag.x) * 0.009;
  wake();
};
canvas.onlostpointercapture = () => {
  drag = null;
  wake();
};
resize();
finish(0);
render(0, 0);

```

## style.css

```
@font-face {
  font-family: C;
  src: url(REG);
}
@font-face {
  font-family: C;
  font-style: italic;
  src: url(ITAL);
}
@font-face {
  font-family: M;
  src: url(MAN);
}
* {
  box-sizing: border-box;
}
body {
  margin: 0;
  background: #081310;
  color: #f6efde;
  font:
    15px M,
    Arial;
  --glow: #33564c;
}
a,
button {
  font: inherit;
  color: inherit;
  background: none;
  text-decoration: none;
  cursor: pointer;
  border: 0;
  padding: 0;
}
button:hover,
a:hover {
  color: #ebc584;
}
button:focus-visible {
  outline: 2px solid #ffc478;
  outline-offset: 4px;
}
header,
footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  position: fixed;
  inset: 0 0 auto;
  z-index: 5;
  padding: 0 5vw;
  height: 86px;
  background: linear-gradient(#04100ead, transparent);
}
.word {
  font: 600 23px C;
  letter-spacing: 0.15em;
}
small,
#finish,
#movie,
.labels {
  font: 11px M;
  letter-spacing: 0.18em;
  text-transform: uppercase;
}
small {
  color: #d9c59d;
}
#finish {
  border-bottom: 1px solid;
  padding: 9px 0;
}
main {
  height: 590svh;
}
.stage {
  position: sticky;
  top: 0;
  height: 100svh;
  overflow: hidden;
  background: radial-gradient(
    ellipse 65% 88% at var(--x, 68%) 48%,
    var(--glow),
    #0d1d19 60%,
    #050c0a
  );
  transition: background-color 0.5s;
}
canvas {
  position: absolute;
  width: 100%;
  height: 100%;
  touch-action: pan-y;
  cursor: grab;
}
canvas:active {
  cursor: grabbing;
}
.copy,
.cut {
  position: absolute;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  left: 7%;
  top: 49%;
  transform: translateY(-50%);
  text-shadow: 0 2px 20px #0005;
}
.copy button {
  pointer-events: auto;
}
h1,
h2,
p {
  margin: 0;
}
h1,
h2 {
  font: 400 min(11vw, 18svh)/0.78 C;
  letter-spacing: -0.065em;
  margin: 4vh 0;
}
em {
  font-weight: 400;
  color: #d6b780;
}
h2 {
  font-size: min(8vw, 14vh);
}
p {
  color: #d3d8cf;
  line-height: 1.65;
  max-width: 28ch;
}
.cta {
  margin-top: 4vh;
  border: 1px solid #e9dcc37a;
  padding: 15px 23px;
  border-radius: 40px;
  font-size: 13px;
  backdrop-filter: blur(10px);
}
.cta span {
  margin-left: 25px;
}
.macro {
  left: 67%;
}
.cut {
  left: 0;
  top: 12%;
  width: 100%;
  transform: none;
  text-align: center;
}
.cut h2 {
  font-size: min(5vw, 8vh);
  margin: 12px 0;
}
.labels {
  position: absolute;
  top: 72svh;
  width: 100%;
  color: #d7c5a4;
  font-size: 10px;
}
.swatches {
  display: flex;
  gap: 16px;
  padding: 25px 4px 0;
}
.swatches button {
  width: 32px;
  aspect-ratio: 1;
  border-radius: 100%;
  background: var(--c);
  box-shadow: inset -3px -3px 8px #0005;
}
.swatches [aria-pressed="true"] {
  outline: 1px solid white;
  outline-offset: 4px;
}
footer {
  position: absolute;
  inset: auto 0 0;
  justify-content: flex-start;
  gap: 16px;
  height: 82px;
  background: linear-gradient(transparent, #03100dba);
}
footer button {
  font-size: 21px;
  min-height: 40px;
}
.chapters {
  display: flex;
  gap: 7px;
}
.chapters button {
  width: 34px;
  position: relative;
}
.chapters button:before {
  content: "";
  display: block;
  height: 2px;
  background: #e8dfc953;
}
.chapters button.active:before {
  background: #eed099;
}
#movie {
  margin-left: auto;
}
.status {
  position: absolute;
  top: 40%;
  width: 100%;
  text-align: center;
}
@media (max-aspect-ratio: 1/1) {
  header {
    height: 64px;
  }
  .word {
    font-size: 18px;
  }
  header small {
    display: none;
  }
  #finish,
  #movie,
  small {
    font-size: 10px;
  }
  .copy {
    top: 11%;
    left: 6%;
    right: 6%;
    transform: none;
  }
  h1,
  h2 {
    font-size: min(16vw, 9svh);
    margin: 12px 0;
  }
  h1 br,
  .macro br {
    display: none;
  }
  em {
    margin-left: 0.12em;
  }
  .copy p {
    font-size: 12px;
    line-height: 1.35;
    max-width: 31ch;
  }
  .cta {
    position: fixed;
    bottom: 10svh;
    left: 6vw;
    padding: 11px 16px;
  }
  .cut {
    top: 9%;
  }
  .cut h2 {
    font-size: 9vw;
  }
  .labels {
    top: 77svh;
    font-size: 8px;
    letter-spacing: 0.08em;
  }
  .swatches {
    padding-top: 14px;
  }
  .swatches button {
    width: 24px;
  }
  .final p {
    display: none;
  }
  footer {
    gap: 10px;
    height: 64px;
  }
  .chapters button {
    width: 22px;
  }
}
@media (max-height: 540px) and (orientation: landscape) {
  header,
  footer {
    height: 48px;
  }
  .copy p,
  header small {
    display: none;
  }
  .cut h2 {
    margin: 0;
  }
  .labels {
    top: 68svh;
  }
  .cta {
    margin-top: 14px;
    padding: 9px;
  }
  .swatches {
    padding-top: 5px;
  }
}
@media (max-aspect-ratio: 1/1) {
  .stage canvas {
    mask-image: linear-gradient(
      transparent 18%,
      #000 33%,
      #000 82%,
      transparent 96%
    );
  }
  .stage:has(.cut[style*="visible"]) canvas {
    mask-image: linear-gradient(
      transparent 14%,
      #000 22%,
      #000 81%,
      transparent 88%
    );
  }
  .macro {
    top: 9%;
  }
  .macro p {
    max-width: 23ch;
  }
  .cta {
    background: #081310bd;
  }
  .intro p {
    max-width: 24ch;
  }
}

```

## shell.html

```
<!doctype html><html lang="en"><meta charset=utf-8><title>Vesper — Calibre 01</title><meta name=viewport content="width=device-width,initial-scale=1"><style>STYLE</style>
<body><header><a href="#origin" class="word">✧ VESPER</a><small>GENÈVE &nbsp; / &nbsp; COLLECTION 01</small><button id="finish">Choose finish ↗</button></header>
<main id="origin"><div class="stage">
<canvas aria-label="Interactive mechanical wristwatch"></canvas>
<div class="copy intro"><small>01 &nbsp; / &nbsp; AUTOMATIC</small><h1>Calibre<br><em>One.</em></h1><p>A mechanical watch in three finishes.</p><button class="cta" id="explore">See every layer <span>↓</span></button></div>
<div class="copy macro"><small>02 &nbsp; / &nbsp; THE DIAL</small><h2>Light in<br><em>motion.</em></h2><p>A sunburst dial catches the light with every turn of the wrist.</p></div>
<div class="cut"><small>03 &nbsp; / &nbsp; CONSTRUCTION</small><h2>Inside the <em>movement.</em></h2><div class="labels"></div></div>
<div class="copy final"><small>04 &nbsp; / &nbsp; THE EDITION</small><h2 id="name">Juniper</h2><p id="desc"></p><div class="swatches"></div><button class="cta" id="again">Replay assembly <span>↺</span></button></div>
<div class="status" role="status"></div>
<footer><button id="prev" aria-label="Previous chapter">←</button><div class="chapters"></div><button id="next" aria-label="Next chapter">→</button><button id="movie">▶ &nbsp; Play film</button></footer>
</div></main><noscript>Enable JavaScript to view the watch.</noscript><script>CODE</script></body></html>

```
