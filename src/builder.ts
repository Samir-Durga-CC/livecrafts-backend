import { tool } from "ai";
import { z } from "zod";
import type { Bridge } from "./bridge.js";

/**
 * Tools for building a site from scratch, on a site in build mode (a sandbox Livecrafts made, or a site whose
 * administrator turned build mode on): a whole block theme in one call, switching to it, the site's identity and
 * front page, its navigation, and the scroll-motion layer. Pages are still made with create_page and go live with
 * deploy_site, as on any site.
 */
export const BUILD_TOOLS = ["build_theme", "activate_theme", "site_settings", "set_navigation", "set_motion"] as const;

const err = (e: unknown) => ({ ok: false, error: (e as Error).message });

export function builderTools(bridge: Bridge) {
  return {
    build_theme: tool({
      description:
        "Create a WordPress theme from files in one call (build mode only), or add files to a theme you made before (replace: true). Prefer a BLOCK theme: " +
        "style.css (header), theme.json (version 3: the palette, fonts with fontFace, font sizes with fluid clamp, spacing scale, layout contentSize/wideSize, " +
        "element and block styles), templates/index.html + front-page.html + page.html + single.html + 404.html, parts/header.html + footer.html, " +
        "patterns/*.php for the sections, assets/css/*.css for what theme.json cannot say. Add Livecrafts motion classes (lc-reveal, lc-stagger, " +
        "lc-split-text, lc-image-reveal, lc-parallax, lc-marquee, lc-counter, lc-pin) via className in block markup. functions.php only to enqueue assets " +
        "and register pattern categories. Fonts: self-host in assets/fonts or use system/Google fonts declared in theme.json fontFace. activate: switch to it now.",
      inputSchema: z.object({
        slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/),
        name: z.string().min(2).max(60),
        description: z.string().max(200).optional(),
        files: z.record(z.string(), z.string()).describe("{ 'path/inside/theme.ext': 'file content' }"),
        activate: z.boolean().default(false),
        replace: z.boolean().default(false).describe("Write these files into a theme you made earlier"),
      }),
      execute: async (a) => {
        try {
          const r = await bridge.request<any>("POST", "livecrafts/v1/theme/create", { json: a, timeoutMs: 120_000 });
          return { ...r, note: r.active ? "The site now uses this theme. Check it with screenshot_page (desktop and mobile)." : "Created. activate_theme switches the site to it." };
        } catch (e) { return err(e); }
      },
    }),
    activate_theme: tool({
      description: "Switch the site to an installed theme (build mode only). Returns the previous theme, to switch back.",
      inputSchema: z.object({ slug: z.string().min(2).max(60) }),
      execute: async ({ slug }) => { try { return await bridge.request<any>("POST", "livecrafts/v1/theme/activate", { json: { slug } }); } catch (e) { return err(e); } },
    }),
    site_settings: tool({
      description: "Set the site's identity and front page: title, tagline, and which page is the home page (and the blog page). Use after the pages exist (create_page + deploy_site).",
      inputSchema: z.object({
        title: z.string().max(120).optional(),
        tagline: z.string().max(200).optional(),
        homePageId: z.number().int().positive().optional(),
        postsPageId: z.number().int().positive().optional(),
      }),
      execute: async (a) => {
        try {
          const set: Record<string, unknown> = {};
          if (a.title !== undefined) set.blogname = a.title;
          if (a.tagline !== undefined) set.blogdescription = a.tagline;
          if (a.homePageId) { set.show_on_front = "page"; set.page_on_front = a.homePageId; }
          if (a.postsPageId) set.page_for_posts = a.postsPageId;
          if (!Object.keys(set).length) return { ok: false, error: "Nothing to set." };
          for (const [name, value] of Object.entries(set)) await bridge.setOption(name, value);
          return { ok: true, set };
        } catch (e) { return err(e); }
      },
    }),
    set_navigation: tool({
      description:
        "Create the site's main menu. Block theme: a Navigation menu; put the returned block markup in parts/header.html (build_theme replace: true). " +
        "Classic theme: a menu assigned to a theme location. Items link to pages (pageId) or addresses (url).",
      inputSchema: z.object({
        title: z.string().max(60).default("Main menu"),
        items: z.array(z.object({ label: z.string().min(1).max(60), pageId: z.number().int().positive().optional(), url: z.string().max(500).optional() })).min(1).max(12),
        location: z.string().max(60).optional().describe("Classic themes: the menu location, e.g. primary"),
      }),
      execute: async (a) => {
        try {
          const links = a.items.map((i) =>
            i.pageId
              ? `<!-- wp:navigation-link {"label":${JSON.stringify(i.label)},"type":"page","id":${i.pageId},"kind":"post-type"} /-->`
              : `<!-- wp:navigation-link {"label":${JSON.stringify(i.label)},"url":${JSON.stringify(i.url ?? "#")},"kind":"custom"} /-->`);
          if (!a.location) {
            const nav = await bridge.request<any>("POST", "wp/v2/navigation", { json: { title: a.title, status: "publish", content: links.join("\n") } });
            return { ok: true, navigationId: nav.id, block: `<!-- wp:navigation {"ref":${nav.id},"overlayMenu":"mobile"} /-->`, note: "Put block in parts/header.html." };
          }
          const menu = await bridge.request<any>("POST", "wp/v2/menus", { json: { name: a.title, locations: [a.location] } });
          let order = 1;
          for (const i of a.items) {
            await bridge.request("POST", "wp/v2/menu-items", { json: i.pageId
              ? { title: i.label, menus: menu.id, type: "post_type", object: "page", object_id: i.pageId, status: "publish", menu_order: order++ }
              : { title: i.label, menus: menu.id, type: "custom", url: i.url ?? "#", status: "publish", menu_order: order++ } });
          }
          return { ok: true, menuId: menu.id, location: a.location };
        } catch (e) { return err(e); }
      },
    }),
    ...motionTools(bridge),
  };
}

