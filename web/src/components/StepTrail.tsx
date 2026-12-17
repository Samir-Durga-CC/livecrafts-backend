import { useEffect, useState } from "react";
import { fileUrl } from "../api";
import { Icon } from "../icons";
import type { ToolItem } from "../util";
import "./steps.css";

/**
 * What the agent did, step by step, the way a coding agent shows it: one quiet line ("Opened page, clicked, captured
 * page in 3 steps") that opens into the steps, each with what it acted on and, for browser steps, a small picture of
 * what the agent saw right after. Every step opens further (its input, its result, the full picture). Nothing is
 * hidden from the person, but nothing takes room until they ask.
 */

/** The tool's own name, without the MCP server prefix or the subagent that ran it. */
export function baseTool(name: string): string {
  return name.replace(/\s*\(.*\)$/, "").replace(/^mcp__(livecrafts?|steel|playwright)__/, "").replace(/^(livecraft|steel)_/, "");
}
/** The subagent a step ran in ("Bash (Check mobile)"), if any. */
const agentOf = (name: string) => /\(([^)]+)\)$/.exec(name)?.[1];

type Words = [doing: string, done: string, short: string];
const WORDS: Record<string, Words> = {
  // the browser (Playwright MCP, on Steel)
  browser_navigate: ["Opening page", "Opened page", "opened page"], browser_navigate_back: ["Going back", "Went back", "went back"],
  browser_click: ["Clicking", "Clicked", "clicked"], browser_type: ["Typing", "Typed", "typed"], browser_fill_form: ["Filling the form", "Filled the form", "filled form"],
  browser_press_key: ["Pressing key", "Pressed key", "pressed key"], browser_hover: ["Hovering", "Hovered", "hovered"],
  browser_select_option: ["Choosing an option", "Chose an option", "chose option"], browser_drag: ["Dragging", "Dragged", "dragged"],
  browser_wait_for: ["Waiting", "Waited", "waited"], browser_snapshot: ["Reading page", "Read page", "read page"],
  browser_take_screenshot: ["Capturing page", "Captured page", "captured page"], browser_evaluate: ["Running page script", "Ran page script", "ran script"],
  browser_tabs: ["Switching tab", "Switched tab", "switched tab"], browser_resize: ["Resizing", "Resized", "resized"], browser_close: ["Closing page", "Closed page", "closed page"],
  browser_file_upload: ["Uploading file", "Uploaded file", "uploaded file"], browser_handle_dialog: ["Answering dialog", "Answered dialog", "answered dialog"],
  browser_console_messages: ["Reading console", "Read console", "read console"], browser_network_requests: ["Reading network", "Read network", "read network"],
  browser_open: ["Opening browser", "Opened browser", "opened browser"], browser_fill: ["Typing", "Filled field", "typed"], browser_scroll: ["Scrolling", "Scrolled", "scrolled"],
  browser_screenshot: ["Capturing page", "Captured page", "captured page"],
  request_sign_in: ["Waiting for you to sign in", "You signed in", "you signed in"],
  create_website: ["Making the website", "Made the website", "made website"], list_websites: ["Listing websites", "Listed websites", "listed websites"],
  website: ["Checking the website's machine", "Checked the website's machine", "checked the website's machine"],
  // the agent's own machine (Claude Code and OpenCode names)
  Bash: ["Running command", "Ran command", "ran command"], bash: ["Running command", "Ran command", "ran command"],
  Read: ["Reading file", "Read file", "read file"], read: ["Reading file", "Read file", "read file"],
  Edit: ["Editing file", "Edited file", "edited file"], MultiEdit: ["Editing file", "Edited file", "edited file"], edit: ["Editing file", "Edited file", "edited file"],
  Write: ["Writing file", "Wrote file", "wrote file"], write: ["Writing file", "Wrote file", "wrote file"],
  Glob: ["Finding files", "Found files", "found files"], glob: ["Finding files", "Found files", "found files"], Grep: ["Searching files", "Searched files", "searched"], grep: ["Searching files", "Searched files", "searched"],
  LS: ["Listing files", "Listed files", "listed files"], list: ["Listing files", "Listed files", "listed files"],
  WebFetch: ["Fetching page", "Fetched page", "fetched page"], webfetch: ["Fetching page", "Fetched page", "fetched page"], WebSearch: ["Searching the web", "Searched the web", "searched web"],
  Task: ["Running subagent", "Subagent finished", "subagent"], Agent: ["Running subagent", "Subagent finished", "subagent"], task: ["Running subagent", "Subagent finished", "subagent"],
  NotebookEdit: ["Editing notebook", "Edited notebook", "edited notebook"],
};

