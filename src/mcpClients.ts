import { createMCPClient, type MCPClient } from "@ai-sdk/mcp";
import { Experimental_StdioMCPTransport } from "@ai-sdk/mcp/mcp-stdio";
import { secrets, type McpServerConfig } from "./secrets.js";
import { log } from "./usage.js";

/**
 * External MCP Client Registry (`@ai-sdk/mcp`).
 *
 * Lets Livecrafts connect to any third-party MCP server (Figma MCP, Whisper/Audio MCP,
 * @playwright/mcp, Steel Browser MCP, Firecrawl MCP, GitHub MCP, WooCommerce MCP, etc.)
 * via HTTP/SSE or Stdio — configured in Settings -> MCP Servers or LC_MCP_SERVERS.
 */

export interface McpPreset {
  id: string;
  name: string;
  transport: "http" | "sse" | "stdio";
  description: string;
  url?: string;
  command?: string;
  args?: string[];
  headersHint?: Record<string, string>;
  envHint?: Record<string, string>;
}

export const MCP_PRESETS: McpPreset[] = [
  {
    id: "figma-mcp",
    name: "Figma MCP",
    transport: "http",
    url: "https://mcp.figma.com/mcp",
    headersHint: { Authorization: "Bearer <FIGMA_ACCESS_TOKEN>" },
    description: "Official Figma MCP (or local Figma Dev Mode MCP at http://127.0.0.1:3845/mcp) for reading frames, variables & Code Connect.",
  },
  {
    id: "playwright-mcp",
    name: "Playwright MCP",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@playwright/mcp@latest"],
    description: "Official Microsoft Playwright MCP server for structured accessibility-tree browser automation.",
  },
  {
    id: "steel-mcp",
    name: "Steel Browser MCP",
    transport: "http",
    url: "http://127.0.0.1:3000/mcp",
    description: "Connect directly to a running Steel Browser container's MCP endpoint for stealth browsing & scraping.",
  },
  {
    id: "firecrawl-mcp",
    name: "Firecrawl Scraper MCP",
    transport: "stdio",
    command: "npx",
    args: ["-y", "firecrawl-mcp"],
    envHint: { FIRECRAWL_API_KEY: "" },
    description: "Cloud/anti-bot web scraping & crawling MCP for extracting clean markdown and assets from protected sites.",
  },
  {
    id: "whisper-mcp",
    name: "Whisper Audio MCP",
    transport: "stdio",
    command: "npx",
    args: ["-y", "mcp-whisper"],
    envHint: { OPENAI_API_KEY: "" },
    description: "External Whisper transcription / audio processing MCP server.",
  },
  {
    id: "github-mcp",
    name: "GitHub MCP",
    transport: "http",
    url: "https://api.githubcopilot.com/mcp/",
    headersHint: { Authorization: "Bearer <GITHUB_PAT>" },
    description: "Inspect theme/plugin repos, issues, and PRs directly via GitHub MCP.",
  },
];

async function openClient(cfg: McpServerConfig, timeoutMs = 8_000): Promise<MCPClient> {
  const create = async (): Promise<MCPClient> => {
    if (cfg.transport === "stdio") {
      if (!cfg.command?.trim()) throw new Error(`MCP "${cfg.name}" is missing a command.`);
      const transport = new Experimental_StdioMCPTransport({
        command: cfg.command.trim(),
        args: cfg.args ?? [],
        env: { ...process.env, ...(cfg.env ?? {}) } as Record<string, string>,
      });
      return createMCPClient({ transport });
    }
    if (!cfg.url?.trim()) throw new Error(`MCP "${cfg.name}" is missing a URL.`);
    return createMCPClient({
      transport: {
        type: cfg.transport === "sse" ? "sse" : "http",
        url: cfg.url.trim(),
        headers: cfg.headers && Object.keys(cfg.headers).length ? cfg.headers : undefined,
        redirect: "follow",
      },
    });
  };

  return await Promise.race([
    create(),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`Timed out connecting to MCP "${cfg.name}" (${timeoutMs}ms)`)), timeoutMs)),
  ]);
}

export async function testMcpServer(cfg: McpServerConfig): Promise<{
  ok: boolean;
  tools?: { name: string; description?: string }[];
  ms: number;
  error?: string;
}> {
  const t0 = Date.now();
  let client: MCPClient | null = null;
  try {
    client = await openClient(cfg, 10_000);
    const rawTools = await client.tools();
    const tools = Object.entries(rawTools).map(([name, def]: [string, any]) => ({
      name,
      description: typeof def?.description === "string" ? def.description.slice(0, 180) : undefined,
    }));
    return { ok: true, tools, ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, error: String((e as Error).message ?? e).slice(0, 400) };
  } finally {
    await client?.close().catch(() => {});
  }
}

export interface McpToolBundle {
  tools: Record<string, any>;
  connected: { id: string; name: string; toolCount: number }[];
  errors: { id: string; name: string; error: string }[];
  closeAll: () => Promise<void>;
}

/**
 * Connect all enabled external MCP servers for an agent run.
 * Failures on one server never block the agent — they are logged and reported in `errors`.
 */
export async function connectEnabledMcpTools(opts: { abortSignal?: AbortSignal; timeoutMs?: number } = {}): Promise<McpToolBundle> {
  const servers = secrets.mcpServers().filter((s) => s.enabled);
  const tools: Record<string, any> = {};
  const connected: { id: string; name: string; toolCount: number }[] = [];
  const errors: { id: string; name: string; error: string }[] = [];
  const clients: MCPClient[] = [];

  if (!servers.length) {
    return { tools, connected, errors, closeAll: async () => {} };
  }

  await Promise.all(servers.map(async (cfg) => {
    try {
      const client = await openClient(cfg, opts.timeoutMs ?? 6_000);
      clients.push(client);
      const raw = await client.tools();
      const safePrefix = cfg.id.replace(/[^a-zA-Z0-9_]/g, "_").slice(0, 24);
      let count = 0;
      for (const [origName, t] of Object.entries(raw)) {
        const cleanTool = origName.replace(/[^a-zA-Z0-9_]/g, "_");
        const toolName = `mcp_${safePrefix}_${cleanTool}`;
        const origExec = (t as any).execute;
        tools[toolName] = {
          ...(t as any),
          description: `[MCP:${cfg.name}] ${(t as any).description ?? origName}`,
          execute: typeof origExec === "function"
            ? async (args: any, execOpts: any) => {
                if (opts.abortSignal?.aborted) throw new Error("Stopped by user.");
                return await origExec(args, { ...execOpts, abortSignal: opts.abortSignal ?? execOpts?.abortSignal });
              }
            : origExec,
        };
        count++;
      }
      connected.push({ id: cfg.id, name: cfg.name, toolCount: count });
    } catch (e) {
      const msg = String((e as Error).message ?? e).slice(0, 250);
      errors.push({ id: cfg.id, name: cfg.name, error: msg });
      log("warn", "external mcp connection failed", { mcp: cfg.id, error: msg });
    }
  }));

  return {
    tools,
    connected,
    errors,
    closeAll: async () => {
      await Promise.all(clients.map((c) => c.close().catch(() => {})));
    },
  };
}
