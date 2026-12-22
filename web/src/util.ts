import type { ChangeRecord, JobSummary, TimelineItem } from "./types";

// ---------------------------------------------------------------- tiny local preferences (this browser only)
const read = <T,>(k: string, fallback: T): T => { try { return JSON.parse(localStorage.getItem(k) ?? "") as T; } catch { return fallback; } };
const write = (k: string, v: unknown) => {
  try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full or blocked */ }
  // The sidebar and the chat both show names and pins: tell the rest of this tab (storage events only reach other tabs).
  window.dispatchEvent(new CustomEvent("lc:prefs", { detail: k }));
};

export const prefs = {
  pins: () => read<string[]>("lc_pins", []),
  togglePin(id: string) { const p = prefs.pins(); const n = p.includes(id) ? p.filter((x) => x !== id) : [...p, id]; write("lc_pins", n); return n; },
  titles: () => read<Record<string, string>>("lc_titles", {}),
  setTitle(id: string, t: string) { const all = prefs.titles(); if (t.trim()) all[id] = t.trim(); else delete all[id]; write("lc_titles", all); return all; },
  collapsed: () => read<Record<string, boolean>>("lc_collapsed", {}),
  setCollapsed(label: string, v: boolean) { const c = prefs.collapsed(); c[label] = v; write("lc_collapsed", c); return c; },
};

// chats started from the task board before 2026-12-15 were titled by the board's context line, not the request
const BOARD_CONTEXT = /^This request comes from the Livecrafts task board/i;
export function titleOf(j: JobSummary, titles: Record<string, string>) {
  if (titles[j.id]?.trim()) return titles[j.id];
  if (j.origin?.title) return j.origin.title;
  const greeting = /^(?:hi|hello|hey|yo|hiya|good (?:morning|afternoon|evening))[\s!.,?]*$/i;
  if (j.title && !BOARD_CONTEXT.test(j.title) && !greeting.test(j.title)) return j.title;
  if (greeting.test(j.prompt.trim())) return "Greetings";
  const fallback = "New chat";
  const prompt = j.prompt.split("Comments on elements of the page")[0]
    .replace(/\[(?:Attached|Page)[^\]]*\]/gi, " ")
    .split("\n").filter((line) => !BOARD_CONTEXT.test(line)).join(" ")
    .replace(/\s+/g, " ").trim();
  const request = prompt
    .replace(/^(?:hello|hey|hi|okay|ok)\b[,.!\s]*/i, "")
    .replace(/^(?:please\s+)?(?:(?:can|could|would) you\s+)?(?:please\s+)?/i, "")
    .split(/(?<=[.!?])\s/)[0].trim();
  if (!request || /^(?:test|testing|thanks|thank you)[.! ]*$/i.test(request)) return fallback;
  const title = request.length > 120 ? request.slice(0, 120).replace(/\s+\S*$/, "") + "…" : request;
  return title.charAt(0).toUpperCase() + title.slice(1);
}

// ---------------------------------------------------------------- history grouping: Pinned / Today / Yesterday / Previous 7 days / Older
export interface JobGroup { label: string; jobs: JobSummary[] }
export function groupJobs(jobs: JobSummary[], pinned: string[]): JobGroup[] {
  const groups: JobGroup[] = [{ label: "Pinned", jobs: [] }, { label: "Today", jobs: [] }, { label: "Yesterday", jobs: [] }, { label: "Previous 7 days", jobs: [] }, { label: "Older", jobs: [] }];
  const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0);
  for (const j of [...jobs].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
    if (pinned.includes(j.id)) { groups[0].jobs.push(j); continue; }
    const days = Math.floor((startOfToday.getTime() - new Date(j.updatedAt).getTime()) / 86_400_000) + 1;
    groups[days <= 0 ? 1 : days === 1 ? 2 : days <= 7 ? 3 : 4].jobs.push(j);
  }
  return groups.filter((g) => g.jobs.length);
}

// ---------------------------------------------------------------- chat blocks (consecutive tool steps collapse into one card)
export type ToolItem = Extract<TimelineItem, { kind: "tool" }>;
export type Block = { key: string } & (
  | { kind: "user"; item: Extract<TimelineItem, { kind: "user" }> }
  | { kind: "steps"; items: ToolItem[] }
  | { kind: "approval"; item: Extract<TimelineItem, { kind: "approval" }> }
  | { kind: "assistant"; item: Extract<TimelineItem, { kind: "assistant" }> }
  | { kind: "error"; item: Extract<TimelineItem, { kind: "error" }> }
  | { kind: "plan"; item: Extract<TimelineItem, { kind: "plan" }> }
  | { kind: "side"; item: Extract<TimelineItem, { kind: "side" }> }
  | { kind: "overlap"; item: Extract<TimelineItem, { kind: "overlap" }> }
);

