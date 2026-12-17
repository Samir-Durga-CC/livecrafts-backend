/**
 * A self-hosted Steel runs ONE browser: a second "create session" ends the first, and every page open on it fails
 * ("Target page, context or browser has been closed"). Everyone must join the live session instead. Steel's cloud
 * runs many: each key keeps its own. Fake Steel over a stubbed fetch; nothing leaves this process.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
process.env.LC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lc-steel-"));

let failed = 0;
const ok = (c: unknown, w: string) => { console.log(`  ${c ? "ok " : "FAIL"} ${w}`); if (!c) failed++; };

type Call = { method: string; url: string; body?: any };
let calls: Call[] = [];
let live: any[] = [];
let n = 0;
globalThis.fetch = (async (url: string, init: any = {}) => {
  const method = init.method ?? "GET";
  const body = init.body ? JSON.parse(init.body) : undefined;
  calls.push({ method, url, body });
  const json = (j: unknown, status = 200) => new Response(JSON.stringify(j), { status, headers: { "Content-Type": "application/json" } });
  if (method === "GET" && url.endsWith("/v1/sessions")) return json({ sessions: live });
  if (method === "POST" && url.endsWith("/v1/sessions")) {
    const s = { id: `s${++n}`, status: "live", websocketUrl: "ws://0.0.0.0:3000/", timeout: body.timeout };
    if (!/steel\.dev/.test(url)) live = [s]; else live.push(s); // self-hosted: the new one replaces the old
    return json(s);
  }
  if (method === "POST" && url.endsWith("/release")) { const id = url.split("/").at(-2); live = live.filter((x) => x.id !== id); return json({}); }
  return json({}, 404);
}) as any;

const steel = await import("../src/steel.js");

/* self-hosted (our Railway Steel) */
process.env.STEEL_API_URL = "https://steel-production.example.up.railway.app";
process.env.STEEL_API_KEY = "k";
{
  const original = globalThis.fetch;
  let probes = 0;
  globalThis.fetch = async (url, opts) => {
    probes++;
    if (String(url).endsWith("/v1/health")) throw new DOMException("Timeout", "TimeoutError");
    return original(url, opts);
  };
  ok((await steel.steelHealth()).connected && probes === 2, "a timed out health check falls back to a read-only session list");
  globalThis.fetch = async () => { probes++; return new Response("", { status: 401 }); };
  ok(!(await steel.steelHealth()).connected && probes === 3, "authentication failures are not retried");
  globalThis.fetch = original;
  ok(steel.isSingleSessionSteel(process.env.STEEL_API_URL) && !steel.isSingleSessionSteel("https://api.steel.dev"), "railway Steel is one-browser, Steel cloud is not");
  const a = await steel.ensureSteelSession("shared-browser", { timeoutMs: 6 * 3_600_000 });
  const b = await steel.ensureSteelSession("job_chat_1", { width: 390, height: 844 });
  ok(a && b && a.id === b.id, "a chat joins the live session instead of starting a second browser");
  ok(calls.filter((c) => c.method === "POST" && c.url.endsWith("/v1/sessions")).length === 1, "only one session was ever created");
  ok(new URL(a!.wsUrl).origin === "wss://steel-production.example.up.railway.app", "the 0.0.0.0 address is swapped for the Steel host");
  await steel.releaseSteelSession("job_chat_1");
  ok(live.length === 1 && live[0].id === a!.id, "a chat that ends does not close the browser others use");
  // the other server process made it: this one joins it
  calls = [];
  const other = await steel.ensureSteelSession("shared-browser-2");
  ok(other?.id === a!.id && !calls.some((c) => c.method === "POST"), "a second server process joins the same session");
  // nothing live: a new one with the long timeout, even when the caller asked for the default
  live = []; calls = [];
  const fresh = await steel.ensureSteelSession("job_chat_2");
  const made = calls.find((c) => c.method === "POST" && c.url.endsWith("/v1/sessions"));
  ok(fresh && made && made.body.timeout >= steel.SINGLE_SESSION_TIMEOUT_MS, "a new session gets a long timeout (the 5-minute default closed the browser mid-run)");
  await steel.releaseSteelSession("job_chat_2", undefined, true);
  ok(live.length === 0, "a settings change (force) does end it");
}

/* Steel's cloud: one session per key, released when done */
process.env.STEEL_API_URL = "https://api.steel.dev";
live = []; calls = [];
{
  const a = await steel.ensureSteelSession("cloud-a");
  const b = await steel.ensureSteelSession("cloud-b");
  ok(a && b && a.id !== b.id && live.length === 2, "cloud: each key keeps its own session");
  await steel.releaseSteelSession("cloud-a");
  ok(live.length === 1 && live[0].id === b!.id, "cloud: releasing one leaves the other");
}

/* Railway with no service behind the address */
process.env.STEEL_API_URL = "https://steel-gone.up.railway.app";
globalThis.fetch = (async () => new Response(JSON.stringify({ status: "error", code: 404, message: "Application not found" }), { status: 404 })) as any;
{
  const e = await steel.ensureSteelSession("x").then(() => null, (err) => (err as Error).message);
  ok(!!e && /Steel is not running at steel-gone\.up\.railway\.app/.test(e) && /Settings › Browser/.test(e), "Railway 'Application not found': says Steel is not running there and where to fix it");
}

/* page slots: a self-hosted Steel gets 2 pages at a time, the third waits for one to close */
{
  const browser = await import("../src/browser.js");
  process.env.STEEL_API_URL = "https://steel-x.up.railway.app";
  ok(browser.pageSlots() === 2, "self-hosted Steel: 2 pages at a time");
  process.env.LC_BROWSER_MAX_PAGES = "2";
  const a1 = await browser.takePageSlot(), a2 = await browser.takePageSlot();
  let third = false;
  const p3 = browser.takePageSlot().then((f) => { third = true; return f; });
  await new Promise((r) => setTimeout(r, 30));
  const waited = !third;
  a1(); a1(); // freeing twice frees once
  const f3 = await p3;
  let fourth = false;
  const p4 = browser.takePageSlot().then((f) => { fourth = true; return f; });
  await new Promise((r) => setTimeout(r, 30));
  ok(waited && third && !fourth, "the third page waits until one closes; a slot freed twice counts once");
  a2(); (await p4)(); f3();
  delete process.env.LC_BROWSER_MAX_PAGES;
}

console.log(failed ? `\n${failed} FAILED` : "\nall steel-session checks passed"); process.exit(failed ? 1 : 0);
