/**
 * WordPress inside the chat's Railway sandbox (docs/sandbox-wordpress-plan.md): the image recipe, the second public port,
 * starting and registering the site, and the sandbox host running it next to OpenCode. A fake Railway and a fake sandbox:
 * no network, no account. The real run is `npm run proof -- wpbox`.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

process.env.LC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lc-wpboxrw-"));
for (const k of ["LC_RAILWAY_TOKEN", "LC_RAILWAY_TOKEN_KIND", "LC_RAILWAY_ENVIRONMENT_ID"]) delete process.env[k];
const { wordpressTemplate, WP_CORE_VERSION, WP_SITE_PORT } = await import("../src/wpbox/railwayRecipe.js");
const { startSandboxSite, sandboxWordPressFor, isSandboxWordPressSite, WP_SANDBOX_NOTE, withSandboxSiteUrl, chatModelFor, sandboxEngineModel, sandboxWordPressAvailable, newSandboxWordPressSite, newWebsiteInSandbox } = await import("../src/wpbox/sandboxSite.js");
const { registerWpSite } = await import("../src/wpbox/register.js");
const { RailwaySandboxes, SHELL_TEMPLATE, templateKey, RUN_AS_LC } = await import("../src/shellSandbox/index.js");
const { sandboxOpenCodeHost } = await import("../src/opencode/sandboxHost.js");
const { handleWpboxRoutes } = await import("../src/wpboxRoutes.js");
const { JsonStore } = await import("../src/store.js");
const { secrets } = await import("../src/secrets.js");
type Site = import("../src/types.js").Site;

let passed = 0;
const ok = (n: string) => { passed++; console.log("  ✓ " + n); };
const PLUGIN = { version: "1.5.0", downloadUrl: "https://example.test/updates/livecrafts-1.5.0.zip" };
const DOCKER = path.resolve("docker/wpbox");

console.log("\n1) the image recipe");
{
  const t = wordpressTemplate(PLUGIN);
  const all = t.instructions.join("\n");
  assert.deepEqual(t.instructions.slice(0, SHELL_TEMPLATE.instructions.length), SHELL_TEMPLATE.instructions); ok("starts with every step of the shell image (OpenCode, PHP, wp-cli, Playwright MCP)");
  assert.notEqual(templateKey(t), templateKey(SHELL_TEMPLATE)); ok("is its own image (its own checkpoint name)");
  for (const [file, dest] of [["lc-wp", "/usr/local/bin/lc-wp"], ["lc-elementor-mcp", "/usr/local/bin/lc-elementor-mcp"], ["bake.sh", "/opt/lc/bake.sh"], ["router.php", "/opt/lc/router.php"], ["lc-sandbox.php", "/opt/lc/lc-sandbox.php"], ["wp-config-extra.php", "/opt/lc/wp-config-extra.php"], ["plugins.txt", "/opt/lc/plugins.txt"]]) {
    const step = t.instructions.find((i) => i.includes(`> ${dest}`));
    assert.ok(step, `${file} has a step`);
    const b64 = /echo (\S+) \| base64 -d/.exec(step!)![1];
    assert.equal(Buffer.from(b64, "base64").toString("utf8"), fs.readFileSync(path.join(DOCKER, file), "utf8"), `${file} matches the repo file`);
  }
  ok("the scripts and the plugin list in the image are byte for byte the ones in docker/wpbox (local and Railway cannot drift)");
  for (const slug of ["advanced-custom-fields", "elementor"]) assert.ok(t.instructions.some((i) => new RegExp(`curl -fsSL -o /tmp/extra-plugins/${slug}\\.zip https://downloads\\.wordpress\\.org/plugin/${slug}\\.\\d`).test(i)), slug);
  assert.ok(t.instructions.findIndex((i) => i.includes("/tmp/extra-plugins/elementor.zip")) < t.instructions.indexOf("bash /opt/lc/bake.sh")); ok("ACF and Elementor (pinned versions) are downloaded before the bake, which activates them");
  assert.ok(all.includes(`--version=${WP_CORE_VERSION}`) && all.includes("php-sqlite3") && all.includes("sqlite-database-integration")); ok("WordPress core is pinned; SQLite and its plugin are installed");
  assert.ok(all.includes(PLUGIN.downloadUrl) && all.includes(`# livecrafts ${PLUGIN.version}`)); ok("the Livecrafts plugin comes from the update feed, version in the step");
  assert.notEqual(templateKey(wordpressTemplate({ ...PLUGIN, version: "1.6.0", downloadUrl: "https://example.test/livecrafts-1.6.0.zip" })), templateKey(t)); ok("a new plugin release is a new image");
  const bake = t.instructions.findIndex((i) => i === "bash /opt/lc/bake.sh");
  assert.ok(bake > t.instructions.findIndex((i) => i.includes("lc-plugin.zip")) && bake < t.instructions.findIndex((i) => i.startsWith("rm -rf /tmp/sqlite.zip"))); ok("bake runs after the downloads and before the clean-up");
  const last = t.instructions.at(-1)!;
  assert.ok(last.includes(RUN_AS_LC) && last.includes("wp --path=/site core version") && last.includes("plugin is-active livecrafts") && last.startsWith("set -e")); ok("the last step loads WordPress as the unprivileged user: the build fails if lc cannot use it");
  assert.ok(t.instructions.some((i) => i.includes("mv /opt/site-template /site") && i.includes("chown -R lc:lc /site /state"))); ok("the site is baked at /site and belongs to lc (nothing is copied when a sandbox starts)");
  assert.ok(!t.instructions.some((i) => i.includes("cp -a /opt/site-template"))); ok("no copy step");
  assert.ok(!/(sk-ant|sk-|api[_-]?key|password\s*=)/i.test(all.replace(/BAKED/g, ""))); ok("no secrets in the recipe");
}

console.log("\n2) a second public port");
{
  const calls: any[] = [];
  const f = (async (_u: any, init: any) => {
    const b = JSON.parse(String(init.body)); calls.push(b.variables.input);
    return new Response(JSON.stringify({ data: { sandboxCreate: { id: "sb1", status: "CREATING", domains: [] } } }), { status: 200 });
  }) as typeof fetch;
  const p = new RailwaySandboxes({ token: "t", tokenKind: "project", environmentId: "e", fetch: f });
  await p.create({ publicPort: 4096, extraPublicPorts: [8080] });
  assert.deepEqual(calls[0].publicDomains, [{ port: 4096 }, { port: 8080 }]); assert.equal(calls[0].networkIsolation, "PRIVATE"); ok("OpenCode's port and the site's port both get a public address");
  await p.create({ publicPort: 4096, extraPublicPorts: [4096, 8080] });
  assert.deepEqual(calls[1].publicDomains, [{ port: 4096 }, { port: 8080 }]); ok("a port is never asked for twice");
  await p.create({});
  assert.equal(calls[2].publicDomains, undefined); assert.equal(calls[2].networkIsolation, "ISOLATED"); ok("no ports: still isolated, no public address");
}

// ---- a fake sandbox, store and plugin
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lc-wpboxrw-s-"));
const sites = new JsonStore<Site>(path.join(dir, "sites"));
const CREDS = { user: "lc", adminPassword: "ADMIN-SECRET-123", appPassword: "APP-SECRET-456" };
const BASE = "https://wp-abc.up.railway.app";
const sandbox = { id: "sb1", status: "RUNNING" as const, domains: [{ port: 4096, url: "https://oc-abc.up.railway.app" }, { port: WP_SITE_PORT, url: BASE }] };
function fakeBridge(log: string[]) {
  return () => ({
    ping: async () => { log.push("ping"); return {} as any; },
    connect: async () => { log.push("connect"); return { ok: true, secret: "widget-secret", site: "", version: "1" }; },
    request: async (m: string, route: string, o: any) => { log.push(`${m} ${route}${o?.json?.password ? " pw" : ""}`); return {} as any; },
    createDeployPass: async () => { log.push("deploy-pass"); return { ok: true, token: "tok", pass: { id: 7, expires: new Date(Date.now() + 6e8).toISOString() } } as any; },
  });
}

console.log("\n3) starting the site in a sandbox and registering it");
{
  const execLog: string[] = [];
  const bridgeLog: string[] = [];
  const logs: string[] = [];
  const exec = async (command: string) => {
    execLog.push(command);
    return { exitCode: 0, stdout: JSON.stringify(CREDS), stderr: "", timedOut: false, truncated: false };
  };
  let hits = 0;
  const fetchImpl = (async (u: any) => { hits++; assert.equal(String(u), `${BASE}/wp-login.php`); return new Response("x", { status: hits < 3 ? 502 : 200 }); }) as typeof fetch;
  const r = await startSandboxSite({ sandbox, exec, sites, siteId: "site_wp1", name: "Bakery", fetchImpl, bridge: fakeBridge(bridgeLog), onLog: (l, m) => logs.push(m), limits: { local: 5_000, public: 10_000 } });
  assert.equal(r.url, BASE); assert.equal(hits, 3); ok("waits for the public address to route (two 502s, then 200)");
  assert.equal(execLog.length, 1); ok("one call to the sandbox starts WordPress and waits for it (each call is a round trip)");
  assert.ok(execLog[0].startsWith(RUN_AS_LC) && execLog[0].includes("LC_BOX_URL=") && execLog[0].includes(BASE) && execLog[0].includes("lc-wp up")); ok("starts lc-wp as the unprivileged user with the site's public address");
  assert.ok(execLog[0].includes("127.0.0.1:8080/wp-login.php") && execLog[0].includes("[ -s /state/box.json ]") && execLog[0].includes("cat /state/box.json")); ok("waits inside the sandbox for the site AND its logins, then reads them");
  const site = sites.get("site_wp1")!;
  assert.equal(site.url, BASE); assert.equal(site.username, "lc"); assert.equal(site.appPassword, CREDS.appPassword); assert.equal(site.build?.sandboxId, "wprw:site_wp1"); ok("the site is registered with the public address and the box's logins");
  assert.deepEqual(bridgeLog, ["ping", "connect", "POST livecrafts/v1/build-mode pw", "POST livecrafts/v1/motion", "deploy-pass"]); ok("build mode, motion and a deploy pass are turned on");
  assert.ok(!logs.join(" ").includes(CREDS.adminPassword) && !logs.join(" ").includes(CREDS.appPassword)); ok("no password in the log lines");
  assert.match(logs.at(-1)!, /WordPress ready at https:\/\/wp-abc\.up\.railway\.app in [\d.]+s/); ok("one log line says what was ready and how long it took");

  // the next chat: a new sandbox, a new address, the same site
  const BASE2 = "https://wp-def.up.railway.app";
  const b2: string[] = [];
  await startSandboxSite({ sandbox: { ...sandbox, domains: [{ port: WP_SITE_PORT, url: BASE2 }] }, exec, sites, siteId: "site_wp1", name: "Bakery", fetchImpl: (async () => new Response("x")) as typeof fetch, bridge: fakeBridge(b2), limits: { local: 5_000, public: 5_000 } });
  assert.equal(sites.get("site_wp1")!.url, BASE2); assert.equal(sites.list().length, 1); assert.equal(sites.get("site_wp1")!.createdAt, site.createdAt); ok("next chat: same site, new address, nothing duplicated");
  assert.ok(!b2.includes("deploy-pass")); ok("the deploy pass is not made again while the old one is valid");
}

console.log("\n4) what goes wrong, in plain words");
{
  const bad = (stdout: string) => async () => ({ exitCode: 0, stdout, stderr: "", timedOut: false, truncated: false });
  const base = { sandbox, sites, siteId: "site_x", name: "X", bridge: fakeBridge([]), limits: { local: 1_000, public: 600 } };
  await assert.rejects(() => startSandboxSite({ ...base, sandbox: { ...sandbox, domains: [] }, exec: bad("") }), /without a public address/); ok("no public address for the site: says so");
  await assert.rejects(() => startSandboxSite({ ...base, exec: bad("NOT_READY\nPHP Fatal error: db.php") }), /did not come up: PHP Fatal error: db\.php/); ok("WordPress that never starts: the end of its log is in the error");
  await assert.rejects(() => startSandboxSite({ ...base, exec: bad(JSON.stringify(CREDS)), fetchImpl: (async () => new Response("", { status: 502 })) as typeof fetch }), /public address .* did not answer \(HTTP 502\)/); ok("running inside but not routed: names the address and the last answer");
  await assert.rejects(() => startSandboxSite({ ...base, exec: bad("NOT_READY\nsh: 1: lc-wp: not found") }), /did not come up: sh: 1: lc-wp: not found/); ok("an image without lc-wp (not prepared): clear message");
}

console.log("\n5) the sandbox host runs it next to OpenCode");
{
  const events: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (u: any) => { if (String(u).endsWith("/config")) return new Response("{}", { status: 200 }); return realFetch(u); }) as typeof fetch;
  let ensured = 0, creates: any[] = [];
  const provider: any = {
    name: "fake",
    ensureTemplate: async () => { ensured++; await new Promise((r) => setTimeout(r, 10)); return "key"; },
    create: async (o: any) => { creates.push(o); return { id: "sbx-1", status: "CREATING" }; },
    waitRunning: async () => ({ ...sandbox, id: "sbx-1" }),
    exec: async (_id: string, cmd: string) => { events.push(cmd.includes("opencode") ? "opencode-start" : "other"); return { exitCode: 0, stdout: "started", stderr: "", timedOut: false, truncated: false }; },
    heartbeat: async () => {}, destroy: async () => { events.push("destroy"); },
  };
  const wp = (fail = false) => ({
    template: async () => wordpressTemplate(PLUGIN), port: WP_SITE_PORT,
    start: async (c: any) => { events.push("wp-start"); assert.equal(c.sandbox.id, "sbx-1"); await c.exec("echo hi"); if (fail) throw new Error("WordPress did not come up"); events.push("wp-ready"); },
  });
  try {
    const host = await sandboxOpenCodeHost({ provider, wordpress: wp() })({} as any, "/work");
    assert.equal(creates[0].template.name, "livecrafts-shell-v3-wp"); assert.deepEqual(creates[0].extraPublicPorts, [WP_SITE_PORT]); assert.equal(creates[0].publicPort, 4096); ok("boots the WordPress image with OpenCode's port and the site's port public");
    assert.ok(events.indexOf("wp-start") < events.indexOf("wp-ready") && events.includes("opencode-start")); assert.ok(events.indexOf("wp-ready") >= 0); ok("WordPress and OpenCode both start; the chat waits for both");
    assert.ok(events.indexOf("wp-start") < events.indexOf("opencode-start") + 1); ok("WordPress starts at once, not after OpenCode");
    host.close();
    await sandboxOpenCodeHost({ provider, wordpress: wp() })({} as any, "/work").then((h) => h.close());
    assert.equal(ensured, 1); ok("the image is checked once per process, not per chat");
    events.length = 0;
    await assert.rejects(() => sandboxOpenCodeHost({ provider, wordpress: wp(true) })({} as any, "/work"), /WordPress did not come up/);
    assert.ok(events.includes("destroy")); ok("if WordPress fails the chat fails with its message and the sandbox is destroyed");
    creates = []; ensured = 0;
    await sandboxOpenCodeHost({ provider })({} as any, "/work").then((h) => h.close());
    assert.equal(creates[0].template.name, SHELL_TEMPLATE.name); assert.equal(creates[0].extraPublicPorts, undefined); assert.equal(ensured, 0); ok("without the option nothing changes: the shell image, one public port");
  } finally { globalThis.fetch = realFetch; }
}

console.log("\n6) which sites, which prompt, which routes");
{
  const plain: Site = { id: "s1", name: "A", url: "https://a.test", username: "u", appPassword: "p", createdAt: "" };
  const wpSite: Site = { ...plain, id: "s2", build: { sandboxId: "wprw:s2", since: "" } };
  const local: Site = { ...plain, id: "s3", build: { sandboxId: "box:wp-1", since: "" } };
  assert.equal(isSandboxWordPressSite(plain), false); assert.equal(isSandboxWordPressSite(local), false); assert.equal(isSandboxWordPressSite(wpSite), true); ok("only wprw: sites start a WordPress in the sandbox (not ordinary sites, not local boxes)");
  assert.equal(sandboxWordPressFor(plain, sites), undefined); assert.equal(sandboxWordPressFor(wpSite, sites)?.port, WP_SITE_PORT); ok("an ordinary site gets no WordPress option");
  assert.ok(/Do NOT install or download WordPress/.test(WP_SANDBOX_NOTE) && /lc-wp wp/.test(WP_SANDBOX_NOTE) && /livecraft_\*/.test(WP_SANDBOX_NOTE)); ok("the agent is told: it is already there, do not install it, here is wp-cli, use livecraft_* tools");

  const sent: { status: number; body: any }[] = [];
  const ctx = (route: string, body: any = {}) => ({
    req: { method: route.split(" ")[0] } as any, res: {} as any, url: new URL(`http://x${route.split(" ")[1]}`), route, caller: { via: "admin" } as any, bearer: "", sites, runner: {} as any,
    send: (_r: any, status: number, b: any) => sent.push({ status, body: b }), readJson: async () => body, readBody: async () => Buffer.alloc(0),
  });
  assert.equal(await handleWpboxRoutes(ctx("POST /wpbox/railway", { name: "Bakery" })), true);
  assert.equal(sent.at(-1)!.status, 400); assert.match(sent.at(-1)!.body.error, /Railway sandboxes are not set up/); ok("without Railway set up: a clear message, no site made");
  secrets.setShellSandboxSettings({ railwayToken: "t", railwayTokenKind: "project", railwayEnvironmentId: "e" });
  const before = sites.list().length;
  await handleWpboxRoutes(ctx("POST /wpbox/railway", { name: "Bakery" }));
  const made = sent.at(-1)!;
  assert.equal(made.status, 201); const s = sites.get(made.body.site.id)!;
  assert.equal(sites.list().length, before + 1); assert.equal(s.name, "Bakery"); assert.equal(s.build?.sandboxId, `wprw:${s.id}`); assert.ok(isSandboxWordPressSite(s)); ok("POST /wpbox/railway makes a sandbox-WordPress site");
  assert.ok(!JSON.stringify(made.body).includes("pending")); ok("the answer carries no placeholder password");
}

