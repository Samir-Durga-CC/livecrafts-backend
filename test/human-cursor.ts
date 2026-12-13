/** The assistant's mouse moves like a person's (src/humanCursor.ts). No browser. */
import assert from "node:assert/strict";
import { aimPoint, humanMove, humanPath, moveDuration, pressMs } from "../src/humanCursor.js";

let passed = 0;
const ok = (n: string) => { passed++; console.log("  ✓ " + n); };
let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

const from = { x: 100, y: 600 }, to = { x: 900, y: 140 };
const path = humanPath(from, to, rand);
assert.deepEqual(path.at(-1), to); ok("ends exactly on the target");
assert.ok(path.length >= 6 && path.length <= 43); ok(`a move is many small steps (${path.length} here)`);
// Curved: some point is well off the straight line from start to end.
const off = (p: { x: number; y: number }) => Math.abs((to.y - from.y) * p.x - (to.x - from.x) * p.y + to.x * from.y - to.y * from.x) / Math.hypot(to.x - from.x, to.y - from.y);
assert.ok(Math.max(...path.map(off)) > 30); ok("bends to one side instead of a straight line");
// Slow-fast-slow: the middle steps are longer than the first and last.
const gaps = path.slice(1).map((p, i) => Math.hypot(p.x - path[i].x, p.y - path[i].y));
const mid = gaps[Math.floor(gaps.length / 2)];
assert.ok(mid > gaps[0] * 2 && mid > gaps[gaps.length - 3] * 2); ok("starts slow, speeds up, slows down");
assert.ok(Math.hypot(path.at(-2)!.x - to.x, path.at(-2)!.y - to.y) < 12); ok("a long move overshoots a little and settles back");
assert.deepEqual(humanPath(to, { x: to.x + 1, y: to.y }, rand), [{ x: to.x + 1, y: to.y }]); ok("a tiny move is one step");

const box = { x: 200, y: 300, width: 120, height: 40 };
for (let i = 0; i < 200; i++) {
  const p = aimPoint(box, rand);
  assert.ok(p.x >= 200 + 120 * 0.3 - 1 && p.x <= 200 + 120 * 0.7 + 1 && p.y >= 300 + 40 * 0.3 - 1 && p.y <= 300 + 40 * 0.7 + 1, JSON.stringify(p));
}
ok("clicks land in the middle 40% of the target, never on its edge");
const spots = new Set(Array.from({ length: 20 }, () => JSON.stringify(aimPoint(box, rand))));
assert.ok(spots.size > 5); ok("and not always on the same pixel");
const tiny = aimPoint({ x: 10, y: 10, width: 3, height: 3 }, rand);
assert.ok(tiny.x >= 10 && tiny.x <= 13 && tiny.y >= 10 && tiny.y <= 13); ok("a tiny target is still hit");

const short = moveDuration({ x: 0, y: 0 }, { x: 30, y: 0 }), long = moveDuration({ x: 0, y: 0 }, { x: 1200, y: 0 });
assert.ok(short >= 180 && short < long && long <= 702); ok(`far moves take longer (${short} ms to ${long} ms)`);
assert.equal(moveDuration(from, to, 0), 0); ok("no delay when the pointer delay is off (tests)");
for (let i = 0; i < 50; i++) { const ms = pressMs(rand); assert.ok(ms >= 50 && ms <= 110); }
ok("a click holds the button 50-110 ms");

const moves: Array<[number, number]> = [];
const mouse = { move: async (x: number, y: number) => { moves.push([x, y]); } };
const t0 = Date.now();
await humanMove(mouse, from, to, 120, rand);
assert.ok(moves.length > 6 && Date.now() - t0 >= 100); assert.deepEqual(moves.at(-1), [to.x, to.y]);
ok("the real mouse gets every point, over about the given time");
moves.length = 0;
await humanMove(mouse, from, to, 0, rand);
assert.deepEqual(moves, [[to.x, to.y]]); ok("with no delay it moves straight there in one event");

console.log(`\n${passed} human-cursor checks passed.`);
