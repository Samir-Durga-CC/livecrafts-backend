import { useEffect, useState } from "react";
import { api } from "./api";
import type { Site, SiteStatus } from "./types";

/**
 * Each site's connection (the plugin's own status call) and its last phone speed score, shared by the Websites page
 * and Settings so moving between them does not ask the sites twice. Kept for the tab's life.
 */
export interface Check { status: SiteStatus | null; error?: string; phone?: number | null; desktop?: number | null; speedAt?: string; /** A speed test is running now. */ testing?: boolean; /** Why the newest speed test failed. */ speedError?: string; at: number }
const checks = new Map<string, Check>(); // kept across visits to the page in this tab
const STALE = 5 * 60_000;

/** Connection and speed for each site, read once every five minutes at most, four sites at a time. */
export function useChecks(sites: Site[]) {
  const [, bump] = useState(0);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let alive = true;
    const todo = sites.filter((s) => { const c = checks.get(s.id); return !c || Date.now() - c.at > STALE; }); // recheck() clears the ones to read again
    const one = async (s: Site) => {
      const [status, speed] = await Promise.allSettled([api.siteStatus(s.id), api.speedHistory(s.id)]);
      const newest = speed.status === "fulfilled" ? speed.value.runs[0] : undefined;
      const last = speed.status === "fulfilled" ? speed.value.runs.find((r) => r.status === "done") : undefined;
      checks.set(s.id, {
        status: status.status === "fulfilled" ? status.value : null,
        error: status.status === "rejected" ? (status.reason as Error).message : undefined,
        phone: last?.scores.find((x) => x.device === "mobile")?.performance ?? null,
        desktop: last?.scores.find((x) => x.device === "desktop")?.performance ?? null,
        speedAt: last?.finishedAt ?? last?.startedAt,
        testing: newest?.status === "running",
        speedError: newest?.status === "failed" ? newest.error || "The speed test failed." : undefined,
        at: Date.now(),
      });
      if (alive) bump((n) => n + 1);
    };
    void (async () => {
      const queue = [...todo];
      await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => { for (let s = queue.shift(); s; s = queue.shift()) await one(s); }));
      // a running speed test: look again until its scores are in
      for (;;) {
        const running = sites.filter((s) => checks.get(s.id)?.testing);
        if (!alive || !running.length) return;
        await new Promise((r) => setTimeout(r, 5000));
        if (alive) await Promise.all(running.map(one));
      }
    })();
    return () => { alive = false; };
  }, [sites.map((s) => s.id).join(","), round]); // eslint-disable-line react-hooks/exhaustive-deps
  return { get: (id: string) => checks.get(id), recheckOne: (id: string) => { checks.delete(id); setRound((r) => r + 1); }, recheck: () => { for (const s of sites) checks.delete(s.id); setRound((r) => r + 1); } };
}

