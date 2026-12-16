import { useState } from "react";
import { api } from "../api";
import { Lu } from "../icons";
import { cx, usePoll } from "./ui";
import { healthFindings, type Finding } from "../../../src/shared/healthFindings";
import type { RunSite } from "../types";
import type { SpeedRun } from "../speed";
import type { PluginList } from "../plugins";

/**
 * "What it found" for one site of an Automation run, live: the findings of the health check this run made, each with
 * where it stands (Queued, Fixing, Fixed, Skipped, Still showing after the recheck), and the plugin updates as they
 * happen. The same findings and marks as the Health tab (src/shared/healthFindings.ts, mark_finding), read every few
 * seconds while the run works. Nothing here is guessed: a finding is "Fixed" only when the agent marked it so, and a
 * fixed one the recheck still finds says so.
 */

type Row = { f: Finding; state: "queued" | "fixing" | "fixed" | "skipped" | "open" | "still" | "updating" | "left" };
const LABEL: Record<Row["state"], string> = { queued: "Queued", fixing: "Fixing…", fixed: "Fixed", skipped: "Skipped", open: "Not fixed", still: "Still showing", updating: "Updating…", left: "Left alone" };
const TONE: Record<Row["state"], string> = { queued: "", fixing: "run", fixed: "ok", skipped: "", open: "", still: "warn", updating: "run", left: "" };
/** Same rule as the agent's health_cycle (HEALTHY_SCORE in src/tools.ts): 90+ on both and nothing of high impact. */
const HEALTHY = 90;
const GROUPS: Array<{ impact: Finding["impact"]; label: string }> = [
  { impact: "high", label: "High impact" }, { impact: "medium", label: "Medium impact" }, { impact: "low", label: "Low impact · left alone" },
];

/** Every finding of a report, fixed ones included (healthFindings leaves out handled ones, so read it without marks). */
const allOf = (run: SpeedRun | null, plugins: PluginList | null) =>
  healthFindings(run ? { ...run, fixState: {} } : null, plugins?.plugins ?? null);

const markOf = (run: SpeedRun | null, f: Finding) => {
  const s = (f.markKeys ?? []).map((k) => run?.fixState?.[k]?.status).find(Boolean);
  return s as string | undefined;
};

export function RunFindings({ s, live }: { s: RunSite; live: boolean }) {
  const [d, setD] = useState<{ before: SpeedRun | null; after: SpeedRun | null; plugins: PluginList | null; pluginsAt: number } | null>(null);
  const [checking, setChecking] = useState(false);

  usePoll(() => {
    if (!s.startedAt) return;
    const from = Date.parse(s.startedAt) - 60_000;
    void (async () => {
      const hist = await api.speedHistory(s.siteId).catch(() => null);
      const runs = (hist?.runs ?? []).filter((r) => Date.parse(r.startedAt) >= from).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
      setChecking(runs.some((r) => r.status === "running"));
      const done = runs.filter((r) => r.status === "done");
      const [b, a] = await Promise.all([
        done[0] ? api.speedRun(s.siteId, done[0].id).catch(() => null) : null,
        done.length > 1 ? api.speedRun(s.siteId, done[done.length - 1].id).catch(() => null) : null,
      ]);
      // plugins ask the site itself: not more than every 20 s
      const stale = !d || Date.now() - d.pluginsAt > 20_000;
      const plugins = stale ? await api.plugins(s.siteId).catch(() => d?.plugins ?? null) : d!.plugins;
      setD({ before: b, after: a, plugins, pluginsAt: stale ? Date.now() : d!.pluginsAt });
    })();
  }, live ? 4000 : 60_000, [s.siteId, s.startedAt, live]);

  if (!s.startedAt) return null;
  const tool = s.activity?.tool ?? "";
  const updatingPlugin = live && /update_plugin/.test(tool) ? (s.activity?.detail ?? "plugins") : null;

  if (!d?.before) {
    // only while a health check of this run is measuring; a run without one shows nothing here
    if (!checking) return null;
    return (
      <section className="run-card run-found" aria-label="What it found">
        <div className="run-card-title-row"><h3 className="run-card-title">What it found</h3></div>
        <p className="run-found-wait">
          <span className="spin xs" aria-hidden="true" /> The health check is measuring the site (phone and desktop). Nothing is changed until it is back; this takes a minute or two.
        </p>
      </section>
    );
  }

  const perf = (dev: string) => d.before?.reports.find((r) => r.device === dev)?.scores.performance ?? 0;
  const all = allOf(d.before, d.plugins);
  const healthy = perf("mobile") >= HEALTHY && perf("desktop") >= HEALTHY && !all.some((f) => f.impact === "high" && f.key !== "plugins");
  const stillThere = new Set(d.after ? allOf(d.after, null).map((f) => f.key) : []);
  const rows: Row[] = all.map((f) => {
    if (f.key === "plugins") return { f, state: updatingPlugin ? "updating" : live ? "queued" : "open" };
    const m = markOf(d.before, f);
    if (m === "fixed" || m === "done") return { f, state: d.after && stillThere.has(f.key) ? "still" : "fixed" };
    if (m === "progress") return { f, state: live ? "fixing" : "open" };
    if (m === "skipped") return { f, state: "skipped" };
    return { f, state: f.impact === "low" || healthy ? "left" : live ? "queued" : "open" };
  });
  const count = (st: Row["state"]) => rows.filter((r) => r.state === st).length;

  return (
    <section className="run-card run-found" aria-label="What it found">
      <div className="run-card-title-row">
        <h3 className="run-card-title">What it found</h3>
        <span className="run-found-sum num">
          {rows.length} found · <span className="ok">{count("fixed")} fixed</span>
          {count("fixing") + count("updating") ? <> · <span className="run">{count("fixing") + count("updating")} working</span></> : null}
          {count("still") ? <> · <span className="warn">{count("still")} still showing</span></> : null}
        </span>
      </div>
      {healthy && <p className="run-found-now ok"><Lu.CircleCheck size={14} />Phone {perf("mobile")} and desktop {perf("desktop")}: healthy, so the speed findings are left alone.</p>}
      {updatingPlugin && <p className="run-found-now"><span className="spin xs" aria-hidden="true" />Updating <span className="mono">{updatingPlugin}</span> (backup first, rolled back by itself if the site breaks)</p>}
      {rows.length === 0 ? <p className="run-found-wait"><Lu.CircleCheck size={14} /> Nothing worth fixing: the site is healthy.</p>
        : GROUPS.map((g) => {
          const list = rows.filter((r) => r.f.impact === g.impact);
          if (!list.length) return null;
          return (
            <div key={g.impact} className="run-found-grp">
              <div className="run-found-grp-head"><span>{g.label}</span><span className="num">{list.length}</span></div>
              <ul>
                {list.map(({ f, state }) => (
                  <li key={f.key} className={cx("run-found-row", state)}>
                    <span className={cx("dot", TONE[state])} aria-hidden="true" />
                    <span className="run-found-title">{f.title}</span>
                    <span className={cx("run-found-st", TONE[state])}>{state === "fixing" || state === "updating" ? <span className="spin xs" aria-hidden="true" /> : state === "fixed" ? <Lu.CircleCheck size={13} /> : null}{LABEL[state]}</span>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
    </section>
  );
}
