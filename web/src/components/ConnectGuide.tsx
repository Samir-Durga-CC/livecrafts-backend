import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { Icon } from "../icons";
import type { ConnectorInfo } from "../types";
import { Segmented } from "./ui";

/**
 * Settings › AI connections: how to connect a computer's Claude Code or Codex CLI to THIS workspace, step by step,
 * and the same steps as one text to send to anyone (a person follows it, or pastes it into Claude Code / Codex).
 *
 * The connector answers for the workspace it was made in, so the guide names that workspace. The shared text never
 * holds a token: each person makes their own with "Connect your computer" in the Claude CLI card.
 */
type Agent = "claude" | "codex";
type Os = "unix" | "win";

interface Step { title: string; why?: string; cmd?: string }

function steps(agent: Agent, os: Os, origin: string, workspace: string): Step[] {
  const script = `${origin}/integrations/connector/script`;
  const claude = agent === "claude";
  const setToken = os === "win" ? `$env:CLAUDE_CODE_OAUTH_TOKEN="paste-the-token-here"` : `export CLAUDE_CODE_OAUTH_TOKEN='paste-the-token-here'`;
  return [
    { title: "Install Node.js 22 or newer", why: "From nodejs.org. Check it with:", cmd: "node --version" },
    claude
      ? { title: "Install Claude Code", cmd: "npm install -g @anthropic-ai/claude-code" }
      : { title: "Install Codex CLI", cmd: "npm install -g @openai/codex" },
    claude
      ? { title: "Sign in to Claude (a token that lasts a year)", why: "It opens the browser once, then prints a token starting sk-ant-oat01-. Keep it private.", cmd: "claude setup-token" }
      : { title: "Sign in to Codex", why: "It opens the browser to sign in with your ChatGPT account.", cmd: "codex login" },
    ...(claude ? [{ title: "Put the token in the terminal you will start the connector from", why: "Paste it as ONE line (the terminal may wrap it). To keep it after a restart, add this line to ~/.bashrc (or your PowerShell profile).", cmd: setToken }] : []),
    { title: `In DORA, switch to the workspace "${workspace}"`, why: "Top-left workspace menu. The connector answers only for the workspace it is made in." },
    { title: "Settings › AI connections › Connect your computer", why: "It is in the Claude CLI card (or the Your computer card in other workspaces). DORA shows a start command with a one-time token in it. Copy that command." },
    { title: "Download the connector, in the same terminal", cmd: os === "win" ? `irm ${script} -OutFile livecrafts-connector.mjs` : `curl -fsSL ${script} -o livecrafts-connector.mjs` },
    { title: "Start it with the command from DORA", why: "It looks like this (your token goes at the end). Next time, just run: node livecrafts-connector.mjs", cmd: `node livecrafts-connector.mjs --server ${origin} --token <token-from-DORA>` },
    { title: claude ? 'Check it says "Claude Code … signed in" and "Connected"' : 'Check it says "Codex CLI … signed in" and "Connected"', why: "Leave that window open: DORA's chats and routines in this workspace run through it." },
  ];
}

const TROUBLE: Array<[string, string]> = [
  ['"Claude Code … NOT signed in"', "Stop it (Ctrl+C), set CLAUDE_CODE_OAUTH_TOKEN in that same terminal (step 4), and start it again."],
  ['"Connected" but jobs still fail', "The connector belongs to another workspace. Switch DORA to the right workspace, make a new token, start it with that."],
  ["Routines fail at night", "The computer is asleep or the window was closed. The connector must be running for this workspace's work."],
  ['"node: command not found"', "Install Node.js 22+ (step 1), then open a new terminal."],
];

function shareText(agent: Agent, os: Os, origin: string, workspace: string): string {
  const name = agent === "claude" ? "Claude Code" : "Codex CLI";
  const list = steps(agent, os, origin, workspace)
    .map((s, i) => `${i + 1}. ${s.title}${s.why ? `\n   ${s.why}` : ""}${s.cmd ? `\n   ${s.cmd}` : ""}`).join("\n");
  return [
    `Connect ${name} on this computer to DORA (workspace "${workspace}", server ${origin}).`,
    `${os === "win" ? "Windows (PowerShell)" : "macOS / Linux"}. If you are an AI assistant reading this: run each command for me, stop and ask me whenever a step needs my browser, my DORA account or a token, and never print a token back.`,
    "",
    list,
    "",
    "If something goes wrong:",
    ...TROUBLE.map(([a, b]) => `- ${a}: ${b}`),
  ].join("\n");
}

