import { createContext } from "react";
import type { Site } from "../types";
import { api } from "../api";
import { toast } from "../components/ui";

export const PreviewSite = createContext<Site | undefined>(undefined);

export function needsGuest(site: Site | undefined, href: string) {
  if (!site?.sandbox || !URL.canParse(href) || !URL.canParse(site.url)) return false;
  const u = new URL(href), base = new URL(site.url);
  const root = base.pathname.replace(/\/+$/, "");
  if (u.origin !== base.origin || !(u.pathname === root || u.pathname.startsWith(root + "/"))) return false;
  const path = u.pathname.slice(root.length).replace(/^\/+|\/+$/g, "");
  return /^wp-admin(?:\/|$)|^wp-login\.php$/.test(path) ||
    ["preview", "preview_id", "page_id", "lc_page_view", "p"].some(k => u.searchParams.has(k)) ||
    (!path && !u.search);
}

export async function guestUrl(site: Site, url: string) {
  const { preview } = await api.guestPreview(site.id, url);
  return preview;
}

export function openExternal(site: Site | undefined, href: string) {
  if (!/^https?:\/\//i.test(href) || !URL.canParse(href)) return;
  if (!site || !needsGuest(site, href)) return void window.open(href, "_blank", "noopener,noreferrer");
  const win = window.open("about:blank", "_blank");
  if (!win) return void toast.error("Allow pop-ups to open this preview.");
  win.opener = null;
  win.document.title = "Livecrafts preview";
  win.document.body.textContent = "Checking the draft preview…";
  void guestUrl(site, href).then(url => win.location.replace(url)).catch(() => {
    win.close();
    toast.error("Couldn’t verify this preview. Open a specific saved draft and retry.");
  });
}
