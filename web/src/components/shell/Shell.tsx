import { ProjectDialog } from "../ProjectDialog";
import { HistorySearch } from "../HistorySearch";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Menu, MenuContent, MenuGroup, MenuGroupLabel, MenuItem, MenuItemIndicator, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { api, getWorkspace, setToken, switchWorkspace, type WorkspaceList } from "../../api";
import { NameModal } from "../NameModal";
import { Icon, Lu } from "../../icons";
import { markRead, registerServiceWorker } from "../../notify";
import { navigate, catchLinks, runHref, type Route, type RouteKey } from "../../router";
import { isCentral, isRun, type JobSummary } from "../../types";
import { CentralDrawer } from "../CentralAgent";
import { SitePanel } from "../SitePanel";
import { BackgroundPanel } from "../BackgroundPanel";
import { InstructionsDialog, PasswordDialog } from "../AccountDialogs";
import { JiraDialog } from "../JiraDialog";
import { SiteDialog, WebSiteDialog, TokenDialog } from "../Dialogs";
import { NotificationBell } from "../NotificationBell";
import { useFailureAlerts } from "../FailureAlerts";
import { SignIn } from "../SignIn";
import { SitesDialog } from "../SitesDialog";
import { Sheet, Tip, UiRoot, cx, toast, useMediaQuery, useTheme, type ThemePref } from "../ui";
import { useShell } from "./ShellContext";

export { Mark, Wordmark } from "./DoraMark";
import { Mark, Wordmark } from "./DoraMark";

const LABEL: Record<RouteKey, string> = {
  dashboard: "Websites", chat: "Chat", chats: "Chats", autopilot: "Automation", run: "Automation run", support: "Support", tasks: "Tasks",
  admin: "Admin", usage: "Usage", library: "Library", workspace: "Workspace", resources: "Resources",
};

const busy = (j: JobSummary) => j.status === "running" || j.status === "queued";
const MIN_SIDE = 240;
const SIDE_KEY = "lc_sidebar_width";
function useSidebarWidth() {
  const [viewport, setViewport] = useState(window.innerWidth);
  const [preferred, setPreferred] = useState(() => Number(localStorage.getItem(SIDE_KEY)) || 248);
  useEffect(() => {
    const resize = () => setViewport(window.innerWidth);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  const max = Math.max(MIN_SIDE, Math.min(480, viewport - 650));
  const clamp = (px: number) => Math.round(Math.max(MIN_SIDE, Math.min(max, px)));
  const width = clamp(preferred);
  const save = (px: number) => {
    setPreferred(clamp(px));
    try { localStorage.setItem(SIDE_KEY, String(clamp(px))); } catch { /* private browsing */ }
  };
  const divider = (
    <div className="sb-resize" role="separator" aria-label="Resize sidebar" aria-orientation="vertical"
      aria-valuemin={MIN_SIDE} aria-valuemax={max} aria-valuenow={width} tabIndex={0}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) setPreferred(clamp(e.clientX)); }}
      onPointerUp={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) save(e.clientX); }}
      onDoubleClick={() => save(248)}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 40 : 10;
        const next = { ArrowLeft: width - step, ArrowRight: width + step, Home: MIN_SIDE, End: max }[e.key];
        if (next !== undefined) { e.preventDefault(); save(next); }
      }} />
  );
  return { width, divider };
}

const RAIL_KEY = "lc_shell_rail";

/**
 * The one frame around every page: a sidebar (the same on every page), a top bar that stays put (the page's own
 * title and actions go in its slots), the page, and a status line at the foot. Pages switch inside it without a reload.
 */
