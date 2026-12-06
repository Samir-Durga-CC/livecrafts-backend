import { useEffect, useState } from "react";

/** The person's colour theme: follow the OS (default), or pin light or dark. Kept per browser. */
export type ThemePref = "system" | "light" | "dark";
const KEY = "lc_theme";

export function getTheme(): ThemePref {
  const v = typeof localStorage !== "undefined" ? localStorage.getItem(KEY) : null;
  return v === "light" || v === "dark" ? v : "system";
}

/** Applies the theme to <html> (theme.css reads [data-theme]); call once before the first render. */
export function applyTheme(t: ThemePref = getTheme()) {
  const root = document.documentElement;
  if (t === "system") root.removeAttribute("data-theme"); else root.setAttribute("data-theme", t);
}

export function setTheme(t: ThemePref) {
  try { if (t === "system") localStorage.removeItem(KEY); else localStorage.setItem(KEY, t); } catch { /* private mode */ }
  applyTheme(t);
  window.dispatchEvent(new CustomEvent("lc-theme", { detail: t }));
}

export function useTheme(): [ThemePref, (t: ThemePref) => void] {
  const [t, setT] = useState<ThemePref>(getTheme);
  useEffect(() => {
    const on = () => setT(getTheme());
    window.addEventListener("lc-theme", on);
    window.addEventListener("storage", on);
    return () => { window.removeEventListener("lc-theme", on); window.removeEventListener("storage", on); };
  }, []);
  return [t, setTheme];
}
