import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { api, siteThumbUrl } from "./api";
import { Icon, Lu } from "./icons";
import { Tabs, TabsIndicator, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { AgentBar } from "./components/CentralAgent";
import { SiteGlyph } from "./components/shell/Shell";
import { Mark } from "./components/shell/DoraMark";
import { humanizeError } from "./components/ErrorNote";
import { doingLabel } from "./components/Messages";
import { useShell } from "./components/shell/ShellContext";
import { elapsed, useTick } from "./components/TaskCard";
import { AppShell } from "./components/shell/AppShell";
import { EmptyState, PageHeader, Segmented, Skeleton, Tip, confirmAction, cx, toast } from "./components/ui";
import { navigate } from "./router";
import { isCentral, isRun, type JobSummary, type Site } from "./types";
import { runHref } from "./router";
import { useChecks, type Check } from "./siteChecks";
import { SiteReport, type Traffic } from "./SiteReport";
import { ago } from "./util";

/* ---------------------------------------------------------------------------------------------------------------
 * Websites: every site in the workspace on one screen. Decided before building (web/skills anti-slop):
 *  - For the agency's developers and their clients. The one thing: see which site needs a person, and open it.
 *  - Quiet when all is well; loud only where someone is needed (the "Needs you" list is the focal point).
 *  - Only real data: the site's own connection check, its last speed test, the chats and Automation on it.
 * ------------------------------------------------------------------------------------------------------------ */

const busy = (j: JobSummary) => j.status === "running" || j.status === "queued";
const host = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");
const DAY = 86_400_000;
/** "just now" or "5m ago" (ago() alone says "now" under a minute). */
const since = (iso: string) => { const a = ago(iso); return a === "now" ? "just now" : `${a} ago`; };

/** What needs a person, across every site: the "Needs your attention" panel. */
interface Need {
  key: string; tone: "warning" | "danger"; kind: "approve" | "autofail" | "failed" | "offline"; title: string; detail?: string; site?: string;
  action: string; go: () => void; alt?: { label: string; go: () => void };
}

/** One row of the Overview's Insights. */
type InsightCat = "speed" | "uptime" | "changes" | "automation";
interface Insight {
  key: string; cat: InsightCat; tone: "danger" | "warning" | "info" | "neutral" | "success"; icon: ReactNode; title: string; detail: string; chip?: string;
  act?: { label: string; go: () => void }; alt?: { label: string; go: () => void }; /** The label when it is today's brief's button. */ brief?: string;
}

type Filter = "all" | "needs" | "working" | "down";
type View = "cards" | "list";
type Tab = "overview" | "sites";
const VIEW_KEY = "lc_dash_view";
const TAB_KEY = "lc_dash_tab";

export default function DashboardPage() {
  const shell = useShell();
  const { jobs, autopilot, loaded, client } = shell;
  const sites = shell.allSites;
  const live = useChecks(sites);
  const [filter, setFilter] = useState<Filter>("all");
  const [cat, setCat] = useState<"all" | InsightCat>("all");
  const [moreInsights, setMoreInsights] = useState(false);
  // Overview (the brief, figures, insights, what runs) and Websites (the cards, where DORA and a site's chat open)
  const [tab, setTabState] = useState<Tab>(() => (localStorage.getItem(TAB_KEY) === "sites" ? "sites" : "overview"));
  const keepTab = (t: Tab) => { setTabState(t); try { localStorage.setItem(TAB_KEY, t); } catch { /* private mode */ } };
  const setTab = (t: Tab) => { keepTab(t); if (t === "overview") { if (shell.central) shell.closeCentral(); if (shell.sitePanel) shell.closeSitePanel(); } };
  const panelOpen = !!(shell.central || shell.sitePanel);
  useEffect(() => { if (panelOpen) keepTab("sites"); }, [panelOpen]); // a chat only opens beside the cards
  const [view, setView] = useState<View>(() => (localStorage.getItem(VIEW_KEY) === "list" ? "list" : "cards"));
  const [reportId, inspect] = useState("");
  const [traffic, setTraffic] = useState<Record<string, Traffic>>({});
  const inspected = sites.find(s=>s.id===reportId);
  const reportProps = (id:string)=>({inspect:()=>inspect(id), visits:traffic[id]?.at(-1)?.visits});
  const [q, setQ] = useState("");
  const [thumbV, setThumbV] = useState<Record<string, number>>({});
  useTick(jobs.some(busy));
  const pickView = (v: View) => { setView(v); try { localStorage.setItem(VIEW_KEY, v); } catch { /* private mode */ } };

  const bySite = useMemo(() => {
    const m = new Map<string, JobSummary[]>();
    for (const j of [...jobs].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) if (j.siteId) m.set(j.siteId, [...(m.get(j.siteId) ?? []), j]);
    return m;
  }, [jobs]);
  const siteName = (id: string) => sites.find((s) => s.id === id)?.name ?? "";
  const chatUrl = (j: JobSummary) => `/?${j.siteId ? `site=${encodeURIComponent(j.siteId)}&` : ""}job=${encodeURIComponent(j.id)}`;

  const needs: Need[] = useMemo(() => {
    const out: Need[] = [];
    for (const j of jobs) if (j.status === "waiting_approval" && !isRun(j) && !isCentral(j)) // runs come in below, from Automation
      out.push({ key: `ok-${j.id}`, tone: "warning", kind: "approve", title: shell.titleOf(j), detail: `${j.pending.length || 1} change${j.pending.length > 1 ? "s" : ""} waiting for your OK`, site: siteName(j.siteId) || "New website", action: "Review", go: () => j.siteId ? shell.openSitePanel({ siteId: j.siteId, jobId: j.id }) : navigate(chatUrl(j)) });
    for (const e of autopilot?.failures ?? [])
      out.push({ key: `esc-${e.taskId}-${e.siteId}`, tone: e.severity === "P1" ? "danger" : "warning", kind: "autofail", title: e.title, detail: `Automation failed · ${humanizeError(e.what).title}`, site: siteName(e.siteId), action: "Open run", go: () => navigate(runHref(e.taskId, e.siteId)) });
    for (const a of autopilot?.approvals ?? [])
      out.push({ key: `apr-${a.taskId}-${a.siteId}`, tone: "warning", kind: "approve", title: a.title, detail: `Automation · ${a.pending} change${a.pending === 1 ? "" : "s"} to approve`, site: siteName(a.siteId), action: "Review", go: () => navigate(runHref(a.taskId, a.siteId)) });
    for (const p of autopilot?.posts ?? [])
      out.push({ key: `apr-post-${p.taskId}-${p.siteId}`, tone: "warning", kind: "approve", title: p.postTitle, detail: "Automation · a new post to publish", site: siteName(p.siteId), action: "Review post", go: () => navigate(runHref(p.taskId, p.siteId)) });
    for (const j of jobs) if ((j.status === "failed" || j.status === "interrupted") && !isRun(j) && !isCentral(j) && Date.now() - Date.parse(j.updatedAt) < DAY)
      out.push({ key: `fail-${j.id}`, tone: "danger", kind: "failed", title: shell.titleOf(j), detail: j.error ? humanizeError(j.error).title : "The run stopped before it finished.", site: siteName(j.siteId) || "New website", action: "Open", go: () => navigate(chatUrl(j)),
        alt: { label: "Retry", go: () => { api.resume(j.id).then(() => { toast.success("Running again"); shell.refreshJobs(); }).catch((e) => toast.error((e as Error).message)); } } });
    for (const s of sites) { const c = live.get(s.id); if (c && (c.error || c.status?.ok === false)) out.push({ key: `down-${s.id}`, tone: "danger", kind: "offline", title: `DORA cannot reach ${s.name}`, detail: s.kind === "web" ? c.status?.error ?? "Check that the site is up." : "Check that the site is up and the Livecrafts plugin is active.", site: host(s.url), action: s.kind === "web" ? "Check again" : "Check connection", go: () => s.kind === "web" ? live.recheckOne(s.id) : shell.openDialog("sites"), alt: { label: "Visit site", go: () => window.open(s.url, "_blank", "noopener") } }); }
    return out;
  }, [jobs, autopilot, sites, live]); // eslint-disable-line react-hooks/exhaustive-deps

  const stateOf = (s: Site) => {
    const list = bySite.get(s.id) ?? [];
    const c = live.get(s.id);
    return {
      list,
      asking: list.find((j) => j.status === "waiting_approval"),
      working: list.filter(busy),
      paused: list[0]?.status === "paused" ? list[0] : undefined,
      down: !!c && (!!c.error || c.status?.ok === false),
      flagged: needs.some((n) => n.key.endsWith(s.id) || (n.site && n.site === s.name)),
    };
  };
  const counts = {
    needs: sites.filter((s) => stateOf(s).flagged || stateOf(s).asking).length,
    working: sites.filter((s) => stateOf(s).working.length > 0).length,
    down: sites.filter((s) => stateOf(s).down).length,
    online: sites.filter((s) => { const c = live.get(s.id); return c && !c.error && c.status?.ok !== false; }).length,
  };
  const shown = sites.filter((s) => {
    const st = stateOf(s);
    if (q && !`${s.name} ${s.url}`.toLowerCase().includes(q.toLowerCase())) return false;
    return filter === "all" || (filter === "needs" && (st.flagged || !!st.asking)) || (filter === "working" && st.working.length > 0) || (filter === "down" && st.down);
  });
  const builds = jobs.filter((j) => !j.siteId && !isCentral(j)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 4);
  const workingNow = jobs.filter(busy);
  const approvals = needs.filter((n) => n.kind === "approve").length;
  const escalated = autopilot?.failures.length ?? 0;

  // the last day and the last week, from the chats themselves
  const dayAgo = Date.now() - DAY;
  const doneToday = jobs.filter((j) => j.status === "completed" && !isCentral(j) && Date.parse(j.updatedAt) > dayAgo);
  const changesToday = jobs.reduce((n, j) => n + (j.changes ?? []).filter((c) => Date.parse(c.at) > dayAgo && !c.revertedAt).length, 0);
  const sitesTouched = new Set(jobs.filter((j) => (j.changes ?? []).some((c) => Date.parse(c.at) > dayAgo)).map((j) => j.siteId).filter(Boolean)).size;
  const perDay = (times: number[]) => Array.from({ length: 7 }, (_, i) => { const end = Date.now() - (6 - i) * DAY; return times.filter((t) => t > end - DAY && t <= end).length; });
  const changeTimes = jobs.flatMap((j) => (j.changes ?? []).filter((c) => !c.revertedAt).map((c) => Date.parse(c.at)));
  const changesByDay = perDay(changeTimes);
  const chatsByDay = perDay(jobs.filter((j) => !isCentral(j)).map((j) => Date.parse(j.updatedAt)));
  const changesWeek = changesByDay.reduce((a, b) => a + b, 0);
  const changesLastWeek = changeTimes.filter((t) => t > Date.now() - 14 * DAY && t <= Date.now() - 7 * DAY).length;

  const hour = new Date().getHours();
  const first = shell.me?.account?.name?.trim().split(/\s+/)[0];
  const greeting = `Good ${hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening"}${first ? `, ${first}` : ""}`;
  const lastCheck = Math.max(0, ...sites.map((s) => live.get(s.id)?.at ?? 0));
  const summary = !loaded ? "Loading your websites…"
    : !sites.length ? (client ? "No website is shared with you yet." : "Connect a WordPress site, add any other website, or have the agent build a new one.")
    : `DORA is watching ${plural(sites.length, "website")} and ${plural(workingNow.length, "running agent")}${lastCheck ? ` · updated ${since(new Date(lastCheck).toISOString())}` : ""}`;

  const addMenu = !client && (
    <Menu>
      <MenuTrigger className="btn primary"><Lu.Plus size={15} />Add a website<Icon.ChevronDown size={14} /></MenuTrigger>
      <MenuContent side="bottom" align="end" sideOffset={6} className="add-site-menu">
        <MenuItem onSelect={() => shell.openDialog("site")}><Lu.WordPress size={16} /><span className="grow"><b>Connect a WordPress site</b><small>It already exists; install the plugin and sign in</small></span></MenuItem>
        <MenuItem onSelect={() => shell.openDialog("website")}><Lu.Globe size={16} /><span className="grow"><b>Add any website</b><small>An HTML website: edit it in the chat, see its speed</small></span></MenuItem>
        <MenuItem onSelect={() => shell.openChat({})}><Lu.Sparkles size={16} /><span className="grow"><b>Build a new site</b><small>Describe it, or paste a site you like</small></span></MenuItem>
      </MenuContent>
    </Menu>
  );
  const testSpeed = (s: Site) => { api.startSpeed(s.id, s.url, "both").then(() => { toast("Testing speed", { description: "This takes about a minute." }); live.recheckOne(s.id); }).catch((e) => toast.error((e as Error).message)); };
  const refreshThumb = (id: string) => { void siteThumbUrl(id, true).then(() => setThumbV((v) => ({ ...v, [id]: (v[id] ?? 0) + 1 }))); };

  /* Insights: one row per thing worth a look, from real data only. A fix opens the site's chat in the Websites tab with
     the request already sent (approval mode still decides what runs without asking). */
  const ask = (siteId: string, prompt: string) => () => shell.openSitePanel({ siteId, prompt });
  const insights: Insight[] = [];
  for (const n of needs) {
    const icon = n.kind === "approve" ? <Lu.CircleCheck size={17} /> : n.kind === "offline" ? <Lu.Globe size={17} /> : n.kind === "autofail" ? <Lu.CircleAlert size={17} /> : <Lu.TriangleAlert size={17} />;
    const cat: InsightCat = n.kind === "offline" ? "uptime" : n.kind === "autofail" || n.key.startsWith("apr-") ? "automation" : "changes";
    const title = n.kind === "approve" && n.key.startsWith("ok-") ? `${n.title} · waits for your OK` : n.title;
    insights.push({ key: n.key, cat, tone: n.tone, icon, title, detail: n.detail ?? "", chip: n.site,
      act: n.kind === "failed" && n.alt ? n.alt : { label: n.action, go: n.go }, alt: n.kind === "failed" ? { label: n.action, go: n.go } : n.alt });
  }
  for (const s of sites) {
    const c = live.get(s.id);
    if (!c || stateOf(s).down) continue;
    if (typeof c.phone === "number" && c.phone < 90) insights.push({
      key: `speed-${s.id}`, cat: "speed", tone: c.phone < 50 ? "danger" : "warning", icon: <Lu.Gauge size={17} />,
      title: `${s.name} is ${c.phone < 50 ? "slow" : "not fast yet"} on phones`,
      detail: `Phone speed ${c.phone} of 100${typeof c.desktop === "number" ? ` · desktop ${c.desktop}` : ""}`, chip: host(s.url),
      act: { label: "Fix it", go: ask(s.id, `Phone speed on ${s.name} is ${c.phone}/100. Find the biggest causes and fix them, safest first.`) },
      alt: { label: "Explain", go: ask(s.id, `Explain in plain words why ${s.name} scores ${c.phone}/100 on phones. Don't change anything yet.`) },
      brief: `Fix speed on ${s.name}` });
    else if (c.phone == null && !c.testing) insights.push({
      key: `untested-${s.id}`, cat: "speed", tone: "neutral", icon: <Lu.Smartphone size={17} />, title: `No speed test yet on ${s.name}`,
      detail: "About a minute, phone and desktop", chip: host(s.url), act: { label: "Test speed", go: () => testSpeed(s) } });
  }
  for (const s of sites) {
    const withDrafts = (bySite.get(s.id) ?? []).filter((j) => !isCentral(j) && (j.changes ?? []).some((c) => c.status === "draft"));
    const n = withDrafts.reduce((a, j) => a + (j.changes ?? []).filter((c) => c.status === "draft").length, 0);
    if (n) insights.push({ key: `drafts-${s.id}`, cat: "changes", tone: "info", icon: <Lu.FileText size={17} />, title: `${plural(n, "draft")} not live yet on ${s.name}`,
      detail: "Made by DORA: publish them or undo them", chip: host(s.url), act: { label: "Review", go: () => shell.openSitePanel({ siteId: s.id, jobId: withDrafts[0].id }) } });
  }
  const tested = sites.map((s) => live.get(s.id)?.phone).filter((p): p is number => typeof p === "number");
  if (tested.length && tested.every((p) => p >= 90)) insights.push({ key: "fast", cat: "speed", tone: "success", icon: <Lu.Zap size={17} />,
    title: tested.length === sites.length ? "Every website is fast on phones" : `${plural(tested.length, "tested website")} fast on phones`, detail: "Phone speed 90 or more" });
  const rank = { danger: 0, warning: 1, info: 2, neutral: 3, success: 4 };
  insights.sort((a, b) => rank[a.tone] - rank[b.tone]);
  const shownInsights = insights.filter((i) => cat === "all" || i.cat === cat);

  // today's brief: the same facts in two or three sentences
  const downSites = sites.filter((s) => stateOf(s).down);
  const slowest = sites.map((s) => ({ s, p: live.get(s.id)?.phone })).filter((x): x is { s: Site; p: number } => typeof x.p === "number" && x.p < 50).sort((a, b) => a.p - b.p)[0];
  const healthyRest = sites.length - downSites.length - (slowest ? 1 : 0);
  const digest = autopilot && !client ? autopilot.digest.counts : null;
  const brief = [
    doneToday.length || changesToday ? `In the last 24 hours DORA finished ${plural(doneToday.length, "chat")} and made ${plural(changesToday, "change")}${sitesTouched ? ` on ${plural(sitesTouched, "website")}` : ""}.` : "Nothing changed on your websites in the last 24 hours.",
    digest && (digest.done || digest.failed) ? `Automation finished ${plural(digest.done, "run")}${digest.failed ? `, ${digest.failed} failed` : ""}.` : "",
    approvals ? `${approvals === 1 ? "One request waits" : `${approvals} requests wait`} for your OK.` : "",
    downSites.length === 1 ? `${downSites[0].name} can’t be reached.` : downSites.length ? `${downSites.length} websites can’t be reached.` : "",
    slowest ? `${slowest.s.name} is slow on phones (${slowest.p} of 100).` : "",
    sites.some((s) => !live.get(s.id)) ? "Still checking the rest."
      : downSites.length || slowest ? (healthyRest > 0 ? "Everything else is healthy." : "") : approvals ? "Every website is online." : "Every website is online and nothing needs you.",
  ].filter(Boolean).join(" ");
  const firstApproval = needs.find((n) => n.kind === "approve");
  const topFix = insights.find((i) => (i.cat === "speed" || i.cat === "uptime") && (i.tone === "danger" || i.tone === "warning") && i.act);
  const running = jobs.filter((j) => busy(j) && !isCentral(j)).slice(0, 8);
  const openRun = (j: JobSummary) => isRun(j) ? shell.openBackground() : j.siteId ? shell.openSitePanel({ siteId: j.siteId, jobId: j.id }) : navigate(chatUrl(j));
  const shownLimit = moreInsights ? 12 : 5;

  if(inspected) return <AppShell active="dashboard"><SiteReport key={reportId} site={inspected} jobs={bySite.get(reportId)??[]} check={live.get(reportId)} refresh={live.recheck} back={()=>inspect("")} traffic={traffic[reportId]??[]} update={rows=>setTraffic(prev=>({...prev,[reportId]:rows}))}/></AppShell>;
  return (
    <AppShell active="dashboard">
      <div className="page route-enter dash">
        <PageHeader className="dash-hello" title={greeting} description={<span className="num">{summary}</span>} actions={addMenu} />

        {!loaded ? <SitesSkeleton /> : !sites.length ? (
          <EmptyState icon={<Lu.Globe size={22} />} title={client ? "No website yet" : "Your first website"}
            description={client ? "Your team gives you access to a site; it shows here once they do." : "Connect a WordPress site you already have, or describe a new one and the agent builds it."}
            action={!client && <div className="dash-empty-acts">
              <button type="button" className="btn" onClick={() => shell.openDialog("site")}><Lu.WordPress size={15} />Connect a WordPress site</button>
              <button type="button" className="btn" onClick={() => shell.openDialog("website")}><Lu.Globe size={15} />Add any website</button>
              <button type="button" className="btn primary" onClick={() => shell.openChat({})}><Lu.Sparkles size={15} />Build a new site</button>
            </div>} />
        ) : (
          <Tabs className="dash-tabs" value={tab} onValueChange={(v) => setTab(v === "sites" ? "sites" : "overview")}>
            <TabsList aria-label="Websites page">
              <TabsTab value="overview"><Lu.Activity size={15} />Overview{needs.length > 0 && <span className="tab-count warn num">{needs.length}</span>}</TabsTab>
              <TabsTab value="sites"><Lu.LayoutGrid size={15} />Websites<span className="tab-count num">{sites.length}</span></TabsTab>
              <TabsIndicator />
            </TabsList>

            <TabsPanel value="overview" className="ov">
              <section className="ov-brief" aria-labelledby="ov-brief-title">
                <div className="ov-brief-head">
                  <span className="ov-mark" aria-hidden="true"><Mark size={26} /></span>
                  <h2 id="ov-brief-title">Today’s brief</h2>
                  {autopilot && !client && <Tip content="Copy the Automation report"><button type="button" className="icon-btn" aria-label="Copy the Automation report" onClick={() => { void navigator.clipboard.writeText(autopilot.digest.text).then(() => toast.success("Report copied")); }}><Lu.Copy size={15} /></button></Tip>}
                </div>
                <p className="num">{brief}</p>
                {(firstApproval || topFix || !client) && <div className="ov-brief-acts">
                  {firstApproval && <button type="button" className="btn dark" onClick={firstApproval.go}>{approvals === 1 ? "Review the request" : `Review ${approvals} requests`}</button>}
                  {topFix?.act && <button type="button" className="btn" onClick={topFix.act.go}>{topFix.brief ?? topFix.act.label}</button>}
                  {!client && <button type="button" className="btn ghost" onClick={() => shell.openCentral({ prompt: "Write today's report for all my websites: what changed, what needs me, and what you suggest next." })}>Read full report</button>}
                </div>}
              </section>

              <section className="ov-kpis" aria-label="At a glance">
                <div className="ov-kpi">
                  <span className="ov-kpi-label">Healthy websites</span>
                  <div className="ov-kpi-row">
                    <b className="ov-kpi-val num">{counts.online}<small> / {sites.length}</small></b>
                    <span className="ov-dots" role="img" aria-label={`${counts.online} online, ${counts.down} down`}>{sites.map((s) => { const c = live.get(s.id); return <i key={s.id} className={!c ? "checking" : stateOf(s).down ? "down" : ""} title={s.name} />; })}</span>
                  </div>
                </div>
                <div className="ov-kpi">
                  <span className="ov-kpi-label">Agents working</span>
                  <div className="ov-kpi-row">
                    <b className={cx("ov-kpi-val num", workingNow.length > 0 && "info")}>{workingNow.length}</b>
                    <Spark values={chatsByDay} tone="info" label={`Chats active per day, last 7 days: ${chatsByDay.join(", ")}`} />
                  </div>
                </div>
                <div className="ov-kpi">
                  <span className="ov-kpi-label">Needs you</span>
                  <div className="ov-kpi-row">
                    <b className={cx("ov-kpi-val num", needs.length > 0 && "warning")}>{needs.length}</b>
                    <small className="ov-kpi-sub num">{needs.length ? [approvals && `${approvals} to approve`, counts.down && `${counts.down} offline`, escalated && `${escalated} failed`].filter(Boolean).join(" · ") || "See Insights" : "All clear"}</small>
                  </div>
                </div>
                <div className="ov-kpi">
                  <span className="ov-kpi-label">Changes this week</span>
                  <div className="ov-kpi-row">
                    <span><b className="ov-kpi-val num">{changesWeek}</b><small className="ov-kpi-sub num">{changesWeek - changesLastWeek >= 0 ? "+" : "−"}{Math.abs(changesWeek - changesLastWeek)} vs last week</small></span>
                    <Spark values={changesByDay} tone="violet" label={`Changes per day, last 7 days: ${changesByDay.join(", ")}`} />
                  </div>
                </div>
              </section>

              <section className="ov-sec" aria-labelledby="ov-ins-title">
                <div className="ov-sec-head">
                  <h2 id="ov-ins-title">Insights</h2>
                  <Segmented aria-label="Show insights about" size="sm" value={cat} onValueChange={(v) => setCat(v as "all" | InsightCat)}
                    items={[{ value: "all", label: "All" }, { value: "speed", label: "Speed" }, { value: "uptime", label: "Uptime" }, { value: "changes", label: "Changes" }, ...(!client ? [{ value: "automation", label: "Automation" }] : [])]} />
                </div>
                <ul className="ov-insights">
                  {shownInsights.slice(0, shownLimit).map((i, n) => (
                    <li key={i.key} className="ov-row">
                      <span className={cx("ov-ico", i.tone)} aria-hidden="true">{i.icon}</span>
                      <span className="ov-text"><b title={i.title}>{i.title}</b>{i.detail && <small title={i.detail}>{i.detail}</small>}</span>
                      {i.chip && <span className="ov-chip mono" title={i.chip}>{i.chip}</span>}
                      {(i.act || i.alt) && <span className="ov-acts">
                        {i.act && <button type="button" className={cx("btn sm", n === 0 && (i.tone === "danger" || i.tone === "warning") ? "dark" : "")} onClick={i.act.go}>{i.act.label}</button>}
                        {i.alt && <button type="button" className="btn ghost sm" onClick={i.alt.go}>{i.alt.label}</button>}
                      </span>}
                    </li>
                  ))}
                  {!shownInsights.length && <li className="ov-calm">{cat === "all" ? "Nothing needs a look. Speed, uptime, changes and Automation show up here." : "Nothing here right now."}</li>}
                </ul>
                {shownInsights.length > shownLimit && <button type="button" className="ov-link num" onClick={() => setMoreInsights(true)}>Show {Math.min(shownInsights.length, 12) - shownLimit} more</button>}
              </section>

              <section className="ov-sec" aria-labelledby="ov-run-title">
                <div className="ov-sec-head">
                  <h3 id="ov-run-title">Running now</h3>
                  <button type="button" className="ov-link" onClick={shell.openBackground}>Open background work<Lu.ArrowRight size={14} /></button>
                </div>
                {running.length ? (
                  <ul className="ov-runs">
                    {running.map((j) => {
                      const total = j.plan?.items.length ?? 0;
                      const done = j.plan ? j.plan.items.filter((i) => i.status === "completed").length : 0;
                      const name = siteName(j.siteId) || "New website";
                      return (
                        <li key={j.id}>
                          <button type="button" className="ov-run" onClick={() => openRun(j)}>
                            <span className="ov-run-top"><span className="ov-init" aria-hidden="true">{name.charAt(0).toUpperCase()}</span><b>{shell.titleOf(j)}</b></span>
                            <small className="num">{name}{total ? ` · step ${Math.min(done + 1, total)} of ${total}` : j.status === "queued" ? " · waiting its turn" : ` · active ${since(j.updatedAt)}`}</small>
                            <span className="wc-bar" aria-hidden="true"><span style={{ width: `${total ? Math.max(6, Math.round((done / total) * 100)) : 12}%` }} /></span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : <p className="ov-calm flat">Nothing is running. DORA is idle.</p>}
              </section>

              {builds.length > 0 && (
                <section className="ov-sec builds" aria-labelledby="builds-title">
                  <div className="ov-sec-head"><h3 id="builds-title">New websites in progress</h3></div>
                  <ul className="builds-list">
                    {builds.map((j) => (
                      <li key={j.id}>
                        <a href={chatUrl(j)} className="build">
                          <span className={cx("sb-state", j.status)} aria-hidden="true" />
                          <span className="build-title">{shell.titleOf(j)}</span>
                          <span className="build-when num">{busy(j) ? "Working" : j.status === "waiting_approval" ? "Needs you" : ago(j.updatedAt)}</span>
                          <Icon.ChevronRight size={14} />
                        </a>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </TabsPanel>

            <TabsPanel value="sites" className="dash-sites">
              <section className="sites" aria-label="All websites">
                <div className="sites-bar">
                  <Segmented aria-label="Show" size="sm" value={filter} onValueChange={(v) => setFilter(v as Filter)}
                    items={[
                      { value: "all", label: `All ${sites.length}` },
                      { value: "needs", label: `Needs you ${counts.needs}` },
                      { value: "working", label: `Working ${counts.working}` },
                      ...(counts.down ? [{ value: "down", label: `Offline ${counts.down}` }] : []),
                    ]} />
                  <input className="input sites-search" type="search" placeholder="Find a website" aria-label="Find a website" value={q} onChange={(e) => setQ(e.target.value)} />
                  <span className="grow" />
                  <Tip content="Check every site's connection and speed again">
                    <button type="button" className="icon-btn" aria-label="Check every site again" onClick={live.recheck}><Lu.RefreshCw size={15} /></button>
                  </Tip>
                  <Segmented aria-label="View" size="sm" value={view} onValueChange={(v) => pickView(v as View)}
                    items={[{ value: "cards", label: <><Lu.LayoutGrid size={15} /><span className="sr-only">Cards</span></>, title: "Cards" }, { value: "list", label: <><Icon.List size={15} /><span className="sr-only">List</span></>, title: "List" }]} />
                </div>
                {view !== "list" ? (
                  <div className="web-cards">
                    {shown.map((s) => <SiteCard testSpeed={() => testSpeed(s)} {...reportProps(s.id)} key={s.id} site={s} check={live.get(s.id)} v={thumbV[s.id] ?? 0} onRefreshThumb={() => refreshThumb(s.id)} {...stateOf(s)} />)}
                  </div>
                ) : (
                  <table className="sites-table">
                    <thead>
                      <tr><th scope="col">Website</th><th scope="col">Connection</th><th scope="col">Speed</th><th scope="col">Daily visits</th><th scope="col">Agent</th><th scope="col">Last activity</th><th scope="col"><span className="sr-only">Actions</span></th></tr>
                    </thead>
                    <tbody>
                      {shown.map((s) => <SiteRow testSpeed={() => testSpeed(s)} {...reportProps(s.id)} key={s.id} site={s} check={live.get(s.id)} v={thumbV[s.id] ?? 0} onRefreshThumb={() => refreshThumb(s.id)} {...stateOf(s)} />)}
                    </tbody>
                  </table>
                )}
                {!shown.length && <p className="sites-none">No website matches. <button type="button" className="link" onClick={() => { setFilter("all"); setQ(""); }}>Show all</button></p>}
              </section>
              {!shell.central && !shell.sitePanel && <AgentBar />}
            </TabsPanel>
          </Tabs>
        )}
      </div>
    </AppShell>
  );
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** A week as a small line: values only, no axis (the label carries the numbers for screen readers). */
function Spark({ values, tone, label }: { values: number[]; tone: "info" | "violet"; label: string }) {
  const w = 64, h = 26, max = Math.max(1, ...values);
  const d = values.map((v, i) => `${i ? "L" : "M"}${(2 + (i / (values.length - 1)) * (w - 4)).toFixed(1)} ${(h - 3 - (v / max) * (h - 6)).toFixed(1)}`).join(" ");
  return <svg className={cx("ov-spark", tone)} viewBox={`0 0 ${w} ${h}`} width={w} height={h} role="img" aria-label={label}><path d={d} fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

/** A picture of the site's home page when the server has one; its initial otherwise - never a made-up image. */
function SiteThumb({ site, v, down, small }: { site: Site; v: number; down?: boolean; small?: boolean }) {
  const [src, setSrc] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    void siteThumbUrl(site.id).then((u) => { if (alive) setSrc(u); });
    return () => { alive = false; };
  }, [site.id, v]);
  return (
    <span className={cx("site-thumb", small && "small", down && "down", src === undefined && "loading")}>
      {src ? <img src={src} alt="" loading="lazy" decoding="async" /> : <span className="site-thumb-ph"><SiteGlyph name={site.name} size={small ? "sm" : "lg"} />{!small && <small className="mono">{host(site.url)}</small>}</span>}
    </span>
  );
}

/** Where a session opens: an Automation run on its run page, a chat in the chat. */
function sessionHref(j: JobSummary, open: string) {
  return j.origin?.kind === "automation" ? runHref(j.origin.taskId, j.siteId) : `${open}&job=${encodeURIComponent(j.id)}`;
}

function SiteMenu({ site, open, onRefreshThumb, testSpeed, inspect }: { site: Site; open: string; onRefreshThumb: () => void; testSpeed: () => void; inspect?: () => void }) {
  const shell = useShell();
  async function remove() {
    if (!(await confirmAction({ title: `Remove ${site.name}?`, description: <>DORA stops checking <b>{host(site.url)}</b> and forgets its drafts and change history. Nothing on the website itself changes, and you can add it again any time.</>, confirmLabel: "Remove", destructive: true }))) return;
    try { await api.deleteWebSite(site.id); toast.success(`${site.name} removed`); shell.refreshSites(); }
    catch (e) { toast.error((e as Error).message); }
  }
  if (site.kind === "web") return (
    <Menu>
      <MenuTrigger className="icon-btn" aria-label={`More for ${site.name}`}><Icon.More size={16} /></MenuTrigger>
      <MenuContent side="bottom" align="end" sideOffset={6}>
        <MenuItem onSelect={() => navigate(open)}><Lu.ArrowUpRight size={15} />Open full workspace</MenuItem>
        {inspect && <MenuItem onSelect={inspect}><Lu.Clipboard size={15} />Health, traffic &amp; history</MenuItem>}
        <MenuSeparator />
        <MenuItem onSelect={() => window.open(site.url, "_blank", "noopener")}><Lu.ExternalLink size={15} />Open the site</MenuItem>
        <MenuItem onSelect={() => navigate(`${open}&tab=health&layout=split`)}><Lu.Activity size={15} />Health report</MenuItem>
        <MenuItem onSelect={() => navigate(`${open}&tab=browser&layout=split`)}><Lu.AppWindow size={15} />Live preview</MenuItem>
        <MenuItem onSelect={testSpeed}><Lu.Gauge size={15} />Test speed</MenuItem>
        <MenuItem onSelect={onRefreshThumb}><Lu.Image size={15} />Refresh the picture</MenuItem>
        <MenuSeparator />
        <MenuItem onSelect={() => void remove()}><Icon.Trash size={15} />Remove from DORA</MenuItem>
      </MenuContent>
    </Menu>
  );
  return (
    <Menu>
      <MenuTrigger className="icon-btn" aria-label={`More for ${site.name}`}><Icon.More size={16} /></MenuTrigger>
      <MenuContent side="bottom" align="end" sideOffset={6}>
        <MenuItem onSelect={() => navigate(open)}><Lu.ArrowUpRight size={15} />Open full workspace</MenuItem>
        {inspect && <MenuItem onSelect={inspect}><Lu.Clipboard size={15} />Health, traffic &amp; history</MenuItem>}
        <MenuSeparator />
        <MenuItem onSelect={() => navigate(`${open}&tab=health&layout=split`)}><Lu.Activity size={15} />Health report</MenuItem>
        <MenuItem onSelect={() => navigate(`${open}&tab=browser&layout=split`)}><Lu.AppWindow size={15} />Live preview</MenuItem>
        <MenuItem onSelect={() => window.open(site.url, "_blank", "noopener")}><Lu.ExternalLink size={15} />Open the site</MenuItem>
        <MenuItem onSelect={onRefreshThumb}><Lu.Image size={15} />Refresh the picture</MenuItem>
        {!shell.client && <>
          <MenuSeparator />
          <MenuItem onSelect={() => navigate("/autopilot")}><Lu.Sparkles size={15} />Automation</MenuItem>
          <MenuItem onSelect={() => navigate("/chat?view=settings&section=sites")}><Lu.Cog size={15} />Connection settings</MenuItem>
        </>}
      </MenuContent>
    </Menu>
  );
}

type SiteState = { testSpeed: () => void; inspect:()=>void; visits?:number; site: Site; check?: Check; list: JobSummary[]; asking?: JobSummary; working: JobSummary[]; paused?: JobSummary; down: boolean; flagged: boolean; v: number; onRefreshThumb: () => void };

/**
 * One website as a card (the Stitch "Websites" screens): name and address with one status, a line on what is happening
 * now, the picture of its home page, and its counts with the phone speed. Clicking it opens the site's side panel (the
 * chat that needs you first); the picture opens its health report. While a side panel is open the cards shrink to name,
 * status and that line, and the open website is outlined.
 */
function SiteCard({ testSpeed, inspect, site, check, list, asking, working, paused, down, v, onRefreshThumb }: SiteState) {
  const shell = useShell();
  const chat = () => shell.openSitePanel({ siteId: site.id });
  const open = `/?site=${encodeURIComponent(site.id)}`;
  const isOpen = shell.sitePanel?.siteId === site.id;
  const chats = list.filter((j) => !isRun(j) && !isCentral(j));
  const needsYou = list.filter((j) => j.status === "waiting_approval").length;
  const drafts = list.reduce((n, j) => n + (j.changes ?? []).filter((c) => c.status === "draft").length, 0);
  const run = working[0];
  const total = run?.plan?.items.length ?? 0;
  const done = run?.plan ? run.plan.items.filter((i) => i.status === "completed").length : 0;
  const step = total ? `step ${Math.min(done + 1, total)} of ${total}` : "";
  const last = chats[0];
  const phone = check?.phone;
  const state = !check ? "checking" : down ? "down" : asking ? "ask" : run ? "run" : paused ? "paused" : "ok";
  const pill: Record<typeof state, ReactNode> = {
    checking: <><span className="spin" aria-hidden="true" />Checking</>,
    down: <><span className="wc-dot" aria-hidden="true" />Down</>,
    ask: <><span className="wc-dot" aria-hidden="true" />Needs you</>,
    run: <><span className="wc-dot" aria-hidden="true" />Working{working.length > 1 ? <span className="num"> · {working.length}</span> : null}</>,
    paused: <><Icon.Pause size={11} />Paused</>,
    ok: <><span className="wc-dot" aria-hidden="true" />Online{check?.status?.ms ? <span className="num wc-ms"> · {check.status.ms} ms</span> : null}</>,
  };
  const line: ReactNode = down ? <>Not responding<span className="num"> · checked {since(new Date(check?.at ?? Date.now()).toISOString())}</span></>
    : asking ? <>{shell.titleOf(asking)} · waits for your OK</>
    : run ? <>{shell.titleOf(run)}{step && <span className="num"> · {step}</span>}</>
    : paused ? <>{shell.titleOf(paused)} · paused, waiting for you</>
    : last ? <>{shell.titleOf(last)}<span className="num"> · {since(last.updatedAt)}</span></>
    : <>No chats yet · ask DORA anything about it</>;
  return (
    <article className={cx("web-card", state, isOpen && "is-open")} aria-current={isOpen || undefined}
      onClick={(e) => { if (!(e.target as Element).closest("a,button,[role=menuitem],[role=menu]")) chat(); }}>
      <div className="wc-head">
        <span className="wc-mini" aria-hidden="true"><SiteThumb site={site} v={v} down={down} small /></span>
        <button type="button" className="wc-name" onClick={chat} aria-label={`Chat about ${site.name}`}>
          <b>{site.name}</b><small className="mono">{host(site.url)}</small>
        </button>
        <span className={cx("wc-pill", state)}>{pill[state]}</span>
      </div>
      <p className={cx("wc-line", down && "danger")} title={typeof line === "string" ? line : undefined}>{line}</p>
      {run && total > 0 && <span className="wc-bar" role="meter" aria-label={`Steps done on ${site.name}`} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}><span style={{ width: `${Math.max(6, Math.round((done / total) * 100))}%` }} /></span>}
      <button type="button" className="wc-pic" onClick={inspect} aria-label={`View ${site.name} report: health, traffic and history`}>
        <SiteThumb site={site} v={v} down={down} />
        <span className="wc-peek" aria-hidden="true"><Lu.Activity size={14} />Health, traffic &amp; history</span>
      </button>
      <div className="wc-foot">
        <span className="wc-counts">
          <span className="num">{chats.length} chat{chats.length === 1 ? "" : "s"}</span>
          {needsYou > 0 && <span className="num warn">{needsYou} need{needsYou === 1 ? "s" : ""} you</span>}
          {drafts > 0 && <span className="num">{drafts} draft{drafts === 1 ? "" : "s"}</span>}
        </span>
        <span className={cx("wc-speed", speedTone(phone))} title={check?.testing ? "Testing phone speed…" : phone == null ? "Phone speed: not tested" : `Phone speed: ${phone} of 100, ${speedWord(phone).toLowerCase()}`}>
          <Lu.Smartphone size={13} /><b className="num">{check?.testing ? "…" : phone ?? "–"}</b>
        </span>
        <SiteMenu site={site} open={open} onRefreshThumb={onRefreshThumb} testSpeed={testSpeed} inspect={inspect} />
      </div>
    </article>
  );
}

function SiteRow({ testSpeed, inspect, visits, site, check, list, asking, working, paused, down, v, onRefreshThumb }: SiteState) {
  const shell = useShell();
  const chat = () => shell.openSitePanel({ siteId: site.id });
  const open = `/?site=${encodeURIComponent(site.id)}`;
  const last = list[0];
  const st = check?.status;
  return (
    <tr onClick={e=>{if(!(e.target as Element).closest("a,button,[role=menuitem],[role=menu]"))chat()}} className={cx("site-row", down && "down")}>
      <td data-label="Website">
        <button onClick={chat} className="site-name" aria-label={`Chat about ${site.name}`}>
          <SiteThumb site={site} v={v} down={down} small />
          <span className="site-id"><b>{site.name}</b><small className="mono">{host(site.url)}</small></span>
        </button>
      </td>
      <td data-label="Connection">
        {!check ? <span className="cell-muted"><span className="spin" aria-hidden="true" />Checking</span>
          : down ? <span className="net bad"><span className="net-dot" aria-hidden="true" />Can’t reach</span>
          : <span className="net ok" title={[st?.wp && `WordPress ${st.wp}`, st?.php && `PHP ${st.php}`, st?.plugin && `Livecrafts plugin ${st.plugin}`].filter(Boolean).join(" · ")}>
              <span className="net-dot" aria-hidden="true" />Online <span className="num cell-muted">{st?.ms ? `${st.ms} ms` : ""}</span>
              {st?.plugin && <small className="cell-sub mono">plugin {st.plugin}</small>}
            </span>}
      </td>
      <td data-label="Speed"><Speed check={check} /></td>
      <td data-label="Daily visits"><button className="link" onClick={inspect}>{visits?.toLocaleString()??"View report"}</button></td>
      <td data-label="Agent"><AgentCell asking={asking} working={working} paused={paused} /></td>
      <td data-label="Last activity">
        {last ? <a href={sessionHref(last, open)} className="cell-link" title={shell.titleOf(last)}><span className="num">{ago(last.updatedAt)}</span><small className="cell-sub">{shell.titleOf(last)}</small></a>
          : <span className="cell-muted">No chats yet</span>}
      </td>
      <td className="site-acts">
        <a href={open} className="btn sm">Open</a>
        <SiteMenu site={site} open={open} onRefreshThumb={onRefreshThumb} testSpeed={testSpeed} inspect={inspect} />
      </td>
    </tr>
  );
}

const speedTone = (n?: number | null) => n == null ? "none" : n >= 90 ? "good" : n >= 50 ? "fair" : "poor";
const speedWord = (n?: number | null) => ({ good: "Fast", fair: "Average", poor: "Slow", none: "Not tested" })[speedTone(n)];

function Speed({ check }: { check?: Check }) {
  if (!check) return <Skeleton className="cell-skel" />;
  if (check.phone == null && check.desktop == null) return <span className="cell-muted" title={check.speedError}>{check.testing ? "Testing…" : check.speedError ? "Test failed" : "Not tested"}</span>;
  const one = (n: number | null | undefined, d: "Phone" | "Desktop") => (
    <span className={cx("speed", speedTone(n))} title={`${d}: ${speedWord(n)}`}>
      {d === "Phone" ? <Lu.Smartphone size={13} /> : <Lu.Monitor size={13} />}<span className="sr-only">{d}</span>
      <b className="num">{n ?? "–"}</b><small>{speedWord(n)}</small>
    </span>
  );
  return <span className="speed-pair" title={check.speedAt ? `Tested ${ago(check.speedAt)} ago` : undefined}>{one(check.phone, "Phone")}{one(check.desktop, "Desktop")}</span>;
}

/** What the agent is doing on the site this moment: asking, working (step and tool), or nothing. */
function AgentCell({ asking, working, paused }: { asking?: JobSummary; working: JobSummary[]; paused?: JobSummary }) {
  if (asking) return <span className="agent ask"><Lu.CircleAlert size={14} />Needs your OK</span>;
  const j = working[0];
  if (!j && paused) return <span className="agent paused"><Icon.Pause size={13} />Paused<small className="cell-sub">Waiting for you to continue</small></span>;
  if (!j) return <span className="cell-muted agent-idle"><Mark size={14} mono />Agent idle</span>;
  const plan = j.plan;
  const done = plan ? plan.items.filter((i) => i.status === "completed").length : 0;
  const total = plan?.items.length ?? 0;
  const doing: ReactNode = j.activity ? doingLabel(j.activity.tool) : "Thinking";
  return (
    <span className="agent run">
      <span className="agent-line"><span className="spin" aria-hidden="true" />{working.length > 1 ? `${working.length} chats working` : "Working"}{j.runStartedAt && <span className="num cell-muted"> · {elapsed(j.runStartedAt)}</span>}</span>
      <small className="cell-sub">{total ? <span className="num">Step {Math.min(done + 1, total)} of {total} · </span> : null}{doing}</small>
      {total > 0 && <span className="agent-bar" role="meter" aria-label="Steps done" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}><span style={{ width: `${Math.round((done / total) * 100)}%` }} /></span>}
    </span>
  );
}

function SitesSkeleton() {
  return (
    <div className="sites" aria-busy="true" aria-label="Loading websites">
      {[0, 1, 2].map((i) => <div key={i} className="site-skel"><Skeleton className="sk-a" /><Skeleton className="sk-b" /><Skeleton className="sk-c" /></div>)}
    </div>
  );
}
