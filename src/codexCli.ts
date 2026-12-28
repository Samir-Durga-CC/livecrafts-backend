import { writeFileSync } from "node:fs";
import { wsContext } from "./workspaceContext.js";
import { workspaceCliDir } from "./workspaceCli.js";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import os from "node:os";
import fs from "node:fs/promises";
import path from "node:path";
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4Content,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamPart,
  LanguageModelV4Usage,
} from "@ai-sdk/provider";
import { parseReply, brokenNote, render, stdinFor, type CliJob, type CliStatus, type Run, type RunOpts } from "./claudeCli.js";
import { connector } from "./connector.js";

export const CODEX_CLI_MODELS = ["default"];

// Only expose visible slugs, never the rest of the CLI cache. New installs can always use the CLI default.
async function visibleModels(): Promise<string[]> {
  try {
    const home = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
    const cache = JSON.parse(await fs.readFile(path.join(home, "models_cache.json"), "utf8"));
    return cache.models.filter((m: any) => m?.visibility === "list" && typeof m.slug === "string" && /^[\w.-]{1,80}$/.test(m.slug))
      .map((m: any) => m.slug).slice(0, 64);
  } catch { return []; }
}

const id = (p: string) => `${p}${crypto.randomBytes(8).toString("hex")}`;

function execOnce(cmd: string, args: string[], timeoutMs = 10_000): Promise<Run> {
  return new Promise((resolve) => {
    let stdout = "", stderr = "", done = false;
    const finish = (code: number | null) => { if (!done) { done = true; clearTimeout(t); resolve({ stdout, stderr, code }); } };
    const child = spawn(cmd, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const t = setTimeout(() => { try { child.kill(); } catch {} finish(null); }, timeoutMs);
    child.stdout?.on("data", (d) => (stdout += d));
    child.stderr?.on("data", (d) => (stderr += d));
    child.on("error", (e) => { stderr += e.message; finish(null); });
    child.on("close", finish);
  });
}

export function codexArgs(model: string): string[] {
  const args = ["exec", "--json", "--ephemeral", "--skip-git-repo-check", "-s", "read-only", "-c", 'approval_policy="never"'];
  if (model && model !== "default") args.push("-m", model);
  args.push("-");
  return args;
}

const MAX_CODEX_PROMPT_CHARS = 900_000;

/**
 * Format transcript blocks for `codex exec` stdin: strips raw base64 image blobs (which blow past Codex's 1,048,576-char
 * input limit) and trims oldest middle context if still oversized.
 */
export function codexStdin(blocks: any[]): string {
  const compact = blocks.map((b) => {
    if (b?.type === "image" && b?.source?.type === "base64") {
      return { type: "text", text: "[Image attached — see tool output or description]" };
    }
    return b;
  });
  let out = `${JSON.stringify({ type: "user", message: { role: "user", content: compact } })}\n`;
  if (out.length > MAX_CODEX_PROMPT_CHARS) {
    // Keep the last blocks (most recent turns & tool results) within budget.
    const kept: any[] = [];
    let len = 80;
    for (let i = compact.length - 1; i >= 0; i--) {
      const s = JSON.stringify(compact[i]);
      if (len + s.length + 2 > MAX_CODEX_PROMPT_CHARS) break;
      kept.unshift(compact[i]);
      len += s.length + 1;
    }
    out = `${JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text: "[Earlier context trimmed to fit Codex input limit]" }, ...kept] } })}\n`;
  }
  return out;
}

export function codexPrompt(job: Pick<CliJob, "system" | "stdin">): string {
  const full = job.system ? `<system>\n${job.system}\n</system>\n\n${job.stdin}` : job.stdin;
  if (full.length <= MAX_CODEX_PROMPT_CHARS) return full;
  const sys = job.system ? `<system>\n${job.system.slice(0, 120_000)}\n</system>\n\n` : "";
  const budget = Math.max(10_000, MAX_CODEX_PROMPT_CHARS - sys.length);
  return sys + job.stdin.slice(-budget);
}

function runLocalCodex(bin: string, job: CliJob, o: RunOpts, onEvent?: (ev: any) => void): Promise<Run> {
  return new Promise((resolve, reject) => {
    let stdout = "", stderr = "", lineBuf = "", settled = false;
    const child = spawn(bin, codexArgs(job.model), { cwd: os.tmpdir(), windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: codexEnv() });
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(limit);
      o.abortSignal?.removeEventListener("abort", onAbort);
      fn();
    };
    const onAbort = () => { try { child.kill(); } catch {} done(() => reject(new Error("Cancelled"))); };
    if (o.abortSignal?.aborted) { try { child.kill(); } catch {} return reject(new Error("Cancelled")); }
    o.abortSignal?.addEventListener("abort", onAbort, { once: true });
    const limit = setTimeout(() => { try { child.kill(); } catch {} done(() => reject(new Error("Codex CLI timed out."))); }, o.timeoutMs);

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
      if (!onEvent) return;
      lineBuf += chunk;
      let nl: number;
      while ((nl = lineBuf.indexOf("\n")) !== -1) {
        const line = lineBuf.slice(0, nl).trim();
        lineBuf = lineBuf.slice(nl + 1);
        if (!line) continue;
        try { onEvent(JSON.parse(line)); } catch { /* ignore non-json */ }
      }
    });
    child.stderr?.on("data", (chunk: string) => { stderr += chunk; });
    child.on("error", (e) => done(() => reject(e)));
    child.on("close", (code) => {
      if (onEvent && lineBuf.trim()) { try { onEvent(JSON.parse(lineBuf.trim())); } catch { /* ignore */ } }
      done(() => resolve({ stdout, stderr, code }));
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(codexPrompt(job));
  });
}

