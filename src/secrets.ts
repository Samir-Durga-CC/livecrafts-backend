import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { wsContext } from "./workspaceContext.js";

/**
 * Integration secrets (DEV storage): data/secrets.json, never committed (data/ is git-ignored).
 * An environment variable always wins over the file, so production can inject secrets without touching disk.
 * Before real customers: move this to an encrypted store / secret manager.
 */
export type ProviderId = "openai" | "anthropic" | "claudecli" | "codexcli" | "openrouter" | "groq" | "custom" | "gateway" | "google";
interface ProviderSecret { apiKey?: string; baseUrl?: string; /** Extra model names the person added for this provider (beyond the built-in examples). */ models?: string[] }
/** A person's Jira Cloud connection (jira.ts): kept here, on the backend only, never sent back to a browser. */
interface JiraSecret { siteUrl: string; email: string; token: string; accountName?: string; connectedAt?: string }
export interface McpServerConfig {
  id: string;
  name: string;
  transport: "http" | "sse" | "stdio" | "builtin";
  enabled: boolean;
  url?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  description?: string;
}

export interface VoiceSettings {
  sttProvider?: "auto" | "openai" | "groq" | "browser";
  sttModel?: string;
  sttLanguage?: string;
  ttsProvider?: "auto" | "openai" | "browser";
  ttsModel?: string;
  ttsVoice?: string;
  ttsSpeed?: number;
  realtimeEnabled?: boolean;
  realtimeModel?: string;
  realtimeVoice?: string;
  vadMode?: "semantic" | "server";
}

export interface ImageSettings {
  provider?: "auto" | "openai" | "gemini";
  openaiModel?: string;
  geminiModel?: string;
  quality?: "low" | "medium" | "high";
}

export interface FigmaSettings {
  token?: string;
  trialLimit?: number;
  trialUsed?: Record<string, number>;
  cacheTtlMinutes?: number;
}

export interface SteelSettings {
  apiUrl?: string;
  apiKey?: string;
  useProxy?: boolean;
  solveCaptcha?: boolean;
}

/** Where shell sandboxes run (docs/architecture.md §4.C2). Railway today. */
export interface ShellSandboxSettings {
  /** Another workspace on the platform's Railway (it saved none of its own). */
  railwayShared?: boolean;
  railwayToken?: string;
  /** "project" (Project-Access-Token) or "account" (Bearer). */
  railwayTokenKind?: "project" | "account";
  railwayEnvironmentId?: string;
  /** The backend's own https address, which a sandbox calls back to (LC_PUBLIC_URL wins). */
  publicUrl?: string;
  /**
   * The site router (router/server.mjs on Railway): every website built in a sandbox gets the fixed address
   * `<siteRouterUrl>/<siteId>`, whichever sandbox runs it now. Unset: the sandbox's own (changing) address.
   */
  siteRouterUrl?: string;
  /** What the site router sends with each lookup (GET /wpbox/route/:siteId). Never shown back. */
  siteRouterSecret?: string;
  /**
   * The coding agent in a site's sandbox: "claude-code" (Claude Code, with its own tools, Playwright MCP on Steel for
   * the browser) or "opencode" (default). A model picked as claudecli:* always runs Claude Code there.
   */
  sandboxAgent?: "claude-code" | "opencode";
  /**
   * Claude Code's sign-in for testing: a token from `claude setup-token` (a Claude subscription, for your own use only).
   * Unset: Claude Code uses the backend's Anthropic API key through the model relay (what production uses). Never shown back.
   */
  claudeOauthToken?: string;
  /** Claude Code's model in the sandbox ("sonnet", "opus", "haiku" or a full model id); default sonnet. */
  claudeModel?: string;
  /**
   * Fresh website boxes kept started and warmed up, so a new website takes seconds (opencode/sandboxPool.ts). Each one
   * costs Railway time while it waits. 0 or unset: none.
   */
  sandboxPool?: number;
}

interface Secrets {
  hostingerToken?: string;
  /** `claude setup-token`: Claude Code on THIS server for the default workspace (pasted in Settings › AI connections). */
  claudeCliToken?: string;
  shellSandbox?: ShellSandboxSettings;
  pagespeedKey?: string;
  connectorTokenHash?: string;
  fullAccess?: boolean;
  defaultModel?: string;
  jira?: Record<string, JiraSecret>;
  providers?: Partial<Record<ProviderId, ProviderSecret>>;
  sites?: Record<string, { secret?: string; deployPass?: { token: string; id: number; expires: string } }>;
  /** WordPress administrators of the sandboxes the platform made: generated here, never shown to the model or in a log. */
  sandboxes?: Record<string, { login: string; password: string; email: string }>;
  mcpServers?: McpServerConfig[];
  voice?: VoiceSettings;
  image?: ImageSettings;
  figma?: FigmaSettings;
  steel?: SteelSettings;
}
const file = () => path.join(config.dataDir, "secrets.json");

