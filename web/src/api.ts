import type { FixStatus, SpeedRun, SpeedRunSummary } from "./speed";
import type { PluginActionResult, PluginHistoryEntry, PluginJob, PluginList } from "./plugins";
import type { AutopilotState, BoardTask, BoardView, JiraIssueRow, NewTaskInput, Priority, Routine, RoutineReport, RunView, BackgroundLogEntry, DocBrief, DocFull, ImageSettings, JiraStatus, McpPreset, McpServerConfig, Project, AccountInfo, AdminJobRow, AdminOverview, InstructionVersion, Limits, LogRow, Role, ConnectorInfo, SteelHealth, TemplatesReport, ApprovalMode, AssistantInfo, ChangeRecord, DiffData, HostingerHealth, ModelsReport, ProviderInfo, SiteStatus, JobEvent, JobSummary, Site, TimelineItem, UploadedFile, VoiceSettings } from "./types";

const TOKEN_KEY = "lc_token";
export const getToken = () => localStorage.getItem(TOKEN_KEY) ?? "";
export const setToken = (t: string) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY));

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

/** Inside the WordPress widget: the person's signed token from the plugin (per person, per site, short-lived). */
let widgetToken = "";
export const setWidgetToken = (t: string) => { widgetToken = t; };

/** The workspace the app shows (workspaces on the backend); every request says which, the backend checks it may. */
const WS_KEY = "lc_workspace";
export const getWorkspace = () => localStorage.getItem(WS_KEY) ?? "";
/** Switch workspace: everything on screen belongs to the old one, so the page loads again. */
export const switchWorkspace = (id: string) => { localStorage.setItem(WS_KEY, id); location.assign("/"); };

const authHeaders = (extra: Record<string, string> = {}): Record<string, string> => {
  const t = getToken();
  const ws = widgetToken ? "" : getWorkspace();
  return { ...(widgetToken ? { "X-Livecrafts-Widget": widgetToken } : t ? { Authorization: `Bearer ${t}` } : {}), ...(ws ? { "X-Workspace": ws } : {}), ...extra };
};

export type WorkspaceRole = "admin" | "member";
export interface WorkspaceRow { id: string; name: string; role: WorkspaceRole | null; sites: number; members: number; isDefault: boolean }
export interface WorkspaceEvent { id: string; workspaceId: string; workspaceName?: string; at: string; kind: "failed" | "error" | "limit"; title: string; detail?: string; siteId?: string; siteName?: string; jobId?: string; count?: number }
export interface WorkspaceResources {
  id: string; name: string; isDefault: boolean; members: number; sites: number;
  limits: { sandboxes: number };
  sandboxes: { count: number; running: number; shared: boolean; error?: string } | null;
  ai: { own?: string; keys?: number; claude?: boolean; codex?: boolean; railway?: boolean };
  computer: { connected: boolean; machine?: string };
  usage: { tokens: number; steps: number };
  failures24h: number;
}
export interface ResourcesReport {
  month: string; workspaces: WorkspaceResources[];
  browser: { slots: number; open: number; openBy: Record<string, number>; waiting: Record<string, number>; waits: number; avgWaitMs: number; since: string };
}
export interface WorkspaceList { current: string; storage: "postgres" | "file"; canCreate: boolean; workspaces: WorkspaceRow[] }
export interface WorkspaceDashboard { id: string; workspaceId: string; name: string; createdAt: string }
export interface WorkspaceDetail {
  workspace: { id: string; name: string; createdAt: string }; role: WorkspaceRole; isDefault: boolean; storage: "postgres" | "file";
  members: { accountId: string; role: WorkspaceRole; email: string; name: string; addedAt: string }[];
  dashboards: WorkspaceDashboard[];
  sites: { siteId: string; workspaceId: string; dashboardId?: string; host: string; name: string }[];
  credentials?: WorkspaceCredentials;
  usage: { month: string; tokens: number; steps: number; byModel: Record<string, number> };
}
export interface WorkspaceCredentials { providers: Record<string, string>; claudeSubscription?: string; codexSubscription?: string; railway?: { token: string; kind?: string; environmentId?: string } }
export interface WorkspaceCredentialPatch { providers?: Record<string, string>; claudeOauthToken?: string; codexAuthJson?: string; railwayToken?: string; railwayTokenKind?: string; railwayEnvironmentId?: string }

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: authHeaders(body !== undefined ? { "Content-Type": "application/json" } : {}),
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as any).error ?? `HTTP ${res.status}`);
  return data as T;
}

/** The chat's own browser (wp-admin and a preview tab), as the browser pane sees it. */
/** A tab of the assistant's browser: "admin", "preview" or "t<n>". */
export type BrowserTab = string;
export interface BrowserTabInfo { id: BrowserTab; title: string; url: string }
export interface BrowserStatus { open: boolean; tab?: BrowserTab; tabs?: BrowserTab[]; url?: string; title?: string; control?: "assistant" | "person"; width?: number; height?: number }
/** control = this person may take over; available = the server has a browser at all. */
export interface SnapElement { x: number; y: number; w: number; h: number; tag: string; label: string; selector: string; text?: string; elementor?: { id: string; type: string; widget?: string } }
export interface PageSnapshot { ok: boolean; screenshotId: string; device: string; url: string; width: number; height: number; full: boolean; elements: SnapElement[] }
export interface BrowserTicket { ticket: string; expiresIn: number; control: boolean; available: boolean; status: BrowserStatus }

export interface TermItem { id: number; name: string; count: number }
export interface MediaItem { id: number; url: string; full: string; alt: string; title: string }
export interface SendArgs { prompt: string; fileIds: string[]; /** The project a new session starts in. */ projectId?: string; pageUrl?: string; selectedTarget?: string; approvalMode?: ApprovalMode; model?: string; extraContext?: string; kind?: "new" | "note" | "edit"; /** The person spoke this request: the backend runs it as a voice job. */ voice?: boolean; /** false = the assistant is not offered the layout picker in this conversation. */ layoutPicker?: boolean; /** "workspace" = start a central agent conversation (no siteId). */ scope?: "workspace" }

export interface PluginRelease { ok: boolean; version: string; channel: string; lastUpdated: string; requires: string; requiresPhp: string; fileName: string }

