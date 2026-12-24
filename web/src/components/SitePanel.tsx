import { useEffect, useMemo, useRef, useState } from "react";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { api, buildTimeline, followJob, lastStatus, siteThumbUrl } from "../api";
import { Icon, Lu } from "../icons";
import { navigate } from "../router";
import { useChecks } from "../siteChecks";
import { isCentral, isRun, type ApprovalMode, type JobEvent, type JobSummary, type Site } from "../types";
import { ago } from "../util";
import { ApprovalMenu } from "../workspace/ApprovalMenu";
import { Composer } from "./Composer";
import { humanizeError } from "./ErrorNote";
import { Transcript } from "./Messages";
import { ContextMeter } from "./ContextMeter";
import { ModelPicker, shortLabel, useModelChoice } from "./ModelPicker";
import { useShell } from "./shell/ShellContext";
import { SidePanel, cx, toast } from "./ui";
import { ChatResize } from "./ChatResize";

/* ---------------------------------------------------------------------------------------------------------------
 * One website's chats beside the Websites page (opened from a card, the DORA bar with one website picked, or a
 * thread on DORA's hand-over card). There is one kind of site conversation: these are the same chats as in the
 * sidebar (site › project) and the full workspace, which "Open full workspace" opens. Nothing here forks a session.
 *  - Which chat opens: the one waiting for the person's OK, else the running one, else today's latest, else a new one.
 *  - A message from the DORA bar always starts a new chat; the composer here continues the open one.
 *  - New chats go to the site's default project, like a new chat in the workspace.
 * ------------------------------------------------------------------------------------------------------------ */

const busy = (j: JobSummary) => j.status === "running" || j.status === "queued";
const startOfToday = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };

/** The chat a card click opens: needs the person, else working, else today's latest, else none (a new one). */
export function chatToOpen(chats: JobSummary[]): string {
  const sorted = [...chats].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return (sorted.find((j) => j.status === "waiting_approval") ?? sorted.find(busy) ?? sorted.find((j) => Date.parse(j.updatedAt) >= startOfToday()))?.id ?? "";
}

