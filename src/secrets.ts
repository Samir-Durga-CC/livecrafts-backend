import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";

/**
 * Integration secrets (DEV storage): data/secrets.json, never committed (data/ is git-ignored).
 * An environment variable always wins over the file, so production can inject secrets without touching disk.
 * Before real customers: move this to an encrypted store / secret manager.
 */
export type ProviderId = "openai" | "anthropic" | "claudecli" | "openrouter" | "groq" | "custom" | "gateway" | "google";
interface ProviderSecret { apiKey?: string; baseUrl?: string; /** Extra model names the person added for this provider (beyond the built-in examples). */ models?: string[] }
/** A person's Jira Cloud connection (jira.ts): kept here, on the backend only, never sent back to a browser. */
interface JiraSecret { siteUrl: string; email: string; token: string; accountName?: string; connectedAt?: string }
interface Secrets { hostingerToken?: string; pagespeedKey?: string; connectorTokenHash?: string; jira?: Record<string, JiraSecret>; providers?: Partial<Record<ProviderId, ProviderSecret>>; sites?: Record<string, { secret?: string }> }
const file = () => path.join(config.dataDir, "secrets.json");

function read(): Secrets { try { return JSON.parse(fs.readFileSync(file(), "utf8")); } catch { return {}; } }
function write(s: Secrets) { fs.mkdirSync(config.dataDir, { recursive: true }); fs.writeFileSync(file(), JSON.stringify(s, null, 2)); }

/** The environment variable each provider's key comes from (it wins over a key saved in the app). */
export const PROVIDER_ENV: Record<ProviderId, string> = {
  openai: "OPENAI_API_KEY", anthropic: "ANTHROPIC_API_KEY", openrouter: "OPENROUTER_API_KEY",
  // The local Claude CLI signs in itself ("claude auth login"), so it has no key here.
  claudecli: "LC_CLAUDE_CLI_UNUSED",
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

  /** SHA-256 (hex) of the token the person's computer connects with (connector.ts). The token itself is shown once, never kept. */
  connectorTokenHash(): string { return read().connectorTokenHash || ""; },

  /** Jira per Livecrafts account ("_root" = the root key's own). */
  jira(who: string): JiraSecret | null { return read().jira?.[who] ?? null; },
  setJira(who: string, c: JiraSecret | null) { const s = read(); s.jira ??= {}; if (c) s.jira[who] = c; else delete s.jira[who]; write(s); },
  setConnectorTokenHash(h: string) { const s = read(); if (h) s.connectorTokenHash = h; else delete s.connectorTokenHash; write(s); },

  /** The secret a connected site signs its widget tokens with (POST /livecrafts/v1/connect). */
  siteSecret(siteId: string): string { return read().sites?.[siteId]?.secret || ""; },
  setSiteSecret(siteId: string, secret: string | null) {
    const s = read(); s.sites ??= {};
    if (secret) s.sites[siteId] = { ...s.sites[siteId], secret }; else delete s.sites[siteId];
    write(s);
  },

  providerKey(p: ProviderId): string { return process.env[PROVIDER_ENV[p]] || read().providers?.[p]?.apiKey || ""; },
  providerSource(p: ProviderId): "env" | "saved" | "none" { return process.env[PROVIDER_ENV[p]] ? "env" : read().providers?.[p]?.apiKey ? "saved" : "none"; },
  /** Only the custom (any OpenAI-compatible) provider needs an address. */
  providerBaseUrl(p: ProviderId): string { return (p === "custom" ? process.env.LC_CUSTOM_BASE_URL : "") || read().providers?.[p]?.baseUrl || ""; },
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
