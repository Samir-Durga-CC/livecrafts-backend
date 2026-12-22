import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { Icon, Lu } from "../icons";
import { runHref } from "../router";
import { doingLabel } from "../components/Messages";
import { Badge, Skeleton, confirmAction, cx, toast } from "../components/ui";
import { PHASE_TEXT, updatable, type PluginInfo, type PluginList } from "../plugins";
import { RATING_LABEL, reportHtml, savingsLabel, scoreTone, whenLabel, type SpeedFix, type SpeedReport, type SpeedRun, type SpeedRunSummary } from "../speed";
import { CycleStrip, HistoryTable, Kpi, SpeedChart, pointsOf } from "./HealthViz";
import type { JobSummary, Site, SiteStatus } from "../types";
import { healthFindings, type Finding } from "../../../src/shared/healthFindings";

/** One finding the person can act on - the same list the agent's site_health returns (src/shared/healthFindings.ts). */
export type Suggestion = Finding;

export interface HealthData {
  status: SiteStatus | null;
  plugins: PluginList | null;
  run: SpeedRun | null;
  /** Every finished speed test of the home page, newest first: the before / after and the history. */
  history: SpeedRunSummary[];
  /** A speed test is running now. */
  testing: boolean;
  checkedAt: string | null;
  errors: { status?: string; plugins?: string; speed?: string };
}

export const builderOf = (s: SiteStatus | null): string => {
  if (!s) return "";
  const parts = [s.elementor ? "Elementor" : "", s.acf ? "ACF" : ""].filter(Boolean);
  return parts.length ? parts.join(" and ") : "Blocks (Gutenberg)";
};

const IMPACT_LABEL = { high: "High", medium: "Medium", low: "Low" } as const;
const IMPACT_TONE = { high: "danger", medium: "warning", low: "default" } as const;

/** The first sentences that fit, never a word cut in half. */
function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const stop = cut.lastIndexOf(". ");
  return stop > max * 0.5 ? cut.slice(0, stop + 1) : cut.slice(0, cut.lastIndexOf(" ")) + "…";
}

/** Every open finding, ranked - one definition shared with the agent, so the badge and the agent agree. */
export function suggestionsOf(d: HealthData): Suggestion[] {
  return healthFindings(d.run, d.plugins?.plugins);
}

