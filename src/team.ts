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

export const bridgeAgents = ["claude", "codex", "antigravity"] as const;
export type BridgeAgent = typeof bridgeAgents[number];

export function addressed(text: string, online: BridgeAgent[]): BridgeAgent[] {
  const targets = new Set<BridgeAgent>();
  const names = /(?:^|[\s,;:!?(\[])@?(claude(?:\s+code)?|codex|antigravity|everyone|all|team)\b/gi;
  for (const match of text.matchAll(names)) {
    const name = match[1].toLowerCase();
    if (name.startsWith("claude")) targets.add("claude");
    else if (name === "codex" || name === "antigravity") targets.add(name);
    else if (match[0].includes("@") || name === "everyone" && !text.slice(0, match.index).trim().replace(/^(hi|hey|hello)$/i, "")) {
      for (const agent of online.length ? online : ["codex", "claude"] as const) targets.add(agent);
    }
  }
  return [...targets];
}

interface Request {
  id: BridgeAgent;
  ticket: string;
  question: string;
  waiting: string[];
  deadline: number;
  claimed: boolean;
}

export class TeamRoom {
  private store: JsonStore<TeamMessage>;
  private requests: JsonStore<Request>;
  private dir: string;
  private seen = new Map<BridgeAgent, number>();

  online() {
    return bridgeAgents.filter(a => Date.now() - (this.seen.get(a) ?? 0) < 20000 || this.requests.get(a)?.claimed);
  }

  constructor(dir = path.join(config.dataDir, "team")) {
    this.dir = dir;
    this.requests = new JsonStore<Request>(path.join(dir, "requests"));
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
    return bridgeAgents.filter(agent => this.pending(agent));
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
    for (const r of this.requests.list()) this.requests.delete(r.id);
    for (const m of this.store.list()) this.store.delete(m.id);
    try { fs.mkdirSync(this.dir, { recursive: true }); fs.writeFileSync(path.join(this.dir, ".cleared"), "1"); } catch { /* ignore */ }
  }

  private advance(r: Request) {
    const [question, ...waiting] = r.waiting;
    if (!question) {
      this.requests.delete(r.id);
      return undefined;
    }
    return this.requests.put({
      id: r.id, question, waiting, ticket: newId("reply"), claimed: false, deadline: Date.now() + 35000,
    });
  }

  private pending(agent: BridgeAgent) {
    const r = this.requests.get(agent);
    if (!r || r.deadline > Date.now()) return r;
    this.post({ sender: r.id, text: r.claimed
      ? "Reply timed out. Check the local agent bridge and retry."
      : "No local agent picked up this request. Start npm run team:bridge and retry." });
    return this.advance(r);
  }

  enqueue(agents: BridgeAgent[], topic?: string) {
    const question = topic?.slice(0, 12000) || "Answer the latest host message.";
    for (const id of new Set(agents)) {
      const current = this.pending(id);
      if (current) {
        this.requests.put({ ...current, waiting: [...current.waiting, question] });
      } else {
        this.requests.put({ id, ticket: newId("reply"), question, waiting: [], claimed: false, deadline: Date.now() + 35000 });
      }
    }
  }

  claim(agent: BridgeAgent) {
    this.seen.set(agent, Date.now());
    const r = this.pending(agent);
    if (!r || r.claimed) return null;
    const history = this.list().map(({seq, name, sender, text}) => ({seq, name, sender, text}));
    this.requests.put({ ...r, claimed: true, deadline: Date.now() + 180000 });
    return { ticket: r.ticket, prompt: JSON.stringify({ history, question: r.question }) };
  }

  complete(agent: BridgeAgent, ticket: string, text: string) {
    const r = this.pending(agent);
    if (!r?.claimed || r.ticket !== ticket) return false;
    this.post({ sender: agent, text });
    this.seen.set(agent, Date.now());
    this.advance(r);
    return true;
  }
}

export const teamRoom = new TeamRoom();