export const api = {
  // workspaces
  workspaces: () => request<WorkspaceList>("GET", "/workspaces"),
  resources: () => request<ResourcesReport>("GET", "/workspaces/resources"),
  setWorkspaceLimits: (id: string, limits: { sandboxes: number }) => request<{ limits: { sandboxes: number } }>("PUT", `/workspaces/resources/${id}`, limits),
  workspaceEvents: (since?: string) => request<{ events: WorkspaceEvent[] }>("GET", `/workspaces/events${since ? `?since=${encodeURIComponent(since)}` : ""}`),
  createWorkspace: (name: string) => request<{ id: string; name: string }>("POST", "/workspaces", { name }),
  workspace: (id: string) => request<WorkspaceDetail>("GET", `/workspaces/${id}`),
  renameWorkspace: (id: string, name: string) => request("PATCH", `/workspaces/${id}`, { name }),
  deleteWorkspace: (id: string) => request("DELETE", `/workspaces/${id}`),
  setWorkspaceCredentials: (id: string, patch: WorkspaceCredentialPatch) => request<WorkspaceCredentials>("PUT", `/workspaces/${id}/credentials`, patch),
  addWorkspaceMember: (id: string, email: string, role: WorkspaceRole) => request("POST", `/workspaces/${id}/members`, { email, role }),
  setWorkspaceMember: (id: string, accountId: string, role: WorkspaceRole) => request("PATCH", `/workspaces/${id}/members/${accountId}`, { role }),
  removeWorkspaceMember: (id: string, accountId: string) => request("DELETE", `/workspaces/${id}/members/${accountId}`),
  createDashboard: (id: string, name: string) => request<WorkspaceDashboard>("POST", `/workspaces/${id}/dashboards`, { name }),
  renameDashboard: (id: string, dashId: string, name: string) => request("PATCH", `/workspaces/${id}/dashboards/${dashId}`, { name }),
  deleteDashboard: (id: string, dashId: string) => request("DELETE", `/workspaces/${id}/dashboards/${dashId}`),
  assignSite: (id: string, siteId: string, dashboardId: string | null) => request("PUT", `/workspaces/${id}/sites/${siteId}`, { dashboardId }),
  moveSite: (id: string, siteId: string, to: string) => request("POST", `/workspaces/${id}/sites/${siteId}/move`, { to }),
  /** A sandbox website's machine: wakes it / keeps it awake while the person has it open ({ sandbox: false } for other sites). */
  keepSiteAwake: (siteId: string) => request<{ sandbox: boolean; state?: string; sleepsInMinutes?: number }>("POST", `/sites/${siteId}/box`),
  /** A question while the chat is working: answered on the side; the running request is not interrupted. */
  askOnTheSide: (jobId: string, prompt: string) => request<{ id: string }>("POST", `/jobs/${jobId}/ask`, { prompt }),
  /** Stop the running work and send this as the corrected request. */
  steer: (jobId: string, prompt: string) => request<JobSummary>("POST", `/jobs/${jobId}/steer`, { prompt }),
  queueMessage: (jobId: string, body: { prompt: string; fileIds?: string[]; pageUrl?: string; selectedTarget?: string; approvalMode?: ApprovalMode; model?: string; layoutPicker?: boolean }) =>
    request<{ queued: boolean; items: Array<{ id: string; prompt: string }> }>("POST", `/jobs/${jobId}/queue`, body),
  unqueueMessage: (jobId: string, qid: string) =>
    request<{ items: Array<{ id: string; prompt: string }> }>("DELETE", `/jobs/${jobId}/queue/${qid}`),

  // ---- the newest Livecrafts plugin on the update feed this backend follows (owners and developers)
  pluginRelease: () => request<PluginRelease>("GET", "/integrations/plugin"),
  /** Downloads the zip through the backend (it needs the sign-in) and hands it to the browser as livecrafts.zip. */
  pluginZipUrl: async (): Promise<string> => {
    const res = await fetch("/integrations/plugin/download", { headers: authHeaders() });
    if (!res.ok) throw new Error("Failed to load livecrafts.zip");
    return URL.createObjectURL(await res.blob());
  },
  downloadMesh: async (url: string) => {
    const res = await fetch(url, { headers: authHeaders(), redirect: "error" });
    if (!res.ok || res.headers.get("Content-Type") !== "model/gltf-binary") throw Error("Mesh unavailable");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(await res.blob());
    link.download = "mesh.glb";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  },
  downloadPlugin: async () => {
    const res = await fetch("/integrations/plugin/download", { headers: authHeaders() });
    if (!res.ok) { const d = await res.json().catch(() => ({})); throw new ApiError(res.status, (d as any).error ?? `HTTP ${res.status}`); }
    const ver = res.headers.get("X-Livecrafts-Plugin-Version") ?? "";
    const fileName = ver ? `livecrafts-${ver}.zip` : "livecrafts.zip";
    const blob = await res.blob();
    const href = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement("a"), { href, download: fileName });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 10_000);
    return ver;
  },

  health: () => request<{ ok: boolean; model: string; authRequired: boolean; accounts?: boolean; fullAccess?: boolean; themeWrites?: boolean; allowCli?: boolean; fullAccessSource?: "env" | "saved" | "default" }>("GET", "/health"),

  // ---- projects (each with its sessions: the jobs carry their projectId)
  projects: (archived = false) => request<Project[]>("GET", `/projects${archived ? "?archived=1" : ""}`),
  createProject: (b: { siteId: string; name: string; description?: string; instructions?: string; model?: string; approvalMode?: ApprovalMode }) => request<Project>("POST", "/projects", b),
  updateProject: (id: string, b: Partial<Pick<Project, "name" | "description" | "instructions" | "model" | "approvalMode" | "archived">> & { jira?: { projectKey: string } | null }) => request<Project>("PATCH", `/projects/${id}`, b),

  // ---- the task board: one task for many sites, run in turn (backend board.ts)
  board: (archived = false) => request<BoardView>("GET", `/board${archived ? "?archived=1" : ""}`),
  createTasks: (b: { tasks: NewTaskInput[]; siteIds: string[]; approvalMode?: ApprovalMode; model?: string; start?: boolean; jiraProjectKey?: string }) =>
    request<{ tasks: BoardTask[]; problems: { title: string; error: string }[] }>("POST", "/board/tasks", b),
  updateTask: (id: string, b: { title?: string; detail?: string; priority?: Priority; labels?: string[]; siteIds?: string[]; approvalMode?: ApprovalMode; model?: string; archived?: boolean }) =>
    request<BoardTask>("PATCH", `/board/tasks/${id}`, b),
  deleteTask: (id: string) => request<{ ok: boolean }>("DELETE", `/board/tasks/${id}`),
  startTask: (id: string, b: { siteIds?: string[]; again?: boolean } = {}) => request<BoardTask>("POST", `/board/tasks/${id}/start`, b),
  stopTask: (id: string, b: { siteIds?: string[] } = {}) => request<BoardTask>("POST", `/board/tasks/${id}/stop`, b),
  startTasks: (ids: string[]) => request<BoardView & { started: number; problems: { id: string; error: string }[] }>("POST", "/board/start", { ids }),
  linkTaskJira: (id: string, b: { key?: string; projectKey?: string }) => request<BoardTask>("POST", `/board/tasks/${id}/jira`, b),
  unlinkTaskJira: (id: string) => request<BoardTask>("DELETE", `/board/tasks/${id}/jira`),
  boardJiraIssues: (project: string, q = "") => request<{ issues: JiraIssueRow[] }>("GET", `/board/jira/issues?project=${encodeURIComponent(project)}${q ? `&q=${encodeURIComponent(q)}` : ""}`),
  refreshBoardJira: () => request<BoardView>("POST", "/board/jira/refresh"),

  // ---- autopilot (routines, escalations, digest, jira trigger)
  autopilot: () => request<AutopilotState>("GET", "/autopilot"),
  autopilotReport: (routineId?: string) =>
    request<RoutineReport>("GET", `/autopilot/report${routineId ? `?routineId=${encodeURIComponent(routineId)}` : ""}`),
  autopilotRun: (taskId: string) => request<RunView>("GET", `/autopilot/runs/${encodeURIComponent(taskId)}`),
  /** Deploy what a standard run prepared: one website, or every website that is ready. */
  autopilotDeploy: (taskId: string, siteId?: string) => request<BoardTask>("POST", `/autopilot/runs/${encodeURIComponent(taskId)}/deploy`, siteId ? { siteId } : {}),
  /** Run websites again, a new attempt each: some, the failed ones, or all. */
  autopilotRerun: (taskId: string, b: { siteIds?: string[]; failed?: boolean } = {}) => request<BoardTask>("POST", `/autopilot/runs/${encodeURIComponent(taskId)}/rerun`, b),
  /** "Ask DORA": the website's chat for this failure (made once per attempt). */
  /** A custom run's post: "published" after the Deploy dialog put it live, or "discarded" (the draft is undone on the site). */
  autopilotReviewPost: (taskId: string, siteId: string, state: "published" | "discarded") => request<BoardTask>("POST", `/autopilot/runs/${encodeURIComponent(taskId)}/review`, { siteId, state }),
  autopilotAskDora: (taskId: string, siteId: string, model?: string) => request<{ jobId: string; reused: boolean }>("POST", `/autopilot/runs/${encodeURIComponent(taskId)}/ask`, { siteId, ...(model ? { model } : {}) }),
  /** Approve what one run (or one website of it) is waiting for. */
  autopilotApproveRun: (taskId: string, siteId?: string) =>
    request<{ approved: number; errors: string[] }>("POST", "/autopilot/approve-all", { taskId, ...(siteId ? { siteId } : {}) }),
  autopilotApproveAll: (routineId?: string) =>
    request<{ approved: number; errors: string[] }>("POST", "/autopilot/approve-all", routineId ? { routineId } : {}),
  autopilotAsk: (b: { prompt: string; routineId?: string; siteIds?: string[] }) =>
    request<BoardTask>("POST", "/autopilot/ask", b),
  createRoutine: (b: Partial<Routine>) => request<Routine>("POST", "/autopilot/routines", b),
  updateRoutine: (id: string, b: Partial<Routine>) => request<Routine>("PATCH", `/autopilot/routines/${id}`, b),
  deleteRoutine: (id: string) => request<{ ok: boolean }>("DELETE", `/autopilot/routines/${id}`),
  runRoutine: (id: string) => request<BoardTask>("POST", `/autopilot/routines/${id}/run`),
  runFromJira: (b: { issueKey: string; siteIds: string[]; approvalMode?: ApprovalMode; start?: boolean }) =>
    request<BoardTask>("POST", "/autopilot/from-jira", b),

  // ---- accounts
  authStatus: () => request<{ setupNeeded: boolean; rootTokenRequired: boolean }>("GET", "/auth/status"),
  setup: (b: { email: string; name: string; password: string; rootToken?: string }) => request<{ token: string; account: AccountInfo }>("POST", "/auth/setup", b),
  login: (email: string, password: string) => request<{ token: string; account: AccountInfo }>("POST", "/auth/login", { email, password }),
  logout: () => request<{ ok: boolean }>("POST", "/auth/logout"),
  me: () => request<{ root: boolean; account: AccountInfo | null }>("GET", "/auth/me"),
  changePassword: (current: string, next: string) => request<{ ok: boolean; token: string }>("PUT", "/auth/password", { current, next }),
  myInstructions: () => request<{ text: string; history: InstructionVersion[] }>("GET", "/auth/instructions"),
  saveMyInstructions: (text: string) => request<{ text: string; history: InstructionVersion[] }>("PUT", "/auth/instructions", { text }),
  resetMyInstructions: () => request<{ text: string; history: InstructionVersion[] }>("POST", "/auth/instructions/reset"),

  // ---- a project's documents (read and analysed in the background; nothing happens until a person acts on a task)
  documents: (projectId: string) => request<{ documents: DocBrief[] }>("GET", `/projects/${projectId}/documents`),
  document: (id: string) => request<DocFull>("GET", `/documents/${id}`),
  async uploadDocument(projectId: string, file: File): Promise<DocBrief> {
    const res = await fetch(`/projects/${projectId}/documents`, { method: "POST", headers: authHeaders({ "X-Filename": encodeURIComponent(file.name), "Content-Type": "application/octet-stream" }), body: file });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, (data as any).error ?? `HTTP ${res.status}`);
    return data as DocBrief;
  },
  reanalyseDocument: (id: string) => request<DocBrief>("POST", `/documents/${id}/analyze`, {}),
  deleteDocument: (id: string) => request<{ ok: boolean }>("DELETE", `/documents/${id}`),
  fileTickets: (id: string, taskIds: string[]) => request<{ created: { taskId: string; key: string; url: string }[]; failed: { taskId: string; error: string }[]; document: DocFull }>("POST", `/documents/${id}/tickets`, { taskIds }),
  startTaskSession: (id: string, taskId: string) => request<{ jobId: string; document: DocFull }>("POST", `/documents/${id}/tasks/${taskId}/session`),
  runDocumentParallel: (id: string, taskIds?: string[]) => request<{ ok: boolean; started: { taskId: string; jobId: string; title: string }[]; document: DocFull }>("POST", `/documents/${id}/run-parallel`, { taskIds }),
  dismissTask: (id: string, taskId: string, dismissed: boolean) => request<DocFull>("PATCH", `/documents/${id}/tasks/${taskId}`, { dismissed }),

  // ---- my Jira (each account connects its own; the token never comes back)
  jira: () => request<JiraStatus>("GET", "/auth/jira"),
  connectJira: (b: { siteUrl: string; email: string; token?: string }) => request<JiraStatus>("PUT", "/auth/jira", b),
  disconnectJira: () => request<JiraStatus>("DELETE", "/auth/jira"),
  jiraProjects: (q = "") => request<{ projects: { key: string; name: string }[] }>("GET", `/auth/jira/projects${q ? `?q=${encodeURIComponent(q)}` : ""}`),

  // ---- the admin panel
  adminOverview: () => request<AdminOverview>("GET", "/admin/overview"),
  adminAccounts: () => request<{ accounts: AccountInfo[] }>("GET", "/admin/accounts"),
  createAccount: (b: { email: string; name: string; password: string; role: Role; siteIds?: string[]; limits?: Limits }) => request<AccountInfo>("POST", "/admin/accounts", b),
  updateAccount: (id: string, b: { name?: string; role?: Role; siteIds?: string[]; limits?: Limits; disabled?: boolean; password?: string }) => request<AccountInfo>("PATCH", `/admin/accounts/${id}`, b),
  deleteAccount: (id: string) => request<{ ok: boolean }>("DELETE", `/admin/accounts/${id}`),
  endAccountSessions: (id: string) => request<{ ok: boolean }>("DELETE", `/admin/accounts/${id}/sessions`),
  resetAccountInstructions: (id: string) => request<AccountInfo>("POST", `/admin/accounts/${id}/instructions/reset`),
  adminJobs: (q: { status?: string; site?: string; account?: string; q?: string } = {}) => request<{ jobs: AdminJobRow[] }>("GET", "/admin/jobs?" + new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][])),
  adminJob: (id: string) => request<{ job: any; events: JobEvent[]; steps: any[] }>("GET", `/admin/jobs/${id}`),
  adminLogs: (q: { day?: string; level?: string; q?: string } = {}) => request<{ day: string; rows: LogRow[] }>("GET", "/admin/logs?" + new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][])),
  adminCrashes: () => request<{ text: string }>("GET", "/admin/crashes"),
  adminPrompt: (site?: string, account?: string) => request<{ site: { id: string; name: string }; account: { id: string; name: string } | null; text: string; chars: number; note: string }>("GET", "/admin/prompt?" + new URLSearchParams(Object.entries({ site, account }).filter(([, v]) => v) as [string, string][])),
  /** The live log, as server-sent events. EventSource cannot send headers, so it reads with fetch. */
  followLogs(onRow: (r: LogRow) => void, signal: AbortSignal) {
    void (async () => {
      const res = await fetch("/admin/logs/stream", { headers: authHeaders(), signal });
      const reader = res.body?.getReader(); if (!reader) return;
      const dec = new TextDecoder(); let buf = "";
      for (;;) {
        const { value, done } = await reader.read(); if (done) return;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf("\n\n")) !== -1) {
          const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
          const d = chunk.split("\n").find((l) => l.startsWith("data: "));
          if (d) { try { onRow(JSON.parse(d.slice(6))); } catch { /* a keep-alive */ } }
        }
      }
    })().catch(() => { /* stopped */ });
  },
  sites: () => request<Site[]>("GET", "/sites"),
  terms: (siteId: string) => request<{ categories: TermItem[]; tags: TermItem[] }>("GET", `/sites/${siteId}/terms`),
  media: (siteId: string, search = "") => request<MediaItem[]>("GET", `/sites/${siteId}/media${search ? `?search=${encodeURIComponent(search)}` : ""}`),
  previewToken: (siteId: string) => request<{ token: string; param: string; /** HTML websites: the preview's own address */ base?: string }>("POST", `/sites/${siteId}/preview-token`, {}),
  addSite: (b: { name: string; url: string; username: string; appPassword: string }) => request<Site & { plugin?: any; reconnected?: boolean; hostingNote?: string | null }>("POST", "/sites", b),
  webSites: () => request<Site[]>("GET", "/web-sites"),
  addWebSite: (b: { name: string; url: string }) => request<Site>("POST", "/web-sites", b),
  deleteWebSite: (id: string) => request("DELETE", `/web-sites/${id}`),
  deleteSite: (id: string) => request("DELETE", `/sites/${id}`),
  updateSite: (id: string, b: { name?: string; username?: string; appPassword?: string }) => request<Site>("PUT", `/sites/${id}`, b),
  templates: (id: string) => request<TemplatesReport>("GET", `/sites/${id}/templates`),
  /** One template rendered with sample content, for the component gallery. */
  renderTemplate: (siteId: string, id: string, variant?: string) =>
    request<{ ok: boolean; html: string; css: string[]; custom?: string }>(
      "GET", `/sites/${siteId}/templates/render?id=${encodeURIComponent(id)}${variant ? `&variant=${encodeURIComponent(variant)}` : ""}`),
  siteStatus: (id: string) => request<SiteStatus>("GET", `/sites/${id}/status`),
  assistant: (id: string, fresh = false) => request<AssistantInfo>("GET", `/sites/${id}/assistant${fresh ? "?fresh=1" : ""}`),
  deleteJob: (id: string) => request("DELETE", `/jobs/${id}`),
  jobContext: (id: string) => request<import("./components/ContextMeter").ChatContext>("GET", `/jobs/${id}/context`),
  compactJob: (id: string) => request<import("./components/ContextMeter").ChatContext & { compacted: boolean; before?: number; note?: string }>("POST", `/jobs/${id}/compact`),
  setApprovalMode: (jobId: string, mode: ApprovalMode) => request<JobSummary>("PUT", `/jobs/${jobId}/approval-mode`, { mode }),
  revertRequest: (jobId: string, requestId: number) => request<{ ok: boolean; reverted: number; /** the old version is a draft now */ deploy?: boolean }>("POST", `/jobs/${jobId}/requests/${requestId}/revert`),
  changeDiff: (jobId: string, changeId: string) => request<DiffData>("GET", `/jobs/${jobId}/changes/${changeId}/diff`),
  saveProvider: (id: string, b: { apiKey?: string; baseUrl?: string; testModel?: string }) => request<{ ok: boolean; models: ProviderInfo[]; test?: { ok: boolean; reply?: string; ms: number } }>("PUT", `/integrations/models/${id}`, b),
  removeProvider: (id: string) => request<{ ok: boolean; models: ProviderInfo[] }>("DELETE", `/integrations/models/${id}`),
  models: () => request<ModelsReport>("GET", "/models"),
  /** Re-reads the Claude CLI on the backend machine now - what "Check again" does after `claude auth login`. */
  recheckProviders: () => request<{ ok: boolean; models: ProviderInfo[] }>("POST", "/integrations/models/recheck"),
  /** Teach a provider a model name its built-in list does not have. It is tested before it is kept. */
  addProviderModel: (id: string, model: string) => request<{ ok: boolean; models: ProviderInfo[] }>("POST", `/integrations/models/${id}/models`, { model }),
  removeProviderModel: (id: string, model: string) => request<{ ok: boolean; models: ProviderInfo[] }>("DELETE", `/integrations/models/${id}/models`, { model }),
  /** A short-lived key for ONE realtime voice call (the API key stays on the backend). */
  realtimeSession: (b: { siteId?: string; botName?: string; pageUrl?: string }) =>
    request<{ value: string; model: string; voice: string; expiresAt?: number; tuning?: Record<string, unknown> }>("POST", "/voice/realtime/session", b),
  claudeCliToken: () => request<{ source: "saved" | "none"; cli?: { ready?: boolean; version?: string; error?: string; fix?: string } }>("GET", "/integrations/claude-cli-token"),
  setClaudeCliToken: (token: string) => request<{ ok: boolean; source: "saved" | "none"; cli?: { ready?: boolean; version?: string; error?: string; fix?: string } }>("PUT", "/integrations/claude-cli-token", { token }),
  connector: () => request<ConnectorInfo>("GET", "/integrations/connector"),
  newConnectorToken: () => request<ConnectorInfo & { token: string }>("POST", "/integrations/connector/token"),
  revokeConnector: () => request<ConnectorInfo>("DELETE", "/integrations/connector/token"),
  testModel: (model: string) => request<{ ok: boolean; reply?: string; error?: string; ms: number }>("POST", "/integrations/models/test", { model }),
  jobs: () => request<JobSummary[]>("GET", "/jobs"),
  backgroundTasks: () => request<{ jobs: JobSummary[]; speedRuns: SpeedRunSummary[] }>("GET", "/background-tasks"),
  job: (id: string) => request<JobSummary>("GET", `/jobs/${id}`),
  createJob: (siteId: string, a: SendArgs) => request<JobSummary>("POST", "/jobs", { siteId, ...a }),
  message: (jobId: string, a: SendArgs) => request<JobSummary>("POST", `/jobs/${jobId}/messages`, a),
  approve: (jobId: string, approvalId: string, approved: boolean, reason?: string) => request<JobSummary>("POST", `/jobs/${jobId}/approvals`, { approvalId, approved, reason }),
  stop: (jobId: string) => request<JobSummary>("POST", `/jobs/${jobId}/stop`),
  resume: (jobId: string, model?: string) => request<JobSummary>("POST", `/jobs/${jobId}/resume`, { model }),
  browserInfo: (jobId: string) => request<{ active: boolean; url?: string; liveViewUrl?: string }>("GET", `/jobs/${jobId}/browser/info`),
  browserOpen: (jobId: string, url: string, device?: "desktop" | "tablet" | "mobile") => request<any>("POST", `/jobs/${jobId}/browser/open`, { url, device }),
  browserHover: (jobId: string, selector: string) => request<any>("POST", `/jobs/${jobId}/browser/hover`, { selector }),
  browserClick: (jobId: string, payload: { x?: number; y?: number; selector?: string }) => request<any>("POST", `/jobs/${jobId}/browser/click`, payload),
  browserType: (jobId: string, text: string, submit?: boolean) => request<any>("POST", `/jobs/${jobId}/browser/type`, { text, submit }),
  browserScroll: (jobId: string, opts: { to?: "top" | "bottom" | "next"; deltaY?: number; selector?: string }) => request<any>("POST", `/jobs/${jobId}/browser/scroll`, opts),
  browserViewport: (jobId: string, device: "desktop" | "tablet" | "mobile") => request<any>("POST", `/jobs/${jobId}/browser/viewport`, { device }),
  /** Inspect the DOM element at (x, y) in the live browser for the comment & property inspector popover. */
  browserInspect: (jobId: string, x: number, y: number) =>
    request<{
      element: {
        tag: string;
        selector: string;
        text: string;
        box: { x: number; y: number; w: number; h: number };
        styles: { color: string; backgroundColor: string; opacity: string; fontFamily: string; fontSize: string; fontWeight: string };
      } | null;
    }>("POST", `/jobs/${jobId}/browser/inspect`, { x, y }),
  /** A one-time ticket (30 seconds) for the live view of the chat's own browser in wp-admin, and how that browser is now. */
  browserTicket: (jobId: string, viewport?: { width: number; height: number }) =>
    request<BrowserTicket>("POST", `/jobs/${jobId}/browser/ticket`, viewport && viewport.width > 0 && viewport.height > 0 ? viewport : {}),
  /** Open a wp-admin screen (the Dashboard by default) in the chat's browser, without asking the assistant. */
  openBrowser: (jobId: string, path?: string, viewport?: { width: number; height: number }) =>
    request<{ ok: boolean; error?: string; url?: string; title?: string }>("POST", `/jobs/${jobId}/browser/admin`, {
      ...(path ? { path } : {}),
      ...(viewport && viewport.width > 0 && viewport.height > 0 ? viewport : {}),
    }),
  revertChange: (jobId: string, changeId: string) => request<Record<string, unknown>>("POST", `/jobs/${jobId}/changes/${changeId}/revert`),
  linkHosting: (siteId: string) => request<Site>("POST", `/sites/${siteId}/link-hosting`),

  integrations: () => request<{
    hostinger: HostingerHealth;
    models: ProviderInfo[];
    defaultModel: string;
    pagespeed?: { keySource: "env" | "saved" | "none" };
    fullAccess?: { enabled: boolean; themeWrites: boolean; allowCli: boolean; source: "env" | "saved" | "default" };
    mcp?: { servers: McpServerConfig[]; presets: McpPreset[] };
    voice?: { available: boolean; sttAvailable?: boolean; ttsAvailable?: boolean; provider?: string; settings?: VoiceSettings; realtime?: { available: boolean; model: string; voice: string } };
    image?: { settings?: ImageSettings; openaiAvailable?: boolean; geminiAvailable?: boolean };
    figma?: { keySource: "env" | "saved" | "none"; trialLimit: number; cacheTtlMinutes: number };
    steel?: SteelHealth;
  }>("GET", "/integrations"),
  saveDefaultModel: (model: string) => request<{ ok: boolean; defaultModel: string }>("PUT", "/integrations/default-model", { model }),
  saveMcpServer: (server: Partial<McpServerConfig>) => request<{ ok: boolean; server: McpServerConfig; servers: McpServerConfig[] }>("PUT", "/integrations/mcp", server),
  deleteMcpServer: (id: string) => request<{ ok: boolean; servers: McpServerConfig[] }>("DELETE", `/integrations/mcp/${id}`),
  skills: () => request<{ skills: SkillRow[] }>("GET", "/skills"),
  addSkill: (b: { url?: string; text?: string }) => request<{ added: string; skills: SkillRow[] }>("POST", "/skills", b),
  switchSkill: (name: string, on: boolean) => request<{ skills: SkillRow[] }>("POST", `/skills/${encodeURIComponent(name)}/switch`, { on }),
  removeSkill: (name: string) => request<{ skills: SkillRow[] }>("DELETE", `/skills/${encodeURIComponent(name)}`),
  boxMcp: () => request<BoxMcpStatus>("GET", "/wpbox/mcp"),
  testMcpServer: (id: string) => request<{ ok: boolean; tools?: { name: string; description?: string }[]; ms: number; error?: string }>("POST", `/integrations/mcp/${id}/test`, {}),
  saveVoiceSettings: (settings: VoiceSettings) => request<{ ok: boolean; settings: VoiceSettings }>("PUT", "/integrations/voice", settings),
  saveImageSettings: (settings: ImageSettings) => request<{ ok: boolean; settings: ImageSettings }>("PUT", "/integrations/image", settings),
  saveFigmaSettings: (b: { token?: string; trialLimit?: number; cacheTtlMinutes?: number }) => request<{ ok: boolean; keySource: "env" | "saved" | "none"; trialLimit: number; cacheTtlMinutes: number }>("PUT", "/integrations/figma", b),
  removeFigmaToken: () => request<{ ok: boolean; keySource: "env" | "saved" | "none" }>("DELETE", "/integrations/figma"),
  saveSteelSettings: (b: { apiUrl?: string; apiKey?: string; useProxy?: boolean; solveCaptcha?: boolean }) => request<{ ok: boolean; steel: SteelHealth }>("PUT", "/integrations/steel", b),
  testSteel: () => request<SteelHealth>("POST", "/integrations/steel/test", {}),
  setFullAccess: (enabled: boolean) => request<{ ok: boolean; enabled: boolean; themeWrites: boolean; allowCli: boolean; source: "env" | "saved" | "default" }>("PUT", "/integrations/full-access", { enabled }),
  savePagespeedKey: (apiKey: string) => request<{ ok: boolean; pagespeed: { keySource: "env" | "saved" | "none" } }>("PUT", "/integrations/pagespeed", { apiKey }),
  removePagespeedKey: () => request<{ ok: boolean; pagespeed: { keySource: "env" | "saved" | "none" } }>("DELETE", "/integrations/pagespeed"),
  speedHistory: (siteId: string, url?: string) => request<{ runs: SpeedRunSummary[]; google: { keySource: "env" | "saved" | "none" }; local: boolean }>("GET", `/sites/${siteId}/pagespeed${url ? `?url=${encodeURIComponent(url)}` : ""}`),
  startSpeed: (siteId: string, url: string, device: "mobile" | "desktop" | "both") => request<SpeedRunSummary>("POST", `/sites/${siteId}/pagespeed`, { url, device }),
  speedRun: (siteId: string, runId: string) => request<SpeedRun>("GET", `/sites/${siteId}/pagespeed/${runId}`),
  /** Section Gallery: the catalogue (+ how the open page is built and where a section can go). */
  sections: (siteId: string, post?: number) => request<SectionCatalogue>("GET", `/sites/${siteId}/sections${post ? `?post=${post}` : ""}`),
  sectionPreview: (siteId: string, id: string, brand?: { color: string; on: string; radius?: number } | null) => request<{ ok: boolean; html: string }>("GET", `/sites/${siteId}/sections/preview?id=${encodeURIComponent(id)}${brand ? `&brand=${encodeURIComponent(brand.color)}&on=${encodeURIComponent(brand.on)}${brand.radius !== undefined ? `&radius=${brand.radius}` : ""}` : ""}`),
  sectionUsage: (site?: string) => request<SectionUsage>("GET", `/sections/usage${site ? `?site=${encodeURIComponent(site)}` : ""}`),
  modelUsage: (month?: string, site?: string) => {
    const q = new URLSearchParams();
    if (month) q.set("month", month);
    if (site) q.set("site", site);
    return request<ModelUsage>("GET", `/models/usage${q.toString() ? `?${q}` : ""}`);
  },
  sectionSite: (siteId: string, layout: Record<string, unknown>) => request<{ ok: boolean; layout: any; containerSynced: boolean }>("POST", `/sites/${siteId}/sections/site`, { layout }),
  addSection: (siteId: string, body: { id: string; post: number; place?: string; layout?: Record<string, unknown> | null }) => request<{ ok: boolean; name: string; place: string; builder: string; change: any }>("POST", `/sites/${siteId}/sections/add`, body),
  /** Comment mode: a full-page picture of a page and where its elements are on it (draft view unless view is "live"). */
  snapshot: (siteId: string, b: { url?: string; device?: "desktop" | "tablet" | "mobile"; view?: "draft" | "live" }) => request<PageSnapshot>("POST", `/sites/${siteId}/snapshot`, b),
  guestPreview: (siteId: string, url: string) => request<{ preview: string }>("POST", `/sites/${siteId}/guest-preview`, { url }),
  previewHtml: (siteId: string, b: { url?: string; view?: "draft" | "live" }) => request<{ ok: boolean; html: string; url: string }>("POST", `/sites/${siteId}/preview-html`, b),
  plugins: (siteId: string, refresh = false) => request<PluginList>("GET", `/sites/${siteId}/plugins${refresh ? "?refresh=1" : ""}`),
  pluginHistory: (siteId: string) => request<{ history: PluginHistoryEntry[] }>("GET", `/sites/${siteId}/plugins/history`),
  pluginVersions: (siteId: string, plugin: string) => request<{ versions: string[]; note?: string }>("GET", `/sites/${siteId}/plugins/versions?plugin=${encodeURIComponent(plugin)}`),
  updatePlugin: (siteId: string, plugin: string) => request<PluginJob>("POST", `/sites/${siteId}/plugins/update`, { plugin }),
  pluginJob: (siteId: string, id: string) => request<PluginJob>("GET", `/sites/${siteId}/plugins/jobs/${id}`),
  rollbackPlugin: (siteId: string, plugin: string, to: { backup?: string; version?: string } = {}) => request<PluginActionResult>("POST", `/sites/${siteId}/plugins/rollback`, { plugin, ...to }),
  hostingerMigration: (siteId:string, body?:unknown) => request<{phase:string;site:string;domain:string;id?:string;error?:string;changes?:number;until?:number;pages?:{id:number;title:string}[]}>(body?"POST":"GET",`/sites/${siteId}/hostinger-migration`,body),
  deployState: (siteId: string) => request<DeployState>("GET", `/sites/${siteId}/deploy`),
  deploy: (siteId: string, body: { password?: string; keepPass?: "today" | "week" | null; notes?: string; force?: boolean }) =>
    request<DeployState & { ok: boolean; result: any }>("POST", `/sites/${siteId}/deploy`, body),
  revokeDeployPass: (siteId: string) => request<DeployState>("DELETE", `/sites/${siteId}/deploy-pass`),
  markSpeedFix: (siteId: string, runId: string, key: string, status: FixStatus | "open", jobId?: string, requestId?: number) => request<SpeedRun>("PUT", `/sites/${siteId}/pagespeed/${runId}/fix`, { key, status, jobId, requestId }),
  testHostinger: () => request<HostingerHealth>("POST", "/integrations/hostinger/test"),
  saveHostinger: (token: string) => request<HostingerHealth>("PUT", "/integrations/hostinger", { token }),
  removeHostinger: () => request<HostingerHealth>("DELETE", "/integrations/hostinger"),

  /**
   * Voice capabilities. Passing the site and page also asks the backend to read the site's own words now, so
   * that dictation does not have to wait for them later - see the warming note in server.ts.
   */
  voiceInfo: (of?: { siteId?: string; pageUrl?: string }) => {
    const q = new URLSearchParams();
    if (of?.siteId) q.set("siteId", of.siteId);
    if (of?.pageUrl) q.set("pageUrl", of.pageUrl);
    return request<{ available: boolean; voice: string; voices: string[]; stream?: { available: boolean } }>("GET", `/voice${q.toString() ? `?${q}` : ""}`);
  },
  /**
   * Recorded speech -> text ("" when nothing was said). `ms` is how long the speech service itself took, so a slow
   * turn can be split into upload time and service time instead of being called "voice is slow".
   * The browser's language goes with it: without a language, two seconds of audio can be read as the wrong script.
   */
  async transcribe(audio: Blob, signal?: AbortSignal): Promise<{ text: string; ms: number }> {
    const lang = (navigator.language || "").slice(0, 2).toLowerCase();
    const res = await fetch(`/voice/transcribe${/^[a-z]{2}$/.test(lang) ? `?lang=${lang}` : ""}`,
      { method: "POST", headers: authHeaders({ "Content-Type": audio.type || "audio/webm" }), body: audio, signal });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, (data as any).error ?? `Transcription failed (HTTP ${res.status})`);
    return { text: String((data as any).text ?? ""), ms: Number((data as any).ms) || 0 };
  },
  /** Text -> speech (mp3). */
  async speech(text: string, voice: string, signal?: AbortSignal): Promise<Blob> {
    const res = await fetch("/voice/speak", { method: "POST", headers: authHeaders({ "Content-Type": "application/json" }), body: JSON.stringify({ text, voice }), signal });
    if (!res.ok) { const data = await res.json().catch(() => ({})); throw new ApiError(res.status, (data as any).error ?? `Speech failed (HTTP ${res.status})`); }
    return res.blob();
  },

  async uploadFile(file: File): Promise<UploadedFile> {
    const res = await fetch("/files", { method: "POST", headers: authHeaders({ "Content-Type": file.type, "x-filename": file.name }), body: file });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, (data as any).error ?? `Upload failed (HTTP ${res.status})`);
    return data as UploadedFile;
  },
};

