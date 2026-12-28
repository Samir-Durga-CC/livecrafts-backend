export interface Hosting { provider: "hostinger"; username: string; domain: string; dir: string }
/** kind "web": a website that is not WordPress (picture, uptime and speed only; the agent cannot edit it). */
export interface Site { kind?: "web"; sandbox?: boolean; id: string; name: string; url: string; username: string; createdAt: string; hosting?: Hosting | null }

export interface HostingerHealth {
  configured: boolean; connected: boolean; tokenSource: "env" | "saved" | "none";
  websites?: number; accounts?: string[]; error?: string; checkedAt: string;
}

export type JobStatus = "queued" | "running" | "waiting_approval" | "paused" | "completed" | "failed" | "interrupted";

export interface Pending { approvalId: string; toolName: string; input: any; current?: unknown }

export type ApprovalMode = "every" | "request" | "auto" | "safe" | "report" | "drafts";

/** One change a chat made (a pointer to the site history in the plugin). */
export interface ChangeRecord {
  id: string; pluginId?: number; tool: string; title: string; key: string; at: string; link?: string; status?: string;
  revert: { kind: string } | null; note?: string; revertedAt?: string; revertError?: string;
  requestId?: number; request?: string; diff?: { label: string; language?: string } | null;
  verification?: { status?: "passed" | "failed" | "incomplete" | "not_run"; passed: boolean; summary: string };
}

/** A change in the site history (from the plugin): any source - the assistant, the widget, WP admin, Elementor. */
export interface SiteChange {
  id: number; status: "draft" | "live" | "discarded"; source: string; user: { id: number; login: string; name: string } | null;
  object: { type: string; id: number; label: string; url?: string }; kind: string; target: string; summary: string;
  release: number | null; reverts: number | null; at: string; payload: Record<string, any>;
  diff?: { path: string; before: string; after: string }[];
}

/** One option the plugin offers for a clicked element (POST /resolve) - applied without AI. */
export interface ResolvedAction {
  id: string; group: "content" | "style" | "layout" | "visibility" | "motion"; label: string;
  input: "text" | "html" | "url" | "image" | "color" | "size" | "select" | "spacing" | "switch" | "confirm" | "ask";
  value: any; options?: Record<string, string>; units?: string[];
  change: Record<string, any>; requires?: Record<string, any>;
}
export interface Resolved {
  ok: boolean; device: string; notes: string[];
  source: { kind: "elementor" | "block" | "acf" | "menu" | "theme" | "ambiguous"; label: string; post?: number; where?: string; edit_link?: string; type?: string };
  actions: ResolvedAction[];
  parent?: { label: string; elementor?: { doc: number; id: string }; block?: string };
  css_scopes?: { page: string; site: string } | null;
}

export interface SiteStatus {
  ok: boolean; ms: number; error?: string; plugin?: string | null; wp?: string | null; php?: string | null;
  user?: { login: string; can_edit_pages: boolean; can_edit_themes?: boolean } | null; themeFiles?: boolean; theme?: string | null; acf?: boolean; elementor?: boolean; checkedAt: string;
}

export interface ProviderInfo {
  id: string; name: string; needsBaseUrl?: boolean; needsNoKey?: boolean; examples: string[]; keyHelp: string;
  /** Can this provider answer right now? (`configured` is the same thing, kept for older callers.) */
  ready: boolean;
  configured: boolean;
  /** Why it cannot answer, and the one thing to do about it. Both empty when it is ready. */
  reason?: string; fix?: string;
  /** Every model name available here: the built-in examples plus the ones added by hand. */
  models: string[];
  keySource: "env" | "saved" | "none" | "cli"; baseUrl?: string;
  /** Only the Claude CLI provider: how the CLI on the backend machine is doing. */
  cli?: { installed: boolean; version?: string; loggedIn: boolean; ready: boolean; authMethod?: string; error?: string; fix?: string; bin?: string };
}

