/**
 * Websites that are not WordPress ("Add any website"): the address a person types, the uptime check, the routes, and
 * that such a website never reaches the WordPress list Automation works from. Editing one: test/web-edit.ts.
 * Run:  node --import tsx test/web-sites.ts
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";

process.env.LC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lc-web-"));
delete process.env.LC_API_TOKEN;
const { webAddress, checkWebSite } = await import("../src/webSites.js");
const { SpeedRuns } = await import("../src/pagespeed.js");
const { JsonStore } = await import("../src/store.js");
const { FileStore } = await import("../src/files.js");
const { JobRunner } = await import("../src/jobs.js");
const { createApp } = await import("../src/server.js");

let passed = 0;
const ok = (name: string) => { passed++; console.log("  ✓ " + name); };
const listen = (s: http.Server) => new Promise<string>((r) => s.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));

assert.equal(webAddress(" vuzone.ai "), "https://vuzone.ai");
assert.equal(webAddress("https://Example.com/shop/?a=1#top"), "https://example.com/shop");
for (const bad of ["", "ftp://example.com", "https://user:pw@example.com", "file:///etc/passwd"]) assert.throws(() => webAddress(bad), Error, bad);
ok("a typed address becomes https without query or hash; other protocols and logins are refused");

const site = http.createServer((q, r) => {
  if (q.url === "/moved") { r.writeHead(301, { Location: "/" }); return void r.end(); }
  if (q.url === "/loop") { r.writeHead(302, { Location: "/loop" }); return void r.end(); }
  r.writeHead(q.url === "/down" ? 503 : q.url === "/guarded" ? 403 : 200, { "Content-Type": "text/html" }).end("<h1>Hi</h1>");
});
const base = await listen(site);
const local = { skipHostCheck: true };
assert.equal((await checkWebSite(base, local)).ok, true);
assert.equal((await checkWebSite(base + "/moved", local)).ok, true);
assert.equal((await checkWebSite(base + "/guarded", local)).ok, true);
assert.match((await checkWebSite(base + "/down", local)).error!, /503/);
assert.match((await checkWebSite(base + "/loop", local)).error!, /too many/);
ok("online, redirected and bot-protected websites are up; a 503 and a redirect loop are not");
assert.match((await checkWebSite(base)).error!, /private/);
const hop = (async () => new Response(null, { status: 302, headers: { Location: "http://127.0.0.1/" } })) as unknown as typeof fetch;
assert.match((await checkWebSite("https://8.8.8.8", { fetchImpl: hop })).error!, /private/);
ok("private addresses are refused, also behind a redirect");

const sites = new JsonStore<any>(path.join(process.env.LC_DATA_DIR!, "sites"));
const runs = new SpeedRuns({ apiKey: () => "", local: async (_u, device) => ({ device, scores: { performance: 88 }, fixes: [] }) as any }, path.join(process.env.LC_DATA_DIR!, "speed"));
const app = createApp(new JobRunner(new JsonStore<any>(path.join(process.env.LC_DATA_DIR!, "jobs")), sites, () => { throw new Error("no model"); }), sites, new FileStore(), { speed: runs, web: local });
const api = await listen(app);
const req = async (method: string, p: string, body?: unknown) => {
  const r = await fetch(api + p, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() as any };
};
const added = await req("POST", "/web-sites", { url: base, name: "VuZone" });
assert.equal(added.status, 201);
assert.equal(added.body.kind, "web");
assert.equal((await req("POST", "/web-sites", { url: base + "/" })).status, 409);
assert.equal((await req("POST", "/web-sites", { url: base + "/down" })).status, 400);
assert.deepEqual((await req("GET", "/web-sites")).body.map((s: any) => s.name), ["VuZone"]);
ok("add by address; the same address twice and a website that is down are refused");
assert.deepEqual((await req("GET", "/sites")).body, []);
assert.equal(sites.list().length, 0);
const chat = await req("POST", "/jobs", { siteId: added.body.id, prompt: "change the title" });
assert.equal(chat.status < 300, true);
assert.equal(chat.body.siteId, added.body.id);
ok("it is not in the WordPress list that Automation uses, and a chat can be started on it");
assert.equal((await req("GET", `/sites/${added.body.id}/status`)).body.ok, true);
await new Promise((r) => setTimeout(r, 50));
const speed = await req("GET", `/sites/${added.body.id}/pagespeed`);
assert.deepEqual(speed.body.runs[0].scores.map((s: any) => [s.device, s.performance]), [["mobile", 88], ["desktop", 88]]);
ok("status answers and the first phone and desktop speed test ran by itself");
assert.equal((await req("DELETE", `/web-sites/${added.body.id}`)).status, 200);
assert.deepEqual((await req("GET", "/web-sites")).body, []);
assert.equal((await req("GET", `/sites/${added.body.id}/status`)).status, 404);
ok("removed again");
console.log(`\n${passed} checks passed`);
process.exit(0);
