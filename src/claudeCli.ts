import { wsContext } from "./workspaceContext.js";
import { workspaceCliDir } from "./workspaceCli.js";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { connector } from "./connector.js";
import { secrets } from "./secrets.js";
import type {
  LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4Content, LanguageModelV4FunctionTool,
  LanguageModelV4GenerateResult, LanguageModelV4Prompt, LanguageModelV4StreamPart, LanguageModelV4Usage,
  SharedV4Warning,
} from "@ai-sdk/provider";

/**
 * The local Claude Code CLI as a model provider ("claudecli:sonnet").
 *
 * WHY: it answers on the machine's own Claude subscription, so the agent keeps working when an API key has no credit.
 * HOW: every agent step spawns `claude --print` IN THE BACKGROUND (no terminal, no interactive session, no session
 * files): the conversation so far goes in on stdin, the answer comes back on stdout and becomes the same text /
 * tool-call parts any other provider returns - so the chat UI, approvals, checks and the ledger behave exactly as
 * they do with OpenAI, and the person sees the CLI's work in the Livecrafts UI.
 *
 * The CLI is itself a coding agent, so we take its own brain off: --system-prompt-file replaces its system prompt
 * with Livecrafts', --tools "" removes its tools, --safe-mode + --strict-mcp-config drop CLAUDE.md, skills, hooks and
 * MCP servers, and it runs in an empty scratch directory. It never touches this project - it only answers.
 *
 * Tool calling: the CLI has no function-calling API, so the tools are described in the system prompt and asked for in
 * <tool_call>{"name":...,"input":{...}}</tool_call> blocks, which we parse back into real tool calls.
 */

export const CLAUDE_CLI_MODELS = ["sonnet", "opus", "haiku", "fable"];

export interface ClaudeCliSettings {
  /** The executable. Default: LC_CLAUDE_BIN or "claude" (it must be on PATH). */
  bin?: string;
  /** How long one step may take. Default: LC_CLAUDE_CLI_TIMEOUT_MS or 4 minutes. */
  timeoutMs?: number;
  /** Thinking effort: low | medium | high | xhigh | max (LC_CLAUDE_EFFORT). */
  effort?: string;
  /** Tool results longer than this are cut in the transcript (the CLI's context is large, but not free). */
  maxToolResultChars?: number;
}

const DEFAULTS = {
  timeoutMs: () => Number(process.env.LC_CLAUDE_CLI_TIMEOUT_MS ?? 4 * 60_000),
  effort: () => process.env.LC_CLAUDE_EFFORT || "",
  maxToolResultChars: 60_000,
};

const OPEN = "<tool_call>";
const CLOSE = "</tool_call>";
const id = (p: string) => p + randomBytes(8).toString("hex");

/**
 * Models do not always write the tag we asked for: <call>…</tool_call>, <tool-call>…</tool-call> and friends all mean
 * the same thing, so every variant (open and close, even mismatched) counts as a call.
 */
const OPENS = ["<tool_call>", "<tool-call>", "<toolcall>", "<call>"];
const CLOSES = ["</tool_call>", "</tool-call>", "</toolcall>", "</call>"];
const CALL_RE = /<(?:tool[_-]?call|call)>([\s\S]*?)<\/(?:tool[_-]?call|call)>/gi;
const first = (list: string[], s: string, from = 0) => {
  let at = -1, len = 0;
  for (const t of list) { const i = s.indexOf(t, from); if (i !== -1 && (at === -1 || i < at)) { at = i; len = t.length; } }
  return { at, len };
};
const couldOpen = (tail: string) => OPENS.some((o) => o.startsWith(tail));
const LONGEST_OPEN = Math.max(...OPENS.map((o) => o.length));

/**
 * The transcript we send shows past turns and tool results. A model that is not careful CONTINUES that format: it
 * writes its own "TOOL RESULT (…)" with invented output and then reports success for work that never ran. Everything
 * from such a line on is thrown away - a reply may never contain a result the model wrote itself.
 */
const FABRICATED = /^\s*(?:#{1,3}\s*(?:tool results?|user|assistant|your turn)\b|tool result ?\(|approval: the person\b|the conversation so far\b|<\/?transcript>)/i;

/** Everything before the first line where the model started writing the transcript itself. */
function cutFabricated(text: string): { text: string; cut: boolean } {
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (FABRICATED.test(lines[i])) return { text: lines.slice(0, i).join("\n"), cut: true };
  }
  return { text, cut: false };
}

/* ------------------------------------------------------------------ the prompt */

function toolSection(tools: LanguageModelV4CallOptions["tools"], choice: LanguageModelV4CallOptions["toolChoice"]): string {
  const fns = (tools ?? []).filter((t): t is LanguageModelV4FunctionTool => t.type === "function");
  if (!fns.length) return "";
  const must = choice?.type === "required" ? "\nYou MUST make at least one tool call in this reply."
    : choice?.type === "none" ? "\nDo NOT make any tool call in this reply; answer in plain text."
    : choice?.type === "tool" ? `\nYou MUST call the tool "${choice.toolName}" in this reply.` : "";
  const list = fns.map((t) => `--- ${t.name}\n${t.description ?? ""}\ninput schema: ${JSON.stringify(t.inputSchema)}`).join("\n");
  return [
    "",
    "HOW YOU USE TOOLS (read carefully - this is the only way you can act)",
    "You cannot run anything yourself. To use a tool, write a block exactly like this:",
    `${OPEN}{"name":"tool_name","input":{ ... }}${CLOSE}`,
    `- The tag is exactly ${OPEN} … ${CLOSE}. One block per call; several blocks = several calls in one step.`,
    `- The JSON must be complete and valid: no comments, no trailing commas, no "..." placeholders, and "input" must match the tool's schema.`,
    `- Any words for the person come BEFORE the first block. Write nothing after the last ${CLOSE} - STOP there.`,
    `- Never say you are "going to" call a tool, and never show a call as an example: write the block, or do not.`,
    "- When no tool is needed, reply in plain text only (no blocks).",
    "",
    "WHAT YOU MUST NEVER DO (this is how work gets faked)",
    `- NEVER write a tool's result yourself: no "TOOL RESULT (…)", no "## TOOL RESULTS", no "## USER", no invented output of any kind.`,
    "- You CANNOT see what a call returned in this turn. The result comes back in the NEXT turn, inside the transcript.",
    "  So: write the call, stop, and wait. Anything you write after a call is a guess and will be thrown away.",
    `- NEVER tell the person something was changed, checked, verified or placed unless a real TOOL RESULT in the transcript`,
    "  shows it succeeded. If you have not called the tool yet, say what you are about to do - or just make the call.",
    must,
    "",
    "TOOLS YOU HAVE",
    list,
    "",
  ].join("\n");
}

