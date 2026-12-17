import fs from "node:fs";
import path from "node:path";
import { RUN_AS_LC, type ShellSandbox, type ShellSandboxProvider, type TemplateRecipe } from "../shellSandbox/index.js";

/**
 * Fresh website boxes kept started and warmed up, so a new website takes seconds instead of ~15 s.
 *
 * A box in the pool was made from the WordPress image and never used: it is running, its disk has been read once (a
 * restored disk loads lazily, the first WordPress start on a cold one costs seconds), and Claude Code and WP-CLI have
 * started once. A chat takes one (takePooledBox) and owns it from then on; it is never handed to anyone else, and when
 * the chat's site is done with it the box is saved or destroyed as usual. The pool then makes a new one.
 *
 * Staging runs two server processes: the pool lives in files (data/sandbox-pool), so either can take a box. Taking is a
 * rename (atomic: one process wins). Only the process holding the lease makes boxes and keeps them awake.
 */

export interface PoolOptions {
  dataDir: string;
  provider: () => ShellSandboxProvider | null;
  /** The WordPress image (wpbox/railwayRecipe.ts) and a way to make sure it exists at the host. */
  template: () => Promise<TemplateRecipe>;
  prepare: (p: ShellSandboxProvider, t: TemplateRecipe) => Promise<unknown>;
  size: () => number;
  /** The ports every site box opens (the agent's bridge, WordPress). */
  ports: { publicPort: number; extraPublicPorts: number[] };
  onLog?: (level: "info" | "warn", message: string) => void;
  /** Test hooks. */
  tickMs?: number;
  maxAgeMs?: number;
}

interface PoolEntry { id: string; image: string; createdAt: number }

/** Which image a box was made from: a new image (new plugin release, Claude Code baked in...) retires older boxes. */
export const imageKey = (t: TemplateRecipe) => `${t.name}:${t.instructions.join("\n").length}`;

/** Reads every file once, starts PHP, WP-CLI and Claude Code once: what a chat would otherwise wait for. */
export const WARM_UP = `find /site -name '*.php' -print0 2>/dev/null | xargs -0 -P 8 cat > /dev/null 2>&1; `
  + `${RUN_AS_LC} sh -c 'wp --path=/site core version >/dev/null 2>&1; test -x /opt/cc/node_modules/.bin/claude && /opt/cc/node_modules/.bin/claude --version >/dev/null 2>&1; echo warm'`;

