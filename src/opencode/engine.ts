import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createOpencodeClient, type Config, type OpencodeClient } from "@opencode-ai/sdk/v2/client";
import { createOpencodeServer } from "@opencode-ai/sdk/v2/server";
import { MCP_NAME, openCodeConfig, parseOpenCodeModel } from "./config.js";

/**
 * Runs ONE Livecraft chat request in OpenCode ("opencode:<provider>/<model>").
 *
 *   OpenCode server (a child process, locked-down config, empty scratch folder)
 *     └─ session: our system prompt + the conversation so far
 *          └─ tools: only Livecraft's, over our MCP endpoint for this chat (/mcp/:siteId?jobId=...)
 *               └─ every call passes JobRunner.gateToolCall (browser policy, approvals, approval mode)
 *
 * What this adapter maps back into the chat: streamed text, the final answer, token usage, errors and Stop. Tool calls
 * are NOT mapped from OpenCode's events: our MCP endpoint already records each one (timeline, change ledger, UI
 * summaries) as it runs, so they are counted once, by the side that executed them.
 *
 * OpenCode's own permission prompts are a safety net only: Livecraft tools are "allow" there (the backend gate decides)
 * and everything else is off, so any prompt that still arrives is answered "reject".
 */

export interface OpenCodeHost { client: OpencodeClient; close(): void }
/** Starts an OpenCode server for this config and returns a client for it. Tests pass a fake one. */
export type StartOpenCodeHost = (config: Config, directory: string) => Promise<OpenCodeHost>;

/** Default: `opencode serve` as a child process (the `opencode` binary must be installed: LC_OPENCODE_BIN is not supported by the SDK, so it must be on PATH). */
export const spawnOpenCodeHost: StartOpenCodeHost = async (config, directory) => {
  const server = await createOpencodeServer({ hostname: "127.0.0.1", port: 0, config, timeout: Number(process.env.LC_OPENCODE_START_TIMEOUT_MS ?? 20_000) });
  return { client: createOpencodeClient({ baseUrl: server.url, directory }), close: () => server.close() };
};

export interface OpenCodeRun {
  /** "opencode:<provider>/<model>" */
  model: string;
  system: string;
  /** Rewrites the system prompt once the host is up (a sandbox's WordPress gets its address only then). */
  refreshSystem?: (system: string) => string | Promise<string>;
  prompt: string;
  title?: string;
  mcpUrl: string;
  mcpHeaders: Record<string, string>;
  providerKeys?: Record<string, string>;
  subagents?: boolean;
  /** Use this OpenCode config instead of the locked-down one (OpenCode in a sandbox: its own tools on). */
  config?: Config;
  /** OpenCode's working folder; default: a new empty temp folder on this machine. */
  directory?: string;
  abortSignal: AbortSignal;
  /**
   * The time the agent gets for its work, counted from when its host is up: starting a sandbox (the first one builds
   * an image, minutes) does not eat into it. abortSignal still stops everything, setup included.
   */
  workTimeoutMs?: number;
  startHost?: StartOpenCodeHost;
  onTextDelta?: (text: string) => void;
  onLog?: (level: "info" | "warn" | "error", message: string) => void;
  /** OpenCode's todo list changed (its todowrite tool): the whole list, as OpenCode has it. */
  onPlan?: (items: { content: string; status: string }[]) => void;
  /**
   * One of OpenCode's OWN tools (bash, edit, task, browser_*, ...) started or finished, in the main session or in a
   * subagent (`agent` names it). Livecraft tools are not reported here: our MCP endpoint records them itself.
   */
  onTool?: (t: { phase: "start" | "end"; callID: string; tool: string; input: unknown; ok?: boolean; error?: string; output?: string; agent?: string }) => void;
  /** Once per finished model message: its tokens. */
  onUsage?: (u: { input: number; output: number; cacheRead: number; cacheWrite: number; model: string }) => void;
}

export interface OpenCodeResult { text: string; sessionID: string; usage: { input: number; output: number } }

