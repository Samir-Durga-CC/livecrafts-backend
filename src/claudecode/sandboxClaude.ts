import crypto from "node:crypto";
import { CLAUDE_CODE_DIR, WP_MCP_BIN } from "../wpbox/railwayRecipe.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RUN_AS_LC, SANDBOX_PATHS, shQuote, type ShellSandboxProvider } from "../shellSandbox/index.js";
import { enterSiteBox, SANDBOX_OC_PORT, type SandboxWordPress, type SiteBox } from "../opencode/sandboxHost.js";
import type { OpenCodeResult, OpenCodeRun } from "../opencode/engine.js";

/**
 * Claude Code as the coding agent in a site's sandbox ("claudecode:<model>"): the real `claude` CLI, with its own
 * tools (bash, files, web, subagents, its todo list), on the same machine as the site's WordPress, plus two MCP servers:
 *
 *   livecraft  the backend's tools for this chat (WordPress changes, approvals, history), through the backend gate;
 *   steel      Playwright MCP on Steel (mcp__steel__browser_*), through the backend's CDP relay: the person watches it live.
 *
 * The backend reaches it through a small bridge in the box (docker/claudebox/bridge.mjs, on the sandbox's public port):
 * it starts `claude -p --output-format stream-json` and keeps its output, so a cut connection just reads on.
 *
 * Sign-in: a Claude subscription token (`claude setup-token`, settings.claudeOauthToken) for testing - your own use
 * only - or, when there is none, the backend's Anthropic API key through the model relay (the sandbox only ever holds
 * its chat pass then). Production uses the API key.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_SRC = path.resolve(HERE, "../../docker/claudebox/bridge.mjs");
const BRIDGE_PATH = "/opt/lc/claude-bridge.mjs";
/** Claude Code: baked into the image (railwayRecipe.ts); installed into the box the first time if an older image lacks it. */
const CC_DIR = CLAUDE_CODE_DIR;
const CC_BIN = process.env.LC_CLAUDE_BIN || `${CC_DIR}/node_modules/.bin/claude`;
const CC_PACKAGE = process.env.LC_CLAUDE_CODE_PACKAGE || "@anthropic-ai/claude-code";

export interface ClaudeSandbox {
  provider: ShellSandboxProvider;
  wordpress: SandboxWordPress & { keep: NonNullable<SandboxWordPress["keep"]> };
  publicUrl: string;
  siteId: string;
  jobId: string;
  /** The chat pass (sandboxAuth.ts): opens this chat's MCP, browser relay and model relay, nothing else. */
  pass: string;
  /** "claude-code" model: sonnet, opus, haiku or a full id. */
  model: string;
  /** A Claude subscription token for testing; unset = the backend's API key through the relay. */
  oauthToken?: string;
}

/** The MCP servers Claude Code gets (written to a file in the box, `--mcp-config`). */
export function claudeMcpConfig(o: { publicUrl: string; siteId: string; jobId: string; pass: string }) {
  const pub = o.publicUrl.replace(/\/+$/, "");
  const ws = pub.replace(/^http/, "ws");
  return {
    mcpServers: {
      livecraft: { type: "http", url: `${pub}/mcp/${o.siteId}?jobId=${encodeURIComponent(o.jobId)}`, headers: { "X-Livecrafts-Sandbox": o.pass } },
      steel: { type: "stdio", command: SANDBOX_PATHS.playwrightMcp, args: ["--cdp-endpoint", `${ws}/sandbox/cdp?token=${o.pass}`, "--isolated", "--viewport-size", "1280x800"] },
      // The box WordPress's own tools: Elementor (page bodies) and the Astra theme (header, footer, colours, fonts).
      // Listed even before the website is made (lc-wp-mcp).
      elementor: { type: "stdio", command: WP_MCP_BIN, args: ["elementor"] },
      astra: { type: "stdio", command: WP_MCP_BIN, args: ["astra"] },
    },
  };
}

