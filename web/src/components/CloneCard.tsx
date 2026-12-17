import { Icon } from "../icons";
import type { ToolItem } from "../util";
import { Shot } from "./Messages";

/** Order of the clone's stages as the backend reports them (src/tools.ts cloneProgress). */
const STEPS: { label: string; stages: string[] }[] = [
  { label: "Open the page", stages: ["open"] },
  { label: "Scroll and measure every element", stages: ["scroll", "measure"] },
  { label: "Motion and hover effects", stages: ["motion", "hover"] },
  { label: "Tablet and phone sizes", stages: ["sizes"] },
  { label: "Upload images", stages: ["upload"] },
  { label: "Save the draft", stages: ["save"] },
];
const ORDER = ["open", "scroll", "measure", "motion", "hover", "sizes", "upload", "save", "done"];

const host = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; } };
const secs = (s: number) => (s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`);
const n = (v: unknown) => Number(v ?? 0).toLocaleString();

function stageLine(p: Record<string, any>): string {
  switch (p.stage) {
    case "open": return "Opening the page";
    case "scroll": return `Scrolling the page · ${n(p.done)} of ${n(p.total)} px`;
    case "measure": return "Measuring layout, fonts and colours";
    case "motion": return "Sampling scroll animations";
    case "hover": return `Testing hover effects on ${n(p.total)} buttons and links`;
    case "sizes": return "Measuring tablet and phone layouts";
    case "upload": return `Uploading images · ${n(p.done)} of ${n(p.total)}`;
    case "save": return "Saving the WordPress draft";
    case "done": return "Draft saved";
    default: return "Working";
  }
}

/** A clone while it runs: how far, what it is on, which sections were looked at, and what the reference looks like. */
export function CloneCard({ item }: { item: ToolItem }) {
  const p = item.progress ?? {};
  const failed = item.state === "failed";
  const done = p.stage === "done" || item.state === "ok";
  const at = ORDER.indexOf(done ? "done" : String(p.stage));
  const percent = done ? 100 : Number(p.percent ?? 0);
  const study = p.study as undefined | { screenshotId?: string; sections?: { heading: string; height: number }[]; fonts?: string[]; colors?: string[]; stack?: string[] };
  // Sections the scroll has passed: everything once scrolling is over.
  const scrolled = at > ORDER.indexOf("scroll") ? Infinity : p.stage === "scroll" ? Number(p.done ?? 0) : 0;
  // The capture's own blocks (with their position) first; the study's list once it arrives, if the capture had none.
  let top = 0;
  const found = (Array.isArray(p.sections) && p.sections.length ? p.sections : study?.sections ?? []) as { heading: string; height: number; top?: number }[];
  const sections = found.map((s) => {
    const start = s.top ?? top; top = start + s.height;
    const end = start + s.height;
    return { ...s, state: scrolled >= end ? "seen" : scrolled > start ? "now" : "left" };
  });
  const seen = sections.filter((s) => s.state === "seen").length;
  return (
    <div className={`clone-card ${failed ? "failed" : done ? "done" : "live"}`} role="group" aria-label={`Cloning ${host(String(p.url ?? item.input?.url ?? ""))}`}>
      <div className="cc-head">
        <Icon.Window size={14} />
        <b>Cloning {host(String(p.url ?? item.input?.url ?? ""))}</b>
        <span className="cc-time num">
          {failed ? "Stopped" : done ? `Done in ${secs(Number(p.elapsedS ?? 0))}` : `${secs(Number(p.elapsedS ?? 0))} · about ${secs(Number(p.etaS ?? 45))} left`}
        </span>
      </div>
      <div className="cc-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label="Clone progress">
        <div style={{ transform: `scaleX(${percent / 100})` }} />
      </div>
      <div className="cc-now"><span className="num">{percent}%</span> {failed ? (item.error ?? "The clone stopped.") : stageLine(done ? { stage: "done" } : p)}</div>
      <ol className="cc-steps">
        {STEPS.map((s) => {
          const first = ORDER.indexOf(s.stages[0]), lastIdx = ORDER.indexOf(s.stages[s.stages.length - 1]);
          const st = at > lastIdx ? "ok" : at >= first ? (failed ? "fail" : "now") : "todo";
          return <li key={s.label} className={st}><span className="cc-dot" aria-hidden="true">{st === "ok" ? <Icon.Check size={11} /> : null}</span>{s.label}
            <span className="sr-only">{st === "ok" ? " (done)" : st === "now" ? " (in progress)" : " (not started)"}</span></li>;
        })}
      </ol>
      {sections.length > 0 && (
        <div className="cc-sections">
          <div className="cc-label">Sections looked at <span className="num">{seen} of {sections.length}</span></div>
          <ul>
            {sections.map((s, i) => (
              <li key={i} className={s.state}><span className="cc-dot" aria-hidden="true">{s.state === "seen" ? <Icon.Check size={11} /> : null}</span>
                <span className="cc-sec">{s.heading || `Section ${i + 1}`}</span><span className="num cc-h">{n(s.height)} px</span>
                <span className="sr-only">{s.state === "seen" ? " looked at" : s.state === "now" ? " looking now" : " not yet"}</span></li>
            ))}
          </ul>
        </div>
      )}
      {study && (study.fonts?.length || study.colors?.length) ? (
        <div className="cc-design">
          {study.fonts?.length ? <span>Fonts: {study.fonts.join(", ")}</span> : null}
          {study.colors?.length ? <span className="cc-swatches">{study.colors.map((c) => <i key={c} title={c} style={{ background: c }} />)}<span className="mono">{study.colors.slice(0, 3).join(" ")}</span></span> : null}
          {study.stack?.length ? <span>Built with: {study.stack.join(", ")}</span> : null}
        </div>
      ) : !done && !failed ? <div className="cc-design muted">Studying the design alongside…</div> : null}
      {study?.screenshotId && <Shot id={study.screenshotId} caption="The reference: top, a third and two thirds down" />}
      {done && p.summary && (
        <div className="cc-design">{n(p.summary.images)} images imported{p.summary.missing ? `, ${p.summary.missing} could not be copied` : ""} · page {n(p.summary.height)} px tall</div>
      )}
    </div>
  );
}