export function toBlocks(items: TimelineItem[]): Block[] {
  const out: Block[] = [];
  for (const it of items) {
    if (it.kind === "tool") {
      const last = out[out.length - 1];
      if (last?.kind === "steps") last.items.push(it); else out.push({ key: "b" + out.length, kind: "steps", items: [it] });
    } else out.push({ key: "b" + out.length, kind: it.kind, item: it } as Block);
  }
  return out;
}

// ---------------------------------------------------------------- the "Changes" side panel: one entry per requested write
/** Tools that change the site (drafts, except theme files) - each one needs approval. */
export const WRITE_TOOLS = [
  "make_change", "create_page", "create_blog_post", "generate_image", "revert_change", "place_component", "upload_media_from_chat", "optimize_image", "upload_media_from_url", "edit_file", "create_file", "restore_file", "restore_release",
  "wp_admin_save",
];

export type ChangeState = "pending" | "denied" | "applied" | "failed" | "reverted";
export interface Change {
  key: string; tool: string; icon: "text" | "link" | "image" | "undo" | "code" | "page" | "menu"; title: string; target: string;
  from?: string; to?: string; state: ChangeState; detail?: string; record?: ChangeRecord;
}

const short = (s: unknown, n = 60) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };

function changeFor(it: Extract<TimelineItem, { kind: "approval" }>): Change {
  const i = it.input ?? {};
  const base = { key: it.approvalId, tool: it.tool, state: "pending" as const };
  const reason = (d: string) => String(i.reason || d);
  switch (it.tool) {
    case "set_content":
      return { ...base, icon: /image|photo|picture/i.test(String(i.reason ?? "")) ? "image" : /link|url/i.test(String(i.target ?? "") + String(i.reason ?? "")) ? "link" : "text", title: reason("Change content"), target: String(i.target ?? ""), from: it.current == null || it.current === "" ? "(empty)" : String(it.current), to: String(i.value ?? "") };
    case "upload_media_from_chat": return { ...base, icon: "image", title: "Upload image to the Media Library", target: String(i.fileId ?? ""), to: String(i.title ?? "") };
    case "optimize_image": return { ...base, icon: "image", title: reason(`Make a smaller ${String(i.format ?? "webp").toUpperCase()} copy of an image`), target: i.mediaId ? `Media #${i.mediaId}, up to ${i.maxWidth ?? 1920} px wide` : short(i.url, 80) };
    case "upload_media_from_url": return { ...base, icon: "image", title: reason("Import an image to the Media Library"), target: short(i.url, 80) };
    case "undo_last_change": return { ...base, icon: "undo", title: "Undo the last change", target: `page #${i.postId}` };
    case "edit_file": return { ...base, icon: "code", title: reason("Edit a file"), target: String(i.path ?? ""), from: short(i.find), to: short(i.replace) };
    case "create_file": return { ...base, icon: "code", title: reason("Create a file"), target: String(i.path ?? "") };
    case "create_blog_post": return { ...base, icon: "page", title: reason(`Create the blog post “${i.title}”`), target: ["post · draft", ...(i.categories ?? [])].join(" · ") };
    case "generate_image": return { ...base, icon: "image", title: reason("Generate an image with AI"), target: short(i.alt, 80), to: short(i.prompt, 120) };
    case "create_page": case "create_post": return { ...base, icon: "page", title: reason(`Create “${i.title}”`), target: `${it.tool === "create_page" ? "page" : "post"} · ${i.status ?? "publish"}` };
    case "edit_post_content": return { ...base, icon: "page", title: reason("Edit page content"), target: `${i.type === "posts" ? "post" : "page"} #${i.id}`, from: short(i.find), to: short(i.replace) };
    case "set_post_status": return { ...base, icon: "page", title: reason(`Set status to ${i.status}`), target: `${i.type === "posts" ? "post" : "page"} #${i.id}` };
    case "create_menu": return { ...base, icon: "menu", title: reason(`Create menu “${i.name}”`), target: `location: ${i.location}`, to: (i.items ?? []).map((x: any) => x.title).join(" · ") };
    case "add_menu_item": return { ...base, icon: "menu", title: reason(`Add “${i.title}” to the menu`), target: `menu #${i.menuId}` };
    case "place_component": return { ...base, icon: "page", title: reason(i.source === "template" ? `Add the ${i.id} template` : `Add the ${i.id} section`), target: `${i.source}: ${i.id}` };
    case "revert_change": return { ...base, icon: "undo", title: `Revert: ${(it.current as any)?.title ?? i.changeId}`, target: String(i.changeId ?? "") };
    case "wp_admin_save": return { ...base, icon: "page", title: short(i.summary, 120) || "Save in wp-admin", target: `wp-admin · ${i.kind ?? "save"}` };
    default: return { ...base, icon: "undo", title: reason("Restore a file from its backup"), target: String((it.current as any)?.path ?? i.backupId ?? "") };
  }
}

