import { Bridge, BridgeError } from "./bridge.js";

/**
 * WordPress Abilities (WP 6.9+): what the site itself and its plugins (WooCommerce, ACF 6.8+, Yoast, the MCP Adapter,
 * a theme ...) declare they can do, each with an input schema, a permission check and readonly / destructive hints.
 * They are the third rung of the ladder: when no Livecrafts change kind reaches something, a plugin may already offer
 * an ability for it.
 *
 * Two ways in, both with the site's Application Password:
 *  - core REST  wp-abilities/v1  (abilities registered with show_in_rest)
 *  - the MCP Adapter plugin's default server (/wp-json/mcp/mcp-adapter-default-server), which also reaches abilities
 *    marked meta.mcp.public that are not in REST. Used only when the site has it.
 *
 * Abilities run LIVE - they are not Livecrafts drafts and are not in the Livecrafts history, so the tools that run a
 * changing ability always ask a person first.
 */

export interface AbilitySummary {
  name: string; label: string; description: string; category?: string;
  readonly: boolean; destructive: boolean; idempotent: boolean;
  /** Not annotated readonly, but named like a pure read (…-get, …-list, …-search) and not destructive. */
  looksReadOnly: boolean;
  via: "rest" | "mcp";
}

/** Many plugins (Hostinger AI, early adopters) leave annotations out, so "elementor-get-page-structure" would need a yes. */
export function namedLikeRead(name: string) {
  const last = name.split("/").pop() ?? "";
  return /(^|-)(get|list|search|find|discover|read|info|structure|status)(-|$)/.test(last)
    && !/(^|-)(create|update|delete|edit|set|add|remove|assign|approve|spam|unspam|unapprove|publish|trash|install|activate|run|send)(-|$)/.test(last);
}

const MCP_ROUTE = "mcp/mcp-adapter-default-server";