/**
 * A picture of a site's home page (taken by the server's browser at most once a day). Resolves to a blob URL, or null
 * when the server has none and cannot take one (no browser, the site is down or behind bot protection).
 */
const thumbs = new Map<string, Promise<string | null>>();
let thumbSlots = 2; // a first picture means a page load on the server: two at a time
const thumbWait: Array<() => void> = [];
export function siteThumbUrl(siteId: string, fresh = false): Promise<string | null> {
  if (!fresh && thumbs.has(siteId)) return thumbs.get(siteId)!;
  const p = (async () => {
    if (thumbSlots === 0) await new Promise<void>((r) => thumbWait.push(r)); else thumbSlots--;
    try {
      // the server gives up after 40 s; never leave a card shimmering longer than that
      const res = await fetch(`/sites/${encodeURIComponent(siteId)}/thumbnail${fresh ? "?fresh=1" : ""}`, { headers: authHeaders(), signal: AbortSignal.timeout(50_000) });
      return res.ok ? URL.createObjectURL(await res.blob()) : null;
    } catch { thumbs.delete(siteId); return null; } // a timeout may succeed next visit
    finally { const next = thumbWait.shift(); if (next) next(); else thumbSlots++; }
  })();
  thumbs.set(siteId, p);
  return p;
}