export function Shell({ route, children }: { route: Route; children: ReactNode }) {
  const shell = useShell();
  useFailureAlerts();
  const wide = useMediaQuery("(min-width: 900px)");
  const sidebar = useSidebarWidth();
  const [rail, setRail] = useState(() => localStorage.getItem(RAIL_KEY) === "1");
  const [sheet, setSheet] = useState(false);
  useEffect(() => catchLinks(), []);
  // Ctrl/Cmd K: every conversation, with the search box ready.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "k") return;
      e.preventDefault();
      if (location.pathname !== "/chats") navigate("/chats");
      setTimeout(() => document.querySelector<HTMLInputElement>(".chats-search")?.focus(), 60);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => { setSheet(false); }, [route.n, wide]);
  // A click on a desktop notification opens its page here.
  useEffect(() => { registerServiceWorker((url) => navigate(url)); }, []);
  const toggleRail = () => setRail((r) => { try { localStorage.setItem(RAIL_KEY, r ? "0" : "1"); } catch { /* private mode */ } return !r; });

  if (shell.signIn !== null) return <><SignIn reason={shell.signIn || undefined} /><UiRoot /></>;

  const running = shell.background.jobs.filter(busy).length + shell.background.speedRuns.length;
  const asking = shell.background.jobs.filter((j) => j.status === "waiting_approval").length;
  const sideShown = wide && !shell.focus && !rail;
  const openNote = (url?: string, section?: Parameters<typeof markRead>[0]) => { if (section) markRead(section); if (url) navigate(url); };

  return (
    <div className={cx("lc-app", `route-${route.key}`, sideShown && "with-side", (shell.central || shell.sitePanel) && "central-open")} style={{ "--sidebar-width": sidebar.width + "px" } as CSSProperties}>
      {sideShown && <div className="app-side"><Sidebar route={route} />{sidebar.divider}</div>}
      <div className="app-col">
        <header className="app-top">
          {wide ? (
            <Tip content={rail ? "Expand the sidebar" : "Collapse the sidebar"}>
              <button type="button" className="icon-btn" aria-label={rail ? "Expand the sidebar" : "Collapse the sidebar"} aria-expanded={!rail} onClick={toggleRail} disabled={shell.focus}><Icon.Sidebar size={18} /></button>
            </Tip>
          ) : (
            <button type="button" className="icon-btn" aria-label="Open the menu" onClick={() => setSheet(true)}><Icon.Menu size={18} /></button>
          )}
          {route.key !== "chat" && <span className="app-crumb">{route.key !== "autopilot" && route.key !== "run" && <><a href="/">Workspace</a> / </>}{route.key ? LABEL[route.key] : "DORA"}</span>}
          <div className="app-slot left" ref={shell.setLeftSlot} />
          <span className="grow" />
          <div className="app-slot right" ref={shell.setRightSlot} />
          <span className="app-top-sep" aria-hidden="true" />
          <Tip content={running ? `${running} running in the background` : "Background work"}>
            <button type="button" className={cx("icon-btn app-bg", (running > 0 || asking > 0) && "on")} onClick={shell.openBackground}
              aria-label={`Background work${running ? `, ${running} running` : ""}${asking ? `, ${asking} need you` : ""}`}>
              <Icon.Logs size={17} />
              {(running > 0 || asking > 0) && <span className={cx("app-bg-count num", asking > 0 && "ask")}>{running + asking}</span>}
            </button>
          </Tip>
          <NotificationBell onOpen={openNote} />
        </header>
        <main className="app-main" id="main">{children}</main>
      </div>
      {!wide && <Sheet open={sheet} onOpenChange={setSheet} label="Menu"><Sidebar route={route} /></Sheet>}
      {shell.backgroundOpen && (
        <BackgroundPanel initial={shell.background} titles={shell.titles} recent={shell.jobs}
          currentJobId={route.key === "chat" ? new URLSearchParams(route.search).get("job") ?? undefined : undefined}
          onOpen={(id) => {
            shell.closeBackground();
            // an Automation run opens on its run page, a chat as a chat
            const j = [...shell.background.jobs, ...shell.jobs].find((x) => x.id === id);
            if (j?.origin?.kind === "automation") navigate(runHref(j.origin.taskId, j.siteId));
            else if (j && isCentral(j)) shell.openCentral({ jobId: id });
            else shell.openChat({ jobId: id });
          }} onClose={shell.closeBackground} />
      )}
      {shell.central && <CentralDrawer />}
      {shell.sitePanel && <SitePanel />}
      <ShellDialogs />
      <UiRoot />
    </div>
  );
}

/** The account and site dialogs, opened from the sidebar, the dashboard or the chat. */
function ShellDialogs() {
  const shell = useShell();
  const close = () => shell.openDialog("");
  switch (shell.dialog) {
    case "site": return <SiteDialog onClose={close} onAdded={(s) => {
      shell.refreshSites();
      toast.success((s as { reconnected?: boolean }).reconnected ? "Site reconnected" : "Site connected");
      navigate(`/?site=${encodeURIComponent(s.id)}`);
    }} />;
    case "website": return <WebSiteDialog onClose={close} onAdded={(s) => {
      shell.refreshSites();
      toast.success(`${s.name} added`);
      navigate("/");
    }} />;
    case "sites": return <SitesDialog sites={shell.sites} currentId="" onClose={close} onChanged={shell.refreshSites}
      onSelect={(id) => { close(); shell.openChat({ siteId: id }); }} onAdd={() => shell.openDialog("site")} />;
    case "token": return <TokenDialog onClose={close} />;
    case "instructions": return <InstructionsDialog onClose={close} />;
    case "password": return <PasswordDialog onClose={close} />;
    case "jira": return <JiraDialog onClose={close} />;
    default: return null;
  }
}

