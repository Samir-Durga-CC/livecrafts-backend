import { serverChromeEndpoint, serverChromeOn, stopServerChrome } from "./serverChrome.js";
import { WebSocket } from "ws";
import { secrets } from "./secrets.js";
import { log } from "./usage.js";

/**
 * Steel Browser fleet integration (`steel-dev/steel-browser`).
 *
 * When configured (via STEEL_API_URL in .env or Settings -> Browser -> Steel Browser),
 * each concurrent Livecrafts job receives an isolated remote Chromium container session
 * with:
 *   - `wsUrl` for Playwright `chromium.connectOverCDP(...)`
 *   - `debugUrl` for embedding the real-time interactive Live View iframe in the UI
 *   - automatic session cleanup when the job stops or closes.
 */

export interface SteelSession {
  id: string;
  wsUrl: string;
  debugUrl: string;
  viewerUrl?: string;
  createdAt: string;
}

const activeSessions = new Map<string, SteelSession>();

/**
 * Steel's cloud (api.steel.dev) runs many sessions side by side. A self-hosted Steel (our Railway one) runs ONE
 * browser: creating a session there ends the one that was running, and every page open on it fails with "Target page,
 * context or browser has been closed". Staging has two server processes and every chat asked for its own session, so
 * they kept closing each other's browser (an Automation run lost its pages mid-way, on every site at once).
 * Self-hosted: everyone - every key, both processes - attaches to the live session, a new one is made only when none
 * is live, with a long timeout (the 5-minute default ended the browser under everyone), and it is never released for
 * one user.
 */
export const SINGLE_SESSION_TIMEOUT_MS = 6 * 60 * 60_000;
export function isSingleSessionSteel(apiUrl: string): boolean {
  if (process.env.LC_STEEL_MULTI_SESSION === "1") return false;
  try { return !/(^|\.)steel\.dev$/i.test(new URL(apiUrl).hostname); } catch { return true; }
}

/** The session a self-hosted Steel is running now, if any (made by this process or the other one). */
async function liveSession(cfg: { apiUrl: string; apiKey: string }): Promise<SteelSession | null> {
  try {
    const r = await fetch(`${cfg.apiUrl}/v1/sessions`, { headers: headers(cfg.apiKey), signal: AbortSignal.timeout(8_000) });
    if (!r.ok) return null;
    const j: any = await r.json().catch(() => null);
    const list: any[] = Array.isArray(j) ? j : Array.isArray(j?.sessions) ? j.sessions : [];
    const s = list.find((x) => x && (x.id ?? x.sessionId) && (!x.status || /^live$/i.test(String(x.status))));
    return s ? toSession(cfg, s) : null;
  } catch { return null; }
}

function toSession(cfg: { apiUrl: string; apiKey: string }, data: any): SteelSession {
  const id = String(data.id ?? data.sessionId ?? "");
  return {
    id,
    wsUrl: normalizeWsUrl(cfg.apiUrl, data.websocketUrl ?? data.wsUrl, id, cfg.apiKey),
    debugUrl: normalizeDebugUrl(cfg.apiUrl, data.debugUrl ?? data.sessionViewerUrl, id),
    viewerUrl: data.sessionViewerUrl ? normalizeDebugUrl(cfg.apiUrl, data.sessionViewerUrl, id) : undefined,
    createdAt: new Date().toISOString(),
  };
}

export function steelConfig() {
  const saved = secrets.steelSettings();
  const apiUrl = (process.env.STEEL_API_URL || saved.apiUrl || "").trim().replace(/\/+$/, "");
  const apiKey = (process.env.STEEL_API_KEY || saved.apiKey || "").trim();
  const source: "env" | "saved" | "none" = process.env.STEEL_API_URL
    ? "env"
    : saved.apiUrl
      ? "saved"
      : "none";
  return {
    configured: !!apiUrl,
    apiUrl,
    hasApiKey: !!apiKey,
    apiKey,
    useProxy: saved.useProxy ?? false,
    solveCaptcha: saved.solveCaptcha ?? false,
    source,
  };
}

/** What Settings shows as saved. The key itself is never sent. */
export function steelOptions() {
  const { useProxy, solveCaptcha, hasApiKey } = steelConfig();
  return { useProxy, solveCaptcha, hasApiKey };
}

function headers(apiKey: string): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  if (apiKey) h["Steel-Api-Key"] = apiKey;
  return h;
}

