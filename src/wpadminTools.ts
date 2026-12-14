import { tool } from "ai";
import { z } from "zod";
import { BridgeError, type Bridge } from "./bridge.js";
import { scrub, wpAdmin, type WpAction } from "./wpadmin.js";
import type { Site } from "./types.js";

/**
 * The assistant's tools for its own browser in wp-admin (wpadmin.ts). The person watches every step in the browser
 * pane beside the chat. wp_admin_save is the only one that writes to the site; agent.ts makes it ask the person
 * (always, except a draft save in the modes where drafts do not ask).
 */

export const WP_ADMIN_TOOLS = ["wp_admin_open", "wp_admin_act", "wp_admin_save"] as const;

export interface WpAdminToolOptions {
  jobId: string;
  site: Site;
  bridge: Bridge;
  /** Who asked (shown in the site's audit log next to the assistant's sign-in). */
  actor: () => string;
}

async function safe<T>(fn: () => Promise<T>): Promise<T | { ok: false; error: string; code?: string }> {
  try { return await fn(); }
  catch (e) {
    if (e instanceof BridgeError) return { ok: false, error: scrub(e.message), code: e.code };
    return { ok: false, error: scrub((e as Error).message.split("\n")[0]) };
  }
}

const stepSchema = z.object({
  do: z.enum(["click", "dblclick", "hover", "type", "press", "select", "check", "scroll", "drag", "paste", "upload", "wait"]),
  ref: z.string().max(12).optional().describe("The control, from the latest screen listing (e12)"),
  to: z.string().max(12).optional().describe("drag: where to drop it (a ref)"),
  text: z.string().max(60_000).optional().describe("type / paste: the text. paste in the block editor: block markup (<!-- wp:heading --> ...) becomes real blocks. wait: the text to wait for"),
  clear: z.boolean().optional().describe("type: replace what is in the field instead of adding to it"),
  key: z.string().max(40).optional().describe("press: a key or combination - Enter, Escape, Tab, Backspace, ArrowDown, Control+A ..."),
  option: z.string().max(200).optional().describe("select: the option's text (or value)"),
  on: z.boolean().optional().describe("check: true = ticked (default), false = unticked"),
  dir: z.enum(["up", "down"]).optional().describe("scroll without a ref: direction"),
  amount: z.number().int().min(100).max(4000).optional().describe("scroll: pixels (default 600)"),
  file: z.string().max(80).optional().describe("upload: a file id from the chat (file_…) - an attachment, or a picture from generate_image"),
  ms: z.number().int().min(100).max(30_000).optional().describe("wait: how long (without text), or the longest to wait for the text"),
  label: z.string().max(60).optional().describe("paste: what it is, shown to the person (\"the Hero section\")"),
});