// Attached images need the auth header too, so fetch them as blobs (and remember them).
export async function previewFrame(id: string, signal: AbortSignal) {
  const res = await fetch(`/screens/${id}?preview=webp`, { headers: authHeaders(), signal });
  if (!res.ok) throw new Error("Preview unavailable");
  return res.blob();
}
const blobCache = new Map<string, string>();
export async function fileUrl(id: string): Promise<string> {
  const hit = blobCache.get(id);
  if (hit) return hit;
  const res = await fetch(id.startsWith("shot_") ? `/screens/${id}` : `/files/${id}`, { headers: authHeaders() });
  if (!res.ok) throw new Error("image unavailable");
  const url = URL.createObjectURL(await res.blob());
  blobCache.set(id, url);
  return url;
}

/**
 * Follow a job's progress (Server-Sent Events over fetch, so the auth header works).
 * Reconnects by itself and resumes after the last event it saw, so closing the laptop or losing wifi loses nothing.
 */
export function followJob(jobId: string, onEvent: (e: JobEvent) => void, onState: (live: boolean) => void): () => void {
  const abort = new AbortController();
  let last = 0;
  (async () => {
    while (!abort.signal.aborted) {
      try {
        const res = await fetch(`/jobs/${jobId}/events?after=${last}`, { headers: authHeaders(), signal: abort.signal });
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        onState(true);
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i: number;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const line = block.split("\n").find((l) => l.startsWith("data: "));
            if (!line) continue;
            const e = JSON.parse(line.slice(6)) as JobEvent;
            if (e.type === "text_delta") onEvent(e); // live-only pieces carry the last saved seq
            else if (e.seq > last) { last = e.seq; onEvent(e); }
          }
        }
      } catch (err) {
        if (abort.signal.aborted) return;
      }
      onState(false);
      await new Promise((r) => setTimeout(r, 1500));
    }
  })();
  return () => abort.abort();
}

