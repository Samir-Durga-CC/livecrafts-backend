import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Menu, MenuContent, MenuItem, MenuItemIndicator, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { api, buildTimeline, followJob, lastStatus } from "../api";
import { Icon, Lu } from "../icons";
import { isCentral, isRun, type ApprovalMode, type JobEvent, type JobSummary } from "../types";
import { ago } from "../util";
import { ApprovalMenu } from "../workspace/ApprovalMenu";
import { Composer } from "./Composer";
import { humanizeError } from "./ErrorNote";
import { Transcript } from "./Messages";
import { ContextMeter } from "./ContextMeter";
import { ModelPicker, shortLabel, useModelChoice } from "./ModelPicker";
import { Mark } from "./shell/DoraMark";
import { typeAtOnce } from "./SitePanel";
import { useShell } from "./shell/ShellContext";
import { ThreadLinksContext, type ThreadLinks } from "./ThreadsCard";
import { SidePanel, cx, toast } from "./ui";
import { ChatResize } from "./ChatResize";
import { Dictation, type DictateState } from "../widget/dictation";

/* ---------------------------------------------------------------------------------------------------------------
 * DORA, the central agent: one conversation over every website (backend: src/centralAgent.ts).
 *  - It answers about any website, its threads, Automation and tickets, and hands work to websites: each website gets
 *    a thread of its own (a normal chat on that site), shown as a live card in this conversation.
 *  - The drawer sits beside the page (non-modal): the Websites grid stays usable while it is open.
 *  - Central conversations are not in Chat history; this drawer lists them (today's first).
 * ------------------------------------------------------------------------------------------------------------ */

const RECENT_MS = 12 * 3600_000;
const SUGGESTIONS = [
  "What needs me today?",
  "Which website needs me most?",
  "How did Automation do this week?",
  "Any open support tickets or Jira issues?",
];

export function CentralDrawer() {
  const shell = useShell();
  const req = shell.central;
  const conversations = useMemo(() => shell.jobs.filter(isCentral).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), [shell.jobs]);
  const [jobId, setJobId] = useState("");
  const [events, setEvents] = useState<JobEvent[]>([]);
  const [selection, choose] = useModelChoice();
  const [mode, setModeState] = useState<ApprovalMode>(() => (localStorage.getItem("lc_mode") as ApprovalMode) || "auto");
  const [answering, setAnswering] = useState(false);
  const [problem, setProblem] = useState("");
  const handled = useRef(0);
  const jobRef = useRef(jobId);
  jobRef.current = jobId;

  const send = async (text: string, fileIds: string[] = [], id = jobRef.current) => {
    setProblem("");
    const model = selection || undefined; // the person's model: the threads it starts run on it
    try {
      if (id) {
        // queue = continue at once when idle, else run after the current request (never two runs at once)
        const q = await api.queueMessage(id, { prompt: text, fileIds, approvalMode: mode, model });
        if (q.queued) toast("Queued: DORA answers when it finishes this one");
      } else {
        const j = await api.createJob("", { prompt: text, fileIds, scope: "workspace", approvalMode: mode, model });
        setJobId(j.id);
      }
      shell.refreshJobs();
    } catch (e) { setProblem(humanizeError((e as Error).message).title); throw e; }
  };

  // Each open: pick the conversation (asked for, or today's latest), then send what the agent bar carried.
  useEffect(() => {
    if (!req || handled.current === req.n) return;
    handled.current = req.n;
    const latest = conversations[0];
    const recent = latest && Date.now() - Date.parse(latest.updatedAt) < RECENT_MS ? latest.id : "";
    const id = req.fresh ? "" : req.jobId ?? (jobRef.current || recent);
    setJobId(id); jobRef.current = id;
    if (req.prompt) void send(req.prompt, [], id).catch(() => {});
  }, [req]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setEvents([]);
    if (!jobId) return;
    return followJob(jobId, (e) => {
      setEvents((cur) => [...cur, e]);
      // a hand-over made sessions on websites: show them (and their status) without waiting for the 5 s poll
      if (e.type === "status" || (e.type === "tool_end" && (e.data.tool === "start_site_threads" || e.data.tool === "message_thread"))) shell.refreshJobs();
    }, () => {});
  }, [jobId]); // eslint-disable-line react-hooks/exhaustive-deps

  const timeline = useMemo(() => buildTimeline(events), [events]);
  const status = jobId ? lastStatus(events) : "idle";
  const working = status === "queued" || status === "running";
  const waiting = status === "waiting_approval";
  const job = conversations.find((j) => j.id === jobId);
  const pick = selection ?? job?.model ?? "";
  const model = pick ? shortLabel(pick) : shell.health?.model ?? "model";

  const links = useMemo<ThreadLinks>(() => ({
    jobs: shell.jobs,
    siteName: (id) => shell.allSites.find((s) => s.id === id)?.name ?? "",
    open: (id, siteId) => { if (siteId) shell.openSitePanel({ siteId, jobId: id }); else { shell.closeCentral(); shell.openChat({ jobId: id }); } },
  }), [shell.jobs, shell.allSites]); // eslint-disable-line react-hooks/exhaustive-deps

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

  if (!req) return null;
  const threadsToday = shell.jobs.filter((j) => j.parentJobId && !isRun(j) && Date.now() - Date.parse(j.createdAt) < RECENT_MS);
  const welcome = <CentralWelcome onPick={(t) => void send(t).catch(() => {})} />;

  return (
    <SidePanel modal={false} open onClose={shell.closeCentral} edge={<ChatResize />} className="central-panel" initialFocus={typeAtOnce() ? ".central-panel .side-foot textarea" : undefined}
      title={<span className="cd-title"><Mark size={30} className="cd-mark" />DORA
        <span className={cx("cd-live", working ? "working" : waiting ? "waiting" : "idle")}><span className="cd-dot" aria-hidden="true" />{working ? "Working" : waiting ? "Needs your OK" : "Watching"}</span></span>}
      description={<span className="num">All websites · {shell.allSites.length} website{shell.allSites.length === 1 ? "" : "s"}{threadsToday.length ? ` · ${threadsToday.length} thread${threadsToday.length === 1 ? "" : "s"} handed out today` : ""}</span>}
      actions={<ConversationMenu conversations={conversations} current={jobId} titleOf={shell.titleOf}
        onPick={(id) => setJobId(id)} onNew={() => { setJobId(""); jobRef.current = ""; }} />}
      footer={
        <div className="cd-composer">
          {problem && <p className="cd-problem" role="alert">{problem}</p>}
          <Composer disabled={false} placeholder={jobId ? "Ask DORA, or give an instruction for any website…" : "Ask about any website, or tell DORA what to change and where…"}
            model={model} context={{}} onClearContext={() => {}}
            onSend={(text, ids) => send(text, ids)}
            onStop={working && jobId ? () => { void api.stop(jobId).catch(() => {}); } : undefined}
            dictate={{}}
            footer={<>
              <ApprovalMenu mode={mode} onChange={(m) => void setMode(m)} />
              <div className="composer-model">
                <ModelPicker value={pick} onChange={choose} fallback={shell.health?.model} />
                {jobId && <ContextMeter jobId={jobId} working={working} tick={job?.lastEventSeq ?? 0} />}
              </div>
            </>} />
        </div>
      }>
      <ThreadLinksContext.Provider value={links}>
        {jobId ? (
          <Transcript key={jobId} chatId={jobId} items={timeline} model={model} busy={answering} working={working} status={status} welcome={welcome}
            onAnswer={(a, ok, r) => void answer(a, ok, r)} onCopy={copy} onAsk={(t) => void send(t).catch(() => {})}
            onResend={(text, ids) => send(text, ids)} />
        ) : <div className="transcript empty">{welcome}</div>}
      </ThreadLinksContext.Provider>
    </SidePanel>
  );
}

