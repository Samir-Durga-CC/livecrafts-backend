/**
 * Workspaces (src/workspaces.ts): separate tenants on one backend.
 *   - storage: the file store, and Postgres when LC_TEST_DATABASE_URL is set (real tables, reload from the database)
 *   - keys: another workspace reads only its own keys, never the backend's environment; the default is unchanged
 *   - routes: a website of another workspace is invisible and cannot be connected again; dashboards; masked credentials
 * Run:  node --import tsx test/workspaces.ts
 *       LC_TEST_DATABASE_URL=postgres://postgres:pw@127.0.0.1:55432/lc node --import tsx test/workspaces.ts
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lc-ws-"));
process.env.LC_DATA_DIR = dataDir;
delete process.env.LC_API_TOKEN;
delete process.env.DATABASE_URL;
delete process.env.LC_WORKSPACE_KEY;
process.env.OPENAI_API_KEY = "sk-global-backend-key";
process.env.LC_RAILWAY_TOKEN = "railway-global";

const { Workspaces, JsonBackend, PgBackend, siteHost } = await import("../src/workspaces.js");
const { DEFAULT_WORKSPACE, wsContext } = await import("../src/workspaceContext.js");
const { secrets } = await import("../src/secrets.js");
const { recordUsage, readUsage } = await import("../src/usage.js");
const { canUseJob, canUseSite, canSeeWork } = await import("../src/auth.js");

let passed = 0;
const ok = (name: string) => { passed++; console.log("  ✓ " + name); };
const actor = (accountId: string, globalOwner = false) => ({ accountId, globalOwner });

// ---- addresses
assert.equal(siteHost("https://www.Example.com/"), "example.com");
assert.equal(siteHost("http://example.com"), "example.com");
assert.equal(siteHost("example.com/shop/"), "example.com/shop");
assert.notEqual(siteHost("https://example.com/shop"), siteHost("https://example.com"));
ok("www., http/https, case and a trailing slash are the same website; a sub-folder install is not");

// ---- the store, on a backend
async function storeScenario(label: string, makeBackend: () => any, dir: string) {
  const w = await new Workspaces(makeBackend(), dir).init({ accounts: [{ id: "acc_owner", role: "owner" }, { id: "acc_client", role: "client" }], sites: [{ id: "site_old", url: "https://old.example.com" }] });
  assert.equal(w.get(DEFAULT_WORKSPACE)?.name, "Livecrafts");
  assert.equal(w.siteWorkspace("site_old"), DEFAULT_WORKSPACE);
  assert.equal(w.role(DEFAULT_WORKSPACE, actor("acc_owner")), "admin");
  assert.equal(w.role(DEFAULT_WORKSPACE, actor("acc_client")), "member");

  const a = w.create("Asha", actor("acc_asha"));
  assert.throws(() => w.create("asha", actor("acc_x")), /already exists/);
  assert.equal(w.role(a.id, actor("acc_asha")), "admin");
  assert.equal(w.role(a.id, actor("acc_owner")), null, "a plain member of default does not see Asha's");
  assert.equal(w.role(a.id, actor("acc_owner", true)), "admin", "a global owner sees every workspace");
  assert.deepEqual(w.forActor(actor("acc_asha")).map((x) => x.id), [a.id]);
  assert.equal(w.resolve(actor("acc_asha"), DEFAULT_WORKSPACE), a.id, "asking for a workspace you are not in gives your own");
  assert.equal(w.dashboards(a.id)[0]?.name, "Main");

  // websites: one address, one workspace
  w.sawSite({ id: "site_a", url: "https://asha-shop.com" }, a.id);
  assert.equal(w.siteWorkspace("site_a"), a.id);
  assert.equal(w.link("site_a")?.dashboardId, w.dashboards(a.id)[0].id, "a new website lands on the first dashboard");
  assert.throws(() => w.assertAddressFree("http://www.asha-shop.com/", DEFAULT_WORKSPACE), /already connected in another workspace/);
  w.assertAddressFree("https://asha-shop.com", a.id); // reconnecting in the same workspace is fine
  w.sawSite({ id: "site_dup", url: "https://asha-shop.com" }, DEFAULT_WORKSPACE);
  assert.equal(w.link("site_dup")?.host, "", "a second record never takes an address that is taken");
  w.sawSite({ id: "site_a", url: "https://box-123.up.railway.app" }, DEFAULT_WORKSPACE);
  assert.equal(w.siteWorkspace("site_a"), a.id, "a known website keeps its workspace when its address changes");
  assert.equal(w.link("site_a")?.host, "box-123.up.railway.app");

  // dashboards: distribute websites, credits shared
  const sales = w.createDashboard(a.id, "Sales team");
  w.assignSite(a.id, "site_a", sales.id);
  assert.equal(w.link("site_a")?.dashboardId, sales.id);
  assert.throws(() => w.assignSite(DEFAULT_WORKSPACE, "site_a", null), /Unknown website/);
  w.removeDashboard(a.id, sales.id);
  assert.equal(w.link("site_a")?.dashboardId, undefined, "deleting a dashboard leaves its websites unassigned, not deleted");
  assert.throws(() => w.remove(a.id), /Remove or move its 1 website/);

  // members
  w.setMember(a.id, "acc_ravi", "member");
  assert.throws(() => w.removeMember(a.id, "acc_asha"), /at least one admin/);
  assert.throws(() => w.setMember(a.id, "acc_asha", "member"), /at least one admin/);

  // credentials: encrypted at rest, masked when shown
  w.setCredentials(a.id, { providers: { openai: "sk-asha-1234", anthropic: "" }, claudeOauthToken: "sk-ant-oat-asha-9999", railwayToken: "rw-asha-7777", railwayTokenKind: "project", railwayEnvironmentId: "env-asha" });
  assert.throws(() => w.setCredentials(a.id, { codexAuthJson: "not json" }), /auth.json/);
  assert.throws(() => w.setCredentials(DEFAULT_WORKSPACE, { providers: { openai: "x" } }), /default workspace/);
  const pub = w.publicCredentials(a.id);
  assert.deepEqual(pub.providers, { openai: "••••1234" });
  assert.equal(pub.claudeSubscription, "••••9999");
  assert.ok(!JSON.stringify(pub).includes("sk-asha"), "the browser never gets a key back");
  await w.flush();
  return { w, a };
}

// file
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lc-wsf-"));
  const file = path.join(dir, "workspaces.json");
  const { a } = await storeScenario("file", () => new JsonBackend(file), dir);
  const raw = fs.readFileSync(file, "utf8");
  assert.ok(!raw.includes("sk-asha-1234") && !raw.includes("rw-asha-7777"), "keys are not readable in the file");
  const again = await new Workspaces(new JsonBackend(file), dir).init();
  assert.equal(again.credentials(a.id).providers?.openai, "sk-asha-1234", "read back after a restart");
  assert.equal(again.siteWorkspace("site_a"), a.id);
  ok("file store: workspaces, members, dashboards, websites and encrypted credentials survive a restart");
}

// postgres
const pgUrl = process.env.LC_TEST_DATABASE_URL;
if (pgUrl) {
  const { default: pg } = await import("pg");
  const admin = new pg.Client({ connectionString: pgUrl });
  await admin.connect();
  await admin.query("DROP TABLE IF EXISTS workspace_credentials, workspace_sites, dashboards, workspace_members, workspaces CASCADE");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lc-wsp-"));
  const { w, a } = await storeScenario("postgres", () => new PgBackend(pgUrl), dir);
  assert.equal(w.storage, "postgres");
  await w.close();
  const rows = await admin.query("SELECT data FROM workspace_credentials WHERE workspace_id = $1", [a.id]);
  assert.ok(rows.rows[0].data.startsWith("v1.") && !rows.rows[0].data.includes("sk-asha"), "credentials are encrypted in the database");
  await assert.rejects(admin.query("INSERT INTO workspace_sites (site_id, workspace_id, host) VALUES ('site_x', 'ws_default', 'box-123.up.railway.app')"), /duplicate key/, "the database itself refuses one address in two places");
  const again = await new Workspaces(new PgBackend(pgUrl), dir).init();
  assert.equal(again.credentials(a.id).railwayToken, "rw-asha-7777");
  assert.equal(again.siteWorkspace("site_a"), a.id);
  assert.equal(again.role(a.id, actor("acc_ravi")), "member");
  await again.close();
  await admin.end();
  ok("postgres: same rules on real tables, unique address index, encrypted credentials, reload from the database");
} else {
  console.log("  - postgres part skipped (set LC_TEST_DATABASE_URL to run it)");
}

// ---- keys follow the workspace; the default is what it was
const { workspaces } = await import("../src/workspaces.js");
await workspaces.ensure({ accounts: [], sites: [] });
const b = workspaces.create("Bharat", actor("acc_b"));
const c = workspaces.create("Chitra", actor("acc_c"));
workspaces.setCredentials(b.id, { providers: { openai: "sk-bharat" }, railwayToken: "rw-bharat", railwayEnvironmentId: "env-b", claudeOauthToken: "oat-b" });
assert.equal(secrets.providerKey("openai"), "sk-global-backend-key");
assert.equal(wsContext.run(DEFAULT_WORKSPACE, () => secrets.providerKey("openai")), "sk-global-backend-key");
assert.equal(wsContext.run(b.id, () => secrets.providerKey("openai")), "sk-bharat");
assert.equal(wsContext.run(c.id, () => secrets.providerKey("openai")), "", "a workspace with no key of its own never spends the backend's");
assert.equal(wsContext.run(c.id, () => secrets.providerSource("openai")), "none");
assert.equal(wsContext.run(b.id, () => secrets.shellSandboxSettings().railwayToken), "rw-bharat");
assert.equal(wsContext.run(b.id, () => secrets.shellSandboxSettings().claudeOauthToken), "oat-b");
assert.equal(wsContext.run(c.id, () => secrets.shellSandboxSettings().railwayToken), "railway-global", "with no Railway of its own, a workspace runs sandboxes on the platform's");
assert.equal(wsContext.run(c.id, () => secrets.shellSandboxSettings().railwayShared), true);
assert.equal(wsContext.run(b.id, () => secrets.shellSandboxSettings().railwayShared), undefined, "its own Railway is not shared");
assert.equal(secrets.shellSandboxSettings().railwayToken, "railway-global");
// across awaits, as a chat runs
assert.equal(await wsContext.run(b.id, async () => { await new Promise((r) => setTimeout(r, 5)); return secrets.providerKey("openai"); }), "sk-bharat");
ok("keys: Bharat spends Bharat's, Chitra (no keys) spends nothing, the default keeps the backend's; it holds across awaits");

// Your computer: one connector token per workspace; a token answers only the workspace that made it
{
  const { connector } = await import("../src/connector.js");
  const tb = wsContext.run(b.id, () => connector.newToken());
  const tc = wsContext.run(c.id, () => connector.newToken());
  const owner = (t: string) => (connector as any).workspaceOfToken(t);
  assert.equal(owner(tb), b.id); assert.equal(owner(tc), c.id); assert.equal(owner("lcc_wrong"), null);
  assert.equal(wsContext.run(b.id, () => connector.info().hasToken), true);
  assert.equal(wsContext.run(b.id, () => connector.connected()), false, "nothing connected for Bharat yet");
  wsContext.run(b.id, () => connector.revoke());
  assert.equal(owner(tb), null); assert.equal(owner(tc), c.id, "revoking Bharat's token leaves Chitra's");
  ok("Your computer: each workspace has its own connector token; revoking one leaves the others");
}

// usage rows carry the workspace that paid
wsContext.run(b.id, () => recordUsage({ at: new Date().toISOString(), site: "s", job: "j", model: "openai:gpt-5.5", step: 1, input: 10, output: 5, total: 15 }));
recordUsage({ at: new Date().toISOString(), site: "s", job: "j", model: "openai:gpt-5.5", step: 1, input: 1, output: 1, total: 2 });
const month = new Date().toISOString().slice(0, 7);
assert.equal(readUsage(month, (r) => r.workspace === b.id).reduce((n, r) => n + r.total, 0), 15);
assert.equal(readUsage(month, (r) => !r.workspace).length, 1);
ok("usage: each model call is written with the workspace that paid for it");

// access rules
workspaces.sawSite({ id: "site_b", url: "https://bharat.in" }, b.id);
const acct = (id: string, role = "developer") => ({ id, email: id, name: id, role, password: "", createdAt: "", updatedAt: "" }) as any;
const inB = { via: "account", account: acct("acc_b"), workspaceId: b.id } as const;
const inDefault = { via: "account", account: acct("acc_owner", "owner"), workspaceId: DEFAULT_WORKSPACE } as const;
assert.ok(canUseSite(inB as any, "site_b") && !canUseSite(inDefault as any, "site_b"));
assert.ok(canUseJob(inB as any, { siteId: "", workspaceId: b.id }) && !canUseJob(inDefault as any, { siteId: "", workspaceId: b.id }), "a DORA chat over every website stays in its workspace");
assert.ok(canSeeWork(inB as any, { workspaceId: b.id }, []) && !canSeeWork(inB as any, {}, []) && canSeeWork(inB as any, {}, ["site_b"]));
ok("access: websites, chats and tasks of another workspace do not exist for the caller");

// ---- routes over HTTP
const { JsonStore } = await import("../src/store.js");
const { FileStore } = await import("../src/files.js");
const { JobRunner } = await import("../src/jobs.js");
const { createApp } = await import("../src/server.js");
const { accounts } = await import("../src/accounts.js");

const owner = accounts.create({ email: "samir@test.local", name: "Samir", password: "pw-owner-123456", role: "owner" });
workspaces.setMember(DEFAULT_WORKSPACE, owner.id, "admin");
const dev = accounts.create({ email: "asha@test.local", name: "Asha", password: "pw-asha-1234567", role: "developer" });
const tokOwner = accounts.login("samir@test.local", "pw-owner-123456", "test").token;
const tokDev = accounts.login("asha@test.local", "pw-asha-1234567", "test").token;

const sites = new JsonStore<any>(path.join(dataDir, "sites"));
const app = createApp(new JobRunner(new JsonStore<any>(path.join(dataDir, "jobs")), sites, () => { throw new Error("no model"); }), sites, new FileStore());
const base = await new Promise<string>((r) => app.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(app.address() as AddressInfo).port}`)));
const call = async (tok: string, method: string, p: string, body?: unknown, ws?: string) => {
  const r = await fetch(base + p, { method, headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json", ...(ws ? { "X-Workspace": ws } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) as any };
};

// a website made in the default workspace (no request context = default)
sites.put({ id: "site_main", name: "Main shop", url: "https://main-shop.com", username: "u", appPassword: "p", createdAt: new Date().toISOString() });
assert.equal(workspaces.siteWorkspace("site_main"), DEFAULT_WORKSPACE);

let r = await call(tokDev, "GET", "/workspaces");
assert.equal(r.status, 200);
assert.ok(!r.body.workspaces.length || !r.body.workspaces.some((x: any) => x.id === DEFAULT_WORKSPACE), "Asha is in no workspace yet");
r = await call(tokDev, "POST", "/workspaces", { name: "Asha Studio" });
assert.equal(r.status, 201);
const asha = r.body.id;
r = await call(tokDev, "GET", "/workspaces");
assert.equal(r.body.current, asha);
assert.deepEqual(r.body.workspaces.map((x: any) => x.id), [asha]);
ok("routes: a developer creates a workspace and lands in it");

r = await call(tokDev, "GET", "/sites");
assert.deepEqual(r.body, [], "Asha does not see the default workspace's websites");
r = await call(tokOwner, "GET", "/sites");
assert.deepEqual(r.body.map((s: any) => s.id), ["site_main"]);
r = await call(tokOwner, "GET", "/sites", undefined, asha);
assert.deepEqual(r.body, [], "the owner switched to Asha's workspace sees Asha's websites only");
r = await call(tokDev, "GET", "/sites/site_main/status");
assert.equal(r.status, 404);
r = await call(tokDev, "GET", `/workspaces/${DEFAULT_WORKSPACE}`);
assert.equal(r.status, 404);
ok("routes: a website of another workspace is invisible (list, its own address) and so is that workspace");

r = await call(tokDev, "POST", "/sites", { url: "https://www.main-shop.com/", username: "u", appPassword: "p" });
assert.equal(r.status, 409);
assert.match(r.body.error, /already connected in another workspace/);
assert.ok(!r.body.error.includes("Livecrafts"), "it does not say whose");
r = await call(tokDev, "POST", "/web-sites", { url: "main-shop.com" });
assert.equal(r.status, 409);
ok("routes: connecting the same website from another workspace says it is already connected");

r = await call(tokDev, "POST", `/workspaces/${asha}/dashboards`, { name: "Design team" });
assert.equal(r.status, 201);
r = await call(tokDev, "PUT", `/workspaces/${asha}/credentials`, { providers: { openai: "sk-asha-abcd" }, claudeOauthToken: "oat-asha-zzzz" });
assert.equal(r.status, 200);
assert.equal(r.body.providers.openai, "••••abcd");
r = await call(tokDev, "GET", `/workspaces/${asha}`);
assert.deepEqual(r.body.dashboards.map((d: any) => d.name), ["Main", "Design team"]);
assert.equal(r.body.credentials.claudeSubscription, "••••zzzz");
assert.ok(!JSON.stringify(r.body).includes("sk-asha-abcd"));
r = await call(tokDev, "POST", `/workspaces/${asha}/members`, { email: "samir@test.local", role: "member" });
assert.equal(r.status, 200);
r = await call(tokOwner, "PUT", `/workspaces/${DEFAULT_WORKSPACE}/credentials`, { providers: { openai: "x" } });
assert.equal(r.status, 400, "the default workspace keeps the backend's own keys");
r = await call(tokDev, "POST", `/workspaces/${asha}/sites/site_main/move`, { to: asha });
assert.equal(r.status, 403);
ok("routes: dashboards, members, masked credentials; moving websites is for owners");

r = await call(tokOwner, "POST", `/workspaces/${DEFAULT_WORKSPACE}/sites/site_main/move`, { to: asha });
assert.equal(r.status, 200);
r = await call(tokDev, "GET", "/sites");
assert.deepEqual(r.body.map((s: any) => s.id), ["site_main"]);
r = await call(tokOwner, "GET", "/sites", undefined, DEFAULT_WORKSPACE);
assert.deepEqual(r.body, []);
ok("routes: an owner moves a website to another workspace and it changes hands");

// limits, failures and the owner's Resources page
assert.equal(workspaces.limits(asha).sandboxes, 5, "every workspace gets the same sandbox limit by default");
r = await call(tokDev, "GET", "/workspaces/resources");
assert.equal(r.status, 403, "only the platform owner sees resources");
r = await call(tokOwner, "PUT", `/workspaces/resources/${asha}`, { sandboxes: 2 });
assert.equal(r.status, 200);
assert.equal(workspaces.limits(asha).sandboxes, 2);
assert.equal((await call(tokOwner, "PUT", `/workspaces/resources/${asha}`, { sandboxes: -1 })).status, 400);
wsContext.reportFailure({ kind: "failed", title: "Chat failed: fix header", siteId: "site_main", detail: "no key" });
wsContext.reportFailure({ kind: "failed", title: "Chat failed: fix header", siteId: "site_main", detail: "no key" });
wsContext.run(DEFAULT_WORKSPACE, () => wsContext.reportFailure({ kind: "error", title: "Owner-only error" }));
r = await call(tokOwner, "GET", "/workspaces/resources");
assert.equal(r.status, 200);
const ashaRes = r.body.workspaces.find((w: any) => w.id === asha);
assert.equal(ashaRes.limits.sandboxes, 2);
assert.equal(ashaRes.failures24h, 2, "a repeated failure counts up");
assert.equal(typeof r.body.browser.slots, "number");
r = await call(tokDev, "GET", "/workspaces/events");
assert.deepEqual(r.body.events.map((e: any) => [e.title, e.count, e.workspaceId]), [["Chat failed: fix header", 2, asha]], "an admin hears only about the workspace they run (the site's)");
r = await call(tokOwner, "GET", "/workspaces/events");
assert.equal(r.body.events.length, 2, "the owner hears about every workspace");
ok("resources: equal default limits the owner changes; failures go to the site's workspace, its admins and the owner");

// sandboxes on the platform's Railway: each counted for the workspace that made it
{
  const { mine } = await import("../src/shellSandbox/index.js");
  const fake = (ids: string[]) => ({ listActive: async () => ids.map((id) => ({ id })) }) as any;
  wsContext.recordSandbox("sb_a1", asha, "env_p"); wsContext.recordSandbox("sb_a2", asha, "env_p"); wsContext.recordSandbox("sb_gone", asha, "env_p");
  wsContext.recordSandbox("sb_d1", DEFAULT_WORKSPACE, "env_p");
  const ids = ["sb_a1", "sb_a2", "sb_d1", "sb_old"];
  assert.deepEqual((await mine(fake(ids), asha, "env_p", true)).map((x: any) => x.id), ["sb_a1", "sb_a2"]);
  assert.deepEqual((await mine(fake(ids), DEFAULT_WORKSPACE, "env_p", false)).map((x: any) => x.id), ["sb_d1", "sb_old"], "one made before records were kept is the platform's");
  assert.equal(wsContext.sandboxOwners("env_p").has("sb_gone"), false, "a record of a sandbox that is gone is dropped");
  assert.deepEqual((await mine(fake(["sb_x"]), asha, "env_own", false)).map((x: any) => x.id), ["sb_x"], "on its own Railway every sandbox is the workspace's");
  ok("sandboxes: on the shared platform Railway each workspace counts only its own; its own Railway counts all");
}

// the server's browser is shared fairly: alone a workspace uses every slot, together each gets an equal share
{
  process.env.LC_BROWSER_MAX_PAGES = "2";
  const { takePageSlot, browserStats } = await import("../src/browser.js");
  const a1 = await wsContext.run("ws_a", () => takePageSlot());
  const a2 = await wsContext.run("ws_a", () => takePageSlot());
  let bGot = false;
  const b = wsContext.run("ws_b", () => takePageSlot()).then((f) => { bGot = true; return f; });
  let a3Got = false;
  const a3 = wsContext.run("ws_a", () => takePageSlot()).then((f) => { a3Got = true; return f; });
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(bGot, false);
  assert.deepEqual(browserStats().waiting, { ws_b: 1, ws_a: 1 });
  a1();
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(bGot, true, "the freed slot goes to the other workspace, not to the one already holding its share");
  assert.equal(a3Got, false);
  (await b)(); a2();
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(a3Got, true);
  (await a3)();
  delete process.env.LC_BROWSER_MAX_PAGES;
  ok("browser: one workspace alone uses every page slot; when two want them, each gets its share");
}

app.close();
await workspaces.close();
console.log(`\n${passed} workspace checks passed`);
process.exit(0);