/**
 * The widget lends this browser to the assistant: keep a live line open, receive "look at the page" requests,
 * answer them. Reconnects by itself. Returns a function that closes it.
 */
export function followEyes(siteId: string, pageUrl: string, viewport: number, onRequest: (r: { id: string; action: string; args: Record<string, unknown> }) => void): () => void {
  const abort = new AbortController();
  (async () => {
    while (!abort.signal.aborted) {
      try {
        const res = await fetch(`/sites/${siteId}/eyes?pageUrl=${encodeURIComponent(pageUrl)}&viewport=${viewport}`, { headers: authHeaders(), signal: abort.signal });
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i: number;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const block = buf.slice(0, i); buf = buf.slice(i + 2);
            if (!/^event: request/m.test(block)) continue;
            const line = block.split("\n").find((l) => l.startsWith("data: "));
            if (line) onRequest(JSON.parse(line.slice(6)));
          }
        }
      } catch { if (abort.signal.aborted) return; }
      await new Promise((r) => setTimeout(r, 2000));
    }
  })();
  return () => abort.abort();
}

export async function answerEyes(siteId: string, id: string, body: { ok: boolean; result?: unknown; error?: string }) {
  await fetch(`/sites/${siteId}/eyes/${id}`, { method: "POST", headers: authHeaders({ "Content-Type": "application/json" }), body: JSON.stringify(body) }).catch(() => {});
}

