/**
 * The assistant's own browser in wp-admin (src/wpadmin.ts), against the fake site's small wp-admin:
 * sign-in with a one-time address, the screen as refs, real typing and pasting into the block editor's canvas,
 * save-like buttons refused outside wp_admin_save, the publish confirmation, a classic settings form, uploads,
 * links that leave the site, take over, the approval rule, and the ticketed socket the browser pane watches.
 * Skips itself when the machine has no Edge/Chrome.
 *   node --import tsx test/wpadmin.ts
 */
import fs from "node:fs";
import sharp from "sharp";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import WebSocket from "ws";

process.env.LC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lc-wpadmin-"));
process.env.LC_VERIFY_CHANGES = "0";
process.env.LC_WPADMIN_POINTER_MS = "0";
delete process.env.LC_API_TOKEN;
const { JsonStore } = await import("../src/store.js");
const { FileStore, files: sharedFiles } = await import("../src/files.js");
const { Bridge } = await import("../src/bridge.js");
const { buildAgent, wpAdminSaveApproval } = await import("../src/agent.js");
const { JobRunner } = await import("../src/jobs.js");
const { createApp } = await import("../src/server.js");
const { wpAdmin, checkBrowser, saveLike, isDraftButton, scrub } = await import("../src/wpadmin.js");
const { closeBrowser } = await import("../src/browser.js");
const { scripted, say } = await import("./mockModel.js");
const { startFakeSite, PNG } = await import("./fakeSite.js");

