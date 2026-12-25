/**
 * An Automation routine run for one site, as a fixed list of steps run by code - like a CI pipeline.
 *
 * Before this, a routine was one long AI conversation: the model chose what to do next, "done" only meant it stopped
 * talking, and a browser hiccup took the whole run down. Now code runs the steps in order, each one passes, fails or
 * is skipped by its own result, and the AI is called only where judgement is needed (fixing the findings of the
 * health check, and tasks that are AI work by nature such as a blog draft).
 *
 *   1. Nobody is editing the site      a chat busy on the site -> the routine skips it (no clash)
 *   2. The site loads                  plain HTTP; a 5xx or a PHP fatal error stops the run before anything changes
 *   2b. Update Livecrafts              our own plugin first, so every later step has its newest tools (1.5.1+ does it
 *                                      itself, with the same backup and rollback; older ones are asked for once)
 *   3. Update plugins                  the plugin's own update (backup, check, automatic rollback); minor / patch only
 *   4. Health check                    PageSpeed (Google's servers: no browser of ours), phone + desktop
 *   5. Fix important findings (AI)     only high / medium impact, only when not healthy (both 90+, nothing high)
 *   6. Recheck and compare             slower than before -> the AI's changes are undone and a person is asked to look
 *   7. Check links and images          plain HTTP
 *   8. AI tasks                        e.g. a blog draft
 *   9. Look at the home page           the only browser step; no browser -> skipped with a warning, never a failure
 *  10. Write the report
 *
 * Progress is shown the way any run shows it: the step list (plan events) and a log of actions (tool_start /
 * tool_end), so the run page, the live panel and the board read it unchanged. Pure orchestration: everything that
 * touches the site comes in through `deps`, so tests run it against fakes.
 */
import { healthFindings, HEALTHY_SCORE, type Finding, type HfRun } from "./shared/healthFindings.js";
import type { DeployItem, RunOutcome, SpeedPair } from "./types.js";

/**
 * "standard": the routine changes nothing and calls no AI. It checks the site and prepares the plugin updates that are
 * safe to apply; a person presses Deploy, which runs `runDeploy` with them.
 */
export type PipelineAutonomy = "auto-safe" | "report" | "standard";
export interface PipelineSpec {
  /** Routine kinds: health-fix / speed (health steps), plugin-updates, broken-links. */
  kinds: string[];
  autonomy: PipelineAutonomy;
  /** Tasks that are AI work by nature (a blog draft, a security review): label + what to do. */
  aiTasks?: { label: string; brief: string }[];
  /** Set on a deploy run: the prepared updates to apply, and the speed the routine measured before. */
  deploy?: { updates: DeployItem[]; before?: SpeedPair };
}

export interface OutdatedPlugin { plugin: string; name: string; from: string; to: string; compatible: boolean; active?: boolean; dbHeavy?: boolean }
export interface SpeedRunLike extends HfRun { status?: string; error?: string; reports: Array<HfRun["reports"][number] & { scores: { performance?: number | null; accessibility: number | null } }> }
export interface AgentChange { id: string; title: string; status?: string }
export interface AgentResult { ok: boolean; summary?: string; error?: string; changes: AgentChange[] }

export interface PipelineDeps {
  siteUrl: string;
  signal: AbortSignal;
  emit(type: "plan" | "tool_start" | "tool_end" | "text" | "bg_log", data: Record<string, unknown>): void;
  /** Titles of chats busy on this site right now (not this run). */
  busyChats(): string[];
  fetch: typeof fetch;
  plugins(): Promise<{ canModify: boolean; blocked?: string; outdated: OutdatedPlugin[] }>;
  updatePlugin(plugin: string): Promise<{ ok: boolean; from?: string; to?: string; rolledBack?: boolean; error?: string }>;
  /** The Livecrafts plugin on the site: its version, and the newer one its update feed offers (none when up to date). */
  livecrafts?(): Promise<{ plugin: string; version: string; latest?: string }>;
  /** A finished PageSpeed run of the home page (phone + desktop); throws when it could not run. */
  speedCheck(): Promise<SpeedRunLike>;
  /** The same run read again (the AI marks findings in it). */
  reload(runId: string): SpeedRunLike | undefined;
  /** The AI, as a session of its own on the same site and safety rules; resolves when it ends. */
  agent(task: { title: string; prompt: string }): Promise<AgentResult>;
  revert(changes: AgentChange[]): Promise<{ reverted: number; failed: string[] }>;
  /** Opens (or reuses) the browser; throws when there is none. Checked early, so later steps know before they need it. */
  browser?(): Promise<unknown>;
  /** The browser looks at the home page; throws when there is no browser. */
  look(): Promise<string>;
}

export interface PipelineResult { status: "completed" | "failed" | "skipped"; report: string; error?: string; reason?: string; outcome?: RunOutcome }

type ItemStatus = "pending" | "in_progress" | "completed" | "cancelled";
interface Step { id: string; label: string; status: ItemStatus }

/** Points a score may drop between two PageSpeed runs of the same page before it counts as slower (their noise). */
export const SLOWER_BY = 5;

/** "1.2.3" -> "major" | "minor" | "patch" change to "1.3.0". Unknown formats count as major (asks a person). */
export function bumpOf(from: string, to: string): "major" | "minor" | "patch" {
  const p = (v: string) => v.split(/[.-]/).map((x) => parseInt(x, 10));
  const a = p(from), b = p(to);
  if (!Number.isFinite(a[0]) || !Number.isFinite(b[0]) || a[0] !== b[0]) return "major";
  if ((a[1] || 0) !== (b[1] || 0)) return "minor";
  return "patch";
}

