/**
 * House styles, AI settings and the reference tools (houseStyle.ts, reference.ts), with a fake study (no browser):
 * learning a style from pages, one default, a site's own style, skills switched off, and the clone guard.
 * Run:  node --import tsx test/house-style.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

process.env.LC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lc-style-"));
const { HouseStyles, referenceTools, houseStylePrompt, hostOf } = await import("../src/houseStyle.js");
const { styleRules } = await import("../src/reference.js");
const { Skills } = await import("../src/skills.js");

let passed = 0;
const ok = (name: string) => { passed++; console.log("  ✓ " + name); };

const profile = (url: string, purpose = "style"): any => ({
  ok: true, url, title: "Stay", description: "", via: "browser",
  stack: { cms: "wordpress", builder: "custom theme", theme: "stay", plugins: ["contact-form-7"] },
  motion: { libraries: [], sliders: ["Swiper"], entranceAnimations: 0, cssAnimations: 2, videos: 1, smoothScroll: false },
  type: { headingFont: "Switzer", bodyFont: "Switzer", accentFonts: ["Angelface"],
    h1: null, h2: { family: "Switzer", size: "60px", weight: "700", transform: "uppercase", letterSpacing: "normal", lineHeight: "60px" }, h3: null,
    body: { family: "Switzer", size: "18px", weight: "300", transform: "none", letterSpacing: "normal", lineHeight: "27px" } },
  colors: { background: "#ffffff", text: "#171819", accents: ["#ef4b25", "#f9aa1a"], ranked: [{ hex: "#ffffff", share: 49 }, { hex: "#f9aa1a", share: 20 }] },
  shape: { radii: ["40px"], button: { background: "#ef4b25", color: "#ffffff", radius: "50px", padding: "", font: "Switzer 16px/500", transform: "uppercase", border: "none" }, container: 1366, sectionPadding: 90 },
  signatures: ["two-tone headings (an accent-coloured word)", "video hero"],
  sections: [{ index: 0, heading: "Feels like home", text: purpose === "clone" ? "Feels like home. Full text of the hero." : "Feels like home", images: 2, background: "#000000", dark: true, height: 900 }],
  nav: [], weight: { scripts: 30, stylesheets: 9, requests: 100, transferKB: 4000 }, problems: ["no H1 on the page"], screenshotId: "shot_test1",
  ...(purpose === "clone" ? { images: [{ src: url + "hero.jpg", alt: "", width: 1600, height: 900, section: 0 }] } : {}),
});
const calls: { url: string; purpose: string }[] = [];
const study = async (url: string, purpose: any = "style") => { calls.push({ url, purpose }); if (/broken/.test(url)) throw new Error("timeout"); return profile(url, purpose); };

const styles = new HouseStyles();

// ---- rules are concrete
const rules = styleRules([profile("https://stay.example/")], "Stay");
assert.match(rules, /Switzer 60px\/700 uppercase/);
assert.match(rules, /Angelface/);
assert.match(rules, /#ef4b25/);
assert.match(rules, /radius 50px/);
assert.match(rules, /lc-reveal/);
ok("style rules name the exact fonts, sizes, colours and button");

// ---- learn: one style from several pages, failures reported, first style is the default
const learned = await styles.learn(["https://stay.example/", "https://broken.example/", "https://stay.example/"], { name: "Company", study });
assert.equal(learned.profiles.length, 1);
assert.equal(learned.failed.length, 1);
assert.equal(calls.length, 2, "duplicates are studied once");
assert.equal(learned.style.isDefault, true);
assert.equal(learned.style.sources[0].screenshotId, "shot_test1");
ok("learn studies each page once, keeps going past a broken one, first style becomes the default");

await assert.rejects(() => styles.learn(["https://broken.example/"], { study }), /None of the pages could be read/);
ok("learn with nothing readable fails clearly and saves nothing");
assert.equal(styles.list().length, 1);

// ---- one default; a site's own style wins for that site
const other = styles.save({ name: "Bold", rules: "Use black and lime.", isDefault: true });
assert.equal(styles.list().filter((s) => s.isDefault).length, 1);
assert.equal(styles.forSite("site_x")!.id, other.id);
styles.save({ id: learned.style.id, name: "Company", rules: learned.style.rules, siteIds: ["site_a"] });
assert.equal(styles.forSite("site_a")!.id, learned.style.id);
assert.equal(styles.forSite("site_b")!.id, other.id);
styles.save({ id: other.id, name: "Bold", rules: "Use black and lime.", siteIds: ["site_a"] });
assert.equal(styles.get(learned.style.id)!.siteIds!.length, 0, "a site has one style");
ok("one default at a time; a site's own style wins; a site moves between styles");

const prompt = houseStylePrompt(styles.forSite("site_zzz"));
assert.match(prompt, /^HOUSE STYLE "Bold"/);
assert.equal(houseStylePrompt(undefined), "");
ok("the prompt section carries the style's name and rules");

// ---- settings
const set = styles.saveSettings({ ownedDomains: ["https://www.Project-In-Progress.com/x", "not a domain", "stayflh.com"], disabledSkills: ["wp-divi", "bad name!"], motion: { level: "subtle", smoothScroll: true } });
assert.deepEqual(set.ownedDomains, ["project-in-progress.com", "stayflh.com"]);
assert.deepEqual(set.disabledSkills, ["wp-divi"]);
assert.deepEqual(set.motion, { level: "subtle", smoothScroll: true });
assert.equal(styles.saveSettings({ motion: { level: "wild" as any, smoothScroll: false } }).motion.level, "subtle");
ok("settings clean the domains and skill names; an unknown motion level is ignored");
assert.equal(hostOf("example"), null);

// ---- clone guard
assert.equal(styles.mayClone("https://staging.project-in-progress.com/stayflh/"), true);
assert.equal(styles.mayClone("https://scrolltide.example/"), false);
assert.equal(styles.mayClone("https://client.example/about", ["https://client.example"]), true);
assert.equal(styles.mayClone("https://evilproject-in-progress.com/"), false, "a suffix that is not a subdomain does not count");
ok("clone is allowed for owned domains, their subdomains and connected sites only");

const tools: any = referenceTools({ styles, connectedUrls: () => [], study });
const own = await tools.study_reference.execute({ url: "https://staging.project-in-progress.com/stayflh/", purpose: "clone" }, {} as any);
assert.equal(own.purpose, "clone");
assert.ok(own.images?.length && /Full text/.test(own.sections[0].text));
assert.equal(own.imageForModel, "shot_test1");
assert.equal(own.screenshotId, undefined);
const theirs = await tools.study_reference.execute({ url: "https://scrolltide.example/", purpose: "clone" }, {} as any);
assert.equal(theirs.purpose, "style");
assert.equal(calls.at(-1)!.purpose, "style", "someone else's site is studied for style only");
assert.match(theirs.note, /not one of the team's domains/);
ok("study_reference clones the team's own site and falls back to style-only for anyone else's");

const saved = await tools.save_house_style.execute({ name: "From chat", rules: "Headings Switzer 60px uppercase, accent #ef4b25, buttons pill.", sourceUrls: [], makeDefault: false }, {} as any);
assert.equal(saved.ok, true);
assert.equal(styles.get(saved.id)!.isDefault, false);
ok("save_house_style saves without taking the default");

// ---- skills switched off
const skills = new Skills();
const names = skills.list().map((s) => s.name);
assert.ok(names.includes("wp-divi"));
assert.ok(!skills.catalogue(["wp-divi"]).includes("- wp-divi:"));
assert.throws(() => skills.load("wp-divi", undefined, ["wp-divi"]), /switched off/);
ok("a skill switched off leaves the catalogue and cannot be loaded");

console.log(`\nHouse style: ${passed} checks passed`);
