import { useMemo, useState } from "react";
import { Icon } from "../icons";
import { Badge, cx } from "../components/ui";
import { scoreTone, whenLabel, type SpeedReport, type SpeedRunSummary } from "../speed";
import type { HealthData } from "./HealthPane";

/**
 * The pictures on the Health tab: the health cycle, before → now tiles, speed over time and the history.
 * All of it comes from the same speed runs and plugin list the assistant's tools write, so what the assistant did
 * shows up here as soon as its tool finishes.
 */

type Device = "mobile" | "desktop";
export interface Point { id: string; at: string; mobile: number | null; desktop: number | null }

/** Finished runs, oldest first, with each device's performance score. */
export function pointsOf(history: SpeedRunSummary[]): Point[] {
  return [...history].filter((r) => r.status === "done").reverse().slice(-16).map((r) => ({
    id: r.id, at: r.finishedAt ?? r.startedAt,
    mobile: r.scores.find((x) => x.device === "mobile")?.performance ?? null,
    desktop: r.scores.find((x) => x.device === "desktop")?.performance ?? null,
  }));
}

const TONE = { good: "success", ok: "warning", bad: "danger", none: "outline" } as const;
const WORD = { good: "Good", ok: "Needs work", bad: "Poor", none: "Not measured" } as const;

// ---------------------------------------------------------------- the health cycle

/** Check → Find issues → Fix → Re-check → Compare, each step's state read from the data on this page. */
export function CycleStrip({ data, suggestions, outdated, busy, fixing }: { data: HealthData; suggestions: number; outdated: number; busy: boolean; fixing?: string }) {
  const runs = data.history.length;
  const checked = !!data.checkedAt && (!!data.run || !!data.plugins);
  const steps: Array<{ label: string; detail: string; state: "done" | "now" | "todo" }> = [
    { label: "Check", detail: data.testing && !data.run ? "Testing speed…" : checked ? `Checked ${whenLabel(data.checkedAt!).toLowerCase()}` : "Not checked yet", state: data.testing && !data.run ? "now" : checked ? "done" : "todo" },
    { label: "Find issues", detail: checked ? (suggestions ? `${suggestions} found` : "Nothing urgent") : "After the check", state: checked ? "done" : "todo" },
    { label: "Fix", detail: busy ? fixing ?? "The assistant is working" : outdated ? `${outdated} plugin${outdated === 1 ? "" : "s"} to update` : suggestions ? "Ready to fix" : "Nothing to fix", state: busy ? "now" : checked && !suggestions ? "done" : "todo" },
    { label: "Re-check", detail: data.testing && data.run ? "Testing speed…" : runs >= 2 ? `${runs} checks so far` : "After a fix", state: data.testing && data.run ? "now" : runs >= 2 ? "done" : "todo" },
    { label: "Compare", detail: runs >= 2 ? "Before → now below" : "Needs two checks", state: runs >= 2 ? "done" : "todo" },
  ];
  // In order: while a step is going on, the steps after it wait for it (they do not show an older "done").
  const now = steps.findIndex((s) => s.state === "now");
  if (now >= 0) for (const s of steps.slice(now + 1)) { s.state = "todo"; s.detail = `After ${steps[now].label.toLowerCase()}`; }
  return (
    <ol className="hc-strip" aria-label="Health cycle">
      {steps.map((st, i) => (
        <li key={st.label} className={cx("hc-step", st.state)}>
          <span className="hc-dot" aria-hidden="true">{st.state === "done" ? <Icon.Check size={12} /> : st.state === "now" ? <span className="spin" /> : i + 1}</span>
          <span className="hc-text"><b>{st.label}</b><small>{st.detail}</small></span>
          <span className="sr-only">{st.state === "done" ? "done" : st.state === "now" ? "in progress" : "not yet"}</span>
        </li>
      ))}
    </ol>
  );
}

// ---------------------------------------------------------------- a score tile: now, the change since the check before, a sparkline

