import fs from "node:fs";
import path from "node:path";
import { tool } from "ai";
import { z } from "zod";
import { config } from "./config.js";
import { JsonStore, newId } from "./store.js";
import { forModel, studyReference, styleRules, type ReferenceProfile } from "./reference.js";

/**
 * The AI section of the app: what shapes how the assistant designs.
 *  - House styles: the team's design language as short rules, learned from reference sites (study_reference) and edited
 *    by people. The default one goes into every session's instructions; a site can have its own.
 *  - AI settings: skills that are switched off, the motion defaults for new builds, and the domains the team owns
 *    (only those may be cloned, text and images included; any other site is studied for its style only).
 */
export interface HouseStyle {
  id: string;
  name: string;
  /** Markdown rules the assistant follows (short; people edit them). */
  rules: string;
  sources: { url: string; title: string; studiedAt: string; screenshotId?: string }[];
  isDefault?: boolean;
  /** Sites that use this style instead of the default. */
  siteIds?: string[];
  updatedAt: string;
}

export type MotionLevel = "off" | "subtle" | "standard" | "expressive";
export interface AiSettings {
  disabledSkills: string[];
  motion: { level: MotionLevel; smoothScroll: boolean };
  /** Hosts the team owns or builds for: study_reference purpose "clone" is allowed only for these (and connected sites). */
  ownedDomains: string[];
}

const DEFAULTS: AiSettings = { disabledSkills: [], motion: { level: "standard", smoothScroll: false }, ownedDomains: [] };
const RULES_MAX = 6000;

export class HouseStyles {
  private store: JsonStore<HouseStyle>;
  private file: string;
  constructor(dir = config.dataDir) {
    this.store = new JsonStore<HouseStyle>(path.join(dir, "house-styles"));
    this.file = path.join(dir, "ai-settings.json");
  }

  list(): HouseStyle[] { return this.store.list().sort((a, b) => Number(!!b.isDefault) - Number(!!a.isDefault) || a.name.localeCompare(b.name)); }
  get(id: string) { return this.store.get(id); }

  /** The style for a site: one assigned to it, else the default. */
  forSite(siteId?: string): HouseStyle | undefined {
    const all = this.store.list();
    return (siteId ? all.find((s) => s.siteIds?.includes(siteId)) : undefined) ?? all.find((s) => s.isDefault);
  }

  save(input: Partial<HouseStyle> & { name: string; rules: string }): HouseStyle {
    const prev = input.id ? this.store.get(input.id) : undefined;
    if (input.id && !prev) throw new Error("Unknown house style.");
    const name = input.name.trim().slice(0, 80);
    if (!name) throw new Error("Give the style a name.");
    if (!input.rules.trim()) throw new Error("The rules are empty.");
    const rec: HouseStyle = {
      id: prev?.id ?? newId("style"),
      name,
      rules: input.rules.trim().slice(0, RULES_MAX),
      sources: (input.sources ?? prev?.sources ?? []).slice(0, 12),
      isDefault: input.isDefault ?? prev?.isDefault ?? !this.store.list().some((s) => s.isDefault),
      siteIds: (input.siteIds ?? prev?.siteIds ?? []).filter((s) => /^[\w-]+$/.test(s)),
      updatedAt: new Date().toISOString(),
    };
    if (rec.isDefault) for (const s of this.store.list()) if (s.id !== rec.id && s.isDefault) this.store.put({ ...s, isDefault: false });
    // A site uses one style: taking it here removes it from the others.
    for (const s of this.store.list()) {
      if (s.id === rec.id || !s.siteIds?.some((x) => rec.siteIds!.includes(x))) continue;
      this.store.put({ ...s, siteIds: s.siteIds.filter((x) => !rec.siteIds!.includes(x)) });
    }
    return this.store.put(rec);
  }

  remove(id: string) { this.store.delete(id); }

  /** Study reference pages and turn them into one house style (new, or replacing the rules of an existing one). */
  async learn(urls: string[], o: { name?: string; id?: string; study?: typeof studyReference } = {}) {
    const study = o.study ?? studyReference;
    const list = [...new Set(urls.map((u) => u.trim()).filter(Boolean))].slice(0, 6);
    if (!list.length) throw new Error("Give at least one address.");
    const profiles: ReferenceProfile[] = [];
    const failed: { url: string; error: string }[] = [];
    for (const u of list) {
      try { profiles.push(await study(u, "style")); } catch (e) { failed.push({ url: u, error: (e as Error).message.split("\n")[0] }); }
    }
    if (!profiles.length) throw new Error(`None of the pages could be read: ${failed.map((f) => `${f.url} (${f.error})`).join("; ")}`);
    const name = o.name?.trim() || (o.id && this.store.get(o.id)?.name) || "House style";
    const style = this.save({
      id: o.id, name, rules: styleRules(profiles, name),
      sources: profiles.map((p) => ({ url: p.url, title: p.title, studiedAt: new Date().toISOString(), screenshotId: p.screenshotId })),
    });
    return { style, profiles, failed };
  }

  settings(): AiSettings {
    try {
      const s = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return { ...DEFAULTS, ...s, motion: { ...DEFAULTS.motion, ...(s.motion ?? {}) } };
    } catch { return { ...DEFAULTS, motion: { ...DEFAULTS.motion } }; }
  }

