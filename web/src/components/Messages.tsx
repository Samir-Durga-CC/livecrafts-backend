import { useContext, useEffect, useRef, useState } from "react";
import { PreviewSite } from "../workspace/guest";
import { fileUrl } from "../api";
import { Icon } from "../icons";
import { AskForm, type AskQuestion } from "./AskForm";
import { LayoutPicker } from "./LayoutPicker";
import type { JobStatus, SubagentRun, TimelineItem } from "../types";
import { toBlocks, type ToolItem } from "../util";
import { Markdown } from "./Markdown";
import { TaskCard, type PlanHalt } from "./TaskCard";
import { ErrorNote } from "./ErrorNote";
import { StepTrail, setStepWords } from "./StepTrail";
import { CloneCard } from "./CloneCard";
import { ThreadsCard, type HandedThread } from "./ThreadsCard";

/** What a running tool is doing, in words ("Taking a screenshot"), for the task list's footer. */
export function doingLabel(tool: string): string {
  const t = cleanToolName(tool).replace(/^livecraft_/, "");
  return DOING[t] ?? t.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

const DOING: Record<string, string> = {
  get_page_map: "Reading the page", read_target: "Checking a stored value", find_text: "Searching the text",
  set_content: "Updating content", verify_page: "Verifying the live page", upload_media_from_chat: "Uploading the image",
  undo_last_change: "Undoing the last change", list_pages: "Listing pages",
  inspect_element: "Inspecting the element in a browser", screenshot_page: "Taking a screenshot", list_files: "Listing files",
  read_file: "Reading a file", edit_file: "Editing the file", restore_file: "Restoring the file",
  hostinger_read: "Checking the hosting account", hostinger_search: "Looking up hosting actions",
  find_posts: "Looking up pages", read_post: "Reading the page content", create_page: "Creating the page", create_post: "Creating the post",
  edit_post_content: "Editing the page content", set_post_status: "Changing the page status", get_menus: "Reading the menus",
  create_menu: "Creating the menu", add_menu_item: "Adding the menu link", upload_media_from_url: "Importing the image", optimize_image: "Making the image smaller",
  clone_reference_page: "Cloning the reference page", study_reference: "Studying the reference design",
  view_image: "Looking at the image", create_file: "Creating a file", load_skill: "Reading WordPress guidelines",
  list_changes: "Checking the changes", revert_change: "Reverting a change", propose_plan: "Preparing the plan",
  create_blog_post: "Creating the blog post", generate_image: "Generating the image", find_media: "Searching the Media Library", list_terms: "Reading categories and tags",
  browser_open: "Opening browser", browser_click: "Clicking in browser", browser_fill: "Typing in browser",
  browser_scroll: "Scrolling browser", browser_viewport: "Resizing browser", browser_eval: "Running page script", browser_snapshot: "Reading page", browser_screenshot: "Taking screenshot", browser_close: "Closing browser",
  upload_screenshot: "Uploading screenshot", create_mockup: "Rendering studio mockup",
  run_command: "Running CLI command", wp_cli: "Running WP-CLI", wp_rest_read: "Reading WP REST", wp_rest_write: "Writing WP REST",
  wp_option_get: "Reading WP option", wp_option_set: "Updating WP option",
  hostinger_execute: "Running Hostinger action", deploy_site: "Deploying", spawn_subagent: "Running subagent", parallel_subagents: "Running parallel subagents",
  fetch_url: "Scraping reference URL", screenshot_url: "Capturing reference URL", web_search: "Searching the web",
  read_figma: "Reading Figma design", read_document: "Reading project document",
  pagespeed_report: "Running PageSpeed test", pagespeed_compare: "Comparing PageSpeed runs",
  show_in_workspace: "Changing your screen",
  install_plugin: "Installing plugin", activate_plugin: "Activating plugin", deactivate_plugin: "Deactivating plugin", update_plugin: "Updating plugin", rollback_plugin: "Rolling back plugin",
  wp_admin_open: "Opening wp-admin", wp_admin_act: "Working in wp-admin", wp_admin_save: "Saving in wp-admin", section_markup: "Preparing a section",
  // the central agent (DORA over every website)
  list_websites: "Looking at your websites", website_status: "Checking the website", list_threads: "Looking at the threads", thread_status: "Checking the thread",
  automation_status: "Checking Automation", tickets: "Reading the tickets", start_site_threads: "Handing the work to the websites", message_thread: "Sending to the thread",
};
/** What a finished tool call did, in words ("Updated plugin"). */
export function doneLabel(tool: string): string {
  const t = cleanToolName(tool).replace(/^livecraft_/, "");
  return DONE[t] ?? doingLabel(t);
}

const DONE: Record<string, string> = {
  get_page_map: "Read the page", read_target: "Checked a stored value", find_text: "Searched the text",
  set_content: "Updated content", verify_page: "Verified the live page", upload_media_from_chat: "Uploaded the image",
  undo_last_change: "Undid the last change", list_pages: "Listed the pages",
  inspect_element: "Inspected the element", screenshot_page: "Took a screenshot", list_files: "Listed files",
  read_file: "Read a file", edit_file: "Edited the file", restore_file: "Restored the file",
  hostinger_read: "Checked the hosting account", hostinger_search: "Looked up hosting actions",
  find_posts: "Looked up pages", read_post: "Read the page content", create_page: "Created the page", create_post: "Created the post",
  edit_post_content: "Edited the page content", set_post_status: "Changed the page status", get_menus: "Read the menus",
  create_menu: "Created the menu", add_menu_item: "Added the menu link", upload_media_from_url: "Imported the image", optimize_image: "Made the image smaller",
  clone_reference_page: "Cloned the reference page", study_reference: "Studied the reference design",
  view_image: "Looked at the image", create_file: "Created a file", load_skill: "Read WordPress guidelines",
  list_changes: "Checked the changes", revert_change: "Reverted a change", propose_plan: "Plan approved",
  create_blog_post: "Created the blog post", generate_image: "Generated the image", find_media: "Searched the Media Library", list_terms: "Read categories and tags",
  browser_open: "Opened browser", browser_click: "Clicked element", browser_fill: "Filled field",
  browser_scroll: "Scrolled page", browser_viewport: "Switched viewport", browser_eval: "Ran page script", browser_snapshot: "Read page", browser_screenshot: "Took screenshot", browser_close: "Closed browser",
  upload_screenshot: "Uploaded screenshot", create_mockup: "Created studio mockup",
  run_command: "Ran CLI command", wp_cli: "Ran WP-CLI", wp_rest_read: "Read WP REST", wp_rest_write: "Wrote WP REST",
  wp_option_get: "Read WP option", wp_option_set: "Updated WP option",
  hostinger_execute: "Executed Hostinger action", deploy_site: "Deploy", spawn_subagent: "Subagent finished", parallel_subagents: "Parallel subagents finished",
  fetch_url: "Scraped reference URL", screenshot_url: "Captured reference URL", web_search: "Searched the web",
  read_figma: "Read Figma design", read_document: "Read document",
  pagespeed_report: "PageSpeed report ready", pagespeed_compare: "Compared PageSpeed runs",
  show_in_workspace: "Changed your screen",
  install_plugin: "Installed plugin", activate_plugin: "Activated plugin", deactivate_plugin: "Deactivated plugin", update_plugin: "Updated plugin", rollback_plugin: "Rolled back plugin",
  wp_admin_open: "Opened wp-admin", wp_admin_act: "Worked in wp-admin", wp_admin_save: "Saved in wp-admin", section_markup: "Prepared a section",
  list_websites: "Looked at your websites", website_status: "Checked the website", list_threads: "Looked at the threads", thread_status: "Checked the thread",
  automation_status: "Checked Automation", tickets: "Read the tickets", start_site_threads: "Handed the work to the websites", message_thread: "Sent to the thread",
};

/** What a save in the assistant's browser did, by the kind it was approved as. */
const SAVE_KIND: Record<string, { ask: string; done: string }> = {
  draft: { ask: "Save a draft in wp-admin", done: "Draft saved" },
  publish: { ask: "Publish in wp-admin", done: "Published" },
  update: { ask: "Update live content in wp-admin", done: "Updated" },
  settings: { ask: "Save settings in wp-admin", done: "Settings saved" },
  delete: { ask: "Delete in wp-admin", done: "Deleted" },
  other: { ask: "Save in wp-admin", done: "Saved" },
};
const cleanToolName = (n: string) => n.replace(/^mcp__livecrafts?__/, "");
setStepWords({ doing: (t) => doingLabel(t), done: (t) => doneLabel(t) });

export function Thumb({ id, size = 56 }: { id: string; size?: number }) {
  const [src, setSrc] = useState("");
  useEffect(() => { fileUrl(id).then(setSrc).catch(() => setSrc("")); }, [id]);
  return src ? <img className="thumb" style={{ width: size, height: size }} src={src} alt="attachment" /> : <div className="thumb ph" style={{ width: size, height: size }} />;
}

/** A screenshot the agent took to check its work: a small chip; the picture only loads when the person asks for it. */
export function Shot({ id, caption, startOpen = false }: { id: string; caption: string; startOpen?: boolean }) {
  const [open, setOpen] = useState(startOpen);
  const [src, setSrc] = useState("");
  useEffect(() => { if (open && !src) fileUrl(id).then(setSrc).catch(() => setSrc("")); }, [id, open, src]);
  const toggle = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    toggle.current?.focus({ preventScroll: true });
  };
  return <div className="shot-view" onKeyDown={(e) => {
    if (open && e.key === "Escape") { e.stopPropagation(); close(); }
  }}>
    <button ref={toggle} type="button" className="shot-chip" aria-expanded={open} onClick={() => setOpen(!open)} title={caption}>
      {open ? <><Icon.Close size={13} /> Hide screenshot</> : <><Icon.Eye size={13} /> View screenshot</>}
    </button>
    {open && (
      <figure className="shot">
        {src ? <a href={src} target="_blank" rel="noreferrer"><img src={src} alt={caption} /></a> : <div className="shot-ph" />}
        <figcaption><Icon.Eye size={13} /> {caption}
          <button type="button" className="ghost-icon xs" aria-label="Close screenshot" onClick={close}><Icon.Close size={14} /></button>
        </figcaption>
      </figure>
    )}
  </div>;
}

