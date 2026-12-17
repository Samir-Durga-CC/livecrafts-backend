/**
 * New websites in seconds: a warm pool of fresh boxes (opencode/sandboxPool.ts), boxes whose website is made only when
 * the agent asks (sandboxHost.ts deferStart), and the agent's website tools (wpbox/agentTools.ts). Fake Railway:
 *   node --import tsx test/website-pool.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

process.env.LC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lc-pool-"));
process.env.LC_SITE_BOX_IDLE_MS = "300";
const pool = await import("../src/opencode/sandboxPool.js");
const { openSiteBox, siteBox, enterSiteBox, keepSiteBoxAwake, siteBoxInfo } = await import("../src/opencode/sandboxHost.js");
const { siteNameFromPrompt, newSandboxWordPressSite, websiteSummary, sandboxWordPressFor, NO_WEBSITE_YET_NOTE } = await import("../src/wpbox/sandboxSite.js");
const { createWebsite, listWebsites, websiteControl, RESTART_WP } = await import("../src/wpbox/agentTools.js");
const { JsonStore } = await import("../src/store.js");
const { CLAUDE_CODE_DIR, wordpressTemplate } = await import("../src/wpbox/railwayRecipe.js");

let passed = 0;
const ok = (n: string) => { passed++; console.log("  ✓ " + n); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 3000) => { for (let t = 0; t < ms && !f(); t += 20) await sleep(20); return f(); };

function fakeProvider() {
  const made: string[] = [], destroyed: string[] = [], execs: string[] = [], creates: any[] = [];
  const running = new Set<string>();
  let n = 0;
  const box = (id: string) => ({ id, status: "RUNNING" as const, domains: [{ port: 4096, url: `https://oc-${id}.test` }, { port: 8080, url: `https://wp-${id}.test` }] });
  const p: any = {
    name: "fake", ensureTemplate: async () => "t",
    create: async (o: any) => { const id = `sb${++n}`; made.push(id); creates.push(o); running.add(id); return box(id); },
    get: async (id: string) => (running.has(id) ? box(id) : null),
    waitRunning: async (id: string) => box(id),
    exec: async (_id: string, command: string) => { execs.push(command); return { exitCode: 0, stdout: command.includes("wp core version") && command.includes("theme list") ? "wp=7.1.4\nphp=8.3.6\ntheme=twentytwentyfive\nplugins=livecrafts advanced-custom-fields elementor\n" : "warm", stderr: "", timedOut: false, truncated: false }; },
    heartbeat: async () => {}, destroy: async (id: string) => { destroyed.push(id); running.delete(id); },
    listActive: async () => [], saveDisk: async () => {}, deleteDisk: async () => {},
  };
  return { p, made, destroyed, execs, creates, running };
}
const T1 = { name: "img", instructions: ["a"] }, T2 = { name: "img", instructions: ["a", "b"] };

console.log("\n1) the image has Claude Code baked in");
{
  const t = wordpressTemplate({ version: "1.5.1", downloadUrl: "https://x.test/lc.zip" });
  assert.ok(t.instructions.some((s) => s.includes(`${CLAUDE_CODE_DIR}`) && s.includes("@anthropic-ai/claude-code") && s.includes("claude --version")));
  ok("the WordPress image installs Claude Code at /opt/cc (a build step that fails if it does not run)");
}

console.log("\n2) the pool keeps one fresh, warmed-up box ready");
const f = fakeProvider();
let size = 1, image = T1;
pool.startSandboxPool({ dataDir: process.env.LC_DATA_DIR!, provider: () => f.p, template: async () => image, prepare: async () => {}, size: () => size, ports: { publicPort: 4096, extraPublicPorts: [8080] }, tickMs: 40 });
assert.ok(await until(() => fs.existsSync(path.join(process.env.LC_DATA_DIR!, "sandbox-pool/ready/sb1.json"))));
assert.equal(f.made.length, 1); ok("size 1: one box is made");
assert.ok(f.execs.some((c) => c.includes("find /site") && c.includes("claude --version"))); ok("it is warmed up: files read once, WP-CLI and Claude Code started once");
assert.deepEqual(f.creates[0].extraPublicPorts, [8080]); ok("with the website's public port");
await sleep(200);
assert.equal(f.made.length, 1); ok("no more than the size");

console.log("\n3) a new website takes the pool's box, and its WordPress waits for the agent");
const sites = new JsonStore<any>(path.join(process.env.LC_DATA_DIR!, "sites.json"));
const site = newSandboxWordPressSite(sites, siteNameFromPrompt("Make a one-page website for a coffee shop, then open it"), { pending: true });
assert.equal(site.name, "Coffee shop"); assert.equal(site.build?.pending, true); ok("the chat's site is reserved, named after the ask, not made yet");
const starts: string[] = [];
const wp = sandboxWordPressFor(site, sites)!;
wp.template = async () => image as any;
wp.start = async (c: any) => { starts.push(c.sandbox.id); c.onLocalReady?.(`https://wp-${c.sandbox.id}.test`); const s = sites.get(site.id); const { pending: _, ...build } = s.build; sites.put({ ...s, build }); return {}; };
const box = await openSiteBox({ provider: f.p, wordpress: wp as any });
assert.equal(box.sandboxId, "sb1"); assert.equal(f.made.length >= 1, true); ok("the box is the pool's warm one (no new machine to wait for)");
assert.equal(starts.length, 0); assert.equal(typeof box.startWp, "function"); ok("WordPress is NOT started: the agent decides");
assert.ok(await until(() => f.made.length === 2)); ok("the pool makes a fresh box to replace it");
assert.equal(sites.get(site.id).build.live, "sb1"); ok("the site remembers its box");

console.log("\n4) the agent's website tools");
const rec: string[] = [];
const deps = { siteId: site.id, sites, record: { start: (t: string) => rec.push(`start:${t}`), end: (t: string, _i: unknown, _v: unknown, okk: boolean) => rec.push(`end:${t}:${okk}`) } };
let l = listWebsites(deps);
assert.equal((l.thisChat as any).made, false); ok("list_websites: no website yet");
const made = await createWebsite(deps, { name: "Bean There" }) as any;
assert.equal(made.ok, true); assert.equal(starts.length, 1); ok("create_website starts WordPress in the chat's box");
assert.equal(sites.get(site.id).name, "Bean There"); assert.equal(sites.get(site.id).build.pending, undefined); ok("named as the agent said, and no longer reserved");
assert.equal(made.wordpress, "7.1.4"); assert.equal(made.php, "8.3.6"); assert.deepEqual(made.plugins, ["livecrafts", "advanced-custom-fields", "elementor"]); assert.match(made.adminUrl, /\/wp-admin\/$/);
ok("it returns a summary: address, wp-admin, versions, theme, plugins");
assert.ok(!JSON.stringify(made).match(/password/i)); ok("no password in what the agent gets");
const again = await createWebsite(deps, { name: "Other" }) as any;
assert.equal(again.already, true); assert.equal(starts.length, 1); assert.equal(sites.get(site.id).name, "Bean There"); ok("a second call returns the same website (one per chat)");
l = listWebsites(deps);
assert.equal((l.thisChat as any).made, true); assert.equal((l.thisChat as any).name, "Bean There"); ok("list_websites: this chat's website");
const conn = new JsonStore<any>(path.join(process.env.LC_DATA_DIR!, "sites2.json"));
conn.put({ id: "site_c", name: "Real", url: "https://real.test", build: undefined });
const refused = await createWebsite({ ...deps, siteId: "site_c", sites: conn }, { name: "x" }) as any;
assert.equal(refused.ok, false); ok("a chat on a connected site gets no new website");
assert.ok(NO_WEBSITE_YET_NOTE.includes("livecraft_create_website") && NO_WEBSITE_YET_NOTE.includes("only a question")); ok("the agent is told to decide, and to make nothing for a question");

console.log("\n5) a box never goes back to the pool");
box.stop("test");
await sleep(50);
assert.ok(f.destroyed.includes("sb1") || (await siteBox(site.id)) === null); ok("the used box is saved or destroyed, never offered again");
assert.ok(!fs.readdirSync(path.join(process.env.LC_DATA_DIR!, "sandbox-pool/ready")).includes("sb1.json")); ok("it is not in the pool");

console.log("\n6) a chat that never makes a website leaves nothing behind");
{
  const s2 = newSandboxWordPressSite(sites, "Question", { pending: true });
  const w2 = sandboxWordPressFor(s2, sites)!;
  w2.template = async () => image as any;
  const b2 = await openSiteBox({ provider: f.p, wordpress: w2 as any });
  const savedBefore = sites.get(s2.id).build.disk;
  await b2.stop("idle");
  assert.ok(f.destroyed.includes(b2.sandboxId)); assert.equal(sites.get(s2.id).build.disk, savedBefore); ok("its box is destroyed, no disk saved");
}

console.log("\n7) new image or smaller size: waiting boxes are retired");
await until(() => fs.readdirSync(path.join(process.env.LC_DATA_DIR!, "sandbox-pool/ready")).length === 1);
const before = fs.readdirSync(path.join(process.env.LC_DATA_DIR!, "sandbox-pool/ready"))[0].replace(".json", "");
image = T2;
assert.ok(await until(() => f.destroyed.includes(before))); ok("a box of the old image is destroyed");
assert.ok(await until(() => fs.readdirSync(path.join(process.env.LC_DATA_DIR!, "sandbox-pool/ready")).length === 1)); ok("and replaced by one of the new image");
size = 0;
assert.ok(await until(() => fs.readdirSync(path.join(process.env.LC_DATA_DIR!, "sandbox-pool/ready")).length === 0)); ok("size 0: the pool empties (no Railway cost)");

console.log("\n8) two server processes cannot take the same box");
{
  size = 1;
  await until(() => fs.readdirSync(path.join(process.env.LC_DATA_DIR!, "sandbox-pool/ready")).length === 1);
  const [a, b] = await Promise.all([pool.takePooledBox(f.p, T2), pool.takePooledBox(f.p, T2)]);
  assert.ok(!!a !== !!b); ok("one gets it, the other makes its own");
  const wrongImage = await pool.takePooledBox(f.p, T1);
  assert.equal(wrongImage, null); ok("a box of another image is never handed out");
}

console.log("\n9) summary and names");
{
  const s = await websiteSummary(async () => ({ exitCode: 0, stdout: "wp=7.1.4\nphp=8.3.6\ntheme=x\nplugins=\n", stderr: "", timedOut: false, truncated: false }), { id: "s", name: "N", url: "https://r.test/s/" } as any);
  assert.equal(s.url, "https://r.test/s"); assert.equal(s.plugins, undefined); ok("summary copes with no plugins and a trailing slash");
  assert.equal(siteNameFromPrompt("what is SEO?"), "What is SEO"); ok("a question gets a plain name (it is only shown if a website is made)");
}

console.log("\n10) a woken website: the agent starts while WordPress comes up; the agent controls the machine");
{
  pool.stopSandboxPool();
  const s3 = newSandboxWordPressSite(sites, "Woken");
  const w3 = sandboxWordPressFor(s3, sites)!;
  w3.template = async () => image as any;
  let finish!: () => void;
  w3.start = (c: any) => new Promise((r) => { finish = () => { c.onLocalReady?.(`https://wp-${c.sandbox.id}.test`); r({}); }; });
  const t = await Promise.race([enterSiteBox({ provider: f.p, wordpress: w3 as any, wpInBackground: true }), sleep(500).then(() => null)]);
  assert.ok(t, "enterSiteBox waited for WordPress"); ok("with wpInBackground the chat's box is handed over before WordPress is up (agent and WordPress start side by side)");
  assert.equal(siteBoxInfo(s3.id).state, "starting");
  let waited = false; void t!.box.wp.then(() => { waited = true; });
  finish(); await sleep(20);
  assert.ok(waited); assert.equal(siteBoxInfo(s3.id).state, "running"); ok("box.wp resolves once WordPress answers; the state reads running");
  const ex: string[] = [];
  const realExec = f.p.exec; f.p.exec = async (id: string, c: string) => { ex.push(c); return c === RESTART_WP ? { exitCode: 0, stdout: "UP\n", stderr: "", timedOut: false, truncated: false } : realExec(id, c); };
  const d3 = { siteId: s3.id, sites, record: deps.record };
  const st = await websiteControl(d3, { action: "status" }) as any;
  assert.equal(st.ok, true); assert.equal(st.state, "running"); assert.equal(st.chats, 1); ok("website status: running, one chat in it");
  const rs = await websiteControl(d3, { action: "restart" }) as any;
  assert.equal(rs.restarted, true); assert.ok(ex.includes(RESTART_WP)); ok("website restart: restarts WordPress's PHP server in the box");
  const box3 = t!.box;
  box3.lastUsed = 0;
  assert.equal(keepSiteBoxAwake(s3.id), true); assert.ok(Date.now() - box3.lastUsed < 1000); ok("the open Livecrafts tab keeps the box awake (lastUsed now)");
  const sp = await websiteControl(d3, { action: "stop" }) as any;
  assert.equal(sp.ok, true); assert.equal(box3.closing, false); ok("website stop: not while the agent is still running in it");
  t!.close(); await sleep(50);
  assert.equal(box3.closing, true); assert.equal(siteBoxInfo(s3.id).state, "off"); ok("...it stops (saved) once the reply ends");
  const off = await websiteControl(d3, { action: "restart" }) as any;
  assert.equal(off.ok, false); ok("restart on a stopped machine says to start it");
  let woke = 0;
  const on = await websiteControl({ ...d3, wake: () => { woke++; return { ok: true }; } }, { action: "start" }) as any;
  assert.equal(woke, 1); assert.equal(on.ok, true); ok("website start wakes it from its save");
  const pend = newSandboxWordPressSite(sites, "Not yet", { pending: true });
  assert.equal(((await websiteControl({ ...d3, siteId: pend.id }, { action: "status" })) as any).ok, false); ok("no website yet: says create_website first");
  f.p.exec = realExec;
}

pool.stopSandboxPool();
console.log(`\nALL GOOD: ${passed} website-pool checks passed.`);
process.exit(0);