export function SitePanel() {
  const shell = useShell();
  const req = shell.sitePanel;
  const site = req ? shell.allSites.find((s) => s.id === req.siteId) : undefined;
  const chats = useMemo(() => shell.jobs.filter((j) => req && j.siteId === req.siteId && !isRun(j) && !isCentral(j))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), [shell.jobs, req?.siteId]); // eslint-disable-line react-hooks/exhaustive-deps
  const [jobId, setJobId] = useState("");
  const [events, setEvents] = useState<JobEvent[]>([]);
  const [mode, setModeState] = useState<ApprovalMode>(() => (localStorage.getItem("lc_mode") as ApprovalMode) || "auto");
  const [selection, choose] = useModelChoice();
  const [answering, setAnswering] = useState(false);
  const [problem, setProblem] = useState("");
  const handled = useRef(0);
  const jobRef = useRef(jobId);
  jobRef.current = jobId;
  const live = useChecks(site ? [site] : []);
  const check = site ? live.get(site.id) : undefined;
  const down = !!check && (!!check.error || check.status?.ok === false);

  const send = async (text: string, fileIds: string[] = [], id = jobRef.current) => {
    if (!req) return;
    setProblem("");
    const model = selection || undefined;
    try {
      if (id) {
        const q = await api.queueMessage(id, { prompt: text, fileIds, approvalMode: mode, model });
        if (q.queued) toast("Queued: DORA picks it up when it finishes this request");
      } else {
        const j = await api.createJob(req.siteId, { prompt: text, fileIds, approvalMode: mode, model });
        setJobId(j.id); jobRef.current = j.id;
      }
      shell.refreshJobs();
    } catch (e) { setProblem(humanizeError((e as Error).message).title); throw e; }
  };

  // Each open: pick the chat (asked for, or by the rule above), then send what the DORA bar carried as a new chat.
  useEffect(() => {
    if (!req || handled.current === req.n) return;
    handled.current = req.n;
    const id = req.prompt || req.fresh ? "" : req.jobId ?? chatToOpen(chats);
    setJobId(id); jobRef.current = id;
    setProblem("");
    if (req.prompt) void send(req.prompt, [], "").catch(() => {});
  }, [req]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setEvents([]);
    if (!jobId) return;
    return followJob(jobId, (e) => {
      setEvents((cur) => [...cur, e]);
      if (e.type === "status") shell.refreshJobs();
    }, () => {});
  }, [jobId]); // eslint-disable-line react-hooks/exhaustive-deps

  const timeline = useMemo(() => buildTimeline(events), [events]);
  const status = jobId ? lastStatus(events) : "idle";
  const working = status === "queued" || status === "running";
  const job = chats.find((j) => j.id === jobId);
  const pick = selection ?? job?.model ?? "";
  const model = pick ? shortLabel(pick) : shell.health?.model ?? "model";
  const changes = job?.changes?.filter((c) => c.status !== "discarded").length ?? 0;

  const setMode = async (m: ApprovalMode) => {
    setModeState(m);
    try { localStorage.setItem("lc_mode", m); } catch { /* private mode */ }
    if (jobId) await api.setApprovalMode(jobId, m).catch(() => {});
  };
  const answer = async (approvalId: string, approved: boolean, reason?: string) => {
    setAnswering(true); setProblem("");
    try { await api.approve(jobId, approvalId, approved, reason); } catch (e) { setProblem(humanizeError((e as Error).message).title); } finally { setAnswering(false); }
  };
  const copy = async (t: string) => { try { await navigator.clipboard.writeText(t); return true; } catch { return false; } };
  const workspace = (tab?: string) => {
    if (!req) return;
    shell.closeSitePanel();
    navigate(`/?site=${encodeURIComponent(req.siteId)}${jobId ? `&job=${encodeURIComponent(jobId)}` : ""}${tab ? `&tab=${tab}&layout=split` : ""}`);
  };

  if (!req) return null;
  if (!site) return null;
  const welcome = <SiteWelcome site={site} chats={chats} onOpen={(id) => setJobId(id)} onPick={(t) => void send(t, [], "").catch(() => {})} />;
  const project = job ? shell.projects.find((p) => p.id === job.projectId) : undefined;

  return (
    <SidePanel modal={false} open onClose={shell.closeSitePanel} edge={<ChatResize />} className="central-panel site-panel" initialFocus={typeAtOnce() ? ".site-panel .side-foot textarea" : undefined}
      title={<span className="sp-title"><SitePic site={site} /><span className="sp-name">{site.name}</span></span>}
      description={<span className="sp-desc"><span className="mono">{host(site.url)}</span>{project && !project.isDefault ? <> · {project.name}</> : null}
        {down && <span className="sp-down"><span className="net-dot" aria-hidden="true" />Can’t reach</span>}</span>}
      actions={<>
        <ChatMenu chats={chats} current={jobId} titleOf={shell.titleOf} onPick={(id) => setJobId(id)} onNew={() => { setJobId(""); jobRef.current = ""; }} />
        {changes > 0 && <button type="button" className="btn sm sp-changes" onClick={() => workspace("changes")} aria-label={`Changes: ${changes}, open them in the workspace`}>Changes <span className="count num">{changes}</span></button>}
        <button type="button" className="btn sm sp-new" aria-label="New thread" onClick={() => { setJobId(""); jobRef.current = ""; }} disabled={!jobId}><Lu.Plus size={14} /><span className="sp-new-label">New thread</span></button>
        <button type="button" className="btn sm sp-open" onClick={() => workspace()} aria-label="Open full workspace"><span>Open full workspace</span><Lu.ArrowUpRight size={14} /></button>
      </>}
      footer={
        <div className="cd-composer">
          {problem && <p className="cd-problem" role="alert">{problem}</p>}
          {down && !problem && <p className="sp-warn" role="status">{site.name} does not answer right now. DORA can look into it, but changes cannot be saved until it is back.</p>}
          <Composer disabled={false} placeholder={`Tell DORA what to change on ${site.name}…`}
            model={model} context={{}} onClearContext={() => {}}
            onSend={(text, ids) => send(text, ids)}
            onStop={working && jobId ? () => { void api.stop(jobId).catch(() => {}); } : undefined}
            dictate={{ siteId: site.id }}
            footer={<>
              <ApprovalMenu mode={mode} onChange={(m) => void setMode(m)} />
              <div className="composer-model">
                <ModelPicker value={pick} onChange={choose} fallback={shell.health?.model} />
                {jobId && <ContextMeter jobId={jobId} working={working} tick={job?.lastEventSeq ?? 0} />}
              </div>
            </>} />
        </div>
      }>
      {jobId ? (
        <Transcript key={jobId} chatId={jobId} items={timeline} model={model} busy={answering} working={working} status={status} welcome={welcome}
          onAnswer={(a, ok, r) => void answer(a, ok, r)} onCopy={copy} onAsk={(t) => void send(t).catch(() => {})}
          onResend={(text, ids) => send(text, ids)} />
      ) : <div className="transcript empty">{welcome}</div>}
    </SidePanel>
  );
}

