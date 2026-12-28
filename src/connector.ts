import crypto from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, WebSocket, type RawData } from "ws";
import type { CliJob, CliStatus, Run, RunOpts } from "./claudeCli.js";
import { secrets } from "./secrets.js";
import { DEFAULT_WORKSPACE, wsContext } from "./workspaceContext.js";

/**
 * "Your computer": the person's own machine answers for the Claude CLI provider.
 *
 * WHY: a hosted backend has no Claude CLI and no subscription login, so it could only run on paid API keys. The
 * connector (tools/connector.mjs, served at /connector.mjs) runs on the person's computer, where the CLI is installed
 * and signed in, and keeps ONE outbound WebSocket open to this backend - no port to open, no tunnel.
 *
 * HOW: the connector signs in with its token in the first message. Each agent step is sent as a job - model, system
 * prompt, transcript - and the connector builds the command line itself (the same flags as jobArgs), so this backend
 * can never make someone's computer run anything but `claude --print` with its tools switched off. The CLI's stdout
 * comes back in chunks and is read exactly like a local run's.
 *
 * One connector at a time: a new one replaces the old (the person restarted it, or moved to another computer).
 */

/** What the connector reports about the computer it runs on. */
export interface ConnectorHello {
  machine: string;
  platform: string;
  version: string;
  agents: {
    claude?: { installed: boolean; version?: string; loggedIn: boolean; authMethod?: string; error?: string; fix?: string };
    codex?: { models?: string[]; installed: boolean; version?: string; loggedIn: boolean; error?: string; fix?: string };
  };
  browser?: { available: boolean; path?: string };
}

interface Pending {
  stdout: string; stderr: string;
  reader?: ReturnType<typeof lineReader>;
  resolve: (r: Run) => void; reject: (e: Error) => void;
  timer: NodeJS.Timeout; abortSignal?: AbortSignal; onAbort?: () => void;
}

const hash = (t: string) => crypto.createHash("sha256").update(t).digest();
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : undefined);

