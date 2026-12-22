import type { DraftFiles } from "./browser.js";
import {
  interactiveClick, interactiveClickAt, interactiveClose, interactiveEval, interactiveFill, interactiveHover, interactiveOpen,
  interactivePress, interactiveScreenshot, interactiveScroll, interactiveSelect, interactiveSnapshot, interactiveTypeActive, interactiveViewport,
  type Device,
} from "./browser.js";
import { BrowserPolicyError, browserPolicy, type BrowserAction, type PolicyActor, type PolicyDecision, type PolicySite } from "./browserPolicy.js";

/**
 * The only way into the interactive browser. Every caller (chat tools, MCP server, the Browser pane's HTTP routes,
 * later the OpenCode adapter) goes through runBrowserAction, which asks browserPolicy right before the browser is
 * touched:
 *   deny            → BrowserPolicyError, nothing runs
 *   needs_approval  → runs only when the caller says the approval was given (`approved: true`). The chat agent's
 *                     approval gate asks the same policy before execute is ever called; an MCP client is told the tool
 *                     is not read-only and asks its own user. A caller that has no approval step gets an error.
 *   allow           → runs
 */
export interface BrowserActionContext {
  actor: PolicyActor;
  site: PolicySite | null;
  sessionKey: string;
  /** The approval for a needs_approval action was already given (by the agent's approval gate / an MCP client). */
  approved?: boolean;
  /** A fresh view-only token for draft pages (navigate). */
  previewToken?: () => Promise<string | undefined>;
  /** An HTML website's drafts, for the draft view (webBridge.ts). */
  draftFiles?: DraftFiles;
  /** For logs and messages: the tool or route that asked. */
  tool?: string;
}

export class BrowserApprovalRequired extends Error {
  constructor(public decision: PolicyDecision) { super(`Needs approval first: ${decision.reason}`); this.name = "BrowserApprovalRequired"; }
}

export async function runBrowserAction(ctx: BrowserActionContext, action: BrowserAction, args: Record<string, any> = {}): Promise<any> {
  const decision = browserPolicy(ctx.actor, ctx.site, ctx.tool ?? action, action, args);
  if (decision.decision === "deny") throw new BrowserPolicyError(decision);
  if (decision.decision === "needs_approval" && !ctx.approved) throw new BrowserApprovalRequired(decision);
  const k = ctx.sessionKey;
  switch (action) {
    case "snapshot": return interactiveSnapshot(k);
    case "screenshot": return interactiveScreenshot(k, args.selector || undefined);
    case "navigate": {
      const url = String(args.url);
      const siteUrl = ctx.site?.url;
      // A draft view needs a fresh token; wp-admin and other origins take none.
      let preview: string | undefined;
      if (args.view !== "live" && !/\/wp-admin|\/wp-login\.php/i.test(url) && ctx.previewToken) preview = await ctx.previewToken().catch(() => undefined);
      return interactiveOpen(k, url, siteUrl, (args.device ?? "desktop") as Device, { preview, files: args.view === "live" ? undefined : ctx.draftFiles });
    }
    case "hover": return interactiveHover(k, String(args.selector ?? ""));
    case "scroll": return interactiveScroll(k, { selector: args.selector, to: args.to, y: args.y, deltaY: args.deltaY });
    case "viewport": return interactiveViewport(k, (args.device ?? "desktop") as Device);
    case "close": return interactiveClose(k);
    case "click": return typeof args.x === "number" && typeof args.y === "number" ? interactiveClickAt(k, args.x, args.y) : interactiveClick(k, String(args.selector ?? ""));
    case "fill": return interactiveFill(k, String(args.selector ?? ""), String(args.value ?? ""), !!args.submit);
    case "type": return interactiveTypeActive(k, String(args.text ?? ""), !!args.submit);
    case "select": return interactiveSelect(k, String(args.selector ?? ""), String(args.value ?? ""));
    case "press": return interactivePress(k, String(args.key ?? "Enter"));
    case "eval": return interactiveEval(k, String(args.script ?? ""));
  }
}

/**
 * What the MODEL gets back from a browser action: the text snapshot (title, address, headings, interactive elements,
 * visible text) and no picture, unless a picture was asked for (browser_screenshot) - then imageForModel carries it.
 * The screenshot id stays in the result: the chat UI's live stream (browser_frame events) is separate and unchanged.
 */
export function forModel(r: any, caption: string, picture = false): any {
  if (!r || typeof r !== "object") return r;
  const { imageForModel: _drop, ...rest } = r;
  return picture && r.screenshotId ? { ...rest, imageForModel: r.screenshotId, imageCaption: caption } : rest;
}
