import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { api, siteThumbUrl } from "./api";
import { Icon, Lu } from "./icons";
import { ReportBar } from "./components/ReportBar";
import { SiteGlyph } from "./components/shell/Shell";
import { humanizeError } from "./components/ErrorNote";
import { doingLabel } from "./components/Messages";
import { useShell } from "./components/shell/ShellContext";
import { elapsed, useTick } from "./components/TaskCard";
import { AppShell } from "./components/shell/AppShell";
import { EmptyState, PageHeader, Segmented, Skeleton, StatTile, Tip, confirmAction, cx, toast } from "./components/ui";
import { useTween } from "./components/ui/hooks";
import { navigate } from "./router";
import { isRun, type JobSummary, type Site } from "./types";
import { runHref } from "./router";
import { useChecks, type Check } from "./siteChecks";
import { SiteReport, Activity, type Traffic } from "./SiteReport";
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

/** What needs a person, across every site: the "Needs your attention" panel. */
interface Need {
  key: string; tone: "warning" | "danger"; kind: "approve" | "escalated" | "failed" | "offline"; title: string; detail?: string; site?: string;
  action: string; go: () => void; alt?: { label: string; go: () => void };
}

type Filter = "all" | "needs" | "working" | "down";
type View = "rows" | "cards" | "list";
const VIEW_KEY = "lc_dash_view";

