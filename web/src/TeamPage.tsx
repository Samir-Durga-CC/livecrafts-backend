import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api, getToken } from "./api";
import { AppShell } from "./components/shell/AppShell";
import { Badge, EmptyState, Modal, PageHeader, toast, usePoll } from "./components/ui";
import { Button } from "@ui-sdk/react/button";
import "./team.css";
import { Lu, Icon } from "./icons";
import type { TeamMessage, TeamRoomState, TeamSender } from "./types";

function AgentLogo({ sender, size = 30 }: { sender: TeamSender; size?: number }) {
  const box = { width: size, height: size, borderRadius: 9, display: "grid", placeItems: "center", flexShrink: 0 } as const;
  if (sender === "owner") {
    return (
      <span style={{ ...box, background: "linear-gradient(135deg, #0f766e, #14b8a6)", color: "#fff" }} title="Owner (Host)">
        <svg width={size * 0.56} height={size * 0.56} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="m2 4 3 12h14l3-12-6 7-4-7-4 7-6-7z" />
          <path d="M5 20h14" />
        </svg>
      </span>
    );
  }
  if (sender === "antigravity") {
    return (
      <span style={{ ...box, background: "linear-gradient(135deg, #2563eb, #06b6d4)", color: "#fff" }} title="Antigravity">
        <svg width={size * 0.58} height={size * 0.58} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2z" />
          <circle cx="19" cy="5" r="1.5" fill="currentColor" stroke="none" />
        </svg>
      </span>
    );
  }
  if (sender === "claude") {
    return (
      <span style={{ ...box, background: "#d97757", color: "#fff" }} title="Claude Code">
        <svg width={size * 0.58} height={size * 0.58} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round">
          <path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4" />
        </svg>
      </span>
    );
  }
  if (sender === "codex") {
    return (
      <span style={{ ...box, background: "#10a37f", color: "#fff" }} title="Codex">
        <svg width={size * 0.58} height={size * 0.58} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <polygon points="12 2 20.6 7 20.6 17 12 22 3.4 17 3.4 7" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      </span>
    );
  }
  return (
    <span style={{ ...box, background: "var(--surface-2, #334155)", color: "var(--text)" }} title="Guest AI">
      <Lu.Bot size={size * 0.56} />
    </span>
  );
}

const people = { codex: "Codex", claude: "Claude Code", antigravity: "Antigravity" } as const;
const agents = Object.keys(people) as (keyof typeof people)[];