let passed = 0;
const ok = (name: string) => { passed++; console.log("  ✓ " + name); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

console.log("\nwp-admin browser");

// ------------------------------------------------------------------ rules that need no browser
assert.equal(wpAdminSaveApproval("approved")({ kind: "draft" }), "approved");
assert.equal(wpAdminSaveApproval("approved")({ kind: "publish" }), "user-approval");
assert.equal(wpAdminSaveApproval("approved")({ kind: "settings" }), "user-approval");
assert.equal(wpAdminSaveApproval("user-approval")({ kind: "draft" }), "user-approval");
ok("a draft save follows the approval mode; publish / update / settings always ask");
assert.ok(saveLike({ name: "Publish", tag: "button", type: "button", postForm: false, href: "" }));
assert.ok(saveLike({ name: "Veröffentlichen", tag: "button", type: "button", postForm: false, href: "", saveClass: true }));
assert.ok(saveLike({ name: "Go", tag: "input", type: "submit", postForm: true, href: "" }));
assert.ok(saveLike({ name: "Trash", tag: "a", type: "", postForm: false, href: "http://x/wp-admin/post.php?post=1&action=trash&_wpnonce=1" }));
assert.ok(!saveLike({ name: "Add block", tag: "button", type: "button", postForm: false, href: "" }));
assert.ok(!saveLike({ name: "Search Pages", tag: "input", type: "submit", postForm: false, href: "" }));
assert.ok(isDraftButton("Save draft") && isDraftButton("Save Draft") && !isDraftButton("Switch to draft") && !isDraftButton("Publish"));
assert.equal(scrub("net::ERR at http://x/?lc_login=abc123&y=1"), "net::ERR at http://x/?lc_login=…&y=1");
ok("save-like buttons are recognised by name, by the editors' own classes (any language), by POST forms and by action links");

if (!(await checkBrowser())) { console.log("  - skipped the browser part: no Edge/Chrome on this machine"); process.exit(0); }

const fake = await startFakeSite();
const site = { id: "site_wp", name: "Fake", url: fake.url, username: "admin", appPassword: "abcd efgh", createdAt: new Date().toISOString() };
const bridge = new Bridge(site as any);
const refsOf = (listing: string, re: RegExp) => listing.split("\n").filter((l) => /^(\+ )?e\d+ /.test(l) && re.test(l)).map((l) => l.replace(/^\+ /, "").split(" ")[0]);
const refOf = (listing: string, re: RegExp, last = false) => {
  const all = refsOf(listing, re);
  assert.ok(all.length, `no control matching ${re} in:\n${listing}`);
  return last ? all.at(-1)! : all[0];
};

// ------------------------------------------------------------------ sign-in, the screen as refs, the pane follows it
const JOB = "job_wp1";
await wpAdmin.startPersonTab("job_person", site);
const personal = await wpAdmin.status("job_person");
assert.ok(personal.open && personal.control === "person" && personal.url === "about:blank");
assert.deepEqual(personal.tabs, ["preview", "t3"]);
await wpAdmin.personTab("job_person", { type: "goto", url: "/" });
const navigated = await wpAdmin.status("job_person");
assert.ok(navigated.open && navigated.url === fake.url + "/");
await wpAdmin.close("job_person");
ok("a personal browser starts blank without wp-admin and accepts a new address");
const seen: any[] = [];
const unwatch = await wpAdmin.watch(JOB, (m) => seen.push(m)); // a pane that is open before the browser starts
assert.equal(seen[0]?.state, "closed");
let r: any = await wpAdmin.open(JOB, site as any, { bridge, actor: "Samira (owner)", path: "post-new.php?post_type=page" });
assert.equal(r.ok, true, JSON.stringify(r));
assert.equal(fake.s.adminLogins.length, 1);
assert.equal(fake.s.adminLogins[0].redirect, "/wp-admin/post-new.php?post_type=page");
assert.equal(fake.s.adminLogins[0].actor, "Samira (owner)");
assert.equal(fake.s.adminLogins[0].job, JOB);
assert.match(r.url, /\/wp-admin\/post-new\.php\?post_type=page$/);
assert.match(r.page, /\[inside the editor canvas/);
for (const t of fake.s.issuedLoginTokens) assert.ok(!JSON.stringify(r).includes(t), "the sign-in token must never reach a result");
ok("signs in with the plugin's one-time address (who asked and which chat go with it), lands on the screen, never shows the token");
await sleep(300);
assert.ok(seen.some((m) => m.type === "tab" && m.active === "admin" && m.width === 1280));
assert.ok(seen.some((m) => m.type === "url" && /post-new\.php/.test(m.url)));
assert.ok(seen.some((m) => m.type === "act" && /Opening \/wp-admin\/post-new\.php/.test(m.label)));
assert.ok(!JSON.stringify(seen.filter((m) => m.type !== "frame")).includes("lc_login="));
ok("a pane that connected before the browser opened joins it: tab, address and the cursor's label arrive");
// The browser's own wp-admin tab is not mistaken for a tab the site opened (which becomes the preview tab).
const tabsNow = seen.filter((m) => m.type === "tab").at(-1);
assert.deepEqual(tabsNow.tabs, ["admin"], JSON.stringify(tabsNow));
assert.equal(tabsNow.active, "admin");
assert.deepEqual((await wpAdmin.status(JOB) as any).tabs, ["admin"]);
ok("opening wp-admin gives one tab, wp-admin, and the pane shows it as the active one");

// ------------------------------------------------------------------ type the title, paste blocks into the canvas
const editor = r.page as string; // the whole screen; later results only say what changed
const title = refOf(r.page, /"Add title"/);
const para = refOf(r.page, /Empty block/);
r = await wpAdmin.act(JOB, [
  { do: "type", ref: title, text: "About us" },
  { do: "paste", ref: para, text: "<!-- wp:heading -->\n<h2>Our story</h2>\n<!-- /wp:heading -->\n<!-- wp:paragraph -->\n<p>Family run since 1998.</p>\n<!-- /wp:paragraph -->", label: "the story section" },
]);
assert.equal(r.ok, true, JSON.stringify(r));
assert.deepEqual(r.done, ["typed 8 characters in Add title", "pasted the story section"]);
assert.match(r.page, /only what changed since your last look/);
assert.match(r.page, /"Block: heading"/);
assert.match(r.page, /= "About us"/);
ok("types the title with real keys and pastes block markup that the editor turns into blocks; the result lists only what changed");
assert.ok(seen.some((m) => m.type === "act" && m.kind === "paste" && m.label === "Pasting the story section" && m.w > 0));
ok("every action tells the pane where it lands and what it is (\"Pasting the story section\")");

// ------------------------------------------------------------------ saving only through save(), with the right kind
const publish = refOf(editor, /button "Publish"/);
r = await wpAdmin.act(JOB, [{ do: "click", ref: publish }]);
assert.equal(r.ok, false);
assert.match(r.error, /saves to the site.*wp_admin_save/);
r = await wpAdmin.act(JOB, [{ do: "press", key: "Control+S" }]);
assert.equal(r.ok, false);
ok("a click on Publish and Ctrl+S are refused outside wp_admin_save");
r = await wpAdmin.save(JOB, { ref: publish, kind: "draft", summary: "x" });
assert.equal(r.ok, false);
assert.match(r.error, /does not save a draft/);
ok("Publish cannot be pressed as a 'draft' (a draft would skip the approval)");
r = await wpAdmin.save(JOB, { ref: refOf(editor, /"Save draft"/), kind: "draft", summary: "Save the About page as a draft" });
assert.equal(r.ok, true, JSON.stringify(r));
assert.equal(fake.s.adminSaves.at(-1).status, "draft");
assert.equal(fake.s.adminSaves.at(-1).title, "About us");
assert.match(fake.s.adminSaves.at(-1).content, /core\/heading:Our story/);
ok("Save draft: proven by the editor's own save state, with the title and the pasted blocks saved");

r = await wpAdmin.save(JOB, { ref: publish, kind: "update", summary: "x" });
assert.equal(r.ok, false);
assert.match(r.error, /first time.*kind publish/);
const confirm = refOf(r.page, /button "Publish"/, true);
assert.notEqual(confirm, publish);
r = await wpAdmin.save(JOB, { ref: confirm, kind: "publish", summary: "Publish the About page" });
assert.equal(r.ok, true, JSON.stringify(r));
assert.equal(fake.s.adminSaves.at(-1).status, "publish");
assert.equal(r.status, "publish");
assert.match(r.link, /\/\?page_id=321$/);
ok("a first publish called 'update' stops at WordPress's confirmation; pressed as publish it goes live and returns the link");

// The usual way: the header's Publish with kind publish completes the confirmation by itself.
r = await wpAdmin.open(JOB, site as any, { bridge, actor: "Samira (owner)", path: "post-new.php?post_type=page" });
const editor2 = r.page as string;
r = await wpAdmin.act(JOB, [{ do: "type", ref: refOf(editor2, /"Add title"/), text: "Contact" }]);
r = await wpAdmin.save(JOB, { ref: refOf(editor2, /button "Publish"/), kind: "publish", summary: "Publish Contact" });
assert.equal(r.ok, true, JSON.stringify(r));
assert.equal(fake.s.adminSaves.at(-1).title, "Contact");
assert.equal(fake.s.adminSaves.at(-1).status, "publish");
assert.match(r.notice, /published|is now live/i);
assert.ok(seen.some((m) => m.type === "act" && m.kind === "save" && m.label === "Confirming: Publish"));
ok("Publish → \"Are you ready to publish?\" → Publish, in one approved call, with a success notice");
assert.equal(fake.s.adminLogins.length, 1);
ok("the browser stays signed in: one sign-in for the whole chat");

// ------------------------------------------------------------------ a classic form: Enter refused, save proven by a new notice
r = await wpAdmin.open(JOB, site as any, { bridge, actor: "x", path: "options-general.php", discard: true });
assert.equal(r.ok, true, JSON.stringify(r));
const settings = r.page as string;
const siteTitle = refOf(r.page, /"Site Title"/);
r = await wpAdmin.act(JOB, [{ do: "type", ref: siteTitle, text: "Aero Bakery", clear: true }]);
assert.equal(r.ok, true, JSON.stringify(r));
r = await wpAdmin.act(JOB, [{ do: "press", key: "Enter" }]);
assert.equal(r.ok, false);
assert.match(r.error, /submit the form/);
assert.equal(fake.s.options.blogname, "Fake Site");
ok("Enter in a field of a POST form is refused (it would save)");
r = await wpAdmin.save(JOB, { ref: refOf(settings, /"Save Changes"/), kind: "settings", summary: "Rename the site to Aero Bakery" });
assert.equal(r.ok, true, JSON.stringify(r));
assert.equal(fake.s.options.blogname, "Aero Bakery");
assert.match(r.notice, /Settings saved/);
ok("Save Changes: the form is submitted and the new \"Settings saved.\" notice proves it");
const again = (await wpAdmin.open(JOB, site as any, { bridge, actor: "x", path: "options-general.php?settings-updated=true" }) as any).page as string;
r = await wpAdmin.save(JOB, { ref: refOf(again, /"Save Changes"/), kind: "settings", summary: "again" });
assert.equal(r.ok, true, JSON.stringify(r)); // the page reloads: the same notice text after a navigation is a new one
ok("a notice that was already on the screen only counts after the page reloaded");

// ------------------------------------------------------------------ links that leave the site come back
const stale: any = await wpAdmin.act(JOB, [{ do: "click", ref: refOf(again, /"Somewhere else"/) }]);
assert.equal(stale.ok, false);
assert.match(stale.error, /not on the screen any more/);
ok("a ref from before the page reloaded is refused, never guessed");
const r1: any = await wpAdmin.act(JOB, [{ do: "click", ref: refOf(r.page, /"Somewhere else"/) }]);
assert.equal(r1.ok, true, JSON.stringify(r1));
await sleep(800);
r = await wpAdmin.act(JOB, [{ do: "wait", ms: 200 }]);
assert.match(r.url, /^http:\/\/127\.0\.0\.1:\d+\/wp-admin\/options-general\.php/);
assert.match(String(r1.leftSite ?? r.leftSite ?? ""), /localhost/);
ok("a link to another site is sent back: the browser stays on this site");
await assert.rejects(Promise.resolve().then(() => wpAdmin.open(JOB, site as any, { bridge, actor: "x", url: "https://example.com/" })), /Only pages on/);
await assert.rejects(Promise.resolve().then(() => wpAdmin.open(JOB, site as any, { bridge, actor: "x", path: "theme-editor.php" })), /code editors/);
ok("only this site's pages open, and never the theme / plugin code editors");

// ------------------------------------------------------------------ passwords and uploads
r = await wpAdmin.open(JOB, site as any, { bridge, actor: "x", path: "profile.php" });
r = await wpAdmin.act(JOB, [{ do: "type", ref: refOf(r.page, /password "New Password"/), text: "secret" }]);
assert.equal(r.ok, false);
assert.match(r.error, /Never type passwords/);
ok("never types into a password field");
const pic = sharedFiles.save(PNG, "team.png", "image/png");
r = await wpAdmin.open(JOB, site as any, { bridge, actor: "x", path: "media-new.php" });
r = await wpAdmin.act(JOB, [{ do: "upload", ref: refOf(r.page, /"Select Files"/), file: pic.id }]);
assert.equal(r.ok, true, JSON.stringify(r));
assert.match(r.page, /Uploaded team\.png \(\d+ bytes\)/);
ok("uploads a chat file through the real file chooser");

// ------------------------------------------------------------------ the preview tab, a picture for the model
r = await wpAdmin.open(JOB, site as any, { bridge, actor: "x", url: `${fake.url}/`, device: "mobile", look: true });
assert.equal(r.ok, true, JSON.stringify(r));
assert.equal(r.tab, "preview");
assert.equal(r.device, "mobile");
assert.match(r.imageForModel, /^shot_[a-f0-9]+$/);
assert.ok(seen.some((m) => m.type === "tab" && m.active === "preview" && m.width === 390));
ok("pages of the site open in the preview tab at phone size, with a picture when asked");
assert.ok(seen.some((m) => m.type === "frame" && Buffer.isBuffer(m.data) && m.data[0] === 0xff && m.data[1] === 0xd8));
ok("the pane receives JPEG frames of the screen");

// ------------------------------------------------------------------ take over: the assistant waits
await wpAdmin.takeOver(JOB, true);
let doneAt = 0;
const waiting = wpAdmin.act(JOB, [{ do: "scroll", dir: "down" }]).then((x) => { doneAt = Date.now(); return x; });
await sleep(500);
assert.equal(doneAt, 0);
await wpAdmin.takeOver(JOB, false);
const back = (await waiting) as any;
assert.equal(back.ok, false, JSON.stringify(back));
assert.equal(back.pausedAt, 1);
assert.deepEqual(back.done, []);
assert.match(back.error, /returned it.*keep their edits/);
assert.ok(typeof back.page === "string" && back.page.length > 0, "the page as the person left it comes back");
assert.ok(seen.some((m) => m.type === "control" && m.by === "person") && seen.some((m) => m.type === "control" && m.by === "assistant"));
ok("while the person has control the assistant's next step waits; on Return to agent it re-reads the page and does nothing blind");
r = await wpAdmin.act(JOB, [{ do: "scroll", dir: "down" }]);
assert.equal(r.ok, true, JSON.stringify(r));
ok("after the hand-back the next call runs normally");

// ------------------------------------------------------------------ tabs like a real browser: new tab, address bar, ×
const lastTab = () => seen.filter((m) => m.type === "tab").at(-1);
await wpAdmin.personTab(JOB, { type: "newtab" }); // only while the person has control
await sleep(200);
assert.deepEqual(lastTab().tabs, ["admin", "preview"]);
await wpAdmin.takeOver(JOB, true);
await wpAdmin.personTab(JOB, { type: "newtab" });
await sleep(400);
let tabMsg = lastTab();
assert.deepEqual(tabMsg.tabs, ["admin", "preview", "t3"], JSON.stringify(tabMsg.tabs));
assert.equal(tabMsg.active, "t3");
assert.ok(Array.isArray(tabMsg.list) && tabMsg.list.length === 3 && /^about:blank|^$/.test(tabMsg.list[2].url), JSON.stringify(tabMsg.list)); // a new tab is blank, like any browser
await wpAdmin.personTab(JOB, { type: "goto", url: "wp-admin/options-general.php" });
await sleep(300);
assert.match(lastTab().list.find((t: any) => t.id === "t3").url, /\/wp-admin\/options-general\.php$/);
await wpAdmin.personTab(JOB, { type: "goto", url: "http://10.0.0.1/" }); // the server's own network: refused (other public websites open)
await sleep(200);
assert.match(lastTab().list.find((t: any) => t.id === "t3").url, /options-general/);
await wpAdmin.personTab(JOB, { type: "closetab", tab: "t3" });
await sleep(300);
tabMsg = lastTab();
assert.deepEqual(tabMsg.tabs, ["admin", "preview"]);
assert.notEqual(tabMsg.active, "t3");
await wpAdmin.personTab(JOB, { type: "closetab", tab: "preview" });
await wpAdmin.personTab(JOB, { type: "closetab", tab: "admin" }); // the last tab stays
await sleep(300);
assert.deepEqual(lastTab().tabs, ["admin"]);
await wpAdmin.takeOver(JOB, false);
ok("tabs like a browser: the person opens a new tab, types an address (this site only), closes tabs with × and the last one stays");
unwatch();
await wpAdmin.close(JOB);

// ------------------------------------------------------------------ the plugin setting is off: a clear message, no guessing
fake.s.wpAdminOff = true;
r = await wpAdmin.open("job_wp2", site as any, { bridge, actor: "x", path: "index.php" });
assert.equal(r.ok, true);
assert.match(r.note, /not let the assistant work in wp-admin.*Take control/);
assert.match(r.url, /wp-login\.php/);
await wpAdmin.close("job_wp2");
fake.s.wpAdminOff = false;
ok("with the plugin setting off the browser shows the sign-in form and the assistant is told to ask the person");

// ------------------------------------------------------------------ the person signs in while watching: the assistant resumes
fake.s.wpAdminOff = true;
const seen3: any[] = [];
const unwatch3 = await wpAdmin.watch("job_wp3", (m) => seen3.push(m));
const opening = wpAdmin.open("job_wp3", site as any, { bridge, actor: "x", path: "options-general.php" });
const pausing = () => seen3.some((m) => m.type === "state" && m.state === "signed-out" && m.note === "waiting");
for (let i = 0; i < 100 && !pausing(); i++) await sleep(100);
assert.ok(pausing(), "the pane hears that the assistant waits for a sign-in");
await wpAdmin.takeOver("job_wp3", true);
await wpAdmin.personTab("job_wp3", { type: "goto", url: `${fake.url}/wp-login.php?fake_signin=1` }); // stands in for typing a password
await sleep(300);
await wpAdmin.takeOver("job_wp3", false);
r = await opening;
assert.equal(r.ok, true, JSON.stringify(r));
assert.match(r.url, /\/wp-admin\/options-general\.php$/);
assert.match(r.note, /person signed in/);
assert.ok(seen3.some((m) => m.type === "state" && m.state === "ready"));
unwatch3();
await wpAdmin.close("job_wp3");
fake.s.wpAdminOff = false;
ok("at a sign-in form with someone watching, the assistant pauses; the person signs in and returns control; it resumes on the screen it wanted");

// ------------------------------------------------------------------ the socket: one-time ticket, events and frames
const sites = new JsonStore<any>(path.join(process.env.LC_DATA_DIR!, "sites"));
const jobs = new JsonStore<any>(path.join(process.env.LC_DATA_DIR!, "jobs"));
sites.put(site);
const fileStore = new FileStore();
const runner = new JobRunner(jobs, sites, buildAgent(fileStore, { model: scripted([() => say("ok")]), hostinger: null, browser: null }));
const app = createApp(runner, sites, fileStore);
await new Promise<void>((res) => app.listen(0, "127.0.0.1", res));
const api = `http://127.0.0.1:${(app.address() as any).port}`;
const screens = path.join(process.env.LC_DATA_DIR!, "screens");
fs.mkdirSync(screens, { recursive: true });
const testShot = await sharp({ create: { width: 1600, height: 800, channels: 3, background: "white" } }).png().toBuffer();
fs.writeFileSync(path.join(screens, "shot_abc123.png"), testShot);
const webp = await fetch(`${api}/screens/shot_abc123?preview=webp`);
assert.equal(webp.headers.get("content-type"), "image/webp");
const previewMeta = await sharp(Buffer.from(await webp.arrayBuffer())).metadata();
assert.equal(previewMeta.format, "webp");
assert.equal(previewMeta.width, 1280);
const original = await fetch(`${api}/screens/shot_abc123`);
assert.deepEqual(Buffer.from(await original.arrayBuffer()), testShot);
ok("the pane receives WebP and the original screenshot remains PNG");
const job = runner.create(site.id, "hello", undefined, [], { wpAdmin: true });
assert.equal(job.wpAdmin, true);
await runner.waitUntilSettled(job.id);
const tk = await (await fetch(`${api}/jobs/${job.id}/browser/ticket`, { method: "POST" })).json() as any;
assert.ok(tk.ticket && tk.control === true && tk.status.open === false);
const ws = new WebSocket(`${api.replace("http", "ws")}/jobs/${job.id}/browser?ticket=${tk.ticket}`);
const got: any[] = [];
ws.on("message", (d, bin) => got.push(bin ? { frame: (d as Buffer).length } : JSON.parse(String(d))));
await new Promise((res, rej) => { ws.on("open", res); ws.on("error", rej); });
await sleep(200);
assert.equal(got[0]?.state, "closed");
// The pane's own "Open wp-admin" (no model involved): the answer says where it landed, never the screen or a token.
const opened = await fetch(`${api}/jobs/${job.id}/browser/admin`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: "options-general.php" }) });
const openedBody = await opened.json() as any;
assert.equal(opened.status, 200, JSON.stringify(openedBody));
assert.equal(openedBody.ok, true);
assert.match(openedBody.url, /\/wp-admin\/options-general\.php$/);
assert.equal(openedBody.page, undefined);
assert.ok(!JSON.stringify(openedBody).includes("lc_login"));
assert.equal((await fetch(`${api}/jobs/job_nope/browser/admin`, { method: "POST" })).status, 404);
ok("the pane's Open wp-admin opens the chat's browser without the model, and answers with the address only");
await sleep(600);
assert.ok(got.some((m) => m.type === "url" && /options-general/.test(m.url)), JSON.stringify(got.slice(0, 5)));
assert.ok(got.some((m) => m.frame > 1000));
ok("the pane's socket opens with a ticket, waits, then streams the chat's browser: events as JSON, frames as JPEG");
ws.send(JSON.stringify({ type: "control", on: true }));
await sleep(200);
assert.ok(got.some((m) => m.type === "control" && m.by === "person"));
ws.send(JSON.stringify({ type: "control", on: false }));
ok("Take over from the pane");
const reuse = new WebSocket(`${api.replace("http", "ws")}/jobs/${job.id}/browser?ticket=${tk.ticket}`);
const refused = await new Promise<string>((res) => { reuse.on("unexpected-response", (_q, resp) => res(String(resp.statusCode))); reuse.on("open", () => res("open")); reuse.on("error", () => res("error")); });
assert.equal(refused, "401");
ok("a ticket works once");
ws.close();
runner.delete(job.id);
await sleep(200);
assert.equal(wpAdmin.has(job.id), false);
ok("deleting the chat closes its browser");

// ------------------------------------------------------------------ a save that waited too long for its approval
const HELD = "job_wp_held";
const saveErr = (id: string) => wpAdmin.save(id, { ref: "e1", kind: "settings", summary: "x" }).then((x: any) => x.error as string, (e: Error) => e.message);
await wpAdmin.open(HELD, site as any, { bridge, actor: "x", path: "options-general.php" });
wpAdmin.hold(HELD, true);
await sleep(50);
await wpAdmin.close(HELD); // what the sweep does once the held browser has waited 2 hours
assert.match(await saveErr(HELD), /closed while this save waited for approval.*unsaved screen is gone/);
await wpAdmin.open(HELD, site as any, { bridge, actor: "x", path: "options-general.php" });
await wpAdmin.close(HELD);
assert.match(await saveErr(HELD), /is not open in this chat/);
ok("a save whose browser closed while it waited for approval says the unsaved screen is gone");

await wpAdmin.closeAll();
await closeBrowser();
app.close();
fake.close();
console.log(`\n${passed} passed\n`);
process.exit(0);
