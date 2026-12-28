import assert from "node:assert/strict";
import { Skills } from "../src/skills.js";
import { suggestHero } from "../src/design/heroMotion.js";
import { validatePlan, renderPlan } from "../src/design/plan.js";

assert(new Skills().list().some(s => s.name === "motion-director"));
const slots = { title: "Light in winter" };
for (const motion of ["image-reveal", "parallax"]) {
  const plan = { title: slots.title, sections: [{ type: "hero", motion, slots }] };
  assert(validatePlan(plan, { motionLevel: "expressive" }).errors.some(e => e.rule === "motion-target"));
}
for (const level of ["off", "subtle", "standard", "expressive"] as const) {
  for (const media of [undefined, { url: "https://example.org/light.jpg", alt: "Winter light" }]) {
    const choice = suggestHero(slots.title, !!media, level);
    const plan = { title: slots.title, sections: [{ type: "hero", ...choice, slots: { ...slots, media } }] };
    assert.deepEqual(validatePlan(plan, { motionLevel: level }).errors, []);
    const markup = renderPlan(plan).markup;
    if (level === "standard") assert(markup.includes(media ? "lc-image-reveal" : "lc-split-text"));
  }
}
assert.equal(suggestHero("A much longer title for the winter collection", false, "standard").motion, "fade-up");
