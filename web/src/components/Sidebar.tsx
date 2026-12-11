import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Menu, MenuContent, MenuGroup, MenuGroupLabel, MenuItem, MenuTrigger } from "@ui-sdk/react/menu";
import { Icon } from "../icons";
import { Tip, cx } from "./ui";
import type { AccountInfo, JobSummary, Project, Site } from "../types";
import { prefs, titleOf } from "../util";

export interface SidebarProps {
  sites: Site[]; site?: Site; jobs: JobSummary[]; jobId: string; titles: Record<string, string>; pinned: string[]; model: string;
  hostingerOk?: boolean;
  fullAccess?: boolean; fullAccessSource?: "env" | "saved" | "default"; approvalMode?: string; onToggleFullAccess?: (next: boolean) => void;
  onSelectSite: (id: string) => void; onAddSite: () => void; onManageSites: () => void; onToken: () => void; onIntegrations: () => void;
  onSelectJob: (id: string) => void; onNewChat: () => void; onTogglePin: (id: string) => void; onHide: () => void;
  /** Delete a chat from the history (asks first). */
  onDeleteJob?: (id: string) => void;
  /** Who is signed in (null = not known yet / an open local backend). */
  me?: { root: boolean; account: AccountInfo | null } | null;
  onInstructions: () => void; onPassword: () => void; onSignOut: () => void; onJira: () => void;
  /** The projects in the tree, the open one, and what can be done with them. */
  projects: Project[]; projectId: string;
  onSelectProject: (id: string) => void; onNewSession: (projectId: string) => void; onNewProject: () => void; onProjectSettings: (id: string) => void; onProjectDocuments: (id: string) => void;
  /** The workspace's places (Chat, Health, Site, Tasks). Each is shown once: beside its label, or as an icon when collapsed. */
  nav?: SideNavEntry[];
  /** Settings sits at the foot; integrations, sites and models live inside it. */
  settingsOn?: boolean; onSettings?: () => void;
  /** Icon-only rail: labels show on hover and keyboard focus, lists are hidden. */
  collapsed?: boolean;
  /** Show the logo here (the phone sheet). On a desktop the top bar carries the one logo. */
  brand?: boolean;
}

export interface SideNavEntry { key: string; label: string; icon: ReactNode; on?: boolean; badge?: number; href?: string; onClick?: () => void }

/** Where the session list was scrolled, kept across collapsing, reopening and reloads in this tab. */
const SCROLL_KEY = "lc_sb_scroll";
const readScroll = () => Number(sessionStorage.getItem(SCROLL_KEY) || 0);

/** One session in the tree. */
function Session({ j, jobId, titles, pinned, onSelectJob, onTogglePin, onDeleteJob }: SidebarProps & { j: JobSummary }) {
  return (
    <div className={`hist ${j.id === jobId ? "on" : ""}`}>
      <Tip content={titleOf(j, titles)} side="right" delay={600}>
        <button type="button" className="hist-main" onClick={() => onSelectJob(j.id)} aria-current={j.id === jobId ? "true" : undefined}>
          <span className={`dot ${j.status}`} />
          <span className="hist-text">{titleOf(j, titles)}</span>
          {j.id !== jobId && (j.status === "running" || j.status === "queued") && <span className="bg-chip">Background</span>}
          {j.status === "waiting_approval" && <span className="bg-chip ask">Needs you</span>}
        </button>
      </Tip>
      <button type="button" className={`pin-btn ${pinned.includes(j.id) ? "on" : ""}`} aria-label={pinned.includes(j.id) ? "Unpin" : "Pin"} aria-pressed={pinned.includes(j.id)} onClick={() => onTogglePin(j.id)}><Icon.Pin size={14} /></button>
      {onDeleteJob && (
        <button type="button" className="pin-btn del-btn" aria-label={`Delete ${titleOf(j, titles)}`} disabled={j.status === "running" || j.status === "queued"}
          title={j.status === "running" || j.status === "queued" ? "Stop it first" : "Delete chat"} onClick={() => onDeleteJob(j.id)}><Icon.Trash size={14} /></button>
      )}
    </div>
  );
}

