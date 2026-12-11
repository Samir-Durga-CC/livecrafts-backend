import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Menu, MenuContent, MenuGroup, MenuGroupLabel, MenuItem, MenuItemIndicator, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { Tabs, TabsIndicator, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/react/popover";
import { PausedBar, type PauseKind } from "./components/PausedBar";
import { ApiError, api, buildTimeline, followJob, getToken, lastStatus, ledgerFrom, setToken } from "./api";
import { SignIn } from "./components/SignIn";
import { InstructionsDialog, PasswordDialog } from "./components/AccountDialogs";
import { ProjectDialog } from "./components/ProjectDialog";
import { JiraDialog } from "./components/JiraDialog";
import { DocumentsDialog } from "./components/DocumentsDialog";
import { Composer, type Context } from "./components/Composer";
import { BlogDialog } from "./components/BlogDialog";
import { SiteDialog, TokenDialog } from "./components/Dialogs";
import { Transcript } from "./components/Messages";
import { Sidebar } from "./components/Sidebar";
import { SitesDialog } from "./components/SitesDialog";
import { RequestChanges } from "./components/RequestChanges";
import { ModelPicker, shortLabel } from "./components/ModelPicker";
import { LiveBrowserPane } from "./components/LiveBrowserPane";
import { Icon } from "./icons";
import { Badge, Modal, confirmAction, Segmented, Sheet, Tip, UiRoot, cx, setTheme as saveTheme, toast, useMediaQuery, useTheme } from "./components/ui";
import type { SpeedRunSummary } from "./speed";
import { NotificationBell } from "./components/NotificationBell";
import { ContextMeter } from "./components/ContextMeter";
import { DeployDialog } from "./components/DeployDialog";
import { markRead, notify, registerServiceWorker, unreadBy, useNotes, type Section } from "./notify";
import { installApp, isInstalled, toggleFullscreen, useCanInstall } from "./install";
import type { AccountInfo, Project, ApprovalMode, BackgroundLogEntry, BrowserFrame, ChangeRecord, JobEvent, JobSummary, Site, SubagentRun, TerminalEntry } from "./types";
import { WRITE_TOOLS, groupRequests, prefs, titleOf, writeCount, type RequestGroup } from "./util";
import { BrowserPane } from "./workspace/BrowserPane";
import { PreviewPane } from "./workspace/PreviewPane";
import { HealthPane, builderOf, suggestionsOf, useHealth } from "./workspace/HealthPane";
import { ComparePane, type CompareData } from "./workspace/ComparePane";
import { ActivityPane } from "./workspace/ActivityPane";
import { SettingsView, type SettingsSection } from "./workspace/SettingsView";
import { ApprovalMenu } from "./workspace/ApprovalMenu";
import { LAYOUTS, commentsMessage, isLayout, isPaneTab, prefsWs, type Device, type ElementComment, type Layout, type PaneTab } from "./workspace/layout";

const params = new URLSearchParams(location.search);
const STATUS_TEXT: Record<string, string> = {
  idle: "Ready", queued: "Starting", running: "Working", waiting_approval: "Needs your approval", paused: "Paused",
  completed: "Done", failed: "Failed", interrupted: "Interrupted",
};
const STATUS_TONE: Record<string, "default" | "info" | "warning" | "success" | "danger"> = {
  idle: "default", queued: "info", running: "info", waiting_approval: "warning", paused: "warning", completed: "success", failed: "danger", interrupted: "danger",
};
const fresh = (ts: string) => Date.now() - Date.parse(ts) < 15_000;
const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

/** The Livecrafts mark: a pointer and the dot it places. */
function Mark() {
  return <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M3.2 2.4 12.6 7 8.4 8.3 6.6 12.6z" fill="currentColor" /><circle cx="12.3" cy="12.3" r="1.7" fill="currentColor" /></svg>;
}

export default function App() {
  const [health, setHealth] = useState<{ model: string; authRequired: boolean; fullAccess?: boolean; themeWrites?: boolean; allowCli?: boolean; fullAccessSource?: "env" | "saved" | "default" } | null>(null);
  const [sites, setSites] = useState<Site[]>([]);
  const [siteId, setSiteId] = useState<string>(params.get("site") ?? localStorage.getItem("lc_site") ?? "");
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [jobId, setJobId] = useState<string>(params.get("job") ?? "");
  const [events, setEvents] = useState<JobEvent[]>([]);
  const [live, setLive] = useState(true);
  const [dialog, setDialog] = useState<"" | "site" | "sites" | "token" | "instructions" | "password" | "jira">("");
  const [me, setMe] = useState<{ root: boolean; account: AccountInfo | null } | null>(null);
  const [signIn, setSignIn] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<string>(params.get("project") ?? (params.get("site") ? "" : localStorage.getItem("lc_project") ?? ""));
  const [projectDialog, setProjectDialog] = useState<"" | "new" | string>("");
  const [docsFor, setDocsFor] = useState("");
  const [mode, setMode] = useState<ApprovalMode>(() => (localStorage.getItem("lc_mode") as ApprovalMode) || "auto");
  const layoutPickerOn = () => localStorage.getItem("lc_layout_picker") !== "off";
  const neverAskLayout = () => localStorage.setItem("lc_layout_picker", "off");
  const [pick, setPick] = useState<string>(() => localStorage.getItem("lc_model") ?? "");
  const [baseLedger, setBaseLedger] = useState<ChangeRecord[]>([]);
  const [navigate, setNavigate] = useState<{ url: string; n: number } | undefined>();
  const [backgroundJobs, setBackgroundJobs] = useState<JobSummary[]>([]);
  const [speedRuns, setSpeedRuns] = useState<SpeedRunSummary[]>([]);
  const [answering, setAnswering] = useState(false);
  const [problem, setProblem] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [deploying, setDeploying] = useState(false);
  const [draft, setDraft] = useState<{ text: string; n: number } | undefined>();
  const [titles, setTitles] = useState(prefs.titles());
  const [pinned, setPinned] = useState(prefs.pins());
  const [ctx, setCtx] = useState<Context>({ pageUrl: params.get("page") ?? undefined, selectedTarget: params.get("target") ?? undefined });

  // ---- the workspace's shape
  const [layout, setLayoutState] = useState<Layout>(() => { const q = params.get("layout"); return isLayout(q) ? q : prefsWs.layout(); });
  const [tab, setTabState] = useState<PaneTab>(() => { const q = params.get("tab"); return isPaneTab(q) ? q : prefsWs.tab(); });
  const [swapped, setSwapped] = useState(prefsWs.swapped());
  const [chatW, setChatW] = useState(prefsWs.chatWidth());
  // Desktop sidebar: expanded (labels, projects, history) or collapsed (one icon rail). Phones use the sheet (`drawer`).
  const [sbOpen, setSbOpen] = useState(prefsWs.rail());
  const [drawer, setDrawer] = useState(false);
  const [driver, setDriver] = useState<"assistant" | "person" | null>(null);
  const [view, setView] = useState<"work" | "settings">("work");
  const [settingsAt, setSettingsAt] = useState<SettingsSection>("general");
  const [device, setDevice] = useState<Device>(() => (localStorage.getItem("lc_device") as Device) || "desktop");
  const [commenting, setCommenting] = useState(false);
  const [comments, setComments] = useState<ElementComment[]>([]);
  const [compare, setCompare] = useState<CompareData | null>(null);
  const [mobilePane, setMobilePane] = useState(false);
  const [wsTick, setWsTick] = useState(0);
  const [menu, setMenu] = useState<"" | "site" | "layout">("");
  const narrow = useMediaQuery("(max-width: 899px)");
  const [theme] = useTheme();
  const mainRef = useRef<HTMLDivElement>(null);

  const setLayout = useCallback((l: Layout) => { setLayoutState(l); prefsWs.setLayout(l); if (l !== "chat") setMobilePane(true); else setMobilePane(false); }, []);
  const setTab = useCallback((t: PaneTab) => { setTabState(t); if (t !== "compare") prefsWs.setTab(t); }, []);
  /** Put a tab on screen: in Chat only it opens the split; on a phone it switches to the pane. */
  const showTab = useCallback((t: PaneTab) => {
    setTab(t); setView("work"); setMobilePane(true);
    if (t === "health" || t === "changes" || t === "browser") markRead(t);
    setLayoutState((cur) => { const next = cur === "chat" ? "split" : cur; prefsWs.setLayout(next); return next; });
  }, [setTab]);
  useEffect(() => { try { localStorage.setItem("lc_device", device); } catch { /* ignore */ } }, [device]);
  // The address bar says where the workspace is, so a link (or a reload) opens the same view.
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    q.set("layout", layout); q.set("tab", tab);
    if (siteId) q.set("site", siteId); if (jobId) q.set("job", jobId); else q.delete("job");
    history.replaceState(null, "", `${location.pathname}?${q.toString()}`);
  }, [layout, tab, siteId, jobId]);

  const say = useCallback((t: string) => { toast(t); }, []);
  const guard = useCallback((e: unknown) => {
    if (e instanceof ApiError && e.status === 401) { const had = !!getToken(); setToken(""); setSignIn(had ? "Your sign-in has ended. Sign in again." : ""); }
    else setProblem((e as Error).message);
  }, []);
  const refreshJobs = useCallback(() => {
    api.jobs().then(setJobs).catch(() => {});
    api.backgroundTasks().then((r) => { setBackgroundJobs(r.jobs ?? []); setSpeedRuns(r.speedRuns ?? []); }).catch(() => {});
  }, []);
  const refreshProjects = useCallback(() => { api.projects().then(setProjects).catch(() => {}); }, []);
  const refreshSites = useCallback(() => { api.sites().then(setSites).catch(() => {}); refreshProjects(); }, [refreshProjects]);

  useEffect(() => {
    api.health().then((h) => { setHealth(h); if (h.authRequired && !getToken()) setSignIn(""); }).catch((e) => setProblem("Cannot reach the backend: " + e.message));
    api.me().then(setMe).catch(() => {});
    api.sites().then((s) => { setSites(s); setSiteId((cur) => (s.some((x) => x.id === cur) ? cur : s[0]?.id ?? "")); }).catch(guard);
    refreshJobs(); refreshProjects();
    const t = setInterval(() => { refreshJobs(); refreshProjects(); }, 5000);
    return () => clearInterval(t);
  }, [guard, refreshJobs, refreshProjects]);

  useEffect(() => {
    if (!projects.length) return;
    // A link names a site: its default project wins over the one remembered in this browser.
    const cur = projects.find((p) => p.id === projectId) ?? projects.find((p) => p.siteId === siteId && p.isDefault) ?? projects.find((p) => p.siteId === siteId) ?? (siteId ? null : projects[0]);
    if (!cur) return;
    if (cur.id !== projectId) setProjectId(cur.id);
    if (cur.siteId !== siteId) setSiteId(cur.siteId);
  }, [projects, projectId, siteId]);
  useEffect(() => { if (projectId) localStorage.setItem("lc_project", projectId); }, [projectId]);
  useEffect(() => { if (siteId) localStorage.setItem("lc_site", siteId); }, [siteId]);

  // A site's first open lands on Health, with the check running: the person starts from what to fix.
  const autoHealth = localStorage.getItem("lc_ws_autohealth") !== "off";
  const firstLook = useRef(false);
  useEffect(() => {
    if (!siteId || !sites.some((s) => s.id === siteId)) return;
    setComments([]); setCommenting(false); setCompare(null);
    if (!prefsWs.seen(siteId) && autoHealth) { firstLook.current = true; prefsWs.markSeen(siteId); showTab("health"); }
    else firstLook.current = false;
  }, [siteId, sites.length]); // eslint-disable-line react-hooks/exhaustive-deps

  /** What the assistant asked to put on screen (show_in_workspace). Only live results move the screen. */
  const applyShow = useCallback((ui: Record<string, any> | undefined) => {
    if (!ui) return;
    if (ui.compare) setCompare(ui.compare as CompareData);
    if (ui.device === "desktop" || ui.device === "tablet" || ui.device === "mobile") setDevice(ui.device);
    if (typeof ui.url === "string" && ui.url) setNavigate({ url: ui.url, n: Date.now() });
    if (isLayout(ui.layout)) setLayout(ui.layout);
    if (isPaneTab(ui.view)) { if (isLayout(ui.layout)) { setTab(ui.view); setMobilePane(ui.layout !== "chat"); } else showTab(ui.view); }
  }, [setLayout, setTab, showTab]);

  useEffect(() => {
    setEvents([]); setBaseLedger([]);
    if (!jobId) return;
    api.job(jobId).then((j) => { setBaseLedger(j.changes ?? []); if (j.approvalMode) setMode(j.approvalMode); }).catch(() => {});
    let browserShown = false;
    return followJob(jobId, (e) => {
      setEvents((cur) => [...cur, e]);
      if (e.type === "status") refreshJobs();
      if (!fresh(e.ts)) return;
      if (e.type === "tool_end" && e.data.tool === "show_in_workspace" && e.data.ok) applyShow(e.data.ui);
      else if (e.type === "browser_frame" && !browserShown) { browserShown = true; setTab("browser"); }
      else if (e.type === "tool_start" && String(e.data.tool).startsWith("wp_admin_") && !browserShown) { browserShown = true; showTab("browser"); }
      else if (e.type === "tool_end" && e.data.ok && WRITE_TOOLS.includes(String(e.data.tool)) && e.data.tool !== "wp_admin_save") {
        setTab("preview");
        if ((e.data.tool === "create_page" || e.data.tool === "create_post" || e.data.tool === "create_blog_post") && e.data.ui?.link) setNavigate({ url: String(e.data.ui.link), n: Date.now() });
      }
    }, setLive);
  }, [jobId, refreshJobs, applyShow, setTab, showTab]);

  const site = sites.find((s) => s.id === siteId);
  const project = projects.find((p) => p.id === projectId);
  const job = jobs.find((j) => j.id === jobId);
  const status = jobId ? lastStatus(events) : "idle";
  const timeline = useMemo(() => buildTimeline(events), [events]);
  const ledger = useMemo(() => ledgerFrom(baseLedger, events), [baseLedger, events]);
  const groups = useMemo(() => groupRequests(timeline, ledger, status === "queued" || status === "running"), [timeline, ledger, status]);
  const changeCount = groups.filter((g) => g.changes.length).length;
  const seenChanges = useRef<number | null>(null);
  useEffect(() => {
    const was = seenChanges.current; seenChanges.current = changeCount;
    if (was !== null && changeCount > was && !(tab === "changes" && !document.hidden && document.hasFocus()) && site)
      notify({ section: "changes", title: changeCount === 1 ? "A change is ready to review" : `${changeCount} changes are ready to review`, body: site.name, url: linkTo(site.id, jobId || undefined, "changes") });
  }, [changeCount]); // eslint-disable-line react-hooks/exhaustive-deps
  // The assistant deployed with its pass: tell the person, even when they are elsewhere.
  const deployedSeqs = useMemo(() => timeline.filter((t) => t.kind === "tool" && t.tool === "deploy_site" && t.ui?.deployed).map((t) => t.seq), [timeline]);
  const seenDeploys = useRef<number | null>(null);
  useEffect(() => {
    const was = seenDeploys.current; seenDeploys.current = deployedSeqs.length;
    if (was !== null && deployedSeqs.length > was && site)
      notify({ section: "changes", title: "The assistant deployed your changes", body: `${site.name}: they are live. It is in the release history.`, url: linkTo(site.id, jobId || undefined, "changes") });
  }, [deployedSeqs.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const reloadKey = useMemo(() => writeCount(timeline) + events.filter((e) => e.type === "change_update").length, [timeline, events]);
  const browserFrames = useMemo<BrowserFrame[]>(() => events.filter((e) => e.type === "browser_frame" && typeof e.data.screenshotId === "string").map((e) => ({
    seq: e.seq, ts: e.ts, screenshotId: e.data.screenshotId, url: String(e.data.url ?? ""), title: e.data.title ? String(e.data.title) : undefined,
    viewport: e.data.viewport, scrollY: typeof e.data.scrollY === "number" ? e.data.scrollY : undefined, scrollHeight: typeof e.data.scrollHeight === "number" ? e.data.scrollHeight : undefined,
    action: e.data.action, click: e.data.click, label: e.data.label ? String(e.data.label) : undefined, device: e.data.device ? String(e.data.device) : undefined,
    liveViewUrl: e.data.liveViewUrl ? String(e.data.liveViewUrl) : undefined,
  })), [events]);
  const subagents = useMemo<SubagentRun[]>(() => {
    const map = new Map<string, SubagentRun>();
    for (const e of events) {
      const id = e.data.subagentId ? String(e.data.subagentId) : "";
      if (!id) continue;
      if (e.type === "subagent_start") map.set(id, { subagentId: id, startSeq: e.seq, role: String(e.data.role ?? "Helper"), kind: String(e.data.kind ?? "research"), prompt: e.data.prompt ? String(e.data.prompt) : undefined, status: "running", logs: [] });
      else if (e.type === "subagent_log") { const cur = map.get(id); if (cur) cur.logs = [...(cur.logs ?? []), { ts: e.ts, level: String(e.data.level ?? "info"), tool: e.data.tool ? String(e.data.tool) : undefined, message: String(e.data.message ?? ""), ms: typeof e.data.ms === "number" ? e.data.ms : undefined }]; }
      else if (e.type === "subagent_end") {
        const prev = map.get(id);
        map.set(id, { subagentId: id, startSeq: prev?.startSeq ?? e.seq, role: String(e.data.role ?? prev?.role ?? "Helper"), kind: String(e.data.kind ?? prev?.kind ?? "research"), prompt: prev?.prompt,
          status: e.data.status === "failed" ? "failed" : "completed", summary: e.data.summary ? String(e.data.summary) : undefined, ms: typeof e.data.ms === "number" ? e.data.ms : undefined,
          toolsUsed: Array.isArray(e.data.toolsUsed) ? e.data.toolsUsed : undefined, logs: prev?.logs ?? [], error: e.data.error ? String(e.data.error) : undefined });
      }
    }
    return [...map.values()];
  }, [events]);
  const bgLogs = useMemo<BackgroundLogEntry[]>(() => events.filter((e) => e.type === "bg_log").map((e) => ({ seq: e.seq, ts: e.ts, level: String(e.data.level ?? "info"), message: String(e.data.message ?? "") })), [events]);
  const terminal = useMemo<TerminalEntry[]>(() => events.filter((e) => e.type === "terminal_output").map((e) => ({
    seq: e.seq, ts: e.ts, tool: String(e.data.tool ?? "run_command"), command: String(e.data.command ?? ""), exitCode: Number(e.data.exitCode ?? 0),
    cwd: e.data.cwd ? String(e.data.cwd) : undefined, stdout: String(e.data.stdout ?? ""), stderr: String(e.data.stderr ?? ""),
  })), [events]);
  const activityCount = terminal.length + subagents.length + backgroundJobs.filter((j) => j.status === "running" || j.status === "queued").length + speedRuns.length;

  const working = status === "queued" || status === "running";
  const waiting = status === "waiting_approval";
  const paused = status === "paused";
  const browserBusy = working && timeline.some((t) => t.kind === "tool" && t.state === "running" && (t.tool.startsWith("wp_admin_") || t.tool.startsWith("browser_")));
  const [pauseKind, setPauseKind] = useState<PauseKind>("note");
  const [stopping, setStopping] = useState(false);
  useEffect(() => { if (!working) setStopping(false); if (paused) setPauseKind("note"); }, [working, paused]);
  const stop = () => { setStopping(true); api.stop(jobId).catch((e) => { setStopping(false); guard(e); }); };
  const cont = () => api.resume(jobId).catch(guard);
  const model = pick ? shortLabel(pick) : project?.model ? shortLabel(project.model) : health?.model ?? "model";
  const choose = (id: string) => { setPick(id); if (id) localStorage.setItem("lc_model", id); else localStorage.removeItem("lc_model"); };
  const title = job ? titleOf(job, titles) : "New chat";

  const healthData = useHealth(site, autoHealth && firstLook.current);
  const notes = useNotes();
  const canInstall = useCanInstall();

  // ---- notifications: what changed while the person looked elsewhere (notify.ts). Each section counts its own.
  const linkTo = (siteId_: string, job?: string, tab_?: string) => `${location.pathname}?site=${siteId_}${job ? `&job=${job}` : ""}${tab_ ? `&tab=${tab_}&layout=split` : ""}`;
  const seenStatus = useRef<Map<string, string> | null>(null);
  useEffect(() => {
    const prev = seenStatus.current;
    const next = new Map(jobs.map((j) => [j.id, j.status] as const));
    seenStatus.current = next;
    if (!prev) return; // first load: what is already there is not news
    for (const j of jobs) {
      const was = prev.get(j.id);
      if (!was || was === j.status) continue;
      const name = titles[j.id] || j.prompt.split("\n")[0].slice(0, 60) || "A chat";
      const looking = j.id === jobId && !document.hidden && document.hasFocus();
      if (looking) continue; // the person is watching this chat
      if (j.status === "completed") notify({ section: "chat", title: "Chat finished", body: name, url: linkTo(j.siteId, j.id), tone: "ok" });
      else if (j.status === "failed") notify({ section: "chat", title: "Chat stopped with a problem", body: name, url: linkTo(j.siteId, j.id), tone: "error" });
      else if (j.status === "waiting_approval") notify({ section: "chat", title: "Livecrafts needs your OK", body: name, url: linkTo(j.siteId, j.id), tone: "warn" });
    }
  }, [jobs]); // eslint-disable-line react-hooks/exhaustive-deps
  const wasTesting = useRef(false);
  useEffect(() => {
    const t = healthData.data.testing;
    if (wasTesting.current && !t && healthData.data.run && site) {
      const sc = (d: string) => healthData.data.run?.reports.find((r) => r.device === d)?.scores.performance ?? "–";
      notify({ section: "health", title: "Speed test finished", body: `${site.name}: phone ${sc("mobile")}, desktop ${sc("desktop")}`, url: linkTo(site.id, jobId || undefined, "health"), tone: "ok" });
    }
    wasTesting.current = t;
  }, [healthData.data.testing]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    registerServiceWorker((url) => {
      const q = new URL(url, location.origin).searchParams;
      if (q.get("site")) setSiteId(q.get("site")!);
      if (q.get("job")) setJobId(q.get("job")!);
      const t = q.get("tab"); if (isPaneTab(t)) showTab(t);
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const openNote = (url?: string, section?: Section) => {
    if (section) markRead(section);
    if (!url) return;
    const q = new URL(url, location.origin).searchParams;
    if (q.get("site") && q.get("site") !== siteId) setSiteId(q.get("site")!);
    if (q.get("job")) { setJobId(q.get("job")!); setView("work"); }
    const t = q.get("tab"); if (isPaneTab(t)) showTab(t);
  };
  const suggestions = useMemo(() => suggestionsOf(healthData.data), [healthData.data]);
  // The dashboard follows the assistant: when one of the tools it shares with the Health tab finishes (a plugin update,
  // a speed test, a health check), read the site again - plugin list, speed history and all.
  const healthSeen = useRef(new Set<number>());
  useEffect(() => {
    let changed = false;
    for (const t of timeline) {
      if (t.kind !== "tool" || t.state !== "ok" || !HEALTH_TOOLS.has(t.tool) || healthSeen.current.has(t.seq)) continue;
      healthSeen.current.add(t.seq);
      changed = true;
    }
    if (changed) void healthData.sync();
  }, [timeline]); // eslint-disable-line react-hooks/exhaustive-deps

  async function send(prompt: string, fileIds: string[]) {
    setProblem("");
    if (!siteId) { setDialog("site"); return; }
    const text = commentsMessage(comments, prompt);
    try {
      const args = { prompt: text, fileIds, pageUrl: ctx.pageUrl, selectedTarget: ctx.selectedTarget, approvalMode: mode, ...(layoutPickerOn() ? {} : { layoutPicker: false }), ...(pick ? { model: pick } : {}) };
      if (jobId && paused) await api.message(jobId, { ...args, kind: pauseKind });
      else if (jobId && (status === "completed" || status === "failed" || status === "interrupted")) await api.message(jobId, args);
      else { const j = await api.createJob(siteId, { ...args, projectId: project?.siteId === siteId ? projectId : undefined }); setJobId(j.id); }
      if (comments.length) { setComments([]); setCommenting(false); }
      if (layout === "browser" || layout === "focus") toast("Sent. The answer is in the chat.", { action: { label: "Open chat", onAction: () => setLayout("split") } });
      refreshJobs();
    } catch (e) { guard(e); throw e; }
  }
  const ask = (p: string) => { if (working || waiting) { toast("Livecrafts is still working. Send it when this request is done."); return; } void send(p, []).catch(() => {}); if (narrow) setMobilePane(false); };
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
    setProblem("");
    try { const r = await api.revertRequest(jobId, g.requestId); say(`Reverted ${r.reverted} change${r.reverted === 1 ? "" : "s"}`); setTab("preview"); }
    catch (e) { guard(e); }
  }
  async function changeMode(m: ApprovalMode) {
    setMode(m);
    try { localStorage.setItem("lc_mode", m); } catch { /* ignore */ }
    if (jobId) await api.setApprovalMode(jobId, m).catch(guard);
    say(m === "auto" ? "Auto-approve: changes run without asking" : m === "every" ? "Ask for every change" : "Ask once per request");
  }
  async function toggleFullAccess(next: boolean) {
    try {
      const r = await api.setFullAccess(next);
      setHealth((cur) => (cur ? { ...cur, fullAccess: r.enabled, themeWrites: r.themeWrites, allowCli: r.allowCli, fullAccessSource: r.source } : cur));
      say(r.enabled ? "Full access on" : "Safe mode on");
    } catch (e) { guard(e); }
  }
  const openInPreview = (url: string) => { showTab("preview"); setNavigate({ url, n: Date.now() }); };
  const copy = (t: string) => { navigator.clipboard?.writeText(t).then(() => say("Copied"), () => say("Copy failed")); };
  const openProject = (id: string, keepJob = false) => {
    const p = projects.find((x) => x.id === id);
    if (!p) return;
    setProjectId(p.id); setSiteId(p.siteId);
    if (p.approvalMode && !keepJob) setMode(p.approvalMode);
    if (!keepJob) setJobId("");
  };
  const openJob = (id: string) => { markRead("chat");
    const j = jobs.find((x) => x.id === id);
    if (j && j.projectId !== projectId) openProject(j.projectId, true);
    setJobId(id); setView("work"); if (narrow) { setDrawer(false); setMobilePane(false); }
  };
  /** Delete a chat from the history. What it changed on the site stays (drafts and published changes are separate). */
  const deleteChat = async (id: string) => {
    const j = jobs.find((x) => x.id === id);
    if (j && (j.status === "running" || j.status === "queued")) { toast("Stop this chat first, then delete it."); return; }
    const ok = await confirmAction({ title: "Delete this chat?", description: "The conversation is removed from your history. Changes it made to the site stay, and so do its drafts in Review changes.", confirmLabel: "Delete chat", destructive: true });
    if (!ok) return;
    try {
      await api.deleteJob(id);
      if (pinned.includes(id)) setPinned(prefs.togglePin(id));
      if (id === jobId) setJobId("");
      setJobs((list) => list.filter((x) => x.id !== id));
      toast("Chat deleted.");
    } catch (e) { toast((e as Error).message); }
  };
  const newChat = () => { setJobId(""); setView("work"); if (project?.approvalMode) setMode(project.approvalMode); if (narrow) { setDrawer(false); setMobilePane(false); } };
  const selectSite = (id: string) => { const p = projects.find((x) => x.siteId === id && x.isDefault); if (p) openProject(p.id); else { setSiteId(id); setJobId(""); } setView("work"); };
  const swap = () => setSwapped((s) => { prefsWs.setSwapped(!s); return !s; });
  const resetSizes = () => { setChatW(0); prefsWs.setChatWidth(0); say("Pane sizes reset"); };
  const browserOnly = layout === "browser" || layout === "focus";

  // Keys: 1-4 layouts, S swap sides, C comment mode, Escape leaves comment mode (handled in the pane).
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target) || view !== "work") return;
      if (document.querySelector("[data-slot='dialog-content']:popover-open, [data-slot='menu-content']:popover-open")) return;
      const l = LAYOUTS.find((x) => x.key === e.key);
      if (l) { e.preventDefault(); setLayout(l.id); return; }
      if (e.key === "s" || e.key === "S") { e.preventDefault(); swap(); return; }
      if ((e.key === "c" || e.key === "C") && site) { e.preventDefault(); showTab("preview"); setCommenting((v) => !v); }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [view, site, setLayout, showTab]); // eslint-disable-line react-hooks/exhaustive-deps

  // The divider between the chat and the browser: drag it, or focus it and use the arrow keys.
  const dragFrom = (e: React.PointerEvent) => {
    const main = mainRef.current; if (!main) return;
    e.preventDefault();
    const box = main.getBoundingClientRect();
    const move = (ev: PointerEvent) => {
      const px = swapped ? box.right - ev.clientX : ev.clientX - box.left;
      setChatW(Math.max(320, Math.min(box.width - 380, px)));
    };
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); setChatW((w) => { prefsWs.setChatWidth(w); return w; }); document.body.classList.remove("ws-dragging"); };
    document.body.classList.add("ws-dragging");
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
  };
  const chatWidth = chatW || 440;

  const addComment = (c: Omit<ElementComment, "n">, n?: number) => {
    setComments((cur) => {
      if (n !== undefined) return cur.map((x) => (x.n === n ? { ...c, n } : x));
      const next = cur.length ? Math.max(...cur.map((x) => x.n)) + 1 : 1;
      return [...cur, { ...c, n: next }];
    });
  };
  const removeComment = (n: number) => setComments((cur) => cur.filter((x) => x.n !== n));

  if (signIn !== null) return <SignIn reason={signIn || undefined} />;
  const signOut = async () => { await api.logout().catch(() => {}); setToken(""); location.reload(); };
  const host = site?.url.replace(/^https?:\/\//, "").replace(/\/$/, "") ?? "";
  const hd = healthData.data;

  /** What the assistant has read about the site: sent with every message. */
  const knows = site && (
    <Popover>
      <PopoverTrigger className="chip know-chip"><Icon.Sparkle size={13} />Knows {site.name}</PopoverTrigger>
      <PopoverContent side="top" align="start" sideOffset={8} className="know-pop">
        <PopoverTitle>What Livecrafts knows about {host}</PopoverTitle>
        <p className="hp-sub">It reads this with every message, so you never explain the site twice.</p>
        <dl className="know-dl">
          <div><dt>Built with</dt><dd>{builderOf(hd.status) || "Reading"}</dd></div>
          {hd.status?.theme && <div><dt>Theme</dt><dd>{hd.status.theme}</dd></div>}
          <div><dt>Speed</dt><dd>{hd.run ? hd.run.reports.map((r) => `${r.device === "mobile" ? "Phone" : "Desktop"} ${r.scores.performance ?? "–"}`).join(", ") : hd.testing ? "Testing now" : "Not tested yet"}</dd></div>
          <div><dt>Plugins</dt><dd>{hd.plugins ? `${hd.plugins.plugins.length} installed, ${hd.plugins.plugins.filter((p) => p.update && !p.self).length} with an update` : "Reading"}</dd></div>
          <div><dt>Suggestions</dt><dd>{suggestions.length} open</dd></div>
          {ctx.pageUrl && <div><dt>On screen</dt><dd className="mono">{ctx.pageUrl.replace(/^https?:\/\/[^/]+/, "") || "/"}</dd></div>}
        </dl>
        <button type="button" className="btn sm" onClick={() => showTab("health")}>Open Health</button>
      </PopoverContent>
    </Popover>
  );

  const commentChips = comments.length > 0 && (
    <div className="cmt-list" aria-label="Comments on elements">
      <div className="cmt-head"><b>{comments.length} comment{comments.length === 1 ? "" : "s"} on the page</b><span className="grow" />
        <button type="button" className="btn ghost sm" onClick={() => setComments([])}>Clear</button>
        <button type="button" className="btn sm" disabled={working || waiting} onClick={() => void send("", []).catch(() => {})}>Send comments</button>
      </div>
      {comments.map((c) => (
        <div key={c.n} className="cmt-item">
          <span className="cm-num num">{c.n}</span>
          <span className="grow"><span className="cmt-text">{c.text}</span><small>{c.label}{c.elementor ? `, Elementor ${c.elementor.id}` : ""}</small></span>
          <button type="button" className="icon-btn" aria-label={`Remove comment ${c.n}`} onClick={() => removeComment(c.n)}><Icon.Close size={13} /></button>
        </div>
      ))}
    </div>
  );

  const composer = (compact: boolean) => (
    <Composer compact={compact} disabled={!siteId || working || waiting} model={model} context={ctx} draft={draft}
      onStop={working && jobId ? stop : undefined} stopping={stopping}
      notice={<>{paused && <PausedBar kind={pauseKind} onKind={setPauseKind} onContinue={() => void cont()} />}{commentChips}</>}
      chips={knows || undefined}
      placeholder={waiting ? "Waiting for your approval above" : working ? (stopping ? "Stopping" : "Working. Press Stop to pause") : paused ? (pauseKind === "edit" ? "Type your corrected request" : "Type a note for the assistant") : comments.length ? "Anything to add to your comments? (optional)" : site ? `Ask for any change on ${site.name}` : "Connect a site first"}
      onClearContext={(k) => setCtx((c) => ({ ...c, [k]: undefined }))} onSend={send}
      tools={<>
        <Tip content="Comment on elements of the page (C)"><button type="button" className={cx("mode", commenting && "on")} aria-pressed={commenting} aria-label="Comment on elements" disabled={!site} onClick={() => { showTab("preview"); setCommenting((v) => !v); }}><Icon.Cursor size={17} /></button></Tip>
        <Tip content="New blog post"><button type="button" className="mode" aria-label="New blog post" onClick={() => setBlogOpen(true)} disabled={!siteId || working || waiting}><Icon.Page size={17} /></button></Tip>
        <ContextMeter jobId={jobId} working={working} tick={job?.lastEventSeq ?? 0} />
      </>}
      extra={<><ApprovalMenu mode={mode} onChange={(m) => void changeMode(m)} />{!compact && <ModelPicker value={pick} onChange={choose} fallback={project?.model ?? health?.model} />}</>} />
  );

  const welcome = (
    <div className="welcome ws-welcome">
      {!site ? (
        <>
          <span className="viewfinder"><Mark /></span>
          <h1>Connect a site to start</h1>
          <p className="muted">Add a WordPress site that has the Livecrafts plugin installed.</p>
          <button type="button" className="btn primary" onClick={() => setDialog("site")}>Connect a site</button>
        </>
      ) : (
        <div className="brief">
          <h1>{project && !project.isDefault ? project.name : `${site.name}, at a glance`}</h1>
          <p className="muted">{hd.testing && !hd.run ? "Checking speed, plugins and how the site is built. You can ask anything meanwhile." : "Here is what I found. Start with a fix, or ask for anything in plain words."}</p>
          <div className="brief-tiles">
            <div><span className="hp-label">Built with</span><b>{builderOf(hd.status) || "Reading"}</b></div>
            <div><span className="hp-label">Phone speed</span><b className="num">{hd.run?.reports.find((r) => r.device === "mobile")?.scores.performance ?? (hd.testing ? "Testing" : "–")}</b></div>
            <div><span className="hp-label">Plugins to update</span><b className="num">{hd.plugins ? hd.plugins.plugins.filter((p) => p.update && !p.self).length : "–"}</b></div>
            <div><span className="hp-label">Suggestions</span><b className="num">{suggestions.length}</b></div>
          </div>
          {suggestions.length > 0 && (
            <ul className="brief-list">
              {suggestions.slice(0, 3).map((s) => (
                <li key={s.key}><span className="grow"><b>{s.title}</b></span><button type="button" className="btn sm" onClick={() => ask(s.prompt)}>Fix</button></li>
              ))}
            </ul>
          )}
          <div className="brief-acts">
            <button type="button" className="btn" onClick={() => showTab("health")}><Icon.Gauge size={15} />Open the health report</button>
            <button type="button" className="btn" onClick={() => { showTab("preview"); setCommenting(true); }}><Icon.Cursor size={15} />Comment on the page</button>
            <button type="button" className="btn" onClick={() => ask("Show me everything I can edit on the home page.")}><Icon.List size={15} />What can I edit?</button>
          </div>
        </div>
      )}
    </div>
  );

  const paneTabs = (
    <Tabs className="ws-tabs" value={tab} onValueChange={(v) => { if (isPaneTab(v)) setTab(v); }}>
      <div className="ws-tabbar">
        <TabsList className="ws-tablist" aria-label="Browser pane">
          <TabsTab value="health"><Icon.Gauge size={15} />Health{suggestions.length > 0 && <span className="count num">{suggestions.length}</span>}</TabsTab>
          <TabsTab value="preview"><Icon.Eye size={15} />Preview</TabsTab>
          <TabsTab value="changes"><Icon.List size={15} />Changes{changeCount > 0 && <span className="count num">{changeCount}</span>}</TabsTab>
          <TabsTab value="browser"><Icon.Window size={15} />Browser{browserBusy && <span className="live-dot" aria-label="working" />}</TabsTab>
          {compare && <TabsTab value="compare"><Icon.Equal size={15} />Compare</TabsTab>}
          {(activityCount > 0 || tab === "activity") && <TabsTab value="activity"><Icon.Logs size={15} />Activity{activityCount > 0 && <span className="count num">{activityCount}</span>}</TabsTab>}
          <TabsIndicator />
        </TabsList>
      </div>
      <TabsPanel value="health" className="ws-panel"><HealthPane site={site} health={healthData} onAsk={ask} busy={working || waiting} /></TabsPanel>
      <TabsPanel value="preview" className="ws-panel">
        <PreviewPane siteUrl={site?.url} siteId={site?.id} pageUrl={ctx.pageUrl} reloadKey={reloadKey} navigate={navigate} device={device} onDevice={setDevice}
          comments={comments} onComment={addComment} onRemoveComment={removeComment} commenting={commenting} onCommenting={setCommenting}
          browserOnly={browserOnly} onToggleBrowserOnly={() => setLayout(browserOnly ? "split" : "browser")}
          onPage={(u) => setCtx((c) => (c.pageUrl === u ? c : { ...c, pageUrl: u }))} />
      </TabsPanel>
      <TabsPanel value="changes" className="ws-panel scroll">
        <div className="ws-pad"><RequestChanges jobId={jobId} groups={groups} busy={working} onRevert={revert} onOpen={openInPreview} /></div>
      </TabsPanel>
      <TabsPanel value="browser" className="ws-panel">
        <AgentBrowser jobId={jobId} site={site} ctxPage={ctx.pageUrl} reloadKey={reloadKey} navigate={navigate} frames={browserFrames} working={working} waiting={waiting} onDriver={setDriver} />
      </TabsPanel>
      {compare && <TabsPanel value="compare" className="ws-panel"><ComparePane data={compare} onAsk={ask} busy={working || waiting} /></TabsPanel>}
      <TabsPanel value="activity" className="ws-panel">
        <ActivityPane jobId={jobId} terminal={terminal} subagents={subagents} backgroundJobs={backgroundJobs} speedRuns={speedRuns} bgLogs={bgLogs}
          onSelectJob={openJob} onStopJob={(id) => { void api.stop(id).then(refreshJobs).catch(guard); }} />
      </TabsPanel>
    </Tabs>
  );

  const showChat = view === "work" && (narrow ? !mobilePane || layout === "chat" : layout === "chat" || layout === "split");
  const showPane = view === "work" && (narrow ? mobilePane && layout !== "chat" : layout !== "chat");
  const both = showChat && showPane;
  const sideOn = layout !== "focus" && !narrow;
  const toggleSide = () => { if (layout === "focus") { setLayout("browser"); setSbOpen(true); prefsWs.setRail(true); return; } setSbOpen((o) => { prefsWs.setRail(!o); return !o; }); };
  const navEntries = [
    { key: "chats", label: "Chat", icon: <Icon.Chat size={17} />, on: view === "work" && showChat && !(showPane && (tab === "health" || tab === "preview")), badge: unreadBy(notes, "chat") || undefined, onClick: () => { markRead("chat"); setView("work"); if (layout !== "chat" && layout !== "split") setLayout("split"); if (narrow) setDrawer(false); } },
    { key: "health", label: "Health", icon: <Icon.Gauge size={17} />, on: view === "work" && showPane && tab === "health", badge: suggestions.length, onClick: () => { setDrawer(false); showTab("health"); } },
    { key: "preview", label: "Site", icon: <Icon.Eye size={17} />, on: view === "work" && showPane && tab === "preview", onClick: () => { setDrawer(false); showTab("preview"); } },
    { key: "tasks", label: "Tasks", icon: <Icon.Board size={17} />, href: "/tasks" },
  ];
  const sidebar = (
    <Sidebar sites={sites} site={site} jobs={jobs} jobId={jobId} titles={titles} pinned={pinned} model={model}
      fullAccess={health?.fullAccess} fullAccessSource={health?.fullAccessSource} approvalMode={mode} onToggleFullAccess={(next) => void toggleFullAccess(next)}
      onSelectSite={selectSite} onAddSite={() => setDialog("site")} onManageSites={() => setDialog("sites")} onToken={() => setDialog("token")}
      onIntegrations={() => { setSettingsAt("models"); setView("settings"); setDrawer(false); }}
      onSelectJob={openJob} onNewChat={newChat} onTogglePin={(id) => setPinned(prefs.togglePin(id))} onHide={() => setDrawer(false)} onDeleteJob={(id) => void deleteChat(id)}
      nav={navEntries} settingsOn={view === "settings"} onSettings={() => { setDrawer(false); setView((v) => (v === "settings" ? "work" : "settings")); }}
      collapsed={!narrow && !sbOpen} brand={narrow}
      projects={projects} projectId={projectId} onSelectProject={(id) => openProject(id, id === projectId)} onNewSession={(id) => { openProject(id); if (narrow) setDrawer(false); }}
      onNewProject={() => setProjectDialog("new")} onProjectSettings={(id) => setProjectDialog(id)} onProjectDocuments={setDocsFor}
      me={me} onJira={() => setDialog("jira")} onInstructions={() => setDialog("instructions")} onPassword={() => setDialog("password")} onSignOut={() => void signOut()} />
  );
  return (
    <div className={cx("ws", `ws-${layout}`, swapped && "ws-swapped", narrow && "ws-narrow")}>
      <header className="ws-top">
        {narrow ? <button type="button" className="icon-btn" aria-label="Menu" onClick={() => setDrawer(true)}><Icon.Menu size={18} /></button>
          : <Tip content={sideOn && sbOpen ? "Collapse the sidebar" : "Expand the sidebar"}><button type="button" className="icon-btn" aria-label={sideOn && sbOpen ? "Collapse the sidebar" : "Expand the sidebar"} aria-expanded={sideOn && sbOpen} onClick={toggleSide}><Icon.Sidebar size={18} /></button></Tip>}
        <a className="ws-brand" href="/" aria-label="Livecrafts home"><span className="ws-mark"><Mark /></span><span className="ws-brand-name">Livecrafts</span></a>
        <Menu open={menu === "site"} onOpenChange={(o) => setMenu(o ? "site" : "")}>
          <MenuTrigger className="ws-site" aria-label="Choose a site"><b>{site?.name ?? "No site"}</b>{host && <span className="ws-site-host mono">{host}</span>}<Icon.ChevronDown size={14} /></MenuTrigger>
          <MenuContent side="bottom" align="start" sideOffset={6} className="site-menu">
            {sites.length > 0 && (
              <MenuGroup>
                <MenuGroupLabel>Sites</MenuGroupLabel>
                <MenuRadioGroup value={siteId} onValueChange={(v) => { setMenu(""); selectSite(String(v)); }}>
                  {sites.map((s) => <MenuRadioItem key={s.id} value={s.id}><Icon.Globe size={15} /><span className="grow"><b>{s.name}</b><small className="mono">{s.url.replace(/^https?:\/\//, "").replace(/\/$/, "")}</small></span><MenuItemIndicator><Icon.Check size={14} /></MenuItemIndicator></MenuRadioItem>)}
                </MenuRadioGroup>
              </MenuGroup>
            )}
            <MenuSeparator />
            <MenuItem onSelect={() => setDialog("site")}><Icon.Plus size={15} />Connect a site</MenuItem>
            <MenuItem onSelect={() => setDialog("sites")}><Icon.Settings size={15} />Manage sites</MenuItem>
          </MenuContent>
        </Menu>
        <div className="ws-title">
          <span className="ws-title-text" title={title}>{title}</span>
          {jobId && <Badge tone={STATUS_TONE[status] ?? "default"}>{working && <span className="spin" />}{STATUS_TEXT[status] ?? status}</Badge>}
          {!live && jobId && <Badge tone="warning">Reconnecting</Badge>}
          {driver && <Badge tone={driver === "person" ? "warning" : "info"} dot><span className="ws-driver">Browser: {driver === "person" ? "you" : "assistant"}</span></Badge>}
          {(status === "failed" || status === "interrupted") && <button type="button" className="btn ghost sm" onClick={() => api.resume(jobId).catch(guard)}><Icon.Retry size={14} />Resume</button>}
        </div>
        <span className="grow" />
        {narrow && view === "work" && (
          <Segmented aria-label="Show" size="sm" value={mobilePane && layout !== "chat" ? "pane" : "chat"}
            onValueChange={(v) => { if (v === "pane") { if (layout === "chat") setLayout("split"); setMobilePane(true); } else setMobilePane(false); }}
            items={[{ value: "chat", label: "Chat" }, { value: "pane", label: "Site" }]} />
        )}
        {!narrow && <Menu open={menu === "layout"} onOpenChange={(o) => setMenu(o ? "layout" : "")}>
          <Tip content="Layout"><MenuTrigger className="btn ghost sm ws-layout-btn" aria-label={`Layout: ${LAYOUTS.find((l) => l.id === layout)?.label}`}>
            <Icon.Layout size={15} /><span className="ws-hide-sm">{LAYOUTS.find((l) => l.id === layout)?.label}</span><Icon.ChevronDown size={13} />
          </MenuTrigger></Tip>
          <MenuContent side="bottom" align="end" sideOffset={6}>
            <MenuGroup>
              <MenuGroupLabel>Layout</MenuGroupLabel>
              <MenuRadioGroup value={layout} onValueChange={(v) => { if (isLayout(v)) { setMenu(""); setLayout(v); setView("work"); } }}>
                {LAYOUTS.filter((l) => !narrow || l.id === "chat" || l.id === "split").map((l) => (
                  <MenuRadioItem key={l.id} value={l.id} aria-keyshortcuts={narrow ? undefined : l.key}><span className="grow"><b>{l.label}</b><small>{l.hint}</small></span>{!narrow && <kbd className="menu-kbd">{l.key}</kbd>}<MenuItemIndicator><Icon.Check size={14} /></MenuItemIndicator></MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuGroup>
            {!narrow && <>
              <MenuSeparator />
              <MenuItem onSelect={swap} shortcut="s"><Icon.Equal size={15} />{swapped ? "Browser on the right" : "Browser on the left"}</MenuItem>
              <MenuItem onSelect={resetSizes}><Icon.Retry size={15} />Reset pane sizes</MenuItem>
            </>}
          </MenuContent>
        </Menu>}
        <NotificationBell onOpen={openNote} />
        <Tip content={theme === "dark" ? "Light theme" : "Dark theme"}>
          <button type="button" className="icon-btn ws-hide-sm" aria-label={theme === "dark" ? "Light theme" : "Dark theme"} onClick={() => saveTheme(document.documentElement.dataset.theme === "dark" || (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches) ? "light" : "dark")}>
            {theme === "dark" ? <Icon.Sun size={17} /> : <Icon.Moon size={17} />}
          </button>
        </Tip>
        <Menu>
          <MenuTrigger className="icon-btn" aria-label="Chat actions"><Icon.More size={18} /></MenuTrigger>
          <MenuContent side="bottom" align="end" sideOffset={6}>
            <MenuItem onSelect={newChat}><Icon.Plus size={15} />New chat</MenuItem>
            <MenuItem disabled={!jobId} onSelect={() => setPinned(prefs.togglePin(jobId))}><Icon.Pin size={15} />{pinned.includes(jobId) ? "Unpin chat" : "Pin chat"}</MenuItem>
            <MenuItem disabled={!jobId} onSelect={() => setRenaming(true)}><Icon.Edit size={15} />Rename</MenuItem>
            <MenuItem disabled={!jobId} onSelect={() => void deleteChat(jobId)}><Icon.Trash size={15} />Delete chat</MenuItem>
            <MenuItem disabled={!jobId} onSelect={() => copy(`${location.origin}${location.pathname}?site=${siteId}&job=${jobId}`)}><Icon.Share size={15} />Copy link to this chat</MenuItem>
            <MenuSeparator />
            {canInstall && <MenuItem onSelect={() => void installApp()}><Icon.Window size={15} />Install as an app</MenuItem>}
            {!isInstalled() && <MenuItem onSelect={toggleFullscreen}><Icon.Monitor size={15} />Full screen</MenuItem>}
            <MenuItem onSelect={() => { setSettingsAt("general"); setView("settings"); }}><Icon.Settings size={15} />Settings</MenuItem>
          </MenuContent>
        </Menu>
        {site && <button type="button" className="btn sm ws-deploy" aria-label="Deploy to the live site" onClick={() => setDeploying(true)}>
          <Icon.Upload size={15} /><span className="ws-hide-sm">Deploy</span>
        </button>}
        <button type="button" className="btn primary sm ws-review" aria-label={`Review changes${changeCount ? `, ${changeCount}` : ""}`} onClick={() => showTab("changes")}>
          <Icon.List size={15} className="ws-show-sm" /><span className="ws-hide-sm">Review changes</span>{changeCount > 0 && <span className="btn-count num">{changeCount}</span>}
        </button>
      </header>

      {deploying && site && <DeployDialog siteId={site.id} siteName={site.name} onClose={() => setDeploying(false)} />}
      <div className="ws-body">
        {sideOn && <div className={cx("ws-side", !sbOpen && "folded")}>{sidebar}</div>}
        {narrow && (
          <Sheet open={drawer} onOpenChange={setDrawer} label="Menu">
            {sidebar}
          </Sheet>
        )}

        {view === "settings" ? (
          <main className="ws-settings thin-scroll">
            <SettingsView key={settingsAt} initial={settingsAt} sites={sites} me={me} model={pick} onModel={choose} fallbackModel={project?.model ?? health?.model}
              approval={mode} onApproval={(m) => void changeMode(m)} layout={layout} onLayout={setLayout} onClose={() => setView("work")}
              onAddSite={() => setDialog("site")} onManageSites={() => setDialog("sites")} onInstructions={() => setDialog("instructions")} onPassword={() => setDialog("password")}
              onToken={() => setDialog("token")} onJira={() => setDialog("jira")} onSignOut={() => void signOut()} onSites={refreshSites}
              onHealthChanged={() => { setSwapped(prefsWs.swapped()); setWsTick((n) => n + 1); }} />
          </main>
        ) : (
          <div className="ws-main" ref={mainRef} data-tick={wsTick} style={{ ["--chat-w" as string]: `${chatWidth}px` }}>
            {showChat && (
              <section className={cx("ws-chat", !both && "solo")} aria-label="Chat">
                {problem && <div className="banner error top" role="alert"><span>{problem}</span><button type="button" aria-label="Dismiss" onClick={() => setProblem("")}><Icon.Close size={14} /></button></div>}
                <Transcript items={timeline} model={model} busy={answering} working={working} welcome={welcome}
                  onAsk={(t) => void send(t, []).catch(() => {})} onAnswer={(a, ok, r) => void answer(a, ok, r)} onCopy={copy} onOpen={openInPreview}
                  onBrowser={() => showTab("browser")} onEdit={(t) => setDraft({ text: t, n: Date.now() })}
                  onRetry={(t) => { if (t && (status === "completed" || status === "failed")) void send(t, []).catch(() => {}); }}
                  siteId={siteId} onNeverAskLayout={neverAskLayout} subagents={subagents} onDeploy={site ? () => setDeploying(true) : undefined} />
                <BackgroundStrip jobs={backgroundJobs.filter((j) => j.id !== jobId)} speedRuns={speedRuns} titles={titles} onOpen={openJob} />
                {composer(false)}
              </section>
            )}
            {both && (
              <div className="ws-divider" role="separator" aria-orientation="vertical" aria-label="Resize the chat" tabIndex={0}
                aria-valuemin={320} aria-valuemax={1200} aria-valuenow={chatWidth}
                onPointerDown={dragFrom} onDoubleClick={resetSizes}
                onKeyDown={(e) => {
                  const step = e.shiftKey ? 80 : 24;
                  const dir = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
                  if (!dir) return;
                  e.preventDefault();
                  const next = Math.max(320, Math.min(1200, chatWidth + (swapped ? -dir : dir) * step));
                  setChatW(next); prefsWs.setChatWidth(next);
                }} />
            )}
            {showPane && (
              <section className="ws-pane" aria-label="Browser">
                {paneTabs}
                {browserOnly && !narrow && (
                  <div className="ws-dock">
                    {composer(true)}
                    <Tip content="Open the chat"><button type="button" className="icon-btn" aria-label="Open the chat" onClick={() => setLayout("split")}><Icon.Chat size={17} /></button></Tip>
                  </div>
                )}
              </section>
            )}
          </div>
        )}
      </div>

      <UiRoot />
      {renaming && jobId && <RenameDialog current={title} onClose={() => setRenaming(false)}
        onSave={(t) => { setTitles(prefs.setTitle(jobId, t)); setRenaming(false); say(t.trim() ? "Chat renamed" : "Name reset"); }} />}
      {dialog === "site" && <SiteDialog onClose={() => setDialog("")} onAdded={(s) => { refreshSites(); setSiteId(s.id); setJobId(""); say((s as any).reconnected ? "Site reconnected" : "Site connected"); }} />}
      {dialog === "sites" && <SitesDialog sites={sites} currentId={siteId} onClose={() => setDialog("")} onChanged={refreshSites}
        onSelect={(id) => { setSiteId(id); setJobId(""); }} onAdd={() => setDialog("site")} />}
      {dialog === "token" && <TokenDialog onClose={() => setDialog("")} />}
      {dialog === "instructions" && <InstructionsDialog onClose={() => setDialog("")} />}
      {dialog === "password" && <PasswordDialog onClose={() => setDialog("")} />}
      {dialog === "jira" && <JiraDialog onClose={() => setDialog("")} />}
      {docsFor && projects.find((p) => p.id === docsFor) && <DocumentsDialog project={projects.find((p) => p.id === docsFor)!} onClose={() => setDocsFor("")}
        onOpenJob={(id) => { refreshJobs(); openProject(docsFor, true); setJobId(id); }} />}
      {projectDialog && <ProjectDialog sites={sites} siteId={siteId} project={projectDialog === "new" ? undefined : projects.find((p) => p.id === projectDialog)}
        onClose={() => setProjectDialog("")}
        onSaved={(p) => {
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

/**
 * The Browser tab: the assistant's own browsers, watched live. "Live browser" is the one it clicks through pages
 * with (frames as it works); "wp-admin" is its signed-in admin browser, which the person can take over.
 */
/** Agent tools whose results change what the Health tab shows. */
const HEALTH_TOOLS = new Set(["update_plugin", "update_plugins", "rollback_plugin", "pagespeed_report", "site_health", "health_cycle", "mark_finding", "list_plugins"]);

function AgentBrowser({ jobId, site, ctxPage, reloadKey, navigate, frames, working, waiting, onDriver }: {
  jobId: string; site?: Site; ctxPage?: string; reloadKey: number; navigate?: { url: string; n: number }; frames: BrowserFrame[]; working: boolean; waiting: boolean;
  onDriver: (d: "assistant" | "person" | null) => void;
}) {
  // One browser on screen. It is the chat's own browser (tabs, take control). Only a chat that cannot have it (no
  // wp-admin access) and whose assistant used the older page browser shows that one instead - never both, no switch.
  const [adminOpen, setAdminOpen] = useState(false);
  const driver = useCallback((d: "assistant" | "person" | null) => { setAdminOpen(d !== null); onDriver(d); }, [onDriver]);
  if (!jobId) {
    return (
      <div className="pv2-empty">
        <span className="viewfinder"><Icon.Window size={22} /></span>
        <b>The assistant’s browser</b>
        <p>When Livecrafts works in wp-admin, you watch it here, live, and can take control at any time.</p>
      </div>
    );
  }
  const legacy = frames.length > 0 && !adminOpen;
  return (
    <div className="ab">
      <div className="ab-stage">
        {legacy
          ? <LiveBrowserPane jobId={jobId} siteUrl={site?.url} siteId={site?.id} pageUrl={ctxPage} reloadKey={reloadKey} navigate={navigate} frames={frames} liveSignal={frames.at(-1)?.seq ?? 0} />
          : <BrowserPane jobId={jobId} running={working} waiting={waiting} onDriver={driver} />}
      </div>
    </div>
  );
}

/** Rename a chat (kept in this browser). An empty name goes back to the first words of the chat. */
function RenameDialog({ current, onClose, onSave }: { current: string; onClose: () => void; onSave: (title: string) => void }) {
  const [t, setT] = useState(current);
  return (
    <Modal size="sm" title="Rename chat" description="Only in this browser. Leave it empty to use the first words of the chat." onClose={onClose}
      footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="submit" form="rename-chat" className="btn primary">Save</button></>}>
      <form id="rename-chat" onSubmit={(e) => { e.preventDefault(); onSave(t); }}>
        <label className="field"><span className="sr-only">Name</span>
          <input className="input" data-autofocus value={t} onChange={(e) => setT(e.target.value)} maxLength={120} onFocus={(e) => e.currentTarget.select()} />
        </label>
      </form>
    </Modal>
  );
}

/** What runs while the person is in this chat: other chats and speed tests. One line, each item opens its chat. */
function BackgroundStrip({ jobs, speedRuns, titles, onOpen }: { jobs: JobSummary[]; speedRuns: SpeedRunSummary[]; titles: Record<string, string>; onOpen: (id: string) => void }) {
  if (!jobs.length && !speedRuns.length) return null;
  const name = (j: JobSummary) => titles[j.id] || (j.prompt.length > 40 ? j.prompt.slice(0, 39) + "…" : j.prompt);
  return (
    <div className="bg-strip" role="status" aria-label="Running in the background">
      <span className="bg-chip">Background</span>
      {jobs.slice(0, 3).map((j) => (
        <button key={j.id} type="button" className="bg-item" onClick={() => onOpen(j.id)} title="Open this chat">
          {j.status === "waiting_approval" ? <Icon.Alert size={12} /> : <span className="spin" />}{name(j)}{j.status === "waiting_approval" ? " · needs you" : ""}
        </button>
      ))}
      {jobs.length > 3 && <span className="bg-more">+{jobs.length - 3} more</span>}
      {speedRuns.length > 0 && <span className="bg-item static"><span className="spin" />Speed test{speedRuns.length > 1 ? `s (${speedRuns.length})` : ""}</span>}
    </div>
  );
}