type Img = { mediaType: string; data: string };

export const asBase64 = (d: unknown): string | null => {
  if (typeof d === "string") return d.startsWith("data:") ? d.slice(d.indexOf(",") + 1) : d;
  if (d instanceof Uint8Array) return Buffer.from(d).toString("base64");
  if (d instanceof ArrayBuffer) return Buffer.from(d).toString("base64");
  // vision.ts hands an image over as { type: "data", data: <bytes> }, which is bytes wrapped one level deeper than
  // the shapes above. Without this the bytes fell through to "a URL the CLI cannot fetch", so every screenshot the
  // agent took was dropped and it was told the picture had only arrived as a link - while looking straight at it.
  if (d && typeof d === "object" && "data" in d) return asBase64((d as { data: unknown }).data);
  return null; // a URL: the CLI cannot fetch it, so it is reported as skipped
};

type Block = { type: "text"; text: string } | { type: "image"; source: { type: "base64"; media_type: string; data: string } };

/**
 * The AI SDK prompt becomes: the system prompt (a file) and the transcript (stdin) as one content block per message,
 * each image right after its message.
 *
 * Block by block, and nothing after the last message, because that is what lets Anthropic's prompt cache work across
 * steps: a step's blocks are the previous step's blocks plus the new ones, so everything already sent is read back
 * from the cache instead of processed again. Sent as one text block ending in an instruction, every step rewrote the
 * whole transcript into the cache - measured: a 56k-token step read 0 tokens from the cache, the same step split
 * read 56k. The instruction that used to close the transcript is at the end of the system prompt instead.
 */
export function render(o: LanguageModelV4CallOptions, max: number) {
  const system: string[] = [];
  const blocks: Block[] = [{ type: "text", text: [
    "<transcript>",
    `Everything in this message already happened (oldest first). "ASSISTANT (you)" are your own earlier replies, and`,
    `every "TOOL RESULT" is real output that was handed to you. You did not write any of it.`,
  ].join("\n") }];
  const add = (text: string) => { blocks.push({ type: "text", text }); };
  const images: Img[] = [];
  const warnings: SharedV4Warning[] = [];
  const cut = (s: string) => (s.length > max ? `${s.slice(0, max)}\n...[cut: ${s.length - max} more characters]` : s);
  const out = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));

  for (const m of o.prompt as LanguageModelV4Prompt) {
    if (m.role === "system") { system.push(m.content); continue; }

    if (m.role === "user") {
      const parts: string[] = [];
      const mine: Img[] = [];
      for (const p of m.content) {
        if (p.type === "text") parts.push(p.text);
        else if (p.type === "file" && p.mediaType?.startsWith("image/")) {
          const data = asBase64(p.data);
          if (data) { images.push({ mediaType: p.mediaType, data }); mine.push({ mediaType: p.mediaType, data }); parts.push(`[image ${images.length} - attached right after this text]`); }
          else {
            parts.push("[an image was only given as a link, so it is not attached]");
            warnings.push({ type: "unsupported", feature: "image URLs", details: "The Claude CLI provider can only attach image bytes." });
          }
        } else if (p.type === "file") parts.push(`[file ${p.filename ?? ""} (${p.mediaType}) - not attached]`);
      }
      add(`## USER\n${parts.join("\n")}`);
      for (const im of mine) blocks.push({ type: "image", source: { type: "base64", media_type: im.mediaType, data: im.data } });
      continue;
    }

    if (m.role === "assistant") {
      const parts: string[] = [];
      for (const p of m.content) {
        if (p.type === "text") parts.push(p.text);
        else if (p.type === "tool-call") parts.push(`${OPEN}{"name":"${p.toolName}","input":${out(p.input)}}${CLOSE}`);
        else if (p.type === "tool-result") parts.push(`TOOL RESULT (${p.toolName}): ${cut(out((p.output as any)?.value ?? p.output))}`);
      }
      if (parts.length) add(`## ASSISTANT (you)\n${parts.join("\n")}`);
      continue;
    }

    // role "tool": the results of the calls in the step before, and answers to approval requests.
    const parts: string[] = [];
    for (const p of m.content) {
      if (p.type === "tool-result") {
        const r: any = p.output;
        const body = r?.type === "execution-denied" ? `the person did NOT approve this call${r.reason ? ` (${r.reason})` : ""}`
          : r?.type === "error-text" || r?.type === "error-json" ? `ERROR: ${out(r.value)}`
          : out(r?.value ?? r);
        parts.push(`TOOL RESULT (${p.toolName}): ${cut(body)}`);
      } else if (p.type === "tool-approval-response") {
        parts.push(`APPROVAL: the person ${p.approved ? "approved" : "refused"} the call${p.reason ? ` (${p.reason})` : ""}`);
      }
    }
    add(`## TOOL RESULTS\n${parts.join("\n")}`);
  }

  const unsupported: [string, unknown][] = [
    ["temperature", o.temperature], ["topP", o.topP], ["topK", o.topK], ["seed", o.seed],
    ["presencePenalty", o.presencePenalty], ["frequencyPenalty", o.frequencyPenalty], ["stopSequences", o.stopSequences?.length],
  ];
  for (const [feature, v] of unsupported) {
    if (v !== undefined && v !== 0) warnings.push({ type: "unsupported", feature, details: "The Claude CLI does not take sampling settings." });
  }
  if (o.responseFormat?.type === "json") warnings.push({ type: "unsupported", feature: "responseFormat json", details: "Ask for JSON in the prompt instead." });

  // The history is the user message, opened by <transcript>; what to write next is said once, in the system prompt,
  // so the model can tell what it is reading (the past, written by us) from what it is writing (its next reply only).
  const next = [
    "",
    "YOUR REPLY",
    `The user message is the transcript of this conversation so far: it ends with the last thing that happened.`,
    `Now write ONLY your next reply: plain text for the person, and/or ${OPEN} blocks for the tools you need now.`,
    `Do not write "</transcript>", a "## …" heading, or any "TOOL RESULT" - you have not seen one yet this turn.`,
  ].join("\n");

  return { system: system.join("\n\n") + toolSection(o.tools, o.toolChoice) + "\n" + next, blocks, images, warnings };
}