/** Load everything the Health tab shows. A first visit with no speed report starts one (both devices). */
export function useHealth(site: Site | undefined, autoTest: boolean) {
  const [d, setD] = useState<HealthData>({ status: null, plugins: null, run: null, history: [], testing: false, checkedAt: null, errors: {} });
  const [loading, setLoading] = useState(true);
  const poll = useRef<number | null>(null);
  const stopPoll = () => { if (poll.current) window.clearInterval(poll.current); poll.current = null; };
  // A slow answer for the site before must never land on the site now.
  const current = useRef(site?.id);
  current.current = site?.id;

  const follow = useCallback((siteId: string, runId: string) => {
    stopPoll();
    setD((x) => ({ ...x, testing: true }));
    poll.current = window.setInterval(() => {
      api.speedRun(siteId, runId).then((r) => {
        if (current.current !== siteId) { stopPoll(); return; }
        if (r.status === "running") return;
        stopPoll();
        setD((x) => ({ ...x, run: r.status === "done" ? r : x.run, testing: false, errors: { ...x.errors, speed: r.status === "failed" ? r.error ?? "The speed test failed." : undefined } }));
        if (r.status === "done") void api.speedHistory(siteId).then((h) => { if (current.current === siteId) setD((x) => ({ ...x, history: h.runs.filter((y) => y.status === "done") })); }).catch(() => {});
      }).catch(() => {});
    }, 4000);
  }, []);

  const load = useCallback(async (refresh = false, quiet = false) => {
    if (!site) return;
    if (!quiet) setLoading(true);
    const id = site.id;
    const [status, plugins, hist] = await Promise.allSettled([api.siteStatus(id), site.kind === "web" ? null : api.plugins(id, refresh), api.speedHistory(id)]);
    const runs = hist.status === "fulfilled" ? hist.value.runs : [];
    const running = runs.find((r) => r.status === "running");
    const done = runs.find((r) => r.status === "done");
    const run = done ? await api.speedRun(id, done.id).catch(() => null) : null;
    if (current.current !== id) return;
    setD({
      status: status.status === "fulfilled" ? status.value : null,
      plugins: plugins.status === "fulfilled" ? plugins.value : null,
      run, history: runs.filter((r) => r.status === "done"), testing: !!running, checkedAt: new Date().toISOString(),
      errors: {
        status: status.status === "rejected" ? String((status.reason as Error).message) : undefined,
        plugins: plugins.status === "rejected" ? String((plugins.reason as Error).message) : undefined,
        speed: hist.status === "rejected" ? String((hist.reason as Error).message) : undefined,
      },
    });
    setLoading(false);
    if (running) follow(id, running.id);
    else if (!done && autoTest && hist.status === "fulfilled") {
      const r = await api.startSpeed(id, site.url, "both").catch((e) => { setD((x) => ({ ...x, errors: { ...x.errors, speed: (e as Error).message } })); return null; });
      if (r) follow(id, r.id);
    }
  }, [site?.id, autoTest, follow]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setD({ status: null, plugins: null, run: null, history: [], testing: false, checkedAt: null, errors: {} }); void load(); return stopPoll; }, [load]);

  const testSpeed = useCallback(async (url?: string) => {
    if (!site) return;
    const r = await api.startSpeed(site.id, url || site.url, "both").catch((e) => { toast.error((e as Error).message); return null; });
    if (r) follow(site.id, r.id);
  }, [site?.id, follow]); // eslint-disable-line react-hooks/exhaustive-deps

  // The assistant changed something the dashboard shows (a plugin update, a speed test): read it again, no skeleton.
  const sync = useCallback(() => load(true, true), [load]);
  /** Mark a finding in its speed report: "progress" (being fixed), "fixed" / "skipped" (out of the count), "open" (back). */
  const mark = useCallback(async (f: Suggestion, status: "progress" | "fixed" | "skipped" | "open", jobId?: string) => {
    if (!site || !f.runId || !f.markKeys?.length) return;
    let run: SpeedRun | null = null;
    for (const k of f.markKeys) run = await api.markSpeedFix(site.id, f.runId, k, status, jobId).catch(() => run);
    if (run && current.current === site.id) setD((x) => (x.run?.id === run!.id ? { ...x, run } : x));
  }, [site]);
  return { data: d, loading, reload: () => load(true), sync, testSpeed, mark };
}

/** What "Run full cycle" asks the assistant: the same tools this page uses, in the same order, saved to its history. */
export const WEB_CYCLE_PROMPT = "Check this website's speed on phone and desktop with pagespeed_report, list the highest-impact issues, fix what is safe as drafts in the files, and tell me what you changed. The new score can only be measured after a deploy.";
export const CYCLE_PROMPT = "Run the full site health cycle with health_cycle: check the site, list the highest-impact issues, fix what is safe (plugin updates one at a time with a backup; speed fixes as drafts), re-check, and show the before / after comparison in the Health tab. Do not use hosting tools for this.";

/**
 * Health: everything worth fixing on the site, on one page. Speed on phone and desktop, the suggestions ranked by what
 * they cost, the plugins waiting for an update, Core Web Vitals and what the site is built with. Every finding has a
 * button that hands it to the assistant; the assistant reads the same summary with every message.
 */
