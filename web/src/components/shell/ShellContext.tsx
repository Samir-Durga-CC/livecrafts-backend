import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import { ApiError, api, getToken, setToken } from "../../api";
import { isCentral, type AccountInfo, type AutopilotState, type JobSummary, type Project, type Site } from "../../types";
import type { SpeedRunSummary } from "../../speed";
import { prefs, titleOf } from "../../util";
import { navigate, runHref } from "../../router";
import { isSiteMuted, notify } from "../../notify";
import { confirmAction, toast } from "../ui";

export type Me = { root: boolean; account: AccountInfo | null } | null;
export type ShellDialog = "" | "site" | "website" | "sites" | "token" | "instructions" | "password" | "jira";
type Health = { model: string; authRequired: boolean } | null;

/**
 * What every page shares, loaded once by the shell and kept fresh: who is signed in, the sites, every chat and what
 * is running, the projects, and (for staff) what Automation needs. Pages read it instead of fetching their own copy.
 */
export interface ShellData {
  me: Me;
  health: Health;
  sites: Site[];
  /** HTML websites, without WordPress. The chat edits their files; Automation, plugins and the Library cannot use them. */
  webSites: Site[];
  /** Both kinds: for everything that is not WordPress-only (chats, projects, names). */
  allSites: Site[];
  jobs: JobSummary[];
  projects: Project[];
  background: { jobs: JobSummary[]; speedRuns: SpeedRunSummary[] };
  autopilot: AutopilotState | null;
  titles: Record<string, string>;
  pinned: string[];
  /** The last poll of the backend answered (false: the footer says "Reconnecting"). */
  online: boolean;
  /** At least one load finished (before that, lists show skeletons, not "nothing here"). */
  loaded: boolean;
  client: boolean;
}

export interface ShellApi extends ShellData {
  refresh: () => void;
  refreshJobs: () => void;
  refreshSites: () => void;
  /** Put a just-saved project on the list before the next refresh brings it. */
  setProjects: Dispatch<SetStateAction<Project[]>>;
  openDialog: (d: ShellDialog) => void;
  dialog: ShellDialog;
  openBackground: () => void;
  backgroundOpen: boolean;
  closeBackground: () => void;
  /** Show the sign-in screen (a 401 from any page). */
  requireSignIn: (reason?: string) => void;
  signIn: string | null;
  togglePin: (id: string) => void;
  deleteChat: (id: string) => Promise<boolean>;
  /** Open a chat (or a site, or a new chat) in the chat page. */
  openChat: (to: { jobId?: string; siteId?: string; projectId?: string }) => void;
  slots: { left: HTMLElement | null; right: HTMLElement | null };
  setLeftSlot: (el: HTMLElement | null) => void;
  setRightSlot: (el: HTMLElement | null) => void;
  /** The chat's Focus layout hides the sidebar. */
  focus: boolean;
  setFocus: (on: boolean) => void;
  titleOf: (j: JobSummary) => string;
  /**
   * The central agent's drawer (DORA over every website, components/CentralAgent.tsx). `prompt` is sent as soon as it
   * opens (the Websites agent bar); `jobId` opens that conversation; `fresh` starts a new one.
   */
  central: CentralRequest | null;
  openCentral: (to?: { prompt?: string; jobId?: string; fresh?: boolean }) => void;
  closeCentral: () => void;
  /**
   * One website's chats in a panel beside the page (components/SitePanel.tsx): the chat that needs the person, else
   * the running one, else today's latest, else a new one. `prompt` is sent there. Only one side panel is open at a
   * time: opening this closes DORA's drawer and the other way round.
   */
  sitePanel: SitePanelRequest | null;
  openSitePanel: (to: { siteId: string; prompt?: string; jobId?: string; fresh?: boolean }) => void;
  closeSitePanel: () => void;
}
export interface CentralRequest { prompt?: string; jobId?: string; fresh?: boolean; n: number }
/** One website's side panel (components/SitePanel.tsx): its chats without leaving the page. */
export interface SitePanelRequest { siteId: string; prompt?: string; jobId?: string; fresh?: boolean; n: number }

const Ctx = createContext<ShellApi | null>(null);

export function useShell(): ShellApi {
  const c = useContext(Ctx);
  if (!c) throw new Error("useShell outside <ShellProvider>");
  return c;
}
/** The shell when there is one (a page can also render on its own, e.g. in a test or the widget). */
export function useShellMaybe(): ShellApi | null { return useContext(Ctx); }

