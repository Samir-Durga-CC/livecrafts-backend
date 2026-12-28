/**
 * Claude Code as the agent in a site's sandbox (src/claudecode/sandboxClaude.ts, docker/claudebox/bridge.mjs). No
 * Railway, no real Claude: a fake sandbox host whose "box" is this machine, the real bridge, and a fake `claude` that
 * prints stream-json the way Claude Code does.
 *   node --import tsx test/claude-sandbox.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import assert from "node:assert/strict";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lc-claude-"));
process.env.LC_DATA_DIR = tmp;
process.env.LC_SITE_BOX_IDLE_MS = "60000";

// A fake Claude Code: reads the prompt on stdin, then talks like `claude -p --output-format stream-json`.
const fake = path.join(tmp, "claude");
const fakeJs = path.join(tmp, "claude.mjs");
fs.writeFileSync(fakeJs, `
let prompt = ""; process.stdin.on("data", (d) => prompt += d); process.stdin.on("end", async () => {
  const out = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  if (prompt === "BACKGROUND") await wait(800);
  if (prompt.includes("QUESTION: SIDE")) {
    const args = process.argv.slice(2);
    if (!args.includes("--tools") || args[args.indexOf("--tools")+1] !== "" || args.includes("--mcp-config")) process.exit(2);
    out({type:"result", subtype:"success", result:"Still working."}); return;
  }
  if (prompt.includes("SLOW")) { out({ type: "system", subtype: "init" }); await wait(60000); }
  out({ type: "system", subtype: "init", session_id: "s1" });
  out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Looking " } } });
  out({ type: "assistant", message: { id: "m1", model: "claude-sonnet-5-5", usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 50 }, content: [
    { type: "tool_use", id: "t1", name: "TodoWrite", input: { todos: [{ content: "Open the site", status: "in_progress" }, { content: "Check the header", status: "pending" }] } },
    { type: "tool_use", id: "t2", name: "mcp__steel__browser_navigate", input: { url: "https://example.test/" } },
  ] } });
  await wait(30);
  out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t2", content: [{ type: "text", text: "Page loaded" }] }] } });
  out({ type: "assistant", message: { id: "m2", usage: { input_tokens: 10, output_tokens: 5 }, content: [
    { type: "tool_use", id: "t3", name: "mcp__livecraft__make_change", input: { x: 1 } },
    { type: "tool_use", id: "t4", name: "Task", input: { description: "Check mobile" } },
  ] } });
  out({ type: "assistant", parent_tool_use_id: "t4", message: { id: "m3", content: [{ type: "tool_use", id: "t5", name: "Bash", input: { command: "ls" } }] } });
  out({ type: "user", parent_tool_use_id: "t4", message: { content: [{ type: "tool_result", tool_use_id: "t5", content: "boom", is_error: true }] } });
  out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t3", content: "ok" }, { type: "tool_result", tool_use_id: "t4", content: "done" }] } });
  process.stderr.write("a warning\\n");
  out({ type: "result", subtype: "success", is_error: false, result: "The header is fixed.", session_id: "s1" });
});
`);
fs.writeFileSync(fake, `#!/bin/sh\nexec "${process.execPath}" "${fakeJs}" "$@"\n`, { mode: 0o755 });
process.env.LC_CLAUDE_BIN = fake;

const { activeClaudeSideAgent, claudeEventMapper, claudeInvocation, claudeMcpConfig, claudeCodeSystem, runClaudeCodeInSandbox } = await import("../src/claudecode/sandboxClaude.js");
const { claudeCodeModelFor } = await import("../src/wpbox/sandboxSite.js");
const { secrets } = await import("../src/secrets.js");
const { siteBox } = await import("../src/opencode/sandboxHost.js");

let passed = 0;
const ok = (n: string) => { passed++; console.log("  ✓ " + n); };

console.log("\n1) which chats run Claude Code");
{
  assert.equal(claudeCodeModelFor("claudecli:opus"), "claudecode:opus"); ok("a Claude Code model picked by the person: Claude Code in the sandbox");
  assert.equal(claudeCodeModelFor("gpt-5.5"), null); ok("by default other models stay on OpenCode");
  secrets.setShellSandboxSettings({ sandboxAgent: "claude-code" });
  assert.equal(claudeCodeModelFor("gpt-5.5"), "claudecode:sonnet");
  assert.equal(claudeCodeModelFor("anthropic:claude-opus-5-5"), "claudecode:claude-opus-5-5"); ok("Claude Code as the sandbox agent: every model, a Claude one kept");
  secrets.setShellSandboxSettings({ sandboxAgent: undefined });
}

console.log("\n2) sign-in: subscription for testing, API key through the relay otherwise");
{
  const sub = claudeInvocation({ model: "sonnet", system: "S", mcpFile: "/m.json", publicUrl: "https://lc.test/", pass: "PASS", oauthToken: "TOKEN" });
  assert.equal(sub.env.CLAUDE_CODE_OAUTH_TOKEN, "TOKEN"); assert.equal(sub.env.ANTHROPIC_API_KEY, undefined);
  ok("with a subscription token: Claude Code signs in with it");
  const api = claudeInvocation({ model: "sonnet", system: "S", mcpFile: "/m.json", publicUrl: "https://lc.test/", pass: "PASS" });
  assert.equal(api.env.ANTHROPIC_BASE_URL, "https://lc.test/sandbox/llm/anthropic"); assert.equal(api.env.ANTHROPIC_API_KEY, "PASS"); assert.equal(api.env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
  ok("without one: the backend's key through the relay; the sandbox only holds its chat pass");
  assert.ok(api.args.includes("--append-system-prompt") && !api.args.includes("--system-prompt")); ok("our prompt is appended (Claude Code keeps its own)");
  const mcp = claudeMcpConfig({ publicUrl: "https://lc.test", siteId: "site_1", jobId: "job_1", pass: "PASS" });
  assert.match(mcp.mcpServers.steel.args.join(" "), /wss:\/\/lc\.test\/sandbox\/cdp\?token=PASS/); assert.equal(mcp.mcpServers.livecraft.headers["X-Livecrafts-Sandbox"], "PASS");
  ok("browser = Playwright MCP on Steel through the relay; Livecraft tools through the gate");
  assert.match(claudeCodeSystem("TOOLS: `livecraft_<name>` (for example livecraft_make_change). todowrite"), /mcp__livecraft__make_change[\s\S]*TodoWrite[\s\S]*mcp__steel__browser_/);
  ok("the prompt names the tools the way Claude Code sees them");
  {
    // The design skills: every agent in a box is told the Livecraft tool that loads them, under its own name.
    const { WP_SANDBOX_NOTE, NO_WEBSITE_YET_NOTE } = await import("../src/wpbox/sandboxSite.js");
    for (const note of [WP_SANDBOX_NOTE, NO_WEBSITE_YET_NOTE]) {
      assert.match(note, /livecraft_load_skill\(\{"name": \["frontend-design", "anti-slop"\]\}\)/);
      const cc = claudeCodeSystem(note);
      assert.match(cc, /mcp__livecraft__load_skill\(\{"name": \["frontend-design", "anti-slop"\]\}\)/);
      assert.match(cc, /mcp__steel__browser_navigate/);
      assert.doesNotMatch(cc, /(?<![_\w])(livecraft_[a-z<*]|steel_browser_)/, "no tool left under another program's name");
    }
  }
  ok("the design skills (frontend-design, anti-slop) are loaded with the Livecraft tool, named for each program");
}

console.log("\n3) Claude Code's events become the chat's steps");
{
  const tools: any[] = [], plans: any[] = [], text: string[] = [], usage: any[] = [];
  const map = claudeEventMapper({ onTool: (t) => tools.push(t), onPlan: (p) => plans.push(p), onTextDelta: (d) => text.push(d), onUsage: (u) => usage.push(u) });
  const { execFileSync } = await import("node:child_process");
  const lines = execFileSync(fake, [], { input: "hi", encoding: "utf8" }).split("\n").filter(Boolean);
  for (const l of lines) map.handle(JSON.parse(l));
  assert.equal(text.join(""), "Looking "); ok("streamed text");
  assert.deepEqual(plans[0].map((p: any) => p.status), ["in_progress", "pending"]); ok("its todo list is the chat's task list");
  assert.deepEqual(tools.map((t) => `${t.phase}:${t.tool}${t.agent ? "@" + t.agent : ""}`), ["start:mcp__steel__browser_navigate", "end:mcp__steel__browser_navigate", "start:Task", "start:Bash@Check mobile", "end:Bash@Check mobile", "end:Task"]);
  ok("its own tools, subagent steps named after their task; Livecraft tools left to our MCP endpoint");
  assert.equal(tools.find((t) => t.tool === "Bash" && t.phase === "end").ok, false); ok("a failed step stays failed");
  assert.equal(map.result?.text, "The header is fixed."); assert.equal(usage.length, 2); ok("the answer and its tokens");
}

console.log("\n4) end to end: the site's box, the real bridge, a run you can lose and pick up");
const bridges: ChildProcess[] = [];
{
  const port = 20000 + Math.floor(Math.random() * 20000);
  const execs: string[] = [];
  const provider: any = {
    name: "fake", ensureTemplate: async () => "t",
    create: async () => ({ id: "sbx", status: "RUNNING", domains: [] }),
    get: async () => null,
    waitRunning: async (id: string) => ({ id, status: "RUNNING", domains: [{ port: 4096, url: `http://127.0.0.1:${port}` }, { port: 8080, url: "https://wp.test" }] }),
    heartbeat: async () => {}, destroy: async () => {}, listActive: async () => [], saveDisk: async () => {}, deleteDisk: async () => {},
    exec: async (_id: string, command: string) => {
      execs.push(command); if (process.env.DBG) console.log("EXEC", command.slice(0, 120));
      if (command.includes("cc-ok")) return { exitCode: 0, stdout: "cc-ok", stderr: "" };
      if (command.includes("put-ok")) return { exitCode: 0, stdout: "put-ok", stderr: "" };
      const pw = /LC_BRIDGE_PASSWORD=([\w-]+)/.exec(command)?.[1];
      if (pw) {
        const b = spawn(process.execPath, ["docker/claudebox/bridge.mjs"], { env: { ...process.env, LC_BRIDGE_PASSWORD: pw, LC_BRIDGE_PORT: String(port) }, stdio: "ignore" });
        bridges.push(b);
        return { exitCode: 0, stdout: "started", stderr: "" };
      }
      return { exitCode: 0, stdout: "ok", stderr: "" };
    },
  };
  const store: any = {};
  const wordpress: any = {
    template: async () => ({ name: "t", instructions: ["x"] }), port: 8080,
    start: async () => ({}),
    keep: { key: "site_cc", disk: () => store.disk, saved: (n: string) => { store.disk = n; }, live: () => store.live, setLive: (v: string) => { store.live = v; } },
  };
  const tools: any[] = [], logs: string[] = [];
  const base = { model: "claudecode:sonnet", system: "SYS", prompt: "Fix the header", mcpUrl: "", mcpHeaders: {}, abortSignal: new AbortController().signal,
    onTool: (t: any) => tools.push(t), onLog: (_l: any, m: string) => { logs.push(m); if (process.env.DBG) console.log("LOG", m); } };
  const sandbox = { provider, wordpress, publicUrl: "https://lc.test", siteId: "site_cc", jobId: "job_cc", pass: "PASS", model: "sonnet", oauthToken: "TOKEN" };
  const run = (extra: any = {}) => runClaudeCodeInSandbox({ ...base, ...extra, sandbox, ...(extra.sandbox ? { sandbox: { ...sandbox, ...extra.sandbox } } : {}) } as any);
  const r = await run();
  assert.equal(r.text, "The header is fixed."); ok("a request runs in the box and its answer comes back");
  assert.ok(tools.some((t) => t.tool === "mcp__steel__browser_navigate" && t.phase === "end" && t.ok)); ok("its browser step reached the chat");
  assert.ok(execs.some((c) => c.includes("runuser -u lc") && c.includes(".lc-mcp-job_cc.json")), "MCP settings written as lc"); ok("its MCP settings are written in the box, private to lc");
  const { JobRunner } = await import("../src/jobs.js");
  const { JsonStore } = await import("../src/store.js");
  const jobs = new JsonStore<any>(path.join(tmp, "jobs"));
  const sites = new JsonStore<any>(path.join(tmp, "sites"));
  jobs.put({ id: "job_cc", siteId: "site_cc", model: "claudecli:sonnet", status: "running", events: [], messages: [] });
  const runner = new JobRunner(jobs, sites, () => { throw Error("Unexpected main run"); });
  const main = run({ prompt: "BACKGROUND" });
  for (let i = 0; i < 100 && !activeClaudeSideAgent("job_cc"); i++) await new Promise(r => setTimeout(r, 10));
  const { id: qid } = runner.ask("job_cc", "SIDE");
  const answer = () => runner.get("job_cc")!.events.find(e => e.type === "side_answer" && e.data.id === qid);
  for (let i = 0; i < 100 && !answer(); i++) await new Promise(r => setTimeout(r, 20));
  assert.equal(answer()?.data.text, "Still working.");
  assert.ok(activeClaudeSideAgent("job_cc"));
  assert.equal((await main).text, "The header is fixed.");
  assert.equal(activeClaudeSideAgent("job_cc"), undefined);
  ok("a tool-free side agent answers without terminating the foreground CLI");
  const b1 = execs.filter((c) => c.includes("LC_BRIDGE_PASSWORD")).length;
  await run();
  assert.equal(execs.filter((c) => c.includes("LC_BRIDGE_PASSWORD")).length, b1); ok("the next message reuses the running bridge (no new start)");

  const ctl = new AbortController();
  const t0 = Date.now();
  const slow = run({ prompt: "SLOW", abortSignal: ctl.signal });
  setTimeout(() => ctl.abort(new Error("Stopped")), 400);
  await assert.rejects(slow, /Stopped/);
  assert.ok(Date.now() - t0 < 5000); ok("Stop ends the run at once");
  await (await siteBox("site_cc"))?.stop("test");
}

console.log("\n5) the bridge: a cut connection reads on from its last line; no password, no entry");
{
  const port = 20000 + Math.floor(Math.random() * 20000);
  const b = spawn(process.execPath, ["docker/claudebox/bridge.mjs"], { env: { ...process.env, LC_BRIDGE_PASSWORD: "pw", LC_BRIDGE_PORT: String(port) }, stdio: "ignore" });
  bridges.push(b);
  const base = `http://127.0.0.1:${port}`, h = { authorization: "Bearer pw" };
  for (let i = 0; i < 40 && !(await fetch(base + "/health").then((r) => r.ok, () => false)); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal((await fetch(base + "/run", { method: "POST", body: "{}" })).status, 401); ok("without the password: refused");
  const { id } = await (await fetch(base + "/run", { method: "POST", headers: h, body: JSON.stringify({ bin: fake, args: [], stdin: "hi" }) })).json() as any;
  const all = async (from: number) => (await (await fetch(`${base}/events/${id}?from=${from}`, { headers: h })).text()).split("\n").filter((l) => l && !l.includes('"ping"'));
  const whole = await all(0);
  const rest = await all(3);
  assert.deepEqual(rest, whole.slice(3)); assert.match(whole.at(-1)!, /"_bridge":"exit","code":0/);
  ok("reading again from line 3 gives exactly the rest, up to the exit");
}

console.log("\n6) sign-in handoff: the person uses the agent's own page, then hands it back");
{
  const { WebSocketServer, WebSocket } = await import("ws");
  const relay = await import("../src/opencode/cdpRelay.js");
  // a fake Chromium: records commands, answers screenshots, announces one page
  const got: any[] = [];
  const up = new WebSocketServer({ port: 0 });
  await new Promise((r) => up.on("listening", r));
  up.on("connection", (ws) => {
    ws.send(JSON.stringify({ method: "Target.attachedToTarget", params: { sessionId: "S1", targetInfo: { type: "page", targetId: "T1", url: "https://accounts.example/login", title: "Sign in" } } }));
    ws.on("message", (raw) => { const m = JSON.parse(String(raw)); got.push(m); if (m.id) ws.send(JSON.stringify({ id: m.id, result: m.method === "Page.captureScreenshot" ? { data: Buffer.from("PNG").toString("base64") } : {} })); });
  });
  // the relay's client side (Playwright MCP's connection), seen from the relay
  const pair = new WebSocketServer({ port: 0 });
  await new Promise((r) => pair.on("listening", r));
  const joined = new Promise<void>((r) => pair.on("connection", (server) => { relay.relayCdp(server as any, "job_h", `ws://127.0.0.1:${(up.address() as any).port}`); r(); }));
  const pw = new WebSocket(`ws://127.0.0.1:${(pair.address() as any).port}`);
  await joined;
  const seen: any[] = [];
  relay.watchSandboxBrowser("job_h", (m: any) => seen.push(m));
  for (let i = 0; i < 40 && !relay.sandboxBrowserActive("job_h"); i++) await new Promise((r) => setTimeout(r, 25));
  await new Promise((r) => setTimeout(r, 150));

  const shot = await relay.sandboxBrowserShot("job_h");
  assert.equal(shot?.png.toString(), "PNG"); assert.equal(shot?.url, "https://accounts.example/login"); ok("a picture of the agent's page after a browser step");

  const wait = relay.requestSandboxSignIn("job_h", "Sign in to your Google account.");
  assert.ok(seen.some((m) => m.type === "state" && m.state === "signed-out" && m.note === "Sign in to your Google account.")); ok("the pane shows: sign-in needed, with the agent's reason");
  const before = got.length;
  await relay.sandboxInput("job_h", { type: "mouse", action: "down", x: 10, y: 10 });
  assert.equal(got.length, before); ok("no input reaches the page before the person takes control");
  relay.sandboxTakeOver("job_h", true);
  assert.ok(seen.some((m) => m.type === "control" && m.by === "person")); ok("take control: the pane is theirs");
  await relay.sandboxInput("job_h", { type: "mouse", action: "down", x: 100, y: 200 });
  await relay.sandboxInput("job_h", { type: "mouse", action: "up", x: 100, y: 200 });
  await relay.sandboxInput("job_h", { type: "text", text: "me@example.com" });
  await relay.sandboxInput("job_h", { type: "key", key: "Enter" });
  await relay.sandboxInput("job_h", { type: "key", key: "Control+a" });
  const sent = got.slice(before).filter((m) => m.method?.startsWith("Input."));
  assert.deepEqual(sent.map((m) => `${m.method}:${m.params.type ?? ""}`), ["Input.dispatchMouseEvent:mousePressed", "Input.dispatchMouseEvent:mouseReleased", "Input.insertText:", "Input.dispatchKeyEvent:keyDown", "Input.dispatchKeyEvent:keyUp", "Input.dispatchKeyEvent:rawKeyDown", "Input.dispatchKeyEvent:keyUp"]);
  assert.ok(sent.every((m) => m.sessionId === "S1")); assert.equal(sent[3].params.text, "\r"); assert.equal(sent[5].params.modifiers, 2);
  ok("their clicks, typing and keys go to the agent's own page");
  relay.sandboxTakeOver("job_h", false);
  const r = await wait;
  assert.equal(r.done, true); assert.equal(relay.sandboxHandoffActive("job_h"), false);
  assert.ok(seen.some((m) => m.type === "control" && m.by === "assistant") && seen.some((m) => m.type === "state" && m.state === "ready"));
  ok("Return to agent: the agent's call returns, signed in, and the pane goes back to watching");
  const late = await relay.requestSandboxSignIn("job_h", "Again", 60);
  assert.equal(late.done, false); ok("nobody signs in within the time: the agent hears so and carries on");
  pw.close(); up.close(); pair.close();
}

console.log("\n7) tabs: the agent's tabs show in the pane; the person opens, uses and closes their own");
{
  const { WebSocketServer, WebSocket } = await import("ws");
  const relay = await import("../src/opencode/cdpRelay.js");
  const got: any[] = [];
  let up: any;
  const chrome = new WebSocketServer({ port: 0 });
  await new Promise((r) => chrome.on("listening", r));
  let n = 1;
  const attach = (ws: any, tid: string, url: string) => ws.send(JSON.stringify({ method: "Target.attachedToTarget", params: { sessionId: `S${tid}`, targetInfo: { type: "page", targetId: tid, url, title: url, browserContextId: "CTX" } } }));
  chrome.on("connection", (ws) => {
    up = ws;
    attach(ws, "A1", "https://site.example/");
    ws.on("message", (raw) => {
      const m = JSON.parse(String(raw)); got.push(m);
      if (!m.id) return;
      if (m.method === "Target.createTarget") { const tid = `P${++n}`; ws.send(JSON.stringify({ id: m.id, result: { targetId: tid } })); setTimeout(() => attach(ws, tid, m.params.url), 5); return; }
      if (m.method === "Target.closeTarget") { ws.send(JSON.stringify({ id: m.id, result: { success: true } })); ws.send(JSON.stringify({ method: "Target.detachedFromTarget", params: { sessionId: `S${m.params.targetId}` } })); return; }
      ws.send(JSON.stringify({ id: m.id, result: {} }));
    });
  });
  const pair = new WebSocketServer({ port: 0 });
  await new Promise((r) => pair.on("listening", r));
  const joined = new Promise<void>((r) => pair.on("connection", (server) => { relay.relayCdp(server as any, "job_t", `ws://127.0.0.1:${(chrome.address() as any).port}`,
    href => href.endsWith("?preview=true") ? Promise.resolve("https://site.example/?page_id=42&lc_page_view=test") : undefined); r(); }));
  const pw = new WebSocket(`ws://127.0.0.1:${(pair.address() as any).port}`);
  await joined;
  const seen: any[] = [];
  relay.watchSandboxBrowser("job_t", (m: any) => seen.push(m));
  for (let i = 0; i < 80 && (!up || !relay.sandboxBrowserActive("job_t")); i++) await new Promise((r) => setTimeout(r, 25));
  await new Promise((r) => setTimeout(r, 60));
  const lastTabs = () => [...seen].reverse().find((m) => m.type === "tab");
  const lastControl = () => [...seen].reverse().find((m) => m.type === "control")?.by;
  attach(up, "A2", "https://docs.example/");
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(lastTabs().list.map((t: any) => t.url), ["https://site.example/", "https://docs.example/"]); ok("the agent opens a second tab: both show in the pane");
  await relay.sandboxPane("job_t", { type: "tab", tab: lastTabs().list[1].id });
  assert.equal(lastTabs().active, lastTabs().list[1].id); ok("clicking a tab shows it");
  pw.send(JSON.stringify({ id: 500, sessionId: "SA2", method: "Page.navigate", params: { url: "https://site.example/?preview=true" } }));
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(got.find(m => m.id === 500)?.params.url, "https://site.example/?page_id=42&lc_page_view=test");
  ok("agent preview navigation uses the guest URL before reaching Chromium");
  pw.send(JSON.stringify({ id: 501, sessionId: "SA1", method: "Page.bringToFront" }));
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(lastTabs().active, lastTabs().list[1].id); ok("background agent activity preserves the selected tab");
  const before = got.length;
  await relay.sandboxPane("job_t", { type: "mouse", action: "down", x: 5, y: 5 });
  assert.equal(got.slice(before).filter((m) => m.method?.startsWith("Input.")).length, 0); ok("the agent's own tab is not the person's to click");
  await relay.sandboxPane("job_t", { type: "closetab", tab: lastTabs().list[0].id });
  assert.ok(!got.some((m) => m.method === "Target.closeTarget")); ok("the person cannot close the agent's tabs");
  await relay.sandboxPane("job_t", { type: "newtab" });
  await new Promise((r) => setTimeout(r, 60));
  const made = got.find((m) => m.method === "Target.createTarget");
  assert.equal(made.params.url, "about:blank"); assert.equal(made.params.browserContextId, "CTX"); assert.equal(made.sessionId, undefined);
  ok("+ opens a blank tab in the agent's browser (its context: the agent can see it)");
  assert.equal(lastTabs().list.length, 3); assert.equal(lastTabs().active, lastTabs().list[2].id); assert.equal(lastControl(), "person"); ok("the new tab is shown, and it is the person's");
  await relay.sandboxPane("job_t", { type: "goto", url: "1.1.1.1" });
  const nav = got.find((m) => m.method === "Page.navigate" && m.sessionId === "SP2");
  assert.equal(nav.params.url, "https://1.1.1.1/"); assert.equal(nav.sessionId, "SP2"); ok("typing 1.1.1.1 in it goes to https://1.1.1.1/ in that tab");
  const b2 = got.length;
  await relay.sandboxPane("job_t", { type: "text", text: "hello" });
  assert.equal(got.slice(b2).find((m) => m.method === "Input.insertText")?.sessionId, "SP2"); ok("the person can click and type in their own tab");
  const b3 = got.length;
  await relay.sandboxPane("job_t", { type: "goto", url: "http://127.0.0.1:8080/" });
  assert.ok(!got.slice(b3).some((m) => m.method === "Page.navigate" || m.method === "Target.createTarget")); ok("a private address is refused");
  await relay.sandboxPane("job_t", { type: "tab", tab: lastTabs().list[0].id });
  assert.equal(lastControl(), "assistant"); ok("back on the agent's tab: the pane only watches");
  await relay.sandboxPane("job_t", { type: "goto", url: "https://9.9.9.9/" });
  await new Promise((r) => setTimeout(r, 60));
  assert.ok(!got.some((m) => m.method === "Page.navigate" && m.sessionId === "SA1")); assert.equal(lastTabs().list.length, 4);
  ok("an address typed on the agent's tab opens a new tab instead of pulling the agent's page away");
  const own = lastTabs().list[2].id;
  await relay.sandboxPane("job_t", { type: "closetab", tab: own });
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(got.some((m) => m.method === "Target.closeTarget" && m.params.targetId === "P2")); assert.equal(lastTabs().list.length, 3); ok("the person closes their own tab");
  await relay.sandboxPane("job_t", { type: "newtab", url: "https://8.8.8.8/page" });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(lastTabs().list.at(-1).url, "https://8.8.8.8/page"); assert.equal(lastTabs().active, lastTabs().list.at(-1).id); ok("a link from the chat opens in a new tab");
  pw.close(); chrome.close(); pair.close();
}

for (const b of bridges) b.kill();
console.log(`\nALL GOOD: ${passed} claude-sandbox checks passed.`);
process.exit(0);
