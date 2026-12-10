import { useEffect, useState } from "react";
import { Icon } from "../icons";
import type { Context } from "./Composer";
import { LiveBrowserPane } from "./LiveBrowserPane";
import { RequestChanges } from "./RequestChanges";
import type { SpeedRunSummary } from "../speed";
import type { BackgroundLogEntry, BrowserFrame, JobSummary, SubagentRun, TerminalEntry } from "../types";
import type { RequestGroup } from "../util";

export type PanelTab = "browser" | "changes" | "terminal";

export function ChangesPanel({
  tab,
  onTab,
  jobId,
  groups,
  context,
  siteUrl,
  siteId,
  reloadKey,
  navigate,
  busy,
  onRevert,
  onOpen,
  onClose,
  expanded,
  onToggleExpand,
  onResizeWidth,
  browserFrames,
  liveFrameSignal,
  subagents,
  terminal,
  backgroundJobs,
  speedRuns,
  bgLogs,
  onSelectJob,
  onStopJob,
}: {
  tab: PanelTab;
  onTab: (t: PanelTab) => void;
  jobId: string;
  groups: RequestGroup[];
  context: Context;
  siteUrl?: string;
  siteId?: string;
  reloadKey: number;
  navigate?: { url: string; n: number };
  busy: boolean;
  onRevert: (g: RequestGroup) => Promise<void>;
  onOpen: (url: string) => void;
  onClose: () => void;
  expanded: boolean;
  onToggleExpand: () => void;
  onResizeWidth: (px: number) => void;
  browserFrames: BrowserFrame[];
  liveFrameSignal: number;
  subagents: SubagentRun[];
  terminal: TerminalEntry[];
  backgroundJobs: JobSummary[];
  speedRuns: SpeedRunSummary[];
  bgLogs: BackgroundLogEntry[];
  onSelectJob: (id: string) => void;
  onStopJob?: (id: string) => void;
}) {
  const count = groups.filter((g) => g.changes.length).length;
  const runningSub = subagents.filter((s) => s.status === "running").length;
  const totalBg = backgroundJobs.length + speedRuns.length;
  const [openDock, setOpenDock] = useState<"" | "subagents" | "bg" | "logs">("");
  const [expandedSub, setExpandedSub] = useState<Record<string, boolean>>({});

  // Auto-open whichever dock actually has active work, and keep collapsed when idle so Browser stays tall.
  useEffect(() => {
    if (runningSub > 0) setOpenDock("subagents");
    else if (totalBg > 0 && openDock === "") setOpenDock("bg");
  }, [runningSub, totalBg]);

  const startDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(360, Math.min(window.innerWidth - 320, window.innerWidth - ev.clientX - 6));
      onResizeWidth(Math.round(next));
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
    };
    document.body.style.cursor = "col-resize";
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  };

  const setRatio = (pct: number) => {
    const px = Math.round(Math.max(400, Math.min(window.innerWidth - 320, window.innerWidth * pct)));
    onResizeWidth(px);
  };

  return (
    <aside className={`rpanel ${tab === "browser" ? "is-preview" : ""} ${expanded ? "is-expanded" : ""}`}>
      <div className="rpanel-resizer" onMouseDown={startDrag} title="Drag to adjust panel width" />
      <div className="rpanel-head">
        <div className="rtabs" role="tablist">
          <button role="tab" aria-selected={tab === "browser"} className={tab === "browser" ? "on" : ""} onClick={() => onTab("browser")}>
            <Icon.Globe size={14} /> Browser {browserFrames.length > 0 && <span className="count">{browserFrames.length}</span>}
          </button>
          <button role="tab" aria-selected={tab === "changes"} className={tab === "changes" ? "on" : ""} onClick={() => onTab("changes")}>
            <Icon.List size={14} /> Changes {count > 0 && <span className="count">{count}</span>}
          </button>
          <button role="tab" aria-selected={tab === "terminal"} className={tab === "terminal" ? "on" : ""} onClick={() => onTab("terminal")}>
            <Icon.Code size={14} /> Terminal {terminal.length > 0 && <span className="count">{terminal.length}</span>}
          </button>
        </div>
        <div className="rpanel-acts">
          {tab === "browser" && !expanded && (
            <div className="rpanel-presets" title="Quick screen split presets">
              <button onClick={() => setRatio(0.4)} title="40% width">40%</button>
              <button onClick={() => setRatio(0.5)} title="50% width">50%</button>
              <button onClick={() => setRatio(0.62)} title="62% width">62%</button>
            </div>
          )}
          <button className="ghost-icon" onClick={onToggleExpand} title={expanded ? "Restore panel size" : "Expand panel"}>
            {expanded ? <Icon.Collapse size={16} /> : <Icon.Expand size={16} />}
          </button>
          <button className="ghost-icon" onClick={onClose} aria-label="Close"><Icon.Close size={17} /></button>
        </div>
      </div>

      <div className="rpanel-stage">
        {tab === "browser" ? (
          <LiveBrowserPane
            jobId={jobId}
            siteUrl={siteUrl}
            siteId={siteId}
            pageUrl={context.pageUrl}
            reloadKey={reloadKey}
            navigate={navigate}
            frames={browserFrames}
            liveSignal={liveFrameSignal}
          />
        ) : tab === "terminal" ? (
          <div className="term-list">
            {!terminal.length ? (
              <div className="rempty">
                <div className="r-big"><Icon.Code size={22} /></div>
                <strong>No commands yet</strong>
                <p>CLI commands (`run_command`, `wp_cli`) stream their command line and output live here.</p>
              </div>
            ) : (
              terminal.map((t) => (
                <div key={t.seq} className={`term-card ${t.exitCode === 0 ? "ok" : "bad"}`}>
                  <div className="term-head">
                    <span className={`term-code ${t.exitCode === 0 ? "ok" : "bad"}`}>{t.exitCode === 0 ? "0" : `exit ${t.exitCode}`}</span>
                    <code>$ {t.command}</code>
                  </div>
                  {t.cwd && <div className="term-cwd">{t.cwd}</div>}
                  {(t.stdout || t.stderr) && (
                    <pre className="term-out">{t.stdout}{t.stderr ? `${t.stdout ? "\n" : ""}${t.stderr}` : ""}</pre>
                  )}
                </div>
              ))
            )}
          </div>
        ) : (
          <div className="rpanel-scroll">
            {(context.pageUrl || context.selectedTarget) && (
              <div className="ctx-card">
                <div className="ctx-title">Context from the page</div>
                {context.pageUrl && <div className="ctx-line"><Icon.Globe size={14} /> {context.pageUrl.replace(/^https?:\/\//, "")}</div>}
                {context.selectedTarget && <div className="ctx-line"><Icon.Pin size={14} /> <code>{context.selectedTarget}</code></div>}
              </div>
            )}
            <RequestChanges jobId={jobId} groups={groups} busy={busy} onRevert={onRevert} onOpen={onOpen} />
          </div>
        )}
      </div>

      {/* Slim interactive footer dock: Subagents + Background Tasks + Process Logs */}
      <div className="wb-dock">
        <div className="wb-bar">
          <button className={`wb-tab ${openDock === "subagents" ? "on" : ""}`} onClick={() => setOpenDock((d) => (d === "subagents" ? "" : "subagents"))}>
            {runningSub > 0 && <span className="spin" />}
            <span>Subagents</span>
            <span className={`count ${runningSub > 0 ? "live" : ""}`}>{subagents.length}</span>
          </button>
          <button className={`wb-tab ${openDock === "bg" ? "on" : ""}`} onClick={() => setOpenDock((d) => (d === "bg" ? "" : "bg"))}>
            {totalBg > 0 && <span className="spin" />}
            <span>Background</span>
            <span className={`count ${totalBg > 0 ? "live" : ""}`}>{totalBg}</span>
          </button>
          <button className={`wb-tab ${openDock === "logs" ? "on" : ""}`} onClick={() => setOpenDock((d) => (d === "logs" ? "" : "logs"))}>
            <span>Logs</span>
            {bgLogs.length > 0 && <span className="count">{bgLogs.length}</span>}
          </button>
        </div>

        {openDock === "subagents" && (
          <div className="wb-body">
            {!subagents.length ? (
              <div className="wb-empty">No parallel subagents in this session yet.</div>
            ) : (
              subagents.map((s) => {
                const logsOpen = expandedSub[s.subagentId] ?? s.status === "running";
                return (
                  <div key={s.subagentId} className={`wb-subcard ${s.status}`}>
                    <button
                      className="wb-item btn-item"
                      onClick={() => setExpandedSub((cur) => ({ ...cur, [s.subagentId]: !logsOpen }))}
                    >
                      <span className="wb-ico">
                        {s.status === "running" ? <span className="spin" /> : s.status === "completed" ? <Icon.Check size={12} /> : <Icon.Close size={12} />}
                      </span>
                      <div className="wb-meta">
                        <b>{s.role}</b>
                        <small>
                          {s.status === "running"
                            ? (s.logs?.at(-1)?.message || s.prompt || s.kind)
                            : s.ms
                              ? `${(s.ms / 1000).toFixed(1)}s · ${(s.toolsUsed?.length ?? 0)} tools`
                              : s.kind}
                        </small>
                      </div>
                    </button>
                    {logsOpen && (s.logs?.length || s.summary) && (
                      <div className="wb-sublogs">
                        {s.logs?.map((l, idx) => (
                          <div key={idx} className={`wb-logline ${l.level}`}>
                            <span className="wb-logts">{new Date(l.ts).toLocaleTimeString([], { hour12: false })}</span>
                            <span>{l.message}</span>
                          </div>
                        ))}
                        {s.summary && s.status !== "running" && (
                          <div className="wb-logsum">{s.summary.slice(0, 260)}</div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {openDock === "bg" && (
          <div className="wb-body">
            {!totalBg ? (
              <div className="wb-empty">No active background tasks right now.</div>
            ) : (
              <>
                {backgroundJobs.map((j) => (
                  <div key={j.id} className={`wb-item ${j.id === jobId ? "current" : ""} ${j.status}`}>
                    <button className="wb-item-main" onClick={() => onSelectJob(j.id)}>
                      <span className="wb-ico">
                        {(j.status === "running" || j.status === "queued") ? <span className="spin" /> : <Icon.Shield size={12} />}
                      </span>
                      <div className="wb-meta">
                        <b>{j.prompt.slice(0, 48) || "Session"}</b>
                        <small>{j.status.replace("_", " ")}</small>
                      </div>
                    </button>
                    {onStopJob && (j.status === "running" || j.status === "queued") && (
                      <button className="wb-stop" onClick={() => onStopJob(j.id)} title="Stop background job">Stop</button>
                    )}
                  </div>
                ))}
                {speedRuns.map((r) => (
                  <div key={r.id} className="wb-item running">
                    <span className="wb-ico"><span className="spin" /></span>
                    <div className="wb-meta">
                      <b>PageSpeed: {r.url.replace(/^https?:\/\//, "").slice(0, 36)}</b>
                      <small>{r.devices.join(" + ")}</small>
                    </div>
                  </div>
                ))}
              </>
            )}
          </div>
        )}

        {openDock === "logs" && (
          <div className="wb-body">
            {!bgLogs.length ? (
              <div className="wb-empty">Background process logs will stream here during runs.</div>
            ) : (
              bgLogs.slice(-40).map((l) => (
                <div key={l.seq} className={`wb-logline ${l.level}`}>
                  <span className="wb-logts">{new Date(l.ts).toLocaleTimeString([], { hour12: false })}</span>
                  <span>{l.message}</span>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
