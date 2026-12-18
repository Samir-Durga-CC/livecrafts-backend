// LC_BROWSER=server: one Chrome next to the backend, used by the backend's own tools and, through the signed relay,
// by a website box's agent (Playwright MCP). Real Chromium (Playwright's); skipped when none is installed.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";

if (!fs.existsSync(chromium.executablePath())) { console.log("SKIP server Chrome: no Playwright Chromium on this machine"); process.exit(0); }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lc-serverchrome-"));
process.env.LC_DATA_DIR = tmp;
process.env.LC_BROWSER = "server";
delete process.env.STEEL_API_URL; delete process.env.STEEL_API_KEY;
const { JsonStore } = await import("../src/store.js");
const { FileStore } = await import("../src/files.js");
const { JobRunner } = await import("../src/jobs.js");
const { createApp } = await import("../src/server.js");
const { signSandboxPass } = await import("../src/opencode/sandboxAuth.js");
const { watchSandboxBrowser } = await import("../src/opencode/cdpRelay.js");
const { serverChromeEndpoint, stopServerChrome, serverChromePid } = await import("../src/serverChrome.js");
const { screenshotPage, closeBrowser, interactiveOpen, interactiveClose } = await import("../src/browser.js");
const sites = new JsonStore<any>(path.join(tmp, "sites"));
const jobs = new JsonStore<any>(path.join(tmp, "jobs"));
jobs.put({ id: "job_sc", siteId: "site_sc", events: [], messages: [], status: "running" });
const app = createApp(new JobRunner(jobs, sites, () => { throw Error("Unexpected model call"); }), sites, new FileStore());
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as { port: number }).port;
let n = 0;
const ok = (s: string) => { n++; console.log("  ✓ " + s); };
try {
  // 1. The box's agent, through the relay.
  const events: any[] = [];
  const off = watchSandboxBrowser("job_sc", (m) => events.push(m));
  const agent = await chromium.connectOverCDP(base.replace("http:", "ws:") + "/sandbox/cdp", { headers: { "X-Livecrafts-Sandbox": signSandboxPass({ jobId: "job_sc", siteId: "site_sc" }) }, timeout: 30_000 });
  const ctx = await agent.newContext();
  const page = await ctx.newPage();
  await page.goto("data:text/html,<title>Box agent</title><h1>hello</h1>");
  assert.equal(await page.title(), "Box agent");
  for (let i = 0; i < 50 && !events.some((m) => m.type === "frame"); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(events.some((m) => m.type === "frame"), "the Browser pane gets frames");
  ok("a website box's agent drives the server's Chrome through the relay; the pane gets frames");

  // 2. The backend's own tools use the same Chrome.
  const ws1 = await serverChromeEndpoint();
  const shot = await screenshotPage(base, { url: base + "/health" });
  assert.ok(shot.screenshotId);
  assert.equal(await serverChromeEndpoint(), ws1, "one Chrome, not two");
  ok("the backend's screenshot tool uses the same Chrome");

  // 3. Chats do not see each other's cookies.
  await ctx.addCookies([{ name: "box", value: "1", url: base }]);
  const other = await agent.newContext();
  assert.equal((await other.cookies(base)).length, 0);
  await other.close();
  ok("each chat has its own cookies");
  await agent.close(); off();

  // 4. Chrome died: the next use starts a new one.
  await closeBrowser();
  stopServerChrome();
  await new Promise((r) => setTimeout(r, 500));
  const again = await screenshotPage(base, { url: base + "/health" });
  assert.ok(again.screenshotId);
  assert.notEqual(await serverChromeEndpoint(), ws1);
  ok("after Chrome stops, the next use starts it again");

  // 5. Chrome's main process is killed (as the out-of-memory killer does): its page processes go with it.
  const { execFileSync } = await import("node:child_process");
  const group = () => { try { return execFileSync("ps", ["-o", "pid=", "-g", String(pid)], { encoding: "utf8" }).trim().split(/\s+/).filter(Boolean); } catch { return []; } };
  const pid = serverChromePid()!;
  assert.ok(group().length > 1, "Chrome runs page processes in its own group");
  process.kill(pid, "SIGKILL");
  for (let i = 0; i < 30 && group().length; i++) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(group(), [], "no Chrome process is left behind");
  await closeBrowser();
  const third = await screenshotPage(base, { url: base + "/health" });
  assert.ok(third.screenshotId);
  ok("when Chrome is killed, none of its processes stay behind and the next use starts a new one");

  // 6. A Steel still saved in the settings is not used: the agent's own (interactive) browser is the server's Chrome too.
  const http = await import("node:http");
  let steelHits = 0;
  const steel = http.createServer((q, r) => { if (q.method === "POST") steelHits++; r.writeHead(500); r.end(); });
  await new Promise<void>((r) => steel.listen(0, "127.0.0.1", r));
  process.env.STEEL_API_URL = "http://127.0.0.1:" + (steel.address() as { port: number }).port;
  process.env.STEEL_API_KEY = "test";
  try {
    const snap: any = await interactiveOpen("sc-interactive", base + "/no-such-page", base);
    assert.ok(snap && !snap.error, "the page opened");
    assert.equal(steelHits, 0, "no Steel session was made");
    await interactiveClose("sc-interactive");
  } finally { delete process.env.STEEL_API_URL; delete process.env.STEEL_API_KEY; steel.close(); }
  ok("the agent's interactive browser uses the server's Chrome even with a Steel saved");
} finally {
  await closeBrowser().catch(() => {});
  stopServerChrome();
  app.close();
}
console.log(`ALL GOOD: ${n} server Chrome checks passed.`);
process.exit(0);