/** Which outdated plugins Auto-safe updates by itself, and why the rest wait for a person. */
export function planPluginUpdates(list: OutdatedPlugin[]) {
  const go: OutdatedPlugin[] = [], wait: Array<OutdatedPlugin & { why: string }> = [];
  for (const p of list) {
    const bump = bumpOf(p.from, p.to);
    if (!p.compatible) wait.push({ ...p, why: "not marked compatible with this WordPress / PHP" });
    else if (bump === "major") wait.push({ ...p, why: `major update (${p.from} → ${p.to})` });
    else if (p.dbHeavy && bump !== "patch") wait.push({ ...p, why: "changes the database; a rollback restores files only" });
    else go.push(p);
  }
  // smallest first: a patch is least likely to break anything
  go.sort((a, b) => (bumpOf(a.from, a.to) === "patch" ? 0 : 1) - (bumpOf(b.from, b.to) === "patch" ? 0 : 1));
  return { go, wait };
}

const perf = (run: SpeedRunLike | undefined, device: string) => run?.reports.find((r) => r.device === device)?.scores.performance ?? null;
const FATAL = /There has been a critical error on this website|Fatal error:|Parse error:|Error establishing a database connection/i;
/** Livecrafts 1.5.1 and newer can be updated from here (it updates itself with the usual backup and rollback). */
export const selfUpdates = (v: string) => { const [a, b, c] = v.split(".").map((x) => parseInt(x, 10) || 0); return a > 1 || (a === 1 && (b > 5 || (b === 5 && c >= 1))); };
const firstLine = (s: unknown) => String((s as Error)?.message ?? s ?? "").split("\n")[0].slice(0, 300);