/** Open a panel with the cursor in its composer, except on phones (it would pop the keyboard over the panel). */
export const typeAtOnce = () => typeof matchMedia === "function" && matchMedia("(min-width: 900px) and (pointer: fine)").matches;

const host = (u: string) => u.replace(/^https?:\/\//, "").replace(/\/$/, "");

function SitePic({ site }: { site: Site }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => { let alive = true; void siteThumbUrl(site.id).then((u) => { if (alive) setSrc(u); }); return () => { alive = false; }; }, [site.id]);
  return src ? <img className="sp-pic" src={src} alt="" /> : <span className="site-glyph sm sp-pic" aria-hidden="true">{site.name.slice(0, 1).toUpperCase()}</span>;
}

/** A new chat on this website: what it is for, today's earlier chats, and a few questions to start with. */
function SiteWelcome({ site, chats, onOpen, onPick }: { site: Site; chats: JobSummary[]; onOpen: (id: string) => void; onPick: (t: string) => void }) {
  const shell = useShell();
  const wp = site.kind !== "web";
  const ideas = [`How is ${site.name} doing?`, "What changed this week?", wp ? "Are any plugins out of date?" : "Check the page speed"];
  return (
    <div className="cd-welcome">
      <p className="cd-hello">A new chat on <b>{site.name}</b>. Ask about the site, or tell DORA what to change: changes are drafts you review here, and nothing goes live until you deploy.</p>
      {chats.length > 0 && (
        <div className="sp-recent">
          <p className="cd-now">Earlier chats</p>
          <ul>
            {chats.slice(0, 4).map((j) => (
              <li key={j.id}><button type="button" className="sp-recent-row" onClick={() => onOpen(j.id)}>
                <span className={cx("sb-state", j.status)} aria-hidden="true" /><span className="grow">{shell.titleOf(j)}</span><small className="num">{ago(j.updatedAt)}</small>
              </button></li>
            ))}
          </ul>
        </div>
      )}
      <div className="cd-suggest" role="list" aria-label="Suggested questions">
        {ideas.map((s) => <button key={s} type="button" role="listitem" className="btn sm cd-chip" onClick={() => onPick(s)}>{s}</button>)}
      </div>
    </div>
  );
}

/** The site's chats ("Title · N chats ▾") with "+ New thread". */
function ChatMenu({ chats, current, titleOf, onPick, onNew }: {
  chats: JobSummary[]; current: string; titleOf: (j: JobSummary) => string; onPick: (id: string) => void; onNew: () => void;
}) {
  const cur = chats.find((j) => j.id === current);
  return (
    <Menu>
      <MenuTrigger className="btn sm cd-convs sp-chats" aria-label="Chats on this website">
        <span className="sp-chats-title">{cur ? titleOf(cur) : "New chat"}</span><span className="num sp-chats-n">{chats.length} chat{chats.length === 1 ? "" : "s"}</span><Lu.ChevronsUpDown size={14} />
      </MenuTrigger>
      <MenuContent side="bottom" align="end" sideOffset={6} className="cd-conv-menu">
        <MenuItem onSelect={onNew}><Lu.Plus size={15} /><span className="grow"><b>New thread</b></span></MenuItem>
        {chats.length > 0 && <MenuSeparator />}
        {chats.slice(0, 15).map((j) => (
          <MenuItem key={j.id} onSelect={() => onPick(j.id)} className={cx(j.id === current && "is-current")}>
            <span className={cx("sb-state", j.status)} aria-hidden="true" />
            <span className="grow"><b>{titleOf(j)}</b><small className="num">{j.status === "waiting_approval" ? "Needs your OK" : busy(j) ? "Working" : ago(j.updatedAt)}</small></span>
            {j.id === current && <Icon.Check size={14} aria-label="Open now" />}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}