/** NDJSON lines out of chunks that can split a line anywhere - the connector's output arrives over the network. */
function lineReader(onEvent: (ev: any) => void) {
  let buf = "";
  return {
    push(d: string) {
      buf += d;
      let nl: number;
      while ((nl = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try { onEvent(JSON.parse(line)); } catch { /* a log line, not JSON */ }
      }
    },
    end() { if (buf.trim()) { try { onEvent(JSON.parse(buf.trim())); } catch { /* a partial last line */ } } buf = ""; },
  };
}

/** Only what the UI shows is kept from the hello, and every field is cut to size: it comes from outside. */
function cleanHello(h: any): ConnectorHello {
  const c = h?.agents?.claude;
  const x = h?.agents?.codex;
  const b = h?.browser;
  return {
    machine: str(h?.machine, 80) ?? "unknown computer",
    platform: str(h?.platform, 20) ?? "",
    version: str(h?.version, 20) ?? "",
    agents: {
      claude: c ? {
        installed: !!c.installed, loggedIn: !!c.loggedIn, version: str(c.version, 60), authMethod: str(c.authMethod, 40),
        error: str(c.error, 300), fix: str(c.fix, 300),
      } : undefined,
      codex: x ? {
        models: Array.isArray(x.models) ? x.models.slice(0, 64).filter((name: unknown) => typeof name === "string" && /^[\w.-]{1,80}$/.test(name)) : [],
        installed: !!x.installed, loggedIn: !!x.loggedIn, version: str(x.version, 60),
        error: str(x.error, 300), fix: str(x.fix, 300),
      } : undefined,
    },
    browser: b ? { available: !!b.available, path: str(b.path, 200) } : undefined,
  };
}

/** One computer connected for one workspace. */
class Link {
  private ws: WebSocket | null = null;
  private hello: ConnectorHello | null = null;
  private since = 0;
  private pending = new Map<string, Pending>();
  private browserPending = new Map<string, { res: (r: any) => void; rej: (e: Error) => void; timer: NodeJS.Timeout }>();
  private ping: NodeJS.Timeout | null = null;

  attach(ws: WebSocket, hello: unknown) {
    const say = (o: Record<string, unknown>) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(o)); };
    if (this.ws && this.ws !== ws) this.ws.close(4000, "Replaced by a newer connection.");
    this.ws = ws;
    this.hello = cleanHello(hello);
    this.since = Date.now();
    say({ type: "welcome" });
    console.log(`Connector: ${this.hello.machine} connected for ${this.workspaceId} (Claude CLI ${this.hello.agents.claude?.version ?? "not found"}).`);
    // Proxies drop a connection that says nothing for a minute or two.
    if (this.ping) clearInterval(this.ping);
    this.ping = setInterval(() => { if (this.ws?.readyState === WebSocket.OPEN) this.ws.ping(); }, 25_000);
    ws.on("message", (data) => this.onMessage(data));
    ws.on("close", () => {
      if (this.ws !== ws) return;
      console.log(`Connector: ${this.hello?.machine ?? "computer"} disconnected from ${this.workspaceId}.`);
      this.ws = null; this.hello = null;
      if (this.ping) { clearInterval(this.ping); this.ping = null; }
      for (const [id, p] of this.pending) this.settle(id, p, () => p.reject(new Error("Your computer disconnected from Livecrafts in the middle of this step. Start the connector again and retry.")));
      for (const [bid, bp] of this.browserPending) {
        this.browserPending.delete(bid);
        clearTimeout(bp.timer);
        bp.rej(new Error("Your computer disconnected during the browser action."));
      }
    });
  }
  drop(reason: string) { this.ws?.close(4003, reason); }
  constructor(readonly workspaceId: string) {}

  private onMessage(data: RawData) {
    let m: any;
    try { m = JSON.parse(String(data)); } catch { return; }
    if (m?.type === "status") { this.hello = cleanHello(m.hello); return; }
    if (m?.type === "browser_res") {
      const bp = this.browserPending.get(String(m.id ?? ""));
      if (!bp) return;
      this.browserPending.delete(String(m.id));
      clearTimeout(bp.timer);
      if (m.ok) bp.res(m.result);
      else bp.rej(new Error(String(m.error || "Remote browser action failed.")));
      return;
    }
    const p = this.pending.get(String(m?.id ?? ""));
    if (!p) return;
    if (m.type === "out" && typeof m.data === "string") { if (p.reader) p.reader.push(m.data); else p.stdout += m.data; }
    else if (m.type === "err" && typeof m.data === "string") p.stderr = (p.stderr + m.data).slice(0, 4000);
    else if (m.type === "exit") this.settle(m.id, p, () => { p.reader?.end(); p.resolve({ stdout: p.stdout, stderr: p.stderr || str(m.error, 1000) || "", code: typeof m.code === "number" ? m.code : null }); });
  }

  private settle(id: string, p: Pending, fn: () => void) {
    if (!this.pending.delete(id)) return;
    clearTimeout(p.timer);
    if (p.onAbort) p.abortSignal?.removeEventListener("abort", p.onAbort);
    fn();
  }

  /** Is a computer connected right now? The Claude CLI provider then runs there instead of on this machine. */
  connected() { return !!this.ws && this.ws.readyState === WebSocket.OPEN && !!this.hello; }

  /** Does the connected computer have Chrome/Edge available for remote Playwright automation? */
  hasBrowser() { return this.connected() && !!this.hello?.browser?.available; }

  /** Run a browser action directly on the connected computer over /connector WebSocket (zero loopback TCP ports needed on Hostinger). */
  browserCmd<T = any>(action: string, params: Record<string, unknown> = {}, timeoutMs = 45_000): Promise<T> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error("Your computer is not connected."));
    if (!this.hasBrowser()) return Promise.reject(new Error("No Chrome/Edge browser found on your connected computer."));
    const id = "br_" + crypto.randomBytes(6).toString("hex");
    return new Promise<T>((res, rej) => {
      const timer = setTimeout(() => {
        this.browserPending.delete(id);
        rej(new Error(`Remote browser action "${action}" timed out after ${Math.round(timeoutMs / 1000)}s.`));
      }, timeoutMs);
      this.browserPending.set(id, { res, rej, timer });
      ws.send(JSON.stringify({ type: "browser_cmd", id, action, params }));
    });
  }

  /** One step on the person's computer - the same contract as running the CLI here. */
  run(job: CliJob, o: RunOpts, onEvent?: (ev: any) => void): Promise<Run> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error("Your computer is not connected to Livecrafts."));
    if (job.agent === "codex") {
      const status = this.codexStatus();
      if (!status?.ready) return Promise.reject(new Error(status?.fix ?? "Reconnect your computer with the latest connector and sign in to Codex CLI."));
    }
    if (o.abortSignal?.aborted) return Promise.reject(new Error("aborted"));
    const id = "run_" + crypto.randomBytes(8).toString("hex");
    return new Promise<Run>((resolve, reject) => {
      const p: Pending = {
        stdout: "", stderr: "", resolve, reject, abortSignal: o.abortSignal,
        reader: onEvent ? lineReader(onEvent) : undefined,
        timer: setTimeout(() => {
          ws.send(JSON.stringify({ type: "cancel", id }));
          this.settle(id, p, () => reject(new Error(`The ${job.agent === "codex" ? "Codex" : "Claude"} CLI on your computer did not answer within ${Math.round(o.timeoutMs / 1000)}s.`)));
        }, o.timeoutMs),
      };
      p.onAbort = () => { ws.send(JSON.stringify({ type: "cancel", id })); this.settle(id, p, () => reject(new Error("aborted"))); };
      o.abortSignal?.addEventListener("abort", p.onAbort, { once: true });
      this.pending.set(id, p);
      ws.send(JSON.stringify({
        type: "run", id, agent: job.agent ?? "claude", timeoutMs: o.timeoutMs,
        job: { agent: job.agent ?? "claude", model: job.model, system: job.system, stdin: job.stdin, stream: job.stream, effort: job.effort ?? "" },
      }));
    });
  }

  /** The Claude CLI's status as the connected computer reported it, or null when no computer is connected. */
  cliStatus(): CliStatus | null {
    if (!this.connected()) return null;
    const c = this.hello!.agents.claude;
    const ready = !!c?.installed && !!c?.loggedIn;
    return {
      installed: !!c?.installed, version: c?.version, loggedIn: !!c?.loggedIn, authMethod: c?.authMethod, ready,
      bin: `your computer (${this.hello!.machine})`,
      ...(ready ? {} : {
        error: c?.error ?? (c?.installed ? "The Claude CLI on your computer is not signed in." : "The Claude CLI is not installed on your computer."),
        fix: c?.fix ?? (c?.installed ? 'Run "claude auth login" on your computer, then restart the connector.' : "Install Claude Code (claude.com/claude-code) on your computer, then restart the connector."),
      }),
    };
  }

  /** The Codex CLI's status as the connected computer reported it, or null when no computer is connected. */
  codexStatus(): CliStatus | null {
    if (!this.connected()) return null;
    const x = this.hello!.agents.codex;
    const ready = !!x?.installed && !!x?.loggedIn;
    return {
      models: x?.models,
      installed: !!x?.installed, version: x?.version, loggedIn: !!x?.loggedIn, ready,
      bin: `your computer (${this.hello!.machine})`,
      ...(ready ? {} : {
        error: x?.error ?? (x?.installed ? "The Codex CLI on your computer is not signed in." : "The Codex CLI is not installed on your computer."),
        fix: x?.fix ?? (x?.installed ? 'Run "codex login" on your computer, then restart the connector.' : 'Install Codex CLI ("npm install -g @openai/codex") on your computer, then restart the connector.'),
      }),
    };
  }

  /** For the Integrations screen. */
  info() {
    return {
      connected: this.connected(),
      since: this.connected() ? new Date(this.since).toISOString() : undefined,
      machine: this.hello?.machine, platform: this.hello?.platform, version: this.hello?.version,
      claude: this.hello?.agents.claude,
      codex: this.hello?.agents.codex,
      running: this.pending.size,
    };
  }
}