/** GET / DELETE take the input as PHP-style query parameters: input[a][0][b]=x. */
export function inputQuery(input: unknown, prefix = "input"): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (v: unknown, key: string) => {
    if (v === undefined) return;
    if (v === null) { out[key] = ""; return; }
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${key}[${i}]`)); return; }
    if (typeof v === "object") { for (const [k, x] of Object.entries(v as Record<string, unknown>)) walk(x, `${key}[${k}]`); return; }
    out[key] = typeof v === "boolean" ? (v ? "1" : "0") : String(v);
  };
  walk(input, prefix);
  return out;
}

/** Which HTTP method core's run route expects for an ability (WP_REST_Abilities_V1_Run_Controller). */
export function runMethod(a: Pick<AbilitySummary, "readonly" | "destructive" | "idempotent">): "GET" | "POST" | "DELETE" {
  if (a.readonly) return "GET";
  if (a.destructive && a.idempotent) return "DELETE";
  return "POST";
}

function summarize(raw: any, via: "rest" | "mcp"): AbilitySummary {
  const ann = raw?.meta?.annotations ?? raw?.annotations ?? {};
  return {
    name: String(raw?.name ?? ""), label: String(raw?.label ?? raw?.name ?? ""),
    description: String(raw?.description ?? "").slice(0, 400), category: raw?.category ? String(raw.category) : undefined,
    readonly: !!ann.readonly, destructive: !!ann.destructive, idempotent: !!ann.idempotent,
    looksReadOnly: !ann.readonly && !ann.destructive && namedLikeRead(String(raw?.name ?? "")), via,
  };
}

/** Text content of an MCP tool result, JSON-decoded when it is JSON. */
function mcpPayload(r: any): unknown {
  if (r?.structuredContent !== undefined) return r.structuredContent;
  const text = (r?.content ?? []).filter((c: any) => c?.type === "text").map((c: any) => c.text).join("\n");
  try { return JSON.parse(text); } catch { return text; }
}

export class Abilities {
  private listed: AbilitySummary[] | null = null;
  private mcp: Promise<any | null> | null = null;
  private restMissing = false;
  private restError = "";

  constructor(private readonly bridge: Bridge, private readonly opts: { mcpClient?: (url: string, headers: Record<string, string>) => Promise<any> } = {}) {}

  /** The MCP Adapter client, or null when the site has no adapter (tried once per conversation). */
  private client(): Promise<any | null> {
    if (!this.mcp) this.mcp = (async () => {
      const make = this.opts.mcpClient ?? (async (url: string, headers: Record<string, string>) => {
        const { createMCPClient } = await import("@ai-sdk/mcp");
        return createMCPClient({ transport: { type: "http", url, headers, redirect: "follow" } });
      });
      const site = this.bridge.site.url;
      for (const url of [`${site}/wp-json/${MCP_ROUTE}`, `${site}/?rest_route=/${MCP_ROUTE}`]) {
        try { return await make(url, { Authorization: this.bridge.authHeader() }); } catch { /* next form, or no adapter */ }
      }
      return null;
    })();
    return this.mcp;
  }

  async close() { const c = await this.mcp?.catch(() => null); await c?.close?.().catch?.(() => {}); }

  /** Every ability the site offers to this user, from REST and (if present) the MCP Adapter. */
  async list(): Promise<{ abilities: AbilitySummary[]; sources: string[]; note?: string }> {
    if (!this.listed) {
      const found = new Map<string, AbilitySummary>();
      const sources: string[] = [];
      try {
        for (let page = 1; page <= 10; page++) {
          const rows = await this.bridge.request<any[]>("GET", "wp-abilities/v1/abilities", { query: { per_page: 100, page } });
          if (!Array.isArray(rows)) break;
          for (const r of rows) found.set(String(r.name), summarize(r, "rest"));
          if (rows.length < 100) break;
        }
        sources.push("rest");
      } catch (e) {
        if (e instanceof BridgeError && (e.status === 404 || e.code === "rest_no_route")) this.restMissing = true;
        else if (!(e instanceof BridgeError && e.status === 400 && found.size)) this.restError = (e as Error).message; // 400 after rows = page past the end
      }
      const c = await this.client();
      if (c) {
        try {
          const r = mcpPayload(await c.callTool({ name: "mcp-adapter-discover-abilities", arguments: {} })) as any;
          for (const a of (r?.abilities ?? (Array.isArray(r) ? r : []))) if (a?.name && !found.has(a.name)) found.set(a.name, summarize(a, "mcp"));
          sources.push("mcp");
        } catch { /* adapter present but discovery refused */ }
      }
      this.listed = [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
      (this.listed as any).sources = sources;
    }
    const sources: string[] = (this.listed as any).sources ?? [];
    return {
      abilities: this.listed, sources,
      note: this.listed.length ? undefined
        : this.restError ? `The site's Abilities API did not answer properly: ${this.restError}`
        : this.restMissing ? "This site has no Abilities API (it needs WordPress 6.9 or newer) and no MCP Adapter plugin."
        : "The site offers no abilities to this user. Plugins add them (WooCommerce, ACF 6.8+ with AI enabled, the MCP Adapter ...).",
    };
  }

  private async find(name: string) {
    const all = (await this.list()).abilities;
    const a = all.find((x) => x.name === name);
    if (!a) throw new BridgeError(404, "ability_not_found", `The site has no ability "${name}". Call find_abilities to see the real names.`);
    return a;
  }

  /** Full description with input / output schema. */
  async info(name: string): Promise<unknown> {
    const a = await this.find(name);
    if (a.via === "rest") return this.bridge.request("GET", `wp-abilities/v1/abilities/${name}`);
    const c = await this.client();
    return { ...a, ...(mcpPayload(await c.callTool({ name: "mcp-adapter-get-ability-info", arguments: { ability_name: name } })) as object) };
  }

  /** Run an ability. readonlyOnly refuses anything that may change the site. */
  async run(name: string, input: unknown, readonlyOnly = false): Promise<{ ability: AbilitySummary; result: unknown }> {
    const a = await this.find(name);
    if (readonlyOnly && !a.readonly && !a.looksReadOnly) throw new BridgeError(400, "not_readonly", `"${name}" can change the site (it is not marked read-only). Use run_ability, which asks the person first.`);
    if (a.via === "rest") {
      const method = runMethod(a);
      const route = `wp-abilities/v1/abilities/${name}/run`;
      const result = method === "POST"
        ? await this.bridge.request("POST", route, { json: input === undefined ? {} : { input }, timeoutMs: 90_000 })
        : await this.bridge.request(method, route, { query: input === undefined ? {} : inputQuery(input), timeoutMs: 90_000 });
      return { ability: a, result };
    }
    const c = await this.client();
    const r = await c.callTool({ name: "mcp-adapter-execute-ability", arguments: { ability_name: name, parameters: input ?? {} } });
    if (r?.isError) throw new BridgeError(400, "ability_failed", String(typeof mcpPayload(r) === "string" ? mcpPayload(r) : JSON.stringify(mcpPayload(r))).slice(0, 600));
    return { ability: a, result: mcpPayload(r) };
  }
}
