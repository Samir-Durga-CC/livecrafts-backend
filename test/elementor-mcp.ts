/**
 * lc-elementor-mcp (docker/wpbox): the stdio bridge that gives the agent in a website box Elementor's MCP tools.
 * Runs the real PHP script against a fake WordPress MCP server. Skips itself when PHP is not installed.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import readline from "node:readline";
import assert from "node:assert/strict";

const ok = (m: string) => console.log(`  ok - ${m}`);
const SCRIPT = path.resolve("docker/wpbox/lc-elementor-mcp");

if (spawnSync("php", ["-v"]).status !== 0) {
  console.log("elementor-mcp: SKIPPED (no php on this machine)");
  process.exit(0);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lc-elmcp-"));
const toolsFile = path.join(dir, "tools.json");
const boxFile = path.join(dir, "box.json");
fs.writeFileSync(toolsFile, JSON.stringify({ tools: [{ name: "elementor-create-page", inputSchema: { type: "object" } }, { name: "elementor-build-composition", inputSchema: { type: "object" } }] }));

// A fake WordPress MCP server: Basic auth, sessions, and a switch to drop every session once.
const seen: { auth?: string; session?: string; protocol?: string; method: string }[] = [];
let sessions = new Set<string>();
let n = 0;
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const msg = JSON.parse(body);
    const sid = req.headers["mcp-session-id"] as string | undefined;
    seen.push({ auth: req.headers.authorization, session: sid, protocol: req.headers["mcp-protocol-version"] as string, method: msg.method });
    if (req.headers.authorization !== `Basic ${Buffer.from("lc:APP PASS").toString("base64")}`) { res.writeHead(401).end("{}"); return; }
    if (msg.method === "initialize") {
      const id = `s${++n}`; sessions.add(id);
      res.writeHead(200, { "content-type": "application/json", "mcp-session-id": id }).end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { serverInfo: { name: "fake" } } }));
      return;
    }
    if (!msg.id) { res.writeHead(202).end(); return; }
    if (!sid || !sessions.has(sid)) { res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32600, message: "Invalid or expired session" } })); return; }
    if (msg.method === "tools/call") {
      // Answered as an event stream, the way WordPress's MCP server can.
      res.writeHead(200, { "content-type": "text/event-stream" }).end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: JSON.stringify({ called: msg.params.name, args: msg.params.arguments }) }] } })}\n\n`);
      return;
    }
    res.writeHead(404).end();
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const url = `http://127.0.0.1:${(server.address() as any).port}/wp-json/mcp/mcp-adapter-default-server`;

/** The bridge as an agent runs it: JSON-RPC lines on stdin/stdout. */
function bridge(env: Record<string, string>) {
  const p = spawn("php", [SCRIPT], { env: { ...process.env, LC_MCP_TOOLS: toolsFile, LC_BOX_JSON: boxFile, ...env } });
  const lines = readline.createInterface({ input: p.stdout });
  const waiting: ((v: any) => void)[] = [];
  lines.on("line", (l) => waiting.shift()?.(JSON.parse(l)));
  let id = 0;
  return {
    rpc: (method: string, params: unknown = {}) => new Promise<any>((r) => { waiting.push(r); p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n"); }),
    notify: (method: string) => p.stdin.write(JSON.stringify({ jsonrpc: "2.0", method }) + "\n"),
    close: () => new Promise<void>((r) => { p.on("close", () => r()); p.stdin.end(); }),
  };
}
const text = (r: any) => r.result.content.map((c: any) => c.text).join("");

console.log("\nelementor-mcp: the bridge");
{
  // 1) Before the website exists: the tools are listed, a call explains what to do. WordPress is not contacted.
  fs.rmSync(boxFile, { force: true });
  const b = bridge({ LC_MCP_URL: url });
  const init = await b.rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
  assert.equal(init.result.protocolVersion, "2025-06-18"); assert.equal(init.result.serverInfo.name, "elementor"); ok("answers initialize itself");
  b.notify("notifications/initialized");
  const list = await b.rpc("tools/list");
  assert.deepEqual(list.result.tools.map((t: any) => t.name), ["elementor-create-page", "elementor-build-composition"]); ok("lists the tools saved in the image, with no WordPress running");
  const early = await b.rpc("tools/call", { name: "elementor-create-page", arguments: {} });
  assert.equal(early.result.isError, true); assert.match(text(early), /not made yet[\s\S]*create_website/); ok("a call before the website exists says to call create_website first");
  assert.equal(seen.length, 0); ok("WordPress was not contacted");
  assert.equal((await b.rpc("ping")).result && true, true);
  assert.equal((await b.rpc("resources/list")).error.code, -32601); ok("ping answers; unknown methods get 'method not found'");
  await b.close();
}
{
  // 2) With the box's login: calls are forwarded with Basic auth, a session and the protocol header.
  fs.writeFileSync(boxFile, JSON.stringify({ user: "lc", appPassword: "APP PASS" }));
  const b = bridge({ LC_MCP_URL: url });
  await b.rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {} });
  const r = await b.rpc("tools/call", { name: "elementor-create-page", arguments: { title: "Home" } });
  assert.deepEqual(JSON.parse(text(r)), { called: "elementor-create-page", args: { title: "Home" } }); ok("forwards the call and returns WordPress's answer (event stream read)");
  assert.deepEqual(seen.map((s) => s.method), ["initialize", "notifications/initialized", "tools/call"]); ok("one session: initialize, initialized, then the call");
  assert.ok(seen.every((s) => s.protocol === "2025-06-18")); assert.equal(seen[2].session, "s1"); ok("sends the protocol version and the session id");
  await b.rpc("tools/call", { name: "elementor-build-composition", arguments: {} });
  assert.equal(seen.filter((s) => s.method === "initialize").length, 1); ok("the session is reused for the next call");
  sessions = new Set();  // WordPress restarted: every session is gone
  const again = await b.rpc("tools/call", { name: "elementor-build-composition", arguments: { post_id: 5 } });
  assert.equal(JSON.parse(text(again)).called, "elementor-build-composition"); assert.equal(seen.filter((s) => s.method === "initialize").length, 2); ok("an expired session is started again and the call goes through");
  await b.close();
}
{
  // 3) WordPress down: a plain next step for the agent.
  const b = bridge({ LC_MCP_URL: "http://127.0.0.1:9/wp-json/mcp/mcp-adapter-default-server" });
  const r = await b.rpc("tools/call", { name: "elementor-create-page", arguments: {} });
  assert.equal(r.result.isError, true); assert.match(text(r), /not answering[\s\S]*restart/); ok("WordPress not answering: tells the agent to restart it");
  await b.close();
}
{
  // 4) The wiring: both agents in a website box get the bridge; a box without WordPress does not.
  const { claudeMcpConfig } = await import("../src/claudecode/sandboxClaude.js");
  const { sandboxOpenCodeConfig } = await import("../src/opencode/sandboxHost.js");
  const { ELEMENTOR_MCP_BIN, wordpressTemplate } = await import("../src/wpbox/railwayRecipe.js");
  const { ELEMENTOR_NOTE, WP_SANDBOX_NOTE, NO_WEBSITE_YET_NOTE } = await import("../src/wpbox/sandboxSite.js");
  assert.equal((claudeMcpConfig({ publicUrl: "https://lc.test", siteId: "s", jobId: "j", pass: "P" }).mcpServers as any).elementor.command, ELEMENTOR_MCP_BIN); ok("Claude Code in a website box gets the elementor server");
  const model = { providerID: "openai", modelID: "gpt-5.5" };
  const withWp = sandboxOpenCodeConfig({ model, publicUrl: "https://lc.test", siteId: "s", jobId: "j", pass: "P", wordpress: true }) as any;
  const noWp = sandboxOpenCodeConfig({ model, publicUrl: "https://lc.test", siteId: "s", jobId: "j", pass: "P" }) as any;
  assert.deepEqual(withWp.mcp.elementor.command, [ELEMENTOR_MCP_BIN]); assert.equal(withWp.permission["elementor_*"], "allow"); assert.equal(noWp.mcp.elementor, undefined);
  ok("OpenCode gets it only in a box with WordPress (a plain shell image has no bridge)");
  const recipe = wordpressTemplate({ version: "1.5.1", downloadUrl: "https://example.test/lc.zip" }).instructions;
  const put = recipe.findIndex((i) => i.includes(`> ${ELEMENTOR_MCP_BIN}`)), bake = recipe.indexOf("bash /opt/lc/bake.sh");
  assert.ok(put >= 0 && put < bake); ok("the Railway image installs the bridge before the bake (which saves the tool list with it)");
  const bakeSh = fs.readFileSync("docker/wpbox/bake.sh", "utf8");
  assert.match(bakeSh, /option update elementor_mcp_enabled 1/); assert.match(bakeSh, /page-full-width/); assert.match(bakeSh, /--dump-tools > \/opt\/lc\/elementor-tools\.json/);
  ok("the bake switches Elementor's MCP on, adds the full-width page template and saves the tool list");
  assert.ok(WP_SANDBOX_NOTE.includes(ELEMENTOR_NOTE) && NO_WEBSITE_YET_NOTE.includes(ELEMENTOR_NOTE)); assert.match(ELEMENTOR_NOTE, /page-full-width[\s\S]*HEADER, FOOTER/);
  ok("the agent is told: pages with Elementor's tools, header/footer/menus in the theme");
}

server.close();
fs.rmSync(dir, { recursive: true, force: true });
console.log("elementor-mcp: all passed");