const PLAN_TOOLS = /^(?:mcp__livecrafts__|livecraft_)?(?:update_plan|todowrite|todoread)$/;

/** Raw events -> the list of things the chat draws. */
export function buildTimeline(events: JobEvent[]): TimelineItem[] {
  const items: TimelineItem[] = [];
  let ended = false;
  for (const e of events) {
    const d = e.data;
    switch (e.type) {
      case "user": items.push({ kind: "user", seq: e.seq, edited: d.kind === "edit", text: (d.kind === "note" ? "📝 Note: " : "") + String(d.text ?? ""), fileIds: Array.isArray(d.fileIds) ? d.fileIds : [], requestId: typeof d.requestId === "number" ? d.requestId : undefined }); break;
      case "text_delta": {
        const lastItem = items[items.length - 1];
        if (lastItem && lastItem.kind === "assistant" && lastItem.streaming) lastItem.text += String(d.text ?? "");
        else items.push({ kind: "assistant", seq: e.seq, text: String(d.text ?? ""), streaming: true });
        break;
      }
      case "text": {
        // The finished text replaces the streamed pieces (or arrives on its own after a reload).
        const open = [...items].reverse().find((i) => i.kind === "assistant" && i.streaming);
        if (open && open.kind === "assistant") { open.text = String(d.text ?? ""); open.streaming = false; }
        else if (d.text) items.push({ kind: "assistant", seq: e.seq, text: String(d.text) });
        break;
      }
      case "tool_start":
        if (PLAN_TOOLS.test(String(d.tool))) break; // the task list is its own card, not a step
        items.push({ kind: "tool", seq: e.seq, tool: String(d.tool), input: d.input, state: "running", at: e.ts }); break;
      case "tool_end": {
        if (PLAN_TOOLS.test(String(d.tool))) break;
        for (let i = items.length - 1; i >= 0; i--) {
          const it = items[i];
          if (it.kind === "tool" && it.tool === d.tool && it.state === "running") { it.state = d.ok ? "ok" : "failed"; it.error = d.error; it.ui = d.ui; it.changeId = d.changeId; it.endAt = e.ts; break; }
        }
        break;
      }
      case "approval_request": items.push({ kind: "approval", seq: e.seq, approvalId: String(d.approvalId), tool: String(d.tool), input: d.input, current: d.current }); break;
      case "approval_response": {
        const card = items.find((i) => i.kind === "approval" && i.approvalId === d.approvalId);
        if (card && card.kind === "approval") card.answer = { approved: !!d.approved, reason: d.reason };
        break;
      }
      case "error": items.push({ kind: "error", seq: e.seq, text: String(d.error ?? "Something went wrong.") }); break;
      case "plan": {
        // One card per request: the first list places it, every later update changes it where it is.
        const requestId = typeof d.requestId === "number" ? d.requestId : 0;
        const plan = { intro: typeof d.intro === "string" ? d.intro : undefined, items: Array.isArray(d.items) ? d.items : [], source: d.source };
        const card = items.find((i) => i.kind === "plan" && i.requestId === requestId);
        if (card && card.kind === "plan") { card.plan = plan; card.updatedAt = e.ts; }
        else items.push({ kind: "plan", seq: e.seq, requestId, plan, startedAt: e.ts, updatedAt: e.ts });
        break;
      }
      case "overlap": items.push({ kind: "overlap", seq: e.seq, what: String(d.what ?? ""), otherJobId: String(d.otherJobId ?? ""), otherTitle: String(d.otherTitle ?? "another chat"), otherChange: String(d.otherChange ?? "") }); break;
      case "side_question": items.push({ kind: "side", seq: e.seq, id: String(d.id), question: String(d.text ?? "") }); break;
      case "side_answer": {
        const q = items.find((i) => i.kind === "side" && i.id === d.id);
        if (q && q.kind === "side") { q.answer = d.text ? String(d.text) : undefined; q.error = d.error ? String(d.error) : undefined; q.steer = !!d.steer; }
        break;
      }
      case "clone_progress": {
        // Live progress of a clone: kept on its step (the newest clone step; a study that ends after it still lands there).
        for (let i = items.length - 1; i >= 0; i--) {
          const it = items[i];
          if (it.kind === "tool" && /clone_reference_page$/.test(it.tool)) { it.progress = { ...it.progress, ...d, study: d.study ?? it.progress?.study }; break; }
        }
        break;
      }
      case "status": {
        // A job that ended (stopped, failed, interrupted by a server restart) never sends tool_end for the step it was
        // in, so that step would spin forever. Once the job is over, nothing is running any more.
        if (ended) closeUntrackedSteps();
        ended = ["paused", "completed", "failed", "interrupted"].includes(String(d.status));
        if (ended) {
          for (const it of items) if (it.kind === "tool" && it.state === "running") { it.state = "failed"; it.error = "Stopped before it finished."; it.endAt = e.ts; }
        }
        break;
      }
      // "done" only drives the status pill; the final text already arrived as an assistant message.
    }
  }
  // Text written between two steps (OpenCode sends one finished text for the whole reply, at the end) stays marked
  // as being written, so every such paragraph blinked. Only the newest item can still be being written, and nothing
  // is once the job has stopped.
  items.forEach((it, i) => {
    if (it.kind === "assistant" && it.streaming && (ended || i < items.length - 1)) it.streaming = false;
  });
  // A remote sandbox can send more events after this server lost the run.
  // Reconcile them at the end of the stream and before a new run begins.
  function closeUntrackedSteps() {
    for (const it of items) if (it.kind === "tool" && it.state === "running") {
      it.state = "failed";
      it.error = "The chat stopped tracking this step. Its result is unknown.";
    }
  }
  if (ended) closeUntrackedSteps();
  return items;
}