/** The chat's system prompt, said the way Claude Code names its tools, plus what its machine and browser are. */
export function claudeCodeSystem(sys: string): string {
  return sys
    // Every Livecraft and browser tool under the name Claude Code gives it (livecraft_load_skill -> mcp__livecraft__load_skill):
    // a name it does not recognise sends it to a built-in tool of its own instead (its Skill command for load_skill).
    .replace(/\blivecraft_(<name>|\*|[a-z][a-z0-9_]*)/g, "mcp__livecraft__$1")
    .replace(/\bsteel_browser_(\*|[a-z][a-z0-9_]*)/g, "mcp__steel__browser_$1")
    .replace(/todowrite/g, "TodoWrite")
    + "\n\nYOUR MACHINE: you are Claude Code on a Linux machine of your own (folder /work; PHP, WP-CLI, ImageMagick, ffmpeg, node, git; internet), the same machine the website's WordPress runs on. "
    + "Use your own tools there: Bash, Read/Edit/Write, WebFetch, and the Task tool for independent pieces of work (subagents run in parallel). "
    + "YOUR BROWSER is the mcp__steel__browser_* tools: a real Chromium the person watches live. Use it like a person would: browser_navigate, browser_snapshot to read the page (prefer it over screenshots), "
    + "browser_click / browser_type / browser_press_key / browser_hover, scroll with browser_press_key (PageDown, End) or browser_evaluate (window.scrollBy), browser_take_screenshot when you need to see the layout, "
    + "browser_tabs for tabs, browser_wait_for for slow pages. Check your work in it before you say something is done. "
    + "TABS: one browser, many tabs - browser_tabs (list, new, select, close); open several sites side by side and close tabs you are done with. The person sees every tab in their Browser pane and can open tabs of their own there: leave their tabs alone unless they ask. "
    + "BEFORE YOU SAY DONE: after changing the site, reload the page in your browser and look at it, then call mcp__livecraft__show_in_workspace with reload true so the person's preview shows the new site - never say it is done (or cleaned up) before you have seen the new page. "
    + "LINKS: to show the person a page, give the full https address in your answer; a click opens it in a new tab of their Browser pane. "
    + "YOUR WEBSITE'S MACHINE: mcp__livecraft__website - status, start, restart (WordPress hung or broke), stop (save and stop after this reply). "
    + "Your own browser down? Say so plainly and use mcp__livecraft__screenshot_page; do not install a browser in this machine. "
    + "SIGN-INS: For sandbox wp-admin, call mcp__livecraft__request_sign_in on the login page for automatic sign-in. Never ask the person for sandbox credentials. For other sites, when a page needs a login, a captcha or a code, open it in your browser and call mcp__livecraft__request_sign_in with one sentence for the person: they sign in on your page themselves and hand it back, then you continue. Never ask for passwords in chat and never type credentials yourself. "
    + "Changes to the customer's WordPress site still go through the mcp__livecraft__* tools (they keep the history and ask the person when needed).";
}

/** Claude Code's command line and environment for one chat request. */
export function claudeInvocation(o: { model: string; system: string; mcpFile: string; publicUrl: string; pass: string; oauthToken?: string }) {
  const args = [
    "-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
    "--model", o.model,
    // Its own machine: its own tools need no second yes. Livecraft's tools still pass the backend gate.
    "--permission-mode", "bypassPermissions",
    "--mcp-config", o.mcpFile, "--strict-mcp-config",
    // Appended, not replaced: Claude Code keeps its own system prompt (a subscription sign-in needs it).
    "--append-system-prompt", o.system,
  ];
  const env: Record<string, string> = {
    HOME: SANDBOX_PATHS.home, USER: "lc", LANG: "C.UTF-8", PATH: "/usr/local/bin:/usr/bin:/bin",
    XDG_CACHE_HOME: "/home/lc/.cache", XDG_CONFIG_HOME: "/home/lc/.config",
    DISABLE_AUTOUPDATER: "1", DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    // A browser tool call (a slow page) may take a while.
    MCP_TOOL_TIMEOUT: "660000", MCP_TIMEOUT: "60000", // (a sign-in handed to the person waits up to 10 min)
  };
  if (o.oauthToken) env.CLAUDE_CODE_OAUTH_TOKEN = o.oauthToken;
  else { env.ANTHROPIC_BASE_URL = `${o.publicUrl.replace(/\/+$/, "")}/sandbox/llm/anthropic`; env.ANTHROPIC_API_KEY = o.pass; }
  return { bin: CC_BIN, args, env, cwd: SANDBOX_PATHS.work };
}

