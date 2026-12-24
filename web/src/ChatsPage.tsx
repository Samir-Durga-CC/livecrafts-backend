import { useMemo, useState } from "react";
import { Icon } from "./icons";
import { useShell } from "./components/shell/ShellContext";
import { AppShell } from "./components/shell/AppShell";
import { Badge, EmptyState, PageHeader, Segmented, Skeleton, Tip, cx } from "./components/ui";
import { isCentral, isRun, type JobSummary } from "./types";
import { ago, groupJobs } from "./util";

type Show = "all" | "active" | "attention";
const STATE: Record<string, { label: string; tone: "info" | "warning" | "danger" | "default" } | undefined> = {
  running: { label: "Working", tone: "info" }, queued: { label: "Starting", tone: "info" }, waiting_approval: { label: "Needs you", tone: "warning" },
  paused: { label: "Paused", tone: "warning" }, failed: { label: "Failed", tone: "danger" }, interrupted: { label: "Interrupted", tone: "danger" },
};

/** Every chat in the workspace: find one by words, site or state, and open, pin or delete it. */
export default function ChatsPage() {
  const shell = useShell();
  const [q, setQ] = useState("");
  const [site, setSite] = useState("");
  const [show, setShow] = useState<Show>("all");
  const name = (id: string) => shell.allSites.find((s) => s.id === id)?.name ?? (id ? "Removed site" : "New website");
  const chats = useMemo(() => shell.jobs.filter((j) => !isRun(j) && !isCentral(j)), [shell.jobs]); // runs are on Automation
  const list = useMemo(() => chats.filter((j) => {
    if (site && (site === "_none" ? j.siteId : j.siteId !== site)) return false;
    if (show === "active" && !(j.status === "running" || j.status === "queued" || j.status === "waiting_approval")) return false;
    if (show === "attention" && !(j.status === "waiting_approval" || j.status === "failed" || j.status === "interrupted" || j.status === "paused")) return false;
    return !q || `${shell.titleOf(j)} ${j.prompt}`.toLowerCase().includes(q.toLowerCase());
  }), [chats, q, site, show, shell.titles]); // eslint-disable-line react-hooks/exhaustive-deps
  const groups = groupJobs(list, shell.pinned);
  const hasNoSite = chats.some((j) => !j.siteId);

  return (
    <AppShell active="chats">
      <div className="page route-enter chats">
        <PageHeader title="Chats" description={shell.loaded ? <span className="num">{chats.length} chat{chats.length === 1 ? "" : "s"} across {shell.allSites.length} website{shell.allSites.length === 1 ? "" : "s"}</span> : "Loading"}
          actions={<button type="button" className="btn primary" onClick={() => shell.openChat({})}><Icon.Plus size={15} />New session</button>} />
        <div className="chats-bar">
          <input className="input chats-search" type="search" placeholder="Search chats" aria-label="Search chats" value={q} onChange={(e) => setQ(e.target.value)} />
          <select className="select-native" aria-label="Website" value={site} onChange={(e) => setSite(e.target.value)}>
            <option value="">All websites</option>
            {shell.allSites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            {hasNoSite && <option value="_none">New websites</option>}
          </select>
          <Segmented aria-label="Show" size="sm" value={show} onValueChange={(v) => setShow(v as Show)}
            items={[{ value: "all", label: "All" }, { value: "active", label: "Working" }, { value: "attention", label: "Needs a look" }]} />
        </div>
        {!shell.loaded ? (
          <div className="chat-list">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="chat-skel" />)}</div>
        ) : !list.length ? (
          <EmptyState compact icon={<Icon.Chat size={22} />} title={chats.length ? "No chat matches" : "No chats yet"}
            description={chats.length ? "Try other words, or show every website." : "Start a session: ask for a change on a site, or describe a new one."}
            action={chats.length ? <button type="button" className="btn" onClick={() => { setQ(""); setSite(""); setShow("all"); }}>Clear the filters</button> : undefined} />
        ) : groups.map((g) => (
          <section key={g.label} className="chat-group" aria-label={g.label}>
            <h2 className="dash-h2">{g.label}</h2>
            <ul className="chat-list">{g.jobs.map((j) => <ChatRow key={j.id} j={j} site={name(j.siteId)} />)}</ul>
          </section>
        ))}
      </div>
    </AppShell>
  );
}

function ChatRow({ j, site }: { j: JobSummary; site: string }) {
  const shell = useShell();
  const st = STATE[j.status];
  const pin = shell.pinned.includes(j.id);
  return (
    <li className="chat-row">
      <a className="chat-main" href={`/?${j.siteId ? `site=${encodeURIComponent(j.siteId)}&` : ""}job=${encodeURIComponent(j.id)}`}>
        <span className={cx("sb-state", j.status)} aria-hidden="true" />
        <span className="chat-two"><b>{shell.titleOf(j)}</b><small>{site}{j.model ? <> · <span className="mono">{j.model}</span></> : null}</small></span>
        {st && <Badge tone={st.tone}>{st.label}</Badge>}
        <span className="chat-when num" title={new Date(j.updatedAt).toLocaleString()}>{ago(j.updatedAt)}</span>
      </a>
      <Tip content={pin ? "Unpin" : "Pin"}><button type="button" className={cx("icon-btn chat-pin", pin && "on")} aria-pressed={pin} aria-label={pin ? `Unpin ${shell.titleOf(j)}` : `Pin ${shell.titleOf(j)}`} onClick={() => shell.togglePin(j.id)}><Icon.Pin size={14} /></button></Tip>
      <Tip content="Delete chat"><button type="button" className="icon-btn chat-del" aria-label={`Delete ${shell.titleOf(j)}`} onClick={() => void shell.deleteChat(j.id)}><Icon.Trash size={14} /></button></Tip>
    </li>
  );
}