console.log("\n6b) the prompt and the pane follow the new address");
{
  const OLD = "https://wp-old.up.railway.app", NEW = "https://wp-new.up.railway.app";
  const sys = `Site "Bakery" (${OLD}/). Pages: ${OLD}/about` + WP_SANDBOX_NOTE;
  const out = withSandboxSiteUrl(sys, OLD + "/", NEW);
  assert.ok(!out.includes(OLD) && !out.includes("{SITE_URL}") && out.includes(`${NEW}/about`) && out.includes(`FIRST open ${NEW} in your browser`)); ok("every old address is replaced and the note names the real one");
  assert.ok(/ACF/.test(WP_SANDBOX_NOTE) && /Elementor/.test(WP_SANDBOX_NOTE) && /steel_browser_navigate/.test(WP_SANDBOX_NOTE) && /Browser pane/.test(WP_SANDBOX_NOTE)); ok("the agent is told ACF and Elementor are active and to open the site in its browser (the pane shows it)");
  const wpSite: Site = { id: "s9", name: "B", url: "https://sandbox-pending.invalid", username: "u", appPassword: "p", createdAt: "", build: { sandboxId: "wprw:s9", since: "" } };
  const ready: string[] = [];
  const opt = sandboxWordPressFor(wpSite, sites, undefined, (url) => ready.push(url), { fetchImpl: (async () => new Response("ok")) as typeof fetch, bridge: fakeBridge([]), limits: { local: 2_000, public: 2_000 } })!;
  await opt.start({ sandbox, exec: async () => ({ exitCode: 0, stdout: JSON.stringify(CREDS), stderr: "", timedOut: false, truncated: false }) });
  assert.deepEqual(ready, [BASE]); assert.equal(sites.get("s9")?.url, BASE); ok("once registered, onReady gets the new address (the chat's site_ready event, the app reloads the site)");
}