function usageOf(u: any): LanguageModelV4Usage {
  const input = Number(u?.input_tokens ?? 0);
  const cached = Number(u?.cached_input_tokens ?? 0);
  const output = Number(u?.output_tokens ?? 0);
  const reasoning = Number(u?.reasoning_output_tokens ?? 0);
  return {
    inputTokens: { total: input, noCache: Math.max(0, input - cached), cacheRead: cached, cacheWrite: Number(u?.cache_write_input_tokens ?? 0) },
    outputTokens: { total: output, text: Math.max(0, output - reasoning), reasoning },
    raw: u ?? undefined,
  };
}

function parseCodexStdout(stdout: string, stderr: string, code: number | null) {
  let text = "";
  let usage: any = null;
  let threadId: string | undefined;
  let errMsg = "";
  for (const raw of stdout.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("{")) continue;
    try {
      const ev = JSON.parse(line);
      if (ev.type === "thread.started" && ev.thread_id) threadId = ev.thread_id;
      if (ev.type === "item.completed" && ev.item?.type === "agent_message" && typeof ev.item.text === "string") {
        text = [text, ev.item.text].filter(Boolean).join("\n\n");
      }
      if (ev.type === "turn.completed" && ev.usage) usage = ev.usage;
      if ((ev.type === "error" || ev.type === "turn.failed") && (ev.message || ev.error?.message)) {
        errMsg = String(ev.message ?? ev.error?.message);
      }
    } catch { /* ignore non-JSON lines */ }
  }
  if (!text && (code !== 0 || errMsg)) {
    const reason = errMsg || stderr.trim() || `Codex CLI exited with code ${code ?? "null"}`;
    if (/model is not supported/i.test(reason)) throw new Error(`${reason} Select Codex CLI · default and retry.`);
    throw new Error(reason);
  }
  return { text, usage, threadId };
}

let cachedStatus: { at: number; s: CliStatus } | null = null;

/**
 * In another workspace (workspaces.ts) Codex runs with that workspace's ChatGPT sign-in (its auth.json in a CODEX_HOME
 * of its own), never this machine's.
 */
function codexEnv(): NodeJS.ProcessEnv | undefined {
  if (!wsContext.isolated()) return undefined;
  const auth = wsContext.credentials().codexAuthJson;
  if (!auth) throw new Error("This workspace has no Codex subscription. An admin can add one in Settings › Workspace (the contents of ~/.codex/auth.json).");
  const home = workspaceCliDir("codex");
  writeFileSync(path.join(home, "auth.json"), auth, { mode: 0o600 });
  const env: NodeJS.ProcessEnv = { ...process.env, CODEX_HOME: home };
  delete env.OPENAI_API_KEY;
  return env;
}