/* ------------------------------------------------------------------ the answer */

const stripFence = (s: string) => s.trim().replace(/^```(?:json)?\s*/i, "").replace(/```$/, "").trim();

/**
 * Raw line breaks and tabs inside JSON strings, escaped. The commonest malformed call: a long HTML or CSS value (a whole
 * section) written over many lines as if it were a file, which JSON does not allow.
 */
function repairJson(s: string): string {
  let out = "", inStr = false, esc = false;
  for (const ch of s) {
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      else if (ch === "\n") { out += "\\n"; continue; }
      else if (ch === "\r") { out += "\\r"; continue; }
      else if (ch === "\t") { out += "\\t"; continue; }
    } else if (ch === '"') inStr = true;
    out += ch;
  }
  return out;
}
const parseJson = (s: string) => { try { return JSON.parse(s); } catch { return JSON.parse(repairJson(s)); } };

/** Why a <tool_call> body could not be read - told to the model, so its second try fixes that mistake. */
function whyBroken(body: string): string {
  let o: any;
  try { o = parseJson(stripFence(body)); } catch (e) { return `not valid JSON (${(e as Error).message})`; }
  return typeof o?.name === "string" || typeof o?.tool === "string" ? "unreadable" : 'no "name" field';
}

/** One <tool_call> body -> a real call. Tolerates the other names models use for the arguments. */
function parseCall(body: string): { name: string; input: unknown } | null {
  try {
    const o = parseJson(stripFence(body));
    const name = typeof o?.name === "string" ? o.name : typeof o?.tool === "string" ? o.tool : "";
    if (!name) return null;
    const raw = o.input ?? o.arguments ?? o.args ?? o.parameters ?? o.params ?? {};
    const input = typeof raw === "string" ? (() => { try { return JSON.parse(raw); } catch { return raw; } })() : raw;
    return { name, input };
  } catch { return null; }
}

/** The JSON object that starts at `from`, by counting braces (for a block whose closing tag never came). */
function objectAt(s: string, from: number): string | null {
  const start = s.indexOf("{", from);
  if (start === -1) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return s.slice(start, i + 1);
  }
  return null;
}

/**
 * Claude's own calling format, which it sometimes writes instead of the JSON block we asked for:
 * <invoke name="tool"><parameter name="key">value</parameter></invoke>, often inside <function_calls> or a stray
 * </tool_call>. Left unparsed it read as the final answer: a routine's AI fix step ended at once with 0 changes.
 */