/** The first screen: what DORA sees right now, from data already loaded, and questions to start with. */
function CentralWelcome({ onPick }: { onPick: (text: string) => void }) {
  const shell = useShell();
  const chats = shell.jobs.filter((j) => j.siteId && !isRun(j) && !isCentral(j));
  const working = chats.filter((j) => j.status === "running" || j.status === "queued").length;
  const asking = chats.filter((j) => j.status === "waiting_approval").length;
  const escalated = shell.autopilot?.escalations.length ?? 0;
  const parts = [
    `${shell.allSites.length} website${shell.allSites.length === 1 ? "" : "s"}`,
    working ? `${working} thread${working === 1 ? "" : "s"} working` : "no thread working",
    asking ? `${asking} waiting for your OK` : "",
    escalated ? `${escalated} stuck in Automation` : "",
  ].filter(Boolean);
  return (
    <div className="cd-welcome">
      <p className="cd-hello">I look after all your websites at once. Ask me how any of them is doing, what Automation did, or what is open in Support and Jira. Tell me what to change and where: I start a thread on each website, and you review each one there.</p>
      <p className="cd-now num">Right now: {parts.join(" · ")}.</p>
      <div className="cd-suggest" role="list" aria-label="Suggested questions">
        {SUGGESTIONS.map((s) => <button key={s} type="button" role="listitem" className="btn sm cd-chip" onClick={() => onPick(s)}>{s}</button>)}
      </div>
    </div>
  );
}