export default function DashboardPage() {
  const shell = useShell();
  const { jobs, autopilot, loaded, client } = shell;
  const sites = useMemo(() => [...shell.sites, ...shell.webSites], [shell.sites, shell.webSites]);
  const live = useChecks(sites);
  const [filter, setFilter] = useState<Filter>("all");
  const [attOpen, setAttOpen] = useState(false);
  const [view, setView] = useState<View>(() => { const v = localStorage.getItem(VIEW_KEY); return v === "list" || v === "cards" ? v : "rows"; });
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
    for (const j of jobs) if (j.status === "waiting_approval" && !isRun(j)) // runs come in below, from Automation
      out.push({ key: `ok-${j.id}`, tone: "warning", kind: "approve", title: shell.titleOf(j), detail: `${j.pending.length || 1} change${j.pending.length > 1 ? "s" : ""} waiting for your OK`, site: siteName(j.siteId) || "New website", action: "Review", go: () => navigate(chatUrl(j)) });
    for (const e of autopilot?.escalations ?? [])
      out.push({ key: `esc-${e.taskId}-${e.siteId}`, tone: e.severity === "P1" ? "danger" : "warning", kind: "escalated", title: e.title, detail: `${e.severity} · ${humanizeError(e.what).title}`, site: siteName(e.siteId), action: "Open in Support", go: () => navigate("/support"),
        alt: { label: "View run", go: () => navigate(runHref(e.taskId, e.siteId)) } });
    for (const a of autopilot?.approvals ?? [])
      out.push({ key: `apr-${a.taskId}-${a.siteId}`, tone: "warning", kind: "approve", title: a.title, detail: `Automation · ${a.pending} change${a.pending === 1 ? "" : "s"} to approve`, site: siteName(a.siteId), action: "Review", go: () => navigate(runHref(a.taskId, a.siteId)) });
    for (const j of jobs) if ((j.status === "failed" || j.status === "interrupted") && !isRun(j) && Date.now() - Date.parse(j.updatedAt) < DAY)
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
  const builds = jobs.filter((j) => !j.siteId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 4);
  const workingNow = jobs.filter(busy);
  const approvals = needs.filter((n) => n.kind === "approve").length;
  const escalated = autopilot?.escalations.length ?? 0;
  const tested = sites.map((s) => live.get(s.id)?.phone).filter((p): p is number => typeof p === "number");
  const avgPhone = tested.length ? Math.round(tested.reduce((a, b) => a + b, 0) / tested.length) : null;

  // the last day, from the chats themselves: what finished and what it changed
  const since = Date.now() - DAY;
  const doneToday = jobs.filter((j) => j.status === "completed" && Date.parse(j.updatedAt) > since);
  const changesToday = jobs.reduce((n, j) => n + (j.changes ?? []).filter((c) => Date.parse(c.at) > since && !c.revertedAt).length, 0);
  const sitesTouched = new Set(jobs.filter((j) => (j.changes ?? []).some((c) => Date.parse(c.at) > since)).map((j) => j.siteId).filter(Boolean)).size;

  const summary = !loaded ? "Loading your websites…"
    : !sites.length ? (client ? "No website is shared with you yet." : "Connect a WordPress site, add any other website, or have the agent build a new one.")
    : [`${sites.length} website${sites.length === 1 ? "" : "s"}`,
      workingNow.length ? `the agent is working in ${workingNow.length} chat${workingNow.length === 1 ? "" : "s"}` : "the agent is idle",
      needs.length ? `${needs.length} thing${needs.length === 1 ? "" : "s"} need${needs.length === 1 ? "s" : ""} you` : "nothing needs you"].join(" · ");

  const addMenu = !client && (
    <Menu>
      <MenuTrigger className="btn primary"><Lu.Plus size={15} />Add a website<Icon.ChevronDown size={14} /></MenuTrigger>
      <MenuContent side="bottom" align="end" sideOffset={6} className="add-site-menu">
        <MenuItem onSelect={() => shell.openDialog("site")}><Lu.WordPress size={16} /><span className="grow"><b>Connect a WordPress site</b><small>It already exists; install the plugin and sign in</small></span></MenuItem>
        <MenuItem onSelect={() => shell.openDialog("website")}><Lu.Globe size={16} /><span className="grow"><b>Add any website</b><small>Not WordPress; see its uptime and speed</small></span></MenuItem>
        <MenuItem onSelect={() => shell.openChat({})}><Lu.Sparkles size={16} /><span className="grow"><b>Build a new site</b><small>Describe it, or paste a site you like</small></span></MenuItem>
      </MenuContent>
    </Menu>
  );
  const testSpeed = (s: Site) => { api.startSpeed(s.id, s.url, "both").then(() => { toast("Testing speed", { description: "This takes about a minute." }); live.recheckOne(s.id); }).catch((e) => toast.error((e as Error).message)); };
  const refreshThumb = (id: string) => { void siteThumbUrl(id, true).then(() => setThumbV((v) => ({ ...v, [id]: (v[id] ?? 0) + 1 }))); };

  if(inspected) return <AppShell active="dashboard"><SiteReport key={reportId} site={inspected} jobs={bySite.get(reportId)??[]} check={live.get(reportId)} refresh={live.recheck} back={()=>inspect("")} traffic={traffic[reportId]??[]} update={rows=>setTraffic(prev=>({...prev,[reportId]:rows}))}/></AppShell>;
  return (
    <AppShell active="dashboard">
      <div className="page route-enter dash">
        <PageHeader title="Websites" description={<span className="num">{summary}</span>} actions={addMenu} />

        {loaded && sites.length > 0 && (
          <div className="stats-row dash-stats">
            <StatTile label={<><Lu.Monitor size={15} />Websites</>} value={sites.length}
              hint={counts.down ? <span className="tone-text danger">{counts.down} can’t be reached</span> : counts.online === sites.length ? "All online" : `${counts.online} online · checking the rest`} />
            <StatTile label={<><Lu.CircleCheck size={15} />Waiting for your OK</>} value={approvals} tone={approvals ? "warning" : undefined}
              hint={approvals ? "Changes the agent prepared" : "Nothing to approve"} onOpen={approvals ? () => setFilter("needs") : undefined} openLabel="Show the websites that need you" />
            {client ? (
              <StatTile label={<><Lu.Smartphone size={15} />Phone speed</>} value={avgPhone ?? "–"} muted={avgPhone == null}
                hint={avgPhone == null ? "No speed test yet" : `Average of ${tested.length} tested site${tested.length === 1 ? "" : "s"}`} />
            ) : (
              <StatTile label={<><Lu.TriangleAlert size={15} />Escalated</>} value={escalated} tone={escalated ? "danger" : undefined}
                hint={escalated ? "Automation got stuck" : "No stuck runs"} onOpen={escalated ? () => navigate("/support") : undefined} openLabel="Open Support" />
            )}
            <StatTile label={<><Lu.Bot size={15} />Agent working</>} value={workingNow.length} tone={workingNow.length ? "info" : undefined}
              hint={workingNow.length ? `On ${counts.working} website${counts.working === 1 ? "" : "s"}` : "Idle right now"} onOpen={workingNow.length ? shell.openBackground : undefined} openLabel="Show background work" />
          </div>
        )}

        {loaded && sites.length > 0 && (
          <aside className={cx("attention next-steps", needs.length === 0 && "calm")} aria-labelledby="att-title">
            <h2 id="att-title" className="att-title">{needs.length ? <Lu.CircleAlert size={16} /> : <Lu.CircleCheck size={16} />}Needs your attention{needs.length > 0 && <span className="att-count num">{needs.length}</span>}
              {needs.length > 0 && !client && <button type="button" className="btn sm att-agent" onClick={() => shell.openChat({})}><Lu.Bot size={14} />Hand these to the agent</button>}
            </h2>
            {needs.length === 0 ? (
              <p className="att-calm">Nothing right now. Approvals, stopped runs, stuck Automation and sites that can’t be reached show up here.</p>
            ) : (
              <ul className="att-list">
                {needs.slice(0, attOpen ? 6 : 3).map((n) => (
                  <li key={n.key} className={cx("att-item", n.tone)}>
                    <span className="att-ico" aria-hidden="true">{n.kind === "approve" ? <Lu.CircleCheck size={15} /> : n.kind === "offline" ? <Lu.Globe size={15} /> : n.kind === "escalated" ? <Lu.Headset size={15} /> : <Lu.TriangleAlert size={15} />}</span>
                    <div className="att-body">
                      <b className="att-name" title={n.title}>{n.title}</b>
                      <small className="att-meta">{n.site && <span className="att-site">{n.site}</span>}{n.detail}</small>
                      <div className="att-acts">
                        <button type="button" className="btn sm" onClick={n.go}>{n.action}</button>
                        {n.alt && <button type="button" className="btn ghost sm" onClick={n.alt.go}>{n.alt.label}</button>}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {needs.length > 3 && !attOpen && <button type="button" className="att-more num" onClick={() => setAttOpen(true)}>Show {Math.min(needs.length, 6) - 3} more</button>}
            {needs.length > 6 && attOpen && <button type="button" className="att-more num" onClick={() => setFilter("needs")}>And {needs.length - 6} more · show these websites</button>}
          </aside>
        )}

        {!loaded ? <SitesSkeleton /> : !sites.length ? (
          <EmptyState icon={<Lu.Globe size={22} />} title={client ? "No website yet" : "Your first website"}
            description={client ? "Your team gives you access to a site; it shows here once they do." : "Connect a WordPress site you already have, or describe a new one and the agent builds it."}
            action={!client && <div className="dash-empty-acts">
              <button type="button" className="btn" onClick={() => shell.openDialog("site")}><Lu.WordPress size={15} />Connect a WordPress site</button>
              <button type="button" className="btn" onClick={() => shell.openDialog("website")}><Lu.Globe size={15} />Add any website</button>
              <button type="button" className="btn primary" onClick={() => shell.openChat({})}><Lu.Sparkles size={15} />Build a new site</button>
            </div>} />
        ) : (
          <div className="dash-grid">
            <section className="sites" aria-label="All websites">
              <div className="sites-bar">
                <Segmented aria-label="Show" size="sm" value={filter} onValueChange={(v) => setFilter(v as Filter)}
                  items={[
                    { value: "all", label: `All ${sites.length}` },
                    { value: "needs", label: `Needs you ${counts.needs}` },
                    { value: "working", label: `Working ${counts.working}` },
                    ...(counts.down ? [{ value: "down", label: `Offline ${counts.down}` }] : []),
                  ]} />
                {<input className="input sites-search" type="search" placeholder="Find a website" aria-label="Find a website" value={q} onChange={(e) => setQ(e.target.value)} />}
                <span className="grow" />
                <Tip content="Check every site's connection and speed again">
                  <button type="button" className="icon-btn" aria-label="Check every site again" onClick={live.recheck}><Lu.RefreshCw size={15} /></button>
                </Tip>
                <Segmented aria-label="View" size="sm" value={view} onValueChange={(v) => pickView(v as View)}
                  items={[{ value: "rows", label: <><Lu.Rows size={15} /><span className="sr-only">Rows</span></>, title: "Rows" }, { value: "cards", label: <><Lu.LayoutGrid size={15} /><span className="sr-only">Cards</span></>, title: "Cards" }, { value: "list", label: <><Icon.List size={15} /><span className="sr-only">List</span></>, title: "List" }]} />
              </div>
              {view !== "list" ? (
                <div className={cx("site-cards", view === "rows" && "rows")}>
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

            <Activity jobs={jobs.filter(j=>siteName(j.siteId)).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).slice(0,6)} />
          </div>
        )}

        {builds.length > 0 && (
          <section className="builds" aria-labelledby="builds-title">
            <h2 id="builds-title" className="dash-h2">New websites in progress</h2>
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

        {loaded && sites.length > 0 && (
          <ReportBar icon={<Lu.Clipboard size={17} />} title="Last 24 hours"
            tone={autopilot && (autopilot.digest.counts.failed > 0) ? "warning" : undefined}
            actions={<>
              {autopilot && !client && <button type="button" className="btn sm" onClick={() => { void navigator.clipboard.writeText(autopilot.digest.text).then(() => toast.success("Report copied")); }}><Lu.Copy size={14} />Copy report</button>}
              {!client && <a className="btn sm" href="/autopilot">Automation<Lu.ArrowRight size={14} /></a>}
            </>}>
            The agent finished <b className="num">{doneToday.length}</b> chat{doneToday.length === 1 ? "" : "s"} and made <b className="num">{changesToday}</b> change{changesToday === 1 ? "" : "s"}{sitesTouched ? <> on <span className="num">{sitesTouched}</span> website{sitesTouched === 1 ? "" : "s"}</> : ""}.
            {autopilot && !client && <> Automation: <span className="num">{autopilot.digest.counts.done}</span> done, <span className="num">{autopilot.digest.counts.review}</span> for review, <span className="num">{autopilot.digest.counts.failed}</span> failed{autopilot.digest.counts.running ? <>, <span className="num">{autopilot.digest.counts.running}</span> running</> : ""}.</>}
          </ReportBar>
        )}
      </div>
    </AppShell>
  );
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

function SiteMenu({ site, open, onRefreshThumb, testSpeed }: { site: Site; open: string; onRefreshThumb: () => void; testSpeed: () => void }) {
  const shell = useShell();
  async function remove() {
    if (!(await confirmAction({ title: `Remove ${site.name}?`, description: <>DORA stops checking <b>{host(site.url)}</b>. Nothing on the website itself changes, and you can add it again any time.</>, confirmLabel: "Remove", destructive: true }))) return;
    try { await api.deleteWebSite(site.id); toast.success(`${site.name} removed`); shell.refreshSites(); }
    catch (e) { toast.error((e as Error).message); }
  }
  if (site.kind === "web") return (
    <Menu>
      <MenuTrigger className="icon-btn" aria-label={`More for ${site.name}`}><Icon.More size={16} /></MenuTrigger>
      <MenuContent side="bottom" align="end" sideOffset={6}>
        <MenuItem onSelect={() => window.open(site.url, "_blank", "noopener")}><Lu.ExternalLink size={15} />Open the site</MenuItem>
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

/** One website as a card: its picture, whether it answers, how fast it is on a phone, and what the agent is doing. */
function SiteCard({ testSpeed, inspect, site, check, list, asking, working, paused, down, v, onRefreshThumb }: SiteState) {
  const shell = useShell();
  const open = `/?site=${encodeURIComponent(site.id)}`;
  const last = list[0];
  const st = check?.status;
  return (
    <article onClick={e=>{if(!(e.target as Element).closest("a,button,[role=menuitem],[role=menu]"))inspect()}} className={cx("site-card", down && "down", asking && "ask")}>
      <button type="button" onClick={inspect} className="site-card-pic" aria-label={`View ${site.name} report`}>
        <SiteThumb site={site} v={v} down={down} />
        <span className="site-card-peek" aria-hidden="true"><Lu.Activity size={14} />Health, traffic &amp; history</span>
        <span className={cx("site-chip", !check ? "wait" : down ? "bad" : "ok")}>
          {!check ? <><span className="spin" aria-hidden="true" />Checking</> : down ? <><span className="net-dot" aria-hidden="true" />Can’t reach</> : <><span className="net-dot" aria-hidden="true" />Online{st?.ms ? <span className="num"> · {st.ms} ms</span> : null}</>}
        </span>
      </button>
      {site.kind === "web" ? <a href={site.url} target="_blank" rel="noreferrer" className="btn sm site-card-open">Visit site</a> : <a href={asking ? sessionHref(asking, open) : open} className={cx("btn sm site-card-open", asking && "primary")}>{asking ? "Review" : "Open site"}</a>}
      <div className="site-card-body">
        <div className="site-card-head">
          <button onClick={inspect} className="site-card-name">
            <b>{site.name}</b>
            <small>{host(site.url)}<span aria-hidden="true"> · </span>{last ? <span className="num" title={shell.titleOf(last)}>{ago(last.updatedAt)} ago</span> : site.kind === "web" ? "Not WordPress" : "No chats yet"}</small>
          </button>
          <SiteMenu site={site} open={open} onRefreshThumb={onRefreshThumb} testSpeed={testSpeed} />
        </div>
        <SpeedPair check={check} />
        {(asking || working.length > 0 || paused) && <div className="site-card-agent"><AgentCell asking={asking} working={working} paused={paused} /></div>}
      </div>
    </article>
  );
}

function SiteRow({ testSpeed, inspect, visits, site, check, list, asking, working, paused, down, v, onRefreshThumb }: SiteState) {
  const shell = useShell();
  const open = `/?site=${encodeURIComponent(site.id)}`;
  const last = list[0];
  const st = check?.status;
  return (
    <tr onClick={e=>{if(!(e.target as Element).closest("a,button,[role=menuitem],[role=menu]"))inspect()}} className={cx("site-row", down && "down")}>
      <td data-label="Website">
        <button onClick={inspect} className="site-name">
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
      <td data-label="Agent">{site.kind === "web" ? <span className="cell-muted">Not WordPress</span> : <AgentCell asking={asking} working={working} paused={paused} />}</td>
      <td data-label="Last activity">
        {last ? <a href={sessionHref(last, open)} className="cell-link" title={shell.titleOf(last)}><span className="num">{ago(last.updatedAt)}</span><small className="cell-sub">{shell.titleOf(last)}</small></a>
          : <span className="cell-muted">{site.kind === "web" ? "–" : "No chats yet"}</span>}
      </td>
      <td className="site-acts">
        {site.kind === "web" ? <a href={site.url} target="_blank" rel="noreferrer" className="btn sm">Visit</a> : <a href={open} className="btn sm">Open</a>}
        <SiteMenu site={site} open={open} onRefreshThumb={onRefreshThumb} testSpeed={testSpeed} />
      </td>
    </tr>
  );
}

const speedTone = (n?: number | null) => n == null ? "none" : n >= 90 ? "good" : n >= 50 ? "fair" : "poor";
const speedWord = (n?: number | null) => ({ good: "Fast", fair: "Average", poor: "Slow", none: "Not tested" })[speedTone(n)];

/** A speed score as a small gauge: the arc and the number count up together; colour plus a word say how it did. */
function SpeedRing({ check, device = "phone", compact }: { check?: Check; device?: "phone" | "desktop"; compact?: boolean }) {
  const p = device === "phone" ? check?.phone : check?.desktop;
  const shown = useTween(p ?? 0, 900);
  const label = device === "phone" ? "Phone speed" : "Desktop speed";
  if (!check) return compact ? <Skeleton className="speed-ring-skel sm" /> : <><Skeleton className="speed-ring-skel" /><span className="speed-ring-text"><dt>{label}</dt><dd><Skeleton className="cell-skel" /></dd></span></>;
  const tone = speedTone(p), word = speedWord(p);
  const R = 17, C = 2 * Math.PI * R;
  return (
    <>
      <span className={cx("speed-ring", tone, compact && "sm")} role="img" aria-label={p == null ? `${label} not tested` : `${label} ${p} out of 100, ${word.toLowerCase()}`}
        title={`${label}: ${word}` + (check.speedAt ? ` · tested ${ago(check.speedAt)} ago` : "")}>
        <svg viewBox="0 0 44 44" aria-hidden="true">
          <circle className="speed-ring-track" cx="22" cy="22" r={R} />
          {p != null && <circle className="speed-ring-arc" cx="22" cy="22" r={R} strokeDasharray={C} strokeDashoffset={C * (1 - shown / 100)} />}
        </svg>
        <b className={cx("num", p != null && p >= 100 && "wide")} aria-hidden="true">{p == null ? "–" : Math.round(shown)}</b>
      </span>
      {!compact && <span className="speed-ring-text">
        <dt>{label}</dt>
        <dd><span className={cx("speed-word", tone)}>{word}</span></dd>
      </span>}
    </>
  );
}

/** Phone and desktop speed side by side on a tile, each with its device icon and word. */
function SpeedPair({ check }: { check?: Check }) {
  return (
    <div className="site-speeds">
      {(["phone", "desktop"] as const).map((d) => {
        const n = d === "phone" ? check?.phone : check?.desktop;
        return (
          <div key={d} className="site-speed">
            <SpeedRing check={check} device={d} compact />
            <span className="site-speed-text">
              <small>{d === "phone" ? <Lu.Smartphone size={12} /> : <Lu.Monitor size={12} />}{d === "phone" ? "Phone" : "Desktop"}</small>
              {check ? <b className={cx("speed-tone", speedTone(n))} title={n == null ? check.speedError : undefined}>{check.testing ? "Testing…" : n == null && check.speedError ? "Test failed" : speedWord(n)}</b> : <Skeleton className="cell-skel" />}
            </span>
          </div>
        );
      })}
    </div>
  );
}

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
  if (!j) return <span className="cell-muted agent-idle"><Lu.Bot size={14} />Agent idle</span>;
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
