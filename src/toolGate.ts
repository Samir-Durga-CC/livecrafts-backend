import { browserToolPolicy } from "./browserPolicy.js";
import { APPROVAL_REQUIRED } from "./tools.js";
import { backgroundRefusal, isBackgroundMode } from "./autoSafe.js";
import type { ApprovalMode } from "./types.js";

/**
 * Whether a tool call that reaches us over MCP for a chat (OpenCode, Claude CLI native MCP) may run, must be
 * approved by the person first, or is refused - the same rules the chat agent's own approval gate applies:
 *   - browser tools: the browser policy, per call (src/browserPolicy.ts)
 *   - writes (APPROVAL_REQUIRED): asked, unless the chat is in "auto" mode or this request's plan was approved
 *   - everything else (reads): runs
 * The backend decides; the engine that made the call has no say. Pure, so any engine adapter can reuse it.
 */
export type GateDecision = { decision: "allow"; reason?: string } | { decision: "ask"; reason: string } | { decision: "deny"; reason: string };

export function decideToolCall(o: { tool: string; args: Record<string, any>; role?: "owner" | "developer" | "client"; siteUrl: string; mode: ApprovalMode; planApproved: boolean }): GateDecision {
  const yesAlready = o.mode === "auto" || (o.mode === "request" && o.planApproved);
  const b = browserToolPolicy({ kind: "agent", role: o.role }, { url: o.siteUrl }, o.tool, o.args ?? {});
  if (b) {
    if (b.decision === "deny") return { decision: "deny", reason: b.reason };
    if (b.decision === "allow") return { decision: "allow", reason: b.reason };
    if (isBackgroundMode(o.mode)) return { decision: "deny", reason: `${b.reason}. ${backgroundRefusal(o.mode, "browser input")}` };
    return yesAlready ? { decision: "allow", reason: `${b.reason} (approved by the chat's approval mode)` } : { decision: "ask", reason: b.reason };
  }
  if ((APPROVAL_REQUIRED as readonly string[]).includes(o.tool)) {
    if (isBackgroundMode(o.mode)) { const no = backgroundRefusal(o.mode, o.tool); return no ? { decision: "deny", reason: no } : { decision: "allow", reason: "safe change in an Auto-safe routine" }; }
    return yesAlready ? { decision: "allow", reason: "approved by the chat's approval mode" } : { decision: "ask", reason: "This tool changes the site." };
  }
  return { decision: "allow" };
}
