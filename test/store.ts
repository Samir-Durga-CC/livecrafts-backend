/**
 * The JSON store's delayed writes (putSoon) and cached summaries (mapCached): a running chat's events are saved
 * together a moment later instead of one synchronous file write each, and the polled lists do not re-read chats
 * that did not change.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { JsonStore, flushStores } from "../src/store.js";

let passed = 0;
const ok = (n: string) => { passed++; console.log("  ✓ " + n); };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lc-store-"));
const store = new JsonStore<{ id: string; n: number; createdAt: string }>(dir, 60);
const onDisk = (id: string) => { try { return JSON.parse(fs.readFileSync(path.join(dir, id + ".json"), "utf8")); } catch { return undefined; } };

console.log("\n1) delayed writes");
{
  store.putSoon({ id: "a", n: 1, createdAt: "1" });
  for (let i = 2; i <= 50; i++) store.putSoon({ id: "a", n: i, createdAt: "1" });
  assert.equal(store.get("a")!.n, 50); assert.equal(onDisk("a"), undefined);
  assert.deepEqual(store.list().map((r) => r.n), [50]);
  ok("50 saves within the delay: get() and list() see the newest at once, nothing written yet");
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(onDisk("a").n, 50); ok("one write a moment later, with the newest version");
  store.putSoon({ id: "a", n: 51, createdAt: "1" });
  store.put({ id: "a", n: 52, createdAt: "1" });
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(onDisk("a").n, 52); ok("put() writes now and drops the delayed write (an older version never lands after it)");
  store.putSoon({ id: "b", n: 1, createdAt: "2" });
  flushStores();
  assert.equal(onDisk("b").n, 1); ok("flushStores() (on exit) writes what is still waiting");
  store.putSoon({ id: "c", n: 1, createdAt: "3" });
  store.delete("c");
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(onDisk("c"), undefined); ok("delete() cancels a waiting write");
}

console.log("\n2) cached summaries");
{
  let calls = 0;
  const sum = (r: { id: string; n: number }) => { calls++; return { id: r.id, n: r.n }; };
  assert.deepEqual(store.mapCached("s", sum).sort((x, y) => x.id.localeCompare(y.id)), [{ id: "a", n: 52 }, { id: "b", n: 1 }]);
  const first = calls;
  store.mapCached("s", sum); assert.equal(calls, first); ok("unchanged records are not read or summarised again");
  store.put({ id: "a", n: 53, createdAt: "1" });
  const again = store.mapCached("s", sum);
  assert.equal(again.find((r) => r.id === "a")!.n, 53); assert.equal(calls, first + 1); ok("a changed file is summarised again, only that one");
  store.putSoon({ id: "d", n: 9, createdAt: "4" });
  assert.equal(store.mapCached("s", sum).find((r) => r.id === "d")!.n, 9); ok("a record waiting to be written is in the list");
  store.delete("b"); store.flush();
  assert.equal(store.mapCached("s", sum).some((r) => r.id === "b"), false); ok("a deleted record leaves the list");
}

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\nALL GOOD: ${passed} store checks passed.\n`);
