# Moving the backend from Hostinger to Railway

Why: Hostinger runs the backend as two processes and stops an idle one after 5 minutes; chats, website boxes and
browser streams are kept in memory per process, so requests that reach the other process fail (502 from the site
router, "no sandbox site"). Railway runs ONE always-on process with a disk. Hostinger keeps the WordPress sites.

## 1. Service (Railway project `livecrafts`, environment `production`)

- New service from the GitHub repo `livecrafts-backend`, branch `staging`. It builds from the `Dockerfile`
  (Playwright image: Node + Chromium + fonts; the chat UI is built into `web/dist`; starts `node server.js`).
- Settings: replicas **1** (never more: state is per process), restart policy **Always**, healthcheck `/health`,
  draining 30 s, "Wait for CI" on (so a red test run does not deploy).
- Volume mounted at `/data`, 5 GB to start.
- Memory: 2 GB (backend ~0.5 GB + the server's Chrome; about 3-4 pages at once). The browser is the server's own
  Chrome (`LC_BROWSER=server`, set in the Dockerfile): the backend's tools and the agents in the website boxes share
  it through `/sandbox/cdp`, one context per chat. Steel is not used; it can come back later by removing that variable.

## 2. Variables

| Name | Value |
| --- | --- |
| `HOST` | `0.0.0.0` |
| `LC_DATA_DIR` | `/data` |
| `LC_PUBLIC_URL` | `https://livecrafts-staging.project-in-progress.com` (after step 4; the Railway address until then) |
| `LC_API_TOKEN`, model keys, … | the same as the Hostinger site's environment variables (hPanel shows names only; values from Samir's `.env`) |

`PORT` is set by Railway. `RAILWAY_ENVIRONMENT_ID` (set by Railway) switches on carrying on with chats that a deploy
cut off (`LC_AUTO_RESUME=0` turns it off).

## 3. Data

On the old server, signed in as the owner: `GET /admin/data/export` downloads the data folder (sites, chats,
accounts, saved settings and secrets; local WordPress boxes, thumbnails and logs are left out). On the new one:
`POST /admin/data/import?confirm=replace` with the file as the body; it keeps a copy of what was there
(`data-before-import-*` next to the folder) and restarts. Stop running chats first (it refuses while one works).

## 4. Domain

Railway → service → Networking → custom domain `livecrafts-staging.project-in-progress.com`; Railway shows a CNAME
(and a TXT for verification). In Hostinger DNS for `project-in-progress.com` replace the current record for
`livecrafts-staging` with that CNAME. Until DNS moves, the Railway address works on its own.

## 5. Afterwards

- GitHub Actions: stop the Hostinger deploy for `staging` (clear `LC_DEPLOY_DOMAIN` in the staging environment).
- Stop the Node.js app on Hostinger once Railway has run for a day.
- A deploy restarts the server: running chats are marked interrupted and carry on by themselves after the restart
  (`JobRunner.resumeAfterRestart`, chats cut off in the last 30 minutes).
