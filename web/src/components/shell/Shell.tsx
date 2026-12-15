import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Menu, MenuContent, MenuGroup, MenuGroupLabel, MenuItem, MenuItemIndicator, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { api, setToken } from "../../api";
import { Icon, Lu } from "../../icons";
import { markRead, registerServiceWorker } from "../../notify";
import { navigate, catchLinks, runHref, type Route, type RouteKey } from "../../router";
import { isRun, type JobSummary } from "../../types";
import { ago } from "../../util";
import { BackgroundPanel } from "../BackgroundPanel";
import { InstructionsDialog, PasswordDialog } from "../AccountDialogs";
import { JiraDialog } from "../JiraDialog";
import { SiteDialog, TokenDialog } from "../Dialogs";
import { NotificationBell } from "../NotificationBell";
import { SignIn } from "../SignIn";
import { SitesDialog } from "../SitesDialog";
import { Sheet, Tip, UiRoot, cx, toast, useMediaQuery, useTheme, type ThemePref } from "../ui";
import { useShell } from "./ShellContext";

/** The Livecrafts mark: a pointer and the dot it places. */
export function Mark({ size = 16 }: { size?: number }) {
  return <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true"><path d="M3.2 2.4 12.6 7 8.4 8.3 6.6 12.6z" fill="currentColor" /><circle cx="12.3" cy="12.3" r="1.7" fill="currentColor" /></svg>;
}

const LABEL: Record<RouteKey, string> = {
  dashboard: "Websites", chat: "Chat", chats: "Chats", autopilot: "Automation", run: "Automation run", team: "AI Team", support: "Support", tasks: "Tasks",
  admin: "Admin", usage: "Usage", library: "Library",
};

const busy = (j: JobSummary) => j.status === "running" || j.status === "queued";
const RAIL_KEY = "lc_shell_rail";

/**
 * The one frame around every page: a sidebar (the same on every page), a top bar that stays put (the page's own
 * title and actions go in its slots), the page, and a status line at the foot. Pages switch inside it without a reload.
 */
export function Shell({ route, children }: { route: Route; children: ReactNode }) {
  const shell = useShell();
  const wide = useMediaQuery("(min-width: 900px)");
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
  const sideShown = wide && !shell.focus;
  const openNote = (url?: string, section?: Parameters<typeof markRead>[0]) => { if (section) markRead(section); if (url) navigate(url); };

  return (
    <div className={cx("lc-app", sideShown && (rail ? "with-rail" : "with-side"))}>
      {sideShown && <div className="app-side"><Sidebar route={route} folded={rail} /></div>}
      <div className="app-col">
        <header className="app-top">
          {wide ? (
            <Tip content={rail ? "Expand the sidebar" : "Collapse the sidebar"}>
              <button type="button" className="icon-btn" aria-label={rail ? "Expand the sidebar" : "Collapse the sidebar"} aria-expanded={!rail} onClick={toggleRail} disabled={shell.focus}><Icon.Sidebar size={18} /></button>
            </Tip>
          ) : (
            <button type="button" className="icon-btn" aria-label="Open the menu" onClick={() => setSheet(true)}><Icon.Menu size={18} /></button>
          )}
          {route.key !== "chat" && <span className="app-crumb">{route.key ? LABEL[route.key] : "Livecrafts"}</span>}
          <div className="app-slot left" ref={shell.setLeftSlot} />
          <span className="grow" />
          <div className="app-slot right" ref={shell.setRightSlot} />
          <span className="app-top-sep" aria-hidden="true" />
          <Tip content={running ? `${running} running in the background` : "Background work"}>
            <button type="button" className={cx("icon-btn app-bg", (running > 0 || asking > 0) && "on")} onClick={shell.openBackground}
              aria-label={`Background work${running ? `, ${running} running` : ""}${asking ? `, ${asking} need you` : ""}`}>
              {running > 0 ? <span className="spin" aria-hidden="true" /> : <Icon.Logs size={17} />}
              {(running > 0 || asking > 0) && <span className={cx("app-bg-count num", asking > 0 && "ask")}>{running + asking}</span>}
            </button>
          </Tip>
          <NotificationBell onOpen={openNote} />
        </header>
        <main className="app-main" id="main">{children}</main>
        <StatusBar running={running} asking={asking} />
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
            else shell.openChat({ jobId: id });
          }} onClose={shell.closeBackground} />
      )}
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

