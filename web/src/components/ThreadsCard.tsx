import { createContext, useContext } from "react";
import { Lu } from "../icons";
import type { JobSummary } from "../types";
import { cx } from "./ui";

/**
 * The central agent's hand-over (start_site_threads): one row per website, each a session of its own. Status comes live
 * from the shell's list of chats (polled every 5 s) when the card is inside the DORA drawer; anywhere else it shows
 * what the tool reported when it ran.
 */
export interface ThreadLinks { jobs: JobSummary[]; open: (jobId: string, siteId?: string) => void; siteName: (siteId: string) => string }
export const ThreadLinksContext = createContext<ThreadLinks | null>(null);

export interface HandedThread {
  website: string; site_id?: string; thread_id?: string; title?: string;
  state: "started" | "queued" | "skipped"; reason?: string; waiting_for?: { thread_id: string; title: string };
}

type Tone = "info" | "warning" | "success" | "danger" | "muted";
/** A thread's state in a word or three, with its colour. */
export function threadState(j: JobSummary | undefined, t: HandedThread, jobs: JobSummary[]): { label: string; tone: Tone } {
  if (t.state === "skipped") return { label: "Skipped", tone: "muted" };
  if (!j) return t.state === "queued" ? { label: "Queued", tone: "info" } : { label: "Started", tone: "info" };
  if (j.status === "queued" && j.waitingFor) {
    const behind = jobs.find((x) => x.id === j.waitingFor);
    return { label: behind ? `Queued behind “${clip(behind.title ?? "another session", 28)}”` : "Queued", tone: "info" };
  }
  if (j.status === "queued") return { label: "Starting", tone: "info" };
  if (j.status === "waiting_approval") return { label: "Waiting for your OK", tone: "warning" };
  if (j.status === "running") {
    const items = j.plan?.items ?? [];
    const at = items.findIndex((x) => x.status === "in_progress");
    return { label: items.length && at >= 0 ? `Working · step ${at + 1} of ${items.length}` : "Working", tone: "info" };
  }
  if (j.status === "completed") return { label: "Done", tone: "success" };
  if (j.status === "failed") return { label: "Failed", tone: "danger" };
  return { label: j.status === "paused" ? "Paused" : "Stopped", tone: "muted" };
}
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

export function ThreadsCard({ threads, approvalMode }: { threads: HandedThread[]; approvalMode?: string }) {
  const links = useContext(ThreadLinksContext);
  const jobs = links?.jobs ?? [];
  const started = threads.filter((t) => t.state !== "skipped").length;
  const mode = approvalMode === "auto" ? "auto-approve" : approvalMode === "request" ? "ask once per request" : "ask before every change";
  return (
    <div className="threads-card" role="group" aria-label="Threads started on websites">
      <ul className="tc-list">
        {threads.map((t, i) => {
          const j = t.thread_id ? jobs.find((x) => x.id === t.thread_id) : undefined;
          const st = threadState(j, t, jobs);
          const name = (t.site_id && links?.siteName(t.site_id)) || t.website;
          const title = j?.title || t.title;
          const body = (
            <>
              <span className="tc-glyph" aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>
              <span className="tc-text">
                <b className="tc-site">{name}</b>
                <small className="tc-title">{t.state === "skipped" ? t.reason ?? "Not started" : title}</small>
              </span>
              <span className={cx("tc-state", st.tone)}><span className="tc-dot" aria-hidden="true" />{st.label}</span>
              {t.thread_id && links && <Lu.ChevronRight size={15} className="tc-go" aria-hidden="true" />}
            </>
          );
          return (
            <li key={t.thread_id ?? `${t.website}-${i}`} className={cx("tc-row", t.state === "skipped" && "skipped")}>
              {t.thread_id && links
                ? <button type="button" className="tc-open" onClick={() => links.open(t.thread_id!, t.site_id)} aria-label={`Open the thread on ${name}: ${st.label}`}>{body}</button>
                : <div className="tc-open static">{body}</div>}
            </li>
          );
        })}
      </ul>
      <p className="tc-foot num">{started} thread{started === 1 ? "" : "s"} started · approval: {mode}. Each website’s changes are reviewed in its own thread.</p>
    </div>
  );
}