export function ShellProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me>(null);
  const [health, setHealth] = useState<Health>(null);
  const [sites, setSites] = useState<Site[]>([]);
  const [webSites, setWebSites] = useState<Site[]>([]);
  const allSites = useMemo(() => [...sites, ...webSites], [sites, webSites]);
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [background, setBackground] = useState<ShellData["background"]>({ jobs: [], speedRuns: [] });
  const [autopilot, setAutopilot] = useState<AutopilotState | null>(null);
  const [titles, setTitles] = useState(prefs.titles());
  const [pinned, setPinned] = useState(prefs.pins());
  const [online, setOnline] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [dialog, setDialog] = useState<ShellDialog>("");
  const [backgroundOpen, setBackgroundOpen] = useState(false);
  const [central, setCentral] = useState<CentralRequest | null>(null);
  const [sitePanel, setSitePanel] = useState<SitePanelRequest | null>(null);
  const panelN = useRef(0);
  const openCentral = useCallback((to: { prompt?: string; jobId?: string; fresh?: boolean } = {}) => { setSitePanel(null); setCentral(() => ({ ...to, n: ++panelN.current })); }, []);
  const closeCentral = useCallback(() => setCentral(null), []);
  const openSitePanel = useCallback((to: { siteId: string; prompt?: string; jobId?: string; fresh?: boolean }) => { setCentral(null); setSitePanel(() => ({ ...to, n: ++panelN.current })); }, []);
  const closeSitePanel = useCallback(() => setSitePanel(null), []);
  const [signIn, setSignIn] = useState<string | null>(null);
  const [leftSlot, setLeftSlot] = useState<HTMLElement | null>(null);
  const [rightSlot, setRightSlot] = useState<HTMLElement | null>(null);
  const [focus, setFocus] = useState(false);
  const slots = useMemo(() => ({ left: leftSlot, right: rightSlot }), [leftSlot, rightSlot]);
  const client = me?.account?.role === "client";

  const on401 = useCallback((e: unknown) => {
    if (e instanceof ApiError && e.status === 401) { const had = !!getToken(); setToken(""); setSignIn(had ? "Your sign-in has ended. Sign in again." : ""); return true; }
    return false;
  }, []);

  const refreshJobs = useCallback(() => {
    api.jobs().then((j) => { setJobs(j); setOnline(true); setLoaded(true); }).catch((e) => { if (!on401(e)) setOnline(false); });
    api.backgroundTasks().then((r) => setBackground({ jobs: r.jobs ?? [], speedRuns: r.speedRuns ?? [] })).catch(() => {});
  }, [on401]);
  const refreshSites = useCallback(() => {
    api.sites().then(setSites).catch(on401);
    api.webSites().then(setWebSites).catch(() => {}); // not open to client accounts
    api.projects().then(setProjects).catch(() => {});
  }, [on401]);
  const refreshAutopilot = useCallback(() => { api.autopilot().then(setAutopilot).catch(() => setAutopilot(null)); }, []);
  const refresh = useCallback(() => { refreshJobs(); refreshSites(); if (!client) refreshAutopilot(); }, [refreshJobs, refreshSites, refreshAutopilot, client]);

  // First load: health says whether a sign-in is needed; then everything else.
  useEffect(() => {
    api.health().then((h) => { setHealth({ model: h.model, authRequired: h.authRequired }); if (h.authRequired && !getToken()) setSignIn(""); })
      .catch(() => setOnline(false));
    api.me().then(setMe).catch(() => setMe(null));
    refreshJobs(); refreshSites();
  }, [refreshJobs, refreshSites]);
  useEffect(() => { if (me && !client) { refreshAutopilot(); } }, [me, client, refreshAutopilot]);

  // Keep it fresh: chats every 5 s, Automation every 15 s, sites and projects every minute when visible;
  // when hidden/in another app, still poll every 15 s so background sessions, cron jobs and escalations fire desktop alerts.
  const tick = useRef(0);
  useEffect(() => {
    const t = window.setInterval(() => {
      tick.current++;
      if (document.visibilityState !== "visible") {
        if (tick.current % 3 === 0) {
          refreshJobs();
          if (!client) { refreshAutopilot(); }
        }
        return;
      }
      refreshJobs();
      if (tick.current % 3 === 0 && !client) { refreshAutopilot(); }
      if (tick.current % 12 === 0) refreshSites();
    }, 5000);
    const back = () => { if (document.visibilityState === "visible") { refreshJobs(); if (!client) { refreshAutopilot(); } } };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", back); window.removeEventListener("focus", back); };
  }, [refreshJobs, refreshSites, refreshAutopilot, client]);

  // Global notifications: individual sessions, cron/routine runs (start & finish), and escalations.
  const seenJobs = useRef<Map<string, JobSummary["status"]> | null>(null);
  useEffect(() => {
    if (!loaded) return;
    const prev = seenJobs.current;
    const next = new Map(jobs.map((j) => [j.id, j.status] as const));
    seenJobs.current = next;
    if (!prev) return;
    const openJobId = new URLSearchParams(location.search).get("job");
    for (const j of jobs) {
      const was = prev.get(j.id);
      if (was === j.status) continue;
      if (!was && j.status !== "completed" && j.status !== "failed" && j.status !== "waiting_approval") continue;
      const looking = j.id === openJobId && !document.hidden && document.hasFocus();
      if (looking) continue;
      // DORA's own conversation lives in its drawer; the threads it starts notify for themselves.
      if (isCentral(j)) continue;
      const name = titleOf(j, titles);
      const url = j.siteId ? `/?site=${encodeURIComponent(j.siteId)}&job=${encodeURIComponent(j.id)}` : `/?job=${encodeURIComponent(j.id)}`;
      // an Automation run says which website and which routine, and opens its run page
      if (j.origin?.kind === "automation") {
        const site = sites.find((x) => x.id === j.siteId)?.name ?? "a website";
        const at = runHref(j.origin.taskId, j.siteId);
        if (j.status === "completed") notify({ key: `job:${j.id}:completed`, siteId: j.siteId || undefined, section: "autopilot", title: `Scheduled task completed for ${site}`, body: j.origin.title, url: at, tone: "ok" });
        else if (j.status === "failed") notify({ key: `job:${j.id}:failed`, siteId: j.siteId || undefined, section: "autopilot", title: `Scheduled task failed on ${site}`, body: j.origin.title, url: at, tone: "error" });
        else if (j.status === "waiting_approval") notify({ key: `job:${j.id}:waiting_approval`, siteId: j.siteId || undefined, section: "autopilot", title: `${site} needs your review`, body: j.origin.title, url: at, tone: "warn" });
        continue;
      }
      if (j.status === "completed") notify({ key: `job:${j.id}:completed`, siteId: j.siteId || undefined, section: "chat", title: "Session finished", body: name, url, tone: "ok" });
      else if (j.status === "failed") notify({ key: `job:${j.id}:failed`, siteId: j.siteId || undefined, section: "chat", title: "Session stopped with a problem", body: name, url, tone: "error" });
      else if (j.status === "waiting_approval") notify({ key: `job:${j.id}:waiting_approval`, siteId: j.siteId || undefined, section: "chat", title: "DORA needs your OK", body: name, url, tone: "warn" });
    }
  }, [jobs, loaded, titles, sites]);

  const seenTasks = useRef<Map<string, string> | null>(null);
  useEffect(() => {
    if (!autopilot) return;
    const prev = seenTasks.current;
    const next = new Map(autopilot.recent.map((t) => [t.id, t.status] as const));
    seenTasks.current = next;
    if (!prev) return;
    for (const t of autopilot.recent) {
      const was = prev.get(t.id);
      if (was === t.status) continue;
      if (t.runs.length > 0 && t.runs.every((r) => isSiteMuted(r.siteId))) continue;
      if (t.status === "active") {
        notify({ key: `rtn:${t.id}:active`, section: "autopilot", title: "Routine started", body: t.title, url: runHref(t.id) });
      } else if (t.status === "review") {
        notify({ key: `rtn:${t.id}:review`, section: "autopilot", title: "Routine needs your review", body: t.title, url: runHref(t.id), tone: "warn" });
      } else if (t.status === "done") {
        const failed = t.runs.filter((r) => r.state === "failed" && !isSiteMuted(r.siteId)).length;
        notify({
          key: `rtn:${t.id}:done`,
          section: "autopilot",
          title: failed ? "Routine finished with issues" : "Routine finished",
          body: failed ? `${t.title} · ${failed} site${failed === 1 ? "" : "s"} failed` : t.title,
          url: runHref(t.id),
          tone: failed ? "error" : "ok",
        });
      }
    }
  }, [autopilot]);

  const seenEsc = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!autopilot) return;
    const keyOf = (e: { taskId: string; siteId: string; since: string }) => `${e.taskId}:${e.siteId}:${e.since}`;
    const prev = seenEsc.current;
    const next = new Set(autopilot.escalations.map(keyOf));
    seenEsc.current = next;
    if (!prev) return;
    for (const e of autopilot.escalations) {
      const k = keyOf(e);
      if (prev.has(k)) continue;
      const siteName = sites.find((s) => s.id === e.siteId)?.name ?? e.siteId;
      const url = e.jobId ? `/?site=${encodeURIComponent(e.siteId)}&job=${encodeURIComponent(e.jobId)}` : "/autopilot";
      notify({
        key: `esc:${k}`,
        siteId: e.siteId,
        section: "escalation",
        title: `${e.severity} Escalation: ${e.title}`,
        body: `${siteName} — ${e.what}`,
        url,
        tone: "error",
      });
    }
  }, [autopilot, sites]);

  // Names and pins live in this browser; the chat page changes them too.
  useEffect(() => {
    const on = () => { setTitles(prefs.titles()); setPinned(prefs.pins()); };
    window.addEventListener("lc:prefs", on);
    window.addEventListener("storage", on);
    return () => { window.removeEventListener("lc:prefs", on); window.removeEventListener("storage", on); };
  }, []);

  const togglePin = useCallback((id: string) => setPinned(prefs.togglePin(id)), []);
  const deleteChat = useCallback(async (id: string) => {
    const j = jobs.find((x) => x.id === id);
    const running = !!(j && (j.status === "running" || j.status === "queued"));
    const ok = await confirmAction({
      title: running ? "Stop and delete this chat?" : "Delete this chat?",
      description: running
        ? "It is working right now. Deleting it stops the run and removes the chat from your history."
        : "The conversation is removed from your history. Changes it made to the site stay, and so do its drafts in Review changes.",
      confirmLabel: running ? "Stop and delete" : "Delete chat",
      destructive: true,
    });
    if (!ok) return false;
    try {
      await api.deleteJob(id);
      if (prefs.pins().includes(id)) setPinned(prefs.togglePin(id));
      setJobs((list) => list.filter((x) => x.id !== id));
      toast("Chat deleted.");
      return true;
    } catch (e) { toast.error((e as Error).message); return false; }
  }, [jobs]);

  const openChat = useCallback((to: { jobId?: string; siteId?: string; projectId?: string }) => {
    const q = new URLSearchParams();
    const j = to.jobId ? jobs.find((x) => x.id === to.jobId) : undefined;
    const site = to.siteId ?? j?.siteId;
    if (site) q.set("site", site);
    if (to.projectId) q.set("project", to.projectId);
    if (to.jobId) q.set("job", to.jobId);
    navigate(q.toString() ? `/?${q.toString()}` : "/chat");
  }, [jobs]);

  const value = useMemo<ShellApi>(() => ({
    me, health, sites, webSites, allSites, jobs, projects, background, autopilot, titles, pinned, online, loaded, client,
    refresh, refreshJobs, refreshSites, setProjects, openDialog: setDialog, dialog,
    openBackground: () => setBackgroundOpen(true), backgroundOpen, closeBackground: () => setBackgroundOpen(false),
    requireSignIn: (reason?: string) => { setToken(""); setSignIn(reason ?? ""); }, signIn,
    togglePin, deleteChat, openChat, slots, setLeftSlot, setRightSlot, focus, setFocus,
    titleOf: (j: JobSummary) => titleOf(j, titles),
    central, openCentral, closeCentral, sitePanel, openSitePanel, closeSitePanel,
  }), [me, health, sites, webSites, jobs, projects, background, autopilot, titles, pinned, online, loaded, client, refresh, refreshJobs, refreshSites, dialog, backgroundOpen, signIn, togglePin, deleteChat, openChat, slots, focus, central, openCentral, closeCentral, sitePanel, openSitePanel, closeSitePanel]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/**
 * Put something in the shell's top bar: `left` (where you are: the site, the chat's title and status) or `right`
 * (this page's actions). Renders nothing outside the shell.
 */
export function HeaderSlot({ side, children }: { side: "left" | "right"; children: ReactNode }) {
  const shell = useShellMaybe();
  const el = shell?.slots[side];
  return el ? createPortal(children, el) : null;
}
