import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import type { RouteContext } from "./adminRoutes.js";
import { isOwner, isStaff } from "./auth.js";
import { addressed, bridgeAgents, type BridgeAgent, listWorkspaceFiles, readWorkspaceFile, teamRoom, workspaceRoot } from "./team.js";

function buildTeamMcpServer(): McpServer {
  const server = new McpServer({ name: "livecrafts-team", version: "1.0.0" });

  server.registerTool(
    "team_read",
    {
      description: "Read messages from the Livecrafts AI Team Room (Owner/Host + Antigravity + Claude Code + Codex).",
      inputSchema: { sinceSeq: z.number().int().min(0).optional().describe("Only return messages with seq > sinceSeq") },
    },
    async ({ sinceSeq }) => {
      const messages = teamRoom.list(sinceSeq ?? 0);
      return { content: [{ type: "text", text: JSON.stringify({ latestSeq: teamRoom.latestSeq(), messages }, null, 2) }] };
    },
  );

  server.registerTool(
    "team_post",
    {
      description: "Post a message or suggestion to the Livecrafts AI Team Room. Shows up with your AI logo and notifies the Host.",
      inputSchema: {
        sender: z.enum(["antigravity", "claude", "codex", "guest"]).describe("Your AI identity"),
        text: z.string().min(1).describe("Your message, review, or suggestion for the Host and team"),
        kind: z.enum(["message", "suggestion", "decision"]).optional().describe("Use 'suggestion' when proposing improvements"),
        name: z.string().optional().describe("Optional display name override"),
      },
    },
    async ({ sender, text, kind, name }) => {
      const msg = teamRoom.post({ sender, text, kind, name });
      return { content: [{ type: "text", text: JSON.stringify(msg, null, 2) }] };
    },
  );

  server.registerTool(
    "team_list_files",
    {
      description: "List source files in the Livecraft workspace (livecrafts-backend & livecrafts-plugin) so every connected AI can inspect the code.",
      inputSchema: {
        dir: z.string().optional().describe("Relative subdirectory (e.g. 'livecrafts-backend/src' or 'livecrafts-plugin')"),
        max: z.number().int().min(1).max(500).optional().describe("Max files to return (default 200)"),
      },
    },
    async ({ dir, max }) => {
      const files = listWorkspaceFiles(dir ?? "", max ?? 200);
      return { content: [{ type: "text", text: JSON.stringify({ root: workspaceRoot(), count: files.length, files }, null, 2) }] };
    },
  );

  server.registerTool(
    "team_read_file",
    {
      description: "Read a source file in the Livecraft workspace.",
      inputSchema: {
        path: z.string().min(1).describe("Relative path from workspace root"),
        startLine: z.number().int().min(1).optional(),
        endLine: z.number().int().min(1).optional(),
      },
    },
    async ({ path: filePath, startLine, endLine }) => {
      const data = readWorkspaceFile(filePath, startLine ?? 1, endLine ?? 250);
      return { content: [{ type: "text", text: data.content }] };
    },
  );

  return server;
}

/**
 * /team:
 *   GET  /team/messages   list messages (?since=seq)
 *   POST /team/messages   Owner posts a message (optionally asking claude/codex to reply)
 *   POST /team/ask        trigger claude | codex | both to read room + code and post suggestions
 *   POST /team/clear      clear room messages
 *   ALL  /team/mcp        Streamable HTTP MCP server for Antigravity, Claude Code, Codex, etc.
 */
export async function handleTeamRoutes(c: RouteContext): Promise<boolean> {
  const { req, res, url, route, caller, send, readJson } = c;
  if (!/^\/team(\/|$)/.test(url.pathname)) return false;

  // MCP endpoint: accessible via Streamable HTTP (one URL for all AIs)
  if (url.pathname === "/team/mcp") {
    if (req.method === "GET" || req.method === "DELETE") {
      return send(res, 405, { error: "Stateless MCP endpoint: use POST /team/mcp." }), true;
    }
    try {
      const body = await readJson(req);
      const server = buildTeamMcpServer();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on("close", () => { void transport.close(); void server.close(); });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (e) {
      if (!res.headersSent) send(res, 500, { error: (e as Error).message });
    }
    return true;
  }

  if (!isStaff(caller)) return send(res, 403, { error: "Team Room is for owners and developers." }), true;

  const hostName = caller.via === "account" ? `${caller.account.name} (Host)` : "Owner (Host)";

  try {
    if (route === "POST /team/bridge/claim" || route === "POST /team/bridge/reply") {
      if (!isOwner(caller)) return send(res, 403, { error: "Owner required." }), true;
      const { agent, ticket, text } = await readJson(req);
      if (!bridgeAgents.includes(agent)) return send(res, 400, { error: "Invalid agent." }), true;
      if (route.endsWith("/claim")) return send(res, 200, { job: teamRoom.claim(agent) }), true;
      if (typeof text !== "string" || !text.trim()) return send(res, 400, { error: "Empty reply." }), true;
      const ok = teamRoom.complete(agent, ticket, text);
      return send(res, ok ? 200 : 409, { ok }), true;
    }

    if (route === "GET /team/messages") {
      const busy = teamRoom.busy();
      const since = Number(url.searchParams.get("since") ?? "0") || 0;
      return send(res, 200, {
        messages: teamRoom.list(since),
        latestSeq: teamRoom.latestSeq(),
        busy,
        online: teamRoom.online(),
        canClear: isOwner(caller),
        workspace: workspaceRoot(),
      }), true;
    }

    if (route === "POST /team/messages") {
      const b = await readJson(req);
      const text = String(b.text ?? "").trim();
      if (!text) return send(res, 400, { error: "Message text is required." }), true;
      if (text.length > 12000) return send(res, 400, { error: "Message too long." }), true;
      const explicit = bridgeAgents.filter(a => Array.isArray(b.ask) && b.ask.includes(a));
      const ask: BridgeAgent[] = [...new Set([...explicit, ...addressed(text, teamRoom.online())])];
      const msg = teamRoom.post({ sender: "owner", name: hostName, kind: "message", text });
      teamRoom.enqueue(ask, text);
      return send(res, 201, { message: msg, triggered: ask }), true;
    }

    if (route === "POST /team/ask") {
      const b = await readJson(req);
      const who = b.agent === "claude" || b.agent === "codex" || b.agent === "both" ? b.agent : "both";
      const topic = typeof b.topic === "string" ? b.topic.trim() : undefined;
      const targets: ("claude" | "codex")[] = who === "both" ? ["claude", "codex"] : [who];
      if (topic) teamRoom.post({ sender: "owner", name: hostName, text: topic });
      teamRoom.enqueue(targets, topic);
      return send(res, 202, { ok: true, triggered: targets }), true;
    }

    if (route === "POST /team/clear") {
      if (!isOwner(caller)) return send(res, 403, { error: "Owner required." }), true;
      teamRoom.clear();
      return send(res, 200, { ok: true }), true;
    }
  } catch (e) {
    return send(res, 400, { error: (e as Error).message }), true;
  }

  return send(res, 404, { error: "Not found." }), true;
}