let cfg: PoolOptions | null = null;
let timer: NodeJS.Timeout | null = null;
let filling = false;
const me = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`;

const dirs = () => {
  const root = path.join(cfg!.dataDir, "sandbox-pool");
  const ready = path.join(root, "ready"), taken = path.join(root, "taken");
  fs.mkdirSync(ready, { recursive: true }); fs.mkdirSync(taken, { recursive: true });
  return { root, ready, taken };
};
const readyEntries = (): PoolEntry[] => {
  const { ready } = dirs();
  return fs.readdirSync(ready).filter((f) => f.endsWith(".json")).flatMap((f) => {
    try { return [JSON.parse(fs.readFileSync(path.join(ready, f), "utf8")) as PoolEntry]; } catch { return []; }
  });
};

/** One process makes and keeps the boxes: the one holding a lease it renews each tick (taken over after 3 missed ticks). */
function holdLease(): boolean {
  const file = path.join(dirs().root, "lease.json");
  const now = Date.now(), stale = (cfg!.tickMs ?? 20_000) * 3;
  try {
    const cur = JSON.parse(fs.readFileSync(file, "utf8")) as { who: string; at: number };
    if (cur.who !== me && now - cur.at < stale) return false;
  } catch { /* none yet */ }
  const tmp = `${file}.${me}`;
  fs.writeFileSync(tmp, JSON.stringify({ who: me, at: now }));
  fs.renameSync(tmp, file);
  try { return (JSON.parse(fs.readFileSync(file, "utf8")) as { who: string }).who === me; } catch { return false; }
}

/** Starts keeping the pool full (call once at server start; it does nothing while sandboxes are not set up or size is 0). */
export function startSandboxPool(o: PoolOptions) {
  cfg = o;
  if (timer) clearInterval(timer);
  timer = setInterval(() => void tick(), o.tickMs ?? 20_000);
  timer.unref?.();
  void tick();
}

export function stopSandboxPool() { if (timer) clearInterval(timer); timer = null; cfg = null; }

/** Wakes the pool now (after a box was taken). */
export const refillSandboxPool = () => { if (cfg) void tick(); };

let beats = 0;
async function tick() {
  if (!cfg || filling) return;
  const p = cfg.provider();
  const size = Math.max(0, Math.min(5, cfg.size() || 0));
  if (!p || (size === 0 && readyEntries().length === 0) || !holdLease()) return;
  filling = true;
  try {
    const t = await cfg.template();
    const image = imageKey(t);
    const maxAge = cfg.maxAgeMs ?? 6 * 3_600_000;
    const { ready } = dirs();
    // Retire boxes of an older image, too old, or more than the pool wants (the size went down).
    const entries = readyEntries().sort((a, b) => a.createdAt - b.createdAt);
    let keep = 0;
    for (const e of entries) {
      const drop = e.image !== image || Date.now() - e.createdAt > maxAge || keep >= size;
      if (!drop) { keep++; continue; }
      if (take(e.id)) await p.destroy(e.id).catch(() => {});
    }
    // Keep the waiting ones awake (every few ticks: a heartbeat a minute is plenty).
    if (beats++ % 3 === 0) for (const e of readyEntries()) void p.heartbeat(e.id).catch(() => {});
    // Fill up, one box at a time.
    if (readyEntries().length < size) {
      await cfg.prepare(p, t);
      const t0 = Date.now();
      const sb = await p.create({ template: t, idleTimeoutMinutes: 5, ...cfg.ports });
      try {
        await p.waitRunning(sb.id, 180_000);
        await p.exec(sb.id, WARM_UP, 240);
        if (!cfg) { await p.destroy(sb.id).catch(() => {}); return; }
        fs.writeFileSync(path.join(ready, `${sb.id}.json`), JSON.stringify({ id: sb.id, image, createdAt: Date.now() } satisfies PoolEntry));
        cfg.onLog?.("info", `A fresh website box is ready in the pool (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
      } catch (e) {
        await p.destroy(sb.id).catch(() => {});
        cfg?.onLog?.("warn", `Could not prepare a pool box: ${(e as Error).message.slice(0, 200)}`);
      }
    }
  } catch (e) {
    cfg?.onLog?.("warn", `Sandbox pool: ${(e as Error).message.slice(0, 200)}`);
  } finally { filling = false; }
}

/** Claims a box (rename: only one process can win it). */
function take(id: string): boolean {
  const { ready, taken } = dirs();
  try { fs.renameSync(path.join(ready, `${id}.json`), path.join(taken, `${id}.json`)); } catch { return false; }
  try { fs.rmSync(path.join(taken, `${id}.json`)); } catch { /* fine */ }
  return true;
}

/**
 * A fresh, never-used box of this image that is running now, or null (then the caller makes one as before). The box
 * is the caller's from here on: the pool forgets it and makes a new one.
 */
export async function takePooledBox(p: ShellSandboxProvider, t: TemplateRecipe): Promise<ShellSandbox | null> {
  if (!cfg) return null;
  const image = imageKey(t);
  for (const e of readyEntries().filter((x) => x.image === image).sort((a, b) => a.createdAt - b.createdAt)) {
    if (!take(e.id)) continue;
    const sb = await p.get(e.id).catch(() => null);
    if (sb?.status === "RUNNING" && sb.domains?.length) { refillSandboxPool(); return sb; }
    void p.destroy(e.id).catch(() => {});
  }
  refillSandboxPool();
  return null;
}