export const isTrailTool = (name: string) => !!WORDS[baseTool(name)];
/** Words for tools this file does not know (the Livecraft ones): the chat's own labels. */
let fallback: { doing: (t: string) => string; done: (t: string) => string } = { doing: (t) => baseTool(t), done: (t) => baseTool(t) };
export function setStepWords(f: typeof fallback) { fallback = f; }
export const stepDoing = (name: string) => WORDS[baseTool(name)]?.[0] ?? fallback.doing(baseTool(name));
export const stepDone = (name: string) => WORDS[baseTool(name)]?.[1] ?? fallback.done(baseTool(name));

const cut = (s: unknown, n = 90) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
const host = (u: unknown) => { try { const x = new URL(String(u)); return x.host + (x.pathname === "/" ? "" : x.pathname); } catch { return cut(u, 60); } };

/** What the step acted on, in a few words: the address, the element, the text, the command, the file. */
export function stepTarget(it: ToolItem): string {
  const i = it.input ?? {};
  const t = baseTool(it.tool);
  if (t === "browser_navigate") return host(i.url);
  if (t === "browser_click" || t === "browser_hover" || t === "browser_drag") return cut(i.element ?? i.startElement ?? i.ref, 70);
  if (t === "browser_type" || t === "browser_fill") return `${cut(i.element ?? i.selector, 40)}${i.text ?? i.value ? ` · “${cut(i.text ?? i.value, 40)}”` : ""}`;
  if (t === "browser_press_key") return String(i.key ?? "");
  if (t === "browser_wait_for") return i.text ? `for “${cut(i.text, 50)}”` : i.time ? `${i.time}s` : i.textGone ? `until “${cut(i.textGone, 40)}” is gone` : "";
  if (t === "browser_evaluate") return cut(i.function ?? i.script, 70);
  if (t === "browser_tabs") return [i.action, i.index].filter((x) => x != null).join(" ");
  if (t === "browser_select_option") return `${cut(i.element, 40)} · ${(i.values ?? []).join(", ")}`;
  if (/^(Bash|bash)$/.test(t)) return cut(i.description || i.command, 80);
  if (/^(Read|read|Edit|MultiEdit|edit|Write|write|NotebookEdit)$/.test(t)) return String(i.file_path ?? i.filePath ?? i.path ?? "").replace(/^\/work\//, "");
  if (/^(Glob|glob|Grep|grep)$/.test(t)) return cut(i.pattern, 60);
  if (/^(WebFetch|webfetch)$/.test(t)) return host(i.url);
  if (t === "WebSearch") return cut(i.query, 60);
  if (/^(Task|Agent|task)$/.test(t)) return cut(i.description, 60);
  if (t === "request_sign_in") return cut(i.reason, 80);
  if (t === "create_website") return cut(i.name, 60);
  if (it.ui?.url && t.startsWith("browser_")) return host(it.ui.url);
  return "";
}

/** "Opened page, clicked, captured page in 3 steps" (or, while working, what it does now). */
export function trailSummary(items: ToolItem[]): string {
  const running = items.find((i) => i.state === "running");
  const done = items.filter((i) => i.state !== "running");
  const verbs: string[] = [];
  for (const it of done) { const w = WORDS[baseTool(it.tool)]?.[2] ?? stepDone(it.tool).replace(/^\w/, (c) => c.toLowerCase()); if (verbs[verbs.length - 1] !== w) verbs.push(w); }
  const uniq = [...new Set(verbs)];
  const said = (uniq.length > 3 ? `${uniq.slice(0, 3).join(", ")} and more` : uniq.join(", ")).replace(/^\w/, (c) => c.toUpperCase());
  if (running) return `${stepDoing(running.tool)}…${done.length ? ` · ${done.length} done` : ""}`;
  return `${said} in ${done.length} ${done.length === 1 ? "step" : "steps"}`;
}

function useShot(id?: string, load = true) {
  const [src, setSrc] = useState("");
  useEffect(() => { if (id && load && !src) fileUrl(id).then(setSrc).catch(() => setSrc("")); }, [id, load, src]);
  return src;
}

function Mini({ id }: { id: string }) {
  const src = useShot(id);
  return src ? <img className="trail-mini" src={src} alt="" /> : <span className="trail-mini ph" />;
}

function Step({ it, n }: { it: ToolItem; n: number }) {
  const [open, setOpen] = useState(false);
  const shotId = it.ui?.screenshotId ? String(it.ui.screenshotId) : undefined;
  const big = useShot(shotId, open);
  const target = stepTarget(it);
  const agent = agentOf(it.tool);
  const label = it.state === "running" ? stepDoing(it.tool) : stepDone(it.tool);
  return (
    <li className={`trail-step ${it.state}`}>
      <button type="button" className="trail-row" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="trail-ico" aria-hidden>{it.state === "running" ? <span className="spin" /> : it.state === "failed" ? <Icon.Close size={11} /> : <span className="trail-n num">{n}</span>}</span>
        <span className="trail-label">{label}</span>
        {target && <span className="trail-target">{target}</span>}
        {agent && <span className="trail-agent">{agent}</span>}
        {it.state === "failed" && <span className="trail-sr">failed</span>}
        {shotId && !open && <Mini id={shotId} />}
        <Icon.ChevronRight size={12} className={`trail-chev ${open ? "open" : ""}`} />
      </button>
      {open && (
        <div className="trail-detail">
          {shotId && (big ? <a href={big} target="_blank" rel="noreferrer"><img className="trail-shot" src={big} alt={`What the agent saw after: ${label}`} /></a> : <div className="trail-shot ph" />)}
          {it.ui?.url && <div className="trail-url mono">{String(it.ui.url)}</div>}
          {it.state === "failed" && it.error && <div className="trail-err">{it.error}</div>}
          {it.ui?.summary && it.state !== "failed" && <pre className="trail-out">{String(it.ui.summary)}</pre>}
          <pre className="trail-in">{JSON.stringify(it.input ?? {}, null, 2)}</pre>
        </div>
      )}
    </li>
  );
}

/** The collapsed line plus, when open, every step. */
export function StepTrail({ items, onBrowser }: { items: ToolItem[]; onBrowser?: () => void }) {
  const [open, setOpen] = useState(false);
  const running = items.some((i) => i.state === "running");
  const failed = items.filter((i) => i.state === "failed").length;
  const lastShot = [...items].reverse().find((i) => i.ui?.screenshotId)?.ui?.screenshotId;
  const browser = items.some((i) => baseTool(i.tool).startsWith("browser_"));
  const signIn = items.some((i) => i.state === "running" && baseTool(i.tool) === "request_sign_in");
  return (
    <div className={`trail ${running ? "live" : ""}`}>
      <div className="trail-head">
        <button type="button" className="trail-line" onClick={() => setOpen(!open)} aria-expanded={open}>
          <span className="trail-text">{running ? <span className="shimmer">{trailSummary(items)}</span> : trailSummary(items)}</span>
          {failed > 0 && <span className="trail-fail">· {failed} failed</span>}
          <Icon.ChevronRight size={13} className={`trail-chev ${open ? "open" : ""}`} />
        </button>
        {!open && lastShot && <button type="button" className="trail-peek" onClick={() => setOpen(true)} aria-label="Show the steps"><Mini id={String(lastShot)} /></button>}
        {signIn && onBrowser
          ? <button type="button" className="trail-watch trail-signin" onClick={onBrowser}><Icon.Window size={12} /> Open the browser to sign in</button>
          : running && browser && onBrowser && <button type="button" className="trail-watch" onClick={onBrowser}><Icon.Window size={12} /> Watch live</button>}
      </div>
      {open && (
        <ol className="trail-list">
          {items.map((it, i) => <Step key={it.seq} it={it} n={i + 1} />)}
          <li className="trail-foot"><button type="button" className="trail-collapse" onClick={() => setOpen(false)}>Collapse</button></li>
        </ol>
      )}
    </div>
  );
}
