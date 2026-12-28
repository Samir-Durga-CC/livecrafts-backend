import type { MotionLevel } from "./tokens.js";

// Input media must already be approved and usable at the target crop.
export function suggestHero(title: string, hasMedia: boolean, level: MotionLevel) {
  const variant = hasMedia ? "split" : "centered";
  const short = title.trim().split(/\s+/).length <= 6 && title.length <= 48;
  const motion = level === "off" ? "none" : level === "subtle" ? "fade-up"
    : hasMedia ? "image-reveal" : short ? "split-heading" : "fade-up";
  return { variant, motion };
}