/** Starts (or finds) the bridge in the box and makes sure Claude Code is installed there. Returns how to call it. */
async function ensureBridge(p: ShellSandboxProvider, box: SiteBox, onLog?: OpenCodeRun["onLog"]): Promise<{ base: string; auth: string }> {
  const b = box as SiteBox & { claudeBridge?: { base: string; auth: string } };
  if (b.claudeBridge) {
    const ok = await fetch(`${b.claudeBridge.base}/health`, { signal: AbortSignal.timeout(8_000) }).then((r) => r.ok, () => false);
    if (ok) return b.claudeBridge;
  }
  const t0 = Date.now();
  const install = `test -x ${CC_BIN} || (mkdir -p ${CC_DIR} && cd ${CC_DIR} && npm i --no-audit --no-fund ${CC_PACKAGE} >/tmp/cc-install.log 2>&1 && chmod -R a+rX ${CC_DIR}); test -x ${CC_BIN} && echo cc-ok || tail -5 /tmp/cc-install.log`;
  const put = `mkdir -p /opt/lc && echo ${fs.readFileSync(BRIDGE_SRC).toString("base64")} | base64 -d > ${BRIDGE_PATH} && chmod 644 ${BRIDGE_PATH} && echo put-ok`;
  const [inst, wrote] = await Promise.all([p.exec(box.sandboxId, install, 240), p.exec(box.sandboxId, put, 30)]);
  if (!/cc-ok/.test(inst.stdout)) throw new Error(`Claude Code could not be installed in the sandbox: ${(inst.stdout + inst.stderr).slice(-400)}`);
  if (!/put-ok/.test(wrote.stdout)) throw new Error(`The sandbox bridge could not be written: ${(wrote.stderr || wrote.stdout).slice(0, 300)}`);
  // One agent per box at a time: whatever ran on its public port before (an OpenCode server, an older bridge) goes.
  await p.exec(box.sandboxId, "pkill -f '[o]pencode serve' >/dev/null 2>&1; pkill -f '[c]laude-bridge.mjs' >/dev/null 2>&1; exit 0", 20).catch(() => {});
  const password = crypto.randomBytes(24).toString("base64url");
  const start = `cd ${SANDBOX_PATHS.work} && LC_BRIDGE_PASSWORD=${password} LC_BRIDGE_PORT=${SANDBOX_OC_PORT} nohup node ${BRIDGE_PATH} > /home/lc/claude-bridge.log 2>&1 & sleep 0.5; echo started`;
  const r = await p.exec(box.sandboxId, `${RUN_AS_LC} sh -c ${shQuote(start)}`, 30);
  if (!/started/.test(r.stdout)) throw new Error(`The sandbox bridge did not start: ${(r.stderr || r.stdout).slice(0, 300)}`);
  const base = box.ocBase.replace(/\/+$/, "");
  const until = Date.now() + 60_000;
  for (let wait = 400; ; wait = Math.min(wait * 1.5, 3_000)) {
    if (await fetch(`${base}/health`, { signal: AbortSignal.timeout(8_000) }).then((x) => x.ok, () => false)) break;
    if (Date.now() > until) {
      const log = await p.exec(box.sandboxId, "tail -20 /home/lc/claude-bridge.log", 20).then((x) => x.stdout, () => "");
      throw new Error(`The sandbox bridge did not answer at ${base}.${log ? ` Its log: ${log.slice(-400)}` : ""}`);
    }
    await new Promise((res) => setTimeout(res, wait));
  }
  b.claudeBridge = { base, auth: `Bearer ${password}` };
  onLog?.("info", `Claude Code ready in the site's sandbox in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  return b.claudeBridge;
}

/** Reads a run's lines from the bridge, reconnecting from the last line when a connection drops. */
async function* runLines(bridge: { base: string; auth: string }, id: string, signal: AbortSignal): AsyncGenerator<any> {
  let from = 0, failures = 0;
  for (;;) {
    if (signal.aborted) return;
    let res: Response;
    try {
      res = await fetch(`${bridge.base}/events/${id}?from=${from}`, { headers: { authorization: bridge.auth }, signal });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    } catch (e) {
      if (signal.aborted) return;
      if (++failures > 8) throw new Error(`Lost the connection to Claude Code in the sandbox (${(e as Error).message}).`);
      await new Promise((r) => setTimeout(r, Math.min(500 * 2 ** failures, 8_000)));
      continue;
    }
    failures = 0;
    let buf = "";
    try {
      for await (const chunk of res.body as any as AsyncIterable<Uint8Array>) {
        buf += Buffer.from(chunk).toString("utf8");
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line) continue;
          let m: any; try { m = JSON.parse(line); } catch { from++; continue; }
          if (m?._bridge === "ping") continue;
          from++;
          yield m;
          if (m?._bridge === "exit") return;
        }
      }
    } catch (e) { if (signal.aborted) return; /* cut: read on from `from` */ }
  }
}

/** The text of a tool result block (string, or text parts). */
const resultText = (c: unknown): string =>
  typeof c === "string" ? c : Array.isArray(c) ? c.map((x: any) => (x?.type === "text" ? String(x.text ?? "") : x?.type === "image" ? "[image]" : "")).filter(Boolean).join("\n") : "";

/** Claude Code's own tools are reported to the chat; Livecraft's are recorded by our MCP endpoint itself. */
const ourTool = (name: string) => name.startsWith("mcp__livecraft__");

/**
 * Maps Claude Code's stream-json events onto the chat (the same callbacks as runOpenCode). Exported for the tests.
 * Returns the final answer once the `result` event arrives.
 */
export function claudeEventMapper(r: Pick<OpenCodeRun, "onTextDelta" | "onTool" | "onPlan" | "onUsage" | "onLog">) {
  const tools = new Map<string, { name: string; input: unknown; agent?: string }>();
  const usage = new Map<string, { input: number; output: number; cacheRead: number; cacheWrite: number; model: string }>();
  const taskTitles = new Map<string, string>(); // Task tool_use id -> its description (the subagent's name)
  let result: { text: string; isError: boolean; sessionId: string } | null = null;
  let lastStderr = "";
  return {
    handle(m: any) {
      if (m?._bridge === "stderr") { lastStderr = String(m.text ?? ""); r.onLog?.("warn", `Claude Code: ${lastStderr.slice(0, 300)}`); return; }
      if (m?._bridge === "exit") { if (!result) throw new Error(`Claude Code stopped before it answered (exit ${m.code}).${lastStderr ? ` ${lastStderr.slice(0, 300)}` : ""}`); return; }
      const agent = m.parent_tool_use_id ? taskTitles.get(m.parent_tool_use_id) ?? "subagent" : undefined;
      if (m.type === "stream_event" && !m.parent_tool_use_id) {
        const ev = m.event ?? {};
        if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta") r.onTextDelta?.(String(ev.delta.text ?? ""));
        return;
      }
      if (m.type === "assistant") {
        const msg = m.message ?? {};
        if (msg.id && msg.usage) {
          const u = msg.usage;
          usage.set(msg.id, { input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0, model: String(msg.model ?? "claude") });
        }
        for (const c of msg.content ?? []) {
          if (c?.type !== "tool_use" || tools.has(c.id)) continue;
          const name = String(c.name ?? "");
          tools.set(c.id, { name, input: c.input, agent });
          if (name === "Task" || name === "Agent") taskTitles.set(c.id, String(c.input?.description ?? c.input?.subagent_type ?? "subagent"));
          if (name === "TodoWrite" && Array.isArray(c.input?.todos)) {
            r.onPlan?.(c.input.todos.map((t: any) => ({ content: String(t?.content ?? t?.activeForm ?? ""), status: String(t?.status ?? "pending") })));
            continue;
          }
          if (!ourTool(name)) r.onTool?.({ phase: "start", callID: c.id, tool: name, input: c.input, agent });
        }
        return;
      }
      if (m.type === "user") {
        for (const c of m.message?.content ?? []) {
          if (c?.type !== "tool_result") continue;
          const t = tools.get(c.tool_use_id);
          if (!t || ourTool(t.name) || t.name === "TodoWrite") continue;
          const text = resultText(c.content);
          r.onTool?.({ phase: "end", callID: c.tool_use_id, tool: t.name, input: t.input, ok: !c.is_error, error: c.is_error ? text.slice(0, 500) : undefined, output: text.slice(0, 2000), agent: t.agent });
        }
        return;
      }
      if (m.type === "result") {
        result = { text: String(m.result ?? ""), isError: !!m.is_error || (typeof m.subtype === "string" && m.subtype.startsWith("error")), sessionId: String(m.session_id ?? "") };
        for (const u of usage.values()) r.onUsage?.(u);
        if (result.isError) throw new Error(`Claude Code: ${result.text || m.subtype || "the run failed"}`);
      }
    },
    get result() { return result; },
    usage: () => [...usage.values()].reduce((a, u) => ({ input: a.input + u.input, output: a.output + u.output }), { input: 0, output: 0 }),
  };
}

// A separate CLI process uses the live bridge without acquiring the website's turn lock.
type SideAgent = (system: string, prompt: string, signal: AbortSignal, usage: OpenCodeRun["onUsage"]) => Promise<string>;
const sideAgents = new Map<string, SideAgent>();
export const activeClaudeSideAgent = (jobId: string) => sideAgents.get(jobId);

export function claudeSideAgent(bridge: { base: string; auth: string }, model: string, env: Record<string, string>): SideAgent {
  return async (system, prompt, signal, onUsage) => {
    const headers = { authorization: bridge.auth, "content-type": "application/json" };
    const args = ["-p", "--output-format", "stream-json", "--verbose", "--model", model,
      "--tools", "", "--strict-mcp-config", "--no-session-persistence", "--system-prompt", system];
    const res = await fetch(bridge.base + "/side", { method: "POST", headers, signal,
      body: JSON.stringify({ bin: CC_BIN, args, cwd: SANDBOX_PATHS.work, env, stdin: prompt }) });
    if (!res.ok) throw new Error("The sandbox could not start a side question.");
    const { id } = await res.json() as { id: string };
    const map = claudeEventMapper({ onUsage });
    try {
      for await (const line of runLines(bridge, id, signal)) map.handle(line);
      signal.throwIfAborted();
      if (!map.result?.text.trim()) throw new Error("No answer from the sandbox.");
      return map.result.text.trim();
    } finally {
      if (!map.result) void fetch(bridge.base + "/stop/" + id, { method: "POST", headers, signal: AbortSignal.timeout(5000) }).catch(() => {});
    }
  };
}

/** Runs one chat request with Claude Code in the site's sandbox. Same shape as runOpenCode, so jobs.ts can pick either. */
export async function runClaudeCodeInSandbox(r: OpenCodeRun & { sandbox: ClaudeSandbox }): Promise<OpenCodeResult> {
  const sb = r.sandbox, p = sb.provider;
  // WordPress (a woken site: ~8 s) and Claude Code's bridge (~4 s) start side by side.
  const { box, close } = await enterSiteBox({ provider: p, wordpress: sb.wordpress, onLog: r.onLog, wpInBackground: true });
  let side: SideAgent | undefined;
  let runId = "";
  let bridge: { base: string; auth: string } | null = null;
  const stopRun = () => { if (bridge && runId) void fetch(`${bridge.base}/stop/${runId}`, { method: "POST", headers: { authorization: bridge.auth }, signal: AbortSignal.timeout(8_000) }).catch(() => {}); };
  try {
    const [br] = await Promise.all([ensureBridge(p, box, r.onLog), box.wp]);
    bridge = br;
    // From here on the work clock runs (if there is one).
    const signal = r.workTimeoutMs ? AbortSignal.any([r.abortSignal, AbortSignal.timeout(r.workTimeoutMs)]) : r.abortSignal;
    signal.addEventListener("abort", stopRun, { once: true });
    const system = r.refreshSystem ? await r.refreshSystem(r.system) : r.system;
    const mcpFile = `/home/lc/.lc-mcp-${sb.jobId.replace(/[^\w-]/g, "")}.json`;
    const mcp = Buffer.from(JSON.stringify(claudeMcpConfig(sb))).toString("base64");
    const wrote = await p.exec(box.sandboxId, `${RUN_AS_LC} sh -c ${shQuote(`umask 077; echo ${mcp} | base64 -d > ${mcpFile} && echo ok`)}`, 30);
    if (!/ok/.test(wrote.stdout)) throw new Error(`Could not write Claude Code's MCP settings in the sandbox: ${(wrote.stderr || wrote.stdout).slice(0, 200)}`);
    const inv = claudeInvocation({ model: sb.model, system, mcpFile, publicUrl: sb.publicUrl, pass: sb.pass, oauthToken: sb.oauthToken });
    side = claudeSideAgent(bridge, sb.model, inv.env);
    sideAgents.set(sb.jobId, side);
    const started = await fetch(`${bridge.base}/run`, { method: "POST", headers: { authorization: bridge.auth, "content-type": "application/json" }, body: JSON.stringify({ ...inv, stdin: r.prompt }), signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) });
    if (!started.ok) throw new Error(`The sandbox bridge refused the run (HTTP ${started.status}).`);
    runId = String(((await started.json()) as any).id ?? "");
    r.onLog?.("info", `Claude Code (${sb.model}, ${sb.oauthToken ? "Claude subscription" : "API key"}) started in sandbox ${box.sandboxId.slice(0, 8)}: its own tools + livecraft + browser on Steel`);
    const map = claudeEventMapper(r);
    for await (const m of runLines(bridge, runId, signal)) map.handle(m);
    if (signal.aborted) throw signal.reason ?? new Error("Stopped");
    const done = map.result;
    if (!done) throw new Error("Claude Code ended without an answer.");
    return { text: done.text.trim(), sessionID: done.sessionId, usage: map.usage() };
  } finally {
    if (side && sideAgents.get(sb.jobId) === side) sideAgents.delete(sb.jobId);
    if (r.abortSignal.aborted) stopRun();
    close();
  }
}