export async function runPipeline(spec: PipelineSpec, d: PipelineDeps): Promise<PipelineResult> {
  const has = (...k: string[]) => spec.kinds.some((x) => k.includes(x));
  const doHealth = has("health-fix", "speed"), doPlugins = has("plugin-updates"), doLinks = has("broken-links");
  const report = spec.autonomy === "report";
  /** No AI, no change: check and prepare (see PipelineAutonomy). */
  const standard = spec.autonomy === "standard";

  const steps: Step[] = [
    { id: "busy", label: "Check nobody is editing the site", status: "pending" },
    { id: "loads", label: "Check the site loads", status: "pending" },
    ...(d.browser ? [{ id: "browser", label: "Check the browser", status: "pending" as ItemStatus }] : []),
    ...(d.livecrafts ? [{ id: "livecrafts", label: standard ? "Check Livecrafts" : "Update Livecrafts", status: "pending" as ItemStatus }] : []),
    ...(doPlugins ? [{ id: "plugins", label: standard ? "Check plugin updates" : "Update plugins", status: "pending" as ItemStatus }] : []),
    ...(doHealth ? [
      { id: "health", label: standard ? "Measure the speed" : "Run the health check", status: "pending" as ItemStatus },
      ...(standard ? [] : [
        { id: "fix", label: "Fix important findings (AI)", status: "pending" as ItemStatus },
        { id: "recheck", label: "Recheck and compare", status: "pending" as ItemStatus },
      ]),
    ] : []),
    ...(doLinks ? [{ id: "links", label: "Check links and images", status: "pending" as ItemStatus }] : []),
    ...(standard ? [] : spec.aiTasks ?? []).map((t, i) => ({ id: `ai${i}`, label: `${t.label} (AI)`.slice(0, 60), status: "pending" as ItemStatus })),
    { id: "look", label: "Look at the home page", status: "pending" },
    { id: "report", label: "Write the report", status: "pending" },
  ];
  const showPlan = () => d.emit("plan", { intro: "Routine steps", items: steps.map((s) => ({ content: s.label, status: s.status })) });
  const set = (id: string, status: ItemStatus) => { const s = steps.find((x) => x.id === id); if (s) { s.status = status; showPlan(); } };
  const begin = (id: string) => { stopIfAsked(); set(id, "in_progress"); };
  const stopIfAsked = () => { if (d.signal.aborted) throw d.signal.reason instanceof Error ? d.signal.reason : new Error("Stopped."); };
  /** One action in the run's log: a line that spins while it runs and ends green or red with a summary. */
  const act = async <T,>(tool: string, input: Record<string, unknown>, fn: () => Promise<T>, summary: (r: T) => string, okOf: (r: T) => boolean = () => true): Promise<T> => {
    d.emit("tool_start", { tool, input });
    try {
      const r = await fn();
      const ok = okOf(r);
      d.emit("tool_end", { tool, ok, ...(ok ? { ui: { summary: summary(r) } } : { error: summary(r) }) });
      return r;
    } catch (e) {
      d.emit("tool_end", { tool, ok: false, error: firstLine(e) });
      throw e;
    }
  };
  const note = (text: string) => d.emit("text", { text });

  // what the report says
  const lines: string[] = [];
  const needsApproval: string[] = [];
  const problems: string[] = [];   // the run failed at something: a person should look (red, raised)
  const warnings: string[] = [];   // worth knowing, not a failure (an old plugin, a check that could not run)
  let pluginUpdates = 0;
  /** Standard: the updates prepared for Deploy, those never deployed from here, and the speed measured. */
  const ready: DeployItem[] = [];
  const held: Array<DeployItem & { why: string }> = [];
  let speed: SpeedPair | undefined;
  showPlan();

  // 1. nobody is editing the site
  begin("busy");
  const busy = d.busyChats();
  if (busy.length) {
    const reason = `Skipped: a chat is changing this site right now ("${busy[0]}"). The routine leaves it alone so the two do not clash; it runs again next time, or press Retry.`;
    for (const s of steps) if (s.status !== "completed") s.status = "cancelled";
    showPlan();
    note(reason);
    return { status: "skipped", report: reason, reason };
  }
  set("busy", "completed");

  // 2. the site loads
  begin("loads");
  try {
    const page = await act("check_site_loads", { url: d.siteUrl }, async () => {
      const res = await d.fetch(d.siteUrl, { redirect: "follow", signal: AbortSignal.any([d.signal, AbortSignal.timeout(25_000)]), headers: { "User-Agent": "Livecrafts routine check" } });
      const body = await res.text().catch(() => "");
      return { status: res.status, fatal: FATAL.test(body) };
    }, (r) => r.fatal ? `HTTP ${r.status}, but the page shows a PHP error` : `HTTP ${r.status}`, (r) => r.status < 500 && !r.fatal);
    if (page.status >= 500 || page.fatal) {
      const why = page.fatal ? "the home page shows a PHP error" : `the home page answers HTTP ${page.status}`;
      throw new Error(`P1 CRITICAL: the site is down (${why}). Nothing was changed.`);
    }
    if (page.status >= 400) lines.push(`- **Site:** answered HTTP ${page.status} to the check (bot protection?); carried on.`);
    else lines.push("- **Site:** loads (HTTP " + page.status + ").");
  } catch (e) {
    const msg = firstLine(e);
    const error = /^P1/.test(msg) ? msg : `P1 CRITICAL: the site did not answer (${msg}). Nothing was changed.`;
    return finish("failed", error);
  }
  set("loads", "completed");

  // 2a. the browser, now rather than at the end: without one the run goes on, and no step tries it
  let browserOk = true;
  let noBrowser = "";
  if (d.browser) {
    begin("browser");
    d.emit("tool_start", { tool: "check_browser", input: {} });
    try {
      await Promise.race([d.browser(), new Promise((_, no) => setTimeout(() => no(new Error("the browser did not answer within 45 s")), 45_000).unref?.())]);
      d.emit("tool_end", { tool: "check_browser", ok: true, ui: { summary: "available" } });
    } catch (e) {
      stopIfAsked();
      browserOk = false;
      noBrowser = firstLine(e);
      // not a failure of this run: a note, not a red line
      d.emit("tool_end", { tool: "check_browser", ok: true, ui: { summary: "not available: the home page look is skipped, everything else runs without it" } });
      warnings.push(`No browser for this run, so the home page look was skipped (${noBrowser}).`);
    }
    set("browser", "completed");
  }

  // 2b. Livecrafts itself, before anything uses it
  let brokeOnce = false; // an update broke the site and was rolled back: no more updates in this run
  if (d.livecrafts) {
    begin("livecrafts");
    try {
      const lc = await act("check_livecrafts", {}, () => d.livecrafts!(), (r) => r.latest ? `${r.version}, ${r.latest} is out` : `${r.version}, up to date`);
      if (!lc.latest) lines.push(`- **Livecrafts:** ${lc.version}, up to date.`);
      else if (!selfUpdates(lc.version)) {
        // before 1.5.1 the plugin cannot replace itself from here: one update by hand, then the routine keeps it current
        lines.push(`- **Livecrafts:** ${lc.version}; ${lc.latest} is out.`);
        needsApproval.push(`Update Livecrafts ${lc.version} → ${lc.latest} once in wp-admin → Plugins ("Update now"). From 1.5.1 on, the routine updates it by itself.`);
        warnings.push(`Livecrafts ${lc.version} is older than ${lc.latest} and cannot update itself from here; some fix tools need the newer version. Update it once in wp-admin → Plugins.`);
      } else if (standard) {
        ready.push({ plugin: lc.plugin, name: "Livecrafts", from: lc.version, to: lc.latest, self: true });
        lines.push(`- **Livecrafts:** ${lc.version}; ${lc.latest} is ready to deploy.`);
      } else if (report) {
        lines.push(`- **Livecrafts:** ${lc.version}; ${lc.latest} is out (report only, not updated).`);
        needsApproval.push(`Update Livecrafts ${lc.version} → ${lc.latest}`);
      } else {
        const r = await act("update_plugin", { plugin: "Livecrafts" }, () => d.updatePlugin(lc.plugin),
          (x) => x.ok && !x.rolledBack ? `${lc.version} → ${x.to ?? lc.latest}` : x.rolledBack ? `rolled back to ${lc.version}: ${x.error ?? "the site broke after the update"}` : (x.error ?? "failed"),
          (x) => x.ok && !x.rolledBack);
        if (r.ok && !r.rolledBack) lines.push(`- **Livecrafts:** updated ${lc.version} → ${r.to ?? lc.latest}.`);
        else if (r.rolledBack) { brokeOnce = true; problems.push(`Livecrafts ${lc.latest} broke the site and was rolled back to ${lc.version}.`); lines.push(`- **Livecrafts:** ${lc.latest} was rolled back.`); }
        else { warnings.push(`Livecrafts was not updated: ${r.error ?? "unknown error"}`); lines.push(`- **Livecrafts:** ${lc.version}, not updated.`); }
      }
    } catch (e) {
      stopIfAsked();
      warnings.push(`The Livecrafts version could not be read: ${firstLine(e)}`);
    }
    set("livecrafts", "completed");
  }

  // 3. plugins
  if (doPlugins) {
    begin("plugins");
    try {
      const pl = await act("list_plugins", {}, () => d.plugins(), (r) => r.outdated.length ? `${r.outdated.length} with an update` : "all up to date");
      if (!pl.outdated.length) lines.push("- **Plugins:** all up to date.");
      else if (!pl.canModify) {
        lines.push(`- **Plugins:** ${pl.outdated.length} have an update, but this site does not allow updates from Livecrafts${pl.blocked ? ` (${pl.blocked})` : ""}.`);
        for (const p of pl.outdated) needsApproval.push(`Update ${p.name} ${p.from} → ${p.to}`);
      } else if (standard) {
        const { go, wait } = planPluginUpdates(pl.outdated);
        for (const p of go) ready.push({ plugin: p.plugin, name: p.name, from: p.from, to: p.to });
        for (const p of wait) { held.push({ plugin: p.plugin, name: p.name, from: p.from, to: p.to, why: p.why }); needsApproval.push(`Update ${p.name} ${p.from} → ${p.to} (${p.why}): never deployed from here`); }
        lines.push(`- **Plugins:** ${go.length ? `${go.length} update${go.length === 1 ? "" : "s"} ready to deploy` : "nothing safe to deploy"}${wait.length ? `; ${wait.length} held back (major or not compatible)` : ""}.`);
      } else if (report) {
        lines.push(`- **Plugins:** ${pl.outdated.length} have an update (report only, nothing updated).`);
        for (const p of pl.outdated) needsApproval.push(`Update ${p.name} ${p.from} → ${p.to}`);
      } else {
        const { go, wait } = planPluginUpdates(pl.outdated);
        const done: string[] = [];
        for (const p of go) {
          stopIfAsked();
          if (brokeOnce) { wait.push({ ...p, why: "an update broke the site earlier in this run" }); continue; }
          const tryOnce = () => d.updatePlugin(p.plugin);
          const r = await act("update_plugin", { plugin: p.name }, async () => {
            const first = await tryOnce();
            // the host cut the request off before anything changed: often fine on a second try
            return !first.ok && !first.rolledBack && /before it changed anything/i.test(first.error ?? "") ? tryOnce() : first;
          },
            (x) => x.ok && !x.rolledBack ? `${p.from} → ${x.to ?? p.to}` : x.rolledBack ? `rolled back to ${p.from}: ${x.error ?? "the site broke after the update"}` : (x.error ?? "failed"),
            (x) => x.ok && !x.rolledBack);
          if (r.ok && !r.rolledBack) { done.push(`${p.name} ${p.from} → ${r.to ?? p.to}`); pluginUpdates++; continue; }
          if (r.rolledBack) {
            problems.push(`${p.name} ${p.to} broke the site and was rolled back to ${p.from}.`);
            break; // the site broke once: no more updates in this run, a person looks first (like the Health tab)
          }
          // not updated, nothing broken (a host time limit, a download that failed): the next plugin can still go
          warnings.push(`${p.name} was not updated: ${r.error ?? "unknown error"}`);
        }
        lines.push(`- **Plugins:** ${done.length ? `updated ${done.join(", ")}` : "none updated"}${wait.length ? `; ${wait.length} wait for you` : ""}.`);
        for (const p of wait) needsApproval.push(`Update ${p.name} ${p.from} → ${p.to} (${p.why})`);
      }
      set("plugins", "completed");
    } catch (e) {
      stopIfAsked();
      warnings.push(`Plugins could not be read, so none were updated: ${firstLine(e)}`);
      lines.push("- **Plugins:** could not be read.");
      set("plugins", "completed");
    }
  }

  // 4-6. health check, fixes, recheck
  if (doHealth) {
    let before: SpeedRunLike | null = null;
    begin("health");
    note("Measuring the site on phone and desktop. Nothing is changed until the result is back (a minute or two).");
    try {
      before = await act("health_check", { url: d.siteUrl }, () => d.speedCheck(), (r) => `phone ${perf(r, "mobile") ?? "?"}, desktop ${perf(r, "desktop") ?? "?"}`);
    } catch (e) {
      stopIfAsked();
      // standard runs report it (the rest of the checks still count); fixing runs need it, so it is a problem there
      (standard ? warnings : problems).push(`The ${standard ? "speed test" : "health check"} did not run: ${firstLine(e)}`);
    }
    set("health", "completed");

    const found: Finding[] = before ? healthFindings(before, null) : [];
    const phone = perf(before ?? undefined, "mobile"), desktop = perf(before ?? undefined, "desktop");
    const healthy = !!before && (phone ?? 0) >= HEALTHY_SCORE && (desktop ?? 0) >= HEALTHY_SCORE && !found.some((f) => f.impact === "high");
    // Accessibility fixes change content (labels, forms, colours): never in an automatic speed run, a person decides.
    const targets = found.filter((f) => (f.impact === "high" || f.impact === "medium") && f.key !== "a11y");
    for (const f of found.filter((x) => x.key === "a11y" && x.impact !== "low")) needsApproval.push(`${f.title} (accessibility fixes change content: yours to decide)`);
    if (before) speed = { phone, desktop };
    if (before && standard) lines.push(`- **Speed:** phone ${phone ?? "?"}, desktop ${desktop ?? "?"}${healthy ? " — healthy" : `; ${targets.length} important finding${targets.length === 1 ? "" : "s"} (Ask DORA to fix them)`}.`);
    else if (before) lines.push(`- **Speed:** phone ${phone ?? "?"}, desktop ${desktop ?? "?"}${healthy ? " — healthy, so nothing to fix" : `; ${targets.length} important finding${targets.length === 1 ? "" : "s"}`}.`);
    if (!before) { /* the problem is already listed */ }
    else if (standard && !healthy) warnings.push(`Speed: phone ${phone ?? "?"}, desktop ${desktop ?? "?"}, ${targets.length} important finding${targets.length === 1 ? "" : "s"}.`);
    if (!standard) {

    // 5. fixes
    let changes: AgentChange[] = [];
    let aiRan = false;
    const skip = (id: string, why: string) => { stopIfAsked(); note(`${steps.find((s) => s.id === id)?.label}: skipped. ${why}`); set(id, "cancelled"); };
    if (!before) skip("fix", "There is no health check to work from.");
    else if (healthy) skip("fix", `Healthy: phone ${phone}, desktop ${desktop} (${HEALTHY_SCORE}+) and nothing of high impact.`);
    else if (!targets.length) skip("fix", "No high or medium impact findings.");
    else if (report) {
      skip("fix", "Report only: nothing is changed.");
      for (const f of targets) needsApproval.push(`Fix: ${f.title}`);
    } else {
      begin("fix");
      const list = targets.map((f) => `- [${f.impact}] ${f.key}: ${f.title}. ${f.detail}`).join("\n");
      const r = await act("ai_fix", { findings: targets.length }, () => d.agent({
        title: "Fix findings",
        prompt: [
          `Fix these health check findings on ${d.siteUrl}, in this order (most valuable first):`,
          list,
          "",
          "Rules for this run:",
          "- The health check already ran (its report is the latest on the Health tab). Do NOT run health_cycle or a speed test: the routine rechecks by itself afterwards.",
          "- One finding at a time: mark_finding 'progress', make the fix with safe changes only, then mark_finding 'fixed'. A finding you cannot fix safely: mark_finding 'skipped' and say why.",
          "- Speed changes only: images (optimize_image, sizes, lazy loading), how scripts and styles load, caching. Never change forms, text, menus, page content or unrelated settings.",
          "- A change that is refused is not allowed in this run: do not try it another way. Mark that finding 'skipped' and say what would fix it.",
          browserOk ? "- Do not use the browser unless a fix cannot be checked any other way."
            : "- There is NO browser in this run: do not call read_page, screenshot_page or inspect_element. Check pages with fetch_url.",
          "- End with one line per finding: fixed / skipped / failed, and why.",
        ].join("\n"),
      }), (x) => x.ok ? `${x.changes.length} change${x.changes.length === 1 ? "" : "s"}` : (x.error ?? "the AI did not finish"), (x) => x.ok);
      changes = r.changes;
      aiRan = true;
      const marked = before && d.reload(before.id);
      const after = marked ? targets.map((f) => ({ f, mark: (f.markKeys ?? []).map((k) => marked.fixState?.[k]?.status).find(Boolean) })) : [];
      const fixed = after.filter((x) => x.mark === "fixed" || x.mark === "done");
      lines.push(`- **Fixes (AI):** ${fixed.length} of ${targets.length} marked fixed${changes.length ? `, ${changes.length} change${changes.length === 1 ? "" : "s"} made` : ""}.`);
      for (const x of after.filter((y) => y.mark !== "fixed" && y.mark !== "done")) needsApproval.push(`Fix: ${x.f.title}`);
      if (!r.ok) problems.push(`The AI fix step did not finish: ${r.error ?? "no reason given"}.`);
      if (r.summary) note(r.summary.slice(0, 1500));
      set("fix", "completed");
    }

    // 6. recheck
    if (!before) skip("recheck", "There is no health check to compare with.");
    else if (!changes.length && !pluginUpdates && !aiRan) skip("recheck", "Nothing changed, so there is nothing to compare.");
    else {
      begin("recheck");
      try {
        const summary = (r: SpeedRunLike) => `phone ${phone} → ${perf(r, "mobile") ?? "?"}, desktop ${desktop} → ${perf(r, "desktop") ?? "?"}`;
        const isSlower = (p2: number | null, d2: number | null) => (phone !== null && p2 !== null && phone - p2 >= SLOWER_BY) || (desktop !== null && d2 !== null && desktop - d2 >= SLOWER_BY);
        const first = await act("health_recheck", { url: d.siteUrl }, () => d.speedCheck(), summary);
        let p2 = perf(first, "mobile"), d2 = perf(first, "desktop");
        // PageSpeed scores of the same page move 5-20 points between runs: a drop counts only when it shows twice
        if (isSlower(p2, d2)) {
          note("Slower on the first recheck. Measuring once more before deciding: scores move between runs.");
          const again = await act("health_recheck", { url: d.siteUrl, again: true }, () => d.speedCheck(), summary);
          p2 = Math.max(p2 ?? 0, perf(again, "mobile") ?? 0); d2 = Math.max(d2 ?? 0, perf(again, "desktop") ?? 0);
        }
        const slower = isSlower(p2, d2);
        lines.push(`- **Recheck:** phone ${phone} → ${p2 ?? "?"}, desktop ${desktop} → ${d2 ?? "?"}${slower ? " — slower on both rechecks" : ""}.`);
        if (slower) {
          // a draft is not on the live site, so it cannot have made the live site slower: only live changes are undone
          const live = changes.filter((c) => c.status !== "draft");
          if (live.length) {
            const undone = await act("undo_fixes", { changes: live.length }, () => d.revert(live), (x) => `${x.reverted} undone${x.failed.length ? `, ${x.failed.length} could not be` : ""}`, (x) => !x.failed.length);
            problems.push(`P2: the site is slower after this run (phone ${phone} → ${p2}, desktop ${desktop} → ${d2}). The AI's ${undone.reverted} live change${undone.reverted === 1 ? " was" : "s were"} undone${undone.failed.length ? `; ${undone.failed.length} could not be: ${undone.failed.join("; ")}` : ""}. Please have a look.`);
          } else if (pluginUpdates) problems.push(`P2: the site is slower after the plugin updates (phone ${phone} → ${p2}, desktop ${desktop} → ${d2}). Please have a look; the Health tab can roll a plugin back.`);
          else warnings.push(`Measured slower (phone ${phone} → ${p2}, desktop ${desktop} → ${d2}), but nothing this run changed is live yet (drafts only), so the run did not cause it. Worth a look if it stays low.`);
        }
      } catch (e) {
        stopIfAsked();
        problems.push(`The recheck did not run: ${firstLine(e)}`);
      }
      set("recheck", "completed");
    }
    if (changes.some((c) => c.status === "draft")) lines.push(`- **Drafts:** ${changes.filter((c) => c.status === "draft").length} change${changes.length === 1 ? " is" : "s are"} saved as a draft: visitors do not see ${changes.length === 1 ? "it" : "them"} until you review and deploy (the site's Changes).`);
    }
  }

  // 7. links and images
  if (doLinks) {
    begin("links");
    try {
      const r = await act("check_links", { url: d.siteUrl }, () => checkLinks(d.siteUrl, d.fetch, d.signal), (x) => `${x.checked} checked, ${x.broken.length} broken`, (x) => !x.broken.length);
      lines.push(`- **Links:** ${r.checked} checked on ${r.pages} page${r.pages === 1 ? "" : "s"}, ${r.broken.length ? `${r.broken.length} broken` : "none broken"}.`);
      for (const b of r.broken.slice(0, 15)) lines.push(`  - ${b.status ? `HTTP ${b.status}` : "no answer"}: ${b.url} (on ${b.on})`);
    } catch (e) {
      stopIfAsked();
      warnings.push(`The link check did not run: ${firstLine(e)}`);
    }
    set("links", "completed");
  }

  // 8. AI tasks (never in a standard run)
  for (const [i, t] of (standard ? [] : spec.aiTasks ?? []).entries()) {
    const id = `ai${i}`;
    begin(id);
    const r = await act("ai_task", { task: t.label }, () => d.agent({ title: t.label, prompt: t.brief }), (x) => x.ok ? "done" : (x.error ?? "did not finish"), (x) => x.ok);
    lines.push(`- **${t.label}:** ${r.ok ? "done" : "did not finish"}${r.changes.length ? ` (${r.changes.length} change${r.changes.length === 1 ? "" : "s"})` : ""}.`);
    if (r.summary) note(r.summary.slice(0, 1500));
    if (!r.ok) problems.push(`${t.label} did not finish: ${r.error ?? "no reason given"}.`);
    set(id, "completed");
  }

  // 9. the browser looks (never a failure)
  if (!browserOk) {
    stopIfAsked();
    note("Look at the home page: skipped. There is no browser (found when the run started).");
    lines.push("- **Look:** skipped, no browser in this run.");
    set("look", "cancelled");
  } else try {
    begin("look");
    const seen = await act("look_at_home_page", { url: d.siteUrl }, () => Promise.race([d.look(), new Promise<string>((_, no) => setTimeout(() => no(new Error("the browser did not answer within 60 s")), 60_000).unref?.())]), (x) => x);
    lines.push(`- **Look:** ${seen}.`);
    set("look", "completed");
  } catch (e) {
    stopIfAsked();
    lines.push(`- **Look:** skipped, the browser is not available (${firstLine(e)}). Nothing else depended on it.`);
    set("look", "cancelled");
  }

  return finish(problems.length ? "failed" : "completed");

  function finish(status: "completed" | "failed", error?: string): PipelineResult {
    begin("report");
    const head = status !== "completed" ? "**Routine finished with something for you to look at.**"
      : standard && ready.length ? `**Checks passed. ${ready.length} update${ready.length === 1 ? " is" : "s are"} ready to deploy.**`
      : "**Routine finished.**";
    const out = [
      head, "",
      ...lines,
      ...(problems.length || warnings.length ? ["", "**Needs attention**", ...problems.map((p) => `- ${p}`), ...warnings.map((w) => `- ${w}`)] : []),
      ...(standard && ready.length ? ["", "**Ready to deploy**", ...ready.map((p) => `- ${p.name} ${p.from} → ${p.to}`)] : []),
      ...(needsApproval.length ? ["", standard ? "**Held back**" : "**Needs approval** (not done automatically)", ...needsApproval.slice(0, 20).map((p) => `- ${p}`)] : []),
      ...(error ? ["", error] : []),
    ].join("\n");
    set("report", "completed");
    for (const s of steps) if (s.status === "pending") s.status = "cancelled";
    showPlan();
    const outcome: RunOutcome = {
      ...(ready.length ? { ready } : {}), ...(held.length ? { held } : {}), ...(speed ? { speed } : {}),
      ...(warnings.length ? { warnings: [...warnings] } : {}),
    };
    return { status, report: out, outcome, ...(status === "failed" ? { error: error ?? problems.join(" ") } : {}) };
  }
}

