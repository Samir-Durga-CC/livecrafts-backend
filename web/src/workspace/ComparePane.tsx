import { useEffect, useState } from "react";
import { fileUrl } from "../api";
import { Icon } from "../icons";
import { Badge, cx } from "../components/ui";
import { scoreTone } from "../speed";

/** What show_in_workspace sends for view "compare" (src/workspace.ts on the backend). */
export interface CompareData {
  title: string;
  beforeLabel: string;
  afterLabel: string;
  beforeScreenshotId?: string;
  afterScreenshotId?: string;
  speed?: {
    beforeId: string; afterId: string; url: string;
    devices: Array<{
      device: string; note?: string;
      scores?: Record<string, { before: number | null; after: number | null; delta: number | null }>;
      metrics?: Array<{ id: string; name: string; before: string; after: string; deltaMs: number | null }>;
      resolvedFixes?: Array<{ id: string; title: string }>;
      remainingFixes?: Array<{ id: string; title: string; assistantCanFix: boolean; newIssue: boolean }>;
    }>;
  };
}

const SCORE_NAMES: Record<string, string> = { performance: "Performance", accessibility: "Accessibility", bestPractices: "Best practices", seo: "SEO" };

function Delta({ v, lowerIsBetter }: { v: number | null; lowerIsBetter?: boolean }) {
  if (v === null || v === 0) return <span className="cp-delta same">no change</span>;
  const better = lowerIsBetter ? v < 0 : v > 0;
  const n = Math.abs(v);
  const txt = lowerIsBetter ? `${v < 0 ? "−" : "+"}${n >= 1000 ? (n / 1000).toFixed(1) + " s" : n + " ms"}` : `${v > 0 ? "+" : "−"}${n}`;
  return <span className={cx("cp-delta", better ? "up" : "down")}>{better ? <Icon.ArrowUp size={12} /> : <Icon.ArrowDown size={12} />}{txt}</span>;
}

function Shot({ id, label }: { id: string; label: string }) {
  const [src, setSrc] = useState("");
  useEffect(() => { fileUrl(id).then(setSrc).catch(() => setSrc("")); }, [id]);
  return (
    <figure className="cp-shot">
      <figcaption>{label}</figcaption>
      <div className="cp-shot-frame thin-scroll">{src ? <img src={src} alt={label} /> : <span className="spin" />}</div>
    </figure>
  );
}

/** Before and after, side by side: scores and timings of two speed tests, and two pictures of the page. */
export function ComparePane({ data, onAsk, busy }: { data: CompareData | null; onAsk: (p: string) => void; busy: boolean }) {
  if (!data) {
    return (
      <div className="pv2-empty">
        <span className="viewfinder"><Icon.Equal size={22} /></span>
        <b>Nothing to compare yet</b>
        <p>Ask for a speed fix or a design change and Livecrafts shows the before and after here.</p>
      </div>
    );
  }
  const sp = data.speed;
  return (
    <div className="cp thin-scroll">
      <header className="hp-head">
        <div className="grow">
          <h2>{data.title}</h2>
          {sp && <p className="hp-sub mono">{sp.url.replace(/^https?:\/\//, "")}</p>}
        </div>
      </header>

      {sp?.devices.map((d) => (
        <section key={d.device} className="hp-sec" aria-label={`${d.device} speed`}>
          <div className="hp-sec-head"><h3>{d.device === "mobile" ? "Phone" : "Desktop"}</h3>{d.note && <span className="hp-sub">{d.note}</span>}</div>
          {d.scores && (
            <div className="cp-scores">
              {Object.entries(d.scores).map(([k, s]) => (
                <div key={k} className="cp-score">
                  <span className="hp-label">{SCORE_NAMES[k] ?? k}</span>
                  <span className="cp-pair num">
                    <span className={cx("cp-num", scoreTone(s.before))}>{s.before ?? "–"}</span>
                    <Icon.ChevronRight size={14} aria-hidden="true" />
                    <span className={cx("cp-num", scoreTone(s.after))}>{s.after ?? "–"}</span>
                  </span>
                  <Delta v={s.delta} />
                </div>
              ))}
            </div>
          )}
          {d.metrics && d.metrics.length > 0 && (
            <div className="hp-table" role="table" aria-label="Timings">
              <div className="hp-tr head cp-tr" role="row"><span role="columnheader">Measure</span><span role="columnheader">{data.beforeLabel}</span><span role="columnheader">{data.afterLabel}</span><span role="columnheader">Change</span></div>
              {d.metrics.map((m) => (
                <div key={m.id} className="hp-tr cp-tr" role="row">
                  <span role="cell">{m.name}</span><span role="cell" className="num">{m.before}</span><span role="cell" className="num">{m.after}</span>
                  <span role="cell">{m.id.includes("layout-shift") ? <span className="cp-delta same">see values</span> : <Delta v={m.deltaMs} lowerIsBetter />}</span>
                </div>
              ))}
            </div>
          )}
          <div className="cp-fixes">
            {!!d.resolvedFixes?.length && (
              <div><h4>Fixed</h4><ul className="cp-done">{d.resolvedFixes.map((f) => <li key={f.id}><Icon.CircleCheck size={14} />{f.title}</li>)}</ul></div>
            )}
            {!!d.remainingFixes?.length && (
              <div><h4>Still open</h4><ul className="cp-open">{d.remainingFixes.slice(0, 6).map((f) => <li key={f.id}><Icon.Alert size={14} />{f.title}{f.newIssue && <Badge tone="warning">New</Badge>}</li>)}</ul></div>
            )}
          </div>
          {!!d.remainingFixes?.some((f) => f.assistantCanFix) && (
            <button type="button" className="btn sm" disabled={busy}
              onClick={() => onAsk(`Fix the findings still open on ${d.device} that you can fix: ${d.remainingFixes!.filter((f) => f.assistantCanFix).map((f) => f.title).join("; ")}. Then test again and show the comparison.`)}>
              Fix what is still open
            </button>
          )}
        </section>
      ))}

      {data.beforeScreenshotId && data.afterScreenshotId && (
        <section className="hp-sec" aria-label="Pictures">
          <div className="hp-sec-head"><h3>The page</h3></div>
          <div className="cp-shots">
            <Shot id={data.beforeScreenshotId} label={data.beforeLabel} />
            <Shot id={data.afterScreenshotId} label={data.afterLabel} />
          </div>
        </section>
      )}
    </div>
  );
}
