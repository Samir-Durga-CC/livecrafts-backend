// Real Chromium behind a local Steel API fixture. The first create fails as on a gateway restart.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lc-cdp-"));
process.env.LC_DATA_DIR = tmp;
delete process.env.STEEL_API_KEY;
const { JsonStore } = await import("../src/store.js");
const { FileStore } = await import("../src/files.js");
const { JobRunner } = await import("../src/jobs.js");
const { createApp } = await import("../src/server.js");
const { signSandboxPass } = await import("../src/opencode/sandboxAuth.js");
const { signInManagedWordPress, watchSandboxBrowser } = await import("../src/opencode/cdpRelay.js");
const { ensureSteelSession } = await import("../src/steel.js");
const sites = new JsonStore<any>(path.join(tmp, "sites"));
const jobs = new JsonStore<any>(path.join(tmp, "jobs"));
const jobId = "job_cdp", siteId = "site_cdp";
jobs.put({ id: jobId, siteId, events: [], messages: [], status: "running" });
const app = createApp(new JobRunner(jobs, sites, () => { throw Error("Unexpected model call"); }), sites, new FileStore());
const profile = path.join(tmp, "profile");
const context = await chromium.launchPersistentContext(profile, { headless: true, args: ["--remote-debugging-port=0"] });
const [port, endpoint] = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split(/\r?\n/);
let creates = 0;
const steel = http.createServer((req, res) => {
  if (req.method === "GET") return res.end(JSON.stringify({ sessions: [] }));
  if (++creates === 1) { res.writeHead(502); return res.end("upstream restarting"); }
  res.end(JSON.stringify({ id: "fixture", websocketUrl: `ws://127.0.0.1:${port}${endpoint}` }));
});
const listen = async (server: http.Server) => {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return "http://127.0.0.1:" + (server.address() as { port: number }).port;
};
try {
  process.env.STEEL_API_URL = await listen(steel);
  const base = await listen(app);
  const events: any[] = [];
  const off = watchSandboxBrowser(jobId, m => events.push(m));
  const pass = signSandboxPass({ jobId, siteId });
  const browser = await chromium.connectOverCDP(base.replace("http:", "ws:") + "/sandbox/cdp", {
    headers: { "X-Livecrafts-Sandbox": pass }, timeout: 12000,
  });
  assert.equal(creates, 2);
  const page = await browser.newPage();
  events.length = 0;
  await page.goto("data:text/html,<title>Recovery</title><h1>Browser ready</h1>");
  assert.equal(await page.title(), "Recovery");
  for (let i = 0; i < 40 && !events.some(m => m.type === "frame"); ++i) await new Promise(r => setTimeout(r, 100));
  assert.ok(events.some(m => m.type === "frame"));
  assert.ok(events.some(m => m.type === "url" && m.url.includes("Recovery")));
  const wp = http.createServer((req, res) => {
    if (req.url === "/demo/wp-login.php?lc_login=single-use") {
      res.writeHead(302, { location: "/demo/wp-admin/post-new.php", "set-cookie": "wordpress_sec_" + "a".repeat(32) + "=session; Path=/demo/wp-admin/; HttpOnly" });
    }
    res.end(req.headers.cookie?.includes("=session") ? "Signed in" : "Login");
  });
  try {
    const url = (await listen(wp)) + "/demo";
    const site = { id: siteId, url, build: { sandboxId: "wprw:" + siteId } } as any;
    const login = url + "/wp-login.php";
    const issue = async (redirect: string) => {
      assert.equal(redirect, "/wp-admin/post-new.php");
      return { url: login + "?lc_login=single-use" };
    };
    await page.goto(login + "?redirect_to=" + encodeURIComponent(url + "/wp-admin/post-new.php"));
    assert.equal(await signInManagedWordPress(jobId, { ...site, build: undefined }, issue), null);
    assert.equal(await signInManagedWordPress(jobId, { ...site, url: url + "2" }, issue), null);
    assert.equal(await signInManagedWordPress(jobId, site, issue), url + "/wp-admin/post-new.php");
    await page.getByText("Signed in").waitFor({ timeout: 3000 });
    assert.ok(!events.some(e => e.url?.includes("single-use")));
    assert.equal((await context.cookies(url + "/wp-admin/")).length, 0);
    console.log("PASS managed WordPress sign-in in the agent context only");
  } finally { wp.close(); }
  await browser.close();
  off();
  const [a, b] = await Promise.all([ensureSteelSession("a"), ensureSteelSession("b")]);
  assert.ok(a && b && a.id === b.id);
  assert.equal(creates, 3);
  // The page-check path must recover even when the previous session URL is stale.
  const { getSteelSession, releaseSteelSession } = await import("../src/steel.js");
  const { screenshotPage, closeBrowser } = await import("../src/browser.js");
  process.env.LC_DISABLE_LOCAL_BROWSER = "1";
  const stale = getSteelSession("shared-browser")!;
  stale.wsUrl = base.replace("http:", "ws:") + "/stale";
  const shot = await screenshotPage(base, { url: base + "/" });
  assert.ok(shot.screenshotId);
  assert.equal(creates, 4);
  await closeBrowser();
  await releaseSteelSession("a");
  await releaseSteelSession("b");
  console.log("PASS page screenshot after rejected stale CDP endpoint");
  console.log("PASS Steel 502 recovery, signed CDP browser navigation, preview URL and frames, concurrent session startup");
} finally {
  await context.close();
  steel.close();
  app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