/** One model the person can pick right now, e.g. "claudecli:sonnet" or "openai:gpt-5.5". */
export interface ModelChoice { id: string; provider: string; providerName: string; model: string }
export interface ModelsReport { defaultModel: string; providers: ProviderInfo[]; choices: ModelChoice[] }

export interface AssistantInfo { botName?: string; welcome?: string; instructions?: string; model?: string; approvalMode?: ApprovalMode; accent?: string }

export interface DiffData { label: string; language: string; before: string; after: string }

/** A session started by the task board for one site of a task; `routineId` = an Automation routine run. */
export interface JobOrigin { kind: "automation" | "board"; taskId: string; taskKey: string; routineId?: string; title: string }
/** An Automation run session: it lives on its run's page, not in Chat history. */
export const isRun = (j: { origin?: JobOrigin | null }) => j.origin?.kind === "automation";
/** A central agent conversation (one over every website, no siteId): it lives in the DORA drawer, not in Chat history. */
export const isCentral = (j: { scope?: string | null }) => j.scope === "workspace";

export interface JobSummary {
  /** Set when the task board started it (see JobOrigin). */
  origin?: JobOrigin | null;
  id: string; siteId: string; /** Always set: the site's own project when the session named none. */ projectId: string; prompt: string; title?: string; status: JobStatus; pending: Pending[];
  result?: string; error?: string; createdAt: string; updatedAt: string; lastEventSeq: number; changes?: ChangeRecord[];
  approvalMode?: ApprovalMode; model?: string | null; requestSeq?: number;
  /** false = the layout picker is off for this conversation. */
  layoutPicker?: boolean;
  /** The current request's task list, when the assistant keeps one. */
  plan?: (JobPlanView & { requestId: number; updatedAt: string }) | null;
  /** When the current run started; what it is doing this moment (the tool still running). */
  runStartedAt?: string | null;
  /** What a busy session is doing this moment, and on what (a plugin, a page…). */
  activity?: { tool: string; detail?: string; since: string } | null;
  usage?: { input: number; output: number; calls: number } | null;
  /** "workspace" = the central agent (see isCentral). */
  scope?: "workspace" | null;
  /** The central agent conversation that handed this session its work. */
  parentJobId?: string | null;
  /** Queued behind another session busy on the same website. */
  waitingFor?: string | null;
}

export interface JobEvent { seq: number; ts: string; type: string; data: Record<string, any> }

export interface BrowserFrame {
  seq: number;
  ts: string;
  screenshotId: string;
  url: string;
  title?: string;
  viewport?: { w: number; h: number };
  scrollY?: number;
  scrollHeight?: number;
  action?: "open" | "hover" | "click" | "fill" | "scroll" | "viewport" | "screenshot";
  click?: { x?: number; y?: number; width?: number; height?: number; selector?: string };
  label?: string;
  device?: string;
  liveViewUrl?: string;
}

export interface SubagentLog {
  ts: string;
  level: string;
  tool?: string;
  message: string;
  ms?: number;
}

export interface SubagentRun {
  subagentId: string;
  role: string;
  kind: string;
  prompt?: string;
  status: "running" | "completed" | "failed";
  summary?: string;
  ms?: number;
  toolsUsed?: string[];
  /** The event seq it started at: the chat shows it under the step that started it. */
  startSeq?: number;
  logs?: SubagentLog[];
  error?: string;
}

export interface BackgroundLogEntry {
  seq: number;
  ts: string;
  level: string;
  message: string;
}

export interface McpServerConfig {
  id: string;
  name: string;
  transport: "http" | "sse" | "stdio" | "builtin";
  enabled: boolean;
  url?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  description?: string;
  hasHeaders?: boolean;
  hasEnv?: boolean;
}

