/**
 * Approval mode "report" (Report-only routines): every change is refused at once, with a reason; never waits.
 *
 * Approval mode "safe" (Automation routines set to Auto-safe): the run never stops to wait for a person.
 *
 *   - the safe changes below run at once (each one has its own safety net: a draft, a backup with automatic
 *     rollback, or an undo);
 *   - every other change is refused at once with a reason, so the agent writes it down as "needs approval" in its
 *     report and carries on, instead of parking the whole run in "waiting for review".
 *
 * Reads are never affected. Pure: the chat agent's gate (agent.ts) and the MCP gate (toolGate.ts) both read it.
 */
export const SAFE_AUTO_TOOLS = new Set<string>([
  // plugin updates: backup first, homepage + wp-admin check after, automatic rollback (the Health tab's Update)
  "update_plugins", "update_plugin", "rollback_plugin",
  // images: a smaller copy, the original is kept
  "optimize_image",
  // drafts only: nothing goes live until a person deploys; every draft can be reverted
  "make_change", "revert_change",
]);

export const SAFE_REFUSAL =
  "Auto-safe routine: this change is not on the safe list (plugin updates with automatic rollback, image optimisation, draft changes, reverts), " +
  "so it was not made and nobody is asked now. Do not retry it. List it in your final summary under 'Needs approval' with what you would change and why, then carry on with the next item.";

export const REPORT_REFUSAL =
  "Report-only routine: no change is made to the site. Do not retry it. List it in your final summary under 'Would fix' with what you would change and why, then carry on.";

export const isSafeAuto = (tool: string) => SAFE_AUTO_TOOLS.has(tool);

/**
 * Approval mode "drafts" (custom routines, e.g. the daily blog post): nobody is watching and nothing goes live. The
 * agent may make drafts (a post, a page, a change, an AI image in the Media Library) and nothing else; the person
 * publishes from the run's review page.
 */
export const DRAFT_TOOLS = new Set<string>(["create_blog_post", "generate_image", "make_change", "create_page", "set_post_terms", "revert_change"]);
export const DRAFTS_REFUSAL =
  "Custom routine: it only makes drafts (a blog post, a page, a draft change, an AI image), so this was not done and nobody is asked now. " +
  "Do not retry it. Mention it in your final summary if it matters, then carry on.";

/** For the two background modes: null = run it, a string = refused with that reason. Other modes: null (not decided here). */
export function backgroundRefusal(mode: string, tool: string): string | null {
  if (mode === "report") return REPORT_REFUSAL;
  if (mode === "safe") return isSafeAuto(tool) ? null : SAFE_REFUSAL;
  if (mode === "drafts") return DRAFT_TOOLS.has(tool) ? null : DRAFTS_REFUSAL;
  return null;
}
export const isBackgroundMode = (mode: string) => mode === "safe" || mode === "report" || mode === "drafts";