console.log("\n6c) the engine sends the prompt as it is once the host is up");
{
  const { runOpenCode } = await import("../src/opencode/engine.js");
  const { fakeOpenCode } = await import("./fakeOpenCode.js");
  const oc = fakeOpenCode();
  let seen = "";
  const order: string[] = [];
  oc.setScript(async (api) => { seen = api.system; await api.say("ok"); });
  const host: typeof oc.host = async (c, d) => { order.push("host"); return oc.host(c, d); };
  await runOpenCode({ model: "opencode:openai/gpt-x", system: "site at {SITE_URL}", prompt: "hi", mcpUrl: "http://127.0.0.1:1/mcp", mcpHeaders: {},
    abortSignal: AbortSignal.timeout(20_000), startHost: host, refreshSystem: async (sys) => { order.push("refresh"); return sys.replace("{SITE_URL}", "https://wp-new.up.railway.app"); } });
  assert.deepEqual(order, ["host", "refresh"]); assert.equal(seen, "site at https://wp-new.up.railway.app"); ok("refreshSystem runs after the host (and its WordPress) is up, and OpenCode gets its result");
}

console.log("\n6d) the box sets itself up: one check instead of five calls");
{
  const log: string[] = [];
  const pass = { token: "lcdp_x", id: 3, expires: new Date(Date.now() + 6 * 864e5).toISOString() };
  const r = await registerWpSite({ sites, siteId: "site_prep", name: "Prep", url: "https://wp-p.up.railway.app", user: "lc", appPassword: "a", adminPassword: "b", sandboxId: "wprw:site_prep",
    bridge: fakeBridge(log), prepared: { secret: "s".repeat(64), deployPass: pass } });
  assert.deepEqual(log, ["ping"]); ok("with the box's own setup only the logins are checked (no connect, build mode, motion or deploy-pass calls)");
  assert.equal(secrets.siteSecret(r.site.id), "s".repeat(64)); assert.equal(secrets.deployPass(r.site.id)?.token, "lcdp_x"); ok("the widget secret and deploy pass the box made are saved");
  const log2: string[] = [];
  await registerWpSite({ sites, siteId: "site_prep2", name: "Old", url: "http://127.0.0.1:9", user: "lc", appPassword: "a", adminPassword: "b", sandboxId: "box:old",
    bridge: fakeBridge(log2), prepared: { secret: "t".repeat(64), deployPass: { ...pass, expires: "2020-01-01T00:00:00Z" } } });
  assert.equal(secrets.deployPass("site_prep2"), null); ok("an expired pass from an old box.json is not saved");
  const lc = fs.readFileSync(path.resolve("docker/wpbox/lc-wp"), "utf8");
  assert.ok(lc.includes("livecrafts_secret(true)") && lc.includes("livecrafts_build_set(720") && lc.includes("livecrafts_motion_save(") && lc.indexOf("wp_set_password") < lc.indexOf("livecrafts_pass_create")); ok("lc-wp makes a fresh secret, build mode, motion, and the pass after the password it is tied to");
}

