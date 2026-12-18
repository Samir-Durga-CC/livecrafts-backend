import {
  templateKey,
  type CreateOptions, type ExecResult, type ShellSandbox, type ShellSandboxProvider, type ShellSandboxStatus, type TemplateRecipe,
} from "./provider.js";

/**
 * Railway sandboxes over Railway's public GraphQL API (the same calls `railway sandbox ...` makes). Probed 2026-12-13:
 * Firecracker VM, Ubuntu, 2 vCPU / 1 GB, opencode preinstalled; default network ISOLATED (public egress only).
 *
 * We never ask for public domains: on Railway they require joining the project's private network, where the sandbox
 * could reach our other services (Steel). The sandbox dials OUT to the backend instead (phase 2).
 */

export const RAILWAY_API = "https://backboard.railway.com/graphql/v2";

export interface RailwayConfig {
  token: string;
  /** "project": a project token (header Project-Access-Token, tied to one environment). "account": a personal or
   *  workspace token (Authorization: Bearer). */
  tokenKind: "project" | "account";
  environmentId: string;
  apiUrl?: string;
  /** Tests pass a fake. */
  fetch?: typeof fetch;
}

const SANDBOX_FIELDS = "id status region createdAt idleTimeoutMinutes failureReason domains { domain port }";

export class RailwayError extends Error {
  constructor(message: string, readonly status?: number) { super(message); this.name = "RailwayError"; }
}

export class RailwaySandboxes implements ShellSandboxProvider {
  readonly name = "railway";
  constructor(private cfg: RailwayConfig) {
    if (!cfg.token) throw new RailwayError("No Railway token is set.");
    if (!cfg.environmentId) throw new RailwayError("No Railway environment is set.");
  }

  private async gql<T>(query: string, variables: Record<string, unknown>, timeoutMs = 30_000): Promise<T> {
    const auth: Record<string, string> = this.cfg.tokenKind === "project"
      ? { "Project-Access-Token": this.cfg.token }
      : { Authorization: `Bearer ${this.cfg.token}` };
    let res: Response;
    try {
      res = await (this.cfg.fetch ?? fetch)(this.cfg.apiUrl ?? RAILWAY_API, {
        method: "POST",
        headers: { "content-type": "application/json", ...auth },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new RailwayError(`Railway did not answer: ${(e as Error).message}`);
    }
    const text = await res.text();
    let body: any;
    try { body = JSON.parse(text); } catch { throw new RailwayError(`Railway answered ${res.status} with something that is not JSON.`, res.status); }
    if (body?.errors?.length) {
      const msg = body.errors.map((e: any) => String(e?.message ?? "error")).join("; ").slice(0, 400);
      throw new RailwayError(res.status === 401 || /not authorized|unauthori[sz]ed/i.test(msg)
        ? `Railway refused the token (${msg}). Check the token and that it belongs to this project and environment.`
        : `Railway: ${msg}`, res.status);
    }
    if (!res.ok) throw new RailwayError(`Railway answered ${res.status}.`, res.status);
    return body.data as T;
  }

  private env() { return this.cfg.environmentId; }

  async create(o: CreateOptions): Promise<ShellSandbox> {
    const ports = [...new Set([...(o.publicPort ? [o.publicPort] : []), ...(o.extraPublicPorts ?? [])])];
    const input: Record<string, unknown> = { environmentId: this.env(), networkIsolation: ports.length ? "PRIVATE" : "ISOLATED" };
    if (ports.length) input.publicDomains = ports.map((port) => ({ port }));
    if (o.disk) input.template = { name: o.disk };
    else if (o.template) input.template = { name: templateKey(o.template) };
    if (o.variables && Object.keys(o.variables).length) input.variables = o.variables;
    if (o.idleTimeoutMinutes != null) input.idleTimeoutMinutes = o.idleTimeoutMinutes;
    if (o.cpu != null || o.memoryGB != null) input.resources = { cpu: o.cpu ?? null, memoryGB: o.memoryGB ?? null };
    const d = await this.gql<{ sandboxCreate: any }>(
      `mutation ($input: SandboxCreateInput!) { sandboxCreate(input: $input) { ${SANDBOX_FIELDS} } }`, { input });
    return toSandbox(d.sandboxCreate);
  }

  async get(id: string): Promise<ShellSandbox | null> {
    const d = await this.gql<{ sandbox: any }>(
      `query ($environmentId: String!, $id: String!) { sandbox(environmentId: $environmentId, id: $id) { ${SANDBOX_FIELDS} } }`,
      { environmentId: this.env(), id });
    return d.sandbox ? toSandbox(d.sandbox) : null;
  }

  async waitRunning(id: string, timeoutMs = 120_000): Promise<ShellSandbox> {
    const until = Date.now() + timeoutMs;
    let delay = 500;
    for (;;) {
      const s = await this.get(id);
      if (!s) throw new RailwayError(`Sandbox ${id} does not exist.`);
      if (s.status === "RUNNING") return s;
      if (s.status === "FAILED") throw new RailwayError(`Sandbox ${id} failed to start${s.failureReason ? ` (${s.failureReason})` : ""}.`);
      if (s.status === "DESTROYED" || s.status === "DESTROYING") throw new RailwayError(`Sandbox ${id} was destroyed before it started.`);
      if (Date.now() + delay > until) throw new RailwayError(`Sandbox ${id} did not start within ${Math.round(timeoutMs / 1000)} s.`);
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 2, 4_000);
    }
  }

  async exec(id: string, command: string, timeoutSec = 60): Promise<ExecResult> {
    const d = await this.gql<{ sandboxExec: any }>(
      `mutation ($environmentId: String!, $id: String!, $command: String!, $timeoutSec: Int) {
         sandboxExec(environmentId: $environmentId, id: $id, command: $command, timeoutSec: $timeoutSec) { exitCode stdout stderr timedOut truncated } }`,
      { environmentId: this.env(), id, command, timeoutSec }, (timeoutSec + 30) * 1000);
    const r = d.sandboxExec ?? {};
    return {
      exitCode: Number(r.exitCode ?? -1), stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? ""),
      timedOut: !!r.timedOut, truncated: !!r.truncated,
    };
  }

