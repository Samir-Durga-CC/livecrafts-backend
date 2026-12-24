# Web UI guide (Livecrafts)

The app (`/`, `/autopilot`, `/tasks`, `/support`, `/library`, `/admin`, `/model-usage`) and the WordPress widget
(`?embed=1`, inside an iframe on the live site) share one design system. Read this before writing or reviewing UI.

- **ui-sdk** gives the behaviour of every interactive part (tabs, menus, dialogs, popovers, switch, checkbox,
  segmented control, tooltip, toast). Read `node_modules/@ui-sdk/react/docs/llms.txt`, then only the component pages
  you use. Import each from its own entry (`@ui-sdk/react/tabs`), never the package root. Never hand-roll a
  `role="tablist|menu|dialog|switch|listbox"` element.
- The look comes from our CSS: tokens in `src/theme.css`, shared parts in `src/ui.css`. Style ui-sdk parts through
  `data-slot` and state attributes (`[data-selected]`, `[data-open]`, `[data-starting-style]`).
- Presentation only, unless asked: don't change data fetching, API calls, routes, state logic or copy that states
  facts about the backend.

## Visual system

**Look (2026-12-21)** - a navy frame with the DORA brand (reference: `../docs/design-reference.md`):
the window is navy (`--navy`) with a 64px top bar; the sidebar (`--side`, grey) and the page (`--bg`, pale) sit on one
sheet inset 8px from the edges with 24px outer corners. The active nav item is a white pill with a violet icon.
Headings are regular/medium weight, never bold. Buttons 32px, radius 12, bold; cards radius 24 with a hairline and no
shadow; one feature card per page may be radius 32 with `--shadow-soft` (the Websites "Next steps"). Segmented =
grey track with a white pill. The overrides live in `src/look.css`, loaded after the older sheets (then only
`websites.css`, the Websites site cards, and `central.css`, DORA's drawer, bar and a site's side panel); polish.css uses
`.lc-app:not(.route-chat…)` selectors, so rules that must beat it repeat that selector.

**Palette** - graphite neutrals with one brand hue: **DORA violet** (`--primary`, `#5b3ff5` light, `#9b8aff` dark),
and the DORA gradient `--grad` (blue `#1769ff` → violet `#6547ff` → purple `#a243ff`) on primary buttons, the
New session button and the logo mark only. Violet is the primary action and the one thing switched on (Comment mode, Auto-approve, the count on
"Review changes"); everything else is graphite, and colour beyond violet means state, never decoration. Every token is `light-dark(light, dark)`; the theme follows the OS and
`[data-theme]` on `<html>` pins it (`setTheme()`, stored as `lc_theme`; `applyTheme()` runs before the first render).

| Use | Token |
|---|---|
| Canvas · card / dialog · well, table head · hover fill | `--bg` · `--surface` · `--inset` · `--hover` |
| Text: primary · body · muted · faint (large text, icons) | `--fg` · `--fg-2` · `--fg-3` · `--fg-4` |
| Lines: default · inputs and hover | `--line` · `--line-strong` |
| Primary action, and what is switched on (violet) | `--primary` `--primary-hover` `--primary-ink` · soft fill `--primary-soft` |
| The selected thing · its soft fill and line · focus ring | `--accent` · `--accent-soft` `--accent-line` · `--ring` |
| State: **blue working**, **amber needs you**, **green done**, **red failed** | `--info` `--warning` `--success` `--danger`, each with `-bg` and `-line` |
| Live | `--signal` (`.live-dot`) |

Gradient only through `--grad` on the parts named above; no gradient text, glow or glass. The old names (`--text`, `--muted`, `--card`, `--ok`, `--bad`,
`--accent` as a hue…) are bridged in `theme.css` so the older screens still render; don't use them in new code.

**Type** - DM Sans (`--sans`, and `--display` for titles and big numbers), JetBrains Mono (`--mono`, `.mono`)
for code, addresses and ids. Weights 400/500/600; titles 500, buttons 700. Body 13-14px, labels 12.5px. Labels, menu group
labels and eyebrows are sentence case, never tracked capitals. Every number that can change gets `.num` (tabular figures). Page titles come from `PageHeader` (24-30px, 500).

**Shape** - a scale, not one value: `--r-xs` 4 · `--r-sm` 8 · `--r-md` 12 · `--r-lg` 24 · `--r-xl` 24
(in `look.css`: badges 8, buttons and inputs 12, cards, tables and dialogs 24). Cards: a `--line` hairline
on `--surface`, no shadow; floating layers use `--shadow-pop`; clickable cards lift to `--shadow-card-hover`.

