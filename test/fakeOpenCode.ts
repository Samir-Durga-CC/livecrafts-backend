/**
 * A fake `opencode serve` for tests: the HTTP + SSE endpoints the real @opencode-ai/sdk client calls (event stream,
 * session create, prompt_async, abort, permission reply), and a scripted "model" that calls tools on the MCP server
 * named in the config it was started with - our real /mcp/:siteId?jobId=... endpoint, as OpenCode would.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createOpencodeClient, type Config } from "@opencode-ai/sdk/v2/client";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { StartOpenCodeHost } from "../src/opencode/engine.js";

export interface ScriptApi {
  prompt: string;
  system: string;
  model: any;
  /** Call a Livecraft tool over MCP, as OpenCode does (name without the livecraft_ prefix). */
  call(tool: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string }>;
  /** Stream an assistant answer (deltas + final part). */
  say(text: string): void;
  /** OpenCode asking its own permission; resolves with the reply the adapter sent. */
  askPermission(permission: string): Promise<string>;
  /** OpenCode's todowrite tool changed the session's todo list (the real event: todo.updated). */
  todo(items: { content: string; status: string; priority?: string }[]): void;
  aborted(): boolean;
}
export type Script = (api: ScriptApi) => Promise<void>;

export interface FakeOpenCode {
  host: StartOpenCodeHost;
  /** What each start got: the config (as OPENCODE_CONFIG_CONTENT would carry it) and the working folder. */
  starts: { config: Config; directory: string }[];
  replies: { requestID: string; reply: string; message?: string }[];
  aborts: string[];
  closed: number;
  setScript(s: Script): void;
}

export function fakeOpenCode(): FakeOpenCode {
  const f: FakeOpenCode = { host: null as any, starts: [], replies: [], aborts: [], closed: 0, setScript: (s) => { script = s; } };
  let script: Script = async (api) => api.say("ok");

  f.host = async (config, directory) => {
    f.starts.push({ config, directory });
    const sinks = new Set<http.ServerResponse>();
    let seq = 0;
    const emit = (type: string, properties: Record<string, unknown>) => {
      const line = `data: ${JSON.stringify({ id: `evt_${++seq}`, type, properties })}\n\n`;
      for (const s of sinks) s.write(line);
    };
    const permissionWaiters = new Map<string, (reply: string) => void>();
    const abortedSessions = new Set<string>();
    const mcp = (config as any).mcp?.livecraft;

    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      const body = await new Promise<any>((r) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { try { r(b ? JSON.parse(b) : {}); } catch { r({}); } }); });
      const json = (code: number, v: unknown) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(v)); };
      if (req.method === "GET" && url.pathname === "/event") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
        sinks.add(res);
        req.on("close", () => sinks.delete(res));
        res.write(`data: ${JSON.stringify({ id: "evt_0", type: "server.connected", properties: {} })}\n\n`);
        return;
      }
      if (req.method === "POST" && url.pathname === "/session") return json(200, { id: "ses_fake1", title: body.title, directory: url.searchParams.get("directory") ?? req.headers["x-opencode-directory"] });
      let m = url.pathname.match(/^\/session\/([\w-]+)\/abort$/);
      if (m && req.method === "POST") {
        f.aborts.push(m[1]); abortedSessions.add(m[1]);
        emit("session.error", { sessionID: m[1], error: { name: "MessageAbortedError", data: { message: "Aborted" } } });
        return json(200, true);
      }
      m = url.pathname.match(/^\/permission\/([\w-]+)\/reply$/);
      if (m && req.method === "POST") { f.replies.push({ requestID: m[1], reply: body.reply, message: body.message }); permissionWaiters.get(m[1])?.(body.reply); return json(200, true); }
      m = url.pathname.match(/^\/session\/([\w-]+)\/prompt_async$/);
      if (m && req.method === "POST") {
        const sessionID = m[1];
        res.writeHead(204); res.end();
        const user = "msg_user", asst = "msg_asst";
        emit("message.updated", { sessionID, info: { id: user, sessionID, role: "user" } });
        emit("message.part.updated", { sessionID, part: { id: "prt_user", sessionID, messageID: user, type: "text", text: body.parts?.[0]?.text ?? "" } });
        emit("message.updated", { sessionID, info: { id: asst, sessionID, role: "assistant", providerID: body.model?.providerID, modelID: body.model?.modelID, time: { created: Date.now() } } });
        let client: Client | null = null;
        let n = 0;
        const api: ScriptApi = {
          prompt: body.parts?.[0]?.text ?? "", system: body.system ?? "", model: body.model,
          async call(tool, args) {
            if (!client) {
              client = new Client({ name: "fake-opencode", version: "0" });
              await client.connect(new StreamableHTTPClientTransport(new URL(mcp.url), { requestInit: { headers: mcp.headers } }));
            }
            emit("message.part.updated", { sessionID, part: { id: `prt_tool${++n}`, sessionID, messageID: asst, type: "tool", tool: `livecraft_${tool}`, callID: `call_${n}`, state: { status: "running", input: args } } });
            const r: any = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 120_000 });
            const text = (r.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n");
            return { isError: !!r.isError, text };
          },
          say(text) {
            const half = Math.ceil(text.length / 2);
            emit("message.part.updated", { sessionID, part: { id: "prt_text", sessionID, messageID: asst, type: "text", text: "" } });
            emit("message.part.delta", { sessionID, messageID: asst, partID: "prt_text", field: "text", delta: text.slice(0, half) });
            emit("message.part.delta", { sessionID, messageID: asst, partID: "prt_text", field: "text", delta: text.slice(half) });
            emit("message.part.updated", { sessionID, part: { id: "prt_text", sessionID, messageID: asst, type: "text", text } });
          },
          askPermission(permission) {
            const id = `per_${++n}`;
            return new Promise((resolve) => { permissionWaiters.set(id, resolve); emit("permission.asked", { id, sessionID, permission, patterns: ["*"], metadata: {}, always: [] }); });
          },
          aborted: () => abortedSessions.has(sessionID),
          todo(items) { emit("todo.updated", { sessionID, todos: items.map((t) => ({ priority: "medium", ...t })) }); },
        };
        try {
          await script(api);
          if (abortedSessions.has(sessionID)) return;
          emit("message.updated", { sessionID, info: { id: asst, sessionID, role: "assistant", providerID: body.model?.providerID, modelID: body.model?.modelID,
            time: { created: Date.now(), completed: Date.now() }, tokens: { input: 1200, output: 80, reasoning: 20, cache: { read: 1000, write: 0 } } } });
          emit("session.idle", { sessionID });
        } catch (e) {
          if (!abortedSessions.has(sessionID)) emit("session.error", { sessionID, error: { name: "UnknownError", data: { message: (e as Error).message } } });
        } finally {
          await (client as Client | null)?.close().catch(() => {});
        }
        return;
      }
      json(404, { error: `fake opencode: no route ${req.method} ${url.pathname}` });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return {
      client: createOpencodeClient({ baseUrl, directory }),
      close: () => { f.closed++; for (const s of sinks) s.end(); server.closeAllConnections?.(); server.close(); },
    };
  };
  return f;
}