const DEVICE_NAME: Record<string, string> = { desktop: "Desktop", tablet: "Tablet", mobile: "Mobile" };
function shotCaption(ui: Record<string, any>, tool?: string) {
  if (tool?.startsWith("wp_admin_")) return `What the assistant saw in its browser${ui.title ? ` · ${ui.title}` : ""}`;
  const device = DEVICE_NAME[ui.device] ?? ui.device ?? "Desktop";
  // What place_component looked at before it said the section was done.
  if (tool === "place_component") return `What the assistant saw after placing the ${ui.target ?? "section"} · ${device}`;
  const where = ui.target && ui.target !== "page" ? ui.target : "the page";
  return `Live screenshot of ${where} · ${device}`;
}

/** A new blog post: what was made, that it is a draft, and the three next steps (look, edit, publish). */
function BlogCard({ item, onOpen, onDeploy }: { item: ToolItem; onOpen?: (url: string) => void; onDeploy?: () => void }) {
  const ui = item.ui ?? {};
  const title = String(item.input?.title ?? "New blog post");
  const cats = (ui.categories as string[] | undefined) ?? [];
  const tags = (ui.tags as string[] | undefined) ?? [];
  return (
    <div className="blog-card">
      {ui.image ? <img className="bc-img" src={String(ui.image)} alt="" /> : <div className="bc-img bc-noimg"><Icon.Page size={22} /></div>}
      <div className="bc-body">
        <span className="bc-status">Draft · not live yet</span>
        <b className="bc-title">{title}</b>
        <span className="bc-meta">{ui.words ? `${ui.words} words` : ""}{cats.length ? ` · ${cats.join(", ")}` : ""}{tags.length ? ` · ${tags.slice(0, 4).join(", ")}${tags.length > 4 ? "…" : ""}` : ""}</span>
        <div className="bc-actions">
          {onOpen ? <button type="button" className="btn sm" onClick={() => onOpen(String(ui.preview))}><Icon.Eye size={13} /> Preview</button>
            : <a className="btn sm" href={String(ui.preview)} target="_blank" rel="noreferrer"><Icon.Eye size={13} /> Preview</a>}
          {ui.edit && <a className="btn sm" href={String(ui.edit)} target="_blank" rel="noreferrer"><Icon.Edit size={13} /> Edit in WordPress</a>}
          {onDeploy && <button type="button" className="btn sm primary" onClick={onDeploy}><Icon.Check size={13} /> Deploy…</button>}
        </div>
        <span className="bc-note">Visitors see it after you deploy. Ask here for changes ("shorter intro", "add a FAQ").</span>
      </div>
    </div>
  );
}