**Icons** - one family: `Lu` in `src/icons.tsx` (Lucide's outline set, ISC licence, stroke 1.75) for navigation, page
headers, stat-tile labels and actions; the older `Icon` set (stroke 1.8, the same grid) stays where it is. Add a
missing icon to `Lu` by copying its Lucide path, never a second icon library. A website without a picture shows
`SiteGlyph` (its initial on a tile), never an invented logo.

**Signature** - `.viewfinder` draws camera-framing corners. On empty-state icons, media frames and at most one hero
element per page. Don't scatter it.

**Motion** - colour and border changes 150ms (`--dur-fast`); entrances 200-280ms (`--dur`, `--dur-slow`) with
`--ease-out` / `--ease-snap`. `.route-enter` on a page, `.anim-rise` + `style={{ "--i": n }}` to stagger a group (cap
about 10). Move only transform and opacity; never `transition: all`, never scale on hover. `prefers-reduced-motion`
is handled in `theme.css`; don't add motion outside it. One ambient animation per screen at most.

## Components (`src/components/ui`, import from `./components/ui`)

| Need | Use |
|---|---|
| Page title, eyebrow, description, actions | `PageHeader` - first thing on every page |
| Section title inside a page | `SectionHeading` |
| A figure (optionally clickable or with an explanation) | `StatTile` in a `.stats-row`; `tone` only for state |
| Share of a total · small progress | `ShareBar` · `MiniMeter` |
| Number that eases to its new value | `Num` |
| Empty, zero or "not for you" state | `EmptyState` (icon + title + one sentence + one action) |
| Loading | `Skeleton`, shaped like the final layout; `.spin` only in small spots |
| Status or tag | `Badge` (`default` `outline` `info` `warning` `success` `danger` `dark`) |
| Buttons | `.btn` (outline) + `primary` (gradient) / `dark` (strong secondary) / `ghost` / `danger` / `danger-solid` / `accent` (widget); `.sm`; icon-only buttons need `aria-label` |
| Fields | `.field` > `.field-label` + `.input` / `.textarea` / `.select-native` + `.field-hint` |
| A connected service in Settings (state, saved key, actions) | `ServiceCard` + `SecretField` in `components/HostingSettings.tsx`. A key box is `autoComplete="new-password"` with `data-lpignore`, or a password manager fills it and the sign-in is saved as the key |
| One of 2-6 options | `Segmented` |
| On/off setting | `Switch`, inside a `<label>` (`.switch-row` for a described one) |
| Independent yes/no | `Checkbox` - never a native checkbox |
| Hint on an icon button | `Tip` (plain text). To say why an action is unavailable, `blocked`, not `disabled` |
| Definition, formula, breakdown | `InfoPopover` |
| Sections of one view | ui-sdk `Tabs` + `TabsIndicator` (underline) |
| Actions on a thing | ui-sdk `Menu` |
| Modal task or form | `Modal` (title, description, body, footer). Older card markup: `DialogFrame` around `<form className="dialog">` |
| Details beside a list | `SidePanel` (from the right; full screen on phones) |
| Phone navigation | `Sheet` |
| "Are you sure?" | `if (!(await confirmAction({ title, description, confirmLabel, destructive }))) return;` - never `window.confirm`, `alert` or `prompt` |
| Notices | `toast("Saved")`, `toast.success`, `toast.error`, `toast(title, { action: { label: "Undo", onAction } })` |
| Date or date-time range | `DateTimeRangePicker` |
| Polling, media queries, tweens | `usePoll`, `useMediaQuery`, `useTween`, `reduceMotion` |

## Overlays

Every overlay is ui-sdk and opens in the browser's top layer, so they stack in the order they open: a confirm or a
menu opened inside a dialog lands on top of it, and its Cancel doesn't close the dialog underneath.

- `<UiRoot />` (toasts and the confirm host) is mounted once: by the app shell (`components/shell/Shell.tsx`) and by
  the widget (`toastAlign="center"`). `confirmAction` and `toast` do nothing without it. Pages don't mount their own.
- A dialog's content is a `popover="manual"` element. ui-sdk's layer resets `inset`, `width` and `margin`, so the
  position and size rules for `[data-slot="dialog-content"]` live in `theme.css`. Size cards inside `DialogFrame`
  against the viewport (`min(640px, calc(100vw - 32px))`), never as a percentage of the frame.
- First focus goes to `[data-autofocus]`, else the first field. React's `autoFocus` sets no attribute, so mark the
  field with `data-autofocus`.
- ui-sdk keeps a hidden native input beside each checkbox, switch and segmented control, positioned absolutely. A
  scroll area that holds one must be `position: relative` (`.thin-scroll`, `.modal-body` and `.side-body` are).
- Escape, the backdrop and focus return are handled: don't add your own key listeners or `stopPropagation` wrappers.

## Layout

- **One shell for every page** (`components/shell/`): `ShellProvider` loads what all pages share once and keeps it
  fresh (sites, chats, projects, background work, Automation's counts, who is signed in) - read it with `useShell()`
  instead of fetching your own copy. `Shell` draws the one sidebar (Websites, Automation, Tasks, Support, Library,
  Insights, the chat history as a tree - website › project › chats, a site's default project has no folder - with
  "All conversations" (Ctrl/Cmd K opens `/chats` with its search focused), Settings and the account), a fixed top
  bar and a fixed status line. The active item is a violet tint with a violet icon.
- **Routes are client-side** (`src/router.ts`): `/` is the Websites dashboard, `/` with chat params (`site`, `job`,
  `layout`…) or `/chat` is the chat, `/chats`, `/autopilot`, `/support`, `/tasks`, `/admin`, `/model-usage`,
  `/library` (tabs Templates, Components, Section usage: `?tab=components|sections`; `/templates` and
  `/section-usage` open their tab), `/runs/<taskId>?site=` (one Automation run). Plain `<a href>` links to these are caught and switch pages without a reload;
  `navigate(url)` does it from code. `?embed=1` loads the widget and `/components` the gallery, both outside the shell.
- A page renders `<AppShell active="…"><div className="page route-enter">…</div></AppShell>`: inside the shell that
  is only the scrolling area (`.app-scroll`); `.page.wide` for boards that need the full width. A page's own title
  and actions go in the top bar with `<HeaderSlot side="left|right">` (the chat puts its site switcher, title and
  actions there). Keep the address in step with `replaceUrl()`, not `history.replaceState`.
- **HTML websites** (`Site.kind === "web"`, no WordPress) are in the chat, projects, Tasks and Support: read
  `shell.allSites` there. `shell.sites` is WordPress only (Automation, Library, Settings' WordPress sites). For a web site
  hide wp-admin, plugins, blog posts and passwords; their preview has its own address (`previewToken().base`).
- **Automation runs are not chats.** A session the task board starts carries `origin` (`isRun(j)` in `types.ts` for
  Automation): it stays out of Chat history, the Chats page, the chat's background strip and the dashboard's chat
  approvals, and every link to it goes to its run page (`runHref()` in `router.ts`). `RunPage.tsx` reads like a CI run:
  websites on the left, then for one site its review panel (the chat's own approval card), steps with times, each
  step's log, the report. "Open as chat" is the only way into the session. Health follows a run on its site (a bar,
  the plugin it is updating, a reload when it finishes).
- **DORA's own conversations are not chats either.** The central agent (`scope: "workspace"`, `isCentral(j)`) lives
  in its drawer (`components/CentralAgent.tsx`, opened with `shell.openCentral()`); it stays out of Chat history, the
  Chats page, background work, dashboard lists and notifications. The threads it starts are normal chats with
  `parentJobId` and show everywhere.
- **Websites (`/`) has two tabs**: Overview (Today's brief, figures, Insights, Running now; real data only) and Websites
  (the cards and the DORA bar). DORA's drawer and a site's panel open only on the Websites tab, as a column attached to
  the page (split view, one line between them) whose width the person drags (`components/ChatResize.tsx`, `--chat-w`).
- **A site's side panel is that site's chats, not a second kind of chat** (`components/SitePanel.tsx`,
  `shell.openSitePanel()`): a site card, a "Review", a thread row on DORA's card, or the DORA bar with one website
  picked opens it beside Websites. It opens the chat waiting for an OK, else the running one, else today's latest,
  else a new one (`chatToOpen`); new chats go to the site's default project, as in the workspace. One panel at a time
  (DORA's drawer or a site's). Every chat composer has the mic (`dictate`), the model picker (`useModelChoice`, the
  workspace's `lc_model`), approval mode and context meter. DORA's mark is `Mark` from `components/shell/DoraMark.tsx`.
- **A report bar ends a page that sums something up** (`components/ReportBar.tsx`: Websites, Library tabs, Settings'
  WordPress sites, Automation): one sentence of real figures from the page's own data and at most two actions. No
  data, no bar.
- `PageHeader` first, then sections 24px apart. Cards 12px apart. Vary structure: a dominant block with smaller
  ones, not the same grid twice in a row.
- Every interactive element is a real `<button>` or `<a>` with a visible `:focus-visible` ring. Colour is never the
  only signal: pair it with text or an icon.
- Design every state: loading (skeleton), empty (`EmptyState`), error (a banner that says what to do), zero, and
  "not allowed for this role".
- Check at 1280px and 375px, light and dark.

## The widget (`src/widget`)

- It runs in an iframe on the customer's site, 360-420px wide, and talks to the page only through `postMessage`
  with the site's exact origin (`parent.ts`).
- The site's own colour arrives as `cfg.accent` and becomes `--w-accent` (plus `--accent`, `--accent-soft`,
  `--accent-line` on `.w-shell`). It marks identity and the current place: the avatar, the tab underline,
  `.btn.accent`. Everything else stays graphite.
- Touch first: under `@media (pointer: coarse)` every control is at least 44px tall.
- No browser dialogs inside the iframe: inline confirmations or `confirmAction`.
- Reused pages take a compact form (`<UsagePage siteId={…} compact />`).

## Files

`theme.css` (tokens, the ui-sdk layer import, ui-sdk part styles) → `styles.css`, `phase2.css` (older screens,
bridged) → `ui.css` (shared parts, and overrides that bring the older screens in line) → `tasks.css` (the task
board) → `workspace/workspace.css` (the chat page: its panes, Settings) → `shell.css` (the app shell, the Websites
dashboard, the Chats page, the report bar, Library, Settings' WordPress sites, Automation).
`siteChecks.ts` is each site's connection and phone speed, read once per five minutes and shared by the Websites
page and Settings; `api.siteThumbUrl()` is the picture of a site's home page (`GET /sites/:id/thumbnail`, taken by the
server's browser at most once a day; none when the site does not answer).
Imported in that order in `main.tsx`. New shared rules go in `ui.css`; a feature's own rules in its own file.

## The workspace (the chat page, `App.tsx` + `src/workspace/`)

- **Shell**: the app shell's sidebar and status line; in the top bar the site switcher (sites, the site's projects,
  project settings and documents), the chat title and status, Layout menu, Health and Browser toggles, chat menu,
  Deploy and "Review changes". Then the chat and the browser pane side by side with a resizable divider (drag, or
  focus it and use the arrows). Links into the chat (sidebar, dashboard, notifications, back/forward) reach the
  mounted page as route changes (`route.n`); it moves to the chat, site, project or Settings the address names.
- **Layouts** (`workspace/layout.ts`): Chat only, Chat and browser, Browser only (the composer docks under the pane),
  Focus (no rail). Keys 1-4, S swaps sides, C toggles Comment mode. The address bar keeps `?layout=&tab=&site=&job=`,
  so a link opens the same view. Under 900px one pane shows at a time, switched by the Chat / Site control.
- **Pane tabs** (ui-sdk Tabs): Health (`HealthPane`: speed, plugins, stack, ranked suggestions, each with "Fix with
  Livecrafts"), Preview (`PreviewPane`: the browser strip - back, forward, reload, address, open, Comment, device and
  draft/live, browser only, more), Changes, Browser (the assistant's live and wp-admin browsers), Compare (`ComparePane`,
  only once the assistant sends one) and Activity (commands, helpers, background work, log).
- **Comment mode** works on a picture: `POST /sites/:id/snapshot` takes a full-page screenshot with every element's
  box, so the click lands on an element even though the site is cross-origin. Comments go with the next message
  (`commentsMessage`), with selectors and Elementor ids.
- **The assistant drives the screen** with the `show_in_workspace` tool (`src/workspace.ts` on the backend): layout,
  tab, page, device, and a before/after comparison of two speed reports or two screenshots. Only fresh results (under
  15 s) move the screen, so reopening an old chat never jumps around.
- **Approvals** sit in the composer (`ApprovalMenu`: Auto-approve, once per request, every change) and in Settings.
- **Settings** (`SettingsView`) holds every setting and integration: General, AI agent, Sites, AI connections, MCP,
  Voice, Image and Figma, Browser/hosting/speed, Account, and links to every other screen.

The assistant's browser (`workspace/BrowserPane.tsx`) streams only while its tab is visible: it asks for a one-time
ticket, then opens the WebSocket `/jobs/:id/browser`. Keep it that way. The tabs unmount hidden panels, and the
socket closes while the page is hidden.

Before you finish: `npm run typecheck` and `npm run build` here, `npm test` in the repo root, then look at the
screens you touched in the browser.
