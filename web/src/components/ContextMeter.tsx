import { useCallback, useEffect, useState } from "react";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/react/popover";
import { api } from "../api";
import { cx, toast } from "./ui";

export interface ChatContext {
  tokens: number; window: number; percent: number;
  parts: { label: string; tokens: number }[];
  messages: number; compactedAt?: string;
}

const k = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
/** Series colours from the app's chart tokens, in fixed order (dataviz: never cycled, never by rank). */
const SERIES = ["var(--viz-1)", "var(--viz-2)", "var(--viz-3)", "var(--viz-4)"];

/**
 * How full this chat's context is: a small ring by the message box, and a card with what fills it and "Compact now".
 * The numbers are estimates (characters / 4), so the card says "about".
 */
export function ContextMeter({ jobId, working, tick }: { jobId: string; working: boolean; tick: number }) {
  const [c, setC] = useState<ChatContext | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => { if (jobId) api.jobContext(jobId).then(setC).catch(() => setC(null)); else setC(null); }, [jobId]);
  useEffect(load, [load, tick]);
  if (!jobId || !c) return null;
  const tone = c.percent >= 80 ? "high" : c.percent >= 50 ? "mid" : "low";
  const R = 7, L = 2 * Math.PI * R;
  const compact = async () => {
    setBusy(true);
    try {
      const r: any = await api.compactJob(jobId);
      setC(r);
      toast(r.compacted ? `Compacted: about ${k(r.before)} → ${k(r.tokens)} tokens.` : r.note);
    } catch (e) { toast((e as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <Popover onOpenChange={(o) => { if (o) load(); }}>
      <PopoverTrigger className={cx("mode ctx-ring", tone)} aria-label={`Context ${c.percent}% full`} title={`Context ${c.percent}% full`}>
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
          <circle cx="9" cy="9" r={R} className="ctx-track" />
          <circle cx="9" cy="9" r={R} className="ctx-fill" strokeDasharray={`${(Math.max(2, c.percent) / 100) * L} ${L}`} transform="rotate(-90 9 9)" />
        </svg>
        {/* The number makes it read as a gauge; a bare ring looks like a loading spinner. */}
        <span className="ctx-pct num" aria-hidden="true">{c.percent}%</span>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" sideOffset={8} className="ctx-card">
        <PopoverTitle>Context</PopoverTitle>
        <p className="ctx-big"><b className="num">{c.percent}%</b> full <span>about {k(c.tokens)} of {k(c.window)} tokens</span></p>
        <div className="ctx-bar" role="img" aria-label={c.parts.map((p) => `${p.label} ${k(p.tokens)}`).join(", ")}>
          {c.parts.filter((p) => p.tokens > 0).map((p) => (
            <span key={p.label} title={`${p.label}: about ${k(p.tokens)} tokens`} style={{ width: `${(p.tokens / c.window) * 100}%`, background: SERIES[c.parts.indexOf(p)] }} />
          ))}
        </div>
        <ul className="ctx-legend">
          {c.parts.map((p, i) => <li key={p.label}><i style={{ background: SERIES[i] }} />{p.label}<span className="num">{k(p.tokens)}</span></li>)}
        </ul>
        <p className="ctx-note">
          {c.percent >= 80 ? "Nearly full: answers get slower and the assistant may lose track. Compact it, or start a new chat." :
            "Compacting keeps what you and the assistant said, removes old tool output, and keeps the last two requests as they are."}
          {c.compactedAt && ` Last compacted ${new Date(c.compactedAt).toLocaleString()}.`}
        </p>
        <button type="button" className="btn primary sm" disabled={busy || working} onClick={() => void compact()}>{working ? "Compact when it finishes" : busy ? "Compacting…" : "Compact now"}</button>
      </PopoverContent>
    </Popover>
  );
}