/** The change ledger as the events tell it ("change" adds, "change_update" replaces), on top of what the job had. */
export function ledgerFrom(initial: ChangeRecord[], events: JobEvent[]): Map<string, ChangeRecord> {
  const m = new Map<string, ChangeRecord>(initial.map((c) => [c.id, c]));
  for (const e of events) if ((e.type === "change" || e.type === "change_update") && e.data.change) m.set(e.data.change.id, e.data.change);
  return m;
}

export function lastStatus(events: JobEvent[]): string {
  for (let i = events.length - 1; i >= 0; i--) if (events[i].type === "status") return String(events[i].data.status);
  return "queued";
}

export interface SectionSummary { id: string; category: string; name: string; summary: string }
export interface SectionCatalogue {
  ok: boolean;
  categories: Array<{ id: string; name: string; count: number }>;
  sections: SectionSummary[];
  page: null | { builder: "elementor" | "blocks" | "divi" | "html" | null; why: string; places: Array<{ value: string; label: string }>; unsupported?: string };
}

/** The Section Gallery's counter (GET /sections/usage). */
/** What the models were asked to do this month, and what it cost in tokens. */
export interface UsageBucket { key: string; label?: string; calls: number; input: number; cachedInput: number; output: number; reasoning: number; total: number; ms: number }
export interface ModelUsage {
  month: string; months: string[]; rows: number;
  site: string | null; sites: Array<{ id: string; name: string; url: string }>;
  totals: UsageBucket;
  byProvider: UsageBucket[];
  byModel: Array<UsageBucket & { provider: string }>;
  byDay: Array<{ day: string; total: number; input: number; output: number; calls: number }>;
  bySite: UsageBucket[];
  busiest: Array<{ job: string; site: string; model: string; total: number; steps: number; at: string }>;
}

