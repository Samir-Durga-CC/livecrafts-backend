import path from "node:path";

// Node 22 can load a .env file natively: `node --env-file=.env`. The npm scripts already do this.
export const config = {
  /** A port number, or - on a host that proxies through a socket (Hostinger's Node.js apps can) - a socket path. */
  port: /^\d+$/.test(process.env.PORT ?? "8790") ? Number(process.env.PORT ?? 8790) : String(process.env.PORT),
  host: process.env.HOST ?? "127.0.0.1", // keep local until real auth exists
  dataDir: path.resolve(process.env.LC_DATA_DIR ?? "./data"),
  model: process.env.LC_MODEL ?? "gpt-5.5",
  /**
   * A faster model JUST for what the voice asks for ("provider:model", same syntax as LC_MODEL). Unset = the voice
   * uses the same model as the chat. Voice requests also run at low reasoning effort either way, because a spoken
   * request is a small edit the person is waiting for, not a design review.
   */
  voiceModel: process.env.LC_VOICE_MODEL ?? "",
  apiToken: process.env.LC_API_TOKEN ?? "",
  maxSteps: Number(process.env.LC_MAX_STEPS ?? 60),
  /** Steps for a chat that works in the assistant's own wp-admin browser: building a page by hand takes many clicks. */
  maxStepsBrowser: Number(process.env.LC_MAX_STEPS_BROWSER ?? 80),
  /** The task board: how many of its sessions may work at the same time, across all sites (one per site at most). */
  boardParallel: Math.max(1, Math.min(20, Number(process.env.LC_BOARD_PARALLEL ?? 3) || 3)),
  jobTimeoutMs: Number(process.env.LC_JOB_TIMEOUT_MS ?? 5 * 60_000),
  /** The same limit for a chat that may use the wp-admin browser (a whole page, clicked together, takes minutes). */
  jobTimeoutBrowserMs: Number(process.env.LC_JOB_TIMEOUT_BROWSER_MS ?? 20 * 60_000),
  bridgeTimeoutMs: Number(process.env.LC_BRIDGE_TIMEOUT_MS ?? 30_000),
  /** Theme file writes go LIVE at once (they cannot be drafts). Enabled when LC_ALLOW_THEME_FILES=1 or Full-Access Mode is on. */
  allowThemeWrites: process.env.LC_ALLOW_THEME_FILES === "1" || process.env.LC_FULL_ACCESS === "1",
  /** Full-Access Mode (owner-only): unlocks run_command (CLI/scripts), Hostinger writes, and plugin file writes. */
  fullAccess: process.env.LC_FULL_ACCESS === "1",
  /** Allow local shell/CLI tool (run_command) for owner accounts even without full Hostinger writes. */
  allowCli: process.env.LC_ALLOW_CLI === "1" || process.env.LC_FULL_ACCESS === "1",
  /** Check every change in a real browser (draft view, live view, health, diff). "0" turns it off (e.g. no browser). */
  verifyChanges: process.env.LC_VERIFY_CHANGES !== "0",
  /**
   * How the server's browser identifies itself to the site, so a host/CDN/WAF rule can let it through (bot protection
   * otherwise shows it a "checking your browser" page and the assistant cannot see the page). LC_BROWSER_HEADERS is JSON,
   * e.g. {"X-Livecrafts-Check":"<secret>"} - add a rule on the host that allows requests carrying that header.
   */
  browserHeaders: parseHeaders(process.env.LC_BROWSER_HEADERS),
  browserUserAgent: process.env.LC_BROWSER_USER_AGENT ?? "",
};

function parseHeaders(raw?: string): Record<string, string> {
  if (!raw?.trim()) return {};
  try {
    const o = JSON.parse(raw);
    return Object.fromEntries(Object.entries(o ?? {}).filter(([k, v]) => /^[A-Za-z0-9-]+$/.test(k) && typeof v === "string")) as Record<string, string>;
  } catch { console.warn("LC_BROWSER_HEADERS is not valid JSON: ignored."); return {}; }
}