/** Check whether the Steel Browser container/API is reachable right now. */
export async function steelHealth(): Promise<{
  configured: boolean;
  connected: boolean;
  apiUrl?: string;
  source: "env" | "saved" | "none";
  activeSessions: number;
  error?: string;
}> {
  const cfg = steelConfig();
  if (!cfg.configured) {
    return { configured: false, connected: false, source: cfg.source, activeSessions: activeSessions.size };
  }
  try {
    let res = await fetch(`${cfg.apiUrl}/v1/health`, {
      headers: cfg.apiKey ? { "Steel-Api-Key": cfg.apiKey } : undefined,
      signal: AbortSignal.timeout(5_000),
    }).catch(() => null);
    // A restart can drop the first request before there is even an HTTP response.
    // Use the same read-only fallback as for 5xx. Never create a session to test health.
    // Steel's cloud (api.steel.dev) has no /v1/health - it answers 421/404 there. Listing sessions checks the URL and
    // the key in one go instead (401 = the key was refused).
    if (!res || (!res.ok && res.status !== 401 && res.status !== 403)) {
      await res?.body?.cancel().catch(() => {});
      res = await fetch(`${cfg.apiUrl}/v1/sessions`, { headers: headers(cfg.apiKey), signal: AbortSignal.timeout(8_000) });
    }
    await res.body?.cancel().catch(() => {});
    if (res.status === 401 || res.status === 403) {
      return { configured: true, connected: false, apiUrl: cfg.apiUrl, source: cfg.source, activeSessions: activeSessions.size,
        error: cfg.apiKey ? "Steel refused the API key (HTTP " + res.status + "). Paste the key again from app.steel.dev." : "Steel needs an API key for this URL." };
    }
    if (!res.ok) {
      return {
        configured: true,
        connected: false,
        apiUrl: cfg.apiUrl,
        source: cfg.source,
        activeSessions: activeSessions.size,
        error: `HTTP ${res.status}`,
      };
    }
    return {
      configured: true,
      connected: true,
      apiUrl: cfg.apiUrl,
      source: cfg.source,
      activeSessions: activeSessions.size,
    };
  } catch (e) {
    return {
      configured: true,
      connected: false,
      apiUrl: cfg.apiUrl,
      source: cfg.source,
      activeSessions: activeSessions.size,
      error: (e as Error).message,
    };
  }
}

function normalizeWsUrl(apiUrl: string, rawWs: string | undefined, sessionId: string, apiKey: string): string {
  const base = new URL(apiUrl);
  const wsProto = base.protocol === "https:" ? "wss:" : "ws:";
  if (rawWs && /^wss?:\/\//i.test(rawWs)) {
    const u = new URL(rawWs);
    if (u.hostname === "0.0.0.0" || u.hostname === "127.0.0.1" || u.hostname === "localhost") {
      u.hostname = base.hostname;
      // A public TLS gateway terminates on its own port, not Chromium's internal port.
      if (base.protocol === "https:") { u.protocol = wsProto; u.port = base.port; }
      else if (!u.port && base.port) u.port = base.port;
    }
    if (apiKey && !u.searchParams.has("apiKey")) u.searchParams.set("apiKey", apiKey);
    return u.href;
  }
  const q = new URLSearchParams({ sessionId });
  if (apiKey) q.set("apiKey", apiKey);
  return `${wsProto}//${base.host}/?${q.toString()}`;
}

function normalizeDebugUrl(apiUrl: string, rawDebug: string | undefined, sessionId: string): string {
  if (rawDebug && /^https?:\/\//i.test(rawDebug)) {
    try {
      const base = new URL(apiUrl);
      const u = new URL(rawDebug);
      if (u.hostname === "0.0.0.0" || (u.hostname === "localhost" && base.hostname !== "localhost")) {
        u.hostname = base.hostname;
      }
      return u.href;
    } catch {
      return rawDebug;
    }
  }
  return `${apiUrl}/v1/sessions/${encodeURIComponent(sessionId)}/debug`;
}

export function getSteelSession(sessionKey: string): SteelSession | null {
  return activeSessions.get(sessionKey) ?? null;
}

type SessionOptions = { width?: number; height?: number; userAgent?: string; timeoutMs?: number };
const opening = new Map<string, Promise<SteelSession>>();

