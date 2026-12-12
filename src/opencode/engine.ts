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
  prompt: string;
  title?: string;
  mcpUrl: string;
  mcpHeaders: Record<string, string>;
  providerKeys?: Record<string, string>;
  subagents?: boolean;
  abortSignal: AbortSignal;
  startHost?: StartOpenCodeHost;
  onTextDelta?: (text: string) => void;
  onLog?: (level: "info" | "warn" | "error", message: string) => void;
  /** OpenCode's todo list changed (its todowrite tool): the whole list, as OpenCode has it. */
  onPlan?: (items: { content: string; status: string }[]) => void;
  /** Once per finished model message: its tokens. */
  onUsage?: (u: { input: number; output: number; cacheRead: number; cacheWrite: number; model: string }) => void;
}

export interface OpenCodeResult { text: string; sessionID: string; usage: { input: number; output: number } }

export async function runOpenCode(r: OpenCodeRun): Promise<OpenCodeResult> {
  const model = parseOpenCodeModel(r.model);
  const config = openCodeConfig({ model, mcpUrl: r.mcpUrl, mcpHeaders: r.mcpHeaders, providerKeys: r.providerKeys, subagents: r.subagents });
  // An empty folder: OpenCode treats its working folder as "the project". Ours has nothing in it to read or change.
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lc-opencode-"));
  const stop = new AbortController();
  const signal = AbortSignal.any([r.abortSignal, stop.signal]);
  let host: OpenCodeHost | null = null;
  let aborting: Promise<void> | undefined;
  try {
    host = await (r.startHost ?? spawnOpenCodeHost)(config, directory);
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
    if (r.abortSignal.aborted) onAbort();
    else r.abortSignal.addEventListener("abort", onAbort, { once: true });
    await client.session.promptAsync({ sessionID, system: r.system, model, parts: [{ type: "text", text: r.prompt }] }, { throwOnError: true } as any);
    r.onLog?.("info", `OpenCode session ${sessionID} started (${model.providerID}/${model.modelID}, tools: ${MCP_NAME} only)`);

    const role = new Map<string, string>();                 // messageID → user | assistant
    const textParts = new Map<string, { messageID: string; text: string; synthetic?: boolean }>();
    const partKind = new Map<string, string>();             // partID → text | tool | ...
    const usage = new Map<string, { input: number; output: number; cacheRead: number; cacheWrite: number; model: string }>();
    let lastAssistant = "";

    for (;;) {
      if (r.abortSignal.aborted) throw r.abortSignal.reason ?? new Error("Stopped");
      const e = queue.shift();
      if (!e) {
        if (state.done) throw state.ended ?? new Error("OpenCode closed the event stream before the answer was finished.");
        await new Promise<void>((res) => { waiter.wake = res; });
        waiter.wake = null;
        continue;
      }
      const p = e.properties ?? {};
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
        if (err.name === "MessageAbortedError" && r.abortSignal.aborted) throw r.abortSignal.reason ?? new Error("Stopped");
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
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