export interface McpPreset {
  id: string;
  name: string;
  transport: "http" | "sse" | "stdio" | "builtin";
  description: string;
  url?: string;
  command?: string;
  args?: string[];
  headersHint?: Record<string, string>;
  envHint?: Record<string, string>;
}

export interface VoiceSettings {
  sttProvider?: "auto" | "openai" | "groq" | "browser";
  sttModel?: string;
  sttLanguage?: string;
  ttsProvider?: "auto" | "openai" | "browser";
  ttsModel?: string;
  ttsVoice?: string;
  ttsSpeed?: number;
  realtimeEnabled?: boolean;
  realtimeModel?: string;
  realtimeVoice?: string;
  vadMode?: "semantic" | "server";
}

export interface ImageSettings {
  provider?: "auto" | "openai" | "gemini";
  openaiModel?: string;
  geminiModel?: string;
  quality?: "low" | "medium" | "high";
}

export interface SteelHealth {
  configured: boolean;
  connected: boolean;
  /** A browser started through it (after Save & test / Ping). */
  browser?: boolean | null;
  browserError?: string;
  apiUrl?: string;
  source: "env" | "saved" | "none";
  activeSessions: number;
  error?: string;
  /** What is saved for it (the key itself is never sent). */
  options?: { useProxy: boolean; solveCaptcha: boolean; hasApiKey: boolean };
}

export interface TerminalEntry {
  seq: number;
  ts: string;
  tool: string;
  command: string;
  exitCode: number;
  cwd?: string;
  stdout: string;
  stderr: string;
}

export interface UploadedFile { id: string; filename: string; mime: string; bytes: number }

/** What the chat actually draws, built from the raw job events. */
export type TimelineItem =
  | { kind: "user"; seq: number; text: string; edited?: boolean; fileIds: string[]; requestId?: number }
  | { kind: "assistant"; seq: number; text: string; streaming?: boolean }
  | { kind: "tool"; seq: number; tool: string; input: any; state: "running" | "ok" | "failed"; error?: string; ui?: Record<string, any>; changeId?: string; progress?: Record<string, any>; at?: string; endAt?: string }
  | { kind: "approval"; seq: number; approvalId: string; tool: string; input: any; current?: unknown; answer?: { approved: boolean; reason?: string } }
  | { kind: "error"; seq: number; text: string }
  /** The request's live task list (update_plan / OpenCode's todos): one card per request, updated in place. */
  | { kind: "plan"; seq: number; requestId: number; plan: JobPlanView; startedAt: string; updatedAt: string }
  /** A question asked while the chat was working, and its answer on the side. */
  | { kind: "side"; seq: number; id: string; question: string; answer?: string; error?: string; steer?: boolean }
  /** Another chat on this site changed the same thing in its current request. */
  | { kind: "overlap"; seq: number; what: string; otherJobId: string; otherTitle: string; otherChange: string };

export type PlanItemStatus = "pending" | "in_progress" | "completed" | "cancelled";
export interface JobPlanView { intro?: string; items: { content: string; status: PlanItemStatus }[]; source?: "agent" | "opencode" }

export interface TemplateUse { post: number; title: string; url: string; status: string; count: number; in: string[] }
export interface TemplateRow {
  id: string; shortcode: string; title: string; params: string; list: boolean;
  usedOn: TemplateUse[]; renderedAt: Array<{ path: string; last: string }>;
  /** The layouts this template has (its "variant" attribute), and where the site renders one on its own. */
  variants?: string[];
  preview?: string;
}
export interface TemplatesReport { ok: boolean; active: boolean; version?: string; components: TemplateRow[]; note?: string; error?: string; howToCheck?: string }

/** "Your computer": the connector that runs the Claude CLI on the person's own machine for this backend. */
export interface ConnectorInfo {
  hasToken: boolean;
  connected: boolean;
  since?: string;
  machine?: string;
  platform?: string;
  version?: string;
  codex?: { installed: boolean; loggedIn: boolean; version?: string; error?: string; fix?: string };
  claude?: { installed: boolean; loggedIn: boolean; version?: string; authMethod?: string; error?: string; fix?: string };
  running: number;
}

