/**
 * The Health tab's findings - ONE definition, imported by the backend (the agent's site_health tool) and by the web
 * app (the Health tab and its badge), so the person and the agent always see the same list and the same count.
 * Before this file each side had its own rules and they disagreed (8 vs 15 for the same report).
 *
 * Pure: no imports, structural types only, so both builds can use it as is.
 */
export interface HfFix { id: string; category: string; title: string; detail: string; savingsMs: number; savingsBytes: number; savingsCls: number; prompt?: string }
export interface HfReport { device: string; url: string; scores: { accessibility: number | null }; fixes: HfFix[] }
export interface HfRun { id: string; reports: HfReport[]; fixState?: Record<string, { status: string }> }
export interface HfPlugin { name: string; version: string; self?: boolean; update?: { version: string; compatible?: boolean } | null }

/** A site is healthy at this phone AND desktop score with nothing of high impact: speed findings are then left alone. */
export const HEALTHY_SCORE = 90;

export type Impact = "high" | "medium" | "low";
export interface Finding {
  /** Stable key: "speed:<fix id>", "plugins", "a11y". */
  key: string;
  source: "speed" | "plugin";
  impact: Impact; title: string; detail: string;
  /** What "Fix with Livecrafts" sends. */
  prompt: string;
  /** For speed findings: the report and the fix-state keys ("mobile:<id>") to mark it in. */
  runId?: string; markKeys?: string[];
  /** "progress" while someone works on it; handled ones (fixed / done / skipped) are not in the open list. */
  status: "open" | "progress";
}

/** Below this a finding is noise: PageSpeed's numbers move more than that between two runs of the same page. */
const MIN_MS = 150, MIN_CLS = 0.02, MIN_BYTES = 50_000;
const HANDLED = new Set(["fixed", "done", "skipped"]);
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);
const secs = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`);

export function impactOf(f: HfFix): Impact {
  return f.savingsMs >= 1000 || f.savingsCls >= 0.1 ? "high" : f.savingsMs >= 300 || f.savingsBytes >= 200_000 ? "medium" : "low";
}

/** The open findings, most valuable first. Speed findings come from the latest report only. */
export function healthFindings(run: HfRun | null | undefined, plugins: HfPlugin[] | null | undefined): Finding[] {
  const out: Finding[] = [];
  const reports = [...(run?.reports ?? [])].sort((a, b) => (a.device === "mobile" ? -1 : b.device === "mobile" ? 1 : 0));
  const byId = new Map<string, { fix: HfFix; report: HfReport; devices: string[] }>();
  for (const r of reports) {
    for (const f of r.fixes ?? []) {
      if (f.category !== "performance") continue;
      if (f.savingsMs < MIN_MS && f.savingsCls < MIN_CLS && f.savingsBytes < MIN_BYTES) continue;
      const seen = byId.get(f.id);
      if (seen) { seen.devices.push(r.device); continue; }
      byId.set(f.id, { fix: f, report: r, devices: [r.device] });
    }
  }
  for (const { fix: f, report: r, devices } of byId.values()) {
    const markKeys = devices.map((d) => `${d}:${f.id}`);
    const marks = markKeys.map((k) => run?.fixState?.[k]?.status).filter(Boolean) as string[];
    if (marks.some((m) => HANDLED.has(m))) continue;
    const plain = (f.detail || "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
    const where = devices.length > 1 ? "phone and desktop" : r.device === "mobile" ? "phone" : "desktop";
    const saving = f.savingsMs >= MIN_MS ? ` Saves about ${secs(f.savingsMs)} on ${r.device === "mobile" ? "a phone" : "desktop"}.` : "";
    out.push({
      key: `speed:${f.id}`, source: "speed", impact: impactOf(f), title: `${f.title} (${where})`,
      detail: `${clip(plain, 160)}${saving}`,
      prompt: f.prompt || `Fix this PageSpeed finding on ${r.url} (${where}): ${f.title}. ${plain}`,
      runId: run?.id, markKeys, status: marks.includes("progress") ? "progress" : "open",
    });
  }
  const old = (plugins ?? []).filter((p) => p.update && !p.self);
  if (old.length) {
    const risky = old.filter((p) => p.update && p.update.compatible === false);
    out.push({
      key: "plugins", source: "plugin", impact: old.length >= 4 ? "high" : "medium", status: "open",
      title: `${old.length} plugin${old.length === 1 ? "" : "s"} behind on updates`,
      detail: `${old.slice(0, 3).map((p) => p.name).join(", ")}${old.length > 3 ? ` and ${old.length - 3} more` : ""}. Each update keeps a backup and rolls back by itself if the site breaks.${risky.length ? ` ${risky.length} not marked compatible with this WordPress.` : ""}`,
      prompt: `Update the outdated plugins safely, one at a time, with a backup and a check after each: ${old.map((p) => `${p.name} ${p.version} -> ${p.update!.version}`).join("; ")}. Skip any that are not marked compatible and tell me why.`,
    });
  }
  const access = reports.find((r) => r.device === "mobile")?.scores?.accessibility;
  const a11yMarks = ["mobile:a11y", "desktop:a11y"].map((k) => run?.fixState?.[k]?.status);
  if (access !== null && access !== undefined && access < 90 && !a11yMarks.some((m) => m && HANDLED.has(m))) {
    out.push({ key: "a11y", source: "speed", impact: access < 70 ? "high" : "medium", status: a11yMarks.includes("progress") ? "progress" : "open",
      runId: run?.id, markKeys: ["mobile:a11y"],
      title: `Accessibility score is ${access}`,
      detail: "Missing labels, low contrast or alt text keep some visitors out, and search engines notice.",
      prompt: "Run the accessibility checks from the latest PageSpeed report and fix what you can as drafts: alt text, labels, contrast. List what needs a person." });
  }
  const rank = { high: 0, medium: 1, low: 2 } as const;
  return out.sort((a, b) => rank[a.impact] - rank[b.impact] || (a.status === b.status ? 0 : a.status === "open" ? -1 : 1));
}
