# Web UI guide (Livecrafts)

The app (`/`, `/tasks`, `/admin`, `/model-usage`, `/templates`, `/section-usage`) and the WordPress widget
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

**Palette** - graphite, anchored on `#2f3032` and `#bebfbf`. There is no brand hue: the interface is monochrome and
colour means state, never decoration. Every token is `light-dark(light, dark)`; the theme follows the OS and
`[data-theme]` on `<html>` pins it (`setTheme()`, stored as `lc_theme`; `applyTheme()` runs before the first render).

| Use | Token |
|---|---|
| Canvas · card / dialog · well, table head · hover fill | `--bg` · `--surface` · `--inset` · `--hover` |
| Text: primary · body · muted · faint (large text, icons) | `--fg` · `--fg-2` · `--fg-3` · `--fg-4` |
| Lines: default · inputs and hover | `--line` · `--line-strong` |
| Primary action (graphite; light grey in dark mode) | `--primary` `--primary-hover` `--primary-ink` |
| The selected thing · its soft fill and line · focus ring | `--accent` · `--accent-soft` `--accent-line` · `--ring` |
| State: **blue working**, **amber needs you**, **green done**, **red failed** | `--info` `--warning` `--success` `--danger`, each with `-bg` and `-line` |
| Live | `--signal` (`.live-dot`) |

No purple, gradients, gradient text, glow or glass. The old names (`--text`, `--muted`, `--card`, `--ok`, `--bad`,
`--accent` as a hue…) are bridged in `theme.css` so the older screens still render; don't use them in new code.

**Type** - Bricolage Grotesque (`--display`, `.font-display`) for titles and big numbers, Inter (`--sans`) for
everything else, JetBrains Mono (`--mono`) for code. Weights 400/500/600. Body 13-14px, labels 12.5px, eyebrows
`.eyebrow`. Every number that can change gets `.num` (tabular figures). Page titles come from `PageHeader` (24px).

**Shape** - a scale, not one value: `--r-xs` 4 · `--r-sm` 6 (badges) · `--r-md` 8 (buttons, inputs) · `--r-lg` 10
(cards, tables) · `--r-xl` 12 (dialogs). Cards are flat: a `--line` border on `--surface`, no shadow. Shadows only on
floating layers (`--shadow-pop`) and as hover feedback on clickable cards.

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
| Buttons | `.btn` + `primary` / `ghost` / `danger` / `danger-solid` / `accent` (widget); `.sm`; icon-only buttons need `aria-label` |
| Fields | `.field` > `.field-label` + `.input` / `.textarea` / `.select-native` + `.field-hint` |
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

- `<UiRoot />` (toasts and the confirm host) is mounted once per page: by `AppShell`, by the chat page (`App.tsx`) and
  by the widget (`toastAlign="center"`). `confirmAction` and `toast` do nothing without it.
- A dialog's content is a `popover="manual"` element. ui-sdk's layer resets `inset`, `width` and `margin`, so the
  position and size rules for `[data-slot="dialog-content"]` live in `theme.css`. Size cards inside `DialogFrame`
  against the viewport (`min(640px, calc(100vw - 32px))`), never as a percentage of the frame.
- First focus goes to `[data-autofocus]`, else the first field. React's `autoFocus` sets no attribute, so mark the
  field with `data-autofocus`.
- ui-sdk keeps a hidden native input beside each checkbox, switch and segmented control, positioned absolutely. A
  scroll area that holds one must be `position: relative` (`.thin-scroll`, `.modal-body` and `.side-body` are).
- Escape, the backdrop and focus return are handled: don't add your own key listeners or `stopPropagation` wrappers.

## Layout

- Routes are chosen by pathname in `src/main.tsx`; `?embed=1` loads the widget. Links between pages are plain `<a>`
  (full page loads). Every page except the chat renders inside `AppShell` (sidebar, phone sheet, theme, `UiRoot`):
  `<AppShell active="…"><div className="page route-enter">…</div></AppShell>`; `.page.wide` for boards that need the
  full width.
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
board) → `workspace/workspace.css` (the chat's side panel, the assistant's browser, the chat's top bar on phones).
Imported in that order in `main.tsx`. New shared rules go in `ui.css`; a feature's own rules in its own file.

The assistant's browser (`workspace/BrowserPane.tsx`) streams only while its tab is visible: it asks for a one-time
ticket, then opens the WebSocket `/jobs/:id/browser`. Keep it that way. The tabs unmount hidden panels, and the
socket closes while the page is hidden.

Before you finish: `npm run typecheck` and `npm run build` here, `npm test` in the repo root, then look at the
screens you touched in the browser.