export function Sidebar(p: SidebarProps) {
  const [searching, setSearching] = useState(false);
  const [q, setQ] = useState("");
  const [menu, setMenu] = useState(false);
  const [collapsed, setCollapsed] = useState(prefs.collapsed());
  const menuRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const folded = !!p.collapsed;

  // The list scrolls on its own; put it back where it was whenever it is shown again (reopened, or reloaded once the
  // sessions arrive). Until then a scroll event would only record the clamped position, so it is ignored.
  const restoring = useRef(true);
  useLayoutEffect(() => { if (folded) restoring.current = true; }, [folded]);
  useLayoutEffect(() => {
    const el = listRef.current;
    if (folded || !el || !restoring.current) return;
    const want = readScroll();
    if (want > el.scrollHeight - el.clientHeight + 1 && p.jobs.length === 0) return; // still loading
    el.scrollTop = want;
    restoring.current = false;
    el.querySelector<HTMLElement>(".hist.on")?.scrollIntoView({ block: "nearest" });
  });

  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenu(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menu]);

  const [showAll, setShowAll] = useState<Record<string, boolean>>({});
  const matches = (j: JobSummary) => titleOf(j, p.titles).toLowerCase().includes(q.toLowerCase());
  // Active running/queued/approval jobs sit right up top so background work is immediately visible.
  const activeJobs = p.jobs.filter((j) => (j.status === "running" || j.status === "queued" || j.status === "waiting_approval") && (!q || matches(j)));
  // Sessions under their project, newest first; pinned ones also sit on top, across projects.
  const byProject = useMemo(() => {
    const m = new Map<string, JobSummary[]>();
    for (const j of [...p.jobs].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) m.set(j.projectId, [...(m.get(j.projectId) ?? []), j]);
    return m;
  }, [p.jobs]);
  const pinnedJobs = p.jobs.filter((j) => p.pinned.includes(j.id) && (!q || matches(j)));
  const acc = p.me?.account ?? null;
  // A client sees the chat on their own sites, nothing that holds keys or other people's work.
  const client = acc?.role === "client";
  const initial = (acc?.name || p.site?.username || "L").slice(0, 1).toUpperCase();

  const staffLinks: Array<{ label: string; href: string; icon: ReactNode }> = [
    { label: "Admin panel", href: "/admin", icon: <Icon.Gauge size={15} /> },
    { label: "Templates", href: `/templates${p.site ? `?site=${p.site.id}` : ""}`, icon: <Icon.List size={15} /> },
    { label: "Section usage", href: "/section-usage", icon: <Icon.Layout size={15} /> },
    { label: "Model usage", href: `/model-usage${p.site ? `?site=${p.site.id}` : ""}`, icon: <Icon.Logs size={15} /> },
  ];
  const navEntry = (n: SideNavEntry) => {
    const inner = <><span className="nav-ico">{n.icon}{folded && !!n.badge && <span className="nav-dot" aria-hidden="true" />}</span><span className="nav-text">{n.label}</span>{!folded && !!n.badge && <span className="nav-badge num">{n.badge}</span>}</>;
    const label = n.badge ? `${n.label}, ${n.badge} waiting` : n.label;
    const el = n.href
      ? <a className={cx("nav-item", n.on && "on")} href={n.href} aria-label={folded ? label : undefined} aria-current={n.on ? "page" : undefined}>{inner}</a>
      : <button type="button" className={cx("nav-item", n.on && "on")} onClick={n.onClick} aria-label={folded ? label : undefined} aria-pressed={n.on}>{inner}</button>;
    return folded ? <Tip key={n.key} content={label} side="right" delay={150}>{el}</Tip> : <span key={n.key} className="nav-slot">{el}</span>;
  };
  const more = !client && (
    <Menu>
      {folded
        ? <Tip content="More" side="right" delay={150}><MenuTrigger className="nav-item" aria-label="More pages"><span className="nav-ico"><Icon.More size={17} /></span></MenuTrigger></Tip>
        : <MenuTrigger className="nav-item"><span className="nav-ico"><Icon.More size={17} /></span><span className="nav-text">More</span><Icon.ChevronRight size={14} className="nav-chev" /></MenuTrigger>}
      <MenuContent side="right" align="start" sideOffset={8}>
        <MenuGroup>
          <MenuGroupLabel>Admin and library</MenuGroupLabel>
          {staffLinks.map((l) => <MenuItem key={l.href} onSelect={() => { location.href = l.href; }}>{l.icon}{l.label}</MenuItem>)}
        </MenuGroup>
      </MenuContent>
    </Menu>
  );
  const newSession = (
    <button type="button" className="newchat" disabled={!p.projectId} onClick={p.onNewChat} aria-label={folded ? "New session" : undefined}>
      <Icon.Plus size={16} /><span className="nav-text">New session</span>
    </button>
  );

  return (
    <aside className={cx("sidebar", folded && "folded")} aria-label="Sidebar">
      {p.brand && <div className="sb-top"><div className="brand"><span className="logo"><Icon.Sparkle size={16} /></span> Livecrafts</div></div>}

      <div className="sb-actions">
        {folded ? <Tip content="New session" side="right" delay={150}>{newSession}</Tip> : newSession}
        {!folded && <Tip content="Search sessions"><button type="button" className="ghost-icon" aria-label="Search sessions" aria-pressed={searching} onClick={() => { setSearching(!searching); setQ(""); }}><Icon.Search size={16} /></button></Tip>}
      </div>
      {searching && !folded && <input className="sb-search" autoFocus aria-label="Search sessions" placeholder="Search sessions…" value={q} onChange={(e) => setQ(e.target.value)} />}

      <nav className="nav" aria-label="Workspace">
        {(p.nav ?? []).filter((n) => !client || n.key !== "tasks").map(navEntry)}
        {more}
      </nav>

      {!folded && <>
      <div className="pj-head">
          <span>Projects</span>
          <span className="grow" />
          {!client && <Tip content="New project"><button type="button" className="ghost-icon sm" aria-label="New project" onClick={p.onNewProject}><Icon.Plus size={15} /></button></Tip>}
        </div>
      <div className="history thin-scroll" ref={listRef} onScroll={(e) => { if (!restoring.current) sessionStorage.setItem(SCROLL_KEY, String(Math.round(e.currentTarget.scrollTop))); }}>
        {activeJobs.length > 0 && (
          <div className="group">
            <div className="group-head static"><span className="dot running" /><span>Running ({activeJobs.length})</span></div>
            {activeJobs.map((j) => <Session key={`active-${j.id}`} j={j} {...p} />)}
          </div>
        )}
        {pinnedJobs.length > 0 && (
          <div className="group">
            <div className="group-head static"><Icon.Pin size={12} /><span>Pinned</span></div>
            {pinnedJobs.map((j) => <Session key={j.id} j={j} {...p} />)}
          </div>
        )}
        {p.projects.length === 0 && <div className="empty-hist">{client ? "No project yet. Ask your team to give you a site." : "Connect a site to make your first project."}</div>}
        {p.projects.map((pr) => {
          const all = byProject.get(pr.id) ?? [];
          const shown = q ? all.filter(matches) : all;
          if (q && !shown.length) return null;
          const key = "prj:" + pr.id;
          const isOpen = q ? true : collapsed[key] === undefined ? pr.id === p.projectId : !collapsed[key];
          // Never fold away the open session: a long history opens far enough to show it.
          const more = !showAll[pr.id] && shown.length > 8 && !shown.slice(8).some((j) => j.id === p.jobId);
          const site = p.sites.find((s) => s.id === pr.siteId);
          return (
            <div key={pr.id} className={`pj${pr.id === p.projectId ? " on" : ""}`}>
              <div className="pj-row">
                <button className="pj-main" onClick={() => { setCollapsed(prefs.setCollapsed(key, isOpen)); p.onSelectProject(pr.id); }} title={pr.description || pr.name}>
                  {isOpen ? <Icon.ChevronDown size={14} /> : <Icon.ChevronRight size={14} />}
                  <span className="pj-name">{pr.name}</span>
                  {pr.running > 0 && <span className="dot running" title={`${pr.running} running`} />}
                  {p.sites.length > 1 && !pr.isDefault && site && <small className="pj-site">{site.name}</small>}
                </button>
                <button className="ghost-icon sm" title={`New session in ${pr.name}`} onClick={() => p.onNewSession(pr.id)}><Icon.Plus size={14} /></button>
                {!client && <button className="ghost-icon sm" title="Documents (AMC)" onClick={() => p.onProjectDocuments(pr.id)}><Icon.Page size={14} /></button>}
                {!client && <button className="ghost-icon sm" title="Project settings" onClick={() => p.onProjectSettings(pr.id)}><Icon.Settings size={14} /></button>}
              </div>
              {isOpen && (
                <div className="pj-sessions">
                  {shown.length === 0 && <div className="empty-hist">No sessions yet.</div>}
                  {(more ? shown.slice(0, 8) : shown).map((j) => <Session key={j.id} j={j} {...p} />)}
                  {more && <button className="pj-more" onClick={() => setShowAll({ ...showAll, [pr.id]: true })}>Show {shown.length - 8} more</button>}
                </div>
              )}
            </div>
          );
        })}
      </div>
      </>}
      {folded && <span className="grow" />}

      {!folded && <div className={`safe-row ${p.fullAccess ? "full-access" : ""}`} title={p.fullAccess ? "Full-Access Mode: autonomous posts, pages, plugins, theme/plugin files, WP-CLI & shell CLI unlocked for owner sessions." : "Safe mode: every change waits for your approval and restricts server/plugin file writes."}>
        <span className="safe-ico">{p.fullAccess ? <Icon.Sparkle size={14} /> : <Icon.Shield size={14} />}</span>
        <strong>{p.fullAccess ? "Full access" : "Safe mode on"}</strong>
        <span className="grow" />
        {!client && (!acc || acc.role === "owner") && p.onToggleFullAccess && p.fullAccessSource !== "env" && (
          <button className="safe-link" onClick={() => p.onToggleFullAccess?.(!p.fullAccess)} title={p.fullAccess ? "Return to Safe Mode" : "Disable Safe Mode & unlock Full-Access Mode"}>
            {p.fullAccess ? "Safe mode" : "Unlock"}
          </button>
        )}
        {p.site && !client && <button className="safe-link" onClick={p.onIntegrations} title={p.site.hosting ? "Theme files are linked (Hostinger)" : "Connect Hostinger so the assistant can edit theme files"}>{p.site.hosting ? <><Icon.Check size={12} /> Files</> : <><Icon.Plug size={12} /> Files</>}</button>}
      </div>}

      {p.onSettings && <div className="nav nav-foot">{navEntry({ key: "settings", label: "Settings", icon: <Icon.Settings size={17} />, on: p.settingsOn, onClick: p.onSettings })}</div>}

      <div className="user-wrap" ref={menuRef}>
        {menu && (
          <div className="menu up">
            <div className="menu-label">Sites</div>
            {p.sites.map((s) => (
              <button key={s.id} className="menu-item" onClick={() => { p.onSelectSite(s.id); setMenu(false); }}>
                <span className="site-dot" /> <span className="grow site-two"><span>{s.name}</span><small>{s.username} · {s.url.replace(/^https?:\/\//, "")}</small></span>{s.id === p.site?.id && <Icon.Check size={15} />}
              </button>
            ))}
            {!client && <>
              <button className="menu-item" onClick={() => { setMenu(false); p.onManageSites(); }}><Icon.Settings size={15} /> Manage sites</button>
              <button className="menu-item" onClick={() => { setMenu(false); p.onAddSite(); }}><Icon.Plus size={15} /> Connect a site</button>
              <div className="menu-sep" />
              <button className="menu-item" onClick={() => { setMenu(false); p.onIntegrations(); }}><Icon.Plug size={15} /> Integrations (AI models, Hostinger)</button>
            </>}
            <div className="menu-sep" />
            {acc ? <>
              <div className="menu-label">{acc.name} · {acc.role}</div>
              <button className="menu-item" onClick={() => { setMenu(false); p.onInstructions(); }}><Icon.Edit size={15} /> My instructions{acc.instructions ? " (custom)" : ""}</button>
              <button className="menu-item" onClick={() => { setMenu(false); p.onJira(); }}><Icon.Plug size={15} /> Jira</button>
              <button className="menu-item" onClick={() => { setMenu(false); p.onPassword(); }}><Icon.Key size={15} /> Change password</button>
              <button className="menu-item" onClick={() => { setMenu(false); p.onSignOut(); }}><Icon.Close size={15} /> Sign out</button>
            </> : p.me?.root
              ? <><button className="menu-item" onClick={() => { setMenu(false); p.onJira(); }}><Icon.Plug size={15} /> Jira</button><button className="menu-item" onClick={() => { setMenu(false); p.onSignOut(); }}><Icon.Close size={15} /> Forget the root key</button></>
              : <button className="menu-item" onClick={() => { setMenu(false); p.onToken(); }}><Icon.Key size={15} /> Access token</button>}
            <div className="menu-foot">Model: {p.model}</div>
          </div>
        )}
        <button type="button" className="user-row" onClick={() => setMenu(!menu)} aria-label={folded ? `Account: ${acc?.name ?? p.site?.username ?? "No site"}` : undefined} aria-expanded={menu}>
          <span className="avatar-lg">{initial}</span>
          <span className="user-meta"><strong>{acc?.name ?? p.site?.username ?? "No site"}</strong><small>{p.site ? p.site.url.replace(/^https?:\/\//, "") : "Connect a site"}</small></span>
          <Icon.ChevronDown size={16} />
        </button>
      </div>
    </aside>
  );
}