const INVOKE_RE = /<invoke\s+name\s*=\s*["']([\w.:-]+)["']\s*>([\s\S]*?)(?:<\/invoke>|$)/gi;
const PARAM_RE = /<parameter\s+name\s*=\s*["']([\w.:-]+)["']\s*>([\s\S]*?)<\/parameter>/gi;
const WRAPPER_RE = /<\/?(?:function_calls|antml:function_calls|tool[_-]?calls?|call)>/gi;
function invokeCalls(text: string): { text: string; calls: { name: string; input: unknown }[] } {
  const calls: { name: string; input: unknown }[] = [];
  const rest = text.replace(INVOKE_RE, (_m, name: string, body: string) => {
    const input: Record<string, unknown> = {};
    for (const [, key, value] of body.matchAll(PARAM_RE)) {
      const v = value.trim();
      try { input[key] = /^[[{"]|^(?:true|false|null|-?\d+(?:\.\d+)?)$/.test(v) ? JSON.parse(v) : v; } catch { input[key] = v; }
    }
    calls.push({ name, input });
    return "";
  });
  return calls.length ? { text: rest.replace(WRAPPER_RE, ""), calls } : { text, calls };
}

export function parseReply(raw: string): { text: string; calls: { name: string; input: unknown }[]; broken: number; reasons: string[] } {
  const cut = cutFabricated(raw); // anything the model wrote as if it were a tool result is dropped
  const inv = invokeCalls(cut.text);
  const text = inv.text;
  const calls: { name: string; input: unknown }[] = [...inv.calls];
  const reasons: string[] = [];
  let broken = 0;

  let plain = text.replace(CALL_RE, (_m, body: string) => {
    const c = parseCall(body);
    if (c) calls.push(c); else { broken++; reasons.push(whyBroken(body)); }
    return "";
  });

  // A block whose closing tag never arrived (the model stopped, or ran out of room).
  const open = first(OPENS, plain);
  if (open.at !== -1) {
    const body = objectAt(plain, open.at + open.len);
    const c = body ? parseCall(body) : null;
    if (c) calls.push(c); else { broken++; reasons.push(body ? whyBroken(body) : "cut off before its JSON object closed"); }
    plain = plain.slice(0, open.at);
  }

  plain = plain.trim();
  // Some replies are the bare JSON of a single call, with no block around it.
  if (!calls.length && !broken && /^\{[\s\S]*\}$/.test(plain)) {
    const c = parseCall(plain);
    if (c) return { text: "", calls: [c], broken: 0, reasons };
  }
  return { text: plain, calls, broken, reasons };
}

/** A malformed call must never pass as a finished answer: say so, so the step is visibly wrong instead of silently empty. */
export const brokenNote = (broken: number) =>
  `(${broken} tool call${broken === 1 ? " was" : "s were"} written in the wrong format and did NOT run - nothing was changed.)`;

/**
 * Appended to the transcript for the second try. A reply whose only call was unreadable used to end the step - and with
 * it the job - right after the model had said what it was about to do, leaving the work half done (an old section
 * removed, its replacement never placed).
 */
function retryNote(reasons: string[]): string {
  return [
    "",
    "YOUR LAST TRY AT THIS REPLY FAILED: its tool call could not be read, so NOTHING ran and nothing changed.",
    ...reasons.map((r) => `- the block was ${r}`),
    `The person has already seen the text of that try. Write ONLY the corrected ${OPEN} block(s) now, no text.`,
    `Each block holds ONE JSON object {"name": "...", "input": {...}}: inside strings write a double quote as \\" and a line break as \\n; no comments, no trailing commas.`,
  ].join("\n");
}
/** One retry: a second unreadable call is reported, not retried again. */
const RETRIES = 1;
/** Token counts of two tries, added up (the retry is paid for too). */
const addUsage = (a: any, b: any) => {
  if (!a || !b) return a ?? b ?? null;
  const out: any = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = typeof v === "number" && typeof a[k] === "number" ? a[k] + v : v;
  return out;
};

const usageOf = (u: any, costUsd?: number): LanguageModelV4Usage => {
  const n = (v: any) => (typeof v === "number" ? v : undefined);
  const noCache = n(u?.input_tokens) ?? 0;
  const cacheRead = n(u?.cache_read_input_tokens);
  const cacheWrite = n(u?.cache_creation_input_tokens);
  const output = n(u?.output_tokens) ?? 0;
  const think = n(u?.output_tokens_details?.thinking_tokens);
  return {
    inputTokens: { total: noCache + (cacheRead ?? 0) + (cacheWrite ?? 0), noCache, cacheRead, cacheWrite },
    outputTokens: { total: output, text: think ? Math.max(0, output - think) : output, reasoning: think },
    raw: { ...(u ?? {}), ...(costUsd !== undefined ? { total_cost_usd: costUsd } : {}) },
  };
};

/** The CLI's own errors, said in a way the person can act on. */
function cliError(msg: string, code: number | null): Error {
  const m = String(msg || "").trim();
  if (/authenticat|oauth|logged in|login|unauthorized|401/i.test(m)) {
    return new Error(`The Claude CLI is not signed in (${m.slice(0, 160)}). Run "claude auth login" on the backend machine, then try again.`);
  }
  if (/ENOENT|not recognized|no such file/i.test(m)) {
    return new Error(`The Claude Code CLI was not found on this machine. Install it from claude.com/claude-code, or set LC_CLAUDE_BIN to the full path of the executable.`);
  }
  if (/unknown option|unknown argument|unrecognized option/i.test(m)) {
    return new Error(`This Claude Code CLI is too old for Livecrafts (${m.slice(0, 120)}). Update it ("claude update", or reinstall from claude.com/claude-code) and try again.`);
  }
  if (/rate.?limit|usage limit|quota|too many requests/i.test(m)) {
    return new Error(`The Claude subscription refused for rate-limit or usage-limit reasons: ${m.slice(0, 200)}`);
  }
  return new Error(`Claude CLI failed${code !== null && code !== 0 ? ` (exit ${code})` : ""}: ${m.slice(0, 500) || "no output"}`);
}

/* ------------------------------------------------------------------ running it */

/** An empty directory to run in, so none of our CLAUDE.md, settings or project files reach the CLI. */
const scratch = () => {
  const d = path.join(os.tmpdir(), "livecrafts-claude-cli");
  fs.mkdirSync(d, { recursive: true });
  return d;
};

/**
 * One CLI step as data. Where it runs builds the command line from it - this machine (runLocal) or the person's own
 * computer through the connector (connector.ts), which builds the SAME flags itself: the backend never sends a
 * command line to someone's computer, only these fields.
 */
export interface CliJob { agent?: "claude" | "codex"; model: string; system: string; stdin: string; stream: boolean; effort?: string }

/** The command line for a job whose system prompt is in `systemFile`. Keep in step with tools/connector.mjs. */
export function jobArgs(job: CliJob, systemFile: string): string[] {
  return [
    ...baseArgs(job.model, systemFile, job.effort ?? ""),
    // stream-json input (the transcript as blocks) needs stream-json output; doGenerate just reads its last line.
    "--input-format", "stream-json",
    "--output-format", "stream-json", "--verbose",
    ...(job.stream ? ["--include-partial-messages"] : []),
  ];
}

function baseArgs(model: string, systemFile: string, effort: string): string[] {
  return [
    "--print",
    "--model", model,
    "--system-prompt-file", systemFile,
    "--tools", "",                       // no Bash, no file tools: it only answers
    "--safe-mode",                       // no CLAUDE.md, skills, plugins, hooks, custom agents
    "--strict-mcp-config",               // no MCP servers
    "--no-session-persistence",          // nothing written to ~/.claude/projects
    "--permission-prompts", "none",      // nothing may ever wait for a human in a terminal
    ...(effort ? ["--effort", effort] : []),
  ];
}

/**
 * The Claude subscription token for Claude Code on THIS server, pasted in the browser: the workspace's own
 * (Settings › Workspace) or, in the default workspace, the one in Settings › AI connections. "" = none.
 */
export function serverClaudeToken(): string {
  return wsContext.isolated() ? wsContext.credentials().claudeOauthToken ?? "" : secrets.claudeCliToken();
}

/**
 * Claude Code runs on the browser token only, with a config folder per workspace: never this machine's sign-in, a
 * token left in the server's environment or the backend's Anthropic key (in another workspace).
 */
const childEnv = () => {
  const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  const token = serverClaudeToken();
  if (!wsContext.isolated()) { if (token) env.CLAUDE_CODE_OAUTH_TOKEN = token; return env; }
  if (!token) throw new Error("This workspace has no Claude subscription. An admin can add one in Settings › Workspace (claude setup-token).");
  delete env.ANTHROPIC_API_KEY;
  env.CLAUDE_CODE_OAUTH_TOKEN = token;
  env.CLAUDE_CONFIG_DIR = workspaceCliDir("claude");
  return env;
};

/** This server can run Claude Code itself: a browser token for this workspace and the CLI installed here. */
async function serverBin(): Promise<Bin | null> {
  if (!serverClaudeToken()) return null;
  try { return await resolveBin(); } catch { return null; }
}

export interface Run { stdout: string; stderr: string; code: number | null }
export interface RunOpts { timeoutMs: number; abortSignal?: AbortSignal; /** --version only: no token needed to see that the CLI exists. */ plainEnv?: boolean }

/**
 * How to start the CLI on THIS machine. The name is not enough: Claude Code installs as a native `claude.exe`
 * (the installer), as a `claude.cmd` shim (npm on Windows, which node cannot spawn directly - it needs cmd.exe),
 * or as a plain `claude` on PATH everywhere else. We find out once instead of assuming.
 */
export interface Bin { cmd: string; prefix: string[]; label: string }

const asBin = (p: string): Bin =>
  process.platform === "win32" && /\.(cmd|bat)$/i.test(p)
    ? { cmd: process.env.ComSpec || "cmd.exe", prefix: ["/d", "/s", "/c", p], label: p } // node cannot spawn a .cmd itself
    : { cmd: p, prefix: [], label: p };

/** Every name worth trying, best first. LC_CLAUDE_BIN, when set, is the only one: a wrong path should say so. */
const candidates = (): Bin[] => {
  const pinned = process.env.LC_CLAUDE_BIN?.trim();
  if (pinned) return [asBin(pinned)];
  return process.platform === "win32"
    ? [asBin("claude.exe"), asBin("claude"), asBin("claude.cmd")]
    : [asBin("claude"), asBin(path.join(os.homedir(), ".local", "bin", "claude")), asBin("/usr/local/bin/claude")];
};

let binCache: { at: number; bin: Bin } | null = null;

/** The first candidate that answers `--version`, remembered for 5 minutes (an install can appear while we run). */
export async function resolveBin(force = false): Promise<Bin> {
  if (!force && binCache && Date.now() - binCache.at < 5 * 60_000) return binCache.bin;
  const tried: string[] = [];
  for (const bin of candidates()) {
    tried.push(bin.label);
    try {
      const v = await run(bin, ["--version"], "", { timeoutMs: 20_000, plainEnv: true });
      if (v.code === 0 && /\d+\.\d+/.test(v.stdout)) { binCache = { at: Date.now(), bin }; return bin; }
    } catch { /* this name is not it: try the next */ }
  }
  binCache = null;
  throw new Error(`The Claude Code CLI was not found on this machine (tried: ${tried.join(", ")}). Install it from claude.com/claude-code, or set LC_CLAUDE_BIN to the full path of the executable.`);
}

/** Spawns the CLI in the background, feeds it stdin, and (optionally) hands every NDJSON line to onEvent. */
function run(bin: Bin, args: string[], stdin: string, o: RunOpts, onEvent?: (ev: any) => void): Promise<Run> {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(bin.cmd, [...bin.prefix, ...args], { cwd: scratch(), windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: o.plainEnv ? { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: undefined } : childEnv() });
    } catch (e) { return reject(cliError(String((e as Error).message), null)); }

    let stdout = "", stderr = "", buf = "", done = false;
    const kill = () => { try { child.kill(); } catch { /* already gone */ } };
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      o.abortSignal?.removeEventListener("abort", onAbort);
      fn();
    };
    const timer = setTimeout(() => { kill(); finish(() => reject(new Error(`The Claude CLI did not answer within ${Math.round(o.timeoutMs / 1000)}s.`))); }, o.timeoutMs);
    const onAbort = () => { kill(); finish(() => reject(new Error("aborted"))); };
    if (o.abortSignal?.aborted) { kill(); return reject(new Error("aborted")); }
    o.abortSignal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d: string) => {
      if (!onEvent) { stdout += d; return; }
      buf += d;
      let nl: number;
      while ((nl = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try { onEvent(JSON.parse(line)); } catch { /* a log line, not JSON */ }
      }
    });
    child.stderr.on("data", (d: string) => { stderr += d.slice(0, 4000); });
    child.on("error", (e) => { kill(); finish(() => reject(cliError(String(e.message), null))); });
    child.on("close", (code) => finish(() => {
      if (onEvent && buf.trim()) { try { onEvent(JSON.parse(buf.trim())); } catch { /* a partial last line */ } }
      resolve({ stdout, stderr, code });
    }));

    child.stdin.on("error", () => { /* the CLI closed stdin first */ });
    child.stdin.end(stdin);
  });
}

/** Runs one step with the CLI on THIS machine: the system prompt goes in a scratch file for the length of the run. */
async function runLocal(bin: Bin, job: CliJob, o: RunOpts, onEvent?: (ev: any) => void): Promise<Run> {
  const file = path.join(scratch(), `sys-${id("")}.txt`);
  fs.writeFileSync(file, job.system, "utf8");
  try { return await run(bin, jobArgs(job, file), job.stdin, o, onEvent); }
  finally { try { fs.unlinkSync(file); } catch { /* best effort */ } }
}

/** stdin for the CLI: one stream-json message, its content the transcript's blocks (see render). */
export function stdinFor(blocks: Block[]): string {
  return `${JSON.stringify({ type: "user", message: { role: "user", content: blocks } })}\n`;
}

/* ------------------------------------------------------------------ the provider */

export function claudeCliModel(modelId: string, settings: ClaudeCliSettings = {}): LanguageModelV4 {
  // Found on first use, not here: the model object is built long before a step runs, and an install (or a fixed
  // LC_CLAUDE_BIN) can appear in between.
  const bin = () => (settings.bin ? Promise.resolve(asBin(settings.bin)) : resolveBin());
  // The person's computer, when it is connected (a hosted backend has no CLI of its own); otherwise this machine.
  // A browser token (and the CLI on this server) runs it here; else the connected computer; else this machine.
  const exec = async (job: CliJob, o: RunOpts, onEvent?: (ev: any) => void) => {
    if (settings.bin) return runLocal(await bin(), job, o, onEvent);
    const here = await serverBin();
    if (here) return runLocal(here, job, o, onEvent);
    return connector.connected() ? connector.run(job, o, onEvent) : runLocal(await bin(), job, o, onEvent);
  };
  const timeoutMs = settings.timeoutMs ?? DEFAULTS.timeoutMs();
  const maxTool = settings.maxToolResultChars ?? DEFAULTS.maxToolResultChars;

  /** This step as a job: the system prompt and the transcript. */
  const prepare = (o: LanguageModelV4CallOptions, stream: boolean, retry?: string) => {
    const r = render(o, maxTool);
    // The retry note is a block of its own at the end, so even the retry reads the transcript from the cache.
    const stdin = stdinFor(retry ? [...r.blocks, { type: "text", text: retry }] : r.blocks);
    const job: CliJob = { model: modelId, system: r.system, stdin, stream, effort: settings.effort ?? DEFAULTS.effort() };
    return { ...r, job };
  };

  /** The result event: the last line of stream-json output (or the one object of the older json output). */
  const resultOf = (stdout: string, stderr: string, code: number | null) => {
    const lines = stdout.split("\n").map((l) => l.trim()).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const o = JSON.parse(lines[i]);
        if (o && (o.type === "result" || typeof o.result === "string")) return o;
      } catch { /* not JSON */ }
    }
    throw cliError(stderr || stdout, code);
  };

  return {
    specificationVersion: "v4",
    provider: "claude-cli",
    modelId,
    supportedUrls: {},

    async doGenerate(o): Promise<LanguageModelV4GenerateResult> {
      let res: any, retry: string | undefined, usage: any = null, cost = 0, said = "";
      let reply: ReturnType<typeof parseReply>, warnings: ReturnType<typeof prepare>["warnings"] = [];
      for (let attempt = 0; ; attempt++) {
        const p = prepare(o, false, retry);
        warnings = p.warnings;
        const out = await exec(p.job, { timeoutMs, abortSignal: o.abortSignal });
        res = resultOf(out.stdout, out.stderr, out.code);
        if (res.is_error || res.subtype === "error_during_execution") throw cliError(String(res.result ?? res.error ?? out.stderr), out.code);
        usage = addUsage(usage, res.usage);
        cost += typeof res.total_cost_usd === "number" ? res.total_cost_usd : 0;
        reply = parseReply(String(res.result ?? ""));
        said = [said, reply.text].filter(Boolean).join("\n\n");
        if (!reply.broken || reply.calls.length || attempt >= RETRIES) break;
        retry = retryNote(reply.reasons);
      }

      const { calls, broken } = reply;
      const content: LanguageModelV4Content[] = [];
      const say = broken && !calls.length ? `${said}\n\n${brokenNote(broken)}`.trim() : said;
      if (say) content.push({ type: "text", text: say });
      for (const c of calls) content.push({ type: "tool-call", toolCallId: id("call_"), toolName: c.name, input: JSON.stringify(c.input ?? {}) });

      return {
        content,
        finishReason: { unified: calls.length ? "tool-calls" : "stop", raw: res.stop_reason ?? undefined },
        usage: usageOf(usage, cost || undefined),
        warnings,
        response: { id: res.session_id, modelId, timestamp: new Date() },
      };
    },

    async doStream(o) {
      // Streamed, so the chat shows the CLI's words as they arrive. The <tool_call> blocks are held back and become
      // real tool calls - they are never shown as text.
      const p = prepare(o, true);
      const textId = id("txt_");

      const stream = new ReadableStream<LanguageModelV4StreamPart>({
        start: async (ctrl) => {
          ctrl.enqueue({ type: "stream-start", warnings: p.warnings });

          // Per try (see retryNote): what the model wrote this time. `open` and the totals span both tries.
          let calls: { name: string; input: unknown }[] = [], reasons: string[] = [];
          let held = "", full = "", errored = "", line = "", broken = 0;
          let fabricating = false; // the model started writing its own "tool results": everything after is dropped
          let usage: any = null, cost: number | undefined;
          let open = false, sep = "", stopRaw: string | undefined, sessionId: string | undefined;
          let totalUsage: any = null, totalCost = 0;

          const emit = (t: string) => {
            if (!t) return;
            if (!open) { ctrl.enqueue({ type: "text-start", id: textId }); open = true; }
            if (sep) { t = sep + t; sep = ""; }
            ctrl.enqueue({ type: "text-delta", id: textId, delta: t });
          };
          /**
           * Text leaves here a whole line at a time: a line is only sent on once it cannot turn out to be the model
           * writing its own tool result (those always start a line). A half-written tag is held back too.
           */
          const feed = (t: string) => {
            if (fabricating || !t) return;
            line += t;
            for (let nl = line.indexOf("\n"); nl !== -1; nl = line.indexOf("\n")) {
              const done = line.slice(0, nl + 1);
              line = line.slice(nl + 1);
              if (FABRICATED.test(done)) { fabricating = true; line = ""; return; }
              emit(done);
            }
          };
          const flush = () => { if (!fabricating && line && !FABRICATED.test(line)) { emit(line); } line = ""; };

          /** Text may hold the start of a tool-call block: pass on what is certainly plain text, keep the rest back. */
          const push = (delta: string) => {
            full += delta;
            if (fabricating) return;
            held += delta;
            for (;;) {
              const s = first(OPENS, held);
              if (s.at === -1) break;
              const e = first(CLOSES, held, s.at + s.len);
              if (e.at === -1) { feed(held.slice(0, s.at)); held = held.slice(s.at); return; } // the block is still arriving
              feed(held.slice(0, s.at));
              const body = held.slice(s.at + s.len, e.at);
              const c = parseCall(body);
              if (c) calls.push(c); else { broken++; reasons.push(whyBroken(body)); }
              held = held.slice(e.at + e.len);
            }
            let keep = 0; // whatever could still grow into an opening tag
            for (let k = Math.min(LONGEST_OPEN - 1, held.length); k > 0; k--) {
              if (couldOpen(held.slice(held.length - k))) { keep = k; break; }
            }
            feed(held.slice(0, held.length - keep));
            held = held.slice(held.length - keep);
          };

          const onEvent = (ev: any) => {
            if (!ev || typeof ev !== "object") return;
            if (ev.type === "stream_event") {
              const e = ev.event;
              if (e?.type === "content_block_delta" && e.delta?.type === "text_delta" && typeof e.delta.text === "string") push(e.delta.text);
              if (e?.type === "message_delta" && e.usage) usage = { ...(usage ?? {}), ...e.usage };
              return;
            }
            if (ev.type === "assistant" && ev.message) {
              // Builds that stream no partial messages: the whole text arrives here at once.
              if (!full) for (const b of ev.message.content ?? []) if (b?.type === "text" && typeof b.text === "string") push(b.text);
              if (ev.message.usage) usage = { ...(usage ?? {}), ...ev.message.usage };
              if (ev.message.stop_reason) stopRaw = ev.message.stop_reason;
              return;
            }
            if (ev.type === "system" && ev.session_id) sessionId = ev.session_id;
            if (ev.type === "result") {
              if (ev.usage) usage = { ...(usage ?? {}), ...ev.usage };
              if (typeof ev.total_cost_usd === "number") cost = ev.total_cost_usd;
              if (ev.stop_reason) stopRaw = ev.stop_reason;
              if (ev.is_error) errored = String(ev.result ?? ev.error ?? "the CLI reported an error");
              if (!full && typeof ev.result === "string") push(ev.result);
            }
          };

          try {
            let job = p.job;
            for (let attempt = 0; ; attempt++) {
              calls = []; reasons = []; held = ""; full = ""; errored = ""; line = ""; broken = 0; fabricating = false; usage = null; cost = undefined;
              const out = await exec(job, { timeoutMs, abortSignal: o.abortSignal }, onEvent);
              totalUsage = addUsage(totalUsage, usage);
              totalCost += cost ?? 0;
              if (errored) throw cliError(errored, out.code);
              if (out.code !== 0 && !full.trim() && !calls.length) throw cliError(out.stderr || "the CLI exited without an answer", out.code);
              if (held) {
                // A block that never closed: take the call out of it by counting braces, and never show the tag as text.
                const at = first(OPENS, held);
                if (at.at === -1) feed(held);
                else {
                  feed(held.slice(0, at.at));
                  const body = objectAt(held, at.at + at.len);
                  const c = body ? parseCall(body) : null;
                  if (c) calls.push(c); else { broken++; reasons.push(body ? whyBroken(body) : "cut off before its JSON object closed"); }
                }
                held = "";
              }
              flush();
              if (!broken || calls.length || attempt >= RETRIES) break;
              // Only the call was wrong: ask again for just the call, instead of ending the step with the work half done.
              job = prepare(o, true, retryNote(reasons)).job;
              if (open) sep = "\n\n";
            }
            if (broken && !calls.length) emit((open ? "\n\n" : "") + brokenNote(broken));
            if (open) ctrl.enqueue({ type: "text-end", id: textId });
            for (const c of calls) ctrl.enqueue({ type: "tool-call", toolCallId: id("call_"), toolName: c.name, input: JSON.stringify(c.input ?? {}) });
            ctrl.enqueue({ type: "response-metadata", id: sessionId, modelId, timestamp: new Date() });
            ctrl.enqueue({ type: "finish", usage: usageOf(totalUsage, totalCost || undefined), finishReason: { unified: calls.length ? "tool-calls" : "stop", raw: stopRaw } });
          } catch (e) {
            if (open) ctrl.enqueue({ type: "text-end", id: textId });
            ctrl.enqueue({ type: "error", error: e });
            ctrl.enqueue({ type: "finish", usage: usageOf(totalUsage, totalCost || undefined), finishReason: { unified: "error", raw: stopRaw } });
          } finally {
            ctrl.close();
          }
        },
      });

      return { stream, request: { body: { model: modelId, via: connector.connected() ? "connector" : "local" } } };
    },
  };
}