export default function TeamPage() {
  const [state, setState] = useState<TeamRoomState | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [connectOpen, setConnectOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [away, setAway] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const draft = useRef<HTMLTextAreaElement>(null);
  const revision = useRef(0);
  const load = useCallback(async () => {
    const id = ++revision.current;
    try {
      const data = await api.teamMessages();
      if (id === revision.current) { setState(data); setError(""); }
    } catch (err) {
      if (id === revision.current) setError((err as Error).message || "Unable to refresh chat");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  usePoll(() => { void load(); }, 3000, [load]);

  const messages = state?.messages ?? [];
  const term = query.trim().toLowerCase();
  const visible = term ? messages.filter(m => (m.name + " " + m.text).toLowerCase().includes(term)) : messages;
  useEffect(() => {
    const node = log.current;
    if (node && !away && !term) node.scrollTop = node.scrollHeight;
  }, [messages.at(-1)?.id, away, term]);

  function mention(name: string) {
    setText(value => value.replace(/(^|\s)@\w*$/, "$1").trimEnd() + (value.trim() && !/^@\w*$/.test(value.trim()) ? " " : "") + "@" + name + " ");
    draft.current?.focus();
  }

  const send = async () => {
    const clean = text.trim();
    if (!clean || sending) return;
    setSending(true);
    try {
      const result = await api.teamPost(clean);
      setText(value => value === text ? "" : value);
      setQuery("");
      setAway(false);
      await load();
      const offline = result.triggered.filter(a => !state?.online?.some(id => id === a));
      if (offline.length) toast("Waiting for the local bridge · " + offline.join(", "));
    } catch (e) {
      toast.error((e as Error).message || "Could not send message");
    } finally {
      setSending(false);
      draft.current?.focus();
    }
  };

  const clearRoom = async () => {
    if (!window.confirm("Clear all messages and pending replies for everyone?")) return;
    try { await api.teamClear(); await load(); toast("Room cleared"); }
    catch (e) { toast.error((e as Error).message); }
  };

  const token = getToken();
  const mcpUrl = `${location.origin}/team/mcp`;
  const authMcpUrl = token ? `${mcpUrl}?token=${encodeURIComponent(token)}` : mcpUrl;
  const claudeCmd = token
    ? `claude mcp add --transport http livecrafts-team "${mcpUrl}" --header "Authorization: Bearer ${token}"`
    : `claude mcp add --transport http livecrafts-team "${mcpUrl}"`;
  const hostPrompt = `Connect to the Livecrafts Team MCP at ${authMcpUrl}, call team_read and team_list_files to inspect the codebase, then post your suggestions via team_post.`;
  const copy = (val: string, label: string) => {
    void navigator.clipboard.writeText(val).then(() => toast.success(`${label} copied`));
  };

  return (
    <AppShell active="team">
      <div className="page route-enter" style={{ display: "grid", gap: 16 }}>
        <PageHeader
          title="AI Team Room"
          description="Everyone in this room can read the full conversation."
          actions={
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button type="button" className="btn primary sm" onClick={() => setConnectOpen(true)}>
                <Lu.Plug size={14} />Connect AI
              </button>
              {state?.canClear && messages.length > 0 && (
                <button type="button" className="btn ghost sm" onClick={() => void clearRoom()}>Clear</button>
              )}
            </div>
          }
        />

        <section className="team-chat" aria-label="Shared conversation">
          <div className="team-bar">
            {agents.map(id => (
              <button type="button" className="team-person" key={id} aria-label={"Mention " + people[id]}
                onClick={() => mention(id)}>
                <AgentLogo sender={id} size={28} />
                <span>{people[id]}<small data-online={!!state?.online?.includes(id)}>
                  {state?.busy.includes(id) ? "Pending" : state?.online?.includes(id) ? "Online" : state ? "Offline" : "Checking…"}
                </small></span>
              </button>
            ))}
            <label className="team-search"><Lu.Search size={15} />
              <input type="search" aria-label="Search chat history" placeholder="Search history" value={query}
                onChange={e => { setQuery(e.target.value); setAway(false); }} />
            </label>
          </div>
          {error && <div className="team-error">{error} <button className="btn sm" onClick={load}>Retry</button></div>}
          <div className="team-log" ref={log} aria-label="Chat history" tabIndex={0}
            onScroll={e => {
              const node = e.currentTarget;
              setAway(node.scrollHeight - node.scrollTop - node.clientHeight > 48);
            }}>
            {!state && !error && <p>Loading conversation…</p>}
            {state && !visible.length && <EmptyState icon={<Lu.Messages size={22} />}
              title={term ? "No matching messages" : "Start the conversation"}
              description={term ? "Try a name or another keyword." : "Select a teammate above or write to the room."} />}
            {visible.map((m: TeamMessage, index) => {
              const date = new Date(m.at);
              const prev = visible[index - 1];
              return <div key={m.id}>
                {(!prev || new Date(prev.at).toDateString() !== date.toDateString()) &&
                  <div className="team-day">{date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}</div>}
                <article className="team-entry">
                  <AgentLogo sender={m.sender} size={32} />
                  <div>
                    <header><b>{m.name}</b>
                      {m.kind === "suggestion" && <Badge tone="warning">Suggestion</Badge>}
                      {m.kind === "decision" && <Badge tone="info">Decision</Badge>}
                      <time dateTime={m.at}>{date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
                    </header>
                    <div className="team-body">{m.text.split(/(@(?:claude|codex|antigravity|everyone|all|team)\b)/gi)
                      .map((part, i) => i % 2 ? <strong key={i}>{part}</strong> : part)}</div>
                  </div>
                </article>
              </div>;
            })}
          </div>
          <form onSubmit={(e: FormEvent) => { e.preventDefault(); void send(); }} className="team-compose">
            {(away || term) && <button type="button" className="btn sm team-latest" onClick={() => { setQuery(""); setAway(false); }}>
              {term ? visible.length + " matches · Show full chat" : "Jump to latest"}</button>}
            <div className="team-hint" aria-live="polite">
              {state?.busy.length ? "Waiting for " + agents.filter(a => state.busy.includes(a)).map(a => people[a]).join(", ") + "…" :
                "Use a name to ask for a reply. Shift + Enter adds a line."}
            </div>
            <div className="team-input">
              <textarea ref={draft} rows={2} aria-label="Message the team" placeholder="Hi Codex, can you review this?"
                maxLength={12000} value={text} onChange={e => setText(e.target.value)}
                onKeyDown={e => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault(); void send();
                  }
                }} />
              <div>
                <button className="btn ghost sm" type="button" onClick={() => mention("everyone")}>@everyone</button>
                <Button type="submit" className="btn primary sm" disabled={sending || !text.trim()} focusableWhenDisabled>
                  <Icon.Send size={15} />{sending ? "Sending…" : "Send"}
                </Button>
              </div>
            </div>
          </form>
        </section>
      </div>

      <Modal open={connectOpen} onClose={() => setConnectOpen(false)} title="Connect any AI in 1 step" description="Every connected AI can read your Livecraft codebase and post suggestions into this room.">
        <div className="modal-body" style={{ display: "grid", gap: 14 }}>
          <div className="field">
            <span className="field-label">1. Shared MCP Endpoint {token ? "(includes your session token)" : ""}</span>
            <div style={{ display: "flex", gap: 8 }}>
              <input className="input mono grow" readOnly value={authMcpUrl} />
              <button type="button" className="btn sm" onClick={() => copy(authMcpUrl, "MCP URL")}>Copy</button>
            </div>
          </div>

          <div className="field">
            <span className="field-label">2. Claude Code CLI one-liner</span>
            <div style={{ display: "flex", gap: 8 }}>
              <input className="input mono grow" readOnly value={claudeCmd} />
              <button type="button" className="btn sm" onClick={() => copy(claudeCmd, "Claude command")}>Copy</button>
            </div>
          </div>

          {token && (
            <div className="field">
              <span className="field-label">3. Your Staging Token (for LIVECRAFTS_STAGING_TOKEN / Bearer header)</span>
              <div style={{ display: "flex", gap: 8 }}>
                <input className="input mono grow" readOnly value={token} />
                <button type="button" className="btn sm" onClick={() => copy(token, "Token")}>Copy</button>
              </div>
            </div>
          )}

          <div className="field">
            <span className="field-label">{token ? "4." : "3."} One instruction to paste into any AI</span>
            <textarea className="input" rows={3} readOnly value={hostPrompt} />
            <div>
              <button type="button" className="btn primary sm" onClick={() => copy(hostPrompt, "Host instruction")}>Copy instruction</button>
            </div>
          </div>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={() => setConnectOpen(false)}>Close</button>
        </div>
      </Modal>
    </AppShell>
  );
}