export function Kpi({ label, device, history, fallback }: { label: string; device: Device; history: SpeedRunSummary[]; fallback?: SpeedReport }) {
  const all = pointsOf(history).filter((p) => p[device] !== null);
  const pts = all.map((p) => p[device] as number);
  const now = pts.at(-1) ?? fallback?.scores.performance ?? null;
  const at = all.at(-1)?.at ?? fallback?.fetchedAt;
  const before = pts.length >= 2 ? pts.at(-2)! : null;
  const delta = now !== null && before !== null ? now - before : null;
  const tone = scoreTone(now);
  return (
    <div className="hp-tile">
      <span className="hp-label">{label}</span>
      <span className="hp-kpi">
        <span className="hp-value num">{now ?? "–"}</span>
        {delta !== null && (
          <span className={cx("hp-delta num", delta > 0 ? "up" : delta < 0 ? "down" : "")} title={`Before: ${before}`}>
            {delta > 0 ? "▲" : delta < 0 ? "▼" : "="} {delta === 0 ? "no change" : Math.abs(delta)}
          </span>
        )}
      </span>
      <span className="hp-kpi-foot">
        <Badge tone={TONE[tone]}>{tone === "good" ? <Icon.CircleCheck size={12} /> : tone === "none" ? null : <Icon.Alert size={12} />}{WORD[tone]}</Badge>
        {pts.length >= 2 && <Spark values={pts} device={device} />}
      </span>
      {at && <time className="hp-meta num" dateTime={at} title={new Date(at).toLocaleString()}>Measured {new Date(at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</time>}
    </div>
  );
}

function Spark({ values, device }: { values: number[]; device: Device }) {
  const w = 72, h = 22, n = values.length;
  const x = (i: number) => (i / Math.max(1, n - 1)) * (w - 4) + 2;
  const y = (v: number) => h - 2 - (v / 100) * (h - 4);
  return (
    <svg className={cx("hp-spark", device)} width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      <polyline points={values.map((v, i) => `${x(i)},${y(v)}`).join(" ")} fill="none" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x(n - 1)} cy={y(values[n - 1])} r="2.5" />
    </svg>
  );
}

// ---------------------------------------------------------------- speed over time: phone and desktop, one 0-100 axis

const SERIES: Array<{ key: Device; name: string }> = [{ key: "mobile", name: "Phone" }, { key: "desktop", name: "Desktop" }];

export function SpeedChart({ history }: { history: SpeedRunSummary[] }) {
  const pts = useMemo(() => pointsOf(history), [history]);
  const [hover, setHover] = useState<number | null>(null);
  const W = 640, H = 200, L = 30, R = 78, T = 10, B = 26;
  const iw = W - L - R, ih = H - T - B, n = pts.length;
  const x = (i: number) => L + (n === 1 ? iw / 2 : (i / (n - 1)) * iw);
  const y = (v: number) => T + ih - (v / 100) * ih;
  const day = (s: string) => new Date(s).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const ticks = n <= 6 ? pts.map((_, i) => i) : [0, Math.round((n - 1) / 2), n - 1];
  const h = hover !== null ? pts[hover] : null;
  const pick = (clientX: number, el: SVGSVGElement) => {
    const r = el.getBoundingClientRect();
    const px = ((clientX - r.left) / r.width) * W;
    let best = 0;
    pts.forEach((_, i) => { if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i; });
    setHover(best);
  };
  // Direct labels at the line ends; nudged apart when the two end close together.
  const ends = SERIES.map((s) => { const v = [...pts].reverse().find((p) => p[s.key] !== null)?.[s.key] ?? null; return v; });
  let ly = ends.map((v) => (v === null ? 0 : y(v) + 4));
  if (ends[0] !== null && ends[1] !== null && Math.abs(ly[0] - ly[1]) < 13) {
    const mid = (ly[0] + ly[1]) / 2, up = ly[0] <= ly[1] ? 0 : 1;
    ly = ly.map((_, i) => (i === up ? mid - 7 : mid + 7));
  }
  return (
    <div className="hp-chart">
      <div className="hp-legend" aria-hidden="true">
        {SERIES.map((s) => <span key={s.key} className={cx("hp-key", s.key)}><i />{s.name}</span>)}
        <span className="hp-key band"><i />90+ is good</span>
      </div>
      <div className="hp-chart-box">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Performance score over time, phone and desktop"
          onPointerMove={(e) => pick(e.clientX, e.currentTarget)} onPointerLeave={() => setHover(null)}>
          <rect className="hp-goodband" x={L} y={y(100)} width={iw} height={y(90) - y(100)} />
          {[0, 50, 90, 100].map((g) => (
            <g key={g} className="hp-grid">
              <line x1={L} x2={L + iw} y1={y(g)} y2={y(g)} />
              <text x={L - 6} y={y(g) + 3.5} textAnchor="end">{g}</text>
            </g>
          ))}
          {ticks.map((i) => <text key={i} className="hp-axis" x={x(i)} y={H - 8} textAnchor={n > 1 && i === 0 ? "start" : n > 1 && i === n - 1 ? "end" : "middle"}>{day(pts[i].at)}</text>)}
          {h && <line className="hp-cross" x1={x(hover!)} x2={x(hover!)} y1={T} y2={T + ih} />}
          {SERIES.map((s, si) => {
            const pp = pts.map((p, i) => [i, p[s.key]] as const).filter(([, v]) => v !== null) as Array<readonly [number, number]>;
            if (!pp.length) return null;
            const last = pp.at(-1)!;
            return (
              <g key={s.key} className={cx("hp-series", s.key)}>
                {pp.length > 1 && <polyline points={pp.map(([i, v]) => `${x(i)},${y(v)}`).join(" ")} fill="none" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />}
                {pp.map(([i, v]) => <circle key={i} cx={x(i)} cy={y(v)} r={hover === i ? 5 : 4} />)}
                <text className="hp-direct" x={x(last[0]) + 9} y={ly[si]}>{s.name} {last[1]}</text>
              </g>
            );
          })}
        </svg>
        {h && (
          <div className={cx("hp-tip", hover! > (n - 1) / 2 && "left")} style={{ left: `${(x(hover!) / W) * 100}%` }} role="status">
            <b>{new Date(h.at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</b>
            {SERIES.map((s) => <span key={s.key} className={cx("hp-key", s.key)}><i />{s.name}<span className="num">{h[s.key] ?? "–"}</span></span>)}
          </div>
        )}
      </div>
      <table className="sr-only">
        <caption>Performance score by check</caption>
        <thead><tr><th>When</th><th>Phone</th><th>Desktop</th></tr></thead>
        <tbody>{pts.map((p) => <tr key={p.id}><td>{new Date(p.at).toLocaleString()}</td><td>{p.mobile ?? "–"}</td><td>{p.desktop ?? "–"}</td></tr>)}</tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------- the history: every check, with the change from the one before

export function HistoryTable({ history, busy, onCompare }: { history: SpeedRunSummary[]; busy: boolean; onCompare: (after: SpeedRunSummary, before: SpeedRunSummary) => void }) {
  const rows = history.filter((r) => r.status === "done").slice(0, 10);
  const score = (r: SpeedRunSummary, d: Device) => r.scores.find((x) => x.device === d)?.performance ?? null;
  const diff = (a: number | null, b: number | null) => {
    if (a === null || b === null) return null;
    const v = a - b;
    return <span className={cx("hp-delta num", v > 0 ? "up" : v < 0 ? "down" : "")}>{v > 0 ? "+" : ""}{v}</span>;
  };
  return (
    <div className="hp-table hp-hist" role="table" aria-label="Speed checks">
      <div className="hp-tr head" role="row">
        <span role="columnheader">When</span><span role="columnheader">Phone</span><span role="columnheader">Desktop</span><span role="columnheader"><span className="sr-only">Compare</span></span>
      </div>
      {rows.map((r, i) => {
        const prev = rows[i + 1];
        return (
          <div key={r.id} className="hp-tr" role="row">
            <span role="cell">{whenLabel(r.finishedAt ?? r.startedAt)}{i === 0 && <> <Badge tone="outline">Latest</Badge></>}</span>
            <span role="cell" className="num">{score(r, "mobile") ?? "–"} {prev && diff(score(r, "mobile"), score(prev, "mobile"))}</span>
            <span role="cell" className="num">{score(r, "desktop") ?? "–"} {prev && diff(score(r, "desktop"), score(prev, "desktop"))}</span>
            <span role="cell" className="hp-act">{prev && <button type="button" className="btn ghost sm" disabled={busy} onClick={() => onCompare(r, prev)}>Compare with before</button>}</span>
          </div>
        );
      })}
    </div>
  );
}