/* ------------------------------------------------------------------ is it usable? */

export interface CliStatus {
  models?: string[];
  /** The CLI answered `--version`. */
  installed: boolean;
  version?: string;
  /** It has credentials it can use right now (a subscription login, or an API key in the backend's environment). */
  loggedIn: boolean;
  /** "subscription" (claude auth login), "apiKey" / "bedrock" / "vertex" (the environment), or what the CLI reported. */
  authMethod?: string;
  /** Installed AND signed in: the only thing the rest of the app should test. */
  ready: boolean;
  /** What is wrong, in one line. */
  error?: string;
  /** The one thing the person has to do about it - shown in the UI, so keep it a command or a short instruction. */
  fix?: string;
  /** Which executable answered, so a wrong LC_CLAUDE_BIN is visible. */
  bin?: string;
}

/** Per workspace: each one runs on its own token. */
const cached = new Map<string, { at: number; status: CliStatus }>();

/** The CLI also runs on a key from the environment, with no `claude auth login` at all. */
function envAuth(): string | null {
  if (process.env.CLAUDE_CODE_USE_BEDROCK === "1") return "bedrock";
  if (process.env.CLAUDE_CODE_USE_VERTEX === "1") return "vertex";
  if (process.env.ANTHROPIC_API_KEY) return "apiKey";
  if (process.env.ANTHROPIC_AUTH_TOKEN) return "authToken";
  return null;
}