export function changesFrom(items: TimelineItem[], ledger: Map<string, ChangeRecord>): Change[] {
  const changes: Change[] = [];
  const awaiting: Change[] = []; // approved writes whose result has not arrived yet
  for (const it of items) {
    if (it.kind === "approval" && WRITE_TOOLS.includes(it.tool)) {
      const c = changeFor(it);
      if (it.answer) { c.state = it.answer.approved ? "applied" : "denied"; if (it.answer.approved) awaiting.push(c); }
      changes.push(c);
    }
    if (it.kind === "tool" && WRITE_TOOLS.includes(it.tool) && it.state !== "running") {
      const c = awaiting.find((x) => x.tool === it.tool);
      if (c) {
        awaiting.splice(awaiting.indexOf(c), 1);
        if (it.state === "failed") { c.state = "failed"; c.detail = it.error; }
        const rec = it.changeId ? ledger.get(it.changeId) : undefined;
        if (rec) { c.record = rec; if (rec.revertedAt) c.state = "reverted"; }
      }
    }
  }
  return changes;
}

/** Bumps every time a write finished successfully - the preview reloads on it. */
export const writeCount = (items: TimelineItem[]) => items.filter((i) => i.kind === "tool" && i.state === "ok" && WRITE_TOOLS.includes(i.tool)).length;

export function ago(iso: string) {
  const s = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return "now";
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}

// ---------------------------------------------------------------- Changes panel: ONE card per request
export type RequestState = "pending" | "working" | "applied" | "partial" | "reverted" | "denied" | "failed";
export interface RequestGroup {
  requestId: number; text: string; at?: string;
  changes: ChangeRecord[];                 // applied writes of this request (from the ledger)
  pending: number; denied: number;         // approval cards waiting / refused in this request
  failures: { title: string; error?: string }[];
  state: RequestState;
}

/** Walk the chat: every person message starts a request; collect what that request changed. */
export function groupRequests(items: TimelineItem[], ledger: Map<string, ChangeRecord>, working: boolean): RequestGroup[] {
  const groups: RequestGroup[] = [];
  const all = [...ledger.values()];
  let cur: RequestGroup | null = null;
  let n = 0;
  for (const it of items) {
    if (it.kind === "user") {
      n += 1;
      const id = it.requestId ?? n;
      cur = { requestId: id, text: it.text, changes: all.filter((c) => (c.requestId ?? 1) === id), pending: 0, denied: 0, failures: [], state: "applied" };
      groups.push(cur);
      continue;
    }
    if (!cur) continue;
    if (it.kind === "approval" && WRITE_TOOLS.concat("propose_plan").includes(it.tool)) {
      if (!it.answer) cur.pending++;
      else if (!it.answer.approved) cur.denied++;
    }
    if (it.kind === "tool" && WRITE_TOOLS.includes(it.tool) && it.state === "failed") cur.failures.push({ title: it.tool.replace(/_/g, " "), error: it.error });
  }
  const last = groups[groups.length - 1];
  for (const g of groups) {
    g.at = g.changes[0]?.at;
    const active = g.changes.filter((c) => !c.revertedAt).length;
    g.state = g.pending ? "pending"
      : working && g === last ? "working"
      : g.changes.length && active === 0 ? "reverted"
      : g.changes.length && active < g.changes.length ? "partial"
      : g.changes.length ? "applied"
      : g.denied ? "denied" : g.failures.length ? "failed" : "applied";
  }
  return groups.filter((g) => g.changes.length || g.pending || g.denied || g.failures.length || (working && g === last));
}

/** Short name for a change chip: the file name, page or field it touched. */
export function chipLabel(c: ChangeRecord): string {
  const k = c.key ?? "";
  if (k.startsWith("file:")) { const f = k.slice(5).split(":")[0]; return f.split("/").pop() || f; }
  if (c.diff?.label) return c.diff.label.length > 34 ? c.diff.label.slice(0, 33) + "…" : c.diff.label;
  return c.title.length > 34 ? c.title.slice(0, 33) + "…" : c.title;
}