console.log("\n6e) the site is kept between messages and chats");
{
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (u: any) => (String(u).endsWith("/config") ? new Response("{}") : realFetch(u))) as typeof fetch;
  const calls: string[] = [];
  const disks = new Map<string, boolean>();
  let failDiskBoot = false;
  const provider: any = {
    name: "fake",
    ensureTemplate: async () => "img",
    create: async (o: any) => { if (o.disk && failDiskBoot) throw new Error("checkpoint not found"); calls.push(o.disk ? `create:disk=${o.disk}` : "create:image"); return { id: "sb-" + calls.length, status: "CREATING" }; },
    waitRunning: async (id: string) => ({ ...sandbox, id }),
    exec: async () => ({ exitCode: 0, stdout: "started", stderr: "", timedOut: false, truncated: false }),
    heartbeat: async () => {},
    destroy: async (id: string) => { calls.push(`destroy:${id}`); },
    saveDisk: async (id: string, name: string) => { await new Promise((r) => setTimeout(r, 30)); disks.set(name, true); calls.push(`save:${id}`); },
    deleteDisk: async (name: string) => { disks.delete(name); calls.push(`delete:${name.slice(0, 12)}`); },
  };
  let disk: string | undefined;
  const wp = (up = true, key = "site_k1") => ({ template: async () => wordpressTemplate(PLUGIN), port: WP_SITE_PORT,
    start: async () => { if (!up) throw new Error("WordPress did not come up"); },
    keep: { key, disk: () => disk, saved: (n: string) => { disk = n; } } });
  const keepIdle = process.env.LC_SITE_BOX_IDLE_MS;
  process.env.LC_SITE_BOX_IDLE_MS = "150"; // the site's sandbox stops 150 ms after its last chat or visit
  const stopped = async (id: string) => { for (let i = 0; i < 60 && !calls.includes(`destroy:${id}`); i++) await new Promise((r) => setTimeout(r, 25)); };
  try {
    const h1 = await sandboxOpenCodeHost({ provider, wordpress: wp() })({} as any, "/work");
    assert.equal(calls[0], "create:image"); ok("first chat: the site starts from the image");
    h1.close();
    const h1b = await sandboxOpenCodeHost({ provider, wordpress: wp() })({} as any, "/work");
    assert.equal(calls.filter((c) => c.startsWith("create:")).length, 1); ok("the next message, right after: the same sandbox, nothing saved or stopped");
    h1b.close();
    await stopped("sb-1");
    assert.ok(calls.indexOf("save:sb-1") >= 0 && calls.indexOf("destroy:sb-1") > calls.indexOf("save:sb-1")); ok("idle: the disk is saved first, then the sandbox is destroyed");
    const h2 = await sandboxOpenCodeHost({ provider, wordpress: wp() })({} as any, "/work");
    assert.ok(disk && /^lc-site-site-k1-[a-z0-9]+$/.test(disk) && calls.includes(`create:disk=${disk}`)); ok("the next chat boots from the saved disk");
    const first = disk!;
    h2.close();
    await stopped(calls.find((c) => c.startsWith("create:disk=")) ? `sb-${calls.findIndex((c) => c.startsWith("create:disk=")) + 1}` : "");
    for (let i = 0; i < 20 && disk === first; i++) await new Promise((r) => setTimeout(r, 25));
    assert.notEqual(disk, first); assert.ok(!disks.has(first) && disks.has(disk!)); ok("each save replaces the site's last disk (the old one is deleted)");
    failDiskBoot = true; calls.length = 0;
    const h3 = await sandboxOpenCodeHost({ provider, wordpress: wp() })({} as any, "/work");
    assert.equal(calls[0], "create:image"); ok("a saved disk that is gone: a fresh WordPress, with a warning, not a failed chat");
    failDiskBoot = false; calls.length = 0;
    await assert.rejects(() => sandboxOpenCodeHost({ provider, wordpress: wp(false, "site_k2") })({} as any, "/work"));
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(!calls.some((c) => c.startsWith("save:"))); ok("a site whose WordPress never came up saves nothing (the last good disk stays)");
    h3.close(); await new Promise((r) => setTimeout(r, 400));
  } finally { globalThis.fetch = realFetch; if (keepIdle === undefined) delete process.env.LC_SITE_BOX_IDLE_MS; else process.env.LC_SITE_BOX_IDLE_MS = keepIdle; }
}