/** The sidebar: where you can go, your recent chats, and your account. Folded, it is a rail of icons. */
function Sidebar({ route, folded = false }: { route: Route; folded?: boolean }) {
  const shell = useShell();
  const approvals = shell.autopilot?.approvals.length ?? 0;
  const escalations = shell.autopilot?.escalations.length ?? 0;
  const settingsOn = route.key === "chat" && new URLSearchParams(route.search).get("view") === "settings";
  const main: NavLink[] = [
    { key: "dashboard", href: "/", label: "Websites", icon: <Lu.Monitor size={18} /> },
    { key: "autopilot", href: "/autopilot", label: "Automation", icon: <Lu.Sparkles size={18} />, badge: approvals, staff: true },
    { key: "team", href: "/team", label: "AI Team", icon: <Lu.Bot size={18} />, staff: true },
    { key: "tasks", href: "/tasks", label: "Tasks", icon: <Lu.CalendarCheck size={18} />, staff: true },
    { key: "support", href: "/support", label: "Support", icon: <Lu.Headset size={18} />, badge: escalations, staff: true },
    { key: "library", href: "/library", label: "Library", icon: <Lu.Layers size={18} />, staff: true },
  ];
  const insight: NavLink[] = [
    { key: "usage", href: "/model-usage", label: "Usage", icon: <Lu.BarChart size={18} />, staff: true },
    { key: "admin", href: "/admin", label: "Admin", icon: <Lu.ShieldCheck size={18} />, staff: true },
  ];
  // A client sees their websites and their chats; the chat list is their main way around, so it gets a nav row too.
  if (shell.client) main.push({ key: "chats", href: "/chats", label: "All chats", icon: <Lu.Messages size={18} /> });
  if (folded) main.splice(1, 0, { key: "chats", href: "/chats", label: "All conversations", icon: <Lu.Messages size={18} /> });
  const allowed = (n: NavLink) => !shell.client || !n.staff;
  const link = (n: NavLink) => {
    const on = n.key === "settings" ? settingsOn : (route.key === n.key || (route.key === "run" && n.key === "autopilot")) && !settingsOn;
    const label = n.badge ? `${n.label}, ${n.badge} waiting` : n.label;
    const a = (
      <a key={n.key} href={n.href} className={cx("sb-link", on && "on")} aria-current={on ? "page" : undefined} aria-label={folded ? label : undefined}>
        <span className="sb-ico">{n.icon}{folded && !!n.badge && <span className="sb-dot" aria-hidden="true" />}</span>
        {!folded && <span className="sb-text">{n.label}</span>}
        {!folded && !!n.badge && <span className="sb-badge num">{n.badge}</span>}
      </a>
    );
    return folded ? <Tip key={n.key} content={label} side="right" delay={120}>{a}</Tip> : a;
  };
  const group = (title: string, items: NavLink[]) => {
    const shown = items.filter(allowed);
    if (!shown.length) return null;
    return <div className="sb-group" role="group" aria-label={title}>{!folded && <div className="sb-label">{title}</div>}{shown.map(link)}</div>;
  };
  const newSession = (
    <button type="button" className="sb-new" onClick={() => shell.openChat({})} aria-label={folded ? "New session" : undefined}>
      <Lu.Plus size={16} />{!folded && <span>New session</span>}
    </button>
  );

  return (
    <aside className={cx("sb", folded && "folded")} aria-label="Sidebar">
      <div className="sb-head">
        <a href="/" className="sb-brand" aria-label="Livecrafts, all websites"><span className="sb-mark"><Mark /></span>{!folded && <span className="sb-brand-name">Livecrafts</span>}</a>
      </div>
      {!folded && <Workspace />}
      <div className="sb-actions">{folded ? <Tip content="New session" side="right" delay={120}>{newSession}</Tip> : newSession}</div>
      <nav className="sb-nav thin-scroll" aria-label="Main">
        <div className="sb-group">{main.filter(allowed).map(link)}</div>
        {group("Insights", insight)}
        {!folded && <ChatTree route={route} />}
      </nav>
      <Account folded={folded} settingsOn={settingsOn} />
    </aside>
  );
}