/** Concurrent starts on a single-browser host must not replace each other's Chromium. */
export async function ensureSteelSession(sessionKey: string, opts: SessionOptions = {}): Promise<SteelSession | null> {
  const cfg = steelConfig();
  if (!cfg.configured) return null;
  const single = isSingleSessionSteel(cfg.apiUrl);
  const existing = activeSessions.get(sessionKey);
  if (existing) return existing;
  const key = JSON.stringify([cfg.apiUrl, cfg.apiKey, single ? null : sessionKey]);
  let pending = opening.get(key);
  if (!pending) {
    pending = startSession(cfg, single, sessionKey, opts);
    opening.set(key, pending);
  }
  try {
    const session = await pending;
    activeSessions.set(sessionKey, session);
    return session;
  } finally {
    if (opening.get(key) === pending) opening.delete(key);
  }
}

async function startSession(cfg: ReturnType<typeof steelConfig>, single: boolean, sessionKey: string, opts: SessionOptions): Promise<SteelSession> {
  if (single) {
    // never start a second browser on a Steel that runs one: join the live session
    const live = await liveSession(cfg);
    if (live) {
      log("info", "steel: joined the live session (self-hosted Steel runs one browser)", { sessionKey, steelSessionId: live.id });
      return live;
    }
    opts = { ...opts, timeoutMs: Math.max(opts.timeoutMs ?? 0, SINGLE_SESSION_TIMEOUT_MS) };
  }

  const body: Record<string, unknown> = {
    dimensions: { width: opts.width ?? 1366, height: opts.height ?? 850 },
    ...(opts.userAgent ? { userAgent: opts.userAgent } : {}),
    ...(opts.timeoutMs ? { timeout: opts.timeoutMs } : {}),
    ...(cfg.useProxy ? { useProxy: true } : {}),
    ...(cfg.solveCaptcha ? { solveCaptcha: true } : {}),
  };

  // A session longer than the Steel plan allows is refused: ask for less until it fits (never the 5-minute default
  // when a longer one was asked for).
  const create = (b: Record<string, unknown>) => fetch(`${cfg.apiUrl}/v1/sessions`, {
    method: "POST",
    headers: headers(cfg.apiKey),
    body: JSON.stringify(b),
    signal: AbortSignal.timeout(15_000),
  });
  let res = await create(body);
  // Proxies and CAPTCHA solving are paid extras on Steel's cloud: without a deposit it refuses the whole session.
  // Start the browser without them rather than not at all.
  if (res.status === 403 && (body.useProxy || body.solveCaptcha)) {
    const why = await res.clone().text().catch(() => "");
    if (/deposit|proxy|captcha/i.test(why)) {
      log("warn", "steel: proxy / CAPTCHA solving need a deposit on this Steel account; starting the session without them", { sessionKey });
      delete body.useProxy; delete body.solveCaptcha;
      res = await create(body);
    }
  }
  for (const t of [60 * 60_000, 30 * 60_000, 15 * 60_000]) {
    if (res.ok || res.status === 401 || res.status === 403 || !opts.timeoutMs || t >= opts.timeoutMs) break;
    if (res.status < 400 || res.status >= 500) break;
    res = await create({ ...body, timeout: t });
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    // An HTML page instead of Steel's JSON: something else answered (a dead ngrok address, a host's error page).
    if (/^\s*</.test(errText)) {
      let host = cfg.apiUrl;
      try { host = new URL(cfg.apiUrl).host; } catch { /* keep as is */ }
      throw new Error(`Steel at ${host} is not answering (${res.status}): the address may be out of date (an ngrok address changes on every restart). Check the Steel URL in Settings › Browser, hosting, speed.`);
    }
    // Railway answers this for an address with no running service behind it (removed, stopped, or the project paused).
    if (res.status === 404 && /application not found/i.test(errText)) {
      let host = cfg.apiUrl;
      try { host = new URL(cfg.apiUrl).host; } catch { /* keep as is */ }
      throw new Error(`Steel is not running at ${host}: Railway says "Application not found" (the Steel service was removed or stopped, or the Railway project is paused). Start Steel again in Railway, or paste its new address in Settings › Browser, hosting, speed.`);
    }
    throw new Error(`Steel session create failed (${res.status}): ${errText.slice(0, 200)}`);
  }
  const data = (await res.json()) as any;
  const id = String(data.id ?? data.sessionId ?? "");
  if (!id) throw new Error("Steel returned a session without an id.");

  const session: SteelSession = {
    id,
    wsUrl: normalizeWsUrl(cfg.apiUrl, data.websocketUrl ?? data.wsUrl, id, cfg.apiKey),
    debugUrl: normalizeDebugUrl(cfg.apiUrl, data.debugUrl ?? data.sessionViewerUrl, id),
    viewerUrl: data.sessionViewerUrl ? normalizeDebugUrl(cfg.apiUrl, data.sessionViewerUrl, id) : undefined,
    createdAt: new Date().toISOString(),
  };
  log("info", "steel session created", { sessionKey, steelSessionId: id });
  return session;
}

