---
name: house-style
description: "Use when designing pages, sections or whole sites: the studio's design language learned from its own sites (Bowman, Stayflh, Real Bites, Aeromatic) - type, colour, layout and signature moves, plus the mistakes those sites make that new work must not repeat."
---

# The studio's house style

The saved House style in the instructions (AI → House style) wins when it is more specific. This skill explains the thinking behind it.

## Type
- Display headings are big and confident: 56-72px on desktop (fluid down to 34-40px on phones), bold 700, often UPPERCASE with normal or slightly tight tracking.
- One accent word in a handwritten script (Stayflh uses Angelface) placed over or beside the heading, in the accent colour, slightly rotated or overlapping. Once per section at most, never in body text.
- Two-tone headings: the key words in the accent colour ("Everything you need, **already taken care of**").
- Body text is light (300-400) and generous: 18-24px on large screens with 1.4-1.6 line height. One sans family for everything except the script accent (Switzer, Inter Tight, Manrope-like grotesques).

## Colour
- A calm base (white, off-white #fffaf3-like, or near-black) and ONE strong accent (Stayflh: orange-red #ef4b25 with a warm yellow #f9aa1a band). A second accent only as a large surface band, never as another button colour.
- Text near-black (#171819), not pure black on white.
- Accent fills whole bands now and then (a yellow section behind cards) - colour as a surface, not sprinkled on every element.

## Layout and imagery
- Image-led: video heroes with a dark overlay and centred heading, photos in large rounded cards (radius 20-40px), masked or sliced images, floating cut-out products (Real Bites, Aeromatic).
- Oversized outline or watermark text behind a section (120px+, stroked, low contrast).
- Cards with real photos and a short label beat icon grids. Pill buttons (radius 50px) in the accent with an arrow in a circle.
- Wide containers (1320-1366px), section padding around 90px, generous gaps.
- Partner logos in a marquee or a white-card row; testimonials on a coloured band with large quote marks.

## What the studio's sites get wrong (never repeat)
- Empty `<title>` (Real Bites, Aeromatic staging) and no H1 on the home page (Stayflh): always one H1, a title and a meta description.
- 60+ images without alt text: every image gets real alt text.
- 100+ scripts and Revolution Slider (Real Bites): no slider plugins; one hero, CSS/Livecrafts motion.
- 4 MB home pages: compress images (webp/avif, 1600px max for full-width), lazy-load below the fold, preload the hero.
- Broken CSS on a staging copy: check the built pages actually load their styles.

## Building
Custom block theme first (theme.json tokens = this style). Elementor only when the client must edit layouts themselves; then use Elementor globals for these colours and fonts and the lc- motion classes in "CSS Classes".