/* ---------------------------------------------------------------- accounts and the admin panel */
export type Role = "owner" | "developer" | "client";
export interface Limits { monthlyTokens?: number; dailyTokens?: number }
export interface AccountInfo {
  id: string; email: string; name: string; role: Role; createdAt: string; updatedAt: string; lastLoginAt?: string; disabled?: boolean;
  siteIds?: string[]; limits?: Limits; instructions?: string;
  spend: { month: number; today: number; monthCalls: number }; overLimit: string | null; sessions: number;
}
export interface InstructionVersion { text: string; at: string; by: string }
export interface AdminOverview {
  process: { pid: number; node: string; platform: string; startedAt: string; uptimeS: number; rssMb: number; heapMb: number; host: string; cwd: string };
  config: { model: string; voiceModel: string | null; dataDir: string; verifyChanges: boolean; allowThemeWrites: boolean; maxSteps: number; jobTimeoutMs: number; rootToken: boolean };
  connector: ConnectorInfo;
  counts: { sites: number; accounts: number; jobs: number; byStatus: Record<string, number> };
  today: { errors: number; warnings: number; tokens: number };
  running: { id: string; siteId: string; status: string; prompt: string; updatedAt: string; account?: string }[];
}
export interface AdminJobRow {
  id: string; siteId: string; site?: string; status: string; prompt: string; error?: string; model?: string; account?: string; accountId?: string; actor?: string;
  usage?: { input: number; output: number; calls: number }; createdAt: string; updatedAt: string; requests: number; changes: number; waiting: number;
}
export interface LogRow { at: string; level: "info" | "warn" | "error"; msg: string; [k: string]: unknown }

/** A workspace on a site with its own sessions (the backend's projects.ts). */
export interface Project {
  id: string; name: string; siteId: string; description?: string; instructions?: string; model?: string; approvalMode?: ApprovalMode;
  isDefault?: boolean; archived?: boolean; createdAt: string; updatedAt: string;
  jira?: { projectKey: string; projectName?: string };
  sessions: number; running: number; lastActivity: string | null;
}

/** The signed-in person's own Jira connection (the token is never sent to the browser). */
export interface JiraStatus { connected: boolean; siteUrl?: string; email?: string; accountName?: string; connectedAt?: string }

/* ---------------------------------------------------------------- documents (an AMC and friends) */
export interface DocTask {
  id: string; title: string; detail: string; kind: "site" | "ticket"; frequency: string; priority: "low" | "medium" | "high"; source: string;
  jiraKey?: string; jiraUrl?: string; jobId?: string; jobStatus?: JobStatus; dismissed?: boolean;
}
export interface DocBrief {
  id: string; projectId: string; filename: string; bytes: number; status: "reading" | "analysing" | "ready" | "failed"; error?: string;
  uploadedBy: string; createdAt: string; updatedAt: string; tasks: number; ticketed: number; sessions: number; summary?: string;
}
export interface DocFull extends Omit<DocBrief, "tasks" | "ticketed" | "sessions"> {
  chars?: number; text: string; tasks?: DocTask[];
  analysis?: { summary: string; truncated?: boolean; model: string; ms: number;
    contract: { client?: string; provider?: string; period?: string; services: string[]; responseTimes: string[]; exclusions: string[]; reporting?: string } };
}