/**
 * Whether this machine can answer at all (cached for 30s; `force` re-reads at once, which is what the UI's
 * "Check again" does after someone has just run `claude auth login`).
 */
export async function claudeCliStatus(force = false): Promise<CliStatus> {
  // A connected computer answers instead of this machine (see exec in claudeCliModel), so its CLI is the one that counts.
  const here = await serverBin();
  if (!here && wsContext.isolated()) {
    const viaComputer = connector.cliStatus();
    if (viaComputer) return viaComputer;
    const has = !!wsContext.credentials().claudeOauthToken;
    return has ? { installed: true, loggedIn: true, ready: true } : { installed: true, loggedIn: false, ready: false, error: "This workspace has no Claude subscription.", fix: "Settings › AI connections: connect Your computer, or paste a token from claude setup-token." };
  }
  const remote = here ? null : connector.cliStatus();
  if (remote) return remote;
  const key = wsContext.current() ?? "ws_default";
  const hit = cached.get(key);
  if (!force && hit && Date.now() - hit.at < 30_000) return hit.status;
  const status: CliStatus = { installed: false, loggedIn: false, ready: false };
  try {
    const bin = await resolveBin(force);
    status.bin = bin.label;

    const v = await run(bin, ["--version"], "", { timeoutMs: 20_000 });
    if (v.code !== 0) throw cliError(v.stderr || v.stdout, v.code);
    status.installed = true;
    status.version = v.stdout.trim().split("\n")[0]?.slice(0, 60);

    const a = await run(bin, ["auth", "status"], "", { timeoutMs: 25_000 });
    const at = a.stdout.indexOf("{");
    const o = at === -1 ? {} : JSON.parse(a.stdout.slice(at));
    status.loggedIn = !!o.loggedIn;
    status.authMethod = typeof o.authMethod === "string" && o.authMethod !== "none" ? o.authMethod : undefined;

    if (!status.loggedIn) {
      // No subscription login, but a key in the backend's own environment works just as well.
      const env = envAuth();
      if (env) { status.loggedIn = true; status.authMethod = env; }
      else {
        status.error = "The Claude CLI is installed but not signed in.";
        status.fix = "Run claude setup-token on your computer and paste the token in Settings › AI connections.";
      }
    }
  } catch (e) {
    const msg = String((e as Error).message ?? e).slice(0, 300);
    status.error = msg;
    status.fix = status.installed
      ? 'Run "claude auth login" on the backend machine, then press Check again.'
      : "Connect your computer (Integrations → AI models → Your computer), or install Claude Code on the backend machine.";
  }
  status.ready = status.installed && status.loggedIn;
  cached.set(key, { at: Date.now(), status });
  return status;
}