/* ------------------------------------------------------------------ deploy */

/** Points the phone or desktop score may fall after a deploy before the run warns (PageSpeed moves 5-20 between runs). */
export const DEPLOY_SLOWER_BY = 10;

/**
 * A deploy run: a person pressed Deploy on what a standard routine prepared. Code only, never AI: the updates go on
 * one at a time through the plugin's own safe update (backup, check, automatic rollback), the site is checked again,
 * and the speed is measured again when the routine measured it. An update that broke the site is rolled back and no
 * further update goes on; undoing it never asks, it only puts back what was there.
 */
export async function runDeploy(spec: PipelineSpec, d: PipelineDeps): Promise<PipelineResult> {
  const updates = [...(spec.deploy?.updates ?? [])]
    // Livecrafts first (later updates use it), then the smallest change first
    .sort((a, b) => (a.self ? -1 : b.self ? 1 : 0) || (bumpOf(a.from, a.to) === "patch" ? 0 : 1) - (bumpOf(b.from, b.to) === "patch" ? 0 : 1));
  const before = spec.deploy?.before;
  const measure = !!before && (before.phone !== null || before.desktop !== null);
  const steps: Step[] = [
    { id: "busy", label: "Check nobody is editing the site", status: "pending" },
    { id: "loads", label: "Check the site loads", status: "pending" },
    { id: "updates", label: `Deploy ${updates.length} update${updates.length === 1 ? "" : "s"}`, status: "pending" },
    { id: "after", label: "Check the site after the updates", status: "pending" },
    ...(measure ? [{ id: "speed", label: "Measure the speed again", status: "pending" as ItemStatus }] : []),
    { id: "report", label: "Write the report", status: "pending" },
  ];
  const r = stepRunner(steps, d);
  const lines: string[] = [], problems: string[] = [], warnings: string[] = [];
  const deployed: string[] = [];
  let speed: SpeedPair | undefined;
  r.showPlan();

  r.begin("busy");
  const busy = d.busyChats();
  if (busy.length) {
    const reason = `Skipped: a chat is changing this site right now ("${busy[0]}"). Nothing was deployed; press Deploy again when it is done.`;
    for (const s of steps) if (s.status !== "completed") s.status = "cancelled";
    r.showPlan(); r.note(reason);
    return { status: "skipped", report: reason, reason };
  }
  r.set("busy", "completed");

  r.begin("loads");
  const first = await loads(d, r.act).catch((e) => ({ status: 0, fatal: false, error: firstLine(e) }));
  if (first.status === 0 || first.status >= 500 || first.fatal) {
    return finish("failed", `P1 CRITICAL: the site is down (${"error" in first && first.error ? first.error : first.fatal ? "the home page shows a PHP error" : `HTTP ${first.status}`}). Nothing was deployed.`);
  }
  r.set("loads", "completed");

  r.begin("updates");
  let broke = false;
  for (const p of updates) {
    r.stopIfAsked();
    if (broke) { warnings.push(`${p.name} ${p.from} → ${p.to} was not deployed: an earlier update broke the site.`); continue; }
    const tryOnce = () => d.updatePlugin(p.plugin);
    const x = await r.act("update_plugin", { plugin: p.name }, async () => {
      const one = await tryOnce();
      return !one.ok && !one.rolledBack && /before it changed anything/i.test(one.error ?? "") ? tryOnce() : one;
    }, (y) => y.ok && !y.rolledBack ? `${p.from} → ${y.to ?? p.to}` : y.rolledBack ? `rolled back to ${p.from}: ${y.error ?? "the site broke after the update"}` : (y.error ?? "failed"),
      (y) => y.ok && !y.rolledBack);
    if (x.ok && !x.rolledBack) { deployed.push(`${p.name} ${p.from} → ${x.to ?? p.to}`); continue; }
    if (x.rolledBack) { broke = true; problems.push(`${p.name} ${p.to} broke the site and was rolled back to ${p.from}.`); continue; }
    problems.push(`${p.name} was not deployed: ${x.error ?? "unknown error"}.`);
  }
  lines.push(`- **Deployed:** ${deployed.length ? deployed.join(", ") : "nothing"}.`);
  r.set("updates", "completed");

  r.begin("after");
  const after = await loads(d, r.act).catch((e) => ({ status: 0, fatal: false, error: firstLine(e) }));
  if (after.status === 0 || after.status >= 500 || after.fatal) problems.push(`P1 CRITICAL: the site does not load after the updates (${after.fatal ? "a PHP error" : after.status ? `HTTP ${after.status}` : "no answer"}).`);
  else lines.push(`- **Site:** loads after the updates (HTTP ${after.status}).`);
  r.set("after", "completed");

  if (measure) {
    r.begin("speed");
    try {
      const fell = (p2: number | null, d2: number | null) => (before!.phone !== null && p2 !== null && before!.phone - p2 >= DEPLOY_SLOWER_BY) || (before!.desktop !== null && d2 !== null && before!.desktop - d2 >= DEPLOY_SLOWER_BY);
      const sum = (x: SpeedRunLike) => `phone ${before!.phone ?? "?"} → ${perf(x, "mobile") ?? "?"}, desktop ${before!.desktop ?? "?"} → ${perf(x, "desktop") ?? "?"}`;
      const one = await r.act("health_recheck", { url: d.siteUrl }, () => d.speedCheck(), sum);
      let p2 = perf(one, "mobile"), d2 = perf(one, "desktop");
      if (fell(p2, d2)) {
        r.note("Slower on the first measure. Measuring once more before deciding: scores move between runs.");
        const two = await r.act("health_recheck", { url: d.siteUrl, again: true }, () => d.speedCheck(), sum);
        p2 = Math.max(p2 ?? 0, perf(two, "mobile") ?? 0); d2 = Math.max(d2 ?? 0, perf(two, "desktop") ?? 0);
      }
      speed = { phone: p2, desktop: d2 };
      lines.push(`- **Speed:** phone ${before!.phone ?? "?"} → ${p2 ?? "?"}, desktop ${before!.desktop ?? "?"} → ${d2 ?? "?"}.`);
      if (fell(p2, d2)) warnings.push(`Speed fell after the deploy (phone ${before!.phone ?? "?"} → ${p2 ?? "?"}, desktop ${before!.desktop ?? "?"} → ${d2 ?? "?"}). Ask DORA to look at it.`);
    } catch (e) {
      r.stopIfAsked();
      warnings.push(`The speed could not be measured again: ${firstLine(e)}`);
    }
    r.set("speed", "completed");
  }

  return finish(problems.length ? "failed" : "completed");

  function finish(status: "completed" | "failed", error?: string): PipelineResult {
    r.begin("report");
    const head = status === "completed" ? `**Deployed ${deployed.length} update${deployed.length === 1 ? "" : "s"}.**` : "**The deploy needs you.**";
    const out = [head, "", ...lines,
      ...(problems.length || warnings.length ? ["", "**Needs attention**", ...problems.map((p) => `- ${p}`), ...warnings.map((w) => `- ${w}`)] : []),
      ...(error ? ["", error] : []),
    ].join("\n");
    r.set("report", "completed");
    for (const s of steps) if (s.status === "pending") s.status = "cancelled";
    r.showPlan();
    return { status, report: out, outcome: { ...(speed ? { speed } : {}), ...(warnings.length ? { warnings } : {}) }, ...(status === "failed" ? { error: error ?? problems.join(" ") } : {}) };
  }
}