interface NavLink { key: RouteKey | "settings"; href: string; label: string; icon: ReactNode; badge?: number; staff?: boolean }

/** The sidebar: where you can go, your recent chats, and your account. */
function Sidebar({ route }: { route: Route }) {
  const shell = useShell();
  // changes to approve and posts to publish: both wait for the person on Automation
  const approvals = (shell.autopilot?.approvals.length ?? 0) + (shell.autopilot?.posts?.length ?? 0);
  const wide = useMediaQuery("(min-width: 900px)");
  const settingsOn = route.key === "chat" && new URLSearchParams(route.search).get("view") === "settings";
  const main: NavLink[] = [
    { key: "dashboard", href: "/", label: "Websites", icon: <Lu.Monitor size={18} /> },
    { key: "autopilot", href: "/autopilot", label: "Automation", icon: <Lu.Sparkles size={18} />, badge: approvals, staff: true },
    { key: "tasks", href: "/tasks", label: "Tasks", icon: <Lu.CalendarCheck size={18} />, staff: true },
    { key: "support", href: "/support", label: "Support", icon: <Lu.Headset size={18} />, staff: true },
  ];
  const moreItems: NavLink[] = [
    { key: "library", href: "/library", label: "Library", icon: <Lu.Layers size={16} />, staff: true },
    { key: "usage", href: "/model-usage", label: "Usage", icon: <Lu.BarChart size={16} />, staff: true },
    { key: "admin", href: "/admin", label: "Admin", icon: <Lu.ShieldCheck size={16} />, staff: true },
  ];
  // A client sees their websites and their chats; the chat list is their main way around, so it gets a nav row too.
  if (shell.client) main.push({ key: "chats", href: "/chats", label: "All chats", icon: <Lu.Messages size={18} /> });
  const allowed = (n: NavLink) => !shell.client || !n.staff;
  const isActive = (key: NavLink["key"]) =>
    key === "settings" ? settingsOn : (route.key === key || (route.key === "run" && key === "autopilot")) && !settingsOn;
  const link = (n: NavLink) => {
    const on = isActive(n.key);
    const label = n.badge ? `${n.label}, ${n.badge} waiting` : n.label;
    return (
      <a key={n.key} href={n.href} className={cx("sb-link", on && "on")} aria-current={on ? "page" : undefined} aria-label={label}>
        <span className="sb-ico">{n.icon}</span>
        <span className="sb-text">{n.label}</span>
        {!!n.badge && <span className="sb-badge num">{n.badge}</span>}
      </a>
    );
  };
  const visibleMore = moreItems.filter(allowed);
  const moreOn = visibleMore.some((n) => isActive(n.key));
  const moreMenu = visibleMore.length > 0 && (
    <Menu>
      <MenuTrigger className={cx("sb-link sb-more-btn", moreOn && "on")} aria-label="More">
        <span className="sb-ico"><Lu.Puzzle size={18} /></span>
        <span className="sb-text">More</span>
        <Lu.ChevronRight size={14} className="sb-more-chev" />
      </MenuTrigger>
      <MenuContent side={wide ? "right" : "bottom"} align={wide ? "end" : "start"} sideOffset={8} className="sb-more-menu">
        {visibleMore.map((n) => {
          const on = isActive(n.key);
          return (
            <MenuItem key={n.key} className={cx(on && "on")} onSelect={() => navigate(n.href)}>
              {n.icon}<span>{n.label}</span>
            </MenuItem>
          );
        })}
      </MenuContent>
    </Menu>
  );
  const newSession = (
    <button type="button" className="sb-new sb-link" onClick={() => shell.openChat({})}>
      <span className="sb-ico"><Lu.Compose /></span><span className="sb-text">New session</span>
    </button>
  );

  return (
    <aside className="sb" aria-label="Sidebar">
      <div className="sb-head">
        <a href="/" className="sb-brand" aria-label="DORA, all websites"><span className="sb-mark"><Mark size={26} /></span><span className="sb-brand-name"><Wordmark /></span></a>
      </div>
      <Workspace />
      <div className="sb-actions">{newSession}</div>
      <nav className="sb-nav" aria-label="Main">
        <div className="sb-links thin-scroll">
          <div className="sb-group">
            {main.filter(allowed).map(link)}
            {moreMenu}
          </div>
        </div>
        <div className="sb-history thin-scroll"><ChatTree route={route} /></div>
      </nav>
      <Account />
    </aside>
  );
}

