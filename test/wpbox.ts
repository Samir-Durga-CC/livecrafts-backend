/**
 * WordPress boxes (docs/sandbox-wordpress-plan.md): the launcher against a fake Docker and a fake box, the image recipe,
 * and the files that go into the image. No Docker, no network. LC_WPBOX_REAL=1 also starts a real box (needs Docker).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

process.env.LC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lc-wpbox-"));
const { WpBoxes, WpBoxError, IMAGE_REPO } = await import("../src/wpbox/index.js");
type Exec = import("../src/wpbox/index.js").Exec;

let passed = 0;
const ok = (n: string) => { passed++; console.log("  ✓ " + n); };

// ---- a plugin folder and a fake Docker
const root = fs.mkdtempSync(path.join(os.tmpdir(), "lc-wpbox-t-"));
const pluginDir = path.join(root, "livecrafts");
fs.mkdirSync(path.join(pluginDir, "includes"), { recursive: true });
fs.writeFileSync(path.join(pluginDir, "livecrafts.php"), "<?php // v1");
fs.writeFileSync(path.join(pluginDir, "includes", "a.php"), "<?php");

interface Fake { calls: string[][]; containers: Map<string, { running: boolean; image: string; port: number }>; builds: number; dockerUp: boolean; }
function fakeDocker(dataDir: string): { exec: Exec; fake: Fake; fetchImpl: typeof fetch } {
  const fake: Fake = { calls: [], containers: new Map(), builds: 0, dockerUp: true };
  const images = new Set<string>();
  const exec: Exec = async (cmd, args) => {
    assert.equal(cmd, "docker");
    fake.calls.push(args);
    const [a, b] = args;
    if (!fake.dockerUp) return { code: 1, stdout: "", stderr: "Cannot connect to the Docker daemon" };
    if (a === "version") return { code: 0, stdout: "29.0.0\n", stderr: "" };
    if (a === "image" && b === "inspect") return { code: images.has(args[2]) ? 0 : 1, stdout: "", stderr: "" };
    if (a === "build") { fake.builds++; images.add(args[args.indexOf("-t") + 1]); return { code: 0, stdout: "sha256:x", stderr: "" }; }
    if (a === "inspect") {
      const c = fake.containers.get(args[1]);
      if (!c) return { code: 1, stdout: "", stderr: "No such object" };
      return { code: 0, stdout: args.includes("{{.Config.Image}}") ? c.image : String(c.running), stderr: "" };
    }
    if (a === "run") {
      const name = args[args.indexOf("--name") + 1];
      const pub = args[args.indexOf("-p") + 1]; // 127.0.0.1:PORT:8080
      const id = name.replace(/^lcbox-/, "");
      // what the real container does on its first start: its own logins in the state folder
      const st = args[args.indexOf("-v", args.indexOf("-v") + 1) + 1].split(":")[0];
      fs.writeFileSync(path.join(st, "box.json"), JSON.stringify({ user: "lc", adminPassword: `admin-${id}`, appPassword: `app-${id}` }));
      fake.containers.set(name, { running: true, image: args.at(-1)!, port: Number(pub.split(":")[1]) });
      return { code: 0, stdout: "cid", stderr: "" };
    }
    if (a === "rm") { fake.containers.delete(args.at(-1)!); return { code: 0, stdout: "", stderr: "" }; }
    if (a === "stop") { const c = fake.containers.get(args.at(-1)!); if (c) c.running = false; return { code: 0, stdout: "", stderr: "" }; }
    if (a === "logs") return { code: 0, stdout: "lc-wp: boom", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  // the box answers its login page once its container runs; the downloads are tiny fakes
  const downloads: string[] = [];
  (fake as any).downloads = downloads;
  const fetchImpl = (async (url: any) => {
    const u = String(url);
    if (u.endsWith("wp-cli.phar")) return new Response(Buffer.alloc(1_100_000, 1));
    if (u.endsWith("sqlite-database-integration.latest-stable.zip") || u.startsWith("https://downloads.wordpress.org/plugin/") || u.startsWith("https://downloads.wordpress.org/theme/")) { downloads.push(u); return new Response(Buffer.concat([Buffer.from("PK"), Buffer.alloc(20_000)])); }
    const port = Number(new URL(u).port);
    const up = [...fake.containers.values()].some((c) => c.running && c.port === port);
    return new Response("<form id=loginform>", { status: up ? 200 : 502 });
  }) as typeof fetch;
  return { exec, fake, fetchImpl };
}

// ---- 1. the image
{
  const d = fakeDocker(root);
  const boxes = new WpBoxes({ dataDir: root, pluginDir, exec: d.exec, fetchImpl: d.fetchImpl });
  const t1 = boxes.imageTag();
  assert.match(t1, new RegExp(`^${IMAGE_REPO}:[0-9a-f]{12}$`)); ok("the image tag is a 12-character hash");
  assert.equal(boxes.imageTag(), t1); ok("the same files give the same tag");
  fs.writeFileSync(path.join(pluginDir, "includes", "a.php"), "<?php // changed");
  const t2 = boxes.imageTag();
  assert.notEqual(t2, t1); ok("a changed plugin file is a new image");
  fs.mkdirSync(path.join(pluginDir, ".git")); fs.writeFileSync(path.join(pluginDir, ".git", "x"), "1");
  assert.equal(boxes.imageTag(), t2); ok(".git does not change the tag");
  const tag = await boxes.ensureImage();
  await boxes.ensureImage();
  assert.equal(tag, t2); assert.equal(d.fake.builds, 1); ok("the image is built once, then reused");
  const [a, b] = await Promise.all([boxes.ensureImage(), boxes.ensureImage()]);
  assert.equal(a, b); ok("two callers at the same time share one build");
}

// ---- 2. not ready
{
  const d = fakeDocker(root);
  d.fake.dockerUp = false;
  const boxes = new WpBoxes({ dataDir: root, pluginDir, exec: d.exec, fetchImpl: d.fetchImpl });
  assert.equal((await boxes.ready()).ok, false);
  await assert.rejects(() => boxes.start({}), (e: Error) => e instanceof WpBoxError && /Docker is not running/.test(e.message));
  ok("without Docker: a plain message, no crash");
  d.fake.dockerUp = true;
  const none = new WpBoxes({ dataDir: root, pluginDir: path.join(root, "nope"), exec: d.exec, fetchImpl: d.fetchImpl });
  assert.match((await none.ready()).error ?? "", /plugin folder was not found/); ok("without the plugin folder: says where it looked");
}

// ---- 3. start, stop, start again
{
  const dataDir = fs.mkdtempSync(path.join(root, "data-"));
  const d = fakeDocker(dataDir);
  const boxes = new WpBoxes({ dataDir, pluginDir, exec: d.exec, fetchImpl: d.fetchImpl });
  const s = await boxes.start({ id: "demo", name: "Bakery" });
  assert.equal(s.box.status, "running"); assert.match(s.box.url, /^http:\/\/127\.0\.0\.1:\d+$/); assert.equal(s.box.name, "Bakery");
  ok("a new box starts and answers on a 127.0.0.1 port");
  const run = d.fake.calls.find((c) => c[0] === "run")!;
  const has = (...f: string[]) => f.every((x) => run.includes(x));
  assert.ok(has("--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--memory", "--pids-limit")); ok("runs with no capabilities, no new privileges, memory and process limits");
  assert.ok(run[run.indexOf("-p") + 1].startsWith("127.0.0.1:")); ok("the port is published on localhost only");
  if (process.getuid) { assert.equal(run[run.indexOf("--user") + 1], `${process.getuid()}:${process.getgid!()}`); ok("runs as the calling user (files in data/ belong to them)"); }
  assert.deepEqual({ ...s.creds }, { user: "lc", adminPassword: "admin-demo", appPassword: "app-demo" }); ok("logins come from the box's own state folder");
  const shown = JSON.stringify(await boxes.list());
  assert.ok(!/admin-demo|app-demo/.test(shown)); ok("listing boxes never carries a password");

  const before = d.fake.calls.filter((c) => c[0] === "run").length;
  const again = await boxes.start({ id: "demo" });
  assert.equal(d.fake.calls.filter((c) => c[0] === "run").length, before); assert.equal(again.box.port, s.box.port); ok("starting a running box does nothing new");

  await boxes.stop("demo");
  assert.equal((await boxes.info("demo"))!.status, "stopped"); ok("stop keeps the box");
  const back = await boxes.start({ id: "demo" });
  assert.equal(back.box.status, "running"); assert.equal(back.box.port, s.box.port); assert.equal(back.box.name, "Bakery");
  ok("start again: same name and same port");
  assert.equal(d.fake.builds, 1); ok("start again does not build again (the image is cached)");

  // a plugin change = a new image: the running box is recreated on the same folders
  fs.writeFileSync(path.join(pluginDir, "livecrafts.php"), "<?php // v2");
  const rmBefore = d.fake.calls.filter((c) => c[0] === "rm").length;
  const upd = await boxes.start({ id: "demo" });
  assert.equal(upd.box.status, "running"); assert.equal(d.fake.builds, 2);
  assert.ok(d.fake.calls.filter((c) => c[0] === "rm").length > rmBefore);
  assert.equal(upd.creds.appPassword, "app-demo"); ok("a changed plugin builds a new image and recreates the container on the same files");

  const second = await boxes.start({ name: "Other" });
  assert.notEqual(second.box.id, "demo"); assert.notEqual(second.box.port, s.box.port); ok("a second box gets its own id and port");
  assert.equal((await boxes.list()).length, 2); ok("both boxes are listed");

  await boxes.remove("demo", true);
  assert.equal(fs.existsSync(path.join(dataDir, "wpbox", "demo")), false); ok("remove with data deletes the box's folder");
  await assert.rejects(() => boxes.stop("demo"), /Unknown box/); ok("an unknown box is refused");
  await assert.rejects(() => boxes.start({ id: "../etc" }), /lower-case letters/); ok("box ids cannot climb out of the folder");
}

// ---- 4. a box that does not come up
{
  const dataDir = fs.mkdtempSync(path.join(root, "data-"));
  const d = fakeDocker(dataDir);
  const boxes = new WpBoxes({ dataDir, pluginDir, exec: async (c, a, o) => { const r = await d.exec(c, a, o); if (a[0] === "run") d.fake.containers.get(a[a.indexOf("--name") + 1])!.running = false; return r; }, fetchImpl: d.fetchImpl });
  await assert.rejects(() => boxes.start({ id: "dead" }), (e: Error) => /did not come up/.test(e.message) && /lc-wp: boom/.test(e.message));
  ok("a container that exits is reported with its last log lines, not a 90-second wait");
}

// ---- 5. the files that go into the image
{
  const dir = path.resolve("docker/wpbox");
  const read = (f: string) => fs.readFileSync(path.join(dir, f), "utf8");
  const docker = read("Dockerfile"), bake = read("bake.sh"), router = read("router.php"), lc = read("lc-wp"), cfg = read("wp-config-extra.php"), mu = read("lc-sandbox.php");
  { const { bakedPlugins } = await import("../src/wpbox/plugins.js"); const list = bakedPlugins();
    assert.deepEqual(list.map((p) => `${p.kind}:${p.slug}`), ["plugin:advanced-custom-fields", "plugin:elementor", "theme:astra"]); assert.ok(list.every((p) => /^\d/.test(p.version) && p.url.endsWith(`/${p.kind}/${p.slug}.${p.version}.zip`)));
    assert.deepEqual(list.map((p) => p.file), ["advanced-custom-fields.zip", "elementor.zip", "astra.theme.zip"]);
    assert.ok(docker.includes("COPY extra-plugins/ /tmp/extra-plugins/") && docker.includes("plugins.txt /opt/lc/")); 
    const bake = fs.readFileSync(path.resolve("docker/wpbox/bake.sh"), "utf8");
    assert.ok(bake.includes("/opt/lc/plugins.txt") && bake.includes("plugin activate $SLUGS") && bake.includes("plugin is-active")); }
    assert.ok(bake.includes('$1 != "theme"') && bake.includes('theme activate "$THEME"'));
  ok("ACF and Elementor (plugins) and Astra (theme) are baked in from plugins.txt (pinned versions), activated, and the build fails if one is not active");
  { const lcwp = fs.readFileSync(path.resolve("docker/wpbox/lc-wp"), "utf8"); assert.ok(lcwp.includes("--skip-themes --skip-plugins=elementor,advanced-custom-fields eval") && !lcwp.includes("application-password create")); }
  ok("a box's logins are made in one wp-cli start without loading plugins (fast even with Elementor)");
  assert.ok(/^FROM wordpress:php/m.test(docker) && docker.includes("COPY wp-cli.phar") && !/curl|wget/.test(docker.replace(/^#.*$/gm, ""))); ok("the image downloads nothing itself (the host does, the build network cannot always do TLS)");
  assert.ok(bake.includes("/site") && bake.includes("chmod -R a+rX /site") && bake.indexOf("chmod -R a+rX") < bake.indexOf("mv /site /opt/site-template")); ok("the template is readable by a non-root user (SQLite's folder is created 0700)");
  assert.ok(bake.includes("livecrafts_install")); ok("the build fails if the plugin does not load on SQLite");
  assert.ok(/wp-content\\?\/database/.test(router) && /wp-config/.test(router) && router.includes("403")); ok("the router hides the database file and wp-config.php (php -S ignores .htaccess)");
  assert.ok(cfg.includes("HTTP_HOST") && cfg.includes("WP_HOME")); ok("the site's address follows the address it is opened on, so one image fits every port");
  assert.ok(mu.includes("wp_is_application_passwords_available") && mu.includes("PHP_AUTH_USER")); ok("the app-password fix for php -S is in the image");
  assert.ok(lc.includes("PHP_CLI_SERVER_WORKERS") && lc.includes("/state/box.json") === false && lc.includes('STATE=/state') && lc.includes("umask 077")); ok("lc-wp serves with workers and keeps the logins private (mode 600, outside the web root)");
}

// ---- 6. optional: a real box
if (process.env.LC_WPBOX_REAL === "1") {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lc-wpbox-real-"));
  const boxes = new WpBoxes({ dataDir });
  const r = await boxes.ready();
  assert.ok(r.ok, r.error ?? "Docker is not ready");
  const s = await boxes.start({ id: "realtest", onLog: console.log });
  try {
    const home = await (await fetch(`${s.box.url}/`)).text();
    assert.ok(/<title>/.test(home)); ok(`real box answered in ${s.ms.boot} ms (image ${s.ms.image} ms)`);
    const ping: any = await (await fetch(`${s.box.url}/wp-json/livecrafts/v1/ping`, { headers: { Authorization: "Basic " + Buffer.from(`lc:${s.creds.appPassword}`).toString("base64") } })).json();
    assert.equal(ping.ok, true); ok("the real box's plugin answers /ping with its app password");
    assert.equal((await fetch(`${s.box.url}/wp-content/database/.ht.sqlite`)).status, 403); ok("the real box does not serve its database file");
  } finally { await boxes.remove("realtest", true); }
}

console.log(`\n${passed} wpbox checks passed.`);
