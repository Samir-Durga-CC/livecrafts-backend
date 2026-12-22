import { tool } from "ai";
import { z } from "zod";
import { compareRuns, sameHost, type SpeedRuns } from "./pagespeed.js";

/**
 * The person's workspace in the web app: a chat beside a pane with the tabs Health, Preview, Changes and Browser, in
 * one of four layouts. `show_in_workspace` lets the assistant put on screen what it is talking about: a tab, a layout,
 * a page in the preview, or a before / after comparison. It changes nothing on the site; the app follows the tool's
 * result as it arrives (an old chat that is replayed does not move the screen).
 */
export const WORKSPACE_VIEWS = ["health", "preview", "changes", "browser", "compare"] as const;
export const WORKSPACE_LAYOUTS = ["chat", "split", "browser", "focus"] as const;
export type WorkspaceView = (typeof WORKSPACE_VIEWS)[number];
export type WorkspaceLayout = (typeof WORKSPACE_LAYOUTS)[number];

export interface WorkspaceCompare {
  title: string;
  beforeLabel: string;
  afterLabel: string;
  beforeScreenshotId?: string;
  afterScreenshotId?: string;
  /** compareRuns() of two PageSpeed runs, when both report ids were given. */
  speed?: ReturnType<typeof compareRuns>;
}

export interface WorkspaceShow {
  ok: true;
  view?: WorkspaceView;
  layout?: WorkspaceLayout;
  url?: string;
  device?: "desktop" | "tablet" | "mobile";
  compare?: WorkspaceCompare;
  /** Reload what the person sees of the site (the preview). */
  reload?: true;
  note: string;
}

const SHOT = /^shot_[\w-]+$/;

export const PLAN_STATUSES = ["pending", "in_progress", "completed", "cancelled"] as const;

/** A task list as the person sees it: at most 12 short steps, exactly one in progress while working. */
export function cleanPlan(intro: unknown, items: unknown): { intro?: string; items: { content: string; status: (typeof PLAN_STATUSES)[number] }[] } | null {
  if (!Array.isArray(items)) return null;
  const list = items.slice(0, 12).map((it: any) => ({
    content: String(it?.content ?? "").replace(/\s+/g, " ").trim().slice(0, 90),
    status: (PLAN_STATUSES as readonly string[]).includes(it?.status) ? it.status : "pending",
  })).filter((it) => it.content);
  if (!list.length) return null;
  const text = typeof intro === "string" ? intro.replace(/\s+/g, " ").trim().slice(0, 160) : "";
  return { ...(text ? { intro: text } : {}), items: list };
}

export function workspaceTools(o: { siteUrl: string; speed?: SpeedRuns | null; onProgress?: (event: string, data: Record<string, unknown>) => void }) {
  return {
    update_plan: tool({
      description:
        "Show the person a live task list for this request, in the chat: what you will do, in order, and which step you are on. Use it for any " +
        "request with 3 or more steps (building a page, a speed fix, several changes, research then a change). First call: the whole list, the first " +
        "step in_progress, the rest pending, plus `sessionTopic` (a short chat title), `websiteName` for an untitled new site, and `intro` (one short sentence). Then call it again with the same list each " +
        "time a step finishes (completed) and the next starts (in_progress). Keep exactly one in_progress while working, none when everything is done. " +
        "Steps are short imperative phrases (at most ~7 words, no numbering). If the plan changes, send the new whole list. Nothing on the site changes.",
      inputSchema: z.object({
        sessionTopic: z.string().max(48).optional().describe("On the first plan, give the session a distinctive 2–6 word title about the goal, e.g. Heritage Stay homepage. Avoid copying the request."),
        websiteName: z.string().max(60).optional().describe("For a new untitled sandbox website, suggest a short project or brand name."),
        intro: z.string().optional().describe("One short sentence: what you are about to do (shown above the list)."),
        items: z.array(z.object({ content: z.string(), status: z.enum(PLAN_STATUSES) })).min(1).max(12),
      }),
      execute: async (a) => {
        const plan = cleanPlan(a.intro, a.items);
        if (!plan) return { ok: false, error: "Give at least one step with some text." };
        o.onProgress?.("plan", { ...plan, source: "agent", ...(a.sessionTopic && { sessionTopic: a.sessionTopic }), ...(a.websiteName && { websiteName: a.websiteName }) });
        const left = plan.items.filter((i) => i.status === "pending" || i.status === "in_progress").length;
        return { ok: true, steps: plan.items.length, left, note: "The list is on the person's screen. Do not repeat it in your text." };
      },
    }),
    show_in_workspace: tool({
      description:
        "Put something on the person's screen in the Livecrafts workspace (nothing on the site changes). view: health (the site's health report: speed, plugins, " +
        "suggestions), preview (the site, optionally at url and device), changes (this chat's changes), browser (your live browser), compare (a before / after " +
        "comparison). layout: chat (chat only), split (chat and pane), browser (the pane only), focus (the pane only, no sidebar). For compare give " +
        "beforeReportId + afterReportId (two pagespeed_report runs) and/or beforeScreenshotId + afterScreenshotId (two screenshot_page shots). Use it when " +
        "showing beats telling: after a speed fix (run pagespeed_report again, then compare), to open the page you changed, or when the person asks to see something.",
      inputSchema: z.object({
        view: z.enum(WORKSPACE_VIEWS).optional(),
        layout: z.enum(WORKSPACE_LAYOUTS).optional(),
        url: z.string().optional().describe("A page of this site, for view preview"),
        device: z.enum(["desktop", "tablet", "mobile"]).optional(),
        reload: z.boolean().optional().describe("Reload the preview (and the person's view of the site) now: do this after you change the site, BEFORE you say it is done, so they see the result and not the old page."),
        compare: z.object({
          title: z.string().optional(),
          beforeLabel: z.string().optional(),
          afterLabel: z.string().optional(),
          beforeReportId: z.string().optional(),
          afterReportId: z.string().optional(),
          beforeScreenshotId: z.string().optional(),
          afterScreenshotId: z.string().optional(),
        }).optional(),
      }),
      execute: async (a): Promise<WorkspaceShow | { ok: false; error: string }> => {
        if (!a.view && !a.layout && !a.url && !a.compare && !a.reload) return { ok: false, error: "Say what to show: a view, a layout, a url, reload or a comparison." };
        if (a.url && !sameHost(o.siteUrl, a.url)) return { ok: false, error: "Only pages of this site can be opened in the preview." };
        let compare: WorkspaceCompare | undefined;
        if (a.compare || a.view === "compare") {
          const c = a.compare ?? {};
          compare = { title: c.title?.trim() || "Before and after", beforeLabel: c.beforeLabel?.trim() || "Before", afterLabel: c.afterLabel?.trim() || "After" };
          if (c.beforeScreenshotId || c.afterScreenshotId) {
            if (!c.beforeScreenshotId || !c.afterScreenshotId) return { ok: false, error: "A picture comparison needs both beforeScreenshotId and afterScreenshotId." };
            if (!SHOT.test(c.beforeScreenshotId) || !SHOT.test(c.afterScreenshotId)) return { ok: false, error: "Screenshot ids look like shot_... (from screenshot_page)." };
            compare.beforeScreenshotId = c.beforeScreenshotId;
            compare.afterScreenshotId = c.afterScreenshotId;
          }
          if (c.beforeReportId || c.afterReportId) {
            if (!c.beforeReportId || !c.afterReportId) return { ok: false, error: "A speed comparison needs both beforeReportId and afterReportId." };
            if (!o.speed) return { ok: false, error: "PageSpeed is not available on this site." };
            const [before, after] = await Promise.all([o.speed.wait(c.beforeReportId), o.speed.wait(c.afterReportId)]);
            if (!before || before.status !== "done") return { ok: false, error: `The report ${c.beforeReportId} was not found or did not finish.` };
            if (!after || after.status !== "done") return { ok: false, error: `The report ${c.afterReportId} was not found or did not finish.` };
            compare.speed = compareRuns(before, after);
          }
          if (!compare.speed && !compare.beforeScreenshotId) return { ok: false, error: "A comparison needs two report ids or two screenshot ids." };
        }
        const view = a.view ?? (compare ? "compare" : a.url ? "preview" : undefined);
        return {
          ok: true, view: view ?? (a.reload ? "preview" : undefined), layout: a.layout, url: a.url, device: a.device, compare, ...(a.reload ? { reload: true } : {}),
          note: "On the person's screen now. Refer to it in one line (\"the comparison is open beside the chat\"); do not repeat its numbers in full.",
        };
      },
    }),
  };
}

