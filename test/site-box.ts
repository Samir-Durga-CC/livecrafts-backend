/**
 * A website built in a sandbox keeps ONE sandbox while it is used, and one fixed address for good (opencode/sandboxHost.ts
 * siteBox, wpbox/siteRouter.ts, router/server.mjs). With a fake sandbox host, no Railway:
 *   node --import tsx test/site-box.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";

process.env.LC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lc-sitebox-"));
process.env.LC_SITE_BOX_IDLE_MS = "400";
const { openSiteBox, siteBoxRoute, sandboxOpenCodeHost, siteBox } = await import("../src/opencode/sandboxHost.js");
const { handleSiteRouterLookup, SITE_ROUTER_PREFIX } = await import("../src/wpbox/siteRouter.js");
const { fixedSiteUrl, newSandboxWordPressSite } = await import("../src/wpbox/sandboxSite.js");
const { secrets } = await import("../src/secrets.js");
const { JsonStore } = await import("../src/store.js");

let passed = 0;
const ok = (n: string) => { passed++; console.log("  ✓ " + n); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A fake sandbox host: counts what is made, saved and destroyed. */
function fakeProvider() {
  const made: string[] = [], destroyed: string[] = [], saved: string[] = [], execs: string[] = [];
  const running = new Set<string>();
  let n = 0;
  const box = (id: string) => ({ id, status: "RUNNING" as const, domains: [{ port: 4096, url: `https://oc-${id}.test` }, { port: 8080, url: `https://wp-${id}.test` }] });
  const p: any = {
    name: "fake",
    ensureTemplate: async () => "t",
    create: async () => { const id = `sb${++n}`; made.push(id); running.add(id); return box(id); },
    get: async (id: string) => (running.has(id) ? box(id) : null),
    waitRunning: async (id: string) => box(id),
    exec: async (_id: string, command: string) => { execs.push(command); return { exitCode: 0, stdout: "started", stderr: "", timedOut: false, truncated: false }; },
    heartbeat: async () => {},
    destroy: async (id: string) => { destroyed.push(id); running.delete(id); },
    listActive: async () => [],
    saveDisk: async (_id: string, name: string) => { saved.push(name); },
    deleteDisk: async () => {},
  };
  return { p, made, destroyed, saved, execs, running };
}

/** The site's WordPress option, as sandboxWordPressFor builds it, with a fake start. */
function wordpress(key: string, store: Record<string, any>, starts: string[]) {
  return {
    template: async () => ({ name: "t", instructions: ["x"] }), port: 8080,
    start: async (c: any) => { starts.push(c.sandbox.id); c.onLocalReady?.(`https://wp-${c.sandbox.id}.test`); return {}; },
    keep: {
      key, disk: () => store.disk, saved: (name: string) => { store.disk = name; },
      live: () => store.live, setLive: (id: string | undefined) => { store.live = id; },
    },
  };
}

// OpenCode answers at once (startOpenCodeIn polls <ocBase>/config)
const realFetch = globalThis.fetch;
globalThis.fetch = (async (u: any, i?: any) => String(u).includes("/config") && String(u).startsWith("https://oc-") ? new Response("{}", { status: 200 }) : realFetch(u, i)) as typeof fetch;

console.log("\n1) one sandbox per site, shared by its chats and kept between them");
{
  const f = fakeProvider(); const store: Record<string, any> = {}; const starts: string[] = [];
  const wp = wordpress("site_a", store, starts);
  assert.deepEqual(siteBoxRoute("site_a"), { state: "off" }); ok("before anything: off");
  const host = sandboxOpenCodeHost({ provider: f.p, wordpress: wp });
  const h1 = await host({} as any, "/work");
  assert.equal(f.made.length, 1); assert.equal(starts.length, 1); assert.equal(store.live, "sb1"); ok("the first chat starts the site's sandbox and remembers it on the site");
  assert.deepEqual(siteBoxRoute("site_a"), { state: "ready", url: "https://wp-sb1.test" }); ok("the router is told where the site answers");
  h1.close();
  await sleep(100);
  assert.equal(f.destroyed.length, 0); ok("the reply ending does NOT stop the sandbox (the preview keeps working)");
  const h2 = await host({} as any, "/work");
  assert.equal(f.made.length, 1); assert.equal(starts.length, 1); ok("the next message works in the same sandbox: no new machine, no new address");
  assert.ok(f.execs.some((c) => c.includes("[o]pencode serve")), "the earlier chat's OpenCode is stopped first");
  h2.close();

  console.log("\n2) idle: saved, then stopped; a visit wakes it at the same address");
  for (let i = 0; i < 40 && f.destroyed.length === 0; i++) await sleep(50);
  assert.equal(f.destroyed.length, 1); assert.equal(f.saved.length, 1); assert.equal(store.disk, f.saved[0]); assert.equal(store.live, undefined);
  ok("no chat and no visit for the idle time: the disk is saved, the sandbox stops");
  assert.deepEqual(siteBoxRoute("site_a"), { state: "off" }); ok("the router then hears: off");
  const woke = openSiteBox({ provider: f.p, wordpress: wp });
  assert.deepEqual(siteBoxRoute("site_a").state, "starting"); ok("a visit starts it: starting");
  const b = await woke;
  assert.equal(f.made.length, 2); assert.equal(b.siteUrl, "https://wp-sb2.test"); ok("it boots from the saved disk and answers again");
  // visits keep it awake
  for (let i = 0; i < 8; i++) { await sleep(100); siteBoxRoute("site_a"); }
  assert.equal(f.destroyed.length, 1); ok("visits through the router keep it awake past the idle time");
  await b.stop("test");
}