  async heartbeat(id: string): Promise<void> {
    await this.gql(`mutation ($environmentId: String!, $id: String!) { sandboxHeartbeat(environmentId: $environmentId, id: $id) { id } }`,
      { environmentId: this.env(), id });
  }

  async destroy(id: string): Promise<void> {
    await this.gql(`mutation ($environmentId: String!, $id: String!) { sandboxDestroy(environmentId: $environmentId, id: $id) { id } }`,
      { environmentId: this.env(), id });
  }

  async listActive(): Promise<ShellSandbox[]> {
    const d = await this.gql<{ sandboxes: any }>(
      `query ($environmentId: String!) { sandboxes(environmentId: $environmentId, active: true) { edges { node { ${SANDBOX_FIELDS} } } } }`,
      { environmentId: this.env() });
    return (d.sandboxes?.edges ?? []).map((e: any) => toSandbox(e.node));
  }

  /** Names of the saved checkpoints in this environment. */
  async checkpoints(): Promise<string[]> {
    const d = await this.gql<{ sandboxCheckpoints: any[] }>(
      `query ($environmentId: String!) { sandboxCheckpoints(environmentId: $environmentId) { id key } }`, { environmentId: this.env() });
    return (d.sandboxCheckpoints ?? []).map((c) => String(c.key ?? c.id));
  }

  saveDisk(sandboxId: string, name: string) { return this.checkpoint(sandboxId, name); }

  async deleteDisk(name: string): Promise<void> {
    const d = await this.gql<{ sandboxCheckpoints: any[] }>(
      `query ($environmentId: String!) { sandboxCheckpoints(environmentId: $environmentId) { id key } }`, { environmentId: this.env() });
    const c = (d.sandboxCheckpoints ?? []).find((x) => String(x.key ?? x.id) === name);
    if (!c) return;
    await this.gql(`mutation ($environmentId: String!, $id: ID!) { sandboxCheckpointDelete(environmentId: $environmentId, id: $id) }`,
      { environmentId: this.env(), id: String(c.id) });
  }

  async checkpoint(sandboxId: string, name: string): Promise<void> {
    await this.gql(`mutation ($environmentId: String!, $name: String!, $sandboxId: String!) {
        sandboxCheckpointCreate(environmentId: $environmentId, name: $name, sandboxId: $sandboxId) { id } }`,
      { environmentId: this.env(), name, sandboxId }, 600_000);
  }

  /**
   * Railway's own template builder (sandboxTemplateBuild) failed for every recipe on 2026-12-13, even `echo hello`,
   * while the same steps run fine through sandboxExec. So templates are made the other way the API offers: run the
   * steps in a plain sandbox and save its disk as a named checkpoint.
   */
  async templateReady(recipe: TemplateRecipe): Promise<boolean> {
    return (await this.checkpoints()).includes(templateKey(recipe));
  }

  async ensureTemplate(recipe: TemplateRecipe, onLog: (line: string) => void = () => {}): Promise<string> {
    const key = templateKey(recipe);
    if ((await this.checkpoints()).includes(key)) return key;
    // A long step can lose its connection at Railway's edge (502/503/504) while the command is still running there. The step
    // is not retried on that sandbox (it could collide with itself); the whole image is made again on a fresh one.
    for (let attempt = 1; ; attempt++) {
      onLog(`Preparing sandbox image ${key} (first time only, a few minutes)${attempt > 1 ? `, attempt ${attempt}` : ""}...`);
      try { return await this.prepareTemplate(recipe, key, onLog); }
      catch (e) {
        const transient = e instanceof RailwayError && [502, 503, 504].includes(e.status ?? 0);
        if (!transient || attempt >= 3) throw e;
        onLog(`Railway's gateway dropped the connection (${e.status}); starting the image over on a fresh sandbox.`);
      }
    }
  }

  private async prepareTemplate(recipe: TemplateRecipe, key: string, onLog: (line: string) => void): Promise<string> {
    const sb = await this.create({ idleTimeoutMinutes: 5 });
    try {
      await this.waitRunning(sb.id);
      for (const [i, step] of recipe.instructions.entries()) {
        onLog(`step ${i + 1}/${recipe.instructions.length}`);
        await this.heartbeat(sb.id);
        const r = await this.exec(sb.id, step, 600);
        if (r.exitCode !== 0 || r.timedOut) {
          throw new RailwayError(`Preparing the sandbox image failed at step ${i + 1} (exit ${r.exitCode}${r.timedOut ? ", timed out" : ""}): ${(r.stderr || r.stdout).slice(-400)}`);
        }
      }
      await this.checkpoint(sb.id, key);
      onLog(`Saved sandbox image ${key}.`);
      return key;
    } finally {
      await this.destroy(sb.id).catch(() => { /* the reaper finds it */ });
    }
  }
}

function toSandbox(n: any): ShellSandbox {
  return {
    id: String(n?.id ?? ""), status: String(n?.status ?? "FAILED") as ShellSandboxStatus,
    region: n?.region ?? undefined, createdAt: n?.createdAt ?? undefined,
    idleTimeoutMinutes: n?.idleTimeoutMinutes ?? null, failureReason: n?.failureReason ?? null,
    domains: Array.isArray(n?.domains) ? n.domains.map((d: any) => ({ port: Number(d.port), url: `https://${d.domain}` })) : [],
  };
}
