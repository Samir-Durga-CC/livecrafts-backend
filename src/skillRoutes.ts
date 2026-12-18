import type { RouteContext } from "./adminRoutes.js";
import { isStaff } from "./auth.js";
import { houseStyles } from "./houseStyle.js";
import { assertPublic } from "./net.js";
import { Skills } from "./skills.js";

/**
 * Skills (Settings › Skills): the agent's SKILL.md guides.
 *   GET    /skills                     { skills: [{ name, description, source, origin, files, on }] }  everyone signed in
 *   POST   /skills                     { url } or { text }  add one (owners and developers)
 *   POST   /skills/:name/switch        { on }  switch a skill on or off for the agent
 *   DELETE /skills/:name               remove an added skill (built-in ones are switched off instead)
 * A URL may be a GitHub page of a SKILL.md or its folder: it is read from raw.githubusercontent.com.
 */

const MAX = 60_000;

/** github.com/<o>/<r>/blob|tree/<ref>/<path> -> the raw SKILL.md address. Other addresses are used as they are. */
export function skillRawUrl(input: string): URL {
  let u: URL;
  try { u = new URL(input.trim()); } catch { throw new Error("That is not a web address."); }
  if (u.protocol !== "https:") throw new Error("Use an https:// address.");
  const gh = u.hostname === "github.com" && u.pathname.match(/^\/([^/]+)\/([^/]+)\/(blob|tree)\/([^/]+)\/?(.*)$/);
  if (gh) {
    const [, owner, repo, kind, ref, rest] = gh;
    let p = rest.replace(/\/$/, "");
    if (kind === "tree" || !/\.md$/i.test(p)) p = (p ? p + "/" : "") + "SKILL.md";
    return new URL(`https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${p}`);
  }
  return u;
}

export async function fetchSkillText(input: string, f: typeof fetch = fetch, check = assertPublic): Promise<{ text: string; url: string }> {
  let u = skillRawUrl(input);
  for (let hop = 0; hop < 4; hop++) {
    await check(u);
    const res = await f(u, { redirect: "manual", signal: AbortSignal.timeout(15_000), headers: { "User-Agent": "Livecrafts (skill import)", Accept: "text/markdown, text/plain, */*" } });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) { u = new URL(res.headers.get("location")!, u); continue; }
    if (res.status === 404) throw new Error("No SKILL.md at that address. Link the skill's folder or its SKILL.md file.");
    if (!res.ok) throw new Error(`That address answered HTTP ${res.status}.`);
    const text = await res.text();
    if (text.length > MAX) throw new Error("That SKILL.md is too long (60,000 characters at most).");
    if (/^\s*<(!doctype|html)/i.test(text)) throw new Error("That address is a web page, not a SKILL.md. Link the file itself (on GitHub, the skill's folder works).");
    return { text, url: u.toString() };
  }
  throw new Error("Too many redirects.");
}

export function skillsView(skills = new Skills()) {
  const off = houseStyles.settings().disabledSkills;
  return skills.list().map((s) => ({ name: s.name, description: s.description, source: s.source, origin: s.origin ?? null, files: s.files.length, on: !off.includes(s.name) }));
}

export async function handleSkillRoutes(c: RouteContext, o: { skills?: Skills; fetchImpl?: typeof fetch; check?: typeof assertPublic } = {}): Promise<boolean> {
  const { res, url, route, caller, send, readJson } = c;
  if (!/^\/skills(\/|$)/.test(url.pathname)) return false;
  const skills = o.skills ?? new Skills();
  if (route === "GET /skills") return send(res, 200, { skills: skillsView(skills) }), true;
  if (!isStaff(caller)) return send(res, 403, { error: "Only owners and developers change skills." }), true;
  try {
    if (route === "POST /skills") {
      const b = await readJson(c.req).catch(() => ({}));
      let text = typeof b.text === "string" ? b.text : "";
      let origin = "pasted";
      if (!text.trim()) {
        if (typeof b.url !== "string" || !b.url.trim()) return send(res, 400, { error: "Give a link to a SKILL.md, or paste its text." }), true;
        const got = await fetchSkillText(b.url, o.fetchImpl, o.check);
        text = got.text; origin = got.url;
      }
      const added = skills.add(text, origin);
      return send(res, 200, { added: added.name, skills: skillsView(skills) }), true;
    }
    const m = url.pathname.match(/^\/skills\/([\w.-]{1,80})(\/switch)?$/);
    if (m && c.req.method === "POST" && m[2]) {
      const b = await readJson(c.req).catch(() => ({}));
      if (!skills.list().some((s) => s.name === m[1])) return send(res, 404, { error: `No skill named "${m[1]}".` }), true;
      const off = new Set(houseStyles.settings().disabledSkills);
      if (b.on === false) off.add(m[1]); else off.delete(m[1]);
      houseStyles.saveSettings({ disabledSkills: [...off] });
      return send(res, 200, { skills: skillsView(skills) }), true;
    }
    if (m && c.req.method === "DELETE" && !m[2]) {
      skills.remove(m[1]);
      const off = houseStyles.settings().disabledSkills;
      if (off.includes(m[1])) houseStyles.saveSettings({ disabledSkills: off.filter((n) => n !== m[1]) });
      return send(res, 200, { skills: skillsView(skills) }), true;
    }
  } catch (e) {
    return send(res, 400, { error: (e as Error).message }), true;
  }
  return send(res, 404, { error: "Not found" }), true;
}
