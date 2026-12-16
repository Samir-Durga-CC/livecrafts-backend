import { Icon } from "../icons";
import { cx, toast } from "./ui";

/** What a raw error means for the person reading it: one sentence, and what to do about it. */
export interface HumanError { title: string; hint?: string }

const RULES: Array<{ test: RegExp; title: string; hint?: string }> = [
  { test: /No tool output found for function call/i, title: "The AI lost track of one of its steps and stopped.", hint: "A hiccup between Livecrafts and the AI service. Running it again usually works." },
  { test: /rate.?limit|\b429\b|too many requests/i, title: "The AI service is busy right now.", hint: "Wait a minute, then try again." },
  { test: /insufficient_quota|exceeded your current quota|credit balance|billing/i, title: "The AI account has run out of credit.", hint: "Add credit to the AI account in Settings › AI connections, then try again." },
  { test: /input_too_large|context.{0,20}(length|window)|maximum context|prompt is too long|too many tokens/i, title: "This chat has grown too long for the AI to read in one go.", hint: "Start a new session for the next task, or ask for a shorter step." },
  { test: /Type validation failed|invalid_union|invalid_request_error|Invalid input: expected/i, title: "The AI service sent a reply Livecrafts could not read.", hint: "Usually a one-off. Try again; if it keeps happening, switch the model in the composer." },
  { test: /\b(401|403)\b|unauthori[sz]ed|forbidden|invalid api key|incorrect api key|authentication/i, title: "Access was refused.", hint: "A password or key may have changed. Check the site's connection or the AI key in Settings." },
  { test: /timed? ?out|ETIMEDOUT|deadline exceeded|aborted due to timeout/i, title: "It took too long and timed out.", hint: "The site or service was slow to answer. Try again." },
  { test: /failed to fetch|networkerror when attempting to fetch|^load failed$/i, title: "Couldn’t connect to Livecrafts.", hint: "Check your connection and try again. If you sent a request, check the chat for a reply first." },
  { test: /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed|network error|socket hang up|ECONNRESET/i, title: "Livecrafts could not reach the site or service.", hint: "Check the site is online, then try again." },
  { test: /overloaded|\b5\d\d\b|internal server error|service unavailable|bad gateway/i, title: "The service had a problem on its side.", hint: "Try again in a moment." },
];

/** The first readable sentence of a raw message: the text before any JSON dump, cut at a sentence end. */
function firstSentence(raw: string): string {
  const cut = raw.search(/[{[]/);
  let s = (cut > 12 ? raw.slice(0, cut) : raw).replace(/\s+/g, " ").trim().replace(/[:\-–—\s]+$/, "");
  const end = s.search(/[.!?](\s|$)/);
  if (end > 20) s = s.slice(0, end + 1);
  return s.length > 180 ? s.slice(0, 177).trimEnd() + "…" : s;
}

/** The backend's own plain sentence and the raw detail, from "Plain sentence. (Details: raw…)" (`friendlyAiError`). */
export function splitDetails(text: string): { said?: string; raw: string } {
  const m = String(text ?? "").match(/^([\s\S]*?)\s*\(Details: ([\s\S]*)\)\s*$/);
  return m && m[1].trim() ? { said: m[1].trim(), raw: m[2].trim() } : { raw: String(text ?? "") };
}

export function humanizeError(raw: string): HumanError {
  const text = String(raw ?? "");
  const rule = RULES.find((r) => r.test.test(text));
  if (rule) return { title: rule.title, hint: rule.hint };
  const { said, raw: detail } = splitDetails(text);
  if (said) {
    // Already said plainly by the backend: its first sentence is the title, the rest is what to do.
    const end = said.search(/[.!?](\s|$)/);
    return end > 0 && end < said.length - 1 ? { title: said.slice(0, end + 1), hint: said.slice(end + 1).trim() } : { title: said };
  }
  return { title: firstSentence(detail) || "Something went wrong." };
}

/** The raw text laid out to read: JSON pretty-printed when the whole thing parses, else as it came. */
function pretty(raw: string): string {
  try { return JSON.stringify(JSON.parse(raw), null, 2); } catch { return raw; }
}

/**
 * An error, said plainly: what happened and what to do, with the raw message folded away under "Technical details"
 * (copyable, for a developer or a support ticket), and an optional Retry.
 */
export function ErrorNote({ text, onRetry, retryLabel = "Retry", compact, className }: {
  text: string;
  onRetry?: () => void;
  retryLabel?: string;
  /** One line, for lists: the sentence and the details toggle, no hint. */
  compact?: boolean;
  className?: string;
}) {
  const h = humanizeError(text);
  const copy = () => { void navigator.clipboard?.writeText(text).then(() => toast.success("Error copied")).catch(() => toast.error("Could not copy")); };
  const raw = splitDetails(text).raw.trim();
  const showRaw = raw.length > 0 && raw !== h.title;
  return (
    <div className={cx("err-note", compact && "compact", className)} role="alert">
      <span className="err-ico" aria-hidden="true"><Icon.Alert size={15} /></span>
      <div className="err-body">
        <div className="err-title">{h.title}</div>
        {!compact && h.hint && <div className="err-hint">{h.hint}</div>}
        {showRaw && (
          <details className="err-raw">
            <summary>Technical details</summary>
            <div className="err-raw-box">
              <pre className="mono thin-scroll">{pretty(raw)}</pre>
              <button type="button" className="btn ghost sm err-copy" onClick={copy}><Icon.Copy size={13} />Copy</button>
            </div>
          </details>
        )}
      </div>
      {onRetry && <button type="button" className="btn sm err-retry" onClick={onRetry}><Icon.Retry size={14} />{retryLabel}</button>}
    </div>
  );
}
