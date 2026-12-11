---
name: motion
description: "Use when adding scroll animation or motion to a page or a new site: the Livecrafts motion classes (lc-reveal, lc-stagger, lc-split-text, lc-image-reveal, lc-parallax, lc-scrub-*, lc-pin, lc-marquee, lc-counter), how to choreograph 2-3 signature moments, and the rules that keep it fast and accessible."
---

# Motion that feels designed

Livecrafts motion (plugin 1.5+, `set_motion`) animates by CSS class. It works in block markup (`className`), Elementor ("CSS Classes"), Divi and theme templates. About 4 KB; transform and opacity only; visitors who ask for reduced motion see everything in place; nothing is hidden if JavaScript fails.

## The classes
| Class | What it does | Options |
|---|---|---|
| `lc-reveal` | fades and rises in once, when scrolled into view | `data-lc-from="up|down|left|right|zoom|fade"`, `data-lc-delay="0.2"` |
| `lc-stagger` | its children reveal one after another | on a grid, row or list |
| `lc-split-text` | each word rises out of a mask | headings only, short ones |
| `lc-image-reveal` | the frame opens while the picture settles | on the image wrapper (figure) |
| `lc-parallax` | moves slower/faster than the page | `data-lc-speed="0.2"` (negative = other way) |
| `lc-scrub-scale` / `lc-scrub-x` / `lc-scrub-fade` | tied to scroll position | `--lc-shift` for scrub-x |
| `lc-pin` > `lc-pin-inner` > `lc-pin-x` | section holds still; its row scrolls sideways | `style="--lc-pin-length:300vh"` |
| `lc-marquee` | a row that runs by itself | `data-lc-speed="30"` (seconds), `data-lc-direction="right"` |
| `lc-counter` | a number counts up once | keeps the text around the number ("16+ years") |
Strength for the whole site: `set_motion` level subtle | standard | expressive. Smooth scrolling (Lenis) only for image-led, slow-paced sites.

## Choreography
1. Decide the 2-3 signature moments per page first (e.g. split-text hero heading, a pinned horizontal gallery of rooms, a partner marquee). Everything else gets at most `lc-reveal` or `lc-stagger`.
2. One direction of travel per page (things rise). Left/right only for paired layouts (image left, text right).
3. Hero: heading `lc-split-text`, sub-text `lc-reveal` with `data-lc-delay="0.3"`, button `data-lc-delay="0.45"`. Background video or image may get `lc-parallax` 0.15.
4. Grids: `lc-stagger` on the grid, never `lc-reveal` on each card.
5. Big statement rows: `lc-scrub-x` on one huge line of text; watermark text `lc-parallax` -0.2.
6. Numbers: `lc-counter` only for real numbers.

## Never
- Motion on body text paragraphs one by one, on navigation, forms, or anything people read while it moves.
- More than one pinned section per page; pins on mobile longer than 200vh.
- Animating width, height, top/left, box-shadow or filters in custom CSS; carousels/sliders for content people must read.
- Adding GSAP, AOS, WOW or slider plugins: the classes above cover it.
