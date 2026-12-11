import { useSyncExternalStore } from "react";

/**
 * "Install as an app": Chrome / Edge open an installed Livecrafts in its own window - no tabs, no address bar -
 * with its own icon in the dock / start menu. The browser decides when it may be offered (beforeinstallprompt).
 */
let prompt: any = null;
const subs = new Set<() => void>();
const ping = () => subs.forEach((f) => f());
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); prompt = e; ping(); });
  window.addEventListener("appinstalled", () => { prompt = null; ping(); });
}
export const isInstalled = () => matchMedia("(display-mode: standalone)").matches || matchMedia("(display-mode: window-controls-overlay)").matches || (navigator as any).standalone === true;
export function useCanInstall() { return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => !!prompt && !isInstalled()); }
export async function installApp(): Promise<boolean> {
  if (!prompt) return false;
  prompt.prompt();
  const r = await prompt.userChoice.catch(() => null);
  prompt = null; ping();
  return r?.outcome === "accepted";
}
export function toggleFullscreen() {
  if (document.fullscreenElement) void document.exitFullscreen();
  else void document.documentElement.requestFullscreen?.().catch(() => {});
}