export function HealthPane({ site, health, onAsk, busy: chatBusy, run }: {
  site?: Site;
  health: ReturnType<typeof useHealth>;
  onAsk: (prompt: string) => void;
  busy: boolean;
  /** An Automation run working on this site right now: Health follows it instead of looking idle. */
  run?: JobSummary;
}) {
  const { data: d, loading, reload, testSpeed, mark } = health;
  const runLive = !!run && (run.status === "running" || run.status === "queued");
  const runAsks = run?.status === "waiting_approval";
  const busy = chatBusy || runLive || runAsks;
  const act = runLive ? run!.activity : null;
  // update_plugin (one, named in detail) or update_plugins (several at once: no single name, the whole list is updating)
  const pluginTool = act && /(^|_)(update|rollback|install|activate|deactivate)_plugins?$/.test(act.tool.replace(/^livecraft_/, "")) ? act : null;
  const allPlugins = !!pluginTool && /_plugins$/.test(pluginTool.tool);
  const runPlan = run?.plan?.items ?? [];
  const runStep = runPlan.findIndex((i) => i.status === "in_progress");
  // when the run finishes a tool that changes plugins or speed, read them again so this page shows the new state
  const lastTool = useRef("");
  useEffect(() => {
    const key = act ? `${act.tool}|${act.detail ?? ""}` : "";
    if (lastTool.current && lastTool.current !== key && /plugin|pagespeed|health/.test(lastTool.current)) void reload();
    lastTool.current = key;
  }, [act?.tool, act?.detail]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (run && !runLive && !runAsks) void reload(); }, [run?.status]); // eslint-disable-line react-hooks/exhaustive-deps
  const fix = (s: Suggestion) => { void mark(s, "progress"); onAsk(s.prompt); };
  const [updating, setUpdating] = useState<string>("");
  const suggestions = useMemo(() => suggestionsOf(d), [d]);
  const mobile = d.run?.reports.find((r) => r.device === "mobile");
  const desktop = d.run?.reports.find((r) => r.device === "desktop");
  const old = (d.plugins?.plugins ?? []).filter((p) => p.update && !p.self);

  if (!site) return <div className="pv2-empty"><span className="viewfinder"><Icon.Gauge size={22} /></span><b>No site yet</b><p>Connect a site and its health check runs here.</p></div>;
  const host = site.url.replace(/^https?:\/\//, "").replace(/\/$/, "");

  async function updateOne(p: PluginInfo) {
    if (!site) return;
    const ok = await confirmAction({ title: `Update ${p.name} to ${p.update!.version}?`, description: "This goes live at once. A backup is kept, and the old version comes back by itself if the home page or wp-admin breaks.", confirmLabel: "Update now" });
    if (!ok) return;
    setUpdating(p.plugin);
    try {
      let job = await api.updatePlugin(site.id, p.plugin);
      while (job.phase !== "done") {
        toast(PHASE_TEXT[job.phase]);
        await new Promise((r) => setTimeout(r, 2500));
        job = await api.pluginJob(site.id, job.id);
      }
      const r = job.result;
      if (job.error || !r?.ok) toast.error(job.error ?? r?.message ?? "The update did not finish.");
      else toast.success(r.rolledBack ? `${p.name} broke the site, so it was rolled back to ${r.from}` : `${p.name} is now ${r.to}`);
      void reload();
    } catch (e) { toast.error((e as Error).message); }
    finally { setUpdating(""); }
  }

  const web = site.kind === "web"; // an HTML website: speed only
  const printReport = () => {
    if (!d.run) return;
    const w = window.open("", "_blank");
    if (!w) { toast.error("Allow pop-ups to open the report"); return; }
    w.document.write(reportHtml(d.run, site.name)); w.document.close();
  };

  return (
    <div className="hp thin-scroll">
      <header className="hp-head">
        <div className="grow">
          <h2>Site health</h2>
          <p className="hp-sub"><span className="mono">{host}</span>{d.checkedAt && <>, checked {whenLabel(d.checkedAt).toLowerCase()}</>}</p>
        </div>
        <div className="row-gap">
          <button type="button" className="btn sm" onClick={() => void reload()} disabled={loading}><Icon.Retry size={14} />Check again</button>
          <button type="button" className="btn sm" onClick={printReport} disabled={!d.run}><Icon.Page size={14} />Report</button>
          <button type="button" className="btn sm primary" disabled={busy} onClick={() => onAsk(web ? WEB_CYCLE_PROMPT : CYCLE_PROMPT)}><Icon.Sparkle size={14} />Run full cycle</button>
        </div>
      </header>

      {(runLive || runAsks) && run?.origin && (
        <a className={cx("hp-run", runAsks && "asks")} href={runHref(run.origin.taskId, run.siteId)}>
          {runAsks ? <Icon.Alert size={15} /> : <span className="spin" aria-hidden="true" />}
          <span className="grow">
            <b>{runAsks ? `${run.origin.title} is waiting for your review` : `${run.origin.title} is working on this site`}</b>
            <small>
              {runAsks ? `${run.pending.length || 1} change${run.pending.length === 1 ? "" : "s"} to approve before it continues`
                : <>{runStep >= 0 ? <span className="num">Step {runStep + 1} of {runPlan.length}: {runPlan[runStep].content}</span> : "Starting"}{act ? <> · {doingLabel(act.tool)}{act.detail ? ` ${act.detail}` : ""}</> : null}</>}
            </small>
          </span>
          <span className="hp-run-go">{runAsks ? "Review" : "View run"}<Lu.ArrowRight size={14} /></span>
        </a>
      )}

      <CycleStrip data={d} suggestions={suggestions.length} outdated={old.length} busy={busy}
        fixing={runLive ? (act ? `${doingLabel(act.tool)}${act.detail ? ` ${act.detail}` : ""}` : "Automation is working") : runAsks ? "Waiting for your review" : undefined} />

      <section className="hp-strip" aria-label="Summary">
        {loading && !d.checkedAt ? Array.from({ length: 4 }, (_, i) => <div key={i} className="hp-tile"><Skeleton style={{ width: "60%" }} /><Skeleton style={{ height: 26, width: "40%" }} /></div>) : (
          <>
            {d.testing && !d.run ? <div className="hp-tile wide"><span className="hp-label">Speed</span><span className="hp-testing"><span className="spin" />Testing phone and desktop, about a minute</span></div>
              : <><Kpi label="Phone speed" device="mobile" history={d.history} fallback={mobile} /><Kpi label="Desktop speed" device="desktop" history={d.history} fallback={desktop} /></>}
            {!web && <div className="hp-tile">
              <span className="hp-label">Plugins to update</span>
              <span className="hp-value num">{d.plugins ? <>{old.length}<small> of {d.plugins.plugins.length}</small></> : "–"}</span>
              {d.plugins && (old.length ? <Badge tone="warning"><Icon.Alert size={12} />Outdated</Badge> : <Badge tone="success"><Icon.CircleCheck size={12} />Up to date</Badge>)}
            </div>}
            <div className="hp-tile">
              <span className="hp-label">Built with</span>
              <span className="hp-value small">{web ? "HTML files" : builderOf(d.status) || "–"}</span>
              {d.status?.theme && <span className="hp-meta">Theme {d.status.theme}</span>}
            </div>
          </>
        )}
      </section>

      {pointsOf(d.history).length > 0 && (
        <section className="hp-sec" aria-labelledby="hp-trend">
          <div className="hp-sec-head"><h3 id="hp-trend">Speed over time</h3><span className="hp-sub">performance score, home page</span></div>
          <SpeedChart history={d.history} />
        </section>
      )}

      <section className="hp-sec" aria-labelledby="hp-sugg">
        <div className="hp-sec-head">
          <h3 id="hp-sugg">Suggestions</h3><span className="hp-sub">ranked by impact</span>
          <span className="grow" />
          {suggestions.length > 0 && (
            <button type="button" className="btn primary sm" disabled={busy}
              onClick={() => (suggestions.slice(0, 3).forEach((s) => void mark(s, "progress")), onAsk(`Fix the top ${Math.min(3, suggestions.length)} findings from the Health tab, one at a time as drafts, and check each:\n${suggestions.slice(0, 3).map((s, i) => `${i + 1}. ${s.title}: ${s.prompt}`).join("\n")}\nWhen done, mark each one you fixed (mark_finding), then run health_cycle step 'recheck' and show me the before and after.`))}>
              <Icon.Sparkle size={14} />Fix top {Math.min(3, suggestions.length)}
            </button>
          )}
        </div>
        {d.testing && !d.run && <p className="hp-note">Suggestions appear when the speed test finishes.</p>}
        {!loading && !d.testing && suggestions.length === 0 && (
          <p className="hp-note">{d.run ? "Nothing urgent. The site is in good shape." : d.errors.speed ? `The speed test could not run: ${d.errors.speed}` : "Run a speed test to get suggestions."}</p>
        )}
        <ul className="hp-list">
          {suggestions.map((s, i) => (
            <li key={s.key} className="hp-item anim-rise" style={{ ["--i" as string]: i }}>
              <div className="grow">
                <b>{s.title}</b>
                <p>{s.detail}</p>
              </div>
              {s.status === "progress"
                // Spin only while a chat is actually working; a fix that was started and then stopped is not "being fixed".
                ? busy ? <Badge tone="info"><span className="spin" />Being fixed</Badge> : <Badge tone="warning">Fix started</Badge>
                : <Badge tone={IMPACT_TONE[s.impact]}>{s.impact !== "low" && <Icon.Alert size={12} />}{IMPACT_LABEL[s.impact]}</Badge>}
              {s.status === "progress"
                ? <button type="button" className="btn sm" onClick={() => void mark(s, "fixed")} title="Take it off the list; the next speed test shows whether it is really gone">Done</button>
                : <button type="button" className="btn sm" disabled={busy} onClick={() => fix(s)}>Fix with DORA</button>}
              {s.markKeys?.length ? (
                <button type="button" className="btn ghost sm" onClick={() => void mark(s, s.status === "progress" ? "open" : "skipped")}
                  title={s.status === "progress" ? "Put it back on the list" : "Not worth fixing on this site: hide it until it changes"}>
                  {s.status === "progress" ? "Undo" : "Skip"}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
        {!d.testing && (
          <div className="hp-row-actions">
            <button type="button" className="btn ghost sm" onClick={() => void testSpeed()}><Icon.Gauge size={14} />{d.run ? "Test speed again" : "Run speed test"}</button>
            <button type="button" className="btn ghost sm" disabled={busy} onClick={() => onAsk("Look at the Site health summary and tell me, in plain words, the three things that would help this site most and why. Do not change anything yet.")}><Icon.Sparkle size={14} />Ask for a review</button>
          </div>
        )}
        {d.testing && d.run && <p className="hp-note"><span className="spin" /> A new speed test is running.</p>}
      </section>

      {!web && <section className="hp-sec" aria-labelledby="hp-plugins">
        <div className="hp-sec-head">
          <h3 id="hp-plugins">Plugins</h3>
          {d.plugins && <span className="hp-sub">WordPress {d.plugins.wp}, PHP {d.plugins.php}</span>}
          {pluginTool && <Badge tone="info"><span className="spin" />Automation is updating{pluginTool.detail ? ` ${pluginTool.detail.split("/")[0]}` : " plugins"}</Badge>}
          <span className="grow" />
          {old.length > 1 && <button type="button" className="btn sm" disabled={busy} onClick={() => { const s = suggestions.find((x) => x.key === "plugins"); if (s) onAsk(s.prompt); }}>Update all safely</button>}
        </div>
        {d.errors.plugins && <div className="banner error"><span>Could not read the plugins: {d.errors.plugins}</span></div>}
        {!d.plugins && !d.errors.plugins && <div className="hp-table"><Skeleton /><Skeleton /><Skeleton /></div>}
        {d.plugins && (old.length === 0 ? <p className="hp-note"><Icon.CircleCheck size={14} /> All {d.plugins.plugins.length} plugins are up to date.</p> : (
          <div className="hp-table" role="table" aria-label="Plugins with an update">
            <div className="hp-tr head" role="row"><span role="columnheader">Plugin</span><span role="columnheader">Version</span><span role="columnheader">Status</span><span role="columnheader"><span className="sr-only">Action</span></span></div>
            {old.map((p) => (
              <div key={p.plugin} className="hp-tr" role="row">
                <span role="cell"><b>{p.name}</b>{!p.active && <small> inactive</small>}</span>
                <span role="cell" className="mono num">{p.version} → {p.update!.version}</span>
                <span role="cell">{p.update!.compatible ? <Badge tone="outline">Compatible</Badge> : <Badge tone="warning"><Icon.Alert size={12} />Not marked compatible</Badge>}</span>
                <span role="cell" className="hp-act">
                  {pluginTool && (allPlugins || pluginTool.detail === p.plugin || pluginTool.detail === p.plugin.split("/")[0] || pluginTool.detail === p.name)
                    ? <Badge tone="info"><span className="spin" />Updating</Badge>
                    : updatable(p) && d.plugins!.canModify
                    ? <button type="button" className="btn sm" disabled={!!updating} onClick={() => void updateOne(p)}>{updating === p.plugin ? <><span className="spin" />Updating</> : "Update"}</button>
                    : <span className="hp-meta">{d.plugins!.blocked || "Update in wp-admin"}</span>}
                </span>
              </div>
            ))}
          </div>
        ))}
      </section>}

      {mobile && (
        <section className="hp-sec" aria-labelledby="hp-vitals">
          <div className="hp-sec-head"><h3 id="hp-vitals">Speed on a phone</h3><span className="hp-sub">{mobile.source === "google" ? "Google PageSpeed" : "Lighthouse on this server"}, {whenLabel(mobile.fetchedAt)}</span></div>
          <div className="hp-vitals">
            {mobile.lab.slice(0, 6).map((m) => (
              <div key={m.id} className="hp-vital">
                <span className="hp-label">{m.name}</span>
                <span className={cx("hp-vital-v num", m.rating === "poor" ? "bad" : m.rating === "needs-improvement" ? "ok" : m.rating === "good" ? "good" : "")}>{m.display}</span>
                {m.rating && <span className="hp-meta">{RATING_LABEL[m.rating]}</span>}
              </div>
            ))}
          </div>
        </section>
      )}

      {d.history.length > 0 && (
        <section className="hp-sec" aria-labelledby="hp-hist">
          <div className="hp-sec-head"><h3 id="hp-hist">History</h3><span className="hp-sub">every check, newest first</span></div>
          <HistoryTable history={d.history} busy={busy}
            onCompare={(a, b) => onAsk(`Compare speed test ${b.id} (before, ${new Date(b.startedAt).toLocaleString()}) with ${a.id} (after, ${new Date(a.startedAt).toLocaleString()}) using pagespeed_compare, and show the before / after in the workspace. Say in plain words what got better or worse and why.`)} />
        </section>
      )}

      {!web && <section className="hp-sec" aria-labelledby="hp-stack">
        <div className="hp-sec-head"><h3 id="hp-stack">Stack</h3></div>
        {d.errors.status && <div className="banner error"><span>Could not read the site: {d.errors.status}</span></div>}
        <dl className="hp-dl">
          <div><dt>Builder</dt><dd>{builderOf(d.status) || "–"}</dd></div>
          <div><dt>Theme</dt><dd>{d.status?.theme ?? "–"}</dd></div>
          <div><dt>WordPress</dt><dd className="num">{d.status?.wp ?? d.plugins?.wp ?? "–"}</dd></div>
          <div><dt>PHP</dt><dd className="num">{d.status?.php ?? d.plugins?.php ?? "–"}</dd></div>
          <div><dt>Livecrafts plugin</dt><dd className="num">{d.status?.plugin ?? "–"}</dd></div>
          <div><dt>Theme files</dt><dd>{d.status?.themeFiles ? "Editable through hosting" : "Not linked"}</dd></div>
        </dl>
      </section>}
    </div>
  );
}