export async function codexCliStatus(force = false): Promise<CliStatus> {
  if (wsContext.isolated()) {
    const viaComputer = connector.codexStatus();
    if (viaComputer) return viaComputer;
    return wsContext.credentials().codexAuthJson ? { installed: true, loggedIn: true, ready: true, models: [] } : { installed: true, loggedIn: false, ready: false, error: "This workspace has no Codex subscription.", fix: "Settings › AI connections: connect Your computer, or paste ~/.codex/auth.json." };
  }
  const remote = connector.codexStatus();
  if (remote) return remote;
  if (!force && cachedStatus && Date.now() - cachedStatus.at < 15_000) return cachedStatus.s;
  const bin = process.env.LC_CODEX_BIN || "codex";
  const ver = await execOnce(bin, ["--version"], 5_000);
  if (ver.code !== 0) {
    const s: CliStatus = {
      ready: false, installed: false, loggedIn: false,
      error: "Codex CLI was not found on this machine.",
      fix: 'Install with "npm install -g @openai/codex" and sign in with "codex login", or connect Your computer.',
    };
    cachedStatus = { at: Date.now(), s };
    return s;
  }
  const version = ver.stdout.trim().split("\n").pop()?.trim();
  const auth = await execOnce(bin, ["login", "status"], 5_000);
  const loggedIn = auth.code === 0;
  const s: CliStatus = {
    models: loggedIn ? await visibleModels() : [],
    ready: loggedIn,
    installed: true,
    version,
    loggedIn,
    ...(loggedIn ? {} : {
      error: "Codex CLI is installed but not signed in.",
      fix: 'Run "codex login" on the backend machine, or connect Your computer.',
    }),
  };
  cachedStatus = { at: Date.now(), s };
  return s;
}

export function codexCliModel(modelId: string, settings: { bin?: string; timeoutMs?: number; maxToolResultChars?: number } = {}): LanguageModelV4 {
  const bin = settings.bin || process.env.LC_CODEX_BIN || "codex";
  const timeoutMs = settings.timeoutMs ?? 240_000;
  const maxTool = settings.maxToolResultChars ?? 30_000;
  const exec = (job: CliJob, o: RunOpts, onEvent?: (ev: any) => void) =>
    !settings.bin && connector.connected() ? connector.run(job, o, onEvent) : runLocalCodex(bin, job, o, onEvent);

  const prepare = (o: LanguageModelV4CallOptions) => {
    const r = render(o, maxTool);
    const job: CliJob = { agent: "codex", model: modelId, system: r.system, stdin: codexStdin(r.blocks), stream: true };
    return { ...r, job };
  };

  return {
    specificationVersion: "v4",
    provider: "codex-cli",
    modelId,
    supportedUrls: {},

    async doGenerate(o): Promise<LanguageModelV4GenerateResult> {
      const p = prepare(o);
      const out = await exec(p.job, { timeoutMs, abortSignal: o.abortSignal });
      const parsed = parseCodexStdout(out.stdout, out.stderr, out.code);
      const reply = parseReply(parsed.text);
      const content: LanguageModelV4Content[] = [];
      const say = reply.broken && !reply.calls.length ? `${reply.text}\n\n${brokenNote(reply.broken)}`.trim() : reply.text;
      if (say) content.push({ type: "text", text: say });
      for (const c of reply.calls) content.push({ type: "tool-call", toolCallId: id("call_"), toolName: c.name, input: JSON.stringify(c.input ?? {}) });
      return {
        content,
        finishReason: { unified: reply.calls.length ? "tool-calls" : "stop", raw: undefined },
        usage: usageOf(parsed.usage),
        warnings: p.warnings,
        response: { id: parsed.threadId, modelId, timestamp: new Date() },
      };
    },

    async doStream(o) {
      const p = prepare(o);
      const textId = id("txt_");
      const stream = new ReadableStream<LanguageModelV4StreamPart>({
        start: async (ctrl) => {
          ctrl.enqueue({ type: "stream-start", warnings: p.warnings });
          try {
            const out = await exec(p.job, { timeoutMs, abortSignal: o.abortSignal });
            const parsed = parseCodexStdout(out.stdout, out.stderr, out.code);
            const reply = parseReply(parsed.text);
            const say = reply.broken && !reply.calls.length ? `${reply.text}\n\n${brokenNote(reply.broken)}`.trim() : reply.text;
            if (say) {
              ctrl.enqueue({ type: "text-start", id: textId });
              ctrl.enqueue({ type: "text-delta", id: textId, delta: say });
              ctrl.enqueue({ type: "text-end", id: textId });
            }
            for (const c of reply.calls) {
              const callId = id("call_");
              const input = JSON.stringify(c.input ?? {});
              ctrl.enqueue({ type: "tool-input-start", id: callId, toolName: c.name });
              ctrl.enqueue({ type: "tool-input-delta", id: callId, delta: input });
              ctrl.enqueue({ type: "tool-input-end", id: callId });
              ctrl.enqueue({ type: "tool-call", toolCallId: callId, toolName: c.name, input });
            }
            ctrl.enqueue({
              type: "finish",
              finishReason: { unified: reply.calls.length ? "tool-calls" : "stop", raw: undefined },
              usage: usageOf(parsed.usage),
            });
          } catch (e) {
            ctrl.enqueue({ type: "error", error: e });
          } finally {
            ctrl.close();
          }
        },
      });
      return { stream };
    },
  };
}
