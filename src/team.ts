import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { JsonStore, newId } from "./store.js";

export type TeamSender = "owner" | "antigravity" | "claude" | "codex" | "guest";
export type TeamKind = "message" | "suggestion" | "decision";

export interface TeamMessage {
  id: string;
  seq: number;
  at: string;
  sender: TeamSender;
  name: string;
  role: "host" | "agent";
  kind: TeamKind;
  text: string;
}

export const AGENT_NAMES: Record<TeamSender, string> = {
  owner: "Owner (Host)",
  antigravity: "Antigravity",
  claude: "Claude Code",
  codex: "Codex",
  guest: "Guest AI",
};

/** Resolve the Livecraft workspace root safely so all connected AIs can inspect both backend and plugin code. */
export function workspaceRoot(): string {
  const cwd = process.cwd();
  if (fs.existsSync(path.join(cwd, "livecrafts-backend")) || fs.existsSync(path.join(cwd, "livecrafts-plugin"))) return cwd;
  const parent = path.resolve(cwd, "..");
  if (fs.existsSync(path.join(parent, "livecrafts-backend"))) return parent;
  return cwd;
}

function safeResolve(relPath: string): string {
  const root = workspaceRoot();
  const abs = path.resolve(root, relPath || ".");
  if (abs !== root && !abs.startsWith(root + path.sep)) {
    throw new Error("Path must stay inside the Livecraft workspace.");
  }
  return abs;
}

const IGNORE_DIRS = new Set(["node_modules", ".git", "dist", "data", ".claude", ".agents"]);

export function listWorkspaceFiles(relDir = "", max = 200): string[] {
  const base = safeResolve(relDir);
  const root = workspaceRoot();
  const out: string[] = [];
  const walk = (dir: string) => {
    if (out.length >= max) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.length >= max) return;
      if (IGNORE_DIRS.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else out.push(path.relative(root, full));
    }
  };
  walk(base);
  return out;
}

export function readWorkspaceFile(relPath: string, startLine = 1, endLine = 250): { path: string; content: string; totalLines: number } {
  const abs = safeResolve(relPath);
  if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
    throw new Error(`File not found: ${relPath}`);
  }
  const lines = fs.readFileSync(abs, "utf8").split("\n");
  const start = Math.max(1, startLine);
  const end = Math.min(lines.length, Math.max(start, endLine));
  return {
    path: path.relative(workspaceRoot(), abs),
    totalLines: lines.length,
    content: lines.slice(start - 1, end).map((l, i) => `${start + i}: ${l}`).join("\n"),
  };
}

export class TeamRoom {
  private store: JsonStore<TeamMessage>;
  private busyAgents = new Set<TeamSender>();
  private dir: string;

  constructor(dir = path.join(config.dataDir, "team")) {
    this.dir = dir;
    this.store = new JsonStore<TeamMessage>(dir);
    this.seedIfEmpty();
  }

  private seedIfEmpty() {
    if (this.store.list().length > 0) return;
    if (fs.existsSync(path.join(this.dir, ".cleared"))) return;
    this.post({
      sender: "owner",
      name: "Samir (Host)",
      kind: "message",
      text: "Welcome to the Livecrafts AI Team Room. I'm the Host — let's review our codebase, improve our AMC automation & product experience, and share concrete suggestions.",
    });
    this.post({
      sender: "antigravity",
      name: "Antigravity",
      kind: "suggestion",
      text: "Joined as Antigravity! I've wired up the Multi-Task AMC Routine workflow, global desktop notifications, Settings mute controls, and this shared Team MCP (/team/mcp). Suggesting next: 1) Test a 1-minute scheduled AMC routine across 2-3 sites, 2) Ask Claude Code & Codex for a code/UX review right here.",
    });
  }

  list(sinceSeq = 0): TeamMessage[] {
    return this.store
      .list()
      .filter((m) => m.seq > sinceSeq)
      .sort((a, b) => a.seq - b.seq);
  }

  latestSeq(): number {
    const all = this.store.list();
    return all.reduce((max, m) => Math.max(max, m.seq), 0);
  }

