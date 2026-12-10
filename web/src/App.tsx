import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PausedBar, type PauseKind } from "./components/PausedBar";
import { ApiError, api, buildTimeline, followJob, getToken, lastStatus, ledgerFrom, setToken } from "./api";
import { SignIn } from "./components/SignIn";
import { InstructionsDialog, PasswordDialog } from "./components/AccountDialogs";
import { ProjectDialog } from "./components/ProjectDialog";
import { JiraDialog } from "./components/JiraDialog";
import { DocumentsDialog } from "./components/DocumentsDialog";
import { ChangesPanel, type PanelTab } from "./components/ChangesPanel";
import { Composer, type Context } from "./components/Composer";
import { BlogDialog } from "./components/BlogDialog";
import { IntegrationsDialog, SiteDialog, TokenDialog } from "./components/Dialogs";
import { Transcript } from "./components/Messages";
import { Sidebar } from "./components/Sidebar";
import { SitesDialog } from "./components/SitesDialog";
import { ApprovalModePicker } from "./components/RequestChanges";
import { ModelPicker, shortLabel } from "./components/ModelPicker";
import { Icon } from "./icons";
import type { SpeedRunSummary } from "./speed";
import type { AccountInfo, Project, ApprovalMode, BackgroundLogEntry, BrowserFrame, ChangeRecord, JobEvent, JobSummary, Site, SubagentRun, TerminalEntry } from "./types";
import { WRITE_TOOLS, groupRequests, prefs, titleOf, writeCount, type RequestGroup } from "./util";

const params = new URLSearchParams(location.search);
const wide = () => window.innerWidth > 800;
const STATUS_TEXT: Record<string, string> = {
  idle: "Ready", queued: "Starting…", running: "Working…", waiting_approval: "Waiting for your approval", paused: "Paused",
  completed: "Done", failed: "Failed", interrupted: "Interrupted",
};