console.log("\n6f) which chats run in the sandbox, on which model");
{
  assert.equal(sandboxEngineModel("gpt-5.5"), "opencode:openai/gpt-5.5"); assert.equal(sandboxEngineModel("anthropic:claude-sonnet-5-5"), "opencode:anthropic/claude-sonnet-5-5");
  assert.equal(sandboxEngineModel("opencode:openai/gpt-5.4-mini"), "opencode:openai/gpt-5.4-mini"); assert.equal(sandboxEngineModel("google:gemini-3.5-flash"), null); ok("the person's model runs as the sandbox agent when the relay can reach its provider");
  const plain: Site = { id: "p1", name: "A", url: "https://a.test", username: "u", appPassword: "p", createdAt: "" };
  assert.equal(chatModelFor(plain, "gpt-5.5"), "gpt-5.5"); ok("ordinary sites keep their model and engine");
  const made = newSandboxWordPressSite(sites);
  assert.ok(isSandboxWordPressSite(made) && made.name === "New website" && sites.get(made.id)); ok("a New website chat's site is a sandbox WordPress site");
  assert.equal(sandboxWordPressAvailable(), false); // Railway saved above, but no public https address yet
  assert.throws(() => chatModelFor(made, "gpt-5.5"), /sandboxes are not set up on this server/); ok("without the server's public address: a plain message instead of a broken chat");
  secrets.setShellSandboxSettings({ publicUrl: "https://livecrafts-staging.example.test" });
  assert.equal(sandboxWordPressAvailable(), true); assert.equal(chatModelFor(made, "gpt-5.5"), "opencode:openai/gpt-5.5"); ok("set up: a sandbox WordPress site always runs as the sandbox coding agent");
  assert.ok(newWebsiteInSandbox("gpt-5.5") && newWebsiteInSandbox("claudecli:sonnet") && newWebsiteInSandbox("claudecode:opus")); ok("a new-website chat gets a sandbox website on an API model and on a Claude Code model (Claude CLI · sonnet)");
  assert.ok(newWebsiteInSandbox("codexcli:default"));
  assert.equal(chatModelFor(made, "codexcli:default"), "codexcli:default");
  assert.throws(() => chatModelFor(made, "google:gemini-3.5-flash"), /cannot run there\. Pick an OpenAI, Anthropic/); ok("a model the sandbox cannot run: says which ones can");
}

