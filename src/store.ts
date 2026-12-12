import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

/**
 * Tiny JSON-file store (one file per record, written atomically). Good enough for development and a single server.
 * The interface is deliberately small so it can be swapped for Postgres without touching the rest of the code.
 */
export class JsonStore<T extends { id: string }> {
  /**
   * Records saved with putSoon() that are not on disk yet: id → their JSON. get() and list() read these first, so a
   * delayed write is never visible as old data in this process; another process sees the file at most `delayMs` late.
   */
  private dirty = new Map<string, string>();
  private timers = new Map<string, NodeJS.Timeout>();
  constructor(private dir: string, private delayMs = 250) {
    fs.mkdirSync(dir, { recursive: true });
    stores.add(this as JsonStore<any>);
  }
  private file(id: string) {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error("invalid id");
    return path.join(this.dir, id + ".json");
  }
  get(id: string): T | undefined {
    const d = this.dirty.get(id);
    if (d !== undefined) return JSON.parse(d) as T;
    try { return JSON.parse(fs.readFileSync(this.file(id), "utf8")) as T; } catch { return undefined; }
  }
  list(): T[] {
    const out: T[] = [];
    for (const f of fs.readdirSync(this.dir)) {
      if (!f.endsWith(".json")) continue;
      const id = f.slice(0, -5);
      const d = this.dirty.get(id);
      try { out.push(JSON.parse(d ?? fs.readFileSync(path.join(this.dir, f), "utf8")) as T); } catch { /* being replaced right now */ }
    }
    for (const [id, d] of this.dirty) if (!fs.existsSync(this.file(id))) out.push(JSON.parse(d) as T); // new, not written yet
    return out;
  }
  /** mapCached's results: name → id → the value for the file as it was (time and size). */
  private memo = new Map<string, Map<string, { mtime: number; size: number; value: unknown }>>();
  /**
   * fn over every record, like list().map(fn), but a record whose file did not change since the last call is not read
   * or parsed again. For lists that are polled every few seconds (the chats sidebar, the background work) over many
   * large records. fn must be pure and must not keep or change the record.
   */
  mapCached<R>(name: string, fn: (rec: T) => R): R[] {
    let cache = this.memo.get(name) as Map<string, { mtime: number; size: number; value: R }> | undefined;
    if (!cache) this.memo.set(name, (cache = new Map()) as Map<string, { mtime: number; size: number; value: unknown }>);
    const out: R[] = [];
    const seen = new Set<string>();
    for (const f of fs.readdirSync(this.dir)) {
      if (!f.endsWith(".json")) continue;
      const id = f.slice(0, -5);
      seen.add(id);
      const d = this.dirty.get(id);
      if (d !== undefined) { out.push(fn(JSON.parse(d) as T)); continue; }
      const file = path.join(this.dir, f);
      let st: fs.Stats;
      try { st = fs.statSync(file); } catch { continue; }
      const hit = cache.get(id);
      if (hit && hit.mtime === st.mtimeMs && hit.size === st.size) { out.push(hit.value); continue; }
      try { const value = fn(JSON.parse(fs.readFileSync(file, "utf8")) as T); cache.set(id, { mtime: st.mtimeMs, size: st.size, value }); out.push(value); }
      catch { /* being replaced right now */ }
    }
    for (const [id, d] of this.dirty) if (!seen.has(id)) out.push(fn(JSON.parse(d) as T));
    for (const id of cache.keys()) if (!seen.has(id)) cache.delete(id);
    return out;
  }
  /** Save now (and drop any delayed write of the same record). */
  put(rec: T): T {
    this.cancel(rec.id);
    this.write(rec.id, JSON.stringify(rec));
    return rec;
  }
  /**
   * Save soon: many saves of one record within `delayMs` become one write. For records that change many times a second
   * (a running chat's events): writing a large file synchronously on every event stalls the whole server.
   */
  putSoon(rec: T): T {
    this.file(rec.id); // validates the id now, not in the timer
    this.dirty.set(rec.id, JSON.stringify(rec));
    if (!this.timers.has(rec.id)) this.timers.set(rec.id, setTimeout(() => this.flush(rec.id), this.delayMs));
    return rec;
  }
  /** Write delayed saves now (one record, or all of them). */
  flush(id?: string) {
    for (const k of id ? [id] : [...this.dirty.keys()]) {
      const d = this.dirty.get(k);
      this.cancel(k);
      if (d !== undefined) this.write(k, d);
    }
  }
  private cancel(id: string) {
    const t = this.timers.get(id);
    if (t) clearTimeout(t);
    this.timers.delete(id);
    this.dirty.delete(id);
  }
  private write(id: string, json: string) {
    const tmp = this.file(id) + "." + randomUUID().slice(0, 8) + ".tmp";
    fs.writeFileSync(tmp, json);
    fs.renameSync(tmp, this.file(id));
  }
  delete(id: string) { this.cancel(id); try { fs.unlinkSync(this.file(id)); } catch { /* already gone */ } }
}

/** Every store, so delayed writes are not lost when the process ends. */
const stores = new Set<JsonStore<any>>();
export function flushStores() { for (const s of stores) { try { s.flush(); } catch { /* keep flushing the others */ } } }
process.once("exit", flushStores);

export const newId = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
