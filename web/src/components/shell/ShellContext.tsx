import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import { ApiError, api, getToken, setToken } from "../../api";
import type { AccountInfo, AutopilotState, JobSummary, Project, Site } from "../../types";
import type { SpeedRunSummary } from "../../speed";
import { prefs, titleOf } from "../../util";
import { navigate } from "../../router";
import { confirmAction, toast } from "../ui";

export type Me = { root: boolean; account: AccountInfo | null } | null;
export type ShellDialog = "" | "site" | "sites" | "token" | "instructions" | "password" | "jira";
type Health = { model: string; authRequired: boolean } | null;

/**
 * What every page shares, loaded once by the shell and kept fresh: who is signed in, the sites, every chat and what
 * is running, the projects, and (for staff) what Automation needs. Pages read it instead of fetching their own copy.
 */
export interface ShellData {
  me: Me;
  health: Health;
  sites: Site[];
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
}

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
  useEffect(() => { if (me && !client) refreshAutopilot(); }, [me, client, refreshAutopilot]);

  // Keep it fresh: chats every 5 s, sites and projects every minute, Automation every 30 s; only while the tab is seen.
  const tick = useRef(0);
  useEffect(() => {
    const t = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      tick.current++;
      refreshJobs();
      if (tick.current % 6 === 0 && !client) refreshAutopilot();
      if (tick.current % 12 === 0) refreshSites();
    }, 5000);
    const back = () => { if (document.visibilityState === "visible") refreshJobs(); };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", back); window.removeEventListener("focus", back); };
  }, [refreshJobs, refreshSites, refreshAutopilot, client]);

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
    me, health, sites, jobs, projects, background, autopilot, titles, pinned, online, loaded, client,
    refresh, refreshJobs, refreshSites, setProjects, openDialog: setDialog, dialog,
    openBackground: () => setBackgroundOpen(true), backgroundOpen, closeBackground: () => setBackgroundOpen(false),
    requireSignIn: (reason?: string) => { setToken(""); setSignIn(reason ?? ""); }, signIn,
    togglePin, deleteChat, openChat, slots, setLeftSlot, setRightSlot, focus, setFocus,
    titleOf: (j: JobSummary) => titleOf(j, titles),
  }), [me, health, sites, jobs, projects, background, autopilot, titles, pinned, online, loaded, client, refresh, refreshJobs, refreshSites, dialog, backgroundOpen, signIn, togglePin, deleteChat, openChat, slots, focus]);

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
