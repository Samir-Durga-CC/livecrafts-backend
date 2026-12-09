import { useEffect, useState } from "react";
import { Icon } from "../icons";
import type { Context } from "./Composer";
import { LiveBrowserPane } from "./LiveBrowserPane";
import { RequestChanges } from "./RequestChanges";
import type { SpeedRunSummary } from "../speed";
import type { BrowserFrame, JobSummary, SubagentRun, TerminalEntry } from "../types";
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
  onSelectJob,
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
  onSelectJob: (id: string) => void;
}) {
  const count = groups.filter((g) => g.changes.length).length;
  const runningSub = subagents.filter((s) => s.status === "running").length;
  const totalBg = backgroundJobs.length + speedRuns.length;
  const [openDock, setOpenDock] = useState<"" | "subagents" | "bg">("");

  // Auto-open whichever dock actually has active work, and keep both collapsed into one slim bar when empty so the Browser stage stays tall.
  useEffect(() => {
    if (runningSub > 0) setOpenDock("subagents");
    else if (totalBg > 0 && openDock === "") setOpenDock("bg");
  }, [runningSub, totalBg]);

  const startDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(380, Math.min(window.innerWidth - 360, window.innerWidth - ev.clientX - 6));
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

  return (
    <aside className={`rpanel ${tab === "browser" ? "is-preview" : ""} ${expanded ? "is-expanded" : ""}`}>
      <div className="rpanel-resizer" onMouseDown={startDrag} title="Drag to resize workbench panel" />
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
          <button className="ghost-icon" onClick={onToggleExpand} title={expanded ? "Restore panel size" : "Expand Browser panel"}>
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

      {/* Slim interactive footer bar that expands only when clicked or when tasks/subagents are running */}
      <div className="wb-dock">
        <div className="wb-bar">
          <button className={`wb-tab ${openDock === "subagents" ? "on" : ""}`} onClick={() => setOpenDock((d) => (d === "subagents" ? "" : "subagents"))}>
            {runningSub > 0 && <span className="spin" />}
            <span>Subagents</span>
            <span className={`count ${runningSub > 0 ? "live" : ""}`}>{subagents.length}</span>
          </button>
          <button className={`wb-tab ${openDock === "bg" ? "on" : ""}`} onClick={() => setOpenDock((d) => (d === "bg" ? "" : "bg"))}>
            {totalBg > 0 && <span className="spin" />}
            <span>Background Tasks</span>
            <span className={`count ${totalBg > 0 ? "live" : ""}`}>{totalBg}</span>
          </button>
        </div>

        {openDock === "subagents" && (
          <div className="wb-body">
            {!subagents.length ? (
              <div className="wb-empty">No parallel subagents in this session yet.</div>
            ) : (
              subagents.map((s) => (
                <div key={s.subagentId} className={`wb-item ${s.status}`}>
                  <span className="wb-ico">
                    {s.status === "running" ? <span className="spin" /> : s.status === "completed" ? <Icon.Check size={12} /> : <Icon.Close size={12} />}
                  </span>
                  <div className="wb-meta">
                    <b>{s.role}</b>
                    <small>{s.status === "running" ? (s.prompt || s.kind) : s.ms ? `${(s.ms / 1000).toFixed(1)}s · ${(s.toolsUsed?.length ?? 0)} tools` : s.kind}</small>
                  </div>
                </div>
              ))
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
                  <button key={j.id} className={`wb-item btn-item ${j.id === jobId ? "current" : ""} ${j.status}`} onClick={() => onSelectJob(j.id)}>
                    <span className="wb-ico">
                      {(j.status === "running" || j.status === "queued") ? <span className="spin" /> : <Icon.Shield size={12} />}
                    </span>
                    <div className="wb-meta">
                      <b>{j.prompt.slice(0, 48) || "Session"}</b>
                      <small>{j.status.replace("_", " ")}</small>
                    </div>
                  </button>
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
      </div>
    </aside>
  );
}