/** Establish the upstream socket before accepting the sandbox. Refresh stale session URLs once.
 * If a POST timed out after creating a session, the next lookup joins it on single-browser hosts. */
export async function connectSandboxCdp(): Promise<WebSocket> {
  // The server's own Chrome (LC_BROWSER=server): the box's agent shares it with the backend, no Steel involved.
  if (serverChromeOn()) {
    for (let attempt = 0; ; attempt++) {
      try {
        const upstream = new WebSocket(await serverChromeEndpoint(), { handshakeTimeout: 8000, perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 });
        await new Promise<void>((resolve, reject) => { upstream.once("open", resolve); upstream.once("error", reject); });
        return upstream;
      } catch (error) {
        // Chrome went away between start and connect: start it again once.
        if (attempt) throw new Error(`The server's browser is not available: ${(error as Error).message.split("\n")[0]}`);
        stopServerChrome();
      }
    }
  }
  const key = "shared-browser";
  for (let attempt = 0; ; attempt++) {
    let session: SteelSession | null = null;
    try {
      session = await ensureSteelSession(key, { width: 1280, height: 800, timeoutMs: SINGLE_SESSION_TIMEOUT_MS });
      if (!session) throw new Error("Steel not configured");
      const upstream = new WebSocket(session.wsUrl, {
        handshakeTimeout: 8000, perMessageDeflate: false, maxPayload: 256 * 1024 * 1024,
      });
      await new Promise<void>((resolve, reject) => {
        upstream.once("open", resolve);
        upstream.once("error", reject);
      });
      return upstream;
    } catch (error) {
      if (session && activeSessions.get(key) === session) activeSessions.delete(key);
      const message = error instanceof Error ? error.message : "";
      const status = Number(/(?:failed \(|response: )(\d{3})/.exec(message)?.[1]);
      if (!steelConfig().configured) throw new Error("Configure Steel in Browser settings.");
      if (status === 401 || status === 403) throw new Error("Steel refused the configured API key. Check Browser settings.");
      const retry = !attempt && (!status || status >= 500 || [408, 409, 429].includes(status) || (session && status === 404));
      if (!retry) throw new Error(`Steel ${session ? "WebSocket" : "session"} unavailable${status ? " (HTTP " + status + ")" : ""}. Check the Steel service and Browser settings.`);
      log("warn", "Retrying Steel connection", { stage: session ? "websocket" : "session", status: status || undefined });
      await new Promise(resolve => setTimeout(resolve, 400));
    }
  }
}

/** Release a Steel Browser session cleanly so container resources are reclaimed immediately. */
export async function releaseSteelSession(sessionKey: string, with_?: { apiUrl: string; apiKey: string; configured: boolean }, force = false): Promise<void> {
  const s = activeSessions.get(sessionKey);
  if (!s) return;
  activeSessions.delete(sessionKey);
  // After the settings changed, the session belongs to the Steel it was made on: release it there.
  const cfg = with_ ?? steelConfig();
  if (!cfg.configured) return;
  // A self-hosted Steel's one session is everyone's (other chats, the other server process): only a settings change
  // (force) ends it; otherwise it runs until its timeout.
  if (isSingleSessionSteel(cfg.apiUrl) && !force) return;
  try {
    const r = await fetch(`${cfg.apiUrl}/v1/sessions/${encodeURIComponent(s.id)}/release`, {
      method: "POST",
      headers: headers(cfg.apiKey),
      signal: AbortSignal.timeout(6_000),
    });
    if (!r.ok) {
      await fetch(`${cfg.apiUrl}/v1/sessions/${encodeURIComponent(s.id)}`, {
        method: "DELETE",
        headers: headers(cfg.apiKey),
        signal: AbortSignal.timeout(6_000),
      }).catch(() => {});
    }
  } catch {
    /* ignore cleanup errors */
  }
}
