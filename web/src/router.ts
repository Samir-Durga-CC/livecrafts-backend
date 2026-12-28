import { useEffect, useState } from "react";

/**
 * The app's pages switch without a page load, so the sidebar, the top bar and the footer stay put (and whatever runs
 * in them, like the background-work count, keeps running). Plain `<a href="/tasks">` links keep working: the shell
 * catches clicks on links to these pages and moves here instead. Anything else (API downloads, other origins, links
 * with a target, modifier-clicks) is left to the browser.
 */
export type RouteKey = "dashboard" | "chat" | "chats" | "autopilot" | "support" | "tasks" | "admin" | "usage" | "library" | "run" | "workspace" | "resources";

const PAGES: Array<[RegExp, RouteKey]> = [
  [/^\/chat\/?$/, "chat"],
  [/^\/chats\/?$/, "chats"],
  [/^\/autopilot\/?$/, "autopilot"],
  // one Automation run, like a CI run: /runs/<taskId>?site=<siteId> (not under /autopilot, which is the API)
  [/^\/runs\/[\w-]+\/?$/, "run"],
  [/^\/support\/?$/, "support"],
  [/^\/tasks\/?$/, "tasks"],
  [/^\/admin\/?$/, "admin"],
  [/^\/model-usage\/?$/, "usage"],
  [/^\/workspace\/?$/, "workspace"],
  [/^\/resources\/?$/, "resources"],
  // The template list, the component gallery and section usage are tabs of one Library page; the old addresses still work.
  [/^\/(library|templates|section-usage)\/?$/, "library"],
];

/** "/" with a chat in the address (a site, a chat, a layout…) is the chat; "/" on its own is the dashboard. */
const CHAT_PARAMS = ["site", "job", "project", "layout", "tab", "view", "page", "target"];

export function routeOf(pathname: string, search: string): RouteKey | null {
  if (pathname === "/" || pathname === "") {
    const q = new URLSearchParams(search);
    return CHAT_PARAMS.some((k) => q.has(k)) ? "chat" : "dashboard";
  }
  for (const [re, key] of PAGES) if (re.test(pathname)) return key;
  return null;
}

/** The page of one Automation run, opened on one of its websites. */
export const runHref = (taskId: string, siteId?: string) => `/runs/${encodeURIComponent(taskId)}${siteId ? `?site=${encodeURIComponent(siteId)}` : ""}`;

const EVENT = "lc:route";
const QUIET = "lc:url";

/** Go to an app address without a page load (`replace` keeps the history entry). */
export function navigate(to: string, opts: { replace?: boolean } = {}) {
  const url = new URL(to, location.origin);
  if (url.origin !== location.origin) { location.href = to; return; }
  const next = url.pathname + url.search + url.hash;
  if (next === location.pathname + location.search + location.hash && !opts.replace) return;
  if (opts.replace) history.replaceState(null, "", next); else history.pushState(null, "", next);
  window.dispatchEvent(new Event(EVENT));
  if (!url.hash) document.querySelector<HTMLElement>(".app-scroll")?.scrollTo?.({ top: 0 });
}

/**
 * A page keeping the address bar in step with what it shows (a chat's layout, tab, site). Not a navigation: the
 * page stays as it is, only `useRoute().search` follows, so the sidebar can show where you are.
 */
export function replaceUrl(to: string) {
  history.replaceState(null, "", to);
  window.dispatchEvent(new Event(QUIET));
}

/** `n` counts navigations (links, back/forward); a page's own replaceUrl() changes `search` but not `n`. */
export interface Route { key: RouteKey | null; path: string; search: string; n: number }

const read = (n: number): Route => ({ key: routeOf(location.pathname, location.search), path: location.pathname, search: location.search, n });

/** The current page; changes on navigate() and on back/forward (not on a page's own replaceState). */
export function useRoute(): Route {
  const [r, setR] = useState<Route>(() => read(0));
  useEffect(() => {
    const on = () => setR((cur) => read(cur.n + 1));
    const quiet = () => setR((cur) => (cur.search === location.search && cur.path === location.pathname ? cur : read(cur.n)));
    window.addEventListener(EVENT, on);
    window.addEventListener("popstate", on);
    window.addEventListener(QUIET, quiet);
    return () => { window.removeEventListener(EVENT, on); window.removeEventListener("popstate", on); window.removeEventListener(QUIET, quiet); };
  }, []);
  return r;
}

/** Turn clicks on links to app pages into navigate(). Installed once by the shell; returns the remover. */
export function catchLinks(): () => void {
  const onClick = (e: MouseEvent) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as Element | null)?.closest?.("a");
    if (!a || !a.href || (a.target && a.target !== "_self") || a.hasAttribute("download") || a.dataset.reload !== undefined) return;
    const url = new URL(a.href, location.href);
    if (url.origin !== location.origin || !routeOf(url.pathname, url.search)) return;
    e.preventDefault();
    navigate(url.pathname + url.search + url.hash);
  };
  document.addEventListener("click", onClick);
  return () => document.removeEventListener("click", onClick);
}