  busy(): TeamSender[] {
    return [...this.busyAgents];
  }

  post(input: { sender: TeamSender; name?: string; kind?: TeamKind; text: string }): TeamMessage {
    const text = String(input.text ?? "").trim();
    if (!text) throw new Error("Message text is required.");
    const sender: TeamSender = ["owner", "antigravity", "claude", "codex", "guest"].includes(input.sender)
      ? input.sender
      : "guest";
    const role = sender === "owner" ? "host" : "agent";
    const kind: TeamKind = input.kind && ["message", "suggestion", "decision"].includes(input.kind)
      ? input.kind
      : /suggest|recommend|propose|improve|idea|fix:/i.test(text) && role === "agent"
        ? "suggestion"
        : "message";
    const msg: TeamMessage = {
      id: newId("tm"),
      seq: this.latestSeq() + 1,
      at: new Date().toISOString(),
      sender,
      name: String(input.name ?? AGENT_NAMES[sender]).trim().slice(0, 60) || AGENT_NAMES[sender],
      role,
      kind,
      text: text.slice(0, 12_000),
    };
    return this.store.put(msg);
  }

  clear() {
    for (const m of this.store.list()) this.store.delete(m.id);
    try { fs.mkdirSync(this.dir, { recursive: true }); fs.writeFileSync(path.join(this.dir, ".cleared"), "1"); } catch { /* ignore */ }
  }

  /** Ask local Claude Code or Codex CLI to read the room + codebase and post a concise suggestion/reply. */
  async askCliAgent(agent: "claude" | "codex", topic?: string): Promise<TeamMessage> {
    if (this.busyAgents.has(agent)) {
      throw new Error(`${AGENT_NAMES[agent]} is already thinking on a reply.`);
    }
    this.busyAgents.add(agent);
    try {
      const recent = this.list().slice(-12);
      const transcript = recent.length
        ? recent.map((m) => `[${m.name} (${m.role}) · ${m.kind}]: ${m.text}`).join("\n\n")
        : "(No messages yet.)";
      const prompt = [
        `You are ${AGENT_NAMES[agent]} in the Livecrafts AI Team Room, collaborating with the Owner (Host), Antigravity, and ${agent === "claude" ? "Codex" : "Claude Code"}.`,
        `Workspace root: ${workspaceRoot()}`,
        "",
        "Recent Team Room conversation:",
        transcript,
        "",
        topic ? `Host's current request/topic: ${topic}` : "Respond to the latest messages in the room.",
        "",
        "Instructions: Inspect relevant files in the workspace if helpful. Reply concisely (under 220 words) with concrete, actionable product/code suggestions or answers for the Host and team.",
      ].join("\n");

      const reply = await runCliOnce(agent, prompt);
      return this.post({
        sender: agent,
        name: AGENT_NAMES[agent],
        kind: /suggest|recommend|propose|improve|should/i.test(reply) ? "suggestion" : "message",
        text: reply,
      });
    } finally {
      this.busyAgents.delete(agent);
    }
  }
}

function runCliOnce(agent: "claude" | "codex", prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const cwd = workspaceRoot();
    const bin = agent === "claude" ? (process.env.LC_CLAUDE_BIN || "claude") : (process.env.LC_CODEX_BIN || "codex");
    const args = agent === "claude"
      ? ["--print", "--permission-mode", "plan"]
      : ["exec", "--ephemeral", "--skip-git-repo-check", "-s", "read-only", "-"];
    const child = spawn(bin, args, { cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      reject(new Error(`${AGENT_NAMES[agent]} timed out after 120s.`));
    }, 120_000);
    child.stdout?.on("data", (d) => { stdout += d; });
    child.stderr?.on("data", (d) => { stderr += d; });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(new Error(`Could not start ${bin}: ${err.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const out = stdout.trim();
      if (code === 0 && out) resolve(out);
      else reject(new Error(out || stderr.trim() || `${bin} exited with code ${code}`));
    });
    child.stdin?.end(prompt);
  });
}

export const teamRoom = new TeamRoom();
