/**
 * The pane's copy of the assistant's mouse path (the backend's src/humanCursor.ts moves the real mouse the same way):
 * a curve bent to one side, slow-fast-slow, so the cursor the person watches travels like a hand, not on rails.
 */
export interface Pt { x: number; y: number }

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/** A function from time (0-1) to a point on the curve from `a` to `b`. */
export function curve(a: Pt, b: Pt, bendSeed = 0.5): (t: number) => Pt {
  const dx = b.x - a.x, dy = b.y - a.y;
  const dist = Math.hypot(dx, dy) || 1;
  const nx = -dy / dist, ny = dx / dist;
  const bend = dist * (0.08 + bendSeed * 0.14) * (bendSeed < 0.5 ? -1 : 1);
  const c1 = { x: a.x + dx * 0.3 + nx * bend, y: a.y + dy * 0.3 + ny * bend };
  const c2 = { x: a.x + dx * 0.72 + nx * bend * 0.45, y: a.y + dy * 0.72 + ny * bend * 0.45 };
  return (raw) => {
    const t = easeInOut(Math.max(0, Math.min(1, raw))), u = 1 - t;
    return {
      x: u * u * u * a.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * b.x,
      y: u * u * u * a.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * b.y,
    };
  };
}
