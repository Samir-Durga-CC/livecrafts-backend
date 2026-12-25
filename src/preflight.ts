/**
 * Preflight: before a routine's sites start, check that the things every run needs are there. Today: the AI model
 * answers, and a browser can be opened (local Chrome/Edge or Steel). If one is missing, the routine is skipped with
 * the reason instead of starting sessions that would only collect errors and then read "done".
 *
 * Pure orchestration: the real checks are passed in (deps), so tests run without a model or a browser.
 */

export type PreflightId = "agent" | "browser";

export interface PreflightCheck {
  id: PreflightId;
  label: string;
  ok: boolean;
  /** What was found: the model that answered, or the error. */
  detail: string;
  /** What the person should do when it failed. */
  fix?: string;
  ms: number;
  attempts: number;
}

export interface PreflightResult {
  status: "checking" | "passed" | "failed";
  checks: PreflightCheck[];
  startedAt: string;
  finishedAt?: string;
  /** One line for the run list: why the routine was skipped. */
  summary?: string;
  /** The agent that answered: the run uses this model (it may be a CLI fallback, e.g. "claudecli:sonnet"). */
  model?: string;
}

export interface PreflightDeps {
  /** A tiny real request to the model. */
  testModel: (spec: string) => Promise<{ ok: boolean; reply?: string; error?: string }>;
  /** Open (or reuse) the browser; throws when there is none. */
  openBrowser: () => Promise<unknown>;
  /** Waits between attempts (tests pass a no-op). */
  sleep?: (ms: number) => Promise<void>;
}

export interface PreflightOptions {
  /** The routine's model first, then fallbacks (Claude Code CLI, Codex CLI): the first that answers is used. */
  models: string[];
  /** Tries per check; a flaky Steel or a provider hiccup gets a second chance before the routine is skipped. */
  attempts?: number;
  /** false: the routine calls no AI (a standard routine), so no model is asked anything. Default true. */
  agentRequired?: boolean;
  /** Wait before the 2nd, 3rd ... try. */
  backoffMs?: number[];
  /** Give up on one try after this long. */
  timeoutMs?: number;
  /**
   * false: a missing browser does not skip the run (a pipeline routine uses it only for its last look); the check
   * still shows, as a warning. Default true.
   */
  browserRequired?: boolean;
}

const firstLine = (s: unknown) => String(s ?? "").split("\n")[0].trim().slice(0, 300);

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const t = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error(`${what} did not answer within ${Math.round(ms / 1000)}s`)), ms); });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

/** How an agent reads in a sentence: "Claude Code (sonnet)", "Codex", "openai:gpt-5.5". */
export function agentName(spec: string): string {
  const [p, ...rest] = spec.split(":");
  const m = rest.join(":");
  if (p === "claudecli") return `Claude Code${m ? ` (${m})` : ""}`;
  if (p === "codexcli") return `Codex${m && m !== "default" ? ` (${m})` : ""}`;
  return spec;
}

/** The provider behind a model spec, for the check's wording ("opencode:openai/gpt-5.5" runs on openai). */
export function modelToTest(spec: string): string {
  const m = /^opencode:([^/]+)\/(.+)$/.exec(spec.trim());
  return m ? `${m[1]}:${m[2]}` : spec.trim();
}

async function attempt(
  id: PreflightId, label: string, fix: string, run: () => Promise<string>,
  o: Required<Pick<PreflightOptions, "attempts" | "backoffMs" | "timeoutMs">>, sleep: (ms: number) => Promise<void>,
): Promise<PreflightCheck> {
  const t0 = Date.now();
  let last = "";
  for (let i = 1; i <= o.attempts; i++) {
    try {
      const detail = await withTimeout(run(), o.timeoutMs, label);
      return { id, label, ok: true, detail, ms: Date.now() - t0, attempts: i };
    } catch (e) {
      last = firstLine((e as Error)?.message ?? e) || "Unknown error";
      if (i < o.attempts) await sleep(o.backoffMs[i - 1] ?? o.backoffMs[o.backoffMs.length - 1] ?? 0);
    }
  }
  return { id, label, ok: false, detail: last, fix, ms: Date.now() - t0, attempts: o.attempts };
}

/** Run every check in parallel; passed only when all passed. */
export async function runPreflight(deps: PreflightDeps, opts: PreflightOptions): Promise<PreflightResult> {
  const startedAt = new Date().toISOString();
  const o = { attempts: opts.attempts ?? 2, backoffMs: opts.backoffMs ?? [5_000, 15_000], timeoutMs: opts.timeoutMs ?? 45_000 };
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const models = [...new Set(opts.models.map((m) => m.trim()).filter(Boolean))];
  let picked: string | undefined;

  const checks = await Promise.all([
    ...(opts.agentRequired === false ? [] : [attempt("agent", "AI agent", "Sign in to Claude Code (claude auth login) or Codex (codex login) on the server or on your connected computer, or add a model API key in Integrations → AI models.", async () => {
      // Each candidate once per try: an API model, then the CLIs. The first that answers runs the routine.
      const why: string[] = [];
      for (const m of models) {
        const r = await deps.testModel(modelToTest(m)).catch((e) => ({ ok: false, error: (e as Error).message }));
        if (r.ok) { picked = m; return `${agentName(m)} answered${why.length ? ` (${why.join("; ")})` : ""}`; }
        why.push(`${agentName(m)}: ${firstLine(r.error) || "no answer"}`);
      }
      throw new Error(why.join("; ") || "No agent to try.");
    }, o, sleep)]),
    attempt("browser", "Browser", "Check Settings → Browser (Steel address and key), or install Chrome/Edge on the server.", async () => {
      await deps.openBrowser();
      return "Browser opened";
    }, o, sleep),
  ]);

  const bad = checks.filter((c) => !c.ok && !(c.id === "browser" && opts.browserRequired === false));
  const warn = checks.find((c) => !c.ok && c.id === "browser" && opts.browserRequired === false);
  if (warn) warn.detail = `${warn.detail.replace(/\.?$/, ".")} The routine runs without it; only its last look at the home page is skipped.`;
  return {
    status: bad.length ? "failed" : "passed",
    checks,
    startedAt,
    finishedAt: new Date().toISOString(),
    ...(picked ? { model: picked } : {}),
    ...(bad.length ? { summary: `Skipped: ${bad.map((c) => `${c.label} not available. ${c.detail.replace(/\.?$/, ".")}`).join(" ")}` } : {}),
  };
}
