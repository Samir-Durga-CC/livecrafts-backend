import type { ModelMessage } from "ai";

/**
 * How full a chat's context is, and compacting it.
 *
 * Every step of a chat sends the whole history to the model: the person's requests, the answers, and every tool call
 * and result (page maps, PageSpeed reports, file contents). Tool results are most of it. Compacting keeps what the
 * person and the assistant SAID, turns the tool traffic of older turns into one line per call, and keeps the last
 * turns word for word. No model call: free, instant, and the same input always gives the same result.
 */
const HEAD = "[Earlier in this chat - compacted. Tool results were removed; check the site again if you need details.]\n";
const ACK = "Understood - I have the earlier conversation.";
const TOKENS_PER_CHAR = 1 / 4; // rough, for mixed English + JSON; the card says "about"

const textOf = (c: any): string => typeof c === "string" ? c
  : Array.isArray(c) ? c.map((p: any) => p?.type === "text" ? p.text : p?.type === "tool-call" ? `${p.toolName}(${JSON.stringify(p.input ?? p.args ?? {})})`
    : p?.type === "tool-result" ? JSON.stringify(p.output ?? p.result ?? "") : p?.type === "image" || p?.type === "file" ? "[image]" : "").join("\n")
  : JSON.stringify(c ?? "");

export interface ContextInfo {
  tokens: number; window: number; percent: number;
  parts: { label: string; tokens: number }[];
  messages: number; compactedAt?: string;
}

/** The model's context window, by name (rough: the card is a gauge, not a bill). */
export function windowOf(model: string): number {
  const m = model.toLowerCase();
  if (/claude|sonnet|opus|haiku|fable/.test(m)) return 200_000;
  if (/gpt-5|gpt-4\.1|o3|o4/.test(m)) return 400_000;
  if (/gemini/.test(m)) return 1_000_000;
  return 128_000;
}

export function measure(messages: ModelMessage[], systemChars: number, model: string, compactedAt?: string): ContextInfo {
  let said = 0, tools = 0, images = 0;
  for (const m of messages) {
    const c: any = (m as any).content;
    if (Array.isArray(c)) {
      for (const p of c) {
        if (p?.type === "text") said += p.text.length;
        else if (p?.type === "image" || p?.type === "file") images += 1;
        else tools += textOf([p]).length;
      }
    } else said += textOf(c).length;
  }
  const t = (n: number) => Math.round(n * TOKENS_PER_CHAR);
  const parts = [
    { label: "Instructions and site", tokens: t(systemChars) },
    { label: "Conversation", tokens: t(said) },
    { label: "Tool results", tokens: t(tools) },
    { label: "Images", tokens: images * 1_600 },
  ];
  const tokens = parts.reduce((s, p) => s + p.tokens, 0);
  const window = windowOf(model);
  return { tokens, window, percent: Math.min(100, Math.round((tokens / window) * 100)), parts, messages: messages.length, compactedAt };
}

/** Keep the last `keepTurns` user turns as they are; older turns become their words plus a one-line list of steps. */
export function compactMessages(messages: ModelMessage[], keepTurns = 2): { messages: ModelMessage[]; removedChars: number } {
  const userIdx = messages.map((m, i) => (m.role === "user" ? i : -1)).filter((i) => i >= 0);
  if (userIdx.length <= keepTurns) return { messages, removedChars: 0 };
  const cut = userIdx[userIdx.length - keepTurns];
  const old = messages.slice(0, cut), recent = messages.slice(cut);
  const lines: string[] = [];
  let steps: string[] = [];
  const flush = () => { if (steps.length) { lines.push(`  (steps: ${[...new Set(steps)].slice(0, 12).join(", ")}${steps.length > 12 ? ", …" : ""})`); steps = []; } };
  for (const m of old) {
    const c: any = (m as any).content;
    const words = textOf(Array.isArray(c) ? c.filter((p: any) => p?.type === "text") : c);
    if (m.role === "user" && words.startsWith(HEAD)) { flush(); lines.push(...words.slice(HEAD.length).split("\n").filter(Boolean)); continue; } // an earlier compaction: keep all of it
    if (m.role === "assistant" && words === ACK) continue;
    if (m.role === "user") { flush(); lines.push(`PERSON: ${words.slice(0, 1500)}`); }
    else if (m.role === "assistant") {
      if (Array.isArray(c)) for (const p of c) if (p?.type === "tool-call") steps.push(p.toolName);
      const said = textOf(Array.isArray(c) ? c.filter((p: any) => p?.type === "text") : c).trim();
      if (said) { flush(); lines.push(`ASSISTANT: ${said.slice(0, 2000)}`); }
    }
  }
  flush();
  const summary: ModelMessage = {
    role: "user",
    content: [{ type: "text", text: HEAD + lines.join("\n") }],
  } as ModelMessage;
  const ack: ModelMessage = { role: "assistant", content: [{ type: "text", text: ACK }] } as ModelMessage;
  const before = old.reduce((s, m) => s + textOf((m as any).content).length, 0);
  return { messages: [summary, ack, ...recent], removedChars: Math.max(0, before - lines.join("\n").length) };
}
