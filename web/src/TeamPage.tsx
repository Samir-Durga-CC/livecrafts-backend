import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api, getToken } from "./api";
import { AppShell } from "./components/shell/AppShell";
import { Badge, EmptyState, Modal, PageHeader, cx, toast, usePoll } from "./components/ui";
import { Lu } from "./icons";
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

export default function TeamPage() {
  const [state, setState] = useState<TeamRoomState | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [connectOpen, setConnectOpen] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    try { setState(await api.teamMessages()); }
    catch { /* handled silently on background poll */ }
  }, []);

  useEffect(() => { void load(); }, [load]);
  usePoll(() => { void load(); }, 3_000, [load]);

  const messages = state?.messages ?? [];
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length]);

  const send = async (ask: ("claude" | "codex")[] = []) => {
    const clean = text.trim();
    if (!clean) return;
    setSending(true);
    try {
      await api.teamPost(clean, ask);
      setText("");
      await load();
      if (ask.length) toast.success(`Sent & asked ${ask.map((a) => (a === "claude" ? "Claude Code" : "Codex")).join(" + ")}`);
    } catch (e) {
      toast.error((e as Error).message || "Could not send message");
    } finally {
      setSending(false);
    }
  };

  const askAgent = async (agent: "claude" | "codex" | "both") => {
    try {
      await api.teamAsk(agent, text.trim() || undefined);
      toast.success(`Asked ${agent === "both" ? "Claude Code & Codex" : agent === "claude" ? "Claude Code" : "Codex"}`);
      void load();
    } catch (e) {
      toast.error((e as Error).message || "Could not trigger agent");
    }
  };

  const clearRoom = async () => {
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
          description="Collaborate as Owner (Host) with Antigravity, Claude Code, and Codex on your live codebase."
          actions={
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button type="button" className="btn primary sm" onClick={() => setConnectOpen(true)}>
                <Lu.Plug size={14} />Connect AI (1-step)
              </button>
              {messages.length > 0 && (
                <button type="button" className="btn ghost sm" onClick={() => void clearRoom()}>Clear</button>
              )}
            </div>
          }
        />

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10, padding: "10px 14px", borderRadius: 12, border: "1px solid var(--border)", background: "var(--surface)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <AgentLogo sender="owner" size={24} />
            <span style={{ fontSize: 13 }}><b>You (Owner · Host)</b></span>
            <span className="muted">·</span>
            <AgentLogo sender="antigravity" size={24} />
            <span style={{ fontSize: 13 }}>Antigravity</span>
            <AgentLogo sender="claude" size={24} />
            <span style={{ fontSize: 13 }}>Claude Code</span>
            <AgentLogo sender="codex" size={24} />
            <span style={{ fontSize: 13 }}>Codex</span>
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <button type="button" className="btn sm" onClick={() => void askAgent("claude")}>Ask Claude Code</button>
            <button type="button" className="btn sm" onClick={() => void askAgent("codex")}>Ask Codex</button>
            <button type="button" className="btn sm" onClick={() => void askAgent("both")}>Run Team Round</button>
          </div>
        </div>

        <div style={{ border: "1px solid var(--border)", borderRadius: 14, background: "var(--surface)", display: "grid", gridTemplateRows: "1fr auto", minHeight: 420, maxHeight: "65vh" }}>
          <div style={{ overflowY: "auto", padding: 16, display: "grid", gap: 12, alignContent: "start" }}>
            {messages.length === 0 ? (
              <EmptyState
                icon={<Lu.Messages size={22} />}
                title="Start the AI team conversation"
                description="Post a goal or question as Host, or click Connect AI to link external Antigravity, Claude Code, and Codex sessions."
                action={<button type="button" className="btn primary sm" onClick={() => copy(hostPrompt, "Host instruction")}>Copy 1-line AI instruction</button>}
              />
            ) : (
              messages.map((m: TeamMessage) => (
                <div
                  key={m.id}
                  style={{
                    display: "flex",
                    gap: 12,
                    alignItems: "flex-start",
                    padding: "10px 12px",
                    borderRadius: 12,
                    border: m.role === "host" ? "1px solid var(--accent, #14b8a6)" : "1px solid var(--border)",
                    background: m.role === "host" ? "rgba(20, 184, 166, 0.06)" : "transparent",
                  }}
                >
                  <AgentLogo sender={m.sender} size={32} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
                      <b style={{ fontSize: 13.5 }}>{m.name}</b>
                      {m.role === "host" && <Badge tone="success">Owner · Host</Badge>}
                      {m.kind === "suggestion" && <Badge tone="warning">Suggestion</Badge>}
                      {m.kind === "decision" && <Badge tone="info">Decision</Badge>}
                      <span className="muted num" style={{ fontSize: 12, marginLeft: "auto" }}>
                        {new Date(m.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                      </span>
                    </div>
                    <div style={{ fontSize: 13.5, lineHeight: 1.55, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{m.text}</div>
                  </div>
                </div>
              ))
            )}
            {!!state?.busy.length && (
              <div className="muted" style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, padding: "4px 6px" }}>
                <span className="spin xs" aria-hidden="true" />
                <span>{state.busy.map((b) => (b === "claude" ? "Claude Code" : b === "codex" ? "Codex" : b)).join(", ")} inspecting code & writing…</span>
              </div>
            )}
            <div ref={bottomRef} />
          </div>

          <form
            onSubmit={(e: FormEvent) => { e.preventDefault(); void send([]); }}
            style={{ borderTop: "1px solid var(--border)", padding: 12, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}
          >
            <input
              className="input grow"
              placeholder="Write as Owner (Host)… e.g. 'Review our AMC automation & suggest top improvements'"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <button type="submit" className={cx("btn", "sm")} disabled={sending || !text.trim()}>Send</button>
            <button type="button" className="btn primary sm" disabled={sending || !text.trim()} onClick={() => void send(["claude", "codex"])}>
              Send & Ask Claude + Codex
            </button>
          </form>
        </div>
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
