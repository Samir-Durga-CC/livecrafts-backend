---
name: build-site
description: "Use when building a whole WordPress site from scratch, in build mode: the order of work, the block theme file set, theme.json tokens, pages from patterns, and the quality gate to pass before calling it done."
---

# Build a site from scratch

For a single-page clone, follow the clone skill instead of the theme workflow below.

## 1. Understand what to build
- `study_reference(url, purpose)` on every reference. `clone` in study_reference is limited to connected or listed domains. For explicit page replication load the clone skill and use clone_reference_page.
- Write a short plan in chat: pages (usually Home, About, Services/Products, one detail page, Contact), the sections of each page in order, the 2-3 signature moments (e.g. split-text hero, pinned horizontal gallery, marquee of partners), and what changes from the reference ("small tweaks" = keep structure and style, change what the person named).
- Ask only what you cannot decide: brand name, the tweaks, real contact details. Never invent addresses, phone numbers, prices, testimonials or awards.

## 2. The theme (one build_theme call, then small additions)
A block theme, named after the site (slug like `stayflh-2026`). Files:
- `style.css`: header only plus a few rules theme.json cannot express.
- `theme.json` (version 3): `settings.color.palette` (base, contrast, accent, accent-2, surface, muted - from the reference, exact hex), `settings.typography.fontFamilies` with `fontFace` (self-hosted woff2 in `assets/fonts/`, or the reference's Google font), `fontSizes` with `fluid` min/max (display 56-96px, h2 36-64px, h3 22-32px, body 16-19px), `settings.spacing.spacingSizes` (a 6-step scale), `layout.contentSize` 760px / `wideSize` = the reference container (e.g. 1320px). `styles.elements` for h1-h6, link, button (radius, uppercase, padding from the reference), `styles.blocks` for core/button, core/navigation, core/quote.
- `templates/`: index.html, front-page.html, page.html, single.html, archive.html, 404.html, search.html.
- `parts/`: header.html (logo/site title, navigation, one CTA button), footer.html (columns, contact, social, legal line).
- `patterns/`: one PHP file per section type (`hero-video.php`, `intro-two-tone.php`, `amenities-cards.php`, `partners-marquee.php`, `testimonials.php`, `cta-band.php`, `contact-split.php`...). Header comment: Title, Slug (`theme-slug/hero-video`), Categories, Block Types if relevant. Content is block markup with the motion classes in `className`.
- `functions.php`: only `wp_enqueue_style` for assets/css/theme.css and `register_block_pattern_category`. No plugins' work, no inline JS.
- `assets/css/theme.css`: watermark text, outline type, masks, hover states, the few things blocks cannot style.
Activate it with the first call (`activate: true`). Later changes: `build_theme` with `replace: true` (whole files) or edit_file for small fixes.

## 3. Pages
- `create_page` per page with block markup that uses the theme's patterns (`<!-- wp:pattern {"slug":"theme-slug/hero-video"} /-->`) or the same markup inline when the page needs different text.
- Images: `upload_media_from_url` for the team's own images (clone) or `generate_image` with one consistent art direction; real alt text on every image.
- `deploy_site` to publish, then `site_settings` (title, tagline, home page), `set_navigation` (put the returned block in parts/header.html), `set_motion` (standard unless the house style says otherwise).

## 4. Quality gate (all must pass; report each)
1. Every page loads (screenshot_page desktop and mobile), no PHP notice, no layout overflow, no text over unreadable backgrounds.
2. One H1 per page, headings in order, `<title>` and meta description set, alt text on images, links have discernible text.
3. Contrast at least 4.5:1 for body text, 3:1 for large text; focus visible; tap targets at least 44px on mobile.
4. Type and colour match the plan exactly (fonts, sizes, accent use); no default theme colours left; no lorem ipsum, no "Sample Page", no "Hello world".
5. Motion: 2-3 signature moments per page, the rest calm; everything readable with reduced motion; no motion on text people need to read while it moves.
6. Speed: pagespeed_report on the home page - mobile performance at least 80, LCP image preloaded or not lazy, no unused heavy libraries.
7. Navigation works, the contact form (if any) has labels, 404 page exists, footer has the legal line.
Fix and check again before saying it is done. Then summarise: pages, what changed from the reference, what the person must still supply.
