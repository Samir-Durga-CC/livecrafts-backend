/**
 * A sandbox for shell work: a short-lived, isolated Linux machine where OpenCode may use its own shell and file tools
 * (docs/architecture.md §4.C2). Not to be confused with `src/sandbox.ts`, which makes WordPress sandbox SITES.
 *
 * Every host (Railway today; E2B, Daytona, Fly Machines later) sits behind this one interface, so the rest of the
 * backend never knows which one it is talking to. Railway marks its sandboxes experimental: this seam is why that is
 * acceptable.
 */
import { createHash } from "node:crypto";

export type ShellSandboxStatus = "CREATING" | "RUNNING" | "DESTROYING" | "DESTROYED" | "FAILED";

export interface ShellSandbox {
  id: string;
  status: ShellSandboxStatus;
  region?: string;
  createdAt?: string;
  idleTimeoutMinutes?: number | null;
  /** Why it failed (only when status is FAILED). */
  failureReason?: string | null;
  /** Public HTTPS addresses, by the sandbox port they reach (only when created with publicPort). */
  domains?: { port: number; url: string }[];
}

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** The host cut stdout/stderr short. */
  truncated: boolean;
}

/** How to build the machine image a sandbox boots from: shell steps run once on the host's base image. */
export interface TemplateRecipe {
  /** For people and logs only (e.g. "livecrafts-shell-v1"); the host identifies a template by its content. */
  name: string;
  instructions: string[];
}

/** The checkpoint a recipe is saved as: its name plus a hash of its steps, so any change to a step is a new image. */
export function templateKey(recipe: TemplateRecipe): string {
  return `${recipe.name}-${createHash("sha256").update(JSON.stringify(recipe.instructions)).digest("hex").slice(0, 12)}`;
}

export interface CreateOptions {
  /** Boot from this template (it must have been prepared: see ensureTemplate). */
  template?: TemplateRecipe;
  /** Boot from a disk saved with saveDisk instead (a site's own sandbox, as the last chat left it). Wins over template. */
  disk?: string;
  /** Environment variables for every command in the sandbox. Never secrets: assume everything inside can leak. */
  variables?: Record<string, string>;
  /** Destroyed after this many idle minutes. Railway allows 1-5 on the current plan: heartbeat() while in use. */
  idleTimeoutMinutes?: number;
  cpu?: number;
  memoryGB?: number;
  /**
   * Give this sandbox port a public HTTPS address (the backend reaches OpenCode's server there; it needs a password).
   * On Railway this requires the PRIVATE network: the sandbox can then also reach the project's services, which is
   * acceptable only because the one service there (Steel) answers nothing without its key.
   */
  publicPort?: number;
  /** More ports that get a public HTTPS address (e.g. the WordPress site the agent builds). Needs publicPort or its own PRIVATE network. */
  extraPublicPorts?: number[];
}

export interface ShellSandboxProvider {
  readonly name: string;
  create(o: CreateOptions): Promise<ShellSandbox>;
  get(id: string): Promise<ShellSandbox | null>;
  /** Waits until the sandbox is RUNNING; throws if it fails or the time runs out. */
  waitRunning(id: string, timeoutMs?: number): Promise<ShellSandbox>;
  /** Runs one command and waits for it (sh -c). For a long-running process, start it detached (nohup ... &). */
  exec(id: string, command: string, timeoutSec?: number): Promise<ExecResult>;
  /** Counts as activity, so the idle timeout starts again. */
  heartbeat(id: string): Promise<void>;
  destroy(id: string): Promise<void>;
  /** Sandboxes that still exist (for the reaper: destroy what no chat owns any more). */
  listActive(): Promise<ShellSandbox[]>;
  /**
   * Makes sure the recipe's image exists, preparing it once if not: a plain sandbox runs the steps, its disk is saved
   * as a checkpoint named templateKey(recipe), and the sandbox is destroyed. Slow the first time (minutes), instant
   * after. Returns the checkpoint name.
   */
  ensureTemplate(recipe: TemplateRecipe, onLog?: (line: string) => void): Promise<string>;
  /** Whether the recipe's image exists already (without making it). */
  templateReady?(recipe: TemplateRecipe): Promise<boolean>;
  /** Saves the sandbox's disk under this name (a site's sandbox between chats). */
  saveDisk?(sandboxId: string, name: string): Promise<void>;
  /** Deletes a disk saved with saveDisk (nothing if it is not there). */
  deleteDisk?(name: string): Promise<void>;
}

/** Quote one argument for sh: the only safe way to put a value into a command line. */
export const shQuote = (s: string) => `'${String(s).replace(/'/g, `'\\''`)}'`;
