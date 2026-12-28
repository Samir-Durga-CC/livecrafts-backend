import { useEffect } from "react";
import { api } from "../api";
import { notify } from "../notify";
import { usePoll } from "./ui";
import { useShell } from "./shell/ShellContext";

/**
 * Failures (backend: workspaces.ts events) as notifications: the owner hears about every workspace, a workspace's
 * admins about theirs (the backend decides). Read once a minute; only what happened after the app was first opened.
 */
const SINCE = "lc_failures_since";

export function useFailureAlerts() {
  const shell = useShell();
  const on = !!shell.me && !shell.client;
  useEffect(() => { if (on && !localStorage.getItem(SINCE)) localStorage.setItem(SINCE, new Date().toISOString()); }, [on]);
  usePoll(() => {
    if (!on || document.hidden) return;
    const since = localStorage.getItem(SINCE) ?? new Date().toISOString();
    api.workspaceEvents(since).then(({ events }) => {
      if (!events.length) return;
      localStorage.setItem(SINCE, events[0].at);
      const owner = !!(shell.me?.root || shell.me?.account?.role === "owner");
      for (const e of [...events].reverse()) {
        notify({
          section: "failure",
          key: `${e.id}:${e.count ?? 1}`,
          siteId: e.siteId,
          title: `${e.workspaceName ? `${e.workspaceName} · ` : ""}${e.title}${(e.count ?? 1) > 1 ? ` (×${e.count})` : ""}`,
          body: [e.siteName, e.detail].filter(Boolean).join(" — ").slice(0, 240) || undefined,
          url: e.jobId && e.siteId ? `/?site=${e.siteId}&job=${e.jobId}` : owner ? "/resources" : undefined,
        });
      }
    }).catch(() => {});
  }, 60_000, [on]);
}
