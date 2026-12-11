/**
 * Deploy from the app and by the assistant (deploy.ts, deploy_site), against a fake site that behaves like plugin 1.4:
 * the password never stored, the deploy pass kept here and never in a tool result, a refused pass forgotten.
 * Run:  node --import tsx test/deploy.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";

process.env.LC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lc-deploy-"));
const { deploySite, deployState, revokeDeployPass, passInfo } = await import("../src/deploy.js");
const { secrets } = await import("../src/secrets.js");
const { Bridge } = await import("../src/bridge.js");
const { makeTools } = await import("../src/tools.js");
const { FileStore } = await import("../src/files.js");

let passed = 0;
const ok = (name: string) => { passed++; console.log("  ✓ " + name); };

// ---- a fake plugin 1.4
const TOKEN = "lcdp_" + "ab".repeat(24);
const st = { drafts: 2, passes: [] as any[], deploys: [] as any[], revoked: false };
const server = http.createServer(async (req, res) => {
  const body = await new Promise<any>((r) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => r(b ? JSON.parse(b) : {})); });
  const u = new URL(req.url!, "http://x");
  const route = u.searchParams.get("rest_route") ?? u.pathname.replace(/^\/wp-json/, "");
  const send = (code: number, b: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(b)); };
  if (route === "/livecrafts/v1/deploy/check") return send(200, { ok: true, items: st.drafts ? [{ object: "Home", changes: ["Hero heading", "Button colour"] }] : [], conflicts: [], errors: [], asks_for: "wp_password" });
  if (route === "/livecrafts/v1/deploy-passes" && req.method === "GET") return send(200, { ok: true, passes: st.passes });
  if (route === "/livecrafts/v1/deploy-passes/1" && req.method === "DELETE") { st.revoked = true; st.passes[0].state = "revoked"; return send(200, { ok: true, passes: st.passes }); }
  if (route === "/livecrafts/v1/deploy-pass") {
    if (body.password !== "right") return send(403, { code: "livecrafts_bad_password", message: "Wrong password. Type your WordPress password." });
    const pass = { id: 1, user: "Sam", userId: 1, state: "active", until: body.until, created: new Date().toISOString(), expires: new Date(Date.now() + 86400e3).toISOString(), uses: 0, lastUse: null, by: body.by };
    st.passes = [pass];
    return send(200, { ok: true, token: TOKEN, pass });
  }
  if (route === "/livecrafts/v1/deploy") {
    const good = body.password === "right" || (body.pass === TOKEN && !st.revoked);
    if (!good) return send(403, body.pass ? { code: "livecrafts_bad_pass", message: "This deploy pass is not valid any more." } : { code: "livecrafts_bad_password", message: "Wrong password. Type your WordPress password." });
    st.deploys.push(body); st.drafts = 0;
    if (body.pass) st.passes[0].uses++;
    return send(200, { ok: true, release: st.deploys.length });
  }
  send(404, { code: "rest_no_route", message: "No route" });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const url = `http://127.0.0.1:${(server.address() as any).port}`;
const site = { id: "site_d", name: "Demo", url, username: "admin", appPassword: "x y z", createdAt: new Date().toISOString() } as any;

try {
  // The dialog's view.
  let s = await deployState(site);
  assert.equal(s.check.items.length, 1); assert.equal(s.pass, null); assert.equal(s.passesSupported, true);
  ok("the dialog lists what goes live; no pass yet");

  // A wrong password: a plain message, not the application-password hint.
  await assert.rejects(deploySite(site, { password: "wrong", by: "Sam" }), (e: any) => e.code === "livecrafts_bad_password" && !/Application Password/.test(e.message));
  ok("a wrong password says so plainly");

  // The assistant without a pass: it hands the deploy to the person.
  const tools: any = makeTools(new Bridge(site), new FileStore(), { abilities: false });
  const asked = await tools.deploy_site.execute({ check: false, notes: "", reason: "r" }, {} as any);
  assert.equal(asked.needsPerson, true); assert.equal(st.deploys.length, 0);
  ok("deploy_site without a pass asks the person (Deploy button), deploys nothing");
  const checked = await tools.deploy_site.execute({ check: true, notes: "", reason: "r" }, {} as any);
  assert.equal(checked.canDeployAlone, false); assert.equal(checked.items.length, 1);
  ok("deploy_site check lists the drafts");

  // The person deploys and gives the assistant a pass for today.
  await deploySite(site, { password: "right", keepPass: "today", notes: "Hero", by: "Sam" });
  assert.equal(st.deploys[0].pass, TOKEN, "the first deploy already uses the new pass");
  assert.equal(st.deploys[0].password, undefined);
  ok("deploy with 'until tonight' makes a pass and deploys with it");
  const disk = fs.readFileSync(path.join(process.env.LC_DATA_DIR!, "secrets.json"), "utf8");
  assert.ok(!disk.includes("right"), "the password is never written down");
  assert.ok(disk.includes(TOKEN));
  ok("the password is not stored; the pass is kept in secrets.json");
  s = await deployState(site);
  assert.equal(s.pass?.id, 1); assert.ok(!JSON.stringify(s).includes(TOKEN));
  ok("the dialog shows the pass (without the token)");

  // The assistant deploys alone - and never sees the token.
  st.drafts = 1;
  assert.deepEqual(passInfo(site.id)?.id, 1);
  const done = await tools.deploy_site.execute({ check: false, notes: "Footer", reason: "r" }, {} as any);
  assert.equal(done.deployed, true); assert.equal(st.deploys[1].pass, TOKEN);
  assert.ok(!JSON.stringify(done).includes(TOKEN) && !JSON.stringify(await tools.deploy_site.execute({ check: true, notes: "", reason: "r" }, {} as any)).includes(TOKEN));
  ok("deploy_site deploys with the pass; no token in any tool result");

  // Revoked on the site (e.g. in WordPress): the next try fails and the pass is forgotten here.
  st.revoked = true; st.drafts = 1;
  await assert.rejects(tools.deploy_site.execute({ check: false, notes: "", reason: "r" }, {} as any).then((r: any) => { if (!r.ok && !r.needsPerson) throw Object.assign(new Error(r.error), { code: "x" }); return r; }));
  assert.equal(secrets.deployPass(site.id), null);
  ok("a pass the site refuses is forgotten, so the next deploy asks the person");
  st.revoked = false;

  // Stop now in the dialog.
  await deploySite(site, { password: "right", keepPass: "week", by: "Sam" });
  assert.ok(secrets.deployPass(site.id));
  s = await revokeDeployPass(site);
  assert.equal(secrets.deployPass(site.id), null); assert.equal(st.passes[0].state, "revoked"); assert.equal(s.pass, null);
  ok("Stop now revokes on the site and forgets it here");

  console.log(`\nDeploy: ${passed} checks passed`);
} finally { server.close(); }
