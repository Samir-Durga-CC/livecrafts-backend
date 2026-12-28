import { openHunyuan, checkSpace, type MeshScope } from "./hunyuan.js";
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
  transport: "http" | "sse" | "stdio" | "builtin";
  description: string;
  url?: string;
  command?: string;
  args?: string[];
  headersHint?: Record<string, string>;
  envHint?: Record<string, string>;
}

export const MCP_PRESETS: McpPreset[] = [
  { id:"hunyuan3d", name:"Tencent Hunyuan3D-2", transport:"builtin",
    description:"Hugging Face ZeroGPU · image to 3D mesh · GLB · generate_mesh · status" },
  {
    id: "wordpress-mcp-adapter",
    name: "WordPress MCP Adapter",
    transport: "http",
    url: "https://your-site.com/wp-json/mcp/mcp-adapter-default-server",
    headersHint: { Authorization: "Basic <BASE64_USER_APP_PASSWORD>" },
    description: "Official WordPress 6.9+ MCP Adapter exposing Core, Elementor, ACF, WooCommerce, and plugin Abilities.",
  },
  {
    id: "elementor-mcp",
    name: "Elementor MCP",
    transport: "http",
    url: "https://your-site.com/wp-json/elementor/v1/mcp",
    headersHint: { Authorization: "Basic <BASE64_USER_APP_PASSWORD>" },
    description: "Official Elementor MCP (4.3+) for native Elementor page, widget, style, and kit edits.",
  },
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

async function openClient(cfg: McpServerConfig, timeoutMs = 8_000, mesh?: MeshScope): Promise<MCPClient> {
  const create = async (): Promise<MCPClient> => {
    if (cfg.transport === "builtin" || cfg.id === "hunyuan3d") {
      if (cfg.id !== "hunyuan3d" || cfg.transport !== "builtin") throw Error("Invalid built-in MCP configuration");
      return openHunyuan(mesh);
    }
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

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      create(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out connecting to MCP "${cfg.name}" (${timeoutMs}ms)`)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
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
    if (cfg.transport === "builtin") await checkSpace();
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
export async function connectEnabledMcpTools(opts: {
  site?: { url: string; username: string; appPassword: string };
  abortSignal?: AbortSignal;
  central?: boolean;
  mesh?: MeshScope;
  timeoutMs?: number;
} = {}): Promise<McpToolBundle> {
  const servers = secrets.mcpServers().filter((s) => s.enabled && (!opts.central || (s.id === "hunyuan3d" && s.transport === "builtin")));
  const tools: Record<string, any> = {};
  const connected: { id: string; name: string; toolCount: number }[] = [];
  const errors: { id: string; name: string; error: string }[] = [];
  const clients: MCPClient[] = [];

  const registerClient = async (id: string, name: string, client: MCPClient) => {
    clients.push(client);
    const raw = await client.tools();
    const safePrefix = id.replace(/[^a-zA-Z0-9_]/g, "_").slice(0, 24);
    let count = 0;
    for (const [origName, t] of Object.entries(raw)) {
      const cleanTool = origName.replace(/[^a-zA-Z0-9_]/g, "_");
      const toolName = `mcp_${safePrefix}_${cleanTool}`;
      const origExec = (t as any).execute;
      tools[toolName] = {
        ...(t as any),
        description: `[MCP:${name}] ${(t as any).description ?? origName}`,
        execute: typeof origExec === "function"
          ? async (args: any, execOpts: any) => {
              if (opts.abortSignal?.aborted) throw new Error("Stopped by user.");
              return await origExec(args, { ...execOpts, abortSignal: opts.abortSignal ?? execOpts?.abortSignal });
            }
          : origExec,
      };
      count++;
    }
    connected.push({ id, name, toolCount: count });
  };

  const siteProbes: Promise<void>[] = [];
  if (opts.site?.url && opts.site.username && opts.site.appPassword) {
    const base = opts.site.url.replace(/\/+$/, "");
    const auth = "Basic " + Buffer.from(`${opts.site.username}:${opts.site.appPassword}`).toString("base64");
    const autoEndpoints = [
      { id: "wp_mcp", name: "WordPress MCP Adapter", url: `${base}/wp-json/mcp/mcp-adapter-default-server` },
      { id: "elementor_mcp", name: "Elementor MCP", url: `${base}/wp-json/elementor/v1/mcp` },
    ];
    for (const ep of autoEndpoints) {
      if (servers.some((s) => s.url?.replace(/\/+$/, "") === ep.url)) continue;
      siteProbes.push((async () => {
        try {
          const client = await openClient({
            id: ep.id,
            name: ep.name,
            enabled: true,
            transport: "http",
            url: ep.url,
            headers: { Authorization: auth },
          }, 2_500);
          await registerClient(ep.id, ep.name, client);
        } catch {
          // Site does not expose this MCP endpoint — skip silently.
        }
      })());
    }
  }

  await Promise.all([
    ...siteProbes,
    ...servers.map(async (cfg) => {
      try {
        const client = await openClient(cfg, opts.timeoutMs ?? 6_000, opts.mesh);
        await registerClient(cfg.id, cfg.name, client);
      } catch (e) {
        const msg = String((e as Error).message ?? e).slice(0, 250);
        errors.push({ id: cfg.id, name: cfg.name, error: msg });
        log("warn", "external mcp connection failed", { mcp: cfg.id, error: msg });
      }
    }),
  ]);

  return {
    tools,
    connected,
    errors,
    closeAll: async () => {
      await Promise.all(clients.map((c) => c.close().catch(() => {})));
    },
  };
}