/**
 * "Your computer", per workspace (workspaces.ts): each workspace makes its own connector token, and the computer started
 * with it answers only that workspace's chats, with its own Claude / Codex sign-in and Chrome. The default workspace's
 * token is the one in secrets.json, as before. Every method follows the workspace the code runs in (workspaceContext.ts).
 */
class Connector {
  private wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });
  private links = new Map<string, Link>();
  private link(ws = wsContext.current() ?? DEFAULT_WORKSPACE) { let l = this.links.get(ws); if (!l) this.links.set(ws, (l = new Link(ws))); return l; }

  /** Called by the server for an upgrade to /connector. */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    this.wss.handleUpgrade(req, socket, head, (ws) => this.accept(ws));
  }
  private accept(ws: WebSocket) {
    const late = setTimeout(() => ws.close(4001, "no sign-in"), 10_000);
    ws.once("message", (raw) => {
      clearTimeout(late);
      let m: any;
      try { m = JSON.parse(String(raw)); } catch { return ws.close(4002, "bad message"); }
      const owner = m?.type === "hello" ? this.workspaceOfToken(String(m.token ?? "")) : null;
      if (!owner) {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "rejected", reason: "This connector token is not valid any more. Make a new one in DORA: Settings › AI connections › Your computer." }));
        return ws.close(4003, "wrong token");
      }
      this.link(owner).attach(ws, m.hello);
    });
    ws.on("error", () => { /* a close follows */ });
  }
  private workspaceOfToken(given: string): string | null {
    if (!given) return null;
    const a = hash(given);
    const same = (want?: string) => { if (!want) return false; const b = Buffer.from(want, "hex"); return a.length === b.length && crypto.timingSafeEqual(a, b); };
    if (same(secrets.connectorTokenHash())) return DEFAULT_WORKSPACE;
    for (const { workspaceId, hash: h } of wsContext.connectorHashes()) if (same(h)) return workspaceId;
    return null;
  }
  private hashFor(ws: string) { return ws === DEFAULT_WORKSPACE ? secrets.connectorTokenHash() : wsContext.connectorHashes().find((x) => x.workspaceId === ws)?.hash ?? ""; }

  connected() { return this.link().connected(); }
  hasBrowser() { return this.link().hasBrowser(); }
  browserCmd<T = any>(action: string, params: Record<string, unknown> = {}, timeoutMs = 45_000): Promise<T> { return this.link().browserCmd<T>(action, params, timeoutMs); }
  run(job: CliJob, o: RunOpts, onEvent?: (ev: any) => void): Promise<Run> { return this.link().run(job, o, onEvent); }
  cliStatus(): CliStatus | null { return this.link().cliStatus(); }
  codexStatus(): CliStatus | null { return this.link().codexStatus(); }
  info() { const ws = wsContext.current() ?? DEFAULT_WORKSPACE; return { hasToken: !!this.hashFor(ws), ...this.link(ws).info() }; }

  /** A new token for the workspace the code runs in: shown once, only its hash is kept. Its old computer is dropped. */
  newToken(): string {
    const ws = wsContext.current() ?? DEFAULT_WORKSPACE;
    const token = "lcc_" + crypto.randomBytes(24).toString("hex");
    const h = hash(token).toString("hex");
    if (ws === DEFAULT_WORKSPACE) secrets.setConnectorTokenHash(h); else wsContext.setConnectorHash(ws, h);
    this.link(ws).drop("The connector token was replaced.");
    return token;
  }
  revoke() {
    const ws = wsContext.current() ?? DEFAULT_WORKSPACE;
    if (ws === DEFAULT_WORKSPACE) secrets.setConnectorTokenHash(""); else wsContext.setConnectorHash(ws, "");
    this.link(ws).drop("The connector token was revoked.");
  }
}

export const connector = new Connector();