  saveSettings(patch: Partial<AiSettings>): AiSettings {
    const cur = this.settings();
    const levels: MotionLevel[] = ["off", "subtle", "standard", "expressive"];
    const next: AiSettings = {
      disabledSkills: (patch.disabledSkills ?? cur.disabledSkills).map(String).filter((s) => /^[\w.-]{1,80}$/.test(s)),
      motion: {
        level: levels.includes(patch.motion?.level as MotionLevel) ? patch.motion!.level : cur.motion.level,
        smoothScroll: typeof patch.motion?.smoothScroll === "boolean" ? patch.motion.smoothScroll : cur.motion.smoothScroll,
      },
      ownedDomains: [...new Set((patch.ownedDomains ?? cur.ownedDomains).map(hostOf).filter(Boolean) as string[])].slice(0, 50),
    };
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
    fs.renameSync(tmp, this.file);
    return next;
  }

  /** May this address be cloned (text and images)? Owned domains, their subdomains, and the team's own connected sites. */
  mayClone(url: string, connectedUrls: string[] = []): boolean {
    const host = hostOf(url);
    if (!host) return false;
    const owned = [...this.settings().ownedDomains, ...connectedUrls.map(hostOf)].filter(Boolean) as string[];
    return owned.some((d) => host === d || host.endsWith("." + d));
  }
}

/** "https://www.Example.com/x" or "example.com" -> "example.com". */
export function hostOf(v: string): string | null {
  const s = String(v ?? "").trim().toLowerCase();
  if (!s) return null;
  try {
    const h = new URL(/^[a-z]+:\/\//.test(s) ? s : "https://" + s).hostname.replace(/^www\./, "");
    return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(h) ? h : null;
  } catch { return null; }
}

export const houseStyles = new HouseStyles();

/** For the system prompt: the house style the assistant follows on this site. */
export function houseStylePrompt(style: HouseStyle | undefined): string {
  if (!style?.rules.trim()) return "";
  return `HOUSE STYLE "${style.name}" (the team's design language - follow it for new pages, sections and sites; on an existing site its own design wins where they differ):\n${style.rules.trim().slice(0, 3500)}`;
}

/** The agent's tools for references and house styles. */
export function referenceTools(o: { styles?: HouseStyles; connectedUrls?: () => string[]; study?: typeof studyReference } = {}) {
  const styles = o.styles ?? houseStyles;
  const study = o.study ?? studyReference;
  return {
    study_reference: tool({
      description:
        "Study a public web page as a design reference and get a short style profile: stack (CMS, builder, theme, plugins), motion (libraries, sliders, " +
        "entrance animations), type scale (fonts, sizes, weights, uppercase, accent/script fonts), colours ranked by area, shapes (radii, button, container, " +
        "section padding), signature moves, the sections in order, page weight and problems, plus one image of three scroll positions. Prefer it to fetch_url " +
        "+ screenshot_url for any 'make it look like X' or reference request. purpose 'clone' also returns each section's full text and its image URLs - " +
        "only for the team's own domains (AI settings → Our domains) or a connected site; for anyone else's site learn the style, never copy text, images or logos.",
      inputSchema: z.object({
        url: z.string().url(),
        purpose: z.enum(["style", "clone"]).default("style"),
      }),
      execute: async ({ url, purpose }) => {
        try {
          let p = purpose;
          let note: string | undefined;
          if (p === "clone" && !styles.mayClone(url, o.connectedUrls?.() ?? [])) {
            p = "style";
            note = `${hostOf(url)} is not one of the team's domains, so this is the style only (no text or images to copy). If the team owns it, ` +
              "someone adds the domain in AI → Our domains; then study it again with purpose clone. If the person explicitly asked to CLONE this page, " +
              "stop studying and call clone_reference_page now (clone skill): it makes a private draft, and you remind them to use their own text and images before it goes live.";
          }
          const profile = await study(url, p);
          return { ...forModel(profile), purpose: p, ...(note ? { note } : {}), houseStyleRules: styleRules([profile], profile.title || hostOf(url) || "Reference") };
        } catch (e) { return { ok: false, error: (e as Error).message }; }
      },
    }),
    save_house_style: tool({
      description:
        "Save design rules as a house style the assistant follows in every future session (the default one) or on given sites. Use after study_reference when " +
        "the person asks to remember a style ('learn our style from these sites', 'use this look from now on'). rules: short markdown (fonts, colours, sizes, " +
        "signature moves, do/don't), written as rules. Needs the person's yes.",
      inputSchema: z.object({
        name: z.string().min(2).max(80),
        rules: z.string().min(40).max(RULES_MAX),
        sourceUrls: z.array(z.string().url()).max(12).default([]),
        makeDefault: z.boolean().default(false),
        siteIds: z.array(z.string()).max(50).optional().describe("Sites that use this style instead of the default"),
        id: z.string().optional().describe("An existing house style to replace"),
      }),
      execute: async (a) => {
        try {
          const s = styles.save({ id: a.id, name: a.name, rules: a.rules, isDefault: a.makeDefault || undefined, siteIds: a.siteIds,
            sources: a.sourceUrls.length ? a.sourceUrls.map((url) => ({ url, title: "", studiedAt: new Date().toISOString() })) : undefined });
          return { ok: true, id: s.id, name: s.name, isDefault: !!s.isDefault, siteIds: s.siteIds, note: "Saved. People see and edit it under AI → House style." };
        } catch (e) { return { ok: false, error: (e as Error).message }; }
      },
    }),
  };
}
