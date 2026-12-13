/**
 * Mouse movement that looks like a person's: a curved path (a cubic Bézier bent to one side), slow-fast-slow speed,
 * a small overshoot on long moves that settles back, and a click point somewhere natural inside the target rather
 * than its exact centre. The page gets every point as a real mouse move (hover styles and menus react on the way),
 * and the browser pane draws its cursor along the same kind of curve for the same time.
 *
 * Pure functions plus one async mover, so the path can be tested without a browser.
 */

export interface Pt { x: number; y: number }
export interface Box { x: number; y: number; width: number; height: number }

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/** Where a person would click in this box: near the middle, never on the edge (inner 40%, at least 2px in). */
export function aimPoint(b: Box, rand: () => number = Math.random): Pt {
  const spread = (size: number) => (rand() - 0.5) * Math.max(0, size * 0.4);
  return {
    x: Math.round(clamp(b.x + b.width / 2 + spread(b.width), b.x + Math.min(2, b.width / 2), b.x + b.width - Math.min(2, b.width / 2))),
    y: Math.round(clamp(b.y + b.height / 2 + spread(b.height), b.y + Math.min(2, b.height / 2), b.y + b.height - Math.min(2, b.height / 2))),
  };
}

/** How long a move takes: grows with distance (Fitts-like), 180-700 ms at the default 260 ms base. */
export function moveDuration(from: Pt, to: Pt, base = 260): number {
  if (base <= 0) return 0;
  const d = Math.hypot(to.x - from.x, to.y - from.y);
  return Math.round(clamp(base * (0.55 + Math.log2(1 + d / 120) * 0.45), base * 0.7, base * 2.7));
}

/** The points of one move, ending exactly on `to`. */
export function humanPath(from: Pt, to: Pt, rand: () => number = Math.random): Pt[] {
  const dx = to.x - from.x, dy = to.y - from.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 2) return [{ x: to.x, y: to.y }];
  const steps = Math.round(clamp(dist / 16, 6, 42));
  // Bend to one side, more on long moves; the second control point bends less, so the end is straighter.
  const nx = -dy / dist, ny = dx / dist;
  const bend = dist * (0.08 + rand() * 0.14) * (rand() < 0.5 ? -1 : 1);
  const c1 = { x: from.x + dx * 0.3 + nx * bend, y: from.y + dy * 0.3 + ny * bend };
  const c2 = { x: from.x + dx * 0.72 + nx * bend * 0.45, y: from.y + dy * 0.72 + ny * bend * 0.45 };
  // Long moves aim a few pixels past the target, then settle back onto it.
  const over = dist > 280 ? 2 + rand() * 4 : 0;
  const end = { x: to.x + (dx / dist) * over, y: to.y + (dy / dist) * over };
  const pts: Pt[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = easeInOut(i / steps), u = 1 - t;
    const x = u * u * u * from.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * end.x;
    const y = u * u * u * from.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * end.y;
    const jitter = i < steps ? (rand() - 0.5) * 1.2 : 0; // a hand is never perfectly smooth
    pts.push({ x: Math.round((x + jitter) * 10) / 10, y: Math.round((y + jitter) * 10) / 10 });
  }
  if (over) pts.push({ x: to.x, y: to.y });
  else pts[pts.length - 1] = { x: to.x, y: to.y };
  return pts;
}

/** The mouse of one page, as far as these moves know. */
interface Mouse { move(x: number, y: number): Promise<unknown> }

/** Moves the real mouse along a human path in about `ms`. Each point is one mouse event, so the page sees the way. */
export async function humanMove(mouse: Mouse, from: Pt, to: Pt, ms: number, rand: () => number = Math.random): Promise<void> {
  const path = humanPath(from, to, rand);
  if (ms <= 0 || path.length === 1) { await mouse.move(to.x, to.y); return; }
  // Each step waits until its own moment (start + i * gap): timers round a fractional delay down (Linux), so summing
  // per-step sleeps would finish the move early.
  const gap = ms / path.length;
  const t0 = Date.now();
  for (let i = 0; i < path.length; i++) {
    await mouse.move(path[i].x, path[i].y);
    const wait = t0 + (i + 1) * gap - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, Math.ceil(wait)));
  }
}

/** How long the button stays down in a click (people: about 50-110 ms). */
export const pressMs = (rand: () => number = Math.random) => Math.round(50 + rand() * 60);