export async function runOpenCode(r: OpenCodeRun): Promise<OpenCodeResult> {
  const model = parseOpenCodeModel(r.model);
  const config = r.config ?? openCodeConfig({ model, mcpUrl: r.mcpUrl, mcpHeaders: r.mcpHeaders, providerKeys: r.providerKeys, subagents: r.subagents });
  // An empty folder: OpenCode treats its working folder as "the project". Ours has nothing in it to read or change.
  const ownDir = !r.directory;
  const directory = r.directory ?? fs.mkdtempSync(path.join(os.tmpdir(), "lc-opencode-"));
  const stop = new AbortController();
  let host: OpenCodeHost | null = null;
  let aborting: Promise<void> | undefined;
  try {
    host = await (r.startHost ?? spawnOpenCodeHost)(config, directory);
    // From here on the work clock runs (if there is one).
    const abortSignal = r.workTimeoutMs ? AbortSignal.any([r.abortSignal, AbortSignal.timeout(r.workTimeoutMs)]) : r.abortSignal;
    const signal = AbortSignal.any([abortSignal, stop.signal]);
    const client = host.client;
    const { stream } = await client.event.subscribe({}, { signal, sseMaxRetryAttempts: 2 } as any);

    // Read events from the start, so nothing the session emits before we look is missed.
    const queue: any[] = [];
    const waiter = { wake: null as null | (() => void) };
    const state = { ended: null as unknown, done: false };
    let connected!: () => void;
    const isConnected = new Promise<void>((res) => { connected = res; });
    (async () => {
      try { for await (const e of stream as AsyncIterable<any>) { if (e?.type === "server.connected") connected(); queue.push(e); waiter.wake?.(); } }
      catch (e) { state.ended = e; }
      finally { state.done = true; waiter.wake?.(); }
    })();
    await Promise.race([isConnected, new Promise((res) => setTimeout(res, 3_000))]);

    const created: any = await client.session.create({ title: r.title ?? "Livecraft chat" }, { throwOnError: true } as any);
    const sessionID: string = created.data?.id ?? created.id;
    // Stop: tell OpenCode to stop the session (awaited in finally, so the server is not shut down under that request).
    const onAbort = () => { aborting ??= client.session.abort({ sessionID }).then(() => {}, () => {}); };
    if (abortSignal.aborted) onAbort();
    else abortSignal.addEventListener("abort", onAbort, { once: true });
    const system = r.refreshSystem ? await r.refreshSystem(r.system) : r.system;
    await client.session.promptAsync({ sessionID, system, model, parts: [{ type: "text", text: r.prompt }] }, { throwOnError: true } as any);
    r.onLog?.("info", `OpenCode session ${sessionID} started (${model.providerID}/${model.modelID}, tools: ${r.config ? "its own + " : ""}${MCP_NAME}${r.config ? " + browser" : " only"})`);

    const role = new Map<string, string>();                 // messageID → user | assistant
    const textParts = new Map<string, { messageID: string; text: string; synthetic?: boolean }>();
    const partKind = new Map<string, string>();             // partID → text | tool | ...
    const usage = new Map<string, { input: number; output: number; cacheRead: number; cacheWrite: number; model: string }>();
    let lastAssistant = "";
    // Subagents (OpenCode's task tool) work in child sessions: their tool calls belong to this chat too.
    const children = new Map<string, string>(); // child sessionID -> its title
    const toolState = new Map<string, string>();   // callID -> last status reported

    for (;;) {
      if (abortSignal.aborted) throw abortSignal.reason ?? new Error("Stopped");
      const e = queue.shift();
      if (!e) {
        if (state.done) throw state.ended ?? new Error("OpenCode closed the event stream before the answer was finished.");
        await new Promise<void>((res) => { waiter.wake = res; });
        waiter.wake = null;
        continue;
      }
      const p = e.properties ?? {};
      if (process.env.LC_OPENCODE_EVENT_LOG) fs.appendFileSync(process.env.LC_OPENCODE_EVENT_LOG, JSON.stringify(e).slice(0, 600) + "\n");
      if (e.type === "session.created" || e.type === "session.updated") {
        const info = p.info ?? {};
        if (info.parentID && (info.parentID === sessionID || children.has(info.parentID)) && !children.has(info.id)) children.set(info.id, String(info.title ?? "subagent"));
        continue;
      }
      // A tool part's later updates carry only properties.sessionID (not part.sessionID): read it from there.
      const partSid = p.part?.sessionID ?? p.sessionID;
      if (e.type === "message.part.updated" && p.part?.type === "tool" && (partSid === sessionID || children.has(partSid))) {
        const part = p.part, st = part.state ?? {};
        const tool = String(part.tool ?? "");
        const prev = toolState.get(part.callID);
        const agent = partSid === sessionID ? undefined : children.get(partSid);
        // The task tool names its child session as soon as it runs.
        const child = st.metadata?.sessionId;
        if (tool === "task" && typeof child === "string" && !children.has(child)) children.set(child, String(st.title ?? st.input?.description ?? "subagent"));
        if (!tool.startsWith(`${MCP_NAME}_`) && !/^todo(write|read)$/.test(tool)) {
          if ((!prev || prev === "pending") && (st.status === "running" || st.status === "completed" || st.status === "error")) r.onTool?.({ phase: "start", callID: part.callID, tool, input: st.input, agent });
          if ((st.status === "completed" || st.status === "error") && prev !== "completed" && prev !== "error") {
            r.onTool?.({ phase: "end", callID: part.callID, tool, input: st.input, ok: st.status === "completed", error: st.error ? String(st.error).slice(0, 500) : undefined, output: typeof st.output === "string" ? st.output.slice(0, 2000) : undefined, agent });
          }
        }
        if (st.status) toolState.set(part.callID, st.status);
        if (partSid !== sessionID) continue;
      }
      if (p.sessionID && p.sessionID !== sessionID) continue;
      if (e.type === "message.updated") {
        const info = p.info ?? {};
        role.set(info.id, info.role);
        if (info.role === "assistant") {
          lastAssistant = info.id;
          if (info.time?.completed && info.tokens) {
            usage.set(info.id, { input: info.tokens.input ?? 0, output: (info.tokens.output ?? 0) + (info.tokens.reasoning ?? 0), cacheRead: info.tokens.cache?.read ?? 0, cacheWrite: info.tokens.cache?.write ?? 0, model: `${info.providerID}/${info.modelID}` });
          }
          if (info.error) r.onLog?.("warn", `OpenCode: ${info.error.name ?? "error"} ${info.error.data?.message ?? ""}`.trim());
        }
      } else if (e.type === "message.part.updated") {
        const part = p.part ?? {};
        partKind.set(part.id, part.type);
        if (part.type === "text") textParts.set(part.id, { messageID: part.messageID, text: String(part.text ?? ""), synthetic: part.synthetic });
      } else if (e.type === "message.part.delta") {
        if (p.field === "text" && partKind.get(p.partID) !== "tool" && role.get(p.messageID) !== "user") r.onTextDelta?.(String(p.delta ?? ""));
      } else if (e.type === "todo.updated") {
        if (Array.isArray(p.todos)) r.onPlan?.(p.todos.map((t: any) => ({ content: String(t?.content ?? ""), status: String(t?.status ?? "pending") })));
      } else if (e.type === "permission.asked") {
        // Nothing should ask: our tools are allowed (the backend gate decides), everything else is off.
        r.onLog?.("warn", `OpenCode asked for "${p.permission}" - refused (only Livecraft's tools are allowed, and the backend decides on those).`);
        await client.permission.reply({ requestID: p.id, reply: "reject", message: "Not available in Livecraft. Use the livecraft_* tools." }).catch(() => {});
      } else if (e.type === "session.error") {
        const err = p.error ?? {};
        if (err.name === "MessageAbortedError" && abortSignal.aborted) throw abortSignal.reason ?? new Error("Stopped");
        throw new Error(`OpenCode: ${err.data?.message ?? err.name ?? "the session failed"}`);
      } else if (e.type === "session.idle" || (e.type === "session.status" && p.status?.type === "idle")) {
        break;
      }
    }

    for (const u of usage.values()) r.onUsage?.(u);
    const total = [...usage.values()].reduce((a, u) => ({ input: a.input + u.input, output: a.output + u.output }), { input: 0, output: 0 });
    const text = [...textParts.values()].filter((t) => t.messageID === lastAssistant && !t.synthetic).map((t) => t.text).join("\n").trim();
    return { text, sessionID, usage: total };
  } finally {
    if (aborting) await Promise.race([aborting, new Promise((res) => setTimeout(res, 2_000))]);
    stop.abort();
    try { host?.close(); } catch { /* already gone */ }
    if (ownDir) fs.rmSync(directory, { recursive: true, force: true });
  }
}