function ConversationMenu({ conversations, current, titleOf, onPick, onNew }: {
  conversations: JobSummary[]; current: string; titleOf: (j: JobSummary) => string; onPick: (id: string) => void; onNew: () => void;
}) {
  const today = conversations.filter((j) => Date.now() - Date.parse(j.updatedAt) < RECENT_MS);
  return (
    <Menu>
      <MenuTrigger className="btn sm cd-convs" aria-label="Conversations with DORA">
        <span className="num">{today.length ? `Today · ${today.length}` : "Conversations"}</span><Lu.ChevronsUpDown size={14} />
      </MenuTrigger>
      <MenuContent side="bottom" align="end" sideOffset={6} className="cd-conv-menu">
        <MenuItem onSelect={onNew}><Lu.Plus size={15} /><span className="grow"><b>New conversation</b></span></MenuItem>
        {conversations.length > 0 && <MenuSeparator />}
        {conversations.slice(0, 12).map((j) => (
          <MenuItem key={j.id} onSelect={() => onPick(j.id)} className={cx(j.id === current && "is-current")}>
            <span className={cx("sb-state", j.status)} aria-hidden="true" />
            <span className="grow"><b>{titleOf(j)}</b><small className="num">{ago(j.updatedAt)}</small></span>
            {j.id === current && <Icon.Check size={14} aria-label="Open now" />}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}

/**
 * The docked bar at the bottom of Websites: one line to DORA, with a website picker.
 *  - All websites (staff): central DORA, in its drawer.
 *  - One website: a new chat on that website, in its side panel; the page stays on Websites.
 * Clients only see their own websites (no "All websites").
 */
let barPick = ""; // the bar is unmounted while a panel is open: keep the website picked there until the page reloads

export function AgentBar() {
  const shell = useShell();
  const staff = !shell.client;
  const sites = shell.allSites;
  const [picked, setPickedState] = useState(barPick);
  const setPicked = (v: string) => { barPick = v; setPickedState(v); };
  const site = sites.find((s) => s.id === picked) ?? (staff ? undefined : sites[0]);
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);
  // the microphone, as in every composer: speech is written into the box as it is heard; nothing is sent until you do
  const [mic, setMic] = useState<DictateState>("off");
  const dict = useRef<Dictation | null>(null);
  useEffect(() => () => dict.current?.stop(), []);
  const listening = mic !== "off";
  const toggleMic = async () => {
    if (dict.current?.active) { dict.current.stop(); return; }
    const before = text;
    let done = "";
    const join = (...p: string[]) => p.map((x) => x.trim()).filter(Boolean).join(" ");
    const d = new Dictation({
      onState: (s) => { if (dict.current === d) setMic(s); },
      onPartial: (t) => { if (dict.current === d) setText(join(before, done, t)); },
      onFinal: (t) => { if (dict.current !== d) return; done = join(done, t); setText(join(before, done)); },
      onError: (m) => { if (dict.current === d) { d.stop(); toast.error(m); } },
    });
    dict.current = d;
    if (await d.start(site ? { siteId: site.id } : {})) { if (dict.current !== d) d.stop(); else input.current?.focus(); }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (dict.current?.active) { dict.current.stop(); dict.current = null; }
    const t = text.trim();
    if (site) shell.openSitePanel(t ? { siteId: site.id, prompt: t } : { siteId: site.id });
    else shell.openCentral(t ? { prompt: t } : {});
    setText("");
  };
  const label = site ? `Tell DORA what to change on ${site.name}` : "Ask DORA anything, or give an instruction for any website";
  return (
    <form className="dora-bar" onSubmit={submit} aria-label="Ask DORA">
      <Mark size={30} className="ab-mark" />
      <input ref={input} className="ab-input" value={text} onChange={(e) => { dict.current = null; setText(e.target.value); }} aria-label={label} placeholder={listening ? "Listening…" : label} />
      <Menu>
        <MenuTrigger className="ab-scope" aria-label={`Send to: ${site ? site.name : "all websites"}`}>
          <span className="ab-scope-name">{site ? site.name : "All websites"}</span><Lu.ChevronDown size={14} />
        </MenuTrigger>
        <MenuContent side="top" align="end" sideOffset={8} className="ab-scope-menu" finalFocus=".dora-bar .ab-input">
          <MenuRadioGroup value={site?.id ?? ""} onValueChange={(v) => setPicked(String(v))} name="dora-scope">
            {staff && <MenuRadioItem value="" closeOnSelect><span className="grow"><b>All websites</b><small>DORA answers across every website and hands work out</small></span><MenuItemIndicator><Icon.Check size={14} /></MenuItemIndicator></MenuRadioItem>}
            {staff && sites.length > 0 && <MenuSeparator />}
            {sites.map((s) => (
              <MenuRadioItem key={s.id} value={s.id} closeOnSelect><span className="grow"><b>{s.name}</b><small className="mono">{s.url.replace(/^https?:\/\//, "").replace(/\/$/, "")}</small></span><MenuItemIndicator><Icon.Check size={14} /></MenuItemIndicator></MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuContent>
      </Menu>
      <button type="button" className={cx("ab-mic", listening && "on")} aria-pressed={listening} onClick={() => void toggleMic()}
        aria-label={mic === "starting" ? "Starting the microphone" : listening ? "Stop dictating" : "Dictate"} title={listening ? "Stop dictating" : "Dictate"}>
        {mic === "starting" ? <span className="spin" aria-hidden="true" /> : <Icon.Mic size={18} />}
      </button>
      <button type="submit" className="ab-send" aria-label={text.trim() ? "Send to DORA" : site ? `Open ${site.name}` : "Open DORA"}>{text.trim() ? <Icon.ArrowUp size={16} /> : <Lu.ChevronRight size={16} />}</button>
    </form>
  );
}