/** The step list and the action log of a code-only run (what runPipeline does inline, for the smaller runs). */
function stepRunner(steps: Step[], d: PipelineDeps) {
  const showPlan = () => d.emit("plan", { intro: "Routine steps", items: steps.map((s) => ({ content: s.label, status: s.status })) });
  const set = (id: string, status: ItemStatus) => { const s = steps.find((x) => x.id === id); if (s) { s.status = status; showPlan(); } };
  const stopIfAsked = () => { if (d.signal.aborted) throw d.signal.reason instanceof Error ? d.signal.reason : new Error("Stopped."); };
  const begin = (id: string) => { stopIfAsked(); set(id, "in_progress"); };
  const act = async <T,>(tool: string, input: Record<string, unknown>, fn: () => Promise<T>, summary: (r: T) => string, okOf: (r: T) => boolean = () => true): Promise<T> => {
    d.emit("tool_start", { tool, input });
    try {
      const r = await fn();
      const ok = okOf(r);
      d.emit("tool_end", { tool, ok, ...(ok ? { ui: { summary: summary(r) } } : { error: summary(r) }) });
      return r;
    } catch (e) {
      d.emit("tool_end", { tool, ok: false, error: firstLine(e) });
      throw e;
    }
  };
  const note = (text: string) => d.emit("text", { text });
  return { showPlan, set, begin, act, note, stopIfAsked };
}

