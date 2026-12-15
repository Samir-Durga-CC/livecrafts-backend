# Livecrafts backend

The agent service behind the Livecrafts WordPress plugin. The browser (the plugin's chat widget, or this app) only
*watches*; the work runs here.

> Picking up work? Read [`context/progress.md`](context/progress.md) first: current plan, branches, what is done, what is left.

```
WordPress page ── widget.js ──(cookie + nonce)──► Livecrafts plugin  ◄──(Application Password + person's token)── this backend
   └─ chat panel (iframe of this app) ──HTTP+SSE, X-Livecrafts-Widget──────────────────────────────────────────────► │
                                                                                       ├─ AI SDK ToolLoopAgent (tools, approvals, step limit)
                                                                                       ├─ Jobs: saved after every run, pause/resume
                                                                                       ├─ verify.ts: every change checked in a real browser
                                                                                       └─ usage.ts: every model call + tokens, app log
```

## Setup (from zero)

Livecrafts has two parts. This repo is the **backend** (the agent + chat app). The WordPress side is the
**livecrafts-plugin** repo - set that up too (its README has the steps). You need both.

### 1. What you need
| | |
|---|---|
| **Node.js 22 or newer** | `node --version` must print v22+. Get it from https://nodejs.org |
| **Git** | to clone the repo |
| **A model API key** | OpenAI by default. Anthropic, OpenRouter, Groq or any OpenAI-compatible server also work. |
| **Microsoft Edge or Google Chrome** | used for the automatic page checks (already installed on most computers). Optional: set `LC_VERIFY_CHANGES=0` to skip. |
| **A WordPress site** with the Livecrafts plugin 0.10+ | WordPress 6.2+, PHP 7.4+. |

### 2. Install
```bash
git clone <this repo's URL> livecrafts-backend
cd livecrafts-backend
npm install            # backend dependencies
npm run build:web      # installs + builds the chat UI into web/dist (needed once, and after any change in web/)
```

### 3. Create your `.env`
```bash
cp .env.example .env          # Windows PowerShell: Copy-Item .env.example .env
```
Open `.env` and fill in at least **one model key** (see "Settings" below). Minimum working file:
```ini
LC_MODEL=gpt-5.5
OPENAI_API_KEY=sk-...
```
* `.env` holds secrets and is git-ignored - **never commit it or send it to anyone**. Share `.env.example` instead.
* Model keys can alternatively be added later inside the app (Integrations -> AI models). A key in `.env` always wins.
* Running on a server or anywhere other than your own computer? Also set `LC_API_TOKEN` (a long random string) so
  strangers cannot call the app: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.

### 4. Start it
```bash
npm start              # http://127.0.0.1:8790   (npm run dev restarts on code changes)
```
Open http://127.0.0.1:8790 in a browser. Restart `npm start` after changing `.env` or anything in `src/`.

### 5. Connect your WordPress site
1. In WordPress install and activate the **Livecrafts plugin** (see its README).
2. In wp-admin: **Users -> Profile -> Application Passwords**, type a name (e.g. `livecrafts`), click *Add New*, and copy the
   password (shown once). It must be an **administrator** account. (Application Passwords need HTTPS on a live site;
   on a local site they work over http.)
3. In the app, open the site picker in the sidebar and choose **Connect a site**: a name, the site URL, the WordPress username and that Application Password.
   (Same thing via the API: `POST /sites`.) The backend checks them and fetches the site's widget secret
   (`POST /livecrafts/v1/connect`).
4. In WordPress: **Settings -> Livecrafts Assistant**, set *Livecrafts backend address* to where this app runs
   (`http://127.0.0.1:8790` on your own computer, or its public https address on a server).
5. Log in to the site as an editor: the Livecrafts chat button appears on every page.

### 6. Check that it works
```bash
npm test               # fake site + scripted model; includes the browser checks if Edge/Chrome is installed
npm run typecheck      # TypeScript, backend and web
npm run demo           # the UI with a FAKE site and FAKE model (no keys needed): http://127.0.0.1:8791
```
`npm run demo` is the quickest way to look at the product without any key or WordPress site.

### Troubleshooting
| Problem | Fix |
|---|---|
| `node: bad option: --env-file-if-exists` | Node is older than 22 - upgrade. |
| Blank page at http://127.0.0.1:8790 | `npm run build:web` was not run (no `web/dist`). |
| "No browser available for page checks" | Install Edge/Chrome, set `LC_BROWSER_PATH`, or set `LC_VERIFY_CHANGES=0`. |
| Model errors / 401 | Wrong or missing key for the provider in `LC_MODEL` (`openai:` -> `OPENAI_API_KEY`, `anthropic:` -> `ANTHROPIC_API_KEY`, ...). |
| Site connect fails | Wrong Application Password, user is not an administrator, plugin not active, or the site URL is wrong (include `https://`). |
| Chat button does not open the chat | The *backend address* in Settings -> Livecrafts does not match where the app runs. |
| Port 8790 busy | Set `PORT=` in `.env` and update the backend address in WordPress. |

Your data (chats, connected sites and their secrets, usage logs) lives in `data/` (override with `LC_DATA_DIR`). It is
git-ignored; back it up if it matters and do not share it.

## PageSpeed reports
The widget's **Speed** tab (and `pagespeed_report` in chat) runs a Google PageSpeed report for the page you are on:
the 4 scores, Core Web Vitals (real visitors from Google when the page has enough traffic, plus the lab test) and the
top fixes. **Fix with assistant** sends one fix to the chat as draft changes; fixes that need a plugin or hosting
setting get **How to fix** instead. **Print / PDF** opens a printable report. The last 30 reports per site are kept
in `data/pagespeed/`.

* Public sites are tested by Google. Add a free Google API key (Google Cloud Console → enable "PageSpeed Insights
  API" → Credentials → API key) in the app under **Integrations → PageSpeed**, or as `LC_PAGESPEED_API_KEY` in `.env`.
  Without a key Google allows only a few tests.
* Sites Google cannot reach (`localhost`, `*.local`, `*.test`, private addresses) are tested with Lighthouse in this
  computer's Chrome / Edge instead: same scores and fixes, no real-visitor data.

## Hosting it on a server (Hostinger)
The backend runs as a Hostinger **Node.js website** (Cloud / Business plans). `server.js` is the entry Hostinger
starts; `npm run build` builds the chat UI.

```bash
HOSTINGER_API_TOKEN=... HOSTINGER_USERNAME=u123456789 node tools/deploy-hostinger.mjs --domain livecrafts-staging.example.com
```
It ships the committed tree (`git archive HEAD`), builds it on Hostinger and waits for `/health`. Settings are the
website's environment variables in hPanel, not a `.env` - at least `LC_API_TOKEN` (it is public), `HOST=0.0.0.0`,
`LC_VERIFY_CHANGES=0` (no Chrome there) and `LC_DATA_DIR` outside the app folder (a deploy replaces the app folder).

## CI/CD
| Push to | Runs | Then |
|---|---|---|
| any other branch, or a pull request | **Checks** (`.github/workflows/checks.yml`): install, typecheck, build the chat UI, `npm test` | - |
| `staging` | the same checks | **Deploy** to the `staging` environment (the staging backend), then a smoke test |
| `main` | the same checks | **Deploy** to the `production` environment |

Nothing is deployed when a check fails. The smoke test after a deploy checks `/health`, the app page, `/auth/status`, and
that `/sites` refuses a request without a sign-in.

One-time setup in GitHub → Settings → Environments, for `staging` (and later `production`):
* secret `HOSTINGER_API_TOKEN` - an hPanel API token
* variables `HOSTINGER_USERNAME` (e.g. `u815763759`) and `LC_DEPLOY_DOMAIN` (e.g. `livecrafts-staging.project-in-progress.com`)
* `production`: add required reviewers, so a merge to `main` waits for a person. Without `LC_DEPLOY_DOMAIN` an
  environment deploys nothing (a notice says so).

The running backend's own settings (`LC_API_TOKEN`, keys, `LC_DATA_DIR`) are the website's environment variables in
hPanel; a deploy never changes them or the data folder.

## Your computer: the Claude CLI for a hosted backend
A backend on a server has no Claude Code of its own. Instead of paying for API keys, connect your computer: in the
app, **Integrations → AI connections → Claude CLI → Your computer → Connect your computer**, then run the two commands
it shows on your computer (Node.js 22+ and Claude Code signed in with `claude auth login`):

```powershell
irm https://<backend>/connector.mjs -OutFile livecrafts-connector.mjs
node livecrafts-connector.mjs --server https://<backend> --token lcc_...
```
The connector (`tools/connector.mjs`, one file, no install) keeps one outbound WebSocket open to `/connector`; while
it is connected, every `claudecli:<model>` step runs on your computer. It runs `claude --print` with all tools,
MCP servers and project settings switched off, in an empty folder: Claude only answers, it cannot touch your files.
The backend sends the model, the instructions and the conversation - never a command line. The token is shown once,
only its hash is stored; **New token** or **Disconnect** cuts the computer off at once. Settings are remembered in
`~/.livecrafts-connector.json`, so next time `node livecrafts-connector.mjs` is enough.

## How a change happens
1. The assistant (or the person, in the widget's click panel) makes a change. It is a **draft**: the plugin stores it
   in the real source (Elementor, blocks, ACF, post fields, Additional CSS), and logged-in editors see it on the site.
   Visitors see the live site until a person **deploys** (password, in the widget). The backend cannot deploy.
2. After each change the backend **checks it in a real browser** (`verify.ts`): the draft view through a 10-minute
   view-only preview token (the change is there: text, element, computed styles vs. the intended values), page health
   on desktop and mobile (loads, PHP errors, sideways scrolling, broken images, script errors), visitors do not see it
   yet, and what else moved (text diff, screenshot diff by page area). The model gets the result with the tool
   result and must fix or revert a failure.
3. Every change is in the site's **history** (plugin), from every source - the assistant, the widget, WP admin, the
   Elementor editor - with who/when/before/after. Each run starts with that context: drafts, conflicts, outside changes
   since the last release, and the assistant's **notes** about the site and the page.

## Settings (.env)
Copy `.env.example` to `.env`. Everything is optional except one model key.

| Name | |
|---|---|
| `LC_MODEL` | Default model, e.g. `gpt-5.5`, `anthropic:claude-sonnet-5-5`, `claudecli:sonnet`, `openrouter:google/gemini-3-pro`, `groq:openai/gpt-oss-120b`, `custom:<name>`. A plain id uses OpenAI. |
| `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `OPENROUTER_API_KEY` / `GROQ_API_KEY` | Key for the provider you chose. Only the one you use is needed. `OPENAI_API_KEY` is also used by voice mode. |
| `LC_CUSTOM_BASE_URL` / `LC_CUSTOM_API_KEY` | Any OpenAI-compatible server (LM Studio, vLLM, Together ...), used with `LC_MODEL=custom:<name>`. |
| `LC_CLAUDE_BIN` / `LC_CLAUDE_CLI_TIMEOUT_MS` / `LC_CLAUDE_EFFORT` | The local Claude CLI used by `claudecli:<model>` (see below): its full path (found automatically when unset), how long one step may take (default 4 min), and the thinking effort (`low` … `max`). |
| `AI_GATEWAY_API_KEY` | Vercel AI Gateway, used by `gateway:<vendor>/<model>` and by a bare `vendor/model`. |
| `LC_MODELS_<PROVIDER>` | Extra model names for one provider, comma-separated, e.g. `LC_MODELS_OPENAI=gpt-5.6,o5-pro`. They join the ones added in the app. |
| `PORT` / `HOST` | Where the app listens. Default `8790` / `127.0.0.1` (own computer only). |
| `LC_API_TOKEN` | Required `Authorization: Bearer ...` for the app/admin routes. **Set it for anything not on localhost.** The widget uses its own signed per-person token. |
| `LC_DATA_DIR` | Where chats, sites, usage and logs are stored. Default `./data`. |
| `LC_MAX_STEPS` | Max tool steps per assistant run. Default 30. |
| `LC_JOB_TIMEOUT_MS` / `LC_BRIDGE_TIMEOUT_MS` | Run timeout (default 5 min) / WordPress request timeout (default 30 s). |
| `HOSTINGER_API_TOKEN` | Optional: hosting info + theme-file access via Hostinger. Can also be pasted in the app (Integrations). |
| `LC_BROWSER_HEADERS` / `LC_BROWSER_USER_AGENT` | JSON headers (and a user agent) the server's browser sends to the site only, so a host WAF / bot-protection allow rule can let it through (otherwise page checks report BOT_CHECK). |
| `LC_VERIFY_CHANGES` | `0` turns the browser checks off (e.g. a server without Edge/Chrome). Default on. |
| `LC_ALLOW_THEME_FILES` | `1` lets the assistant edit theme files. They go **live at once** (cannot be drafts) - off by default. Every edit is still recorded in the site's change ledger (see below). |
| `LC_BROWSER_PATH` | Edge/Chrome path if neither is found automatically. |
| `LC_SKILLS_DIR` | Folder with extra assistant skills. Default `./skills`. |
| `LC_TTS_VOICE` | Default voice of the voice mode (`onyx`, `ash`, `echo`, `fable`, `sage`, `alloy`, `coral`, `nova`, `shimmer`, `ballad`, `verse`). Each person can pick another in the widget. Default `onyx`. |
| `LC_TTS_MODEL` / `LC_STT_MODEL` | Speech and transcription models. Default `gpt-4o-mini-tts` / `gpt-4o-mini-transcribe`. Voice uses the OpenAI key. |
| `LC_IMAGE_MODEL` / `LC_IMAGE_QUALITY` | AI featured images (`generate_image`). Default `gpt-image-1` / `medium` (about $0.04 per landscape image). Uses the OpenAI key. |

## Any provider, any model
Every model is named `provider:model` - `openai:gpt-5.5`, `anthropic:claude-sonnet-5-5`, `claudecli:sonnet`,
`openrouter:google/gemini-3-pro`, `groq:openai/gpt-oss-120b`, `gateway:anthropic/claude-sonnet-5.5`, `custom:<name>`.
A bare name (`gpt-5.5`) means OpenAI; a bare `vendor/model` means the Vercel AI Gateway.

Providers are declared once, in `PROVIDERS` in `src/models.ts`: the spec parser, the Integrations routes and the UI
all read that one list, so adding a provider is a single edit. Each one reports the same three things - whether it can
answer now (`ready`), why not (`reason`), and the one thing to do about it (`fix`) - which is what the model menu and
Integrations → AI models both show.

**Models are not a fixed list.** A key works with whatever its provider offers, including models released after this
was written, so Integrations → AI models has an *add a model name* box per provider. The name is kept only after one
real request proves the key can use it, and it then appears in the model menu like any other. `LC_MODELS_<PROVIDER>`
(comma-separated) does the same from the environment, e.g. `LC_MODELS_OPENAI=gpt-5.6,o5-pro`.

## The local Claude CLI as the model (no API credit)
`claudecli:<model>` makes the **Claude Code CLI on the backend machine** the assistant's brain, on that machine's own
Claude subscription - useful when an API key runs out of credit, or before there is one at all.

    npm i -g @anthropic-ai/claude-code     # or any Claude Code install
    claude auth login                      # once, on the machine that runs this backend
    # then:  LC_MODEL=claudecli:sonnet      # or pick it per chat in the UI

After signing in, press **Check again** (Integrations → AI models, or in the model menu): the backend re-reads the CLI
at once, so nothing has to be restarted or reloaded. The CLI is found wherever it is installed - `claude.exe` from the
installer, a `claude.cmd` npm shim on Windows, or plain `claude` on PATH - and `LC_CLAUDE_BIN` pins a full path.
It also counts as signed in when the backend's own environment carries `ANTHROPIC_API_KEY` (or a Bedrock/Vertex setup).

How it works: every agent step spawns `claude --print` **in the background** - no terminal window, no interactive
session, nothing saved in `~/.claude/projects`. The conversation goes in on stdin and the answer comes back on stdout,
streamed, so the chat UI, the approval cards, the browser checks and the change ledger all behave exactly as with
OpenAI. The CLI runs with its own brain switched off (`--system-prompt-file` = the Livecrafts prompt, `--tools ""`,
`--safe-mode`, `--strict-mcp-config`) in an empty temp folder, so it cannot touch this project: it only answers.

Because the CLI has no function-calling API, the tools are described in the system prompt and asked for in
`<tool_call>{"name":…,"input":{…}}` blocks, which the provider turns back into real tool calls. That is a little less
reliable than OpenAI's native tool calling and each step pays the CLI's start-up (~1-3 s), so keep it for the days an
API key is unavailable. Screenshots are still seen (images go in as `stream-json` image blocks).
**Voice mode does not run on it** - dictation and speech use the OpenAI key, so voice needs `OPENAI_API_KEY` whatever
the chat model is.

Switching in the UI: the pill next to the composer (app **and** the on-site widget) lists every model that can answer
right now, and says why each of the others cannot. The list is re-read every time the menu opens, so a key added in
Integrations or a `claude auth login` in a terminal shows up without reloading the page. The choice is remembered per
browser and sent with each message; "Default" falls back to `LC_MODEL` or the site's own model (WordPress → Settings →
Livecrafts Assistant, which also accepts `claudecli:sonnet`).

## One record of every change

The **site's change ledger** (in WordPress, written by the plugin) is the only record: drafts, live changes, resets, edits made
in wp-admin / Elementor, and - since plugin 0.13 - theme-file edits (full before/after). A chat only keeps a pointer to each
change it made (`pluginId`) and re-reads their state from the ledger whenever it is opened, so a change reverted in the page
widget, in wp-admin or in another chat shows as reverted here too. Reverting works from any of them (`POST /changes/<id>/revert`);
"Discard all" also puts back theme files edited since the last release, Deploy accepts them into the release, and a reset to a
release restores files edited after it. `data/backups/` is only a fallback for the hosting-account route (an old plugin).

## Voice mode (widget)
The mic button in the chat turns on hands-free voice: the microphone stays open, a pause ends what you said (no Enter),
it is transcribed (`POST /voice/transcribe`) and sent as a normal chat message; answers are read aloud sentence by
sentence (`POST /voice/speak`). Everything stays visible in the chat. Say "yes" / "no" to approvals, "stop" to
interrupt work, "stop talking" to cut the answer short, "goodbye" to end. Talking over an answer interrupts it. After a
change the page reloads once the answer was spoken, and voice mode resumes. Needs plugin 0.11+ (it lets the chat frame
use the microphone). Without an OpenAI key the browser's own speech recognition and voices are used where available.

## Who may call what
| Caller | Auth | Can |
|---|---|---|
| App / admin panel | `LC_API_TOKEN` (or localhost without one) | everything |
| Chat in the WordPress widget | `X-Livecrafts-Widget: <token>` signed by the site for the logged-in person | its own site only: chats, approvals, files, the person's-browser line |

## Files
| File | Job |
|---|---|
| `src/agent.ts` | The `ToolLoopAgent`: model, system prompt (drafts, native sources, checks, notes), approvals, browser views. |
| `src/tools.ts` | Tools: site_status / site_history / change_details, notes, page map, read_post, make_change, create_page, revert_change, media, browser, theme files (read; writes only when allowed). |
| `src/verify.ts` | The automatic checks after each change. |
| `src/browser.ts` | Headless Edge/Chrome: read, inspect (computed styles + winning rules), screenshot, design, page audit, screenshot diff. |
| `src/bridge.ts` | The plugin's REST API (drafts, history, notes, preview tokens) + core REST reads; credits the person. |
| `src/auth.ts` | Widget token verification. |
| `src/jobs.ts` | Job runner: persist, approvals, stop/continue, site context at the start of each run, usage per model call. |
| `src/changes.ts` | A chat's pointers into the site history (revert, diff). |
| `src/usage.ts` | `data/usage/*.jsonl` (model, tokens per call), `data/logs/*.jsonl` (+ live follow). |
| `src/eyes.ts` | The person's own browser (widget open) as the assistant's eyes. |
| `src/voice.ts` | Voice mode: speech to text and text to speech (OpenAI audio API, key stays on the server). |
| `src/images.ts` | AI image generation (OpenAI image API, key stays on the server). |
| `web/` | React UI: the app, and the widget (chat, click panel without AI, site history). |
| `test/` | `fakeSite.ts` (plugin 0.10 API in memory), `smoke.ts`, `features.ts`, `verify-browser.ts`, `demo.ts`. |

## Template library (phase 5)
The plugin (0.14+) ships 25 ready sections as shortcodes. The assistant never writes their markup:
1. `analyze_design` now returns `layout` (width, height, padding and content width of the page's own sections, plus page background / text colour).
2. `find_components` lists matching templates (`source: "template"`); `get_component source "template"` shows attributes and row fields.
3. `place_component source "template" id attrs items fit` builds ONE shortcode (`src/library/templates.ts`), measured `fit: "auto"` adapts it
   (content width, padding, radius, button colour, background; only when they read well together), places it as a draft (Elementor shortcode widget or shortcode block)
   and the real-browser check fails if the `data-lc-template` marker is not on the draft page.
4. `template_usage` answers which templates are used where; the result of `place_component` has `usedTemplate` (shortcode, fit + why, proof, `?lc_templates=1` link).
Skill: `skills/templates`. Tests: `test/templates.ts` (pure) and scenario 2b in `test/components.ts`. In the chat the change reads "Add the faq template".

## Blog posts from a title
The person gives only a title (widget: **More → New blog post**, or the console's page button next to the mic, or just
asking in chat / by voice). The assistant loads `skills/blog-post`, reads the blog's categories and tags (`list_terms`),
writes the post (intro, h2 sections, conclusion; tone and length as asked - default professional, about 800 words),
the SEO meta description and excerpt, picks categories and tags (existing ones first), and sets ONE featured image:
* **AI generated** - `generate_image` (OpenAI `gpt-image-1`), uploaded to the Media Library with alt text;
* **Upload** - the image the person attached (`upload_media_from_chat`);
* **Media Library** - an image the person picked in the form, or one `find_media` finds;
* or none.
`create_blog_post` saves it all as a WordPress draft in one step (plugin 0.15+). Image generation and the post each need
approval in "every change" mode. The post is refined like any page (click, chat, voice) and published with Deploy.
Tests: `test/blog.ts`.

## Known limits
* Storage is JSON files (`data/`), and site Application Passwords and secrets sit in `data/` - fine for one server;
  move to a database with encrypted secrets before multi-tenant use.
* The backend's own browser cannot open unpublished (draft) pages; new pages are checked by the person in the
  preview, and after deploy.

### Staging Team Room bridge

Deploy the backend changes to staging first. On a trusted computer with a current
staging checkout, Node 22+, Git, and signed-in Codex and Claude CLIs, run from
the backend directory in Bash. Copy the owner's session token from AI Team →
Connect AI. Paste it at the hidden prompt. Keep the worker running.

```bash
(
  read -rsp 'Staging owner token: ' LIVECRAFTS_STAGING_TOKEN
  echo
  export LIVECRAFTS_STAGING_TOKEN
  npm run team:bridge
)
```

For a single CLI use `npm run team:bridge -- codex` or `npm run team:bridge -- claude`.
Set LC_CODEX_BIN or LC_CLAUDE_BIN for custom executable paths. Stop with Ctrl+C.
Restart with a fresh token after a 401 or 403. Never commit a session token.

Type a name anywhere in a staff message (for example “Hi Codex” or
“@Claude and @Antigravity”) or click a name to insert it. Each named agent
gets one request per message. @everyone targets online workers, defaulting to
Codex and Claude when none are online. Plain messages without names stay in
the shared history. Agent replies do not trigger more replies.

Antigravity requires LC_ANTIGRAVITY_BIN pointing to a trusted noninteractive
adapter that reads a prompt on stdin and returns plain text on stdout.
The desktop launcher alone does not provide this interface.

Staff can initiate requests that consume local AI usage.
The worker sends the complete room history and up to three matching committed backend
source excerpts from local HEAD to the selected provider. It posts the answer
to the shared room. Keep the checkout current and use only with trusted staff.
No inbound port is needed. The worker polls staging every three seconds when idle.

The single-process backend queues requests in order per agent in its data
directory. A request expires after 35 seconds unclaimed or 180 seconds claimed.
Expired requests are reported on the next room refresh or bridge poll. Retry
manually after a disconnect. Clearing the room invalidates pending replies.
For verification send “Hi Codex”, “Hi Claude”, then “@everyone hello”. Expect one reply per selected agent. Run the isolated tests with
`node --import tsx test/team-bridge.mjs`.