const MOTION_CLASSES =
  "Elements animate by class: lc-reveal (data-lc-from up|down|left|right|zoom|fade, data-lc-delay), lc-stagger (children in turn), lc-split-text " +
  "(words rise), lc-image-reveal, lc-parallax (data-lc-speed), lc-scrub-scale / lc-scrub-x / lc-scrub-fade, lc-pin > lc-pin-inner > lc-pin-x " +
  "(horizontal scroll while pinned), lc-marquee (data-lc-speed seconds), lc-counter (numbers count up).";

/**
 * The Livecrafts motion layer (plugin 1.5+), on EVERY site - not only in build mode: a new section or page designed on
 * an existing site gets its signature moments from the same classes. motion_status only reads; set_motion changes the
 * live site for every visitor, so it asks the person first (it is in APPROVAL_REQUIRED through BUILD_TOOLS).
 */
export function motionTools(bridge: Bridge) {
  return {
    motion_status: tool({
      description:
        "Is the Livecrafts scroll-motion layer on for this site, and how strong (subtle | standard | expressive, smooth scrolling)? Read it before you " +
        "put motion classes in a new section or page: the classes only animate while the layer is on. Needs the Livecrafts plugin 1.5 or newer. " + MOTION_CLASSES,
      inputSchema: z.object({}),
      execute: async () => {
        try { return await bridge.request<any>("GET", "livecrafts/v1/motion"); }
        catch (e) {
          const msg = (e as Error).message;
          return /404|rest_no_route|No route/i.test(msg)
            ? { ok: false, error: "This site's Livecrafts plugin is older than 1.5, so it has no motion layer. Design without lc-* classes, or ask the person to update the plugin (Settings › Sites › Download livecrafts.zip)." }
            : { ok: false, error: msg };
        }
      },
    }),
    set_motion: tool({
      description:
        "Switch the Livecrafts scroll-motion layer on or off for the site, and its strength (subtle | standard | expressive) and smooth scrolling. " +
        "It changes the live site for every visitor at once, so the person approves it. " + MOTION_CLASSES,
      inputSchema: z.object({ enabled: z.boolean(), level: z.enum(["subtle", "standard", "expressive"]).optional(), smooth: z.boolean().optional() }),
      execute: async (a) => { try { return await bridge.request<any>("POST", "livecrafts/v1/motion", { json: a }); } catch (e) { return err(e); } },
    }),
  };
}

/** The system prompt's section for a site in build mode. */
export function buildModePrompt(o: { reference?: string; sandbox: boolean }) {
  return `BUILD MODE: you may build this site from scratch${o.sandbox ? " (a sandbox Livecrafts made; nobody visits it yet)" : ""}. For an original site load_skill({ "name": ["build-site", "house-style", "motion", "anti-slop", "frontend-design"] }).
For a single-page clone, use the clone workflow and clone_reference_page instead of this theme-building sequence.
Order for a new theme: study the reference (study_reference) → plan the pages and sections (one idea per page, 2-3 signature moments) → build_theme (block theme from the house style: theme.json tokens, templates, header/footer, patterns, activate) → create_page for each page (block markup using the theme's patterns) → deploy_site → site_settings (home page) → set_navigation → set_motion → check every page with screenshot_page on desktop and mobile and fix what looks wrong → run the quality gate in the build-site skill before you call it done.${o.reference ? `\nReference for this site: ${o.reference}` : ""}`;
}