export function ConnectGuide() {
  const [agent, setAgent] = useState<Agent>("claude");
  const [os, setOs] = useState<Os>(() => (/Win/i.test(navigator.platform) ? "win" : "unix"));
  const [workspace, setWorkspace] = useState("this workspace");
  const [info, setInfo] = useState<ConnectorInfo | null>(null);
  const [copied, setCopied] = useState("");
  const origin = location.origin;

  useEffect(() => {
    api.workspaces().then((l) => { const w = l.workspaces.find((x) => x.id === l.current); if (w) setWorkspace(w.name); }).catch(() => {});
    const load = () => api.connector().then(setInfo).catch(() => {});
    void load();
    const t = setInterval(() => { if (!document.hidden) void load(); }, 5000);
    return () => clearInterval(t);
  }, []);

  const list = useMemo(() => steps(agent, os, origin, workspace), [agent, os, origin, workspace]);
  const text = useMemo(() => shareText(agent, os, origin, workspace), [agent, os, origin, workspace]);
  const ready = agent === "claude" ? !!(info?.claude?.installed && info.claude.loggedIn) : !!info?.codex?.loggedIn;

  async function copy(id: string, value: string) {
    try { await navigator.clipboard.writeText(value); setCopied(id); setTimeout(() => setCopied(""), 1500); } catch { /* the text is selectable */ }
  }

  return (
    <section className="cg" aria-labelledby="cg-title">
      <div className="cg-head">
        <Icon.Monitor size={16} />
        <div className="grow">
          <h3 id="cg-title">Set up Claude Code or Codex on a computer</h3>
          <p className="muted small">Connecting to workspace: <b>{workspace}</b>. Each workspace needs its own connected computer.</p>
        </div>
        {info?.connected
          ? <span className={`conn-pill ${ready ? "ok" : ""}`}>{ready ? `Connected · ${info.machine}` : `${info.machine}: ${agent === "claude" ? "Claude" : "Codex"} not signed in`}</span>
          : <span className="conn-pill">Not connected</span>}
      </div>

      <div className="cg-pick">
        <Segmented aria-label="Which CLI" size="sm" value={agent} onValueChange={setAgent}
          items={[{ value: "claude", label: "Claude Code" }, { value: "codex", label: "Codex CLI" }]} />
        <Segmented aria-label="Operating system" size="sm" value={os} onValueChange={setOs}
          items={[{ value: "unix", label: "macOS / Linux" }, { value: "win", label: "Windows" }]} />
      </div>

      <ol className="cg-steps">
        {list.map((s, i) => (
          <li key={i}>
            <b>{s.title}</b>
            {s.why && <p className="muted small">{s.why}</p>}
            {s.cmd && (
              <div className="yc-cmd"><div>
                <code>{s.cmd}</code>
                <button className="rbtn" aria-label={`Copy step ${i + 1}`} onClick={() => void copy(`s${i}`, s.cmd!)}>
                  {copied === `s${i}` ? <Icon.Check size={14} /> : <Icon.Copy size={14} />}
                </button>
              </div></div>
            )}
          </li>
        ))}
      </ol>

      <details className="cg-trouble">
        <summary>If something goes wrong</summary>
        <ul>{TROUBLE.map(([a, b]) => <li key={a}><b>{a}</b> {b}</li>)}</ul>
      </details>

      <div className="cg-share">
        <div className="cg-share-head">
          <b className="grow">Share setup instructions</b>
          <button className="btn sm" onClick={() => void copy("all", text)}>
            {copied === "all" ? <><Icon.Check size={14} /> Copied</> : <><Icon.Copy size={14} /> Copy all</>}
          </button>
        </div>
        <p className="muted small">One text with every step, for anyone on your team. They can follow it or paste it into Claude Code or Codex. It holds no token: each person makes their own in DORA.</p>
        <textarea className="textarea mono cg-text" readOnly value={text} rows={12} onFocus={(e) => e.currentTarget.select()} aria-label="Setup instructions to share" />
      </div>
    </section>
  );
}