/**
 * The workspace this account works in, and its sites. One workspace for now; the switcher grows here when
 * workspaces arrive on the backend.
 */
function Workspace() {
  const shell = useShell();
  const n = shell.sites.length;
  const working = new Set(shell.background.jobs.filter(busy).map((j) => j.siteId).filter(Boolean)).size;
  return (
    <Menu>
      <MenuTrigger className="sb-ws" aria-label="Workspace and sites">
        <span className="sb-ws-ico" aria-hidden="true">{(shell.me?.account?.name ?? "L").slice(0, 1).toUpperCase()}</span>
        <span className="sb-ws-meta">
          <strong>Workspace</strong>
          <small className="num">{shell.loaded ? `${n} website${n === 1 ? "" : "s"}${working ? ` · ${working} working` : ""}` : "Loading"}</small>
        </span>
        <Icon.ChevronDown size={14} />
      </MenuTrigger>
      <MenuContent side="bottom" align="start" sideOffset={6} className="sb-ws-menu">
        <MenuGroup>
          <MenuGroupLabel>Websites</MenuGroupLabel>
          {shell.sites.slice(0, 8).map((s) => (
            <MenuItem key={s.id} onSelect={() => shell.openChat({ siteId: s.id })}><Icon.Globe size={15} /><span className="grow"><b>{s.name}</b><small className="mono">{s.url.replace(/^https?:\/\//, "").replace(/\/$/, "")}</small></span></MenuItem>
          ))}
          {shell.sites.length > 8 && <MenuItem onSelect={() => navigate("/")}><Icon.Grid size={15} />All {shell.sites.length} websites</MenuItem>}
        </MenuGroup>
        {!shell.client && <>
          <MenuSeparator />
          <MenuItem onSelect={() => shell.openDialog("site")}><Icon.Plus size={15} />Connect a WordPress site</MenuItem>
          <MenuItem onSelect={() => shell.openChat({})}><Icon.Sparkle size={15} />Build a new site</MenuItem>
          <MenuItem onSelect={() => shell.openDialog("sites")}><Icon.Settings size={15} />Manage sites</MenuItem>
        </>}
      </MenuContent>
    </Menu>
  );
}

const OPEN_KEY = "lc_sb_tree";
const PER_NODE = 5;
const readOpen = (): string[] => { try { const v = JSON.parse(localStorage.getItem(OPEN_KEY) ?? "null"); return Array.isArray(v) ? v : []; } catch { return []; } };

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
  const [more, setMore] = useState<string[]>([]);
  // The site and project you are in open by themselves, so the chat you are looking at is always in view.
  useEffect(() => {
    const want = [currentSite != null ? `s:${currentSite || "_none"}` : "", currentJob ? `p:${currentJob.projectId}` : ""].filter(Boolean);
    if (want.some((k) => !open.includes(k))) setOpen((o) => [...new Set([...o, ...want])]);
  }, [currentSite, currentJob?.projectId]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (k: string) => setOpen((o) => {
    const next = o.includes(k) ? o.filter((x) => x !== k) : [...o, k];
    try { localStorage.setItem(OPEN_KEY, JSON.stringify(next.slice(-40))); } catch { /* private mode */ }
    return next;
  });

  if (!shell.loaded) return <div className="sb-group" aria-hidden="true"><div className="sb-label">Chat history</div>{[0, 1, 2].map((i) => <div key={i} className="sb-chat-skel skeleton" />)}</div>;

  // Automation runs live on their run page (Automation › run), not here
  const sorted = shell.jobs.filter((j) => !isRun(j)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const pinned = sorted.filter((j) => shell.pinned.includes(j.id));
  const projectOf = new Map(shell.projects.map((p) => [p.id, p]));
  const live = (j: JobSummary) => busy(j) || j.status === "waiting_approval";
  // websites in order of their latest chat; the one with work going on first
  const bySite = new Map<string, JobSummary[]>();
  for (const j of sorted) { const k = j.siteId || "_none"; bySite.set(k, [...(bySite.get(k) ?? []), j]); }
  const sites = [...bySite.entries()].sort((a, b) => Number(b[1].some(live)) - Number(a[1].some(live)));
  const siteName = (id: string) => id === "_none" ? "New websites" : shell.sites.find((s) => s.id === id)?.name ?? "Removed site";

  const chat = (j: JobSummary, depth: number) => {
    const on = j.id === current;
    const pin = shell.pinned.includes(j.id);
    const state = j.status === "waiting_approval" ? "Needs you" : busy(j) ? "Working" : j.status === "failed" ? "Failed" : j.status === "paused" ? "Paused" : null;
    return (
      <div key={j.id} className={cx("sb-chat", on && "on")} style={{ "--d": depth } as CSSProperties}>
        <a href={`/?${j.siteId ? `site=${encodeURIComponent(j.siteId)}&` : ""}job=${encodeURIComponent(j.id)}`} className="sb-chat-main" aria-current={on ? "page" : undefined} title={shell.titleOf(j)}>
          <span className={cx("sb-state", j.status)} aria-hidden="true" />
          <span className="sb-chat-text">{shell.titleOf(j)}</span>
          {state ? <span className={cx("sb-chat-tag", j.status)}>{state}</span> : <span className="sb-chat-when num">{ago(j.updatedAt)}</span>}
        </a>
        <button type="button" className={cx("sb-pin", pin && "on")} aria-label={pin ? `Unpin ${shell.titleOf(j)}` : `Pin ${shell.titleOf(j)}`} aria-pressed={pin} onClick={() => shell.togglePin(j.id)}><Icon.Pin size={13} /></button>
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
    const working = list.filter(busy).length;
    const asking = list.filter((j) => j.status === "waiting_approval").length;
    return (
      <div key={key} className="sb-node" role="treeitem" aria-expanded={isOpen}>
        <div className="sb-node-row" style={{ "--d": depth } as CSSProperties}>
          <button type="button" className="sb-node-btn" onClick={() => toggle(key)} title={label}>
            <Lu.ChevronRight size={13} className={cx("sb-caret", isOpen && "open")} />
            <span className="sb-node-ico">{icon}</span>
            <span className="sb-node-text">{label}</span>
            {asking > 0 ? <span className="sb-node-ask num" title={`${asking} need${asking === 1 ? "s" : ""} you`}>{asking}</span>
              : working > 0 ? <span className="spin xs" aria-label={`${working} working`} /> : <span className="sb-node-n num">{list.length}</span>}
          </button>
          {add && <Tip content="New chat here" side="right" delay={200}><button type="button" className="sb-node-add" aria-label={`New chat in ${label}`} onClick={add}><Lu.Plus size={14} /></button></Tip>}
        </div>
        {isOpen && <div role="group">{body}</div>}
      </div>
    );
  };

  return (
    <div className="sb-group sb-recent">
      {pinned.length > 0 && <>
        <div className="sb-label">Pinned</div>
        {pinned.map((j) => chat(j, 0))}
        <div className="sb-gap" />
      </>}
      <div className="sb-label"><span>Chat history</span></div>
      {sites.length === 0 && <p className="sb-empty">Chats you start show here, by website and project.</p>}
      <div role="tree" aria-label="Chat history">
        {sites.map(([siteId, list]) => {
          const groups = new Map<string, JobSummary[]>();
          const loose: JobSummary[] = [];
          for (const j of list) {
            const p = projectOf.get(j.projectId);
            if (!p || p.isDefault || siteId === "_none") loose.push(j);
            else groups.set(p.id, [...(groups.get(p.id) ?? []), j]);
          }
          const body = <>
            {[...groups.entries()].map(([pid, pl]) => node(`p:${pid}`, projectOf.get(pid)!.name, <Lu.Folder size={14} />, pl, 1, chats(`p:${pid}`, pl, 2),
              () => shell.openChat({ siteId: siteId === "_none" ? undefined : siteId, projectId: pid })))}
            {chats(`s:${siteId}`, loose, 1)}
          </>;
          return node(`s:${siteId}`, siteName(siteId), siteId === "_none" ? <Lu.Sparkles size={14} /> : <SiteGlyph name={siteName(siteId)} />, list, 0, body,
            () => shell.openChat({ siteId: siteId === "_none" ? undefined : siteId }));
        })}
      </div>
      <a href="/chats" className={cx("sb-allchats", route.key === "chats" && "on")} aria-current={route.key === "chats" ? "page" : undefined} aria-keyshortcuts="Control+K Meta+K">
        <Lu.Messages size={16} /><span className="grow">All conversations</span><kbd className="sb-kbd">{IS_MAC ? "⌘" : "Ctrl"} K</kbd>
      </a>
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
function Account({ folded, settingsOn }: { folded: boolean; settingsOn: boolean }) {
  const shell = useShell();
  const [theme, setTheme] = useTheme();
  const acc = shell.me?.account ?? null;
  const name = acc?.name ?? (shell.me?.root ? "Root key" : "Livecrafts");
  const role = acc ? `${acc.role[0].toUpperCase()}${acc.role.slice(1)}` : shell.me?.root ? "Full access" : "Open backend";
  const signOut = async () => { await api.logout().catch(() => {}); setToken(""); location.href = "/"; };
  const settings = (
    <a href="/chat?view=settings" className={cx("sb-link sb-settings", settingsOn && "on")} aria-current={settingsOn ? "page" : undefined} aria-label={folded ? "Settings" : undefined}>
      <span className="sb-ico"><Lu.Cog size={18} /></span>{!folded && <span className="sb-text">Settings</span>}
    </a>
  );
  return (
    <div className="sb-foot">
      {folded ? <Tip content="Settings" side="right" delay={120}>{settings}</Tip> : settings}
      <Menu>
        <MenuTrigger className="sb-user" aria-label={`Account: ${name}`}>
          <span className="sb-avatar" aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>
          {!folded && <span className="sb-user-meta"><strong>{name}</strong><small>{acc ? `${role} · ${acc.email}` : role}</small></span>}
          {!folded && <Icon.ChevronUp size={14} />}
        </MenuTrigger>
        <MenuContent side={folded ? "right" : "top"} align={folded ? "end" : "start"} sideOffset={6} className="sb-user-menu">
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

/** The foot of every page: is the backend answering, what the agent is doing, which model answers by default. */
function StatusBar({ running, asking }: { running: number; asking: number }) {
  const shell = useShell();
  return (
    <footer className="app-foot" aria-label="Status">
      <span className={cx("foot-conn", !shell.online && "off")} role="status">
        <span className="foot-dot" aria-hidden="true" />{shell.online ? "Connected" : "Reconnecting…"}
      </span>
      <button type="button" className="foot-btn" onClick={shell.openBackground}>
        {running > 0 ? <><span className="spin" aria-hidden="true" /><span className="num">{running}</span> working</> : "Agent idle"}
        {asking > 0 && <span className="foot-ask"><span className="num">{asking}</span> need{asking === 1 ? "s" : ""} you</span>}
      </button>
      <span className="grow" />
      {shell.health?.model && <span className="foot-model mono" title="Default model">{shell.health.model}</span>}
    </footer>
  );
}