/* ---------------------------------------------------------------- the task board (backend board.ts) */
export type RunState = "todo" | "queued" | "running" | "review" | "done" | "failed" | "stopped" | "skipped";
/** Checks made before an Automation run starts its sites (backend preflight.ts). */
export interface PreflightCheck { id: "agent" | "browser"; label: string; ok: boolean; detail: string; fix?: string; ms: number; attempts: number }
export interface PreflightResult { status: "checking" | "passed" | "failed"; checks: PreflightCheck[]; startedAt: string; finishedAt?: string; summary?: string }
export type Priority = "highest" | "high" | "medium" | "low" | "lowest";
export type TaskStatus = "todo" | "active" | "review" | "done";
export interface TaskRun {
  siteId: string; state: RunState; jobId?: string; jobStatus?: string; pending?: number; changes?: number; result?: string; error?: string;
  stopped?: boolean; attempts: number; queuedAt?: string; startedAt?: string; finishedAt?: string;
  /** A standard routine: what it found (updates ready to deploy, speed, warnings). */
  outcome?: RunOutcome;
  /** The deploy a person started on what this run prepared. */
  deploy?: RunDeploy;
  /** The site chat "Ask DORA" opened for this run. */
  fix?: { jobId: string; attempt: number; at: string };
  /** A custom run: the blog post it wrote (a draft), and what the person did with it. */
  post?: RunPost;
  review?: RunReview;
}
/** A blog post a run wrote (backend types.ts RunPost): a draft until a person publishes it. */
export interface RunPost {
  title: string; content: string; excerpt?: string; metaDescription?: string; categories: string[]; tags: string[];
  postId?: number; changeId?: string; image?: string; preview?: string; edit?: string; words?: number; at: string;
}
export interface RunReview { state: "published" | "discarded"; by: string; at: string }
/** One update a standard routine prepared (backend types.ts DeployItem). */
export interface DeployItem { plugin: string; name: string; from: string; to: string; self?: boolean }
export interface RunOutcome {
  ready?: DeployItem[];
  held?: Array<DeployItem & { why: string }>;
  speed?: { phone: number | null; desktop: number | null };
  warnings?: string[];
}
export type DeployState = "running" | "deployed" | "failed" | "skipped" | "stopped";
export interface RunDeploy { jobId?: string; state: DeployState; updates: DeployItem[]; by?: string; startedAt: string; finishedAt?: string; error?: string; result?: string }
export interface TaskJira { key: string; url: string; summary?: string; status?: string; syncedAt?: string; error?: string }
export interface BoardTask {
  id: string; key: string; title: string; detail: string; priority: Priority; labels: string[]; approvalMode: ApprovalMode; model?: string;
  runs: TaskRun[]; jira?: TaskJira; createdBy: { id: string; name: string }; startedBy?: { id: string; name: string };
  archived?: boolean; preflight?: PreflightResult; createdAt: string; updatedAt: string; status: TaskStatus;
  /** An Automation run of fixed steps; "standard" = no AI, a person deploys at the end. */
  pipeline?: { kinds: string[]; autonomy: "auto-safe" | "report" | "standard" };
}
export interface BoardSite { id: string; name: string; url: string }
export interface BoardView { tasks: BoardTask[]; sites: BoardSite[]; parallel: number; jira: { connected: boolean; siteUrl?: string } }
export interface JiraIssueRow { key: string; summary: string; status: string; type: string; priority: string | null; assignee: string | null; labels: string[]; updated?: string; url: string; task: string | null }
export interface NewTaskInput { title?: string; detail?: string; priority?: Priority; labels?: string[]; jiraKey?: string }

