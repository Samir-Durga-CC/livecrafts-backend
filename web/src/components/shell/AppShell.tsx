import { useEffect, useState, type ReactNode } from "react";
import { Menu, MenuContent, MenuGroup, MenuGroupLabel, MenuItem, MenuRadioGroup, MenuRadioItem, MenuItemIndicator, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { api, setToken } from "../../api";
import { Icon } from "../../icons";
import type { AccountInfo } from "../../types";
import { Sheet, UiRoot, cx, useMediaQuery, useTheme, type ThemePref } from "../ui";
import { useShellMaybe } from "./ShellContext";
import { Mark, Wordmark } from "./Shell";

export type NavKey = "dashboard" | "chats" | "chat" | "autopilot" | "support" | "tasks" | "admin" | "usage" | "library" | "workspace" | "resources";
type Me = { root: boolean; account: AccountInfo | null } | null;

const NAV: Array<{ key: NavKey; href: string; label: string; icon: ReactNode; staff?: boolean; group?: "library" }> = [
  { key: "chat", href: "/", label: "Chat", icon: <Icon.Chat size={16} /> },
  { key: "autopilot", href: "/autopilot", label: "Automation", icon: <Icon.Sparkle size={16} />, staff: true },
  { key: "support", href: "/support", label: "Support", icon: <Icon.Shield size={16} />, staff: true },
  { key: "tasks", href: "/tasks", label: "Tasks", icon: <Icon.Board size={16} />, staff: true },
  { key: "admin", href: "/admin", label: "Admin", icon: <Icon.Gauge size={16} />, staff: true },
  { key: "usage", href: "/model-usage", label: "Model usage", icon: <Icon.Logs size={16} />, staff: true },
  { key: "library", href: "/library", label: "Library", icon: <Icon.List size={16} />, staff: true, group: "library" },
];

/** The app's places, as sidebar links. The chat sidebar shows the same list. */
export function ShellNav({ active, client, badges }: { active: NavKey; client?: boolean; badges?: Partial<Record<NavKey, number>> }) {
  const item = (n: (typeof NAV)[number]) => (
    <a key={n.key} className={cx("nav-item", n.key === active && "on")} href={n.href} aria-current={n.key === active ? "page" : undefined}>
      {n.icon}<span>{n.label}</span>
      {!!badges?.[n.key] && <span className="nav-badge" aria-label={`${badges[n.key]} waiting`}>{badges[n.key]}</span>}
    </a>
  );
  const visible = NAV.filter((n) => !client || !n.staff);
  return (
    <nav className="side-nav" aria-label="Main">
      {visible.filter((n) => !n.group).map(item)}
      {visible.some((n) => n.group) && <div className="nav-label">Library</div>}
      {visible.filter((n) => n.group).map(item)}
    </nav>
  );
}

const THEMES: Array<{ value: ThemePref; label: string; icon: ReactNode }> = [
  { value: "system", label: "System", icon: <Icon.Monitor size={15} /> },
  { value: "light", label: "Light", icon: <Icon.Sun size={15} /> },
  { value: "dark", label: "Dark", icon: <Icon.Moon size={15} /> },
];

/** Who is signed in, the theme, and signing out. */
export function UserMenu({ me, extra }: { me: Me; extra?: ReactNode }) {
  const [theme, setTheme] = useTheme();
  const acc = me?.account ?? null;
  const name = acc?.name ?? (me?.root ? "Root key" : "DORA");
  const signOut = async () => { await api.logout().catch(() => {}); setToken(""); location.href = "/"; };
  return (
    <Menu>
      <MenuTrigger className="user-row" aria-label={`Account: ${name}`}>
        <span className="avatar-lg">{name.slice(0, 1).toUpperCase()}</span>
        <span className="user-meta"><strong>{name}</strong><small>{acc ? `${acc.role[0].toUpperCase()}${acc.role.slice(1)} · ${acc.email}` : me?.root ? "Full access" : ""}</small></span>
        <Icon.ChevronUp size={15} />
      </MenuTrigger>
      <MenuContent side="top" align="start" sideOffset={6}>
        {extra}
        <MenuGroup>
          <MenuGroupLabel>Theme</MenuGroupLabel>
          <MenuRadioGroup value={theme} onValueChange={(v) => setTheme(v as ThemePref)} name="theme">
            {THEMES.map((t) => <MenuRadioItem key={t.value} value={t.value} closeOnSelect={false}>{t.icon}{t.label}<MenuItemIndicator><Icon.Check size={14} /></MenuItemIndicator></MenuRadioItem>)}
          </MenuRadioGroup>
        </MenuGroup>
        {(acc || me?.root) && <>
          <MenuSeparator />
          <MenuItem onSelect={() => void signOut()}><Icon.Close size={15} />{acc ? "Sign out" : "Forget the root key"}</MenuItem>
        </>}
      </MenuContent>
    </Menu>
  );
}

function Brand() {
  return <a className="brand" href="/" style={{ textDecoration: "none", color: "inherit" }}><Mark size={22} /><Wordmark /></a>;
}

/**
 * The frame of every page but the chat: the sidebar (links, account) from 1024px, a top bar with a menu button and a
 * sheet below that. Pages render <div className="page"> with a PageHeader first. Mounts the toasts and confirms.
 */
export function AppShell(props: { active: NavKey; children: ReactNode; badges?: Partial<Record<NavKey, number>>; wide?: boolean }) {
  // Inside the app's one shell (every page now), a page is only its scrolling content: the shell draws the rest.
  if (useShellMaybe()) return <div className={cx("app-scroll thin-scroll", props.wide && "wide")}>{props.children}</div>;
  return <StandaloneShell {...props} />;
}

/** The old per-page frame, for a page rendered outside the shell. */
function StandaloneShell({ active, children, badges, wide }: { active: NavKey; children: ReactNode; badges?: Partial<Record<NavKey, number>>; wide?: boolean }) {
  const [me, setMe] = useState<Me>(null);
  const [menu, setMenu] = useState(false);
  const desktop = useMediaQuery("(min-width: 1024px)");
  useEffect(() => { api.me().then(setMe).catch(() => setMe(null)); }, []);
  useEffect(() => { if (desktop) setMenu(false); }, [desktop]);
  const client = me?.account?.role === "client";

  const side = (
    <aside className="sidebar">
      <div className="sb-top"><Brand /></div>
      <a className="newchat" href="/" style={{ textDecoration: "none" }}><Icon.Plus size={15} /> New session</a>
      <div className="side-scroll"><ShellNav active={active} client={client} badges={badges} /></div>
      <UserMenu me={me} />
    </aside>
  );

  return (
    <div className={cx("ashell", wide && "wide")}>
      {desktop && side}
      <div className="ashell-main">
        <header className="ashell-top">
          <button type="button" className="icon-btn" aria-label="Open the menu" onClick={() => setMenu(true)}><Icon.Menu size={18} /></button>
          <Brand />
        </header>
        <main className="ashell-scroll thin-scroll" id="main">{children}</main>
      </div>
      {!desktop && <Sheet open={menu} onOpenChange={setMenu} label="Menu">{side}</Sheet>}
      <UiRoot />
    </div>
  );
}