export default function App() {
  const [health, setHealth] = useState<{ model: string; authRequired: boolean; fullAccess?: boolean; themeWrites?: boolean; allowCli?: boolean; fullAccessSource?: "env" | "saved" | "default" } | null>(null);
  const [sites, setSites] = useState<Site[]>([]);
  const [siteId, setSiteId] = useState<string>(params.get("site") ?? localStorage.getItem("lc_site") ?? "");
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [jobId, setJobId] = useState<string>(params.get("job") ?? "");
  const [events, setEvents] = useState<JobEvent[]>([]);
  const [live, setLive] = useState(true);
  const [dialog, setDialog] = useState<"" | "site" | "sites" | "token" | "integrations" | "instructions" | "password" | "jira">("");
  // Signed in with an account (or the root key): who, and what they may see. null until known.
  const [me, setMe] = useState<{ root: boolean; account: AccountInfo | null } | null>(null);
  const [signIn, setSignIn] = useState<string | null>(null);
  // Projects: workspaces on a site, each with its own sessions. The open project decides the site.
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<string>(params.get("project") ?? localStorage.getItem("lc_project") ?? "");
  const [projectDialog, setProjectDialog] = useState<"" | "new" | string>("");
  const [docsFor, setDocsFor] = useState("");
  const [mode, setMode] = useState<ApprovalMode>(() => (localStorage.getItem("lc_mode") as ApprovalMode) || "auto");
  // Whether the assistant may offer a choice of layouts. "Don't ask me again" writes this, and it is sent with every
  // message, so the backend does not even hand the model the tool. Kept per browser, like the approval mode.
  // Read at send time, not from state: "Don't ask me again" sends its message in the same tick that turns the
  // setting off, and a state update is not visible yet - that first message would still have carried the old value.
  const layoutPickerOn = () => localStorage.getItem("lc_layout_picker") !== "off";
  const neverAskLayout = () => localStorage.setItem("lc_layout_picker", "off");
  // Which model answers: "" = the backend default (or the site's own, set in WordPress). Remembered per browser.
  const [pick, setPick] = useState<string>(() => localStorage.getItem("lc_model") ?? "");
  const [panelTab, setPanelTab] = useState<PanelTab>(() => {
    const raw = localStorage.getItem("lc_tab");
    return raw === "changes" || raw === "terminal" ? raw : "browser";
  });
  const [theme, setTheme] = useState<"dark" | "light">(() => (localStorage.getItem("lc_theme") === "light" ? "light" : "dark"));
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem("lc_theme", theme); } catch { /* ignore */ }
  }, [theme]);
  const [hostingerOk, setHostingerOk] = useState(false);
  const [baseLedger, setBaseLedger] = useState<ChangeRecord[]>([]);
  const [navigate, setNavigate] = useState<{ url: string; n: number } | undefined>();
  const [liveFrameSignal, setLiveFrameSignal] = useState(0);
  const [backgroundJobs, setBackgroundJobs] = useState<JobSummary[]>([]);
  const [speedRuns, setSpeedRuns] = useState<SpeedRunSummary[]>([]);
  const [tokenReason, setTokenReason] = useState<string | undefined>();
  const [navOpen, setNavOpen] = useState(wide());
  const [panelOpen, setPanelOpen] = useState(window.innerWidth >= 1150);
  const [panelExpanded, setPanelExpanded] = useState(false);
  const [panelWidth, setPanelWidth] = useState<number>(() => Number(localStorage.getItem("lc_panel_w") || 0));
  const [answering, setAnswering] = useState(false);
  const [problem, setProblem] = useState("");
  const [toast, setToast] = useState("");
  const [kebab, setKebab] = useState(false);
  const [draft, setDraft] = useState<{ text: string; n: number } | undefined>();
  const [titles, setTitles] = useState(prefs.titles());
  const [pinned, setPinned] = useState(prefs.pins());
  const [ctx, setCtx] = useState<Context>({ pageUrl: params.get("page") ?? undefined, selectedTarget: params.get("target") ?? undefined });
  const kebabRef = useRef<HTMLDivElement>(null);

  const say = useCallback((t: string) => { setToast(t); setTimeout(() => setToast(""), 1800); }, []);
  const guard = useCallback((e: unknown) => {
    if (e instanceof ApiError && e.status === 401) { const had = !!getToken(); setToken(""); setSignIn(had ? "Your sign-in has ended. Sign in again." : ""); }
    else setProblem((e as Error).message);
  }, []);
  const refreshJobs = useCallback(() => {
    api.jobs().then(setJobs).catch(() => {});
    api.backgroundTasks().then((r) => { setBackgroundJobs(r.jobs ?? []); setSpeedRuns(r.speedRuns ?? []); }).catch(() => {});
  }, []);
  const refreshProjects = useCallback(() => { api.projects().then(setProjects).catch(() => {}); }, []);
  const refreshSites = useCallback(() => {
    api.sites().then(setSites).catch(() => {});
    refreshProjects();
    api.integrations().then((r) => setHostingerOk(r.hostinger.connected)).catch(() => {});
  }, []);

  useEffect(() => {
    api.health().then((h) => { setHealth(h); if (h.authRequired && !getToken()) setSignIn(""); }).catch((e) => setProblem("Cannot reach the backend: " + e.message));
    api.me().then(setMe).catch(() => {});
    api.sites().then((s) => { setSites(s); setSiteId((cur) => (s.some((x) => x.id === cur) ? cur : s[0]?.id ?? "")); }).catch(guard);
    refreshJobs();
    refreshProjects();
    api.integrations().then((r) => setHostingerOk(r.hostinger.connected)).catch(() => {});
    const t = setInterval(() => { refreshJobs(); refreshProjects(); }, 5000);
    return () => clearInterval(t);
  }, [guard, refreshJobs, refreshProjects]);

  // The open project: the one remembered, else the site's own project, else the first. Its site is the site.
  useEffect(() => {
    if (!projects.length) return;
    const cur = projects.find((p) => p.id === projectId) ?? projects.find((p) => p.siteId === siteId && p.isDefault) ?? projects[0];
    if (cur.id !== projectId) setProjectId(cur.id);
    if (cur.siteId !== siteId) setSiteId(cur.siteId);
  }, [projects, projectId, siteId]);
  useEffect(() => { if (projectId) localStorage.setItem("lc_project", projectId); }, [projectId]);

  useEffect(() => { if (siteId) localStorage.setItem("lc_site", siteId); }, [siteId]);
  useEffect(() => { try { localStorage.setItem("lc_tab", panelTab); } catch { /* ignore */ } }, [panelTab]);

  useEffect(() => {
    setEvents([]); setBaseLedger([]);
    if (!jobId) return;
    api.job(jobId).then((j) => { setBaseLedger(j.changes ?? []); if (j.approvalMode) setMode(j.approvalMode); }).catch(() => {});
    return followJob(jobId, (e) => {
      setEvents((cur) => [...cur, e]);
      if (e.type === "status") refreshJobs();
      if (e.type === "browser_frame" && Date.now() - Date.parse(e.ts) < 15_000) {
        setPanelTab("browser");
        setLiveFrameSignal(Date.now());
        if (window.innerWidth > 1100) setPanelOpen(true);
      }
      // A change just landed on the live site: show it in the preview (not when an old chat is replayed).
      if (e.type === "tool_end" && e.data.ok && WRITE_TOOLS.includes(String(e.data.tool)) && Date.now() - Date.parse(e.ts) < 15_000) {
        setPanelTab("browser"); if (window.innerWidth > 1100) setPanelOpen(true);
        // a new page/post: show that page in the preview
        if ((e.data.tool === "create_page" || e.data.tool === "create_post" || e.data.tool === "create_blog_post") && e.data.ui?.link) setNavigate({ url: String(e.data.ui.link), n: Date.now() });
      }
    }, setLive);
  }, [jobId, refreshJobs]);

  useEffect(() => {
    if (!kebab) return;
    const close = (e: MouseEvent) => { if (!kebabRef.current?.contains(e.target as Node)) setKebab(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [kebab]);

  const site = sites.find((s) => s.id === siteId);
  const project = projects.find((p) => p.id === projectId);
  const job = jobs.find((j) => j.id === jobId);
  const status = jobId ? lastStatus(events) : "idle";
  const timeline = useMemo(() => buildTimeline(events), [events]);
  const ledger = useMemo(() => ledgerFrom(baseLedger, events), [baseLedger, events]);
  const groups = useMemo(() => groupRequests(timeline, ledger, status === "queued" || status === "running"), [timeline, ledger, status]);
  const changeCount = groups.filter((g) => g.changes.length).length;
  const reloadKey = useMemo(() => writeCount(timeline) + events.filter((e) => e.type === "change_update").length, [timeline, events]);
  const browserFrames = useMemo<BrowserFrame[]>(() => {
    const out: BrowserFrame[] = [];
    for (const e of events) {
      if (e.type === "browser_frame" && typeof e.data.screenshotId === "string") {
        out.push({
          seq: e.seq,
          ts: e.ts,
          screenshotId: e.data.screenshotId,
          url: String(e.data.url ?? ""),
          title: e.data.title ? String(e.data.title) : undefined,
          viewport: e.data.viewport,
          scrollY: typeof e.data.scrollY === "number" ? e.data.scrollY : undefined,
          scrollHeight: typeof e.data.scrollHeight === "number" ? e.data.scrollHeight : undefined,
          action: e.data.action,
          click: e.data.click,
          label: e.data.label ? String(e.data.label) : undefined,
          device: e.data.device ? String(e.data.device) : undefined,
          liveViewUrl: e.data.liveViewUrl ? String(e.data.liveViewUrl) : undefined,
        });
      }
    }
    return out;
  }, [events]);
  const subagents = useMemo<SubagentRun[]>(() => {
    const map = new Map<string, SubagentRun>();
    for (const e of events) {
      if (e.type === "subagent_start" && e.data.subagentId) {
        map.set(String(e.data.subagentId), {
          subagentId: String(e.data.subagentId),
          role: String(e.data.role ?? "Subagent"),
          kind: String(e.data.kind ?? "research"),
          prompt: e.data.prompt ? String(e.data.prompt) : undefined,
          status: "running",
          logs: [],
        });
      } else if (e.type === "subagent_log" && e.data.subagentId) {
        const id = String(e.data.subagentId);
        const cur = map.get(id);
        if (cur) {
          cur.logs = [...(cur.logs ?? []), {
            ts: e.ts,
            level: String(e.data.level ?? "info"),
            tool: e.data.tool ? String(e.data.tool) : undefined,
            message: String(e.data.message ?? ""),
            ms: typeof e.data.ms === "number" ? e.data.ms : undefined,
          }];
        }
      } else if (e.type === "subagent_end" && e.data.subagentId) {
        const id = String(e.data.subagentId);
        const prev = map.get(id);
        map.set(id, {
          subagentId: id,
          role: String(e.data.role ?? prev?.role ?? "Subagent"),
          kind: String(e.data.kind ?? prev?.kind ?? "research"),
          prompt: prev?.prompt,
          status: e.data.status === "failed" ? "failed" : "completed",
          summary: e.data.summary ? String(e.data.summary) : undefined,
          ms: typeof e.data.ms === "number" ? e.data.ms : undefined,
          toolsUsed: Array.isArray(e.data.toolsUsed) ? e.data.toolsUsed : undefined,
          logs: prev?.logs ?? [],
          error: e.data.error ? String(e.data.error) : undefined,
        });
      }
    }
    return [...map.values()];
  }, [events]);
  const bgLogs = useMemo<BackgroundLogEntry[]>(() => {
    const out: BackgroundLogEntry[] = [];
    for (const e of events) {
      if (e.type === "bg_log") {
        out.push({ seq: e.seq, ts: e.ts, level: String(e.data.level ?? "info"), message: String(e.data.message ?? "") });
      }
    }
    return out;
  }, [events]);
  const terminal = useMemo<TerminalEntry[]>(() => {
    const out: TerminalEntry[] = [];
    for (const e of events) {
      if (e.type === "terminal_output") {
        out.push({
          seq: e.seq,
          ts: e.ts,
          tool: String(e.data.tool ?? "run_command"),
          command: String(e.data.command ?? ""),
          exitCode: Number(e.data.exitCode ?? 0),
          cwd: e.data.cwd ? String(e.data.cwd) : undefined,
          stdout: String(e.data.stdout ?? ""),
          stderr: String(e.data.stderr ?? ""),
        });
      }
    }
    return out;
  }, [events]);
  const togglePanel = (t: PanelTab) => { if (panelOpen && panelTab === t) setPanelOpen(false); else { setPanelTab(t); setPanelOpen(true); } };
  const working = status === "queued" || status === "running";
  const waiting = status === "waiting_approval";
  const paused = status === "paused";
  const [pauseKind, setPauseKind] = useState<PauseKind>("note");
  const [stopping, setStopping] = useState(false);
  useEffect(() => { if (!working) setStopping(false); if (paused) setPauseKind("note"); }, [working, paused]);
  const stop = () => { setStopping(true); api.stop(jobId).catch((e) => { setStopping(false); guard(e); }); };
  const cont = () => api.resume(jobId).catch(guard);
  const model = pick ? shortLabel(pick) : project?.model ? shortLabel(project.model) : health?.model ?? "model";
  const choose = (id: string) => { setPick(id); if (id) localStorage.setItem("lc_model", id); else localStorage.removeItem("lc_model"); };
  const title = job ? titleOf(job, titles) : "New chat";

  async function send(prompt: string, fileIds: string[]) {
    setProblem("");
    if (!siteId) { setDialog("site"); return; }
    try {
      const args = { prompt, fileIds, pageUrl: ctx.pageUrl, selectedTarget: ctx.selectedTarget, approvalMode: mode, ...(layoutPickerOn() ? {} : { layoutPicker: false }), ...(pick ? { model: pick } : {}) };
      if (jobId && paused) await api.message(jobId, { ...args, kind: pauseKind });
      else if (jobId && (status === "completed" || status === "failed")) await api.message(jobId, args);
      else { const j = await api.createJob(siteId, { ...args, projectId: project?.siteId === siteId ? projectId : undefined }); setJobId(j.id); }
      refreshJobs();
    } catch (e) { guard(e); throw e; }
  }
  /** A blog post always starts its own chat. */
  const [blogOpen, setBlogOpen] = useState(false);
  async function startBlog(prompt: string, fileIds: string[]) {
    setProblem("");
    try { const j = await api.createJob(siteId, { prompt, fileIds, approvalMode: mode, projectId: project?.siteId === siteId ? projectId : undefined }); setJobId(j.id); refreshJobs(); }
    catch (e) { guard(e); throw e; }
  }
  async function answer(approvalId: string, approved: boolean, reason?: string) {
    setAnswering(true); setProblem("");
    try { await api.approve(jobId, approvalId, approved, reason); } catch (e) { guard(e); } finally { setAnswering(false); }
  }
  async function revert(g: RequestGroup) {
    setProblem(""); // confirmed inline in the Changes card
    try { const r = await api.revertRequest(jobId, g.requestId); say(`Reverted ${r.reverted} change${r.reverted === 1 ? "" : "s"}`); setPanelTab("browser"); }
    catch (e) { guard(e); }
  }
  async function changeMode(m: ApprovalMode) {
    setMode(m);
    try { localStorage.setItem("lc_mode", m); } catch { /* ignore */ }
    if (jobId) await api.setApprovalMode(jobId, m).catch(guard);
    say(m === "auto" ? "Auto: changes run without asking" : m === "every" ? "Approve every change" : "One approval per request");
  }
  async function toggleFullAccess(next: boolean) {
    try {
      const r = await api.setFullAccess(next);
      setHealth((cur) => (cur ? { ...cur, fullAccess: r.enabled, themeWrites: r.themeWrites, allowCli: r.allowCli, fullAccessSource: r.source } : cur));
      if (r.enabled && mode !== "auto") await changeMode("auto");
      else if (!r.enabled && mode === "auto") await changeMode("request");
      say(r.enabled ? "Full access ON (Safe mode disabled, Auto mode active)" : "Safe mode restored");
    } catch (e) { guard(e); }
  }
  const openInPreview = (url: string) => { setPanelTab("browser"); setPanelOpen(true); setNavigate({ url, n: Date.now() }); };
  const copy = (t: string) => { navigator.clipboard?.writeText(t).then(() => say("Copied"), () => say("Copy failed")); };
  /** Open a project: its site, its default approval mode, and no session yet (the welcome of that project). */
  const openProject = (id: string, keepJob = false) => {
    const p = projects.find((x) => x.id === id);
    if (!p) return;
    setProjectId(p.id); setSiteId(p.siteId);
    if (p.approvalMode && !keepJob) setMode(p.approvalMode);
    if (!keepJob) setJobId("");
  };
  const openJob = (id: string) => {
    const j = jobs.find((x) => x.id === id);
    if (j && j.projectId !== projectId) openProject(j.projectId, true);
    setJobId(id); if (!wide()) setNavOpen(false);
  };
  const newChat = () => { setJobId(""); if (project?.approvalMode) setMode(project.approvalMode); if (!wide()) setNavOpen(false); };
  const newSessionIn = (id: string) => { openProject(id); if (!wide()) setNavOpen(false); };

  const welcome = (
    <div className="welcome">
      <div className="orb"><Icon.Sparkle size={30} /></div>
      <h1>{site ? (project && !project.isDefault ? project.name : "What should we change today?") : "Connect a site to get started"}</h1>
      <p className="muted">{site ? `${project && !project.isDefault && project.description ? project.description + " - " : ""}Describe the change in plain words. I’ll show exactly what will happen on ${site.name} and wait for your approval before anything is written.` : "Add a WordPress site that has the Livecrafts plugin installed."}</p>
      {!site && <button className="btn primary" onClick={() => setDialog("site")}>Connect a site</button>}
      {site && (
        <div className="suggest">
          <button onClick={() => void send("Show me everything I can edit on the home page.", [])}><Icon.List size={15} /> What can I edit on the home page?</button>
          <button onClick={() => void send("List the pages of this site.", [])}><Icon.Globe size={15} /> List the pages of this site</button>
        </div>
      )}
    </div>
  );

  if (signIn !== null) return <SignIn reason={signIn || undefined} />;
  const signOut = async () => { await api.logout().catch(() => {}); setToken(""); location.reload(); };

  return (
    <div className="shell">
      <div
        className={`app ${navOpen ? "nav-open" : ""} ${panelOpen ? "panel-open" : ""} ${panelOpen && panelTab === "browser" ? "panel-wide" : ""} ${panelOpen && panelExpanded ? "panel-expanded" : ""}`}
        style={panelOpen && panelTab === "browser" && !panelExpanded && panelWidth ? ({ "--panel-w": `${panelWidth}px` } as React.CSSProperties) : undefined}
      >
        {navOpen && !wide() && <div className="scrim" onClick={() => setNavOpen(false)} />}
        {navOpen && (
          <Sidebar sites={sites} site={site} jobs={jobs} jobId={jobId} titles={titles} pinned={pinned} model={model}
            fullAccess={health?.fullAccess} fullAccessSource={health?.fullAccessSource} approvalMode={mode} onToggleFullAccess={(next) => void toggleFullAccess(next)}
            onSelectSite={(id) => { const p = projects.find((x) => x.siteId === id && x.isDefault); if (p) openProject(p.id); else { setSiteId(id); setJobId(""); } }} onAddSite={() => setDialog("site")} onManageSites={() => setDialog("sites")} onToken={() => { setTokenReason(undefined); setDialog("token"); }} hostingerOk={hostingerOk} onIntegrations={() => setDialog("integrations")}
            onSelectJob={openJob} onNewChat={newChat} onTogglePin={(id) => setPinned(prefs.togglePin(id))} onHide={() => setNavOpen(false)}
            projects={projects} projectId={projectId} onSelectProject={(id) => openProject(id, id === projectId)} onNewSession={newSessionIn}
            onNewProject={() => setProjectDialog("new")} onProjectSettings={(id) => setProjectDialog(id)} onProjectDocuments={setDocsFor}
            me={me} onJira={() => setDialog("jira")} onInstructions={() => setDialog("instructions")} onPassword={() => setDialog("password")} onSignOut={() => void signOut()} />
        )}

        <main className="main">
          <header className="topbar">
            {!navOpen && <button className="ghost-icon" onClick={() => setNavOpen(true)} aria-label="Show sidebar"><Icon.Sidebar size={19} /></button>}
            <div className="top-title" title={title}>{title}</div>
            <span className={`pill ${status}`}>{working && <span className="spin" />}{STATUS_TEXT[status] ?? status}</span>
            {!live && jobId && <span className="pill warn">Reconnecting…</span>}
            {(status === "failed" || status === "interrupted") && <button className="pillbtn" onClick={() => api.resume(jobId).catch(guard)}><Icon.Retry size={15} /> Resume</button>}
            <span className="grow" />
            <button className="pillbtn" onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))} title="Toggle Dark / Light IDE theme">{theme === "dark" ? "Light" : "Dark"}</button>
            <button className={`pillbtn ${panelOpen && panelTab === "browser" ? "on" : ""}`} disabled={!site} onClick={() => togglePanel("browser")} title="Live Playwright Browser & Site Preview"><Icon.Globe size={15} /> <span className="lbl">Browser</span></button>
            <button className="pillbtn" disabled={!jobId} onClick={() => { copy(`${location.origin}${location.pathname}?site=${siteId}&job=${jobId}`); }}><Icon.Share size={15} /> <span className="lbl">Share</span></button>
            <button className={`pillbtn ${panelOpen && panelTab === "changes" ? "on" : ""}`} onClick={() => togglePanel("changes")} title="Changes made in this chat"><Icon.List size={15} /> <span className="lbl">Changes</span>{changeCount > 0 && <span className="count">{changeCount}</span>}</button>
            <div className="kebab-wrap" ref={kebabRef}>
              <button className="ghost-icon" onClick={() => setKebab(!kebab)} aria-label="More" disabled={!jobId}><Icon.More size={18} /></button>
              {kebab && job && (
                <div className="menu down">
                  <button className="menu-item" onClick={() => { setKebab(false); setPinned(prefs.togglePin(jobId)); }}><Icon.Pin size={15} /> {pinned.includes(jobId) ? "Unpin chat" : "Pin chat"}</button>
                  <button className="menu-item" onClick={() => { setKebab(false); const t = window.prompt("Rename chat", title); if (t !== null) setTitles(prefs.setTitle(jobId, t)); }}><Icon.Edit size={15} /> Rename</button>
                  <button className="menu-item" onClick={() => { setKebab(false); copy(`${location.origin}${location.pathname}?site=${siteId}&job=${jobId}`); }}><Icon.Share size={15} /> Copy link</button>
                </div>
              )}
            </div>
          </header>

          <section className="chat-card">
            {problem && <div className="banner error top"><span>{problem}</span><button onClick={() => setProblem("")}><Icon.Close size={14} /></button></div>}
            <Transcript items={timeline} model={model} busy={answering} working={working} welcome={welcome}
              onAsk={(t) => void send(t, [])}
              onAnswer={(a, ok, r) => void answer(a, ok, r)} onCopy={copy} onOpen={openInPreview}
              onEdit={(t) => setDraft({ text: t, n: Date.now() })}
              onRetry={(t) => { if (t && (status === "completed" || status === "failed")) void send(t, []); }}
              siteId={siteId} onNeverAskLayout={neverAskLayout} />
            <Composer disabled={!siteId || working || waiting} model={model} context={ctx} draft={draft}
              onStop={working && jobId ? stop : undefined} stopping={stopping}
              notice={paused ? <PausedBar kind={pauseKind} onKind={setPauseKind} onContinue={() => void cont()} /> : undefined}
              placeholder={waiting ? "Waiting for your approval above…" : working ? (stopping ? "Stopping…" : "Working… (press Stop to pause)") : paused ? (pauseKind === "edit" ? "Type your corrected request…" : "Type a note for the assistant…") : site ? "Ask Livecrafts to change anything on your site…" : "Connect a site first"}
              onClearContext={(k) => setCtx((c) => ({ ...c, [k]: undefined }))} onSend={send}
              tools={<button className="mode" title="New blog post: give a title, the assistant writes the draft" onClick={() => setBlogOpen(true)} disabled={!siteId || working || waiting}><Icon.Page size={17} /></button>}
              extra={<><ApprovalModePicker mode={mode} onChange={(m) => void changeMode(m)} /><ModelPicker value={pick} onChange={choose} fallback={project?.model ?? health?.model} /></>} />
          </section>
        </main>

        {panelOpen && <ChangesPanel tab={panelTab} onTab={setPanelTab} jobId={jobId} groups={groups} context={ctx} siteUrl={site?.url} siteId={site?.id} reloadKey={reloadKey} navigate={navigate} busy={working}
          onRevert={revert} onOpen={openInPreview} onClose={() => { setPanelOpen(false); setPanelExpanded(false); }}
          expanded={panelExpanded}
          onToggleExpand={() => setPanelExpanded((v) => { const next = !v; if (next && window.innerWidth < 1450) setNavOpen(false); return next; })}
          onResizeWidth={(px) => { setPanelWidth(px); try { localStorage.setItem("lc_panel_w", String(px)); } catch { /* ignore */ } }}
          browserFrames={browserFrames} liveFrameSignal={liveFrameSignal} subagents={subagents} terminal={terminal}
          backgroundJobs={backgroundJobs} speedRuns={speedRuns} bgLogs={bgLogs} onSelectJob={openJob}
          onStopJob={(id) => { void api.stop(id).then(refreshJobs).catch(guard); }} />}
      </div>

      {toast && <div className="toast">{toast}</div>}
      {dialog === "site" && <SiteDialog onClose={() => setDialog("")} onAdded={(s) => { refreshSites(); setSiteId(s.id); setJobId(""); say((s as any).reconnected ? "Site reconnected" : "Site connected"); }} />}
      {dialog === "sites" && <SitesDialog sites={sites} currentId={siteId} onClose={() => setDialog("")} onChanged={refreshSites}
        onSelect={(id) => { setSiteId(id); setJobId(""); }} onAdd={() => setDialog("site")} />}
      {dialog === "integrations" && <IntegrationsDialog sites={sites} onClose={() => { setDialog(""); refreshSites(); api.health().then(setHealth).catch(() => {}); }} onSites={refreshSites} />}
      {dialog === "token" && <TokenDialog reason={tokenReason} onClose={() => setDialog("")} />}
      {dialog === "instructions" && <InstructionsDialog onClose={() => setDialog("")} />}
      {dialog === "password" && <PasswordDialog onClose={() => setDialog("")} />}
      {dialog === "jira" && <JiraDialog onClose={() => setDialog("")} />}
      {docsFor && projects.find((p) => p.id === docsFor) && <DocumentsDialog project={projects.find((p) => p.id === docsFor)!} onClose={() => setDocsFor("")}
        onOpenJob={(id) => { refreshJobs(); openProject(docsFor, true); setJobId(id); }} />}
      {projectDialog && <ProjectDialog sites={sites} siteId={siteId} project={projectDialog === "new" ? undefined : projects.find((p) => p.id === projectDialog)}
        onClose={() => setProjectDialog("")}
        onSaved={(p) => {
          // Into the list at once: the effect that picks the open project would otherwise not find it yet, and fall back.
          setProjects((cur) => {
            const old = cur.find((x) => x.id === p.id);
            const next = { ...p, sessions: old?.sessions ?? 0, running: old?.running ?? 0, lastActivity: old?.lastActivity ?? null };
            return p.archived ? cur.filter((x) => x.id !== p.id) : old ? cur.map((x) => (x.id === p.id ? next : x)) : [...cur, next];
          });
          if (p.archived && p.id === projectId) setProjectId("");
          refreshProjects();
          if (projectDialog === "new") { setProjectId(p.id); setSiteId(p.siteId); setJobId(""); say(`Project "${p.name}" made`); } else say(p.archived ? "Project archived" : "Project saved"); }} />}
      {blogOpen && siteId && <BlogDialog siteId={siteId} onClose={() => setBlogOpen(false)} onSubmit={startBlog} />}
    </div>
  );
}