export function wpAdminTools(o: WpAdminToolOptions) {
  return {
    wp_admin_open: tool({
      description:
        "Open a screen in YOUR OWN BROWSER, signed in to this site's wp-admin. The person watches it live in the browser pane beside the chat: every click, " +
        "with your cursor and a label. Use it for what has no tool of its own: building a complete new page in the block editor or Elementor, " +
        "ACF field groups, menus, widgets, settings screens, WooCommerce screens, a plugin's own settings. " +
        "path = the wp-admin screen relative to /wp-admin/, e.g. \"post-new.php?post_type=page\" (new page), \"post.php?post=12&action=edit\", " +
        "\"edit.php?post_type=acf-field-group\", \"post-new.php?post_type=acf-field-group\", \"nav-menus.php\", \"options-general.php\". " +
        "url = a page of the site, opened in the PREVIEW tab (signed in, so drafts show) at the device size you ask - to check what you built. " +
        "Returns the screen as a list of controls, each with a ref (e12) for wp_admin_act and wp_admin_save; look: true adds a picture of it. " +
        "The first call signs the browser in through the Livecrafts plugin (1.3.0+, and only if an administrator turned it on): if it reports that it could not, say so and ask the person to press Take control and sign in - never type a password.",
      inputSchema: z.object({
        path: z.string().max(400).optional().describe("A wp-admin screen relative to /wp-admin/"),
        url: z.string().max(600).optional().describe("A page of this site, opened in the preview tab"),
        tab: z.string().regex(/^(admin|preview|new|t\d{1,3})$/).optional()
          .describe("Which tab: admin, preview, \"new\" (opens another tab, up to 6), or an open tab's id from `tabs` (t3). Default: admin for a path, preview for a url. Use separate tabs to keep several screens open, e.g. the editor in one and the page in another"),
        device: z.enum(["desktop", "tablet", "mobile"]).optional().describe("Page tabs: the screen size (default desktop)"),
        discard: z.boolean().optional().describe("Leave a screen with unsaved changes without saving them (they are lost)"),
        look: z.boolean().optional().describe("Also return a picture of the screen. Use it to judge a layout, not to find buttons: the listing has them"),
      }),
      execute: async (a, ctx) => safe(async () => {
        if (!a.path && !a.url) return { ok: false, error: "Give a wp-admin path or a url of the site." };
        return wpAdmin.open(o.jobId, o.site, { bridge: o.bridge, actor: o.actor(), path: a.path, url: a.url, tab: a.tab, device: a.device, discard: a.discard, look: a.look, abortSignal: ctx?.abortSignal });
      }),
    }),

    wp_admin_act: tool({
      description:
        "Work in your wp-admin browser like a person: up to 20 steps per call, done in order with real mouse and keyboard input, stopping at the first that cannot be done. " +
        "Steps: click / dblclick / hover {ref}; type {ref?, text, clear?} (real keystrokes; without ref = where the cursor is); press {key}; select {ref, option} (a drop-down list); " +
        "check {ref, on?}; scroll {ref} or {dir, amount}; drag {ref, to}; paste {ref?, text, label?} (block markup pasted into the block editor becomes real blocks - the fastest way to build a section you can see); " +
        "upload {ref, file} (a chat file into a file field or the media window's Select Files); wait {text?, ms?}. " +
        "Refs come from the latest listing; after each call you get only what changed (the whole screen again when the page changed). Batch the steps you can predict; look again before acting on new controls. " +
        "Buttons that save (Publish, Update, Save, Save Draft, Delete, Move to Trash, Activate, Install, a form's submit) are refused here: press them with wp_admin_save. Never type passwords.",
      inputSchema: z.object({
        steps: z.array(stepSchema).min(1).max(20),
        look: z.boolean().optional().describe("Also return a picture of the screen after the steps"),
      }),
      execute: async ({ steps, look }, ctx) => safe(() => wpAdmin.act(o.jobId, steps as WpAction[], look, ctx?.abortSignal)),
    }),

    wp_admin_save: tool({
      description:
        "Press the ONE button that saves on the screen in your wp-admin browser: Publish, Update / Save, Save Draft, Save Changes, a settings form's save, Delete, Activate ... " +
        "kind says what it does: draft (saves a draft nobody else sees), publish (makes something live for the first time), update (changes something that is live), " +
        "settings (a settings or configuration screen, a field group, a menu), delete (trash / delete), other. " +
        "Anything but a draft asks the person first, with a picture of your screen and your summary: so before you call it, build and check everything, and say in summary exactly what goes live. " +
        "It completes WordPress's own confirmation (the block editor's \"Are you ready to publish?\"), waits for proof that it was saved, and returns the notice and the link. " +
        "If it returns ok: false, nothing was proven saved: read the error and look at the screen before you say anything.",
      inputSchema: z.object({
        ref: z.string().max(12).describe("The save button, from the latest listing"),
        kind: z.enum(["draft", "publish", "update", "settings", "delete", "other"]),
        summary: z.string().min(3).max(300).describe("For the person approving: what this makes live, in plain words (\"Publish the new About page: hero, our story, team, contact\")"),
      }),
      execute: async (a) => safe(() => wpAdmin.save(o.jobId, a)),
    }),
  };
}