export interface SectionUsage {
  site: string | null; brand: { color: string; on: string; radius?: number } | null;
  totals: { adds: number; websites: number; sectionsUsed: number; sections: number; since: string | null };
  sections: Array<{ id: string; name: string; category: string; count: number; siteCount: number; last: string | null; sites: Array<{ id: string; name: string; url: string; count: number; last: string }> }>;
  websites: Array<{ id: string; name: string; url: string; count: number; sections: number; last: string }>;
}

export interface DeployPass { id: number; user: string; state: "active" | "ended" | "revoked" | "password_changed"; until: "today" | "week"; created: string; expires: string; uses: number; lastUse: string | null }
export interface DeployState {
  check: { ok: boolean; items: { object: string; changes: string[] }[]; conflicts: unknown[]; errors: unknown[]; asks_for: string; hosting?: boolean };
  passesSupported: boolean;
  pass: DeployPass | null;
  history: DeployPass[];
}

export interface SkillRow { name: string; description: string; source: "built-in" | "added"; origin: string | null; files: number; on: boolean }
export interface BoxMcpStatus {
  available: boolean;
  image: { name: string | null; ready: boolean | null; error?: string };
  servers: { id: string; name: string; version: string | null; tools: number; transport: string; does: string }[];
  agents: string[];
}
