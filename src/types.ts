import type { ModelMessage } from "ai";
import type { ChangeRecord } from "./changes.js";

/** A WordPress site that has the Livecrafts plugin. DEV STORAGE: appPassword is kept in a local JSON file (encrypt before production). */
export interface Site {
  id: string;
  name: string;
  url: string;          // https://example.com (no trailing slash; may include a sub-directory)
  username: string;     // WordPress user that owns the Application Password
  appPassword: string;  // Users > Profile > Application Passwords
  createdAt: string;
  /** "web" = an HTML website without WordPress (webSites.ts); absent = a WordPress site with the Livecrafts plugin. */
  kind?: "web";
  /** Where the site's files live on the hosting account (found automatically when Hostinger is connected). */
  hosting?: { provider: "hostinger"; username: string; domain: string; dir: string };
  /** Build mode: the assistant may create and switch whole themes here (a site built from scratch). sandboxId = made by Livecrafts. */
  build?: { sandboxId?: string; since: string; reference?: string; /** wprw sites: the sandbox disk the last chat left (saved checkpoint). */ disk?: string; /** wprw sites: the sandbox running the site now (siteBox), so a backend restart picks it up. */ live?: string; /** wprw sites: reserved for a chat, WordPress not made yet (the agent's create_website makes it). */ pending?: boolean };
}

/**
 * How changes get approved:
 *  every   - each write waits for a yes (most careful)
 *  request - the assistant shows its plan once per request; after one yes it carries out all steps
 *  auto    - no approval; every change is still verified and can be reverted
 */
/**
 * Background routines: "safe" (Auto-safe: safe changes run, the rest is refused), "report" (every change refused) and
 * "drafts" (custom routines: drafts are made, anything else refused); none of them waits (src/autoSafe.ts).
 */
export type ApprovalMode = "every" | "request" | "auto" | "safe" | "report" | "drafts";
export const APPROVAL_MODES: ApprovalMode[] = ["every", "request", "auto", "safe", "report", "drafts"];

export type JobStatus = "queued" | "running" | "waiting_approval" | "paused" | "completed" | "failed" | "interrupted";

export interface PendingApproval {
  approvalId: string;
  toolCallId: string;
  toolName: string;
  input: unknown;
  /** filled when the user answers */
  approved?: boolean;
  reason?: string;
  /**
   * A tool call that is running right now and waits for this answer (an external engine such as OpenCode calling our
   * MCP endpoint). Answering it resumes that call instead of starting a new model step. Lost on a restart.
   */
  live?: boolean;
}

export interface JobEvent {
  seq: number;
  ts: string;
  type:
    | "status"
    | "user"
    | "text_delta"
    | "tool_start"
    | "tool_end"
    | "text"
    | "approval_request"
    | "approval_response"
    | "error"
    | "done"
    | "change"
    | "change_update"
    | "browser_frame"
    | "subagent_start"
    | "subagent_log"
    | "subagent_end"
    | "bg_log"
    | "terminal_output"
    | "plan"
    | "side_question"
    | "side_answer"
    /** clone_reference_page progress: { url, stage, done, total, percent, elapsedS, etaS, study, summary? } */
    | "clone_progress"
    | "queue_update"
    /** The site's address changed (a WordPress in the chat's sandbox came up): { siteId, url } */
    | "site_ready"
    | "overlap";
  data: Record<string, unknown>;
}

export type PlanItemStatus = "pending" | "in_progress" | "completed" | "cancelled";
/** The task list of the current request, kept up to date by the assistant (update_plan, or OpenCode's own todo list). */
export interface JobPlan {
  intro?: string;
  items: { content: string; status: PlanItemStatus }[];
  /** The request it belongs to (a new request starts without a list). */
  requestId: number;
  updatedAt: string;
  source: "agent" | "opencode";
}

export interface JobOrigin { kind: "automation" | "board"; taskId: string; taskKey: string; routineId?: string; title: string }

/** One update a standard routine prepared and a person can deploy: a plugin (Livecrafts itself included). */
export interface DeployItem { plugin: string; name: string; from: string; to: string; self?: boolean }
export interface SpeedPair { phone: number | null; desktop: number | null }
/** What a finished routine run (or deploy run) found, for its run page. */
/** A blog post a run wrote (create_blog_post), kept on the run for its review page: a draft until a person publishes it. */
export interface RunPost {
  title: string; content: string; excerpt?: string; metaDescription?: string;
  categories: string[]; tags: string[];
  postId?: number; changeId?: string; image?: string; preview?: string; edit?: string; words?: number;
  at: string;
}