function read(): Secrets { try { return JSON.parse(fs.readFileSync(file(), "utf8")); } catch { return {}; } }
function write(s: Secrets) { fs.mkdirSync(config.dataDir, { recursive: true }); fs.writeFileSync(file(), JSON.stringify(s, null, 2)); }

/** The environment variable each provider's key comes from (it wins over a key saved in the app). */
export const PROVIDER_ENV: Record<ProviderId, string> = {
  openai: "OPENAI_API_KEY", anthropic: "ANTHROPIC_API_KEY", openrouter: "OPENROUTER_API_KEY",
  // The local CLIs sign in themselves ("claude auth login" / "codex login"), so they have no key here.
  claudecli: "LC_CLAUDE_CLI_UNUSED",
  codexcli: "LC_CODEX_CLI_UNUSED",
  groq: "GROQ_API_KEY", custom: "LC_CUSTOM_API_KEY", gateway: "AI_GATEWAY_API_KEY",
  // Google AI Studio: used for image generation AND image-to-image editing (images.ts).
  google: "GEMINI_API_KEY",
};

export const secrets = {
  hostingerToken(): string { return process.env.HOSTINGER_API_TOKEN || read().hostingerToken || ""; },
  hostingerSource(): "env" | "saved" | "none" { return process.env.HOSTINGER_API_TOKEN ? "env" : read().hostingerToken ? "saved" : "none"; },
  setHostingerToken(t: string) { const s = read(); if (t) s.hostingerToken = t; else delete s.hostingerToken; write(s); },

  /** Google API key for PageSpeed Insights (free; without one Google allows only a few tests). */
  pagespeedKey(): string { return process.env.LC_PAGESPEED_API_KEY || read().pagespeedKey || ""; },
  pagespeedSource(): "env" | "saved" | "none" { return process.env.LC_PAGESPEED_API_KEY ? "env" : read().pagespeedKey ? "saved" : "none"; },
  setPagespeedKey(k: string) { const s = read(); if (k) s.pagespeedKey = k; else delete s.pagespeedKey; write(s); },

  /** Claude Code on this server, default workspace: only the token pasted in the browser (never shown back). */
  claudeCliToken(): string { return read().claudeCliToken || ""; },
  setClaudeCliToken(t: string) { const s = read(); if (t) s.claudeCliToken = t.trim(); else delete s.claudeCliToken; write(s); },

  /** SHA-256 (hex) of the token the person's computer connects with (connector.ts). The token itself is shown once, never kept. */
  connectorTokenHash(): string { return read().connectorTokenHash || ""; },

  /** Jira per Livecrafts account ("_root" = the root key's own). */
  jira(who: string): JiraSecret | null { return read().jira?.[who] ?? null; },
  setJira(who: string, c: JiraSecret | null) { const s = read(); s.jira ??= {}; if (c) s.jira[who] = c; else delete s.jira[who]; write(s); },
  setConnectorTokenHash(h: string) { const s = read(); if (h) s.connectorTokenHash = h; else delete s.connectorTokenHash; write(s); },

  /** Runtime Full-Access Mode (defaults to enabled unless LC_FULL_ACCESS=0 or explicitly turned off in data/secrets.json). */
  fullAccess(): boolean {
    if (process.env.LC_FULL_ACCESS === "1") return true;
    if (process.env.LC_FULL_ACCESS === "0") return false;
    return read().fullAccess ?? true;
  },
  fullAccessSource(): "env" | "saved" | "default" {
    return process.env.LC_FULL_ACCESS === "1" || process.env.LC_FULL_ACCESS === "0" ? "env"
      : typeof read().fullAccess === "boolean" ? "saved" : "default";
  },
  setFullAccess(enabled: boolean) {
    const s = read();
    s.fullAccess = enabled;
    write(s);
  },

  defaultModel(): string {
    return (read().defaultModel || process.env.LC_MODEL || "gpt-5.5").trim();
  },
  setDefaultModel(m: string) {
    const s = read();
    const clean = m.trim();
    if (clean) s.defaultModel = clean; else delete s.defaultModel;
    write(s);
  },

  mcpServers(): McpServerConfig[] {
    const saved = read().mcpServers ?? [];
    if (!process.env.LC_MCP_SERVERS) return saved;
    try {
      const parsed = JSON.parse(process.env.LC_MCP_SERVERS);
      if (Array.isArray(parsed)) {
        const ids = new Set(saved.map((x) => x.id));
        return [...saved, ...parsed.filter((x) => x?.id && !ids.has(x.id))];
      }
    } catch { /* ignore invalid LC_MCP_SERVERS */ }
    return saved;
  },
  saveMcpServers(list: McpServerConfig[]) {
    const s = read();
    s.mcpServers = list;
    write(s);
  },

  voiceSettings(): VoiceSettings { return read().voice ?? {}; },
  setVoiceSettings(v: VoiceSettings) { const s = read(); s.voice = { ...s.voice, ...v }; write(s); },

  imageSettings(): ImageSettings { return read().image ?? {}; },
  setImageSettings(v: ImageSettings) { const s = read(); s.image = { ...s.image, ...v }; write(s); },

  figmaSettings(): FigmaSettings { return read().figma ?? {}; },
  setFigmaSettings(v: FigmaSettings) { const s = read(); s.figma = { ...s.figma, ...v }; write(s); },
  figmaToken(): string { return (process.env.FIGMA_TOKEN || read().figma?.token || "").trim(); },
  figmaSource(): "env" | "saved" | "none" { return process.env.FIGMA_TOKEN ? "env" : read().figma?.token ? "saved" : "none"; },
  consumeFigmaTrial(who: string): { allowed: boolean; used: number; limit: number } {
    const s = read();
    const limit = s.figma?.trialLimit ?? Number(process.env.LC_FIGMA_TRIAL_LIMIT ?? 10);
    const key = who || "_default";
    const used = s.figma?.trialUsed?.[key] ?? 0;
    if (limit > 0 && used >= limit) return { allowed: false, used, limit };
    s.figma ??= {};
    s.figma.trialUsed ??= {};
    s.figma.trialUsed[key] = used + 1;
    write(s);
    return { allowed: true, used: used + 1, limit };
  },

  /** Environment variables win over saved values (LC_RAILWAY_TOKEN, LC_RAILWAY_TOKEN_KIND, LC_RAILWAY_ENVIRONMENT_ID, LC_PUBLIC_URL, LC_SITE_ROUTER_URL, LC_SITE_ROUTER_SECRET). */
  shellSandboxSettings(): ShellSandboxSettings {
    const saved = read().shellSandbox ?? {};
    const kind = process.env.LC_RAILWAY_TOKEN_KIND;
    // Another workspace: its own Railway account and Claude subscription; the backend's address, router and agent stay shared.
    if (wsContext.isolated()) {
      const c = wsContext.credentials();
      // Its own Railway when it saved one; else the platform's, shared like any hosting platform's (each workspace is
      // counted against its own limit: shellSandbox/index.ts).
      const own = !!(c.railwayToken && c.railwayEnvironmentId);
      return {
        ...(own
          ? { railwayToken: c.railwayToken, railwayTokenKind: c.railwayTokenKind, railwayEnvironmentId: c.railwayEnvironmentId }
          : { railwayToken: process.env.LC_RAILWAY_TOKEN || saved.railwayToken, railwayTokenKind: kind === "project" || kind === "account" ? kind : saved.railwayTokenKind, railwayEnvironmentId: process.env.LC_RAILWAY_ENVIRONMENT_ID || saved.railwayEnvironmentId, railwayShared: true }),
        publicUrl: process.env.LC_PUBLIC_URL || saved.publicUrl,
        siteRouterUrl: process.env.LC_SITE_ROUTER_URL || saved.siteRouterUrl,
        siteRouterSecret: process.env.LC_SITE_ROUTER_SECRET || saved.siteRouterSecret,
        sandboxAgent: (process.env.LC_SANDBOX_AGENT as ShellSandboxSettings["sandboxAgent"]) || saved.sandboxAgent,
        claudeOauthToken: c.claudeOauthToken,
        claudeModel: process.env.LC_CLAUDE_MODEL || saved.claudeModel,
        sandboxPool: 0, // warm boxes are paid by the backend's Railway account: not for other workspaces
      };
    }
    return {
      railwayToken: process.env.LC_RAILWAY_TOKEN || saved.railwayToken,
      railwayTokenKind: kind === "project" || kind === "account" ? kind : saved.railwayTokenKind,
      railwayEnvironmentId: process.env.LC_RAILWAY_ENVIRONMENT_ID || saved.railwayEnvironmentId,
      publicUrl: process.env.LC_PUBLIC_URL || saved.publicUrl,
      siteRouterUrl: process.env.LC_SITE_ROUTER_URL || saved.siteRouterUrl,
      siteRouterSecret: process.env.LC_SITE_ROUTER_SECRET || saved.siteRouterSecret,
      sandboxAgent: (process.env.LC_SANDBOX_AGENT as ShellSandboxSettings["sandboxAgent"]) || saved.sandboxAgent,
      claudeOauthToken: process.env.LC_CLAUDE_OAUTH_TOKEN || saved.claudeOauthToken,
      claudeModel: process.env.LC_CLAUDE_MODEL || saved.claudeModel,
      sandboxPool: process.env.LC_SANDBOX_POOL ? Number(process.env.LC_SANDBOX_POOL) || 0 : saved.sandboxPool,
    };
  },
  setShellSandboxSettings(v: ShellSandboxSettings) {
    const s = read();
    const next: ShellSandboxSettings = { ...s.shellSandbox, ...v };
    for (const k of Object.keys(next) as (keyof ShellSandboxSettings)[]) if (!next[k]) delete next[k];
    if (Object.keys(next).length) s.shellSandbox = next; else delete s.shellSandbox;
    write(s);
  },

  steelSettings(): SteelSettings { return read().steel ?? {}; },
  setSteelSettings(v: SteelSettings) { const s = read(); s.steel = { ...s.steel, ...v }; write(s); },

  /** The secret a connected site signs its widget tokens with (POST /livecrafts/v1/connect). */
  siteSecret(siteId: string): string { return read().sites?.[siteId]?.secret || ""; },
  /** The deploy pass the person gave the assistant for this site (plugin 1.4+). Never in a prompt, a log or a tool result. */
  deployPass(siteId: string) {
    const p = read().sites?.[siteId]?.deployPass;
    return p && Date.parse(p.expires) > Date.now() ? p : null;
  },
  setDeployPass(siteId: string, p: { token: string; id: number; expires: string } | null) {
    const s = read(); s.sites ??= {};
    const cur = s.sites[siteId] ?? {};
    if (p) cur.deployPass = p; else delete cur.deployPass;
    s.sites[siteId] = cur; write(s);
  },
  sandboxAdmin(id: string) { return read().sandboxes?.[id] ?? null; },
  setSandboxAdmin(id: string, v: { login: string; password: string; email: string } | null) {
    const s = read(); s.sandboxes ??= {};
    if (v) s.sandboxes[id] = v; else delete s.sandboxes[id];
    write(s);
  },
  setSiteSecret(siteId: string, secret: string | null) {
    const s = read(); s.sites ??= {};
    if (secret) s.sites[siteId] = { ...s.sites[siteId], secret }; else delete s.sites[siteId];
    write(s);
  },

  /** In another workspace only its own keys count (workspaces.ts): never the backend's environment or secrets.json. */
  providerKey(p: ProviderId): string {
    if (wsContext.isolated()) return wsContext.credentials().providers?.[p] || "";
    return process.env[PROVIDER_ENV[p]] || read().providers?.[p]?.apiKey || "";
  },
  providerSource(p: ProviderId): "env" | "saved" | "workspace" | "none" {
    if (wsContext.isolated()) return wsContext.credentials().providers?.[p] ? "workspace" : "none";
    return process.env[PROVIDER_ENV[p]] ? "env" : read().providers?.[p]?.apiKey ? "saved" : "none";
  },
  /** Only the custom (any OpenAI-compatible) provider needs an address. */
  providerBaseUrl(p: ProviderId): string { if (wsContext.isolated()) return ""; return (p === "custom" ? process.env.LC_CUSTOM_BASE_URL : "") || read().providers?.[p]?.baseUrl || ""; },
  /**
   * Model names the person added by hand for this provider. The built-in examples are only a starting point: a key
   * works with whatever its provider offers, including models that did not exist when this was written.
   */
  providerModels(p: ProviderId): string[] {
    const env = (process.env[`LC_MODELS_${p.toUpperCase()}`] ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    const saved = read().providers?.[p]?.models ?? [];
    return [...new Set([...env, ...saved])];
  },
  /** Adds one name (no duplicates, newest last). Returns the whole list. */
  addProviderModel(p: ProviderId, model: string): string[] {
    const name = model.trim();
    const s = read(); s.providers ??= {}; s.providers[p] ??= {};
    const list = (s.providers[p]!.models ?? []).filter((m) => m !== name);
    if (name) list.push(name);
    s.providers[p]!.models = list;
    write(s);
    return this.providerModels(p);
  },
  removeProviderModel(p: ProviderId, model: string): string[] {
    const s = read();
    const cur = s.providers?.[p];
    if (cur?.models) { cur.models = cur.models.filter((m) => m !== model); write(s); }
    return this.providerModels(p);
  },

  setProvider(p: ProviderId, v: { apiKey?: string; baseUrl?: string } | null) {
    const s = read(); s.providers ??= {};
    if (!v) delete s.providers[p];
    else s.providers[p] = { ...s.providers[p], ...(v.apiKey !== undefined ? { apiKey: v.apiKey } : {}), ...(v.baseUrl !== undefined ? { baseUrl: v.baseUrl } : {}) };
    write(s);
  },
};
