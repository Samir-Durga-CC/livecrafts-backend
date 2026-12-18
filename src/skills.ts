import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";

/**
 * Agent Skills (SKILL.md folders, the open format used by github.com/WordPress/agent-skills).
 * The model only sees each skill's name + description in its instructions; it loads the full text (and the files in
 * references/) on demand with the load_skill tool. Built-in skills live in ./skills (shipped with the code); skills a person
 * adds in Settings › Skills (or the agent saves) live in <data>/skills, which survives deploys.
 * Scripts inside skills are never executed here.
 */
export interface SkillInfo {
  name: string; description: string; files: string[]; folder: string;
  /** built-in: shipped in ./skills with the code. added: added by a person (Settings › Skills) or the agent, kept in the data folder. */
  source: "built-in" | "added";
  /** Where it came from, for added skills (a URL, or "pasted", or "agent"). */
  origin?: string;
}

const DEFAULT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "skills");

function frontmatter(text: string): Record<string, string> {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const out: Record<string, string> = {};
  if (!m) return out;
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^([A-Za-z_-]+):\s*(.*)$/);
    if (!kv) continue;
    let v = kv[2].trim();
    // A YAML block (description: >- / |) or a plain value that goes on over indented lines.
    const block = /^[>|][+-]?$/.test(v);
    if (block) v = "";
    const more: string[] = [];
    while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) more.push(lines[++i].trim());
    if (more.length) v = [v, ...more].filter(Boolean).join(block && v.startsWith("|") ? "\n" : " ");
    out[kv[1]] = v.replace(/^["']|["']$/g, "");
  }
  return out;
}

export class Skills {
  private builtIn: string;
  private added: string;
  /** dir: the built-in skills; addedDir: where added skills go (default: <data>/skills, or `dir` itself when one is given). */
  constructor(dir?: string, addedDir?: string) {
    this.builtIn = dir ?? process.env.LC_SKILLS_DIR ?? DEFAULT_DIR;
    this.added = addedDir ?? (dir ? dir : path.join(config.dataDir, "skills"));
  }

  private read(root: string, source: SkillInfo["source"]): SkillInfo[] {
    if (!fs.existsSync(root)) return [];
    const out: SkillInfo[] = [];
    for (const d of fs.readdirSync(root, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const file = path.join(root, d.name, "SKILL.md");
      if (!fs.existsSync(file)) continue;
      const text = fs.readFileSync(file, "utf8");
      const fm = frontmatter(text);
      const refs = path.join(root, d.name, "references");
      const files = fs.existsSync(refs) ? fs.readdirSync(refs).filter((f) => f.endsWith(".md")).map((f) => "references/" + f) : [];
      const origin = source === "added" ? (fm["lc-origin"] || undefined) : undefined;
      out.push({ name: fm.name || d.name, description: fm.description || "", files, folder: path.join(root, d.name), source, origin });
    }
    return out;
  }

  list(): SkillInfo[] {
    const seen = new Set<string>();
    const all = [...this.read(this.builtIn, "built-in"), ...(this.added === this.builtIn ? [] : this.read(this.added, "added"))];
    // A built-in skill wins over an added one with the same name.
    return all.filter((s) => (seen.has(s.name) ? false : (seen.add(s.name), true))).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** SKILL.md (default) or one of its references/*.md files. */
  load(name: string, file?: string, disabled: string[] = []): { ok: true; name: string; file: string; content: string; otherFiles: string[] } {
    if (disabled.includes(name)) throw new Error(`The skill "${name}" is switched off in AI settings.`);
    const skill = this.list().find((s) => s.name === name);
    if (!skill) throw new Error(`Unknown skill "${name}". Available: ${this.list().map((s) => s.name).join(", ") || "none"}.`);
    const rel = file ? file.replace(/\\/g, "/") : "SKILL.md";
    if (rel !== "SKILL.md" && !skill.files.includes(rel)) throw new Error(`"${rel}" is not part of ${name}. Files: SKILL.md, ${skill.files.join(", ")}`);
    const content = fs.readFileSync(path.join(skill.folder, rel), "utf8").slice(0, 40_000);
    return { ok: true, name, file: rel, content, otherFiles: skill.files };
  }

  /** One line per skill for the system prompt (skills switched off in AI settings are left out). */
  catalogue(disabled: string[] = []): string {
    return this.list().filter((s) => !disabled.includes(s.name)).map((s) => `- ${s.name}: ${s.description}`).join("\n");
  }

  /** Save or update a dynamically acquired WordPress skill as an added skill, so future turns reuse it immediately. */
  saveDynamic(slug: string, title: string, description: string, body: string): SkillInfo {
    const cleanDesc = description.replace(/[\r\n"]+/g, " ").trim().slice(0, 280);
    return this.add(`---\nname: ${slug}\ndescription: "${cleanDesc}"\n---\n\n# ${title.trim()}\n\n${body.trim().slice(0, 35_000)}\n`, "agent", { replace: true });
  }

  /**
   * Adds a skill from its SKILL.md text (frontmatter with name and description). Kept in the added-skills folder.
   * Refuses a name a built-in skill has, and (unless replace) one that is already added.
   */
  add(skillMd: string, origin: string, o: { replace?: boolean } = {}): SkillInfo {
    const text = skillMd.replace(/^\uFEFF/, "");
    if (text.length > 60_000) throw new Error("That SKILL.md is too long (60,000 characters at most).");
    const fm = frontmatter(text);
    if (!fm.name) throw new Error("A skill needs a SKILL.md that starts with frontmatter: ---, name: ..., description: ..., ---.");
    const slug = fm.name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
    if (!slug) throw new Error("The skill's name must contain letters or numbers.");
    if (!fm.description?.trim()) throw new Error("The skill's frontmatter needs a description: the agent picks skills by it.");
    const existing = this.list().find((s) => s.name === slug || s.name === fm.name);
    if (existing?.source === "built-in") throw new Error(`"${slug}" is a built-in skill already.`);
    if (existing && !o.replace) throw new Error(`A skill named "${slug}" is added already: remove it first to replace it.`);
    const folder = path.join(this.added, slug);
    fs.mkdirSync(folder, { recursive: true });
    // name normalised to the folder; where it came from kept in the frontmatter.
    const body = text.replace(/^---\r?\n([\s\S]*?)\r?\n---/, (_m, head: string) => {
      const lines = head.split(/\r?\n/).filter((l) => !/^(name|lc-origin):/.test(l));
      return `---\nname: ${slug}\nlc-origin: "${origin.replace(/["\r\n]/g, "").slice(0, 300)}"\n${lines.join("\n")}\n---`;
    });
    fs.writeFileSync(path.join(folder, "SKILL.md"), body, "utf8");
    return this.list().find((s) => s.name === slug)!;
  }

  /** Removes an added skill (built-in ones are switched off instead). */
  remove(name: string): void {
    const skill = this.list().find((s) => s.name === name);
    if (!skill) throw new Error(`No skill named "${name}".`);
    if (skill.source !== "added") throw new Error(`"${name}" is built in: switch it off instead.`);
    fs.rmSync(skill.folder, { recursive: true, force: true });
  }
}
