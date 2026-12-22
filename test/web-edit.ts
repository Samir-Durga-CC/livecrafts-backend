/**
 * Editing an HTML website from the chat (webBridge.ts): drafts, preview, undo, deploy with checks and automatic
 * restore, releases, and the whole way through a chat with its approval.
 * Run:  node --import tsx test/web-edit.ts
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";

process.env.LC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lc-webedit-"));
delete process.env.LC_API_TOKEN;
const { bridgeFor, WebBridge, webPath, configureWebBridge } = await import("../src/webBridge.js");
const { asSite, webSiteStore } = await import("../src/webSites.js");
const { rewrite } = await import("../src/webPreview.js");
const { HostingerClient } = await import("../src/hostinger.js") as any;
const { SpeedRuns } = await import("../src/pagespeed.js");
const { JsonStore } = await import("../src/store.js");
const { FileStore } = await import("../src/files.js");
const { JobRunner } = await import("../src/jobs.js");
const { buildAgent } = await import("../src/agent.js");
const { createApp } = await import("../src/server.js");
const { mockModel, call, say } = await import("./mockModel.js");

let passed = 0;
const ok = (name: string) => { passed++; console.log("  ✓ " + name); };
const listen = (s: http.Server) => new Promise<string>((r) => s.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));

// The "server": one folder in memory, served to visitors and written through a fake hosting account.
const HOME = `<!DOCTYPE html>\r\n<html><head><title>VuZone</title><link rel="stylesheet" href="css/site.css?v=1"></head>\r\n<body><h1>See it first</h1><p>Old text</p><p>Old text</p><a href="privacy">Privacy</a><img src="/assets/logo.png"></body></html>\r\n`;
const disk = new Map<string, Buffer>(Object.entries({ "index.html": HOME, "privacy.html": "<html><body><h1>Privacy</h1></body></html>\n", "css/site.css": "h1{color:red}\n", ".htaccess": "secret", "assets/logo.png": "PNG" }).map(([k, v]) => [k, Buffer.from(v)]));
const web = http.createServer((q, r) => {
  const p = decodeURIComponent(new URL(q.url!, "http://x").pathname).slice(1);
  const hit = [p || "index.html", p + ".html"].find((x) => disk.has(x));
  if (!hit) return void r.writeHead(404, { "Content-Type": "text/html" }).end("<html><body>Not found</body></html>");
  r.writeHead(200, { "Content-Type": /\.html$/.test(hit) ? "text/html" : /\.css$/.test(hit) ? "text/css" : "image/png" }).end(disk.get(hit));
});
const base = await listen(web);
let failUpload = "", corrupt = "";
const uploads: string[] = [];
const remote = {
  list: async (dir: string) => {
    const pre = dir ? dir + "/" : "", rows = new Map<string, any>();
    for (const [k, v] of disk) if (k.startsWith(pre)) { const [n, more] = k.slice(pre.length).split("/"); rows.set(n, { name: n, path: pre + n, type: more === undefined ? "file" : "directory", bytes: more === undefined ? v.length : null }); }
    return [...rows.values()];
  },
  readText: async (rel: string) => { const f = disk.get(rel); if (!f) throw new Error("File not found"); return f.toString("utf8"); },
  upload: async (rel: string, content: string | Buffer) => {
    if (rel === failUpload) throw new Error("HTTP 500");
    uploads.push(rel);
    disk.set(rel, rel === corrupt ? Buffer.from("cut") : Buffer.from(content as any));
  },
} as any;
let connected = true;
const opts = { skipHostCheck: true, remoteFor: () => (connected ? remote : null) };
configureWebBridge(opts);
const row = webSiteStore().put({ id: "web_test1", name: "VuZone", url: base, createdAt: new Date().toISOString() });
const site = asSite(row);
const b = new WebBridge(site);
const live = () => disk.get("index.html")!.toString();
const edit = (find: string, replace: string, p = "index.html") => b.editFile(p, find, replace, { summary: `${find} -> ${replace}`, ref: "t" });

assert.ok(bridgeFor(site) instanceof WebBridge);
for (const bad of ["../x.html", ".htaccess", "a/.env", "index.php", "C:/x.html", "https://x/y.html", "assets/logo.png", ""]) assert.throws(() => webPath(bad, true), undefined as any, bad);
assert.equal(webPath("/css/site.css?v=1", true), "css/site.css");
await assert.rejects(() => b.request(), /not WordPress/);
ok("paths stay inside the website: no .., hidden files, PHP or other addresses; WordPress calls say so");

const e1: any = await edit("See it first", "See it live");
assert.equal(e1.change.status, "draft");
assert.equal(live(), HOME);
assert.equal(await b.readFile("index.html"), HOME.replace("See it first", "See it live"));
await assert.rejects(() => edit("Old text", "x"), /2 times/);
await assert.rejects(() => edit("Not there", "x"), /not in index\.html/);
ok("an edit is a draft, exact to the byte (CRLF kept); visitors keep the old page; an unclear snippet is refused");

const e2: any = await edit("<p>Old text</p><a", "<p></p><a");
await b.revert(e1.change.id);
assert.equal(await b.readFile("index.html"), HOME.replace("<p>Old text</p><a", "<p></p><a"));
await b.revert(e2.change.id);
assert.equal((await b.status()).drafts.count, 0);
assert.equal(await b.readFile("index.html"), HOME);
const o1: any = await edit("See it first", "See it live"), o2: any = await edit("it live</h1>", "it now</h1>");
await assert.rejects(() => b.revert(o1.change.id), /later change/);
await b.revert(o2.change.id); await b.revert(o1.change.id);
assert.equal((await b.status()).drafts.count, 0);
ok("drafts can be undone in any order; an overlap asks for the later one first; nothing left = no draft");

// ---- deploy
const d1: any = await edit("See it first", "See it live");
await b.createFile("about.html", "<html><body><h1>About</h1></body></html>", { summary: "About page" });
await assert.rejects(() => b.createFile("privacy.html", "x", { summary: "" }), /already exists/);
disk.set("index.html", Buffer.from(HOME.replace("Privacy</a>", "Your privacy</a>")));
assert.deepEqual((await b.deployCheck()).conflicts, [{ object: "index.html" }]);
await assert.rejects(() => b.publish({ by: "Ann" }), /Somebody changed index\.html/);
assert.equal(uploads.length, 0);
disk.set("index.html", Buffer.from(HOME));
connected = false;
await assert.rejects(() => b.publish({ by: "Ann" }), /hosting is not connected/);
connected = true;
ok("deploy stops when the live file changed under the draft, and when no hosting is connected");

failUpload = "index.html";
await assert.rejects(() => b.publish({ by: "Ann" }), /old files were put back|could NOT/i);
failUpload = ""; disk.delete("about.html");
assert.equal(live(), HOME);
corrupt = "index.html";
const real = remote.upload;
let first = true;
remote.upload = async (rel: string, c: any) => { corrupt = rel === "index.html" && first ? rel : ""; if (corrupt) first = false; return real(rel, c); };
await assert.rejects(() => b.publish({ by: "Ann" }), /not on the server as sent.*old files were put back/);
remote.upload = real; corrupt = ""; disk.delete("about.html");
assert.equal(live(), HOME);
assert.equal((await b.status()).drafts.count, 2);
ok("a failed or half-written upload puts the old files back and keeps the drafts");

uploads.length = 0;
const rel: any = await b.publish({ by: "Ann", notes: "First" });
assert.equal(live(), HOME.replace("See it first", "See it live"));
assert.equal(uploads.at(-1)!.endsWith(".html"), true);
assert.ok((await b.changes({})).changes.filter((c) => c.status === "live").length === 2);
assert.equal((await b.status()).drafts.count, 0);
assert.match((await b.releases()).releases[0].by, /Ann/);
ok("deploy puts exactly the drafts live, and the release says who did it");

const back: any = await b.revert(d1.change.id);
assert.equal(back.change.reverts, d1.change.id);
assert.notEqual(live(), HOME);
await b.publish({ by: "Ann" });
assert.equal(live(), HOME);
await edit("See it first", "Third"); const r3: any = await b.publish({ by: "Ann" });
await b.rollback(r3.release, {});
assert.equal(await b.readFile("index.html"), HOME);
await b.publish({ by: "Ann" });
assert.equal(live(), HOME);
await assert.rejects(() => b.revert(99999), /Unknown/);
ok("undoing a live change, or a whole release, makes a draft that goes live with the next deploy");

// ---- Hostinger's answers: lines without the last line break
const fake = (text: string, size = Buffer.byteLength(text)) => {
  const h = Object.create(HostingerClient.prototype);
  const lines = text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  h.execute = async (_n: string, a: any) => ({ content: lines.slice(a.from_line - 1, a.from_line - 1 + Math.min(2, a.max_lines)).join("\n"), total_lines: lines.length, size_bytes: size });
  return h.filesFor({ ...site, hosting: { provider: "hostinger", username: "u", domain: "x.com", dir: "" } });
};
for (const t of ["a\nb\nc\nd\ne\n", "a\nb\nc", "a\r\nb\r\nc\r\n", "één\n"]) assert.equal(await fake(t).readText("x.html"), t);
assert.equal(await fake("a\nb\n", 99).readText("x.html"), null);
ok("a file read over the hosting API is exact to the byte, or refused");

// ---- preview addresses
const html = rewrite(`<html><head></head><a href="/about">a</a><a href="${base}/x">b</a><a href="${base}.evil.com/">c</a><img srcset="/a.png 1x, /b.png 2x"><a href="//cdn.com/x">d</a><p>${base}/text</p></html>`, "text/html", base, "/web-preview/P/");
for (const want of ['href="/web-preview/P/about"', 'href="/web-preview/P/x"', `href="${base}.evil.com/"`, "/web-preview/P/a.png 1x, /web-preview/P/b.png 2x", 'href="//cdn.com/x"', `<p>${base}/text`]) assert.ok(html.includes(want), want);
ok("preview: the site's own addresses stay in the preview, others are left alone");

// ---- the app: chat, approval, preview, Deploy dialog
const dir = process.env.LC_DATA_DIR!;
const sites = new JsonStore<any>(path.join(dir, "sites"));
const files = new FileStore();
const runs = new SpeedRuns({ apiKey: () => "", local: async (_u: string, device: any) => ({ device, scores: { performance: 88 }, fixes: [] }) as any }, path.join(dir, "speed"));
let seen: any = null, prompt = "";
const model = mockModel((o: any) => {
  seen = o.tools.map((t: any) => t.name); prompt = JSON.stringify(o.prompt[0]);
  const last = JSON.stringify(o.prompt.at(-1));
  const done = o.prompt.filter((m: any) => m.role === "tool").length;
  if (/put it live/.test(JSON.stringify(o.prompt.filter((m: any) => m.role === "user").at(-1)))) return /needsPerson/.test(last) ? say("Press Deploy.") : call("deploy_site", { reason: "asked" });
  return done === 0 ? call("find_text", { text: "see it first" }) : done === 1 ? call("edit_file", { path: "index.html", find: "See it first", replace: "See it today", reason: "New headline" }) : say("Done.");
});
const runner = new JobRunner(new JsonStore<any>(path.join(dir, "jobs")), sites, buildAgent(files, { model: model as any, hostinger: null, skills: null, houseStyles: null, speed: runs }));
const app = createApp(runner, sites, files, { speed: runs, web: opts });
const api = await listen(app);
const req = async (method: string, p: string, body?: unknown) => {
  const r = await fetch(api + p, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() as any };
};
const until = async (id: string, ...status: string[]) => { for (let i = 0; i < 200; i++) { const j = runner.get(id)!; if (status.includes(j.status)) return j; if (j.status === "failed") throw new Error(j.error); await new Promise((r) => setTimeout(r, 25)); } throw new Error("still " + runner.get(id)!.status); };

const projects = (await req("GET", "/projects")).body;
assert.ok(projects.some((p: any) => p.siteId === site.id), "the website has its project");
const job = (await req("POST", "/jobs", { siteId: site.id, prompt: "Change the headline", approvalMode: "every" })).body;
const waiting = await until(job.id, "waiting_approval");
assert.ok(["list_files", "read_file", "edit_file", "create_file", "screenshot_page", "generate_image", "pagespeed_report", "revert_change", "deploy_site", "read_document"].every((t) => seen.includes(t)) || assert.fail("tools: " + seen));
for (const t of ["make_change", "update_plugin", "create_blog_post", "find_media", "wp_admin_open", "add_menu_item"]) assert.ok(!seen.includes(t), t);
assert.match(prompt, /NOT WordPress/);
assert.match(prompt, /privacy\.html/);
assert.doesNotMatch(prompt, /htaccess \(|secret/);
assert.equal((await req("POST", `/jobs/${job.id}/approvals`, { approvalId: waiting.pending[0].approvalId, approved: true })).status, 200);
const finished = await until(job.id, "completed");
assert.equal(finished.changes!.length, 1);
assert.equal(finished.changes![0].status, "draft");
assert.equal(live(), HOME);
const diff = await req("GET", `/jobs/${job.id}/changes/${finished.changes![0].id}/diff`);
assert.deepEqual([diff.body.before, diff.body.after, diff.body.language], ["See it first", "See it today", "html"]);
ok("chat: the assistant finds the text, asks, and the approved edit is a draft with a diff");

const pass = (await req("POST", `/sites/${site.id}/preview-token`)).body;
const page = await fetch(api + pass.base);
const body = await page.text();
assert.match(body, /See it today/);
assert.match(page.headers.get("content-security-policy")!, /^sandbox(?!.*allow-same-origin)/);
assert.match(await (await fetch(`${api}${pass.base}?dora_view=live`)).text(), /See it first/);
assert.match(await (await fetch(`${api}${pass.base}privacy`)).text(), /Privacy/);
assert.match(await (await fetch(`${api}${pass.base}css/site.css?v=1`)).text(), /color:red/);
assert.equal((await fetch(`${api}${pass.base}.htaccess`)).status, 404);
assert.equal((await fetch(`${api}/web-preview/${pass.token.replace("web_test1", "web_other")}/`)).status, 403);
assert.equal((await fetch(`${api}/web-preview/x.y.z/`)).status, 403);
ok("preview: the draft in its own sandbox, the live version on request, and nothing without a valid pass");

const state = (await req("GET", `/sites/${site.id}/deploy`)).body;
assert.deepEqual([state.check.items.length, state.check.asks_for, state.check.hosting], [1, "none", true]);
await req("POST", `/jobs/${job.id}/messages`, { prompt: "put it live" });
await new Promise((r) => setTimeout(r, 100));
const told = await until(job.id, "completed");
assert.equal(told.result, "Press Deploy.");
assert.equal(live(), HOME);
assert.equal((await req("POST", `/sites/${site.id}/deploy`, {})).status, 200);
assert.match(live(), /See it today/);
await runner.syncChanges(job.id);
assert.equal(runner.get(job.id)!.changes![0].status, "live");
ok("deploy: the assistant only offers it; the person's Deploy puts it live and the chat follows");

assert.equal((await req("POST", `/jobs/${job.id}/browser/admin`, {})).status, 400);
assert.ok(!(await req("GET", "/sites")).body.length, "still not a WordPress site");
assert.equal((await req("GET", "/board")).body.sites.length, 1);
assert.equal((await req("DELETE", `/web-sites/${site.id}`)).status, 200);
assert.equal(new JsonStore<any>(path.join(dir, "web-ledger")).list().length, 0);
ok("Tasks list the website, wp-admin is refused, and removing it forgets its drafts");

console.log(`\nweb-edit: ${passed} checks passed`);
app.close(); web.close();
process.exit(0);
