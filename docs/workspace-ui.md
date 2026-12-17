# Livecrafts workspace design notes

This guide describes the frontend in staging commit `566c0f6`. Use it to rebuild or review the workspace. All dimensions are CSS pixels. The [background activity proposal](#proposed-background-activity) is pending. Everything above that section describes the implemented interface.

[Layout](#layout-and-visual-language) · [Sidebar](#sidebar) · [Browser](#browser) · [Messages](#messages) · [Composer](#composer) · [Verification](#verification)

## Layout and visual language

The conversation is the reading surface. Keep the surrounding navigation quiet, give the page preview every available pixel, and reserve strong color for actions and status. A user should be able to find a chat, see what the agent is doing, and stop it without opening a menu.

```text
Desktop split view
┌────────────────────┬──────────────────────────────────────────────────────┐
│ Workspace          │ Site / conversation / state        Layout · Actions │
│ New session        ├──────────────────────────┬───────────────────────────┤
│ Navigation         │                 You     │ Page tabs            +  ⌃ │
│ More               │                         │ ( ←  →  ↻ )  Pick  URL  ⋯ │
│                    │ Activity ›              ├───────────────────────────┤
│ All conversations  │ Assistant reply         │                           │
│ Pinned             │ Copy  Retry  Model      │ Page fills the pane       │
│ Projects        ⌄  │                         │                           │
│   Website          │ Background work         │                           │
│     Project        │ ┌─────────────────────┐ │                           │
│       Chat     3m  │ │ Message             │ │                           │
│ Account          ⌃ │ │ + Approval Model Mic│ │                           │
└────────────────────┴─┴─────────────────────┴─┴───────────────────────────┘
```

### Build order and ownership

| Surface | Start here | Styling and dependencies |
| --- | --- | --- |
| Application frame, workspace, navigation, account | [Shell.tsx](../web/src/components/shell/Shell.tsx) | [shell.css](../web/src/shell.css), [HistorySearch.tsx](../web/src/components/HistorySearch.tsx) |
| Chat, selected site, routing, split pane, background strip | [App.tsx](../web/src/App.tsx) | [workspace.css](../web/src/workspace/workspace.css) |
| Page tabs, streamed browser, preview | [BrowserTabs.tsx](../web/src/workspace/BrowserTabs.tsx), [BrowserPane.tsx](../web/src/workspace/BrowserPane.tsx), [PreviewPane.tsx](../web/src/workspace/PreviewPane.tsx) | [browser-panel.css](../web/src/workspace/browser-panel.css) |
| Transcript, tools, inline edit, copy, retry | [Messages.tsx](../web/src/components/Messages.tsx) | [chat.css](../web/src/chat.css), [util.ts](../web/src/util.ts) |
| Draft, uploads, approval and voice | [Composer.tsx](../web/src/components/Composer.tsx), [ApprovalMenu.tsx](../web/src/workspace/ApprovalMenu.tsx) | [PausedBar.tsx](../web/src/components/PausedBar.tsx), [VoiceWave.tsx](../web/src/widget/VoiceWave.tsx) |

1. Build the application frame with a fixed header and status line. Let the transcript, sidebar lists and page scroll independently. Use `min-width: 0` and `min-height: 0` on flexible children so long text cannot push controls off screen.
2. Read [theme.css](../web/src/theme.css) for color tokens. Use `--rail` for navigation, `--surface` for content, `--inset` for quiet fills, `--hover` and `--press` for interaction, and `--line` for separators. Text descends from `--fg` to `--fg-2` and `--fg-3`. Use `--primary` with `--primary-ink` for confirmation. Check both themes.
3. Reuse the SVG sets `Icon` and `Lu` from [icons.tsx](../web/src/icons.tsx). Match the existing stroke weight and use currentColor. Give icon-only buttons accessible names and a visible focus state. Use the existing UI SDK menu, radio group, separator, tooltip and tab components.
4. Preserve [main.tsx](../web/src/main.tsx) stylesheet order. The final chat and browser styles refine older rules in styles.css, phase2.css, workspace.css and shell.css. Inspect computed styles when selectors overlap.

### Width and responsive behavior

| Mode | Visible content | How to enter or leave |
| --- | --- | --- |
| `chat` | Chat takes the available work area. Reading width stays constrained. | Opening a workspace panel brings back split view. |
| `split` | Chat and workspace share the available width. | Drag the separator. Pane order can be reversed. |
| `browser` | Workspace fills the content area, with chat hidden. | Choose Show the chat to return to split. |
| `focus` | Workspace fills the desktop application and the sidebar disappears. | Leave focus to restore navigation. This is an app layout, separate from OS fullscreen. |
| Up to 899 | One pane at a time, with Chat and Site switching and drawer navigation. | Explicit browser and focus links open the site pane. |

At 900 and above, the sidebar and chat split have independent resize handles. In split view the drag calculation reserves 320 for chat and 380 for the page where space permits. Arrow keys move the chat divider 24, Shift plus an arrow moves 80, and double-click resets it. Store the preferred width after dragging. The browser divider uses a 7-wide hit area with negative 3 margins and a single visible hairline.

To reproduce a layout, open a chat and keep its site and job parameters. Change only the layout and tab parameters, for example `layout=split&tab=browser` or `layout=focus&tab=browser`. Avoid hardcoding demo job IDs.

## Sidebar

### Structure and sizing

- Start with the workspace switcher. Place **New session** underneath as an ordinary navigation row with the compose icon. Leave off a surrounding card, solid fill and outline at rest.
- Keep product navigation above conversation history. The upper links and lower history have independent scrolling. Account stays at the bottom. Use a faint separator between regions. Reveal the thin scrollbar on hover.
- Use a 306 default width, 240 minimum and an upper bound of `max(240, min(480, viewportWidth - 650))`. At 900 the maximum is 250. At 1366 it is 480. Clamp the displayed size on resize without losing the preferred width.
- Drag the right edge or focus the separator. Left and Right move 10, Shift moves 40, Home selects the minimum, End selects the maximum and double-click restores 306. Expose the current width and limits to assistive technology.
- Collapse removes the entire sidebar column, including the icons. Leave a toggle in the header so the user can restore it. Desktop focus mode hides the sidebar independently.
- Store the width in `lc_sidebar_width`, collapsed preference in `lc_shell_rail` and expanded tree nodes in `lc_sb_tree`. The tree saves up to 40 open keys. Expand the current site and project when navigating to a chat.

### Icon and action inventory

| Location | Glyph | Interaction |
| --- | --- | --- |
| Header | Icon.Sidebar 18 | Collapse or expand. Below desktop width use drawer navigation. |
| New session | Lu.Compose | Start a fresh conversation. |
| Websites, Automation, Tasks, Support | Lu.Monitor, Lu.Sparkles, Lu.CalendarCheck, Lu.Headset, all 18 | Respect role visibility and existing alert counts. |
| More | Lu.Puzzle 18 and Lu.ChevronRight 14 | Secondary navigation including Library, Usage and Admin where permitted. Their icons are Layers, BarChart and ShieldCheck at 16. |
| All conversations | Lu.Messages 16 | Open history. Show Ctrl K or ⌘ K where space allows. Hide the shortcut at sidebar container widths up to 255. |
| Search | Icon.Search or Icon.Close 16 | Reveal the input on demand. Closing clears the query. |
| Projects | Lu.ChevronRight 14, Lu.Sliders 16, Lu.Plus 17 | Fold the section, open sorting and filters, or create a project. New project requires an eligible account and a site. |
| Website and project | Lu.FolderOpen 17 and 16, Lu.ChevronRight 13 | Expand each level independently. Unassigned chats use Sparkles. The row plus at 14 starts a chat in that context. |
| Chat row | Icon.More 16, Icon.Pin and Icon.Trash 15 | Open Pin chat or Unpin chat, then a separator and Delete chat. Keep delete visually distinct. |
| Account | Initial avatar, Icon.ChevronUp 14, Lu.Cog 16 | Open the menu above the profile. Settings lives here. Keep instructions, password, Jira, theme and sign-out options subject to account permissions. |

### History, search and filtering

1. Display **All conversations**, then pinned chats when applicable, then **Projects**. Group by website, project and chat. A default project can show its chats directly under the site. Include empty sites. Keep automation runs in Automation. Websites with active work or approvals rise to the top.
2. In the resting state show the title, state and relative update time. Use `now`, `3m ago`, `4h ago`, `1 day ago` or `2 days ago` according to elapsed time. Derive titles from meaningful prompt content. The title helper strips greeting and request boilerplate, takes the first sentence, capitalizes it and shortens long requests around 120 characters. A generic greeting or test uses the fallback title.
3. Search matches title, original prompt, site or project name without case sensitivity. Opening search expands Projects. Search and filter conditions combine. Keep the close button and active filter removable.
4. The sliders menu has a minimum width of 218. **Sort chats by** offers Latest activity, Oldest activity and Title A–Z. Time sorting uses the update timestamp. **Filter by** offers All chats, Working, Needs attention and Pinned. Needs attention includes approval, failure, interruption and pause. Show the selected radio item with a checkmark. **Collapse all projects** clears the search and filter and closes tree nodes.
5. Apply a 32-high Projects header at 14/500, 35-high folder buttons and chat rows at least 34 high. Chat text is 14, time is 11.5, row radius is 9 and indentation increases 15 per level. Keep the active row on a quiet pressed fill. Running and queued dots pulse every 1.65 seconds. Completed dots are hidden with space retained for alignment.
6. Reveal search, sliders, plus and the row menu on hover or keyboard focus. While a menu is open, keep its trigger visible. Hide the timestamp beneath the 28-square overflow button. On touch, expose the controls without hover.
7. Truncate titles to one line at rest. On hover or focus, wait 0.6 seconds and run the 10-second linear title animation once. Move by the overflow distance only. Hold at the beginning and end so the words can be read. With reduced motion, wrap the title and suppress the pulse.

## Browser

### Panel anatomy

The workspace has two independent tab rows. The outer row switches between Health, Browser, Changes and Activity when available. The inner row switches browser pages. Keep their hide and restore controls independent so a user can recover either row.

| Layer | Construction | Behavior |
| --- | --- | --- |
| Workspace | Zero outer padding, zero extra pane border and radius, zero page-stage padding | Run the page to the edges. Keep the separator visible in split view. |
| Outer tabs | Toggle 5 from the left and 4 from the top. Allow 40 for the toggle and 42 at the start of browser chrome when hidden. | Preserve access to workspace tools. Honor explicit Browser links. |
| Browser tabs | 4 vertical and 8 horizontal padding, 4 gap. Each tab is 31 high, minimum 96, preferred 178. Selected tab has 9 radius, surface fill and a small shadow. | Use a globe at 13 or W for admin. The close icon at 12 sits inside a 22-square button. Plus at 16 creates a tab where allowed. ChevronUp at 15 hides the strip. Restore via More → Show tabs. |
| Toolbar | 49 high, padding 6 by 10, gap 7. Standard buttons 30 square, glyphs 16. | Keep navigation, selection, address, screenshot and More in one horizontal line. |
| Navigation pill | One rounded surface, 1 border, padding 1 by 3. Add a 14-high divider before reload. | Back uses Icon.NavBack, forward uses Lu.ArrowRight, reload uses Lu.RefreshCw. Disable unavailable history directions or restricted live controls. |
| Element picker | Icon.PickElement at 16, separate from the navigation group | Toggle selected state with a tinted fill and pressed semantics. Use a crosshair over the streamed page. |
| Address | Flexible inset field, height 33, radius 18 and horizontal padding 12. Host can use up to 58% of the preview field. | Show the draft or live context. Keep the editable path available. Reject preview addresses outside the selected site's origin. |
| Narrow toolbar | At container widths up to 510 use 5 horizontal padding, 3 gaps, 26 by 28 buttons and 7 address padding. | Limit the host to 48%. Check that the address shrinks before controls disappear. |

### Preview and live browser differences

| Operation | Website preview | Agent's live browser |
| --- | --- | --- |
| Page source | Website iframe. The picker uses an isolated copy of the page HTML. | Remote browser frames drawn into a canvas through a ticketed WebSocket. |
| History | Each preview tab keeps its own list and index for toolbar navigation. | Forward, back, reload, address and tab actions go to the browser session, subject to control permissions. |
| Sizing | Fit panel follows the available desktop width. Desktop, tablet and mobile simulate 1366, 820 and 390. Scale by the smaller of 1 and panel width divided by device width. | Fit both frame axes and center the result. Convert pointer coordinates through the displayed frame rectangle before inspecting. |
| More menu | New preview tab, Hide or Show tabs, Open in a new tab, Browser only or Show the chat, device and view settings, Copy page address, Home page and Open wp-admin. | Hide or Show tabs, New tab where permitted, Copy page address and Open in new tab when an address exists. |
| Interaction | Draft includes staged changes. Live shows the visitor-facing view. Screenshot capture can attach a file to chat. | Show connection, latency and driver state. Preserve Take control and Return to agent. A restricted viewer cannot independently control the page. |

Switching a preview tab can recreate its iframe. Cross-origin navigation inside the frame cannot always be reflected in the toolbar history. Keep the remote session and the preview's local tab history separate.

### Select an element and propose a change

1. Activate the picker. Show a selection outline, then a floating comment field beside the target. The user can add a plain note or open the sliders to edit properties. While picking, avoid forwarding mouse down, up or hover events as page interaction.
2. Keep the collapsed card within 300 or the available width minus 16. The expanded card uses up to 340, radius 19. Anchor above the selection if there is more space there. Constrain the card to the panel and scroll its fields when space runs out. A page-sized selection must still leave the controls reachable.
3. Put the element tag above the fields. Use a 90-wide label column with a flexible value column and 6 gap. Inputs are 29 high with radius 8. Offer **Text**, **Text color**, **Background**, **Opacity**, **Font** and **Font size**. Provide both a swatch and an editable value for colors. Keep the note accessible alongside the edits.
4. In [PageInspector.tsx](../web/src/workspace/PageInspector.tsx), apply changes to the sandboxed page copy. Check the message source before acting on iframe events. Cancel reverts the preview. The checkmark adds the proposed edits to chat for review.
5. In BrowserPane, obtain the selector, text, box and computed styles from the existing inspection API. Scale the box by the frame fit. Draw changed content over the selected region, using a sampled background for transparent areas. Mark it **Local preview**. This approximates the appearance and cannot reproduce remote layout changes, complex backgrounds or reflow.
6. In the streamed view, confirming creates a numbered annotation. Preserve the count, clear action, Send and exit controls. Send passes the page URL, selector, comment and changed values to the existing chat flow. Neither inspection path publishes a site change. Remote DOM mutation is outside this frontend implementation.

### Loading and connection states

- Distinguish a missing site, a loading page, a closed agent session, a lost stream and a failed page load. A closed session can fall back to the site preview. An unconfigured site shows the setup empty state.
- [ConnectionNotice.tsx](../web/src/workspace/ConnectionNotice.tsx) covers the page stage with an 84% surface tint and 10 blur. Center the disconnected Wi-Fi glyph at 28, **Not connected** at 17, a 13 explanation and **Try again**. Leave the browser toolbar accessible.
- Listen for online and offline events. Retry the stream with increasing delays up to 10 seconds. Refresh the preview when connectivity returns. Preview loading times out after 18 seconds. Reuse the inspector HTML request as a reachability check because an iframe load event alone can represent an error page.
- Treat the check as a signal. A server fetch and a user's browser can see different authentication, network and embedding restrictions. An unavailable element picker has its own retry and return-to-page actions.

## Messages

### Reading layout

| Item | Desktop treatment | Compact treatment |
| --- | --- | --- |
| Transcript | Center a column up to 740 wide. Pad 26 top, 22 each side, 18 bottom. Keep the scroll thumb thin. | At conversation widths up to 480 use 16 vertical and 14 horizontal padding. |
| Turn spacing | 18 between turns, 3 within the user turn and 7 within the assistant turn. A nonfinal user turn tightens the next gap by 10. | The compact rule targets a 16 gap. Check computed spacing when changing selector specificity. |
| User | Align right. Use the inset fill, no border, 17 radius, 10 by 15 padding, 1.55 line height and a maximum of 86% or 590, whichever is smaller. | Grow up to 92% and reduce horizontal padding to 13. |
| Assistant | Align left on the page surface. Markdown is 15 with 1.65 line height. Lists indent 21, with 5 vertical margin per item and muted markers. | Wrap long words and keep code and attachments inside the pane. |
| Actions | 28-square icon targets with 9 radius. Keep space reserved when actions fade. Model metadata is 11.5. | Coarse pointers use 40-square targets. Show actions without requiring hover. |

### Message actions and state

- **Visibility.** On a fine pointer, reveal user actions and older assistant actions on hover or keyboard focus. The latest assistant actions stay visible. Preserve the active copied state while the pointer leaves.
- **Copy.** Use the copy glyph, then a check and a one-line Copied pill for 1.8 seconds. The tick animates for 320 milliseconds when motion is allowed. A successful copy stays local to the action. Report clipboard failure separately.
- **Edit.** Use the pencil on the user row. Replace that bubble with a focused textarea in the same position. Width caps at 560, height starts at 46 and caps at 32% of dynamic viewport height. Use a 14 radius. Preserve attachments and any separate composer draft. Escape or X cancels. Enter or the check submits. Shift+Enter inserts a line break. Respect input method composition.
- **While working.** Allow a correction to be drafted. Show “Pause to send this edit” until the agent can accept it. Keep the text available if the request fails. Avoid duplicate submits.
- **Replacement.** Keep server events chronological. The transcript maps each accepted replacement sequence to the original user slot, including repeated edits. Show the new request and reply in that slot. Keep later unrelated turns in order. The browser saves numeric pairs under `lc.revisions.<chatId>`. Clearing storage or opening another browser can reveal prior versions. This presentation does not erase server history.
- **Retry.** Retry the latest eligible request with its file IDs in the same chat. Show it on the latest eligible answer or error. Paused work uses Resume. Preserve the stopped-without-answer fallback and inline error recovery.
- **Scrolling.** Follow growing responses while the reader is near the bottom. If the reader scrolls away, leave their position alone and provide the jump-to-latest control with a fresh-content indicator. Observe size changes from images and activity panels. Editing an older turn should keep the reader at that turn.
- **Structured content.** Keep attachments, element comments, screenshots, generated images, files, approvals, plans, questions and helper results accessible. An activity disclosure must preserve access to these outputs.

### Thinking and work in progress

Use live tool state for the label. Show Queued, the active tool description, Writing reply, Working through the plan or Thinking according to the event stream. The elapsed clock updates once per second. The activity bars are 2 by 12 and animate over 1.45 seconds. Disable continuous animation under reduced motion.

A tool group already has a clickable disclosure. Expand it to inspect individual steps, inputs and errors. Preserve browser links and file results. The current background strip above the composer lists other jobs and speed tests. Its Background control opens [BackgroundPanel.tsx](../web/src/components/BackgroundPanel.tsx), which polls every two seconds while open. It shows current activity, elapsed time, task counts when a plan exists, and Open, Review or Stop as applicable. [ActivityPane.tsx](../web/src/workspace/ActivityPane.tsx) contains terminal output, helper runs and background logs.

## Composer

### Geometry and controls

Use a centered message box with a 20 radius, 12 top, 10 horizontal and 9 bottom padding, a small shadow and a quiet focus border. The desktop chat leaves 22 on either side and 16 below. At conversation widths up to 480 leave 10 per side. The input grows with its content up to the lesser of 180 and 26% of the dynamic viewport height. Hide the native scrollbar while retaining internal scrolling for long messages.

| Control | Appearance and behavior |
| --- | --- |
| Context and attachments | Place removable selection chips and attachment previews above the text. Show upload progress, errors and remove controls. Preserve image paste, drag and drop, document upload and optional add-section actions. |
| Add | Plus opens the attachment menu. Image and File have separate pickers. Keep additional actions supplied by the embedding surface. |
| Approval | Lu.ShieldCheck at 16 for Auto-approve. Use Icon.Shield for manual modes and a 12 down chevron for the menu. Auto-approve works on drafts. Ask once per request reviews the plan. Ask for every change reviews each change. Preserve the layout picker preference. |
| Model and context | Keep the model selector and context ring visible. Truncate long model names with ellipsis. The footer uses 28-high controls. Compact rules adapt to the composer container, including the 455 breakpoint, independently of the viewport. |
| Microphone | Icon.Mic at 18 starts dictation. Keep the widget's custom voice controls when supplied. |
| Send | Round 36 button with an 18 send icon. Enter submits, Shift+Enter inserts a newline. Block submission while disabled, sending, uploading or dictating. Preserve the separate side-question action while work is running. |
| Pause | A single filled square inside the circular action, using Icon.Stop at 22. Its accessible name is Pause work. Show a spinner while pausing. The square preserves progress. |
| Resume | A slim inline strip above the composer shows Paused, a note/correction selector and a play icon with Resume. Add a note continues the request. Correct my request explains that conflicting changes can be reverted. Keep the existing chat visible. |

### Voice interaction

1. Start [Dictation](../web/src/widget/dictation.ts) and save the original draft. While connecting, show the connection label and allow cancellation. A late microphone permission grant must release the tracks if the user already cancelled.
2. Float the voice controls in the composer above the bottom edge, horizontally centered. Width caps at 268 with a 12 total inset allowance. Use 5 padding, 10 gaps and two circular 32 buttons. The X uses a quiet fill and the check uses the primary color.
3. Feed real microphone levels into 32 waveform bars. Samples move left as new values arrive on the right. Heights vary from 3 to 26. Update CSS properties through the animation frame loop to avoid rendering the React tree for each audio sample.
4. Combine the saved draft, completed sentences and current partial transcription. Keep the text read-only during capture. Cancel restores the original draft and ignores delayed results. Accept stops recording and keeps the text editable. The check does not send a message.
5. On microphone or connection failure, stop capture and give the user the error. Check that a late transcription cannot overwrite a cancelled draft or a subsequent manual edit.

## Proposed background activity

**Pending after the baseline commit.** This section records the requested follow-up. The current strip still uses chips.

Replace the visual weight of the background strip with a single subdued disclosure line in the reading column. Keep existing job controls and detailed output available. A useful collapsed line answers what just happened and whether anything still needs attention.

| Event | Example line | Expanded content |
| --- | --- | --- |
| A command starts | Running command › | Current tool and start time |
| Command completes successfully | Ran command › | Command, exit status and available output |
| Two plan items complete | Finished 2 of 5 tasks › | Ordered task list with the running step marked |
| Several jobs run | 3 background jobs · 1 needs approval › | Each job's title, state, elapsed time and available actions |
| A step fails | Command failed › | Actual error, exit status and relevant recovery action |

- Aim for 13 regular text in a secondary foreground color with a small trailing chevron. Leave out a surrounding card or pill. Keep a generous click target and visible keyboard focus. Rotate the chevron on expansion and set `aria-expanded`.
- Read actual tool, terminal, plan, helper and background events. Count only completed plan items as finished tasks. Track successful commands separately from completed tasks. Use plain activity text when no total exists.
- Update the same row as work progresses. Keep expansion and scroll position stable. Announce meaningful transitions politely without announcing a clock every second. Keep a finished summary available after work stops.
- Preserve Open, Review, Stop, speed tests and the full activity panel. Add tests for multiple jobs, failed commands, updates while expanded and approval states.

## Verification

Run from the repository's `web/` directory with the project dependencies and Chromium available.

```sh
npm run typecheck
npm run build
node test/chat.mjs
node test/live-panel.mjs
git diff --check
```

The [chat test](../web/test/chat.mjs) simulates dictation. The [live panel test](../web/test/live-panel.mjs) simulates the stream and inspection API. Real microphone permissions, a remote WordPress session and cross-origin embedding require separate checks.

| Check | Expected result |
| --- | --- |
| Desktop 1366 × 768 and 1440 wide | Resize both dividers, collapse fully, reset and reload. Check chat, split, browser and focus. No leftover icon rail or nested preview border. |
| Widths 899 and 900 | Verify the drawer transition, Chat/Site switching and direct browser links. |
| Mobile 320 and 390 | Check long prompts, model labels, action targets, error wrapping, background work, pause and dictation. No horizontal page overflow. |
| Keyboard and touch | Reach every hover-only action by focus or touch. Close menus, cancel edits and operate dividers. Check focus after closing. |
| Chat state | Edit twice, edit an older turn, reload, retry, copy, upload and pause. Confirm unrelated turns and the draft survive. |
| Preview | Switch tabs, navigate, hide and restore both tab rows, change device, inspect an element, cancel and stage a change. Verify the visitor page stays unchanged. |
| Stream | Inspect at a scaled viewport. Check that selection does not click the underlying page. Verify the local overlay, control handoff and recovery from a dropped connection. |
| Theme and motion | Check light, dark and reduced motion. Verify muted text, active and disabled controls, focus outlines and state labels remain legible. |
