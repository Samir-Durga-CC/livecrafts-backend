/**
 * Shell sandboxes, phase 1 (docs/architecture.md §4.C2): the Railway client against a fake Railway GraphQL API, the
 * settings (token never shown), and the template recipe. No network.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

process.env.LC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lc-shellsb-"));
for (const k of ["LC_RAILWAY_TOKEN", "LC_RAILWAY_TOKEN_KIND", "LC_RAILWAY_ENVIRONMENT_ID"]) delete process.env[k];
const { RailwaySandboxes, RailwayError, SHELL_TEMPLATE, OPENCODE_VERSION, RUN_AS_LC, shQuote, templateKey, shellSandboxProvider, shellSandboxStatus } =
  await import("../src/shellSandbox/index.js");
const { secrets } = await import("../src/secrets.js");

let passed = 0;
const ok = (n: string) => { passed++; console.log("  ✓ " + n); };
const TOKEN = "rw-test-token-0123456789abcdef";
const ENV = "env-123";

// ---- a fake Railway: answers by the operation's root field, records every request
interface Call { op: string; vars: any; headers: Record<string, string> }
function fakeRailway(handlers: Record<string, (vars: any) => any>) {
  const calls: Call[] = [];
  const f = (async (_url: any, init: any) => {
    const body = JSON.parse(String(init.body));
    const op = /\{\s*(\w+)\s*\(/.exec(body.query)?.[1] ?? "?";
    const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
    calls.push({ op, vars: body.variables, headers });
    const h = handlers[op];
    if (!h) return new Response(JSON.stringify({ errors: [{ message: `no fake for ${op}` }] }), { status: 200 });
    const out = h(body.variables);
    if (out instanceof Response) return out;
    return new Response(JSON.stringify({ data: { [op]: out } }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetch: f, calls };
}
const node = (id: string, status: string, extra: Record<string, unknown> = {}) =>
  ({ id, status, region: "us-east4", createdAt: "2026-12-13T00:00:00Z", idleTimeoutMinutes: 5, failureReason: null, ...extra });

console.log("\n1) create: isolated, template, variables, auth");
{
  const rw = fakeRailway({ sandboxCreate: () => node("sb1", "CREATING") });
  const p = new RailwaySandboxes({ token: TOKEN, tokenKind: "project", environmentId: ENV, fetch: rw.fetch });
  const s = await p.create({ template: SHELL_TEMPLATE, variables: { LC_JOB: "job_1" }, idleTimeoutMinutes: 5, cpu: 1, memoryGB: 1 });
  assert.equal(s.id, "sb1"); assert.equal(s.status, "CREATING");
  const input = rw.calls[0].vars.input;
  assert.equal(input.environmentId, ENV);
  assert.equal(input.networkIsolation, "ISOLATED"); ok("always ISOLATED (never the project's private network)");
  assert.equal(input.publicDomains, undefined); ok("no public domains asked for");
  assert.deepEqual(input.template, { name: templateKey(SHELL_TEMPLATE) }); ok("boots from the recipe's checkpoint");
  assert.deepEqual(input.variables, { LC_JOB: "job_1" }); assert.equal(input.idleTimeoutMinutes, 5);
  assert.deepEqual(input.resources, { cpu: 1, memoryGB: 1 }); ok("variables, idle timeout and resources passed through");
  assert.equal(rw.calls[0].headers["project-access-token"], TOKEN); assert.equal(rw.calls[0].headers.authorization, undefined);
  ok("project token goes in Project-Access-Token");
  const rw2 = fakeRailway({ sandboxCreate: () => node("sb2", "CREATING") });
  await new RailwaySandboxes({ token: TOKEN, tokenKind: "account", environmentId: ENV, fetch: rw2.fetch }).create({});
  assert.equal(rw2.calls[0].headers.authorization, `Bearer ${TOKEN}`); assert.equal(rw2.calls[0].vars.input.template, undefined);
  ok("account token goes in Authorization: Bearer; no template when none given");
}

console.log("\n2) waitRunning");
{
  let n = 0;
  const rw = fakeRailway({ sandbox: () => node("sb1", ++n < 3 ? "CREATING" : "RUNNING") });
  const p = new RailwaySandboxes({ token: TOKEN, tokenKind: "project", environmentId: ENV, fetch: rw.fetch });
  const s = await p.waitRunning("sb1", 10_000);
  assert.equal(s.status, "RUNNING"); assert.equal(rw.calls.length, 3); ok("polls until RUNNING");
  const failed = new RailwaySandboxes({ token: TOKEN, tokenKind: "project", environmentId: ENV,
    fetch: fakeRailway({ sandbox: () => node("sb1", "FAILED", { failureReason: "IMAGE_NOT_FOUND" }) }).fetch });
  await assert.rejects(failed.waitRunning("sb1"), /failed to start \(IMAGE_NOT_FOUND\)/); ok("FAILED throws with the reason");
  const gone = new RailwaySandboxes({ token: TOKEN, tokenKind: "project", environmentId: ENV, fetch: fakeRailway({ sandbox: () => null }).fetch });
  await assert.rejects(gone.waitRunning("sb1"), /does not exist/); ok("a missing sandbox throws");
  const slow = new RailwaySandboxes({ token: TOKEN, tokenKind: "project", environmentId: ENV, fetch: fakeRailway({ sandbox: () => node("sb1", "CREATING") }).fetch });
  await assert.rejects(slow.waitRunning("sb1", 300), /did not start within/); ok("gives up after the time limit");
}

console.log("\n3) exec, heartbeat, destroy, list");
{
  const rw = fakeRailway({
    sandboxExec: (v) => ({ exitCode: 0, stdout: `ran: ${v.command}`, stderr: "", timedOut: false, truncated: false }),
    sandboxHeartbeat: () => ({ id: "sb1" }),
    sandboxDestroy: () => ({ id: "sb1" }),
    sandboxes: () => ({ edges: [{ node: node("a", "RUNNING") }, { node: node("b", "CREATING") }] }),
  });
  const p = new RailwaySandboxes({ token: TOKEN, tokenKind: "project", environmentId: ENV, fetch: rw.fetch });
  const r = await p.exec("sb1", `echo ${shQuote("it's")}`, 20);
  assert.equal(r.exitCode, 0); assert.equal(r.stdout, `ran: echo 'it'\\''s'`);
  assert.equal(rw.calls[0].vars.timeoutSec, 20); assert.equal(rw.calls[0].vars.id, "sb1"); assert.equal(rw.calls[0].vars.environmentId, ENV);
  ok("exec sends the command and time limit, returns exit code and output");
  await p.heartbeat("sb1"); await p.destroy("sb1");
  assert.deepEqual(rw.calls.slice(1).map((c) => c.op), ["sandboxHeartbeat", "sandboxDestroy"]); ok("heartbeat and destroy");
  assert.deepEqual((await p.listActive()).map((s) => s.id), ["a", "b"]);
  assert.equal(rw.calls.at(-1)!.op, "sandboxes"); ok("listActive reads the connection's nodes");
}

console.log("\n4) templates (checkpoints)");
{
  const key = templateKey(SHELL_TEMPLATE);
  assert.match(key, /^livecrafts-shell-v\d+-[0-9a-f]{12}$/);
  assert.notEqual(templateKey({ ...SHELL_TEMPLATE, instructions: [...SHELL_TEMPLATE.instructions, "true"] }), key);
  ok("the image name changes with any step");

  // Already saved: nothing else happens.
  const have = fakeRailway({ sandboxCheckpoints: () => [{ id: key, key }] });
  const p0 = new RailwaySandboxes({ token: TOKEN, tokenKind: "project", environmentId: ENV, fetch: have.fetch });
  assert.equal(await p0.ensureTemplate(SHELL_TEMPLATE), key);
  assert.deepEqual(have.calls.map((c) => c.op), ["sandboxCheckpoints"]); ok("an existing image is reused, no sandbox made");

  // Not saved yet: plain sandbox, every step, checkpoint, destroy.
  const ran: string[] = [];
  const mk = (failAt = -1) => fakeRailway({
    sandboxCheckpoints: () => [],
    sandboxCreate: () => node("prep", "CREATING"),
    sandbox: () => node("prep", "RUNNING"),
    sandboxHeartbeat: () => ({ id: "prep" }),
    sandboxExec: (v) => { ran.push(v.command); const bad = ran.length - 1 === failAt; return { exitCode: bad ? 2 : 0, stdout: "", stderr: bad ? "E: no space" : "", timedOut: false, truncated: false }; },
    sandboxCheckpointCreate: () => ({ id: key }),
    sandboxDestroy: () => ({ id: "prep" }),
  });
  const rw = mk();
  const logs: string[] = [];
  assert.equal(await new RailwaySandboxes({ token: TOKEN, tokenKind: "project", environmentId: ENV, fetch: rw.fetch }).ensureTemplate(SHELL_TEMPLATE, (l) => logs.push(l)), key);
  assert.deepEqual(ran, SHELL_TEMPLATE.instructions); ok("runs every step in order");
  assert.equal(rw.calls.find((c) => c.op === "sandboxCreate")!.vars.input.template, undefined); ok("prepares on a plain sandbox");
  const cp = rw.calls.find((c) => c.op === "sandboxCheckpointCreate")!;
  assert.deepEqual(cp.vars, { environmentId: ENV, name: key, sandboxId: "prep" });
  assert.equal(rw.calls.at(-1)!.op, "sandboxDestroy"); ok("saves the checkpoint under the image name, then destroys the sandbox");
  assert.ok(rw.calls.every((c) => c.op !== "sandboxExec" || c.vars.timeoutSec === 600)); ok("each step gets Railway's 10-minute limit");
  assert.ok(logs.some((l) => /first time only/.test(l))); ok("says it is preparing (it takes minutes)");

  ran.length = 0;
  const bad = mk(2);
  const e = await new RailwaySandboxes({ token: TOKEN, tokenKind: "project", environmentId: ENV, fetch: bad.fetch }).ensureTemplate(SHELL_TEMPLATE).catch((x) => x);
  assert.match(e.message, /failed at step 3 \(exit 2\): E: no space/);
  assert.ok(!bad.calls.some((c) => c.op === "sandboxCheckpointCreate")); assert.equal(bad.calls.at(-1)!.op, "sandboxDestroy");
  ok("a failing step stops it: no checkpoint, sandbox still destroyed, the step and its error reported");
}

console.log("\n4b) the gateway drops a long step: the image starts over on a fresh sandbox");
{
  const key = templateKey(SHELL_TEMPLATE);
  let execs = 0, creates = 0, destroys = 0;
  const mk2 = (always: boolean) => fakeRailway({
    sandboxCheckpoints: () => [],
    sandboxCreate: () => { creates++; return node("prep" + creates, "CREATING"); },
    sandbox: (v) => node(v.id, "RUNNING"),
    sandboxHeartbeat: () => ({ id: "prep" }),
    sandboxExec: () => { execs++; return (always || execs === 2) ? new Response("<html>504</html>", { status: 504 }) : { exitCode: 0, stdout: "", stderr: "", timedOut: false, truncated: false }; },
    sandboxCheckpointCreate: () => ({ id: key }),
    sandboxDestroy: () => { destroys++; return { id: "x" }; },
  });
  const logs: string[] = [];
  const rw = mk2(false);
  assert.equal(await new RailwaySandboxes({ token: TOKEN, tokenKind: "project", environmentId: ENV, fetch: rw.fetch }).ensureTemplate(SHELL_TEMPLATE, (l) => logs.push(l)), key);
  assert.equal(creates, 2); assert.equal(destroys, 2); assert.equal(rw.calls.filter((c) => c.op === "sandboxCheckpointCreate").length, 1);
  assert.ok(logs.some((l) => /attempt 2/.test(l)) && logs.some((l) => /gateway dropped/.test(l))); ok("one 504: a second sandbox does the whole image, the first is destroyed, one checkpoint");
  execs = 0; creates = 0; destroys = 0;
  const e = await new RailwaySandboxes({ token: TOKEN, tokenKind: "project", environmentId: ENV, fetch: mk2(true).fetch }).ensureTemplate(SHELL_TEMPLATE).catch((x) => x);
  assert.equal(e.status, 504); assert.equal(creates, 3); assert.equal(destroys, 3); ok("a gateway that keeps failing: three tries, then the error, every sandbox destroyed");
}

console.log("\n5) errors never carry the token");
{
  const unauth = new RailwaySandboxes({ token: TOKEN, tokenKind: "project", environmentId: ENV,
    fetch: fakeRailway({ sandboxCreate: () => new Response(JSON.stringify({ errors: [{ message: "Not Authorized" }] }), { status: 200 }) }).fetch });
  const e1 = await unauth.create({}).catch((e) => e);
  assert.ok(e1 instanceof RailwayError); assert.match(e1.message, /refused the token/); assert.ok(!e1.message.includes(TOKEN));
  ok("an unauthorised token gets a plain explanation, without the token");
  const html = new RailwaySandboxes({ token: TOKEN, tokenKind: "project", environmentId: ENV,
    fetch: (async () => new Response("<html>502</html>", { status: 502 })) as typeof fetch });
  await assert.rejects(html.get("x"), /502 with something that is not JSON/); ok("a non-JSON answer is reported with its status");
  const down = new RailwaySandboxes({ token: TOKEN, tokenKind: "project", environmentId: ENV,
    fetch: (async () => { throw new Error("ECONNRESET"); }) as typeof fetch });
  await assert.rejects(down.get("x"), /did not answer: ECONNRESET/); ok("a network failure is reported");
  assert.throws(() => new RailwaySandboxes({ token: "", tokenKind: "project", environmentId: ENV }), /No Railway token/);
  assert.throws(() => new RailwaySandboxes({ token: TOKEN, tokenKind: "project", environmentId: "" }), /No Railway environment/);
  ok("refuses to start without a token or an environment");
}

console.log("\n6) settings");
{
  assert.equal(shellSandboxProvider(), null); assert.equal(shellSandboxStatus().configured, false); ok("no provider until set up");
  secrets.setShellSandboxSettings({ railwayToken: TOKEN, railwayTokenKind: "account", railwayEnvironmentId: ENV });
  const st = shellSandboxStatus();
  assert.deepEqual(st, { host: "railway", configured: true, tokenSet: true, tokenKind: "account", environmentId: ENV, source: "saved" });
  assert.ok(!JSON.stringify(st).includes(TOKEN)); ok("status says it is set up, never shows the token");
  const rw = fakeRailway({ sandbox: () => node("sb1", "RUNNING") });
  await shellSandboxProvider({ fetch: rw.fetch })!.get("sb1");
  assert.equal(rw.calls[0].headers.authorization, `Bearer ${TOKEN}`); ok("the provider uses the saved token and kind");
  process.env.LC_RAILWAY_TOKEN = "env-token-0123456789abcdefghij";
  assert.equal(secrets.shellSandboxSettings().railwayToken, process.env.LC_RAILWAY_TOKEN);
  assert.equal(shellSandboxStatus().source, "env"); delete process.env.LC_RAILWAY_TOKEN; ok("an environment variable wins over the saved token");
  secrets.setShellSandboxSettings({ railwayToken: "", railwayEnvironmentId: "" });
  assert.equal(shellSandboxProvider(), null); assert.equal(secrets.shellSandboxSettings().railwayToken, undefined);
  ok("clearing the token removes it from the file");
}

console.log("\n7) template recipe");
{
  const all = SHELL_TEMPLATE.instructions.join("\n");
  assert.match(SHELL_TEMPLATE.name, /^livecrafts-shell-v\d+$/);
  for (const tool of ["php-cli", "wp-cli.phar", "imagemagick", "webp", "libavif-bin", "ffmpeg", "jq", "useradd -m -s /bin/bash lc", "/work"]) assert.ok(all.includes(tool), tool);
  ok("installs the WordPress and image tools, the lc user and /work");
  assert.ok(all.includes(`= "${OPENCODE_VERSION}"`) && all.includes("set -e")); ok("fails the build unless OpenCode is the pinned version");
  // The real check, on what this OpenCode actually prints (the first version of this step compared "opencode 2.5.1").
  const check = SHELL_TEMPLATE.instructions.at(-1)!;
  assert.ok(check.includes(`grep -oE '[0-9]+[.][0-9]+[.][0-9]+'`)); ok("the version check reads only the number from \"opencode vX.Y.Z\"");
  assert.ok(!/(sk-ant|sk-|api[_-]?key|token)/i.test(all)); ok("no secrets in the recipe");
  assert.ok(check.includes(RUN_AS_LC) && RUN_AS_LC.includes("env -i ") && !RUN_AS_LC.includes("/root"));
  ok("checks run as lc with an empty environment and nothing of root's (the base image's /etc/environment points at /root)");
}

console.log(`\n${passed} shell-sandbox checks passed.`);