/** The home page over plain HTTP: its status and whether it shows a PHP error. */
function loads(d: PipelineDeps, act: ReturnType<typeof stepRunner>["act"]) {
  return act("check_site_loads", { url: d.siteUrl }, async () => {
    const res = await d.fetch(d.siteUrl, { redirect: "follow", signal: AbortSignal.any([d.signal, AbortSignal.timeout(25_000)]), headers: { "User-Agent": "Livecrafts routine check" } });
    const body = await res.text().catch(() => "");
    return { status: res.status, fatal: FATAL.test(body) };
  }, (x) => x.fatal ? `HTTP ${x.status}, but the page shows a PHP error` : `HTTP ${x.status}`, (x) => x.status < 500 && !x.fatal);
}

/* ------------------------------------------------------------------ links */

export interface LinkCheck { pages: number; checked: number; broken: Array<{ url: string; status?: number; on: string }> }

/**
 * The home page and up to 8 pages it links to on the same site: every link and image on them is asked for once
 * (HEAD, then GET where HEAD is refused). 4xx/5xx and no answer are broken; 401/403/429 from another site are
 * not (many refuse robots), and are not reported.
 */
export async function checkLinks(siteUrl: string, f: typeof fetch, signal: AbortSignal, limit = 120): Promise<LinkCheck> {
  const home = new URL(siteUrl);
  const get = async (u: string) => {
    const res = await f(u, { redirect: "follow", signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]), headers: { "User-Agent": "Livecrafts link check" } });
    return { status: res.status, html: /html/i.test(res.headers.get("content-type") ?? "") ? await res.text() : "" };
  };
  const linksOf = (html: string, base: string) => {
    const out: string[] = [];
    for (const m of html.matchAll(/<(?:a|img|link|script)\b[^>]*?\b(?:href|src)\s*=\s*["']([^"'#]+)["']/gi)) {
      try {
        const u = new URL(m[1].replace(/&amp;/g, "&"), base);
        if (/^https?:$/.test(u.protocol) && !/\/wp-json\/|xmlrpc\.php|\/feed\/?$/i.test(u.pathname)) out.push(u.href);
      } catch { /* not a URL */ }
    }
    return out;
  };
  const first = await get(home.href);
  const pages = [home.href, ...[...new Set(linksOf(first.html, home.href))].filter((u) => {
    const x = new URL(u);
    return x.origin === home.origin && !/\.(png|jpe?g|gif|webp|svg|css|js|pdf|zip|ico|woff2?)$/i.test(x.pathname) && x.href !== home.href && !/wp-(admin|login)/.test(x.pathname);
  }).slice(0, 8)];
  const found = new Map<string, string>(); // url -> page it was on
  for (const u of linksOf(first.html, home.href)) if (!found.has(u)) found.set(u, home.href);
  for (const p of pages.slice(1)) {
    if (signal.aborted) break;
    const r = await get(p).catch(() => null);
    if (r) for (const u of linksOf(r.html, p)) if (!found.has(u)) found.set(u, p);
  }
  const todo = [...found].slice(0, limit);
  const broken: LinkCheck["broken"] = [];
  let i = 0;
  const worker = async () => {
    while (i < todo.length && !signal.aborted) {
      const [u, on] = todo[i++];
      const own = new URL(u).origin === home.origin;
      let status: number | undefined;
      try {
        const opt = { redirect: "follow" as const, signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]), headers: { "User-Agent": "Livecrafts link check" } };
        let res = await f(u, { ...opt, method: "HEAD" });
        if (res.status === 405 || res.status === 403 || res.status === 501) res = await f(u, { ...opt, method: "GET" });
        status = res.status;
        await res.body?.cancel().catch(() => {});
      } catch { status = undefined; }
      const refused = status === 401 || status === 403 || status === 429;
      if (status === undefined ? own : status >= 400 && !(refused && !own)) broken.push({ url: u, status, on });
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return { pages: pages.length, checked: todo.length, broken };
}