secrets.setShellSandboxSettings({ sandboxAgent: "claude-code" });
const existingSandbox = newSandboxWordPressSite(sites);
assert.equal(chatModelFor(existingSandbox, "claudecli:sonnet"), "claudecode:sonnet");
assert.equal(chatModelFor(existingSandbox, "codexcli:default"), "codexcli:default");
assert.equal(chatModelFor(existingSandbox, "codexcli:gpt-5.5"), "codexcli:gpt-5.5");
ok("switching an existing Claude sandbox to Codex default or an explicit Codex model preserves the selection");
secrets.setShellSandboxSettings({ sandboxAgent: "opencode" });
console.log("\n7) registering is shared with local boxes");
{
  const log: string[] = [];
  const r = await registerWpSite({ sites, name: "Local", url: "http://127.0.0.1:1234", user: "lc", appPassword: "a", adminPassword: "b", sandboxId: "box:x", bridge: fakeBridge(log) });
  assert.equal(r.site.build?.sandboxId, "box:x"); assert.equal(sites.get(r.site.id)!.url, "http://127.0.0.1:1234"); ok("a local box registers through the same function");
  await assert.rejects(() => registerWpSite({ sites, name: "Bad", url: "http://127.0.0.1:1", user: "lc", appPassword: "a", adminPassword: "b", sandboxId: "box:y", bridge: () => ({ ...fakeBridge([])(), ping: async () => { throw new Error("401"); } }) as any }), /401/);
  assert.equal(sites.list().filter((s) => s.name === "Bad").length, 0); ok("logins that do not work: nothing is saved");
}

console.log(`\n${passed} wpbox-railway checks passed.`);