/**
 * The workspace the app shows (backend: src/workspaces.ts) and its websites: switch workspace, make a new one, open
 * its settings (/workspace). Switching reloads the page, since everything on screen belongs to one workspace.
 */
function Workspace() {
  const shell = useShell();
  const n = shell.allSites.length;
  const [list, setList] = useState<WorkspaceList | null>(null);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    if (!shell.me || shell.client) return;
    api.workspaces().then((l) => {
      setList(l);
      // Keep the address of the workspace shown, so every request names it (a removed one falls back on the server).
      if (getWorkspace() !== l.current) localStorage.setItem("lc_workspace", l.current);
    }).catch(() => {});
  }, [shell.me, shell.client]);
  const current = list?.workspaces.find((w) => w.id === list.current);
  return (
    <>
      <Menu>
        <MenuTrigger className="sb-ws" aria-label="Workspace and sites">
          <span className="sb-ws-ico" aria-hidden="true">{(current?.name ?? shell.me?.account?.name ?? "L").slice(0, 1).toUpperCase()}</span>
          <span className="sb-ws-meta">
            <strong>{current?.name ?? "Workspace"}</strong>
            <small className="num">{shell.loaded ? `${n} website${n === 1 ? "" : "s"}` : "Loading"}</small>
          </span>
          <Icon.ChevronDown size={14} />
        </MenuTrigger>
        <MenuContent side="bottom" align="start" sideOffset={6} className="sb-ws-menu">
          {list && list.workspaces.length > 0 && <>
            <MenuGroup>
              <MenuGroupLabel>Workspaces</MenuGroupLabel>
              {list.workspaces.map((w) => (
                <MenuItem key={w.id} onSelect={() => { if (w.id !== list.current) switchWorkspace(w.id); }}>
                  <span className="sb-ws-dot" aria-hidden="true">{w.name.slice(0, 1).toUpperCase()}</span>
                  <span className="grow"><b>{w.name}</b><small className="num">{w.sites} website{w.sites === 1 ? "" : "s"} · {w.role === "admin" ? "admin" : "member"}</small></span>
                  {w.id === list.current && <Icon.Check size={15} aria-label="Current workspace" />}
                </MenuItem>
              ))}
              <MenuItem onSelect={() => navigate("/workspace")}><Icon.Settings size={15} />Workspace settings</MenuItem>
              {(shell.me?.root || shell.me?.account?.role === "owner") && <MenuItem onSelect={() => navigate("/resources")}><Lu.Gauge size={15} />Resources (all workspaces)</MenuItem>}
              {list.canCreate && <MenuItem onSelect={() => setCreating(true)}><Icon.Plus size={15} />New workspace</MenuItem>}
            </MenuGroup>
            <MenuSeparator />
          </>}
          <MenuGroup>
            <MenuGroupLabel>Websites</MenuGroupLabel>
            {shell.allSites.slice(0, 8).map((s) => (
              <MenuItem key={s.id} onSelect={() => shell.openChat({ siteId: s.id })}><Icon.Globe size={15} /><span className="grow"><b>{s.name}</b><small className="mono">{s.url.replace(/^https?:\/\//, "").replace(/\/$/, "")}</small></span></MenuItem>
            ))}
            {n > 8 && <MenuItem onSelect={() => navigate("/")}><Icon.Grid size={15} />All {n} websites</MenuItem>}
          </MenuGroup>
          {!shell.client && <>
            <MenuSeparator />
            <MenuItem onSelect={() => shell.openDialog("site")}><Icon.Plus size={15} />Connect a WordPress site</MenuItem>
            <MenuItem onSelect={() => shell.openChat({})}><Icon.Sparkle size={15} />Build a new site</MenuItem>
            <MenuItem onSelect={() => shell.openDialog("sites")}><Icon.Settings size={15} />Manage sites</MenuItem>
          </>}
        </MenuContent>
      </Menu>
      {creating && <NameModal title="New workspace" label="Workspace name" saveLabel="Create workspace"
        description="A workspace has its own websites, members and credentials, so its own credits. You become its admin."
        onClose={() => setCreating(false)}
        onSave={async (name) => { const w = await api.createWorkspace(name); switchWorkspace(w.id); }} />}
    </>
  );
}

const OPEN_KEY = "lc_sb_tree";
const PER_NODE = 5;
const readOpen = (): string[] => { try { const v = JSON.parse(localStorage.getItem(OPEN_KEY) ?? "null"); return Array.isArray(v) ? v : []; } catch { return []; } };

function chatAge(iso: string, now: number) {
  const minutes = Math.floor((now - Date.parse(iso)) / 60000);
  if (!Number.isFinite(minutes) || minutes < 1) return "now";
  if (minutes < 60) return minutes + "m ago";
  if (minutes < 1440) return Math.floor(minutes / 60) + "h ago";
  const days = Math.floor(minutes / 1440);
  return days === 1 ? "1 day ago" : days + " days ago";
}

/**
 * Chat history, the way the work is organised: website, then project, then its chats. A site's own (default) project
 * has no folder of its own - its chats sit right under the site. Pinned chats stay on top; the full, searchable list
 * is "All conversations" (Ctrl/Cmd K).
 */
function ChatTree({ route }: { route: Route }) {
  const shell = useShell();
  const q = route.key === "chat" ? new URLSearchParams(route.search) : null;
  const current = q?.get("job") ?? null;
  const currentJob = current ? shell.jobs.find((j) => j.id === current) : undefined;
  const currentSite = currentJob?.siteId ?? q?.get("site") ?? null;
  const [open, setOpen] = useState<string[]>(readOpen);
  const [order, setOrder] = useState("recent");
  const [filter, setFilter] = useState("all");
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);
  const [creating, setCreating] = useState(false);
  const currentProject = currentJob?.projectId ?? q?.get("project");
  const [search, setSearch] = useState("");
  const [searching, setSearching] = useState(false);
  const searchButton = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(() => localStorage.getItem("lc_projects_folded") !== "1");
  function showProjects(show: boolean) {
    setExpanded(show);
    try { localStorage.setItem("lc_projects_folded", show ? "0" : "1"); } catch { /* private browsing */ }
  }
  function toggleSearch() {
    if (searching) {
      setSearch("");
      searchButton.current?.focus();
    } else {
      showProjects(true);
    }
    setSearching(!searching);
  }
  const [more, setMore] = useState<string[]>([]);
  // The site and project you are in open by themselves, so the chat you are looking at is always in view.
  useEffect(() => {
    const want = [currentSite != null ? `s:${currentSite || "_none"}` : "", currentProject ? `p:${currentProject}` : ""].filter(Boolean);
    if (want.some((k) => !open.includes(k))) setOpen((o) => [...new Set([...o, ...want])]);
  }, [currentSite, currentProject]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (k: string) => setOpen((o) => {
    const next = o.includes(k) ? o.filter((x) => x !== k) : [...o, k];
    try { localStorage.setItem(OPEN_KEY, JSON.stringify(next.slice(-40))); } catch { /* private mode */ }
    return next;
  });

  if (!shell.loaded) return <div className="sb-group" aria-hidden="true"><div className="sb-label">Chat history</div>{[0, 1, 2].map((i) => <div key={i} className="sb-chat-skel skeleton" />)}</div>;

  // Automation runs live on their run page (Automation › run), not here
  const sorted = shell.jobs.filter((j) => !isRun(j) && !isCentral(j)).sort((a, b) => {
    if (order === "title") return shell.titleOf(a).localeCompare(shell.titleOf(b));
    if (order === "oldest") return a.updatedAt.localeCompare(b.updatedAt);
    return b.updatedAt.localeCompare(a.updatedAt);
  });
  const pinned = sorted.filter((j) => shell.pinned.includes(j.id));
  const projectOf = new Map(shell.projects.map((p) => [p.id, p]));
  const live = (j: JobSummary) => busy(j) || j.status === "waiting_approval";
  // websites in order of their latest chat; the one with work going on first
  const bySite = new Map<string, JobSummary[]>();
  for (const j of sorted) { const k = j.siteId || "_none"; bySite.set(k, [...(bySite.get(k) ?? []), j]); }
  for (const site of shell.allSites) if (!bySite.has(site.id)) bySite.set(site.id, []);
  const sites = [...bySite.entries()].sort((a, b) => Number(b[1].some(live)) - Number(a[1].some(live)));
  const siteName = (id: string) => id === "_none" ? "New websites" : shell.allSites.find((s) => s.id === id)?.name ?? "Removed site";

  const term = search.trim().toLowerCase();
  const filtering = !!term || filter !== "all";
  const matches = filtering ? sorted.filter((j) => {
    if (filter === "active" && !busy(j)) return false;
    if (filter === "attention" && !["waiting_approval", "failed", "interrupted", "paused"].includes(j.status)) return false;
    if (filter === "pinned" && !shell.pinned.includes(j.id)) return false;
    return !term || [shell.titleOf(j), j.prompt, projectOf.get(j.projectId)?.name, siteName(j.siteId || "_none")]
      .some((v) => v?.toLowerCase().includes(term));
  }) : [];

  const chat = (j: JobSummary, depth: number) => {
    const on = j.id === current;
    const pin = shell.pinned.includes(j.id);
    const title = shell.titleOf(j);
    const state = busy(j) ? "Working" : j.status === "waiting_approval" ? "Needs approval" : j.status;
    const remove = async () => {
      if (await shell.deleteChat(j.id) && new URLSearchParams(location.search).get("job") === j.id) {
        shell.openChat({ siteId: j.siteId, projectId: j.projectId });
      }
    };
    return (
      <div key={j.id} className={cx("sb-chat", on && "on")} style={{ "--d": depth } as CSSProperties}>
        <a href={`/?${j.siteId ? `site=${encodeURIComponent(j.siteId)}&` : ""}job=${encodeURIComponent(j.id)}`} className="sb-chat-main" aria-current={on ? "page" : undefined} title={title}>
          <span className={cx("sb-state", j.status)} role="img" aria-label={state} title={state} />
          <span className="sb-chat-text"><span>{title}</span></span>
          <time className="sb-chat-when num" dateTime={j.updatedAt}>{chatAge(j.updatedAt, now)}</time>
        </a>
        <Menu>
          <MenuTrigger className="sb-chat-menu" aria-label={`Actions for ${title}`}><Icon.More size={16} /></MenuTrigger>
          <MenuContent side="bottom" align="end" sideOffset={4}>
            <MenuItem onSelect={() => shell.togglePin(j.id)}><Icon.Pin size={15} />{pin ? "Unpin chat" : "Pin chat"}</MenuItem>
            <MenuSeparator />
            <MenuItem className="sb-delete" onSelect={() => void remove()}><Icon.Trash size={15} />Delete chat</MenuItem>
          </MenuContent>
        </Menu>
      </div>
    );
  };
  const chats = (key: string, list: JobSummary[], depth: number) => {
    const all = more.includes(key);
    // the open chat and anything working always show, even past the first five
    const shown = all ? list : list.filter((j, i) => i < PER_NODE || j.id === current || live(j));
    return <>
      {shown.map((j) => chat(j, depth))}
      {shown.length < list.length && <button type="button" className="sb-more" style={{ "--d": depth } as CSSProperties} onClick={() => setMore((m) => [...m, key])}>Show {list.length - shown.length} more</button>}
    </>;
  };
  const node = (key: string, label: string, icon: ReactNode, list: JobSummary[], depth: number, body: ReactNode, add?: () => void) => {
    const isOpen = open.includes(key);
    const asking = list.filter((j) => j.status === "waiting_approval").length;
    return (
      <div key={key} className="sb-node" role="treeitem" aria-expanded={isOpen}>
        <div className="sb-node-row" style={{ "--d": depth } as CSSProperties}>
          <button type="button" className="sb-node-btn" onClick={() => toggle(key)} title={label}>
            <Lu.ChevronRight size={13} className={cx("sb-caret", isOpen && "open")} />
            <span className="sb-node-ico">{icon}</span>
            <span className="sb-node-text">{label}</span>
            {asking > 0 ? <span className="sb-node-ask num" title={`${asking} need${asking === 1 ? "s" : ""} you`}>{asking}</span>
              : <span className="sb-node-n num">{list.length}</span>}
          </button>
          {add && <Tip content="New chat here" side="right" delay={200}><button type="button" className="sb-node-add" aria-label={`New chat in ${label}`} onClick={add}><Lu.Plus size={14} /></button></Tip>}
        </div>
        {isOpen && <div role="group">{body}</div>}
      </div>
    );
  };

  return (
    <div className="sb-group sb-recent">
      <div className="sb-conversations">
        <a href="/chats" className={cx("sb-allchats", route.key === "chats" && "on")} aria-current={route.key === "chats" ? "page" : undefined} aria-keyshortcuts="Control+K Meta+K">
          <Lu.Messages size={16} /><span className="grow">All conversations</span><kbd className="sb-kbd">{IS_MAC ? "⌘" : "Ctrl"} K</kbd>
        </a>
        <button ref={searchButton} type="button" className="icon-btn sb-action" aria-expanded={searching}
          aria-label={searching ? "Close chat search" : "Search conversations"} onClick={toggleSearch}>
          {searching ? <Icon.Close size={16} /> : <Icon.Search size={16} />}
        </button>
      </div>
      {searching && <HistorySearch value={search} onChange={setSearch} onClose={toggleSearch} />}
      {!filtering && pinned.length > 0 && <>
        <div className="sb-label">Pinned</div>
        {pinned.map((j) => chat(j, 0))}
        <div className="sb-gap" />
      </>}
      <div className="sb-label sb-projects">
        <button type="button" className="sb-fold" aria-expanded={expanded} onClick={() => {
          if (expanded && searching) { setSearching(false); setSearch(""); }
          showProjects(!expanded);
        }}>
          Projects <Lu.ChevronRight size={14} className={cx("sb-caret", expanded && "open")} />
        </button>
        <Menu>
          <MenuTrigger className="icon-btn sb-action sb-filter"
            aria-label="Sort and filter chats" title="Sort and filter chats"><Lu.Sliders size={16} /></MenuTrigger>
          <MenuContent side="bottom" align="end" sideOffset={4} className="sb-sort-menu">
            <MenuGroup>
              <MenuGroupLabel>Sort chats by</MenuGroupLabel>
              <MenuRadioGroup value={order} onValueChange={setOrder} name="chat-order">
                {[["recent", "Latest activity"], ["oldest", "Oldest activity"], ["title", "Title A–Z"]].map(([value, label]) =>
                  <MenuRadioItem key={value} value={value}>{label}<MenuItemIndicator><Icon.Check size={14} /></MenuItemIndicator></MenuRadioItem>)}
              </MenuRadioGroup>
            </MenuGroup>
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel>Filter by</MenuGroupLabel>
              <MenuRadioGroup value={filter} onValueChange={(value) => { setFilter(value); showProjects(true); }} name="chat-filter">
                {[["all", "All chats"], ["active", "Working"], ["attention", "Needs attention"], ["pinned", "Pinned"]].map(([value, label]) =>
                  <MenuRadioItem key={value} value={value}>{label}<MenuItemIndicator><Icon.Check size={14} /></MenuItemIndicator></MenuRadioItem>)}
              </MenuRadioGroup>
            </MenuGroup>
            <MenuSeparator />
            <MenuItem onSelect={() => {
              setOpen([]); setFilter("all"); setSearch("");
              try { localStorage.setItem(OPEN_KEY, "[]"); } catch { /* private browsing */ }
            }}>Collapse all projects</MenuItem>
          </MenuContent>
        </Menu>
        {!shell.client && shell.allSites.length > 0 && (
          <button className="icon-btn sb-action" type="button" aria-label="New project" title="New project" onClick={() => setCreating(true)}>
            <Lu.Plus size={17} />
          </button>
        )}
      </div>
      {creating && <ProjectDialog sites={shell.allSites} siteId={currentSite || undefined} onClose={() => setCreating(false)}
        onSaved={(project) => {
          showProjects(true); setFilter("all"); setSearch("");
          shell.setProjects((projects) => [...projects.filter((p) => p.id !== project.id), project]);
          shell.openChat({ siteId: project.siteId, projectId: project.id });
        }} />}
      {expanded && <>
      {filter !== "all" && <button className="sb-clear-filter" onClick={() => setFilter("all")}>
        {filter === "active" ? "Working" : filter === "attention" ? "Needs attention" : "Pinned"} <Icon.Close size={13} />
      </button>}
      {filtering ? <>
        {!matches.length && <p className="sb-empty" role="status">No matching chats</p>}
        {matches.map((j) => chat(j, 0))}
      </> : <>
      {sites.length === 0 && <p className="sb-empty">Chats you start show here, by website and project.</p>}
      <div role="tree" aria-label="Chat history">
        {sites.map(([siteId, list]) => {
          const groups = new Map<string, JobSummary[]>();
          const loose: JobSummary[] = [];
          for (const p of shell.projects) {
            if (p.siteId === siteId && !p.isDefault && !p.archived) groups.set(p.id, []);
          }
          for (const j of list) {
            const p = projectOf.get(j.projectId);
            if (!p || p.isDefault || siteId === "_none") loose.push(j);
            else groups.set(p.id, [...(groups.get(p.id) ?? []), j]);
          }
          const body = <>
            {[...groups.entries()].map(([pid, pl]) => node(`p:${pid}`, projectOf.get(pid)!.name, <Lu.FolderOpen size={16} />, pl, 1, pl.length ? chats(`p:${pid}`, pl, 2) :
              <button type="button" className="sb-more" onClick={() => shell.openChat({ siteId, projectId: pid })}>Start a chat</button>,
              () => shell.openChat({ siteId: siteId === "_none" ? undefined : siteId, projectId: pid })))}
            {chats(`s:${siteId}`, loose, 1)}
          </>;
          return node(`s:${siteId}`, siteName(siteId), siteId === "_none" ? <Lu.Sparkles size={14} /> : <Lu.FolderOpen size={17} />, list, 0, body,
            () => shell.openChat({ siteId: siteId === "_none" ? undefined : siteId }));
        })}
      </div>
      </>}
      </>}
    </div>
  );
}

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** A website's initial on a small tile: tells sites apart in a list without inventing a logo. */
export function SiteGlyph({ name, size = "sm" }: { name: string; size?: "sm" | "lg" }) {
  return <span className={cx("site-glyph", size)} aria-hidden="true">{name.replace(/^(https?:\/\/)?(www\.)?/i, "").slice(0, 1).toUpperCase() || "?"}</span>;
}

const THEMES: Array<{ value: ThemePref; label: string; icon: ReactNode }> = [
  { value: "system", label: "Match the system", icon: <Icon.Monitor size={15} /> },
  { value: "light", label: "Light", icon: <Icon.Sun size={15} /> },
  { value: "dark", label: "Dark", icon: <Icon.Moon size={15} /> },
];

/** Who is signed in; settings, account dialogs, theme and signing out. */
function Account() {
  const shell = useShell();
  const [theme, setTheme] = useTheme();
  const acc = shell.me?.account ?? null;
  const name = acc?.name ?? (shell.me?.root ? "Root key" : "DORA");
  const role = acc ? `${acc.role[0].toUpperCase()}${acc.role.slice(1)}` : shell.me?.root ? "Full access" : "Open backend";
  const signOut = async () => { await api.logout().catch(() => {}); setToken(""); location.href = "/"; };
  return (
    <div className="sb-foot">
      <Menu>
        <MenuTrigger className="sb-user" aria-label={`Account: ${name}`}>
          <span className="sb-avatar" aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>
          <span className="sb-user-meta"><strong>{name}</strong><small>{acc ? `${role} · ${acc.email}` : role}</small></span>
          <Icon.ChevronUp size={14} />
        </MenuTrigger>
        <MenuContent side="top" align="start" sideOffset={6} className="sb-user-menu">
          <MenuItem onSelect={() => navigate("/chat?view=settings")}><Lu.Cog size={16} />Settings</MenuItem>
          {acc && <>
            <MenuItem onSelect={() => shell.openDialog("instructions")}><Icon.Edit size={15} />My instructions{acc.instructions ? " (custom)" : ""}</MenuItem>
            <MenuItem onSelect={() => shell.openDialog("password")}><Icon.Key size={15} />Change password</MenuItem>
          </>}
          {(acc || shell.me?.root) && !shell.client && <MenuItem onSelect={() => shell.openDialog("jira")}><Icon.Plug size={15} />Jira</MenuItem>}
          {!acc && !shell.me?.root && <MenuItem onSelect={() => shell.openDialog("token")}><Icon.Key size={15} />Access token</MenuItem>}
          <MenuSeparator />
          <MenuGroup>
            <MenuGroupLabel>Theme</MenuGroupLabel>
            <MenuRadioGroup value={theme} onValueChange={(v) => setTheme(v as ThemePref)} name="theme">
              {THEMES.map((t) => <MenuRadioItem key={t.value} value={t.value} closeOnSelect={false}>{t.icon}{t.label}<MenuItemIndicator><Icon.Check size={14} /></MenuItemIndicator></MenuRadioItem>)}
            </MenuRadioGroup>
          </MenuGroup>
          {(acc || shell.me?.root) && <>
            <MenuSeparator />
            <MenuItem onSelect={() => void signOut()}><Icon.Close size={15} />{acc ? "Sign out" : "Forget the root key"}</MenuItem>
          </>}
        </MenuContent>
      </Menu>
    </div>
  );
}
