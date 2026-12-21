# Hostinger hPanel: design notes for Livecrafts

Measured in hPanel (hpanel.hostinger.com, signed in) on 2026-12-21: Home, Websites, a site's Dashboard, Analytics,
Page Speed, Domains. Values are computed styles at 1920 px wide. What we took is in `web/src/hostinger.css`.

## Frame ("uplift" layout)
- The whole window is navy `#110c29`. A 64 px navy top bar runs full width (logo, promo pill, bell with a pink
  `#d63163` count, account).
- Below it, sidebar + content sit on one rounded **sheet** inset 8 px from the left, right and bottom edges:
  sidebar `#e9e9ec` with radius `24px 0 0 24px`, content `#f5f5f6` with radius `0 24px 24px 0`.
- Content padding `32px 32px 40px`; the page column is centred, about 1110 px wide.
- A floating "Ask or search anything" bar (pill, 496 x 64, mic + send) sits at the bottom centre on every page.

## Sidebar
- Top: "Ask Agent" pill, 44 px tall, `rgba(255,255,255,.75)`, radius 999, agent avatar on the left.
- Items 36 px, radius 12, padding `8px 12px 8px 14px`, 14 px regular, 20 px outline icons, text `#18181a`.
  Active item = **white pill**, no colour. Sub-items are indented under the open parent.
- Group labels ("Hostinger apps", "Marketing", "Dev tools"): 14 px regular, with a fold chevron.
- Badges like "Beta": violet text `#673de6`, 12 px / 600.
- Inside a site, the sidebar switches to that site: "← Websites", a site switcher with search, then the site's
  sections (Dashboard, WordPress, Performance, Analytics, Security, Domains, Files, Databases, Advanced).

## Type (DM Sans everywhere)
- Text `#18181a`, secondary `#58585e`. Body 14/24.
- Page title 24/32 **regular (400)**; Home greeting 32/40 regular. Section heading 20/28 medium.
  Card titles 18/26 regular. Meta 12/16 medium in the secondary colour. Headings are never bold.

## Surfaces
- Cards: white, radius 24, `1px solid rgba(0,0,0,.1)`, no shadow (lists, toolbars, plan groups).
- Feature cards (checklist, "Your business"): radius 32, no border, soft shadow
  `0 12px 48px -16px rgba(0,0,0,.05), 0 4px 16px -8px rgba(0,0,0,.05)`, padding 12.
- Rows inside a card: `#f5f5f6`, radius 12, 56 px tall, 8 px apart (checklist); list rows: white, radius 24,
  `inset 0 0 0 1px rgba(0,0,0,.05)`, 72 px.
- Banners: white with `1px solid rgba(0,0,0,.05)`, radius 24, shadow `0 2px 6px rgba(0,0,0,.1)`, a tinted wash
  (amber for limits, violet for offers), an icon tile on the left, actions on the right.

## Controls
- Buttons 32 px, radius 12, padding `6px 12px`, 14 px **bold**. Variants: primary violet `#673de6`; dark
  `#18181a` (strong secondary, e.g. "Add services", "Upgrade plan", "Scan website"); outline-neutral (white +
  `0 0 0 1px rgba(0,0,0,.1)`); semi-light (`#f5f5f6`); warning `#ffbf1a` with dark text. Icon buttons 32 x 32.
- Segmented control: track `rgba(0,0,0,.05)`, radius 12, padding 2; selected = white, radius 10,
  `0 2px 6px rgba(0,0,0,.1)` + inset hairline; labels 12 px / 600.
- Inputs 32 px, radius 12, hairline ring `0 0 0 1px rgba(0,0,0,.1)`, 4 px focus ring.
- Status: coloured icon + coloured text with no fill ("Not connected" in amber with a clock), or a small grey
  pill ("Optional"). Errors on a site tile: a red icon button on the thumbnail.

## Patterns worth copying
- **Websites list**: a toolbar card (Your / Shared segmented, search, tag + star filters, list/grid toggle), then a
  group card per plan with a usage meter and a primary "Add website", a limits banner, a 4-up tile grid and
  pagination. Tile = white card radius 24, padding 6; picture inset with radius 16 and a hairline; name 14 px,
  meta "WordPress · Created 2026-10-08". On hover: "Preview" + star over the picture, a footer with quick icons
  and "Manage site".
- **Site dashboard**: breadcrumb "Websites › Dashboard", title, actions on the right. Main column: an overview
  card (site link + "WP Admin", banners, three KPIs with sparklines: Visitors, Errors, Plan resources), a "Site
  health" card (label grid: versions, updates, backups, malware, cache as chips, plus an "Action needed" badge),
  AI traffic, and **Next steps** (progress bar "2/7 completed", a banner "Hand these steps to Claude Code" with
  Send / copy, then checklist rows that expand to one action, "Optional" tags). Right column: a sticky info card
  with the site picture and key/value rows (Domain, Email + "Set up", Database + "phpMyAdmin", Access, Created,
  Plan) each with a small action.
- **Analytics**: time range as a segmented control in the header, KPI tiles that act as chart tabs (selected one
  gets a dark outline), a violet area chart, "Top traffic" tables with bar-filled rows.
- **Domains**: a table card with a header row, chip for connected services, outline buttons at the row end.
- **Home**: greeting, a "Get your business up and running" checklist, then "Your business" grouped by domain.

## Not taken (yet)
- The floating "Ask or search anything" bar: Livecrafts' composer cannot take a draft from the shell yet.
- The site-level sidebar: our chat page already plays that role.