/** The workspace, for the system prompt. */
export const WORKSPACE_TEXT = `THE PERSON'S SCREEN (the Livecrafts workspace)
- The person sees this chat beside a pane with the tabs Health (speed scores, outdated plugins, ranked suggestions), Preview (the site), Changes (this chat's changes) and Browser (your live browser). show_in_workspace opens a tab, switches the layout (chat, split, browser, focus), opens a page in the preview, or shows a before / after comparison.
- Speed work: pagespeed_report first (keep its reportId), fix, pagespeed_report again, then show_in_workspace view compare with both report ids, and say in one line what changed.
- Design work: screenshot_page before and after, then show_in_workspace view compare with both screenshot ids.
- After you change the site, show_in_workspace reload true (the person's preview then shows the new page) BEFORE you say it is done.
- A request that starts from the Health tab ("Fix with Livecrafts") names the finding; fix exactly that.
`;

/**
 * What the Health tab shows, in a few lines for THIS SITE: the newest speed report and the plugins that wait for an
 * update. The assistant reads it with every request, so "fix the speed" or "what needs updating?" starts informed.
 * Plugins are asked for with a short limit: a slow WordPress.org check must not hold the request up.
 */
export async function healthLines(siteId: string, speed: SpeedRuns | null, plugins: (() => Promise<import("./bridge.js").PluginList>) | null): Promise<string[]> {
  const out: string[] = [];
  const run = speed?.history(siteId, undefined, 5).find((r) => r.status === "done");
  if (run) {
    for (const rep of run.reports) {
      const s = rep.scores;
      const top = rep.fixes.slice(0, 3).map((f) => `${f.title}${f.assistant ? " (you can fix)" : ""}`).join("; ");
      out.push(`- Speed, ${rep.device} (${run.url}, report ${run.id}, ${run.finishedAt ?? run.startedAt}): performance ${s.performance ?? "-"}, accessibility ${s.accessibility ?? "-"}, best practices ${s.bestPractices ?? "-"}, SEO ${s.seo ?? "-"}.${top ? ` Top fixes: ${top}.` : ""}`);
    }
  } else out.push("- Speed: no PageSpeed report yet (pagespeed_report runs one).");
  if (!plugins) return out; // an HTML website has none
  const list = await Promise.race([plugins().catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 3000))]);
  if (list) {
    const old = list.plugins.filter((p) => p.update && !p.self);
    out.push(old.length
      ? `- Plugins: ${old.length} of ${list.plugins.length} have an update: ${old.slice(0, 8).map((p) => `${p.name} ${p.version} -> ${p.update!.version}${p.update!.compatible ? "" : " (not marked compatible)"}`).join("; ")}.`
      : `- Plugins: all ${list.plugins.length} are up to date.`);
    out.push(`- WordPress ${list.wp}, PHP ${list.php}.`);
  }
  return out;
}