export interface ClaudeNativeMcpOpts {
  model: string;
  systemPrompt: string;
  prompt: string;
  mcpUrl: string;
  mcpHeaders?: Record<string, string>;
  effort?: string;
  timeoutMs?: number;
  abortSignal?: AbortSignal;
  onTextDelta?: (delta: string) => void;
  onTextEnd?: (text: string) => void;
}

/**
 * Run a single continuous Claude Code CLI session wired directly to Livecrafts via StreamableHTTP MCP (--mcp-config).
 * Eliminates per-step XML <tool_call> respawns: Claude drives its own native parallel tool loop & Agent subagents.
 */
export async function runClaudeNativeMcp(o: ClaudeNativeMcpOpts) {
  const bin = await resolveBin();
  const token = id("");
  const sysFile = path.join(scratch(), `mcp-sys-${token}.txt`);
  const mcpFile = path.join(scratch(), `mcp-cfg-${token}.json`);
  fs.writeFileSync(sysFile, o.systemPrompt, "utf8");
  fs.writeFileSync(mcpFile, JSON.stringify({
    mcpServers: {
      livecrafts: {
        type: "http",
        url: o.mcpUrl,
        ...(o.mcpHeaders && Object.keys(o.mcpHeaders).length ? { headers: o.mcpHeaders } : {}),
      },
    },
  }), "utf8");

  // A session of its own (not the person's history): so a reply that only WROTE a tool call can be resumed below.
  const session = randomUUID();
  const base = [
    "--print",
    "--model", o.model,
    "--system-prompt-file", sysFile,
    "--mcp-config", mcpFile,
    "--strict-mcp-config",
    "--permission-mode", "bypassPermissions",
    "--allowedTools", "mcp__livecrafts__*,Agent",
    "--input-format", "stream-json",
    "--output-format", "stream-json",
    "--verbose",
    "--include-partial-messages",
    ...(o.effort ? ["--effort", o.effort] : []),
  ];

  let block = "";
  let finalText = "";
  let usage: any = null;
  let cost = 0;
  let errored = "";

  try {
    let out = await once([...base, "--session-id", session], o.prompt);
    // Claude sometimes ends its turn by WRITING a call (<invoke name=…>) instead of making it: nothing ran, and the
    // run used to stop there (a routine's AI fix step: 0 changes in 11 s). Resume the same session and say so.
    for (let nudge = 0; nudge < 2 && !errored && TEXT_CALL.test(finalText); nudge++) {
      const name = /<invoke\s+name\s*=\s*["']([\w.:-]+)/i.exec(finalText)?.[1] ?? "";
      finalText = "";
      out = await once([...base, "--resume", session],
        `Your last message WROTE a tool call as text${name ? ` (${name})` : ""}. It did NOT run and nothing changed. ` +
        `Call the real tool instead${name && !name.startsWith("mcp__") ? ` (mcp__livecrafts__${name})` : ""}, then carry on with the task until it is done.`);
    }
    if (block) o.onTextEnd?.(block);
    if (errored) throw cliError(errored, out.code);
    if (out.code !== 0 && !finalText.trim()) throw cliError(out.stderr || "Claude CLI exited with no output", out.code);
    return {
      text: finalText || block,
      usage: usageOf(usage, cost || undefined),
      costUsd: cost || undefined,
    };
  } finally {
    try { fs.unlinkSync(sysFile); } catch { /* ignore */ }
    try { fs.unlinkSync(mcpFile); } catch { /* ignore */ }
  }

  function once(args: string[], text: string) {
    return run(bin, args, stdinFor([{ type: "text", text }]), {
      timeoutMs: o.timeoutMs ?? DEFAULTS.timeoutMs(),
      abortSignal: o.abortSignal,
    }, (ev) => {
      if (!ev || typeof ev !== "object") return;
      if (ev.type === "stream_event") {
        const e = ev.event;
        if (e?.type === "content_block_delta" && e.delta?.type === "text_delta" && typeof e.delta.text === "string") {
          block += e.delta.text;
          o.onTextDelta?.(e.delta.text);
        } else if (e?.type === "content_block_stop" && block) {
          o.onTextEnd?.(block);
          block = "";
        }
        if (e?.type === "message_delta" && e.usage) usage = { ...(usage ?? {}), ...e.usage };
      } else if (ev.type === "assistant" && ev.message) {
        if (ev.message.usage) usage = { ...(usage ?? {}), ...ev.message.usage };
      } else if (ev.type === "result") {
        if (ev.usage) usage = { ...(usage ?? {}), ...ev.usage };
        if (typeof ev.total_cost_usd === "number") cost += ev.total_cost_usd;
        if (ev.is_error) errored = String(ev.result ?? ev.error ?? "Claude MCP run failed");
        if (typeof ev.result === "string") finalText = ev.result;
      }
    });
  }
}

/** A reply that wrote a tool call as text instead of making it (native MCP mode). */
export const TEXT_CALL = /<invoke\s+name\s*=|<tool[_-]?call>|<function_calls>/i;