console.log("\n3) the backend restarted: the running sandbox is picked up, not replaced");
{
  const f = fakeProvider(); const store: Record<string, any> = {}; const starts: string[] = [];
  f.running.add("sb-old"); store.live = "sb-old";
  const b = await openSiteBox({ provider: f.p, wordpress: wordpress("site_b", store, starts) });
  assert.equal(f.made.length, 0); assert.equal(b.sandboxId, "sb-old"); assert.equal(starts.length, 0); assert.equal(b.siteUrl, "https://wp-sb-old.test");
  ok("the sandbox the site record names is still running: used as it is, WordPress not started again");
  await b.stop("test");
  store.live = "sb-gone";
  const c = await openSiteBox({ provider: f.p, wordpress: wordpress("site_b", store, starts) });
  assert.equal(f.made.length, 1); ok("a sandbox that is gone: a new one from the saved disk");
  await c.stop("test");
}

console.log("\n4) two chats at once on one site: the second waits its turn");
{
  const f = fakeProvider(); const store: Record<string, any> = {}; const starts: string[] = [];
  const host = sandboxOpenCodeHost({ provider: f.p, wordpress: wordpress("site_c", store, starts) });
  const a = await host({} as any, "/work");
  let bDone = false;
  const bP = host({} as any, "/work").then((h) => { bDone = true; return h; });
  await sleep(80);
  assert.equal(bDone, false); ok("while the first chat works, the second does not take over the sandbox");
  a.close();
  const bH = await bP;
  assert.equal(f.made.length, 1); ok("then it starts, in the same sandbox");
  bH.close();
  await (await siteBox("site_c"))?.stop("test");
}

console.log("\n5) the router's lookup: secret, unknown sites, wake");
{
  const sites = new JsonStore<any>(path.join(process.env.LC_DATA_DIR!, "sites"));
  secrets.setShellSandboxSettings({ siteRouterUrl: "https://lc-sites.up.railway.app/", siteRouterSecret: "s3cret" });
  const made = newSandboxWordPressSite(sites, "Test Crumbs");
  assert.equal(made.url, `https://lc-sites.up.railway.app/${made.id}`); assert.equal(fixedSiteUrl(made.id), made.url);
  ok("a new website gets its fixed address at once");
  const server = http.createServer((req, res) => void handleSiteRouterLookup(req, res, new URL(req.url!, "http://x"), sites));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as any).port}${SITE_ROUTER_PREFIX}`;
  const get = (id: string, secret?: string) => realFetch(base + id, { headers: secret ? { "x-site-router-secret": secret } : {} }).then(async (r) => ({ status: r.status, body: await r.json() as any }));
  assert.equal((await get(made.id)).status, 401); assert.equal((await get(made.id, "nope")).status, 401); ok("without the secret: refused");
  assert.equal((await get("site_nope", "s3cret")).status, 404); ok("an unknown site: 404");
  const reserved = newSandboxWordPressSite(sites, "Not made", { pending: true });
  const pr = await get(reserved.id, "s3cret");
  assert.equal(pr.status, 404); assert.match(pr.body.error, /not made yet/); ok("a reserved website with no box: not made yet (nothing is woken)");
  const r = await get(made.id, "s3cret");
  assert.equal(r.status, 503); assert.match(r.body.error, /not set up/); ok("sandboxes not set up on this server: says so");
  server.close();
  secrets.setShellSandboxSettings({ siteRouterUrl: "", siteRouterSecret: "" });
  assert.equal(fixedSiteUrl("x"), undefined); ok("no router set up: no fixed address (the sandbox's own address, as before)");
}

globalThis.fetch = realFetch;
console.log(`\nALL GOOD: ${passed} site-box checks passed.`);
process.exit(0);