export interface RunOutcome {
  /** Updates prepared and safe to deploy (minor / patch, compatible). */
  ready?: DeployItem[];
  /** Updates that are never deployed from here (major, not compatible): listed for a person. */
  held?: Array<DeployItem & { why: string }>;
  speed?: SpeedPair;
  /** Worth knowing, not a failure ("passed with warnings"). */
  warnings?: string[];
}

export interface Job {
  id: string;
  siteId: string;
  /** The project this session belongs to (projects.ts); unset = the site's default project. */
  projectId?: string;
  /**
   * Started by the task board for one site of a task (an Automation routine run when `routineId` is set), not by a
   * person typing: the app shows it on the run's page instead of in Chat history.
   */
  origin?: JobOrigin;
  /**
   * "workspace" = the central agent (src/centralAgent.ts): one conversation over every website, no siteId. It never edits a
   * site; it reads (websites, sessions, Automation, tickets) and hands work to site sessions it starts (`parentJobId` on them).
   */
  scope?: "workspace";
  /** The tenant workspace this chat belongs to (workspaces.ts); absent = its website's, or the default. */
  workspaceId?: string;
  /** The central agent session that started this site session for the person. */
  parentJobId?: string;
  /** Queued behind another session busy on the same site; starts when that one settles (one writer per site). */
  waitingFor?: string;
  /** The Livecrafts account that sent the latest request (its usage, limits and instructions apply). */
  accountId?: string;
  accountName?: string;
  prompt: string;
  /** Short, relevant, unique session title derived from the conversation. */
  title?: string;
  /** First concise topic proposed by the agent when planning this chat. */
  sessionTopic?: string;
  reservedWebsite?: boolean;
  status: JobStatus;
  /** Full conversation, saved after every run. This is what lets a job pause for approval and resume later (even after a restart). */
  messages: ModelMessage[];
  pending: PendingApproval[];
  events: JobEvent[];
  /** Every successful write of this chat, with what is needed to revert it. */
  changes?: ChangeRecord[];
  approvalMode?: ApprovalMode;
  /** false = the person turned the layout picker off for this conversation. Unset = it is offered. */
  layoutPicker?: boolean;
  /** Number of the current person request (each new message is a new request). */
  requestSeq?: number;
  /** In "request" mode: the request whose plan the person approved (its writes no longer ask). */
  planApprovedFor?: number;
  /** Model for this chat ("provider:model"); empty = the site's / server's default. */
  model?: string;
  /** The page the person is on (default page for the assistant's reads and checks). */
  pageUrl?: string;
  /** This chat is a voice session: faster model, low reasoning effort, and the site context is read once per session. */
  voice?: boolean;
  /** The person in the chat (widget): every change is credited to them in the site history. */
  actor?: { name: string; login: string };
  /** Their signed widget token (short-lived; refreshed with every message / approval). */
  actorToken?: string;
  /**
   * The assistant may use its own browser in wp-admin in this chat (set from whoever sent the latest message: staff
   * and accounts yes, a widget user only when they may deploy - wp-admin would otherwise give them more than they have).
   */
  wpAdmin?: boolean;
  /** Tokens used by this chat so far. */
  usage?: { input: number; output: number; calls: number };
  /** When the history was last compacted (chatContext.ts). */
  compactedAt?: string;
  /**
   * What the current run finished so far (saved after every step and every tool), so a server restart in the middle of
   * a run loses nothing: recover() moves it into `messages`, and tools that already ran are not run again.
   */
  partial?: { steps: ModelMessage[]; tools: { toolCallId: string; toolName: string; output: unknown; error?: string }[] };
  /** The current request's task list (see JobPlan). */
  plan?: JobPlan;
  /** An Automation run made of fixed steps run by code, the AI only for fixes (src/pipeline.ts); unset = the AI runs it all. */
  pipeline?: {
    kinds: string[];
    /** "standard": no AI and no change to the site; it checks and prepares what a person can then deploy. */
    autonomy: "auto-safe" | "report" | "standard";
    aiTasks?: { label: string; brief: string }[];
    /** A deploy run: apply these prepared updates (after a person pressed Deploy), then check the site again. */
    deploy?: { updates: DeployItem[]; before?: SpeedPair };
  };
  /** The pipeline left the site alone (a chat was changing it): the board shows the run as skipped, with this reason. */
  skipReason?: string;
  /** What a finished pipeline found that the run page shows: updates ready to deploy, speed, warnings. */
  outcome?: RunOutcome;
  /** When the current run started (for "working for 2m 10s" in the background list). */
  runStartedAt?: string;
  result?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}
