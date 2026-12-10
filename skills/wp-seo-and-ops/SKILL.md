---
name: wp-seo-and-ops
description: "Use for WordPress SEO (Yoast SEO, Rank Math, meta titles/descriptions, OpenGraph, XML sitemaps, schema JSON-LD, 301 redirects) and site operations (debug.log inspection, PHP error recovery, caching, security hardening)."
---

# WordPress SEO & Site Operations

## 1. SEO Plugins (Yoast & Rank Math)
- Inspect post meta via `read_meta` before updating SEO fields:
  - **Yoast SEO**: `_yoast_wpseo_title`, `_yoast_wpseo_metadesc`, `_yoast_wpseo_focuskw`, `_yoast_wpseo_canonical`
  - **Rank Math**: `rank_math_title`, `rank_math_description`, `rank_math_focus_keyword`, `rank_math_canonical_url`
- Verify rendered `<title>`, `<meta name="description">`, `og:image`, and JSON-LD schema with `read_page` or `browser_eval`.

## 2. Debugging & Recovery
- If a page returns 500 or white screen after a change, inspect `wp-content/debug.log` via `read_file` or run `wp_cli` (`plugin list`, `theme status`, `cache flush`).
- Check permalink/rewrite issues with `wp_cli` (`rewrite flush --hard`) or `wp_option_get` (`permalink_structure`).
- After CSS/builder updates, flush Elementor CSS (`wp_cli` `elementor flush_css`) and page caches so changes appear immediately.
