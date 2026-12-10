/**
 * ONE policy for everything that drives the interactive browser (the one the Browser workbench streams), whoever
 * asks: the chat agent (AI SDK tools), the MCP server, the person's own Browser pane, and later the OpenCode adapter.
 *
 * The decision is a pure function - no I/O, no imports from the browser code - so any harness can call it before it
 * runs a tool, and the dispatcher below calls it again right before the browser is touched (an entry point that
 * forgets to ask still cannot get past a "deny").
 *
 *   allow           run it
 *   needs_approval  a person must say yes first (the agent pauses; an MCP client is told the tool is not read-only)
 *   deny            never, whoever asks; `reason` says why
 *
 * `readOnly` is true only for actions with no side effects at all: reading the DOM and taking a picture. Everything
 * else runs page code (navigation, hover/scroll handlers) or sends input, and arbitrary script (eval) is never
 * read-only - it runs with the page's rights, so in wp-admin it can submit forms and call the REST API as the
 * signed-in person.
 */

export type BrowserAction =
  | "snapshot" | "screenshot"                      // look: no side effects
  | "navigate" | "hover" | "scroll" | "viewport" | "close" // move around: page scripts may react, nothing is submitted
  | "click" | "fill" | "type" | "select" | "press" // input: can submit forms / change settings
  | "eval";                                        // arbitrary page JavaScript

export interface PolicyActor {
  /** agent = the chat model; mcp = an external MCP client (Claude Code, OpenCode ...); person = a human in the Browser pane. */
  kind: "agent" | "mcp" | "person";
  /** The account role. client accounts never drive the interactive browser. undefined = the owner (admin token). */
  role?: "owner" | "developer" | "client";
}
export interface PolicySite { url: string }
export type PolicyVerdict = "allow" | "needs_approval" | "deny";
export interface PolicyDecision { decision: PolicyVerdict; reason: string; readOnly: boolean; action: BrowserAction | null }

/** The chat / MCP tools and the browser action each one is. */
export const BROWSER_TOOL_ACTIONS: Readonly<Record<string, BrowserAction>> = {
  browser_snapshot: "snapshot", browser_screenshot: "screenshot",
  browser_open: "navigate", browser_hover: "hover", browser_scroll: "scroll", browser_viewport: "viewport", browser_close: "close",
  browser_click: "click", browser_fill: "fill", browser_type: "type", browser_select: "select", browser_press: "press",
  browser_eval: "eval",
};

const LOOK = new Set<BrowserAction>(["snapshot", "screenshot"]);
const MOVE = new Set<BrowserAction>(["hover", "scroll", "viewport", "close"]);
export const INPUT_ACTIONS: ReadonlySet<BrowserAction> = new Set<BrowserAction>(["click", "fill", "type", "select", "press", "eval"]);

/** A GET that changes something in WordPress: a nonce'd admin link (trash, delete, activate ...) or logging out. */
function isStateChangingUrl(u: URL): boolean {
  const q = u.searchParams;
  if (/\/wp-login\.php$/i.test(u.pathname) && /^(logout|lostpassword|rp|resetpass)$/i.test(q.get("action") ?? "")) return true;
  if (!/\/wp-admin\//i.test(u.pathname)) return false;
  if (q.has("_wpnonce") || q.has("_ajax_nonce")) return true;
  return /^(trash|delete|untrash|spam|unspam|activate|deactivate|delete-selected|upgrade-plugin|update-selected|install-plugin|do-plugin-upgrade|do-core-upgrade|switch-theme)$/i.test(q.get("action") ?? "");
}
const PASSWORD_FIELD = /pass(word)?|pwd|user_pass|pass1|pass2|secret|token|api[-_]?key/i;
const STORED_SECRETS = /document\s*\.\s*cookie|localStorage|sessionStorage|indexedDB|credentials\s*\.\s*get/i;

const d = (decision: PolicyVerdict, reason: string, action: BrowserAction | null, readOnly = false): PolicyDecision => ({ decision, reason, readOnly, action });

/**
 * The decision for one browser action. `tool` is the tool name the caller used (for the reason text and logs only;
 * `action` decides), `args` the action's arguments (url / selector / script ...).
 */
export function browserPolicy(actor: PolicyActor, site: PolicySite | null, tool: string, action: BrowserAction | string | null | undefined, args: Record<string, any> = {}): PolicyDecision {
  const a = action as BrowserAction;
  const known = LOOK.has(a) || MOVE.has(a) || INPUT_ACTIONS.has(a) || a === "navigate";
  if (!known) return d("deny", `${tool}: unknown browser action "${String(action)}" - only listed actions are allowed.`, null);
  if (actor.role === "client") return d("deny", "The interactive browser is limited to owner and developer accounts.", a);
  const human = actor.kind === "person";

  if (LOOK.has(a)) return d("allow", "Reads the page (DOM text or a picture); changes nothing.", a, true);
  if (MOVE.has(a)) return d("allow", "Moves the view only: no input is sent and nothing is submitted (page scripts may still react to hover / scroll / resize).", a);

  if (a === "navigate") {
    let u: URL;
    try { u = new URL(String(args.url ?? "").trim()); } catch { return d("deny", "Not a valid address.", a); }
    if (u.protocol !== "http:" && u.protocol !== "https:") return d("deny", `Only http(s) pages can be opened (not ${u.protocol}).`, a);
    if (isStateChangingUrl(u)) {
      return human ? d("allow", "The person opened this link themselves.", a)
        : d("needs_approval", "This wp-admin link performs an action when opened (nonce / action / logout): it is a write, not a look.", a);
    }
    return d("allow", "Opens a page (a GET: it loads and runs the page's own scripts, nothing is submitted).", a);
  }

  // input
  if (a === "eval") {
    if (human) return d("deny", "The Browser pane has no script console: page JavaScript runs only as an approved assistant action.", a);
    const script = String(args.script ?? "");
    if (STORED_SECRETS.test(script)) return d("deny", "The script reads stored sign-in data (cookies / storage). Sessions and logins stay with the person.", a);
    return d("needs_approval", "Runs arbitrary JavaScript with the page's rights (it can submit forms and call the site's API as the signed-in person) - never read-only.", a);
  }
  if (human) return d("allow", "The person is acting in their own Browser pane.", a);
  if ((a === "fill" || a === "type") && PASSWORD_FIELD.test(String(args.selector ?? "")))
    return d("deny", "The assistant never types passwords or keys: the person signs in themselves in the Browser pane.", a);
  const what = a === "press" ? `pressing ${String(args.key ?? "a key")} (Enter submits forms)` : a === "select" ? "choosing an option (it can change a setting or submit)" : a === "click" ? "a click (it can submit, delete or publish)" : "typing into the page (it can be submitted)";
  return d("needs_approval", `Input to the page: ${what}. In wp-admin that acts LIVE AT ONCE.`, a);
}

/** The policy for a tool name (browser_click ...). Tools that are not browser tools get null. */
export function browserToolPolicy(actor: PolicyActor, site: PolicySite | null, tool: string, args: Record<string, any> = {}): PolicyDecision | null {
  const action = BROWSER_TOOL_ACTIONS[tool];
  return action ? browserPolicy(actor, site, tool, action, args) : null;
}

export class BrowserPolicyError extends Error {
  constructor(public decision: PolicyDecision) { super(`Not allowed: ${decision.reason}`); this.name = "BrowserPolicyError"; }
}