/* ---------------------------------------------------------------- autopilot (backend autopilot.ts) */
/** "drafts": a custom routine (its instructions, drafts only, the person publishes). */
export type Autonomy = "standard" | "report" | "ask" | "auto-safe" | "drafts";
export type RoutineEvery = "daily" | "weekly" | "monthly";
export type RoutineKind = "health-fix" | "plugin-updates" | "speed" | "vuln-scan" | "broken-links" | "blog-draft" | "custom";
export interface Routine {
  id: string; name: string; kind: RoutineKind; kinds?: RoutineKind[]; siteIds: string[]; every: RoutineEvery; day: number; time: string; tzOffset?: number;
  autonomy: Autonomy; escalate: boolean; active: boolean;
  /** A custom routine: the standing instructions every run follows, and the template it came from. */
  instructions?: string; template?: "blog"; lastRunAt?: string; lastTaskId?: string; lastPreflight?: PreflightResult; nextRunAt: string;
  createdAt: string; updatedAt: string;
}
export interface RoutineReportRow {
  taskId: string; taskKey: string; routineTitle: string; siteId: string; siteName: string;
  state: string; changes: number; pending: number; summary: string; issue?: string; jobId?: string; finishedAt?: string;
}
export interface RoutineReport {
  title: string;
  counts: { healthy: number; needsReview: number; issues: number; running: number; stopped: number; skipped?: number; total: number; changes: number; approvals: number };
  rows: RoutineReportRow[];
}
export interface RoutineKindInfo { label: string; brief: string; safe: string[] }
export interface AutopilotApproval { taskId: string; taskKey: string; title: string; siteId: string; pending: number; jobId?: string }
export interface AutopilotEscalation {
  taskId: string; taskKey: string; title: string; siteId: string; severity: "P1" | "P2" | "P3";
  what: string; tried: string; nextStep: string; jobId?: string; jira?: string; since: string;
}
export interface AutopilotDigest { subject: string; text: string; html: string; counts: { done: number; review: number; failed: number; running: number; skipped?: number } }
export interface AutopilotState {
  routines: Routine[];
  kinds: Record<RoutineKind, RoutineKindInfo>;
  approvals: AutopilotApproval[];
  /** Failed website runs: Automation shows them with Ask DORA and Re-run. They reach Support only when handed over. */
  failures: AutopilotEscalation[];
  /** Routines that did not start: the preflight found the agent or the browser missing. */
  skipped?: { taskId: string; taskKey: string; title: string; siteIds: string[]; reason: string; since: string }[];
  /** Posts custom routines wrote that wait for the person (Publish or Discard on the run page). */
  posts?: { taskId: string; taskKey: string; title: string; siteId: string; postTitle: string; image?: string; at: string }[];
  digest: AutopilotDigest;
  recent: BoardTask[];
}

/** One Automation run as its page shows it (GET /autopilot/runs/:taskId; built in src/runView.ts). */
/** After the run: "failed" (where it died, with error and failedAction), "notdone", "skipped" (src/runView.ts closeOut). */
export interface RunStep { content: string; status: PlanItemStatus | string; startedAt?: string; endedAt?: string; error?: string; failedAction?: string }
export interface RunLogLine {
  ts: string; seq: number;
  kind: "tool" | "text" | "approval" | "answer" | "status" | "error";
  tool?: string; detail?: string; ok?: boolean; running?: boolean; ms?: number; text?: string;
}
export interface RunSite {
  siteId: string; siteName: string; siteUrl?: string;
  state: RunState; jobId?: string; jobStatus?: string;
  startedAt?: string; finishedAt?: string; attempts: number;
  changes: number; error?: string; result?: string;
  steps: RunStep[]; log: RunLogLine[];
  /** Over, with steps that never finished. */
  unfinished?: number;
  approvals: Array<{ approvalId: string; toolCallId: string; toolName: string; input: unknown; current?: unknown; seq?: number }>;
  activity?: { tool: string; detail?: string; since: string } | null;
  outcome?: RunOutcome;
  deploy?: RunDeploy & { steps: RunStep[]; log: RunLogLine[] };
  fix?: { jobId: string; attempt: number; at: string; status?: string; title?: string };
  post?: RunPost;
  review?: RunReview;
}
export interface RunView {
  task: {
    id: string; key: string; title: string; createdAt: string; updatedAt: string; approvalMode?: string; routineId?: string; detail?: string; preflight?: PreflightResult;
    standard?: boolean; trigger?: { kind: "manual" | "schedule"; by?: string }; latest?: boolean;
  };
  sites: RunSite[];
}