/** One quiet line that summarises what the assistant did ("Read the page · Updated content"), expandable for details. */
/** Helpers working side by side: one card, a row each, live. */
function HelpersCard({ runs }: { runs: SubagentRun[] }) {
  const running = runs.filter((r) => r.status === "running").length;
  const parallel = runs.length > 1;
  return (
    <div className={`helpers ${running ? "live" : ""}`} role="group" aria-label={parallel ? "Helpers working in parallel" : "Helper"}>
      <div className="helpers-head">
        <span className="helpers-tag">{parallel ? "Parallel" : "Helper"}</span>
        <b>{parallel ? `${runs.length} helpers` : runs[0].role}</b>
        <span className="helpers-sub">{running ? `${running} working` : "all finished"}</span>
      </div>
      <ul>
        {runs.map((r) => {
          const last = r.logs?.[r.logs.length - 1];
          return (
            <li key={r.subagentId} className={`helper ${r.status}`}>
              <span className="helper-ico">{r.status === "running" ? <span className="spin" /> : r.status === "failed" ? <Icon.Close size={12} /> : <Icon.Check size={12} />}</span>
              <span className="helper-role">{r.role}</span>
              <span className="helper-now">{r.status === "running" ? (last?.message || r.prompt || "Starting…") : r.status === "failed" ? (r.error || "Stopped") : (r.summary || "Done")}</span>
              {r.ms ? <span className="helper-ms num">{Math.max(1, Math.round(r.ms / 1000))}s</span> : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Activity({ items, onOpen, onDeploy, onBrowser, subagents }: { items: ToolItem[]; onOpen?: (url: string) => void; onDeploy?: () => void; onBrowser?: () => void; subagents?: SubagentRun[] }) {
  // Helpers started by a step of this group (they start after the step does, before the next group's first step).
  const helperSteps = items.filter((i) => i.tool === "spawn_subagent" || i.tool === "parallel_subagents" || i.tool.endsWith("_task") || i.tool === "task");
  const firstSeq = items[0]?.seq ?? 0, lastSeq = items[items.length - 1]?.seq ?? 0;
  const helpers = helperSteps.length ? (subagents ?? []).filter((r) => (r.startSeq ?? 0) >= firstSeq && (r.startSeq ?? 0) <= lastSeq + 500) : [];
  const running = items.find((i) => i.state === "running");
  const web = useContext(PreviewSite)?.kind === "web";
  // Any tool that looked at the page, not just screenshot_page: whatever the assistant saw, the person sees too.
  // (Browser steps show theirs in the step list.)
  const shots = items.filter((i) => i.ui?.screenshotId && !i.ui?.browserStep);
  const files = items.filter((i) => (i.tool === "edit_file" || i.tool === "restore_file" || i.tool === "create_file") && i.state === "ok" && i.ui?.path);
  const pages = items.filter((i) => (i.tool === "create_page" || i.tool === "create_post" || i.tool === "edit_post_content" || i.tool === "set_post_status") && i.state === "ok" && i.ui?.link);
  const posts = items.filter((i) => i.tool === "create_blog_post" && i.state === "ok" && i.ui?.preview);
  const images = items.filter((i) => i.tool === "generate_image" && i.state === "ok" && i.ui?.url);
  // Saves in the assistant's own browser, and whether it is in there right now (the person can watch it).
  const saves = items.filter((i) => i.tool === "wp_admin_save" && i.state === "ok");
  const inBrowser = items.some((i) => i.tool.startsWith("wp_admin_") && i.state === "running");
  const clones = items.filter((i) => /clone_reference_page$/.test(i.tool) && (i.progress || i.state === "running"));
  const handed = items.filter((i) => i.tool === "start_site_threads" && i.state === "ok" && Array.isArray(i.ui?.threads));
  return (
    <>{helpers.length > 0 && <HelpersCard runs={helpers} />}
    <div className={`activity ${running ? "live" : ""}`}>
      <StepTrail items={items} onBrowser={onBrowser} />
      {clones.map((c) => <CloneCard key={c.seq} item={c} />)}
      {handed.map((h) => <ThreadsCard key={h.seq} threads={h.ui!.threads as HandedThread[]} approvalMode={h.ui!.approvalMode as string | undefined} />)}
      {files.map((f) => (
        <div key={f.seq} className="file-done">
          <Icon.Code size={14} /> <code>{f.ui!.path}</code>
          {f.ui!.draft && <span className="fd-badge ok">{f.tool === "create_file" ? "New draft file" : "Draft"}</span>}
          {!f.ui!.draft && f.tool === "edit_file" && <span className={`fd-badge ${f.ui!.verifiedLive ? "ok" : "warn"}`}>{f.ui!.verifiedLive ? "Live on the site" : "Saved, not yet visible (cache)"}</span>}
          {f.tool === "restore_file" && <span className="fd-badge ok">Original restored</span>}
          {!f.ui!.draft && f.tool === "create_file" && <span className="fd-badge ok">New file</span>}
          {f.ui!.backupId && <span className="fd-backup" title="Ask “restore the file” to undo this edit">backup {String(f.ui!.backupId)}</span>}
        </div>
      ))}
      {pages.map((p) => (
        <div key={p.seq} className="file-done">
          <Icon.Page size={14} /> <a href={p.ui!.link} target="_blank" rel="noreferrer">{String(p.ui!.link).replace(/^https?:\/\/[^/]+/, "") || "/"}</a>
          <span className="fd-badge ok">{p.tool === "create_page" ? "Page created" : p.tool === "create_post" || p.tool === "create_blog_post" ? "Post created" : "Updated"}{p.ui!.status && p.ui!.status !== "publish" ? ` · ${p.ui!.status}` : ""}</span>
          {onOpen && <button className="fd-link" onClick={() => onOpen(p.ui!.link)}>Show in preview</button>}
        </div>
      ))}
      {inBrowser && onBrowser && (
        <button type="button" className="fd-link act-watch" onClick={onBrowser}><Icon.Window size={13} /> Watch it work in the browser</button>
      )}
      {saves.map((v) => {
        const link = typeof v.ui?.link === "string" ? v.ui.link : "";
        return (
          <div key={v.seq} className="file-done">
            <Icon.Window size={14} />
            {link ? <a href={link} target="_blank" rel="noreferrer">{link.replace(/^https?:\/\/[^/]+/, "") || "/"}</a> : <span>{String(v.ui?.title || "wp-admin")}</span>}
            <span className="fd-badge ok">{SAVE_KIND[String(v.input?.kind)]?.done ?? "Saved"}</span>
            {onOpen && link && <button className="fd-link" onClick={() => onOpen(link)}>Show in preview</button>}
          </div>
        );
      })}
      {posts.map((p) => <BlogCard key={p.seq} item={p} onOpen={onOpen} onDeploy={onDeploy} />)}
      {items.filter((i) => i.tool === "deploy_site" && i.ui && !i.input?.check).map((d) => (
        <div key={d.seq} className="file-done msg-deploy">
          <Icon.Upload size={14} />
          {d.ui?.deployed ? <><span>Deployed - the changes are live</span><span className="fd-badge ok">Live</span></>
            : <><span>{web ? "Ready to go live. Visitors see it after you press Deploy." : "Ready to go live. Deploying needs your password."}</span>
              {onDeploy && <button type="button" className="btn sm primary" onClick={onDeploy}>Deploy…</button>}</>}
        </div>
      ))}
      {images.map((m) => (
        <div key={m.seq} className="file-done">
          {m.ui!.draft ? <><Icon.Image size={14} /> <code>{String(m.ui!.path)}</code><span className="fd-badge ok">New draft picture</span></>
            : <><img className="fd-thumb" src={String(m.ui!.url)} alt="" width={56} height={38} />
              <span className="fd-badge ok">Image added to the Media Library</span></>}
        </div>
      ))}
      {shots.map((s) => <Shot key={s.seq} id={String(s.ui!.screenshotId)} caption={shotCaption(s.ui!, s.tool)} />)}
    </div></>
  );
}

/** Long code in an approval card: first lines visible, the rest on demand. */
function Collapsible({ code }: { code: string }) {
  const [open, setOpen] = useState(false);
  const lines = code.split("\n");
  const long = lines.length > 10;
  return (
    <div className="ap-codewrap">
      <pre className="ap-code">{open || !long ? code : lines.slice(0, 10).join("\n")}</pre>
      {long && <button className="fd-link" onClick={() => setOpen(!open)}>{open ? "Show less" : `Show all ${lines.length} lines`}</button>}
    </div>
  );
}

export function Approval({ item, onAnswer, busy, onBrowser }: { item: Extract<TimelineItem, { kind: "approval" }>; onAnswer: (approved: boolean, reason?: string) => void; busy: boolean; onBrowser?: () => void }) {
  const [note, setNote] = useState("");
  const [denying, setDenying] = useState(false);
  const web = useContext(PreviewSite)?.kind === "web";
  const i = item.input ?? {};
  const a = item.answer;
  const TITLES: Record<string, string> = {
    mcp_hunyuan3d_generate_mesh: "Upload image to Tencent Hunyuan3D-2",
    set_content: "Change content", upload_media_from_chat: web ? "Add a picture to the website" : "Upload image to the Media Library", undo_last_change: "Undo the last change",
    edit_file: "Edit a file", restore_file: "Restore a file from its backup", create_file: "Create a new file",
    create_page: "Create a new page", create_post: "Create a new blog post", edit_post_content: "Change page content",
    set_post_status: "Change page status", create_menu: "Create a navigation menu", add_menu_item: "Add a menu link",
    upload_media_from_url: web ? "Add a picture to the website" : "Import an image to the Media Library", restore_release: "Bring back the files from before a deploy", optimize_image: "Make an image smaller", revert_change: "Revert a change",
    propose_plan: "Plan for this request", create_blog_post: "Create a new blog post (draft)", generate_image: "Generate an image with AI",
    jira_create_issue: "Create a Jira ticket (as you)", jira_comment: "Comment on a Jira ticket (as you)", jira_move_issue: "Move a Jira ticket (as you)",
    start_site_threads: "Start threads on these websites", message_thread: "Send this to a thread",
  };
  const title = item.tool === "wp_admin_save" ? SAVE_KIND[String(i.kind)]?.ask ?? "Save in wp-admin" : TITLES[item.tool] ?? item.tool;
  const shot = item.tool === "wp_admin_save" ? (item.current as { screenshotId?: string } | null | undefined)?.screenshotId : undefined;
  const backup = item.current as { path?: string; editedAt?: string } | null | undefined;
  const empty = item.current === undefined || item.current === null || item.current === "";

  return (
    <div className={`approval ${a ? (a.approved ? "is-approved" : "is-denied") : "is-pending"}`}>
      <div className="ap-head">
        <span className="ap-ico">{a ? (a.approved ? <Icon.Check size={15} /> : <Icon.Close size={15} />) : <Icon.Shield size={15} />}</span>
        <div className="ap-titles">
          <div className="ap-title">{title}</div>
          {item.tool === "mcp_hunyuan3d_generate_mesh" && <div className="ap-sub">Send {String(i.fileId)} to Tencent’s public Hugging Face Space to generate an untextured GLB. Shared ZeroGPU quota applies.</div>}
          {i.reason && <div className="ap-sub">{i.reason}</div>}
        </div>
        <span className="ap-status">{a ? (a.approved ? "Approved" : "Denied") : "Needs approval"}</span>
      </div>

      {item.tool === "set_content" && (
        <div className="ap-body">
          <div className="ap-row"><span className="ap-label">Field</span><code className="ap-target">{i.target}</code></div>
          <div className="ap-row before"><span className="ap-label">Before</span><span className="ap-val">{empty ? <em>empty</em> : String(item.current)}</span></div>
          <div className="ap-row after"><span className="ap-label">After</span><span className="ap-val">{String(i.value ?? "")}</span></div>
        </div>
      )}
      {item.tool === "jira_create_issue" && (
        <div className="ap-body">
          <div className="ap-row"><span className="ap-label">Summary</span><span className="ap-val">{String(i.summary ?? "")}</span></div>
          <div className="ap-row"><span className="ap-label">Type</span><span className="ap-val">{String(i.issueType || "Task")}{i.priority ? ` · ${i.priority}` : ""}{Array.isArray(i.labels) && i.labels.length ? ` · ${i.labels.join(", ")}` : ""}</span></div>
          {i.description && <Collapsible code={String(i.description)} />}
        </div>
      )}
      {item.tool === "jira_comment" && (
        <div className="ap-body">
          <div className="ap-row"><span className="ap-label">Ticket</span><code className="ap-target">{String(i.issue ?? "")}</code></div>
          <Collapsible code={String(i.text ?? "")} />
        </div>
      )}
      {item.tool === "jira_move_issue" && (
        <div className="ap-body"><div className="ap-row"><span className="ap-label">Ticket</span><code className="ap-target">{String(i.issue ?? "")}</code></div><div className="ap-row after"><span className="ap-label">To</span><span className="ap-val">{String(i.to ?? "")}</span></div></div>
      )}
      {item.tool === "upload_media_from_chat" && (
        <div className="ap-body ap-upload"><Thumb id={String(i.fileId)} size={84} /><div><div className="ap-val">{i.title || "Image"}</div><code className="ap-target">{i.fileId}</code></div></div>
      )}
      {item.tool === "undo_last_change" && <div className="ap-body"><div className="ap-val">Restore the previous value on page #{i.postId}.</div></div>}
      {item.tool === "edit_file" && (
        <div className="ap-body">
          <div className="ap-row"><span className="ap-label">File</span><code className="ap-target">{i.path}</code></div>
          <div className="ap-row before"><span className="ap-label">Before</span><Collapsible code={String(i.find ?? "")} /></div>
          <div className="ap-row after"><span className="ap-label">After</span><Collapsible code={String(i.replace ?? "")} /></div>
          <div className="ap-row"><span className="ap-label">Safety</span><span className="ap-target">{web ? "Saved as a draft. Visitors see it only after you deploy." : "A backup is kept. If the page breaks after saving, the original file is put back automatically."}</span></div>
        </div>
      )}
      {item.tool === "start_site_threads" && (
        <div className="ap-body ap-plan">
          {i.reason && <div className="ap-plan-sum">{i.reason}</div>}
          <ol className="ap-threads">{(i.threads ?? []).map((t: { website: string; instruction: string }, n: number) => <li key={n}><b>{t.website}</b><span>{t.instruction}</span></li>)}</ol>
          <div className="ap-plan-note">Each website gets a thread of its own and asks for its own changes there. Websites that do not answer are skipped.</div>
        </div>
      )}
      {item.tool === "message_thread" && <div className="ap-body"><div className="ap-val">{i.message}</div></div>}
      {item.tool === "propose_plan" && (
        <div className="ap-body ap-plan">
          <div className="ap-plan-sum">{i.summary}</div>
          <ol>{(i.steps ?? []).map((st: string, n: number) => <li key={n}>{st}</li>)}</ol>
          <div className="ap-plan-note">One approval runs all steps. Every change is checked afterwards and the whole request can be reverted.</div>
        </div>
      )}
      {(item.tool === "create_page" || item.tool === "create_post") && (
        <div className="ap-body">
          <div className="ap-row"><span className="ap-label">Title</span><span className="ap-val">{i.title}</span></div>
          <div className="ap-row"><span className="ap-label">Status</span><span className="ap-val">{i.status === "draft" ? "Draft (only you can see it)" : "Published (visible to everyone)"}{i.slug ? ` · /${i.slug}/` : ""}</span></div>
          <div className="ap-row after"><span className="ap-label">Content</span><Collapsible code={String(i.content ?? "")} /></div>
        </div>
      )}
      {item.tool === "create_blog_post" && (
        <div className="ap-body">
          <div className="ap-row"><span className="ap-label">Title</span><span className="ap-val">{i.title}</span></div>
          <div className="ap-row"><span className="ap-label">Status</span><span className="ap-val">Draft - visitors see it only after you deploy</span></div>
          {(i.categories?.length || i.tags?.length) ? <div className="ap-row"><span className="ap-label">Terms</span><span className="ap-val">{[...(i.categories ?? []), ...(i.tags ?? []).map((t: string) => "#" + t)].map((x: string, n: number) => <span key={n} className="ap-chip">{x}</span>)}</span></div> : null}
          {i.featuredImageId ? <div className="ap-row"><span className="ap-label">Image</span><span className="ap-val">Media Library #{i.featuredImageId}</span></div> : null}
          <div className="ap-row"><span className="ap-label">Excerpt</span><span className="ap-val">{i.excerpt}</span></div>
          <div className="ap-row"><span className="ap-label">SEO</span><span className="ap-val">{i.metaDescription}</span></div>
          <div className="ap-row after"><span className="ap-label">Article</span><Collapsible code={String(i.content ?? "")} /></div>
        </div>
      )}
      {item.tool === "generate_image" && (
        <div className="ap-body">
          <div className="ap-row"><span className="ap-label">Picture</span><span className="ap-val">{i.prompt}</span></div>
          <div className="ap-row"><span className="ap-label">Alt text</span><span className="ap-val">{i.alt}</span></div>
          <div className="ap-row"><span className="ap-label">Cost</span><span className="ap-val">One AI image ({i.shape ?? "landscape"}) on your OpenAI key, about $0.04</span></div>
        </div>
      )}
      {item.tool === "edit_post_content" && (
        <div className="ap-body">
          <div className="ap-row"><span className="ap-label">Page</span><code className="ap-target">{i.type === "posts" ? "post" : "page"} #{i.id}</code></div>
          <div className="ap-row before"><span className="ap-label">Before</span><Collapsible code={String(i.find ?? "")} /></div>
          <div className="ap-row after"><span className="ap-label">After</span><Collapsible code={String(i.replace ?? "")} /></div>
        </div>
      )}
      {item.tool === "set_post_status" && <div className="ap-body"><div className="ap-row"><span className="ap-label">Page</span><span className="ap-val">{i.type === "posts" ? "Post" : "Page"} #{i.id} → <b>{i.status}</b></span></div></div>}
      {item.tool === "create_menu" && (
        <div className="ap-body">
          <div className="ap-row"><span className="ap-label">Menu</span><span className="ap-val">{i.name} · shown in “{i.location}”</span></div>
          <div className="ap-row after"><span className="ap-label">Links</span><span className="ap-val">{(i.items ?? []).map((x: any, n: number) => <span key={n} className="ap-chip">{x.title}</span>)}</span></div>
        </div>
      )}
      {item.tool === "add_menu_item" && (
        <div className="ap-body">
          <div className="ap-row after"><span className="ap-label">Link</span><span className="ap-val">{i.title} <span className="ap-target">→ {i.url ?? `page #${i.pageId}`}</span></span></div>
          <div className="ap-row"><span className="ap-label">Menu</span><span className="ap-val">#{i.menuId}{i.position ? ` · position ${i.position}` : " · at the end"}</span></div>
        </div>
      )}
      {item.tool === "upload_media_from_url" && (
        <div className="ap-body">
          <div className="ap-row"><span className="ap-label">From</span><a className="ap-target" href={i.url} target="_blank" rel="noreferrer">{i.url}</a></div>
          <div className="ap-row"><span className="ap-label">Alt text</span><span className="ap-val">{i.alt}</span></div>
        </div>
      )}
      {item.tool === "create_file" && (
        <div className="ap-body">
          <div className="ap-row"><span className="ap-label">New file</span><code className="ap-target">{i.path}</code></div>
          <div className="ap-row after"><span className="ap-label">Content</span><Collapsible code={String(i.content ?? "")} /></div>
          <div className="ap-row"><span className="ap-label">Safety</span><span className="ap-target">{web ? "Saved as a draft. Visitors see it only after you deploy." : "PHP is syntax-checked before saving. Reverting deletes the file."}</span></div>
        </div>
      )}
      {item.tool === "revert_change" && (
        <div className="ap-body"><div className="ap-row"><span className="ap-label">Undo</span><span className="ap-val">{(backup as any)?.title ?? i.changeId}</span></div></div>
      )}
      {item.tool === "wp_admin_save" && (
        <div className="ap-body">
          <div className="ap-row after"><span className="ap-label">What</span><span className="ap-val">{String(i.summary ?? "")}</span></div>
          <div className="ap-row"><span className="ap-label">How</span><span className="ap-val">The assistant presses the save button on the screen below{i.kind === "publish" ? ", and WordPress's own “Publish” confirmation" : ""}, then waits for WordPress to confirm it.</span></div>
          {shot && <Shot id={shot} caption={a ? "The assistant's browser when it asked" : "The assistant's browser, waiting for your answer"} startOpen={!a} />}
          {onBrowser && !a && <button type="button" className="fd-link" onClick={onBrowser}><Icon.Window size={13} /> Look in the browser first</button>}
        </div>
      )}
      {item.tool === "restore_file" && (
        <div className="ap-body">
          <div className="ap-row"><span className="ap-label">File</span><code className="ap-target">{backup?.path ?? "unknown backup"}</code></div>
          <div className="ap-row"><span className="ap-label">Back to</span><span className="ap-val">The version from before the edit{backup?.editedAt ? ` (${new Date(backup.editedAt).toLocaleString()})` : ""}</span></div>
        </div>
      )}

      {!a ? (
        <div className="ap-actions">
          {denying
            ? <input className="ap-note" autoFocus placeholder="Why not? (optional)" value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") onAnswer(false, note || undefined); }} />
            : <span className="ap-hint">{item.tool.startsWith("jira_") ? "Nothing is sent to Jira until you approve." : item.tool === "wp_admin_save" ? "Nothing is saved until you approve. The browser waits on this screen." : "Nothing changes on your site until you approve."}</span>}
          <button className="btn ghost" disabled={busy} onClick={() => (denying ? onAnswer(false, note || undefined) : setDenying(true))}>{denying ? "Confirm deny" : "Deny"}</button>
          <button className="btn primary" disabled={busy} onClick={() => onAnswer(true)}><Icon.Check size={15} /> {item.tool === "propose_plan" ? "Approve & run" : "Approve"}</button>
        </div>
      ) : a.reason && <div className="ap-reason">“{a.reason}”</div>}
    </div>
  );
}

function CopyMessage({ text, onCopy }: { text: string; onCopy: (text: string) => Promise<boolean> }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <button type="button" aria-label={copied ? "Copied" : "Copy message"} title={copied ? undefined : "Copy message"}
      data-copied={copied || undefined} onClick={async () => setCopied(await onCopy(text))}>
      {copied ? <><Icon.Check size={16} /><span className="copy-pill" role="status">Copied</span></> : <Icon.Copy size={16} />}
    </button>
  );
}

function ChatProgress({ label }: { label: string }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="chat-progress">
      <span className="chat-motion" aria-hidden="true"><i /><i /><i /><i /><i /></span>
      <span role="status">{label}</span>
      {seconds >= 5 && <span className="chat-elapsed num" title="Time since this view started tracking the request">
        {seconds >= 60 ? Math.floor(seconds / 60) + "m " : ""}{seconds % 60}s
      </span>}
    </div>
  );
}

export function Transcript({ chatId, items, model, busy, working, status, welcome, spoken, onAnswer, onCopy, onResend, onOpen, onBrowser, onAsk, onAskTouch, onDeploy, siteId, onNeverAskLayout, subagents, queuedItems, onSteer }: {
  /** "Stop and do this now" under a side answer that asked for a change of course. */
  onSteer?: (text: string) => Promise<unknown>;
  /** Extra tasks queued mid-task while the agent is working. */
  queuedItems?: Array<{ id: string; prompt: string }>;
  /** The chat's status: says why an unfinished task list stopped (paused, failed, stopped) and when Retry is offered. */
  status?: JobStatus | "idle" | (string & {});
  /** Helpers this chat started (spawn_subagent / parallel_subagents): shown as a card under the step that started them. */
  subagents?: SubagentRun[];
  chatId?: string; items: TimelineItem[]; model: string; busy: boolean; working: boolean; welcome: React.ReactNode; onOpen?: (url: string) => void;
  /** Show the assistant's own browser (the chat page's side panel; the widget has none). */
  onBrowser?: () => void;
  /** How far the voice has read the answer with this seq: everything before `to` has been heard. */
  spoken?: { seq: number; to: number } | null;
  /** Open the site's deploy dialog (the widget passes it when the person may deploy). */
  onDeploy?: () => void;
  onAnswer: (approvalId: string, approved: boolean, reason?: string) => void;
  onCopy: (text: string) => Promise<boolean>; onResend: (text: string, fileIds: string[]) => Promise<unknown>;
  /** The answers to an ask_person form go back as one ordinary message. */
  onAsk?: (text: string) => void;
  /** Called when they start filling the question form in (voice mode stops reading it out). */
  onAskTouch?: () => void;
  /** The site whose own styling the layout tiles are rendered with. */
  siteId?: string;
  /** The person turned the layout picker off for good. */
  onNeverAskLayout?: () => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true); // follow the stream only while the reader is at the bottom
  // Keep server events chronological for approvals, tools and retry. Only the
  // transcript groups later revisions into the original user/answer slot.
  const revisionKey = chatId ? "lc.revisions." + chatId : "";
  const [slots, setSlots] = useState<Record<number, number>>(() => {
    try { return JSON.parse(localStorage.getItem(revisionKey) || "{}") || {}; }
    catch { return {}; }
  });
  const [pending, setPending] = useState<{ target: number; after: number; text: string } | null>(null);
  const replacement = pending && items.find(i => i.kind === "user" && i.seq > pending.after &&
    i.text.replace(/^📝 Note: /, "").trim() === pending.text.trim());
  const revisions = pending && replacement
    ? { ...slots, [replacement.seq]: slots[pending.target] ?? pending.target } : slots;
  useEffect(() => {
    if (!replacement) return;
    setSlots(revisions);
    setPending(null);
    if (revisionKey) try { localStorage.setItem(revisionKey, JSON.stringify(revisions)); } catch { /* Session only */ }
  }, [replacement, revisions, revisionKey]);
  const blocks = toBlocks(items);
  const turns = new Map<number, typeof blocks>();
  let slot = -1;
  for (const block of blocks) {
    if (block.kind === "user") {
      slot = revisions[block.item.seq] ?? block.item.seq;
      turns.set(slot, []);
    }
    if (!turns.has(slot)) turns.set(slot, []);
    turns.get(slot)!.push(block);
  }
  const visibleBlocks = Array.from(turns.values()).flat();
  const last = items[items.length - 1];
  const lastUser = [...items].reverse().find((i) => i.kind === "user");
  // The assistant asked for facts and is waiting: show the form until the person sends something.
  /**
   * The offer STAYS once it is answered, folded up, with the chosen layout named and reopenable. It used to vanish
   * the moment anything else was said, so the pictures could be seen exactly once and there was no way back to them.
   */
  const picking = (() => {
    if (!onAsk || !siteId) return null;
    let chosen: string | null = null;
    let answered = false;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it.kind === "user") {
        if (!answered) { answered = true; chosen = it.text.match(/"([a-z][a-z0-9_-]{0,20})"\s+layout/i)?.[1] ?? null; }
        continue;
      }
      if (it.kind === "tool" && it.tool === "offer_layouts" && it.state !== "failed") {
        const template = it.input?.template as string | undefined;
        if (!template) return null;
        // While it is still working on that answer there is nothing to pick: the question comes back when it stops.
        if (working && !answered) return null;
        return { template, intro: it.input?.intro as string | undefined, only: (it.input?.variants ?? null) as string[] | null, answered, chosen };
      }
    }
    return null;
  })();
  const asking = (() => {
    if (working || !onAsk) return null;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it.kind === "user") return null;                       // already answered
      if (it.kind === "tool" && it.tool === "ask_person" && it.state !== "failed") {
        const qs = (it.input?.questions ?? []) as AskQuestion[];
        return qs.length ? { intro: it.input?.intro as string | undefined, questions: qs } : null;
      }
    }
    return null;
  })();
  // The current request's task list, while it is being worked on: pinned at the bottom with the step it is on, instead
  // of scrolling away above the steps. Older requests keep their (finished) list where it appeared.
  const lastRequest = lastUser?.kind === "user" ? lastUser.requestId : undefined;
  const livePlan = (() => {
    if (!working) return null;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it.kind === "plan") return lastRequest === undefined || it.requestId === lastRequest ? it : null;
      if (it.kind === "user" && !it.text.startsWith("📝") && !it.text.startsWith("✏️")) return null;
    }
    return null;
  })();
  const runningTool = [...items].reverse().find((i): i is ToolItem => i.kind === "tool" && i.state === "running");
  const progress = status === "queued" ? "Queued"
    : runningTool ? doingLabel(runningTool.tool)
    : last?.kind === "assistant" && last.streaming ? "Writing reply"
    : livePlan ? "Working through the plan" : "Thinking";
  const size = items.reduce((n, i) => n + (i.kind === "assistant" ? i.text.length : 1), 0);
  // Why the newest request's list is no longer live; an older request's unfinished list was simply left behind.
  const lastHalt: PlanHalt = status === "paused" ? "paused" : status === "failed" ? "failed" : "stopped";
  // An older list failed if an error came after it, before the next request; otherwise it was stopped or left behind.
  const haltOf = (plan: TimelineItem): PlanHalt => {
    if (plan.kind !== "plan") return "stopped";
    if (lastRequest === undefined || plan.requestId === lastRequest) return lastHalt;
    for (let i = items.indexOf(plan) + 1; i < items.length; i++) {
      if (items[i].kind === "user") break;
      if (items[i].kind === "error") return "failed";
    }
    return "stopped";
  };
  // Retry re-sends the newest request; offered once the chat has stopped working on it.
  // (A paused chat continues from its own bar above the composer instead.)
  const [editing, setEditing] = useState<{ seq: number; text: string } | null>(null);
  const [sending, setSending] = useState(false);
  const editTrigger = useRef<HTMLButtonElement | null>(null);
  const canRetry = !working && lastUser?.kind === "user" && (status === "completed" || status === "failed" || status === "interrupted");
  const canEdit = canRetry || status === "paused";
  const cancelEdit = () => {
    setEditing(null);
    requestAnimationFrame(() => editTrigger.current?.focus());
  };
  async function resend(text: string, ids: string[]) {
    if (sending || !canEdit) return;
    setSending(true);
    try {
      if (editing && lastUser) setPending({ target: editing.seq, after: lastUser.seq, text });
      await onResend(text, ids);
      setEditing(null);
      if (!editing || editing.seq === lastUser?.seq) jump();
    } catch {
      setPending(null);
      // The parent shows the request error. Keep the correction available for another attempt.
    } finally {
      setSending(false);
    }
  }
  const promptText = (text: string) => text.replace(/^📝 Note: /, "");
  const retry = () => {
    if (canRetry && !editing) void resend(promptText(lastUser.text), lastUser.fileIds);
  };
  const lastIndex = (kind: TimelineItem["kind"]) => { for (let i = items.length - 1; i >= 0; i--) if (items[i].kind === kind) return i; return -1; };
  const lastUserIdx = lastIndex("user");
  const latestError = lastIndex("error");
  const lastBlock = blocks[blocks.length - 1];
  // The request ended without an answer or an error to show it (stopped, interrupted, failed mid-step): say so.
  const stoppedSilently = canRetry && (status === "failed" || status === "interrupted") && lastBlock && lastBlock.kind !== "assistant" && lastBlock.kind !== "error";

  // Jump instantly: with smooth scrolling the scroll events fired mid-animation look like "the reader scrolled up".
  const toBottom = (el: HTMLElement) => el.scrollTo({ top: el.scrollHeight, behavior: "instant" as ScrollBehavior });
  // Away from the bottom: a floating arrow takes the reader to the newest message (with a dot once something new came).
  const [away, setAway] = useState(false);
  const [fresh, setFresh] = useState(false);
  useEffect(() => { const el = scroller.current; if (el && stick.current) toBottom(el); else if (away) setFresh(true); }, [size, working]); // eslint-disable-line react-hooks/exhaustive-deps
  // A new message from the person (a new task, an answer): always go to it, wherever they had scrolled.
  const userCount = visibleBlocks.filter(b => b.kind === "user").length;
  const seenUsers = useRef(userCount);
  useEffect(() => {
    if (userCount > seenUsers.current) {
      const el = scroller.current;
      stick.current = true; setAway(false); setFresh(false);
      if (el) el.scrollTo({ top: el.scrollHeight, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    }
    seenUsers.current = userCount;
  }, [userCount]);
  const jump = () => {
    const el = scroller.current;
    if (!el) return;
    stick.current = true; setAway(false); setFresh(false);
    el.scrollTo({ top: el.scrollHeight, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  };
  // Content can grow after render (screenshots, images loading) - keep the newest message in view.
  const inner = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scroller.current, box = inner.current;
    if (!el || !box || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => { if (stick.current) toBottom(el); });
    ro.observe(box);
    ro.observe(el);
    return () => ro.disconnect();
  }, [items.length > 0 || working]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!items.length && !working) return <div className="transcript empty">{welcome}</div>;
  return (
    <div className="transcript" ref={scroller} onScroll={(e) => {
      const el = e.currentTarget, gap = el.scrollHeight - el.scrollTop - el.clientHeight;
      stick.current = gap < 80;
      const far = gap > 240;
      if (far !== away) { setAway(far); if (!far) setFresh(false); }
    }}>
      <div className="transcript-inner" ref={inner}>
        {visibleBlocks.map((b) => {
          switch (b.kind) {
            case "user": {
              const marker = "Comments on elements of the page (one change per comment, in this order):\n";
              const idx = b.item.text.indexOf(marker);
              const edited = b.item.edited || revisions[b.item.seq] !== undefined;
              const mainText = idx >= 0 ? b.item.text.slice(0, idx).trim() : b.item.text;
              const rawProps = idx >= 0 ? b.item.text.slice(idx + marker.length).trim() : "";
              const elemLines = rawProps ? rawProps.split("\n").filter((l) => /^\d+\.\s/.test(l)) : [];
              return (
                <div key={"user-" + (revisions[b.item.seq] ?? b.item.seq)} className="turn user">
                  {b.item.fileIds.length > 0 && <div className="attach-row">{b.item.fileIds.map((f) => <Thumb key={f} id={f} size={120} />)}</div>}
                  {editing?.seq === b.item.seq ? (
                    <textarea className="turn-edit" aria-label="Edit message" autoFocus rows={1}
                      value={editing.text} readOnly={sending}
                      onChange={(e) => setEditing({ seq: b.item.seq, text: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || sending) return;
                        if (e.key === "Escape") { e.stopPropagation(); cancelEdit(); }
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          if (editing.text.trim()) void resend(editing.text.trim(), b.item.fileIds);
                        }
                      }} />
                  ) : <div className="u-bubble">
                    {mainText || `${elemLines.length} element${elemLines.length === 1 ? "" : "s"} selected`}
                    {elemLines.length > 0 && (
                      <details className="u-elems">
                        <summary>{elemLines.length} element{elemLines.length === 1 ? "" : "s"} attached</summary>
                        <ul>
                          {elemLines.map((line, i) => <li key={i}>{line}</li>)}
                        </ul>
                      </details>
                    )}
                    {edited && <small className="message-edited">edited</small>}
                  </div>}
                  {editing?.seq === b.item.seq ? (
                    <div className="row-actions">
                      {working && <span className="edit-wait">Pause to send this edit</span>}
                      <button type="button" aria-label="Cancel edit" title="Cancel (Esc)" disabled={sending} onClick={cancelEdit}><Icon.Close size={15} /></button>
                      <button type="button" aria-label="Send edit" title="Send edit (Enter)" data-agent-confirm="Send this edit in the current chat"
                        disabled={!canEdit || sending || !editing.text.trim()} onClick={() => void resend(editing.text.trim(), b.item.fileIds)}>
                        {sending ? <span className="spin" /> : <Icon.Check size={16} />}
                      </button>
                    </div>
                  ) : (
                    <div className="row-actions">
                      <CopyMessage text={b.item.text} onCopy={onCopy} />
                      <button type="button" title="Edit message" aria-label="Edit message" disabled={!!editing || sending || (!working && !canEdit)}
                        onClick={(e) => {
                          editTrigger.current = e.currentTarget;
                          stick.current = false;
                          setEditing({ seq: b.item.seq, text: promptText(b.item.text) });
                        }}><Icon.Edit size={15} /></button>
                    </div>
                  )}
                </div>
              );
            }
            case "assistant": {
              /**
               * While it is being read aloud, the answer is shown as the voice reaches it: what has been heard in
               * full contrast, what has not yet in grey.
               *
               * Plain text, not markdown, for exactly as long as that lasts. The highlight is a position in the
               * text, and markdown cannot be cut at an arbitrary character - half a link or an unclosed bold run
               * does not render. Once the voice has caught up with the text, the real markdown comes back.
               */
              const said = spoken && spoken.seq === b.item.seq && spoken.to < b.item.text.length
                ? Math.max(0, Math.min(spoken.to, b.item.text.length))
                : null;
              return (
                <div key={b.key} className="turn bot">
                  {said !== null ? (
                    <div className="md reading">
                      <span className="said">{b.item.text.slice(0, said)}</span>
                      <span className="unsaid">{b.item.text.slice(said)}</span>
                    </div>
                  ) : (
                  <Markdown text={b.item.text} streaming={b.item.streaming} />
                  )}
                  {!b.item.streaming && (
                    <div className="row-actions bot-actions">
                      <CopyMessage text={b.item.text} onCopy={onCopy} />
                      {canRetry && b === lastBlock && <button type="button" title="Retry last request" aria-label="Retry" disabled={sending || !!editing} onClick={retry}>{sending ? <span className="spin" /> : <Icon.Retry size={16} />}</button>}
                      <span className="b-model">{model}</span>
                    </div>
                  )}
                </div>
              );
            }
            case "steps": return <Activity key={b.key} items={b.items} onOpen={onOpen} onDeploy={onDeploy} onBrowser={onBrowser} subagents={subagents} />;
            case "approval": return <Approval key={b.key} item={b.item} busy={busy} onBrowser={onBrowser} onAnswer={(a, r) => onAnswer(b.item.approvalId, a, r)} />;
            case "error": {
              // Only the newest error, after the newest request, can be retried; older ones are history.
              const latest = items.indexOf(b.item) === latestError && latestError > lastUserIdx;
              return <div key={b.key} className="turn bot"><ErrorNote text={b.item.text} onRetry={latest && canRetry && !editing && !sending ? retry : undefined} /></div>;
            }
            case "plan":
              if (b.item === livePlan) return null; // drawn pinned below
              return <div key={b.key} className="turn bot"><TaskCard plan={b.item.plan} live={false} startedAt={b.item.startedAt} endedAt={b.item.updatedAt} halt={haltOf(b.item)} compact /></div>;
            case "overlap":
              return (
                <div key={b.key} className="overlap-note" role="note">
                  <Icon.Alert size={14} />
                  <span><b>Another chat changed the same thing.</b> “{b.item.otherTitle}” also changed {b.item.otherChange || "this"}. The later save is on the site; both are in Review changes, so either can be undone.</span>
                  <a className="btn ghost sm" href={`?job=${b.item.otherJobId}`}>Open that chat</a>
                </div>
              );
            case "side":
              return (
                <div key={b.key} className="side-qa" role="group" aria-label="Asked while working">
                  <div className="turn user"><div className="u-bubble">{b.item.question}</div></div>
                  <div className="turn bot" aria-live="polite">
                    <span className="side-tag">Asked while working</span>
                    <div className={b.item.error ? "side-a error" : "side-a"}>
                      {b.item.error ?? (b.item.answer !== undefined ? <Markdown text={b.item.answer} /> : <span className="shimmer">Answering…</span>)}
                    </div>
                    {b.item.steer && working && onSteer && <SteerButton text={b.item.question} onSteer={onSteer} />}
                  </div>
                </div>
              );
          }
        })}
        {livePlan ? (
          <div className="turn bot">
            <TaskCard
              plan={queuedItems?.length
                ? { ...livePlan.plan, items: [...livePlan.plan.items, ...queuedItems.map((q) => ({ content: q.prompt, status: "pending" as const, queued: true }))] }
                : livePlan.plan}
              live startedAt={livePlan.startedAt} activity={runningTool ? doingLabel(runningTool.tool) : undefined} />
          </div>
        ) : working && queuedItems && queuedItems.length > 0 ? (
          <div className="turn bot">
            <TaskCard
              plan={{ intro: "Queued tasks", items: queuedItems.map((q) => ({ content: q.prompt, status: "pending" as const, queued: true })) }}
              live startedAt={new Date().toISOString()} activity={runningTool ? doingLabel(runningTool.tool) : undefined} />
          </div>
        ) : null}
        {stoppedSilently && (
          <div className="turn bot">
            <div className="stopped-row" role="status">
              <Icon.Pause size={14} />
              <span>{status === "failed" ? "This request stopped with a problem before it finished." : "The server restarted and lost contact with this task. Check its progress before retrying."}</span>
              <button type="button" className="btn sm" disabled={sending || !!editing} onClick={retry}><Icon.Retry size={14} />Retry</button>
            </div>
          </div>
        )}
        {asking && onAsk && <AskForm intro={asking.intro} questions={asking.questions} busy={busy} onSend={onAsk} onTouch={onAskTouch} />}
        {picking && onAsk && siteId && (
          <LayoutPicker siteId={siteId} template={picking.template} intro={picking.intro} only={picking.only} busy={busy}
            answered={picking.answered} chosen={picking.chosen}
            onSend={onAsk}
            onDismiss={() => onAsk("You choose the layout - pick whichever fits the page best.")}
            onNeverAsk={() => { onNeverAskLayout?.(); onAsk("You choose the layout, and do not ask me about layouts again."); }} />
        )}
        {working && <ChatProgress label={progress} />}
      </div>
      <div className="jump-wrap" aria-hidden={!away}>
        <button type="button" className={away ? "jump-latest on" : "jump-latest"} tabIndex={away ? 0 : -1} onClick={jump} aria-label="Go to the newest message" title="Go to the newest message">
          <Icon.ArrowDown size={16} />{fresh && <span className="jump-dot" />}
        </button>
      </div>
    </div>
  );
}

/** Under a side answer: stop the running work and send the question as the corrected request. */
function SteerButton({ text, onSteer }: { text: string; onSteer: (text: string) => Promise<unknown> }) {
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  return (
    <div className="side-steer">
      <button type="button" className="btn sm primary" disabled={state !== "idle"}
        onClick={() => { setState("busy"); onSteer(text).then(() => setState("done"), () => setState("idle")); }}>
        <Icon.Pause size={13} /> {state === "busy" ? "Stopping…" : state === "done" ? "Sent" : "Stop and do this now"}
      </button>
    </div>
  );
}
