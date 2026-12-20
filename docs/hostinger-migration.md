# Deploying a Railway clone to Hostinger

This is a first launch to one dedicated Hostinger WordPress installation. Project mode creates a fresh child installation and database only after approval. It never installs at the root of project-in-progress.com. Test with a disposable project before production use. No DNS changes or hosting purchases are included.

## Project folder on an existing domain

Use the following example instead of the root installation settings below. Leave the folder absent. Use the real SSH account, verified key paths and an owner-controlled email for password recovery.

```text
LC_HOSTINGER_SSH={"domain":"project-in-progress.com","directory":"wp-remote-connection-by-sam","adminEmail":"owner@example.com","host":"ssh.example","port":65002,"user":"u123456789","keyFile":"/run/keys/hostinger","knownHosts":"/run/keys/known_hosts"}
```

Ask the sandbox agent to deploy to Hostinger. It can call hostinger_prepare and hostinger_status. The owner checks the exact domain and folder, selects the homepage and confirms in the chat menu. The agent never receives the approval code. Preparation checks for an unused folder without creating it. After approval the backend repeats the check and requests a non-overwriting install with a generated login and password. Use the configured administrator email for WordPress password recovery. If a partial installation remains after failure, inspect it in hPanel. The pipeline refuses to overwrite it. Subfolders share the parent hosting account and origin, so only deploy trusted code.

## Configure once

1. Connect Hostinger in Livecrafts Settings. The hosting account and exact domain must match the website returned by the Hostinger integration. Configure the public HTTPS backend address under Railway sandbox settings. Use a single backend instance with the included Dockerfile. The sandbox must reach the backend by HTTPS.
2. For root mode only, prepare a dedicated Hostinger WordPress installation at ~/domains/DOMAIN/public_html with the same WordPress version as the sandbox, a dedicated MySQL database and one administrator. Use an English starter install with no custom content. For both modes ensure working HTTPS, no redirects or caching, and sufficient space for backups and an extracted copy. The SSH user needs Bash, flock, tar, base64, sha256sum, curl, WP-CLI, PHP ZIP and database export/import support.
3. Enable SSH for that account. Use a dedicated SSH key and independently verify the server fingerprint before pinning it in known_hosts. For a nondefault port the entry uses [host]:port. Mount a private key file readable by the backend only (mode 0600) and a known_hosts file outside the repository and public directories. Treat the backend as privileged. The key permits access to that hosting account.
4. Set these server-only variables. Never put them in agent prompts, client configuration or source control.

```text
LC_HOSTINGER_SSH={"domain":"launch.example","host":"ssh.example","port":65002,"user":"u123456789","keyFile":"/run/keys/hostinger","knownHosts":"/run/keys/known_hosts"}
LC_HOSTINGER_APPROVAL=<unique random owner secret of at least 16 characters>
```

The JSON is an example. Use the actual hPanel SSH endpoint and port. Sign in to Livecrafts as an owner or with a configured root key. Ordinary chat auto-approval and deploy passes do not authorize this action.

## Run a migration

1. Finish and review the clone. Pause other edits. Only use a trusted sandbox. Theme and plugin PHP will run under the hosting account. Review plugin settings and uploads for embedded credentials and private data.
2. In the chat menu choose **Deploy to Hostinger**, then **Prepare migration**. This checks Hostinger, snapshots the SQLite database and applies pending changes to a separate copy. Files are copied separately, so avoid concurrent writes.
3. Select the homepage, verify the source site ID and destination, type the domain and enter the approval code in the dialog. Approval is bound to the prepared package for 15 minutes. A new build requires a new package. Closing the dialog leaves an ongoing run active. Reopen it to see progress.
4. The server transfers the ZIP over SSH, checks its digest and destination, backs up the database, wp-content, configuration and .htaccess, imports the site, rewrites URLs and checks the homepage response for the selected page ID. A failed install triggers a rollback attempt. Inspect the real site on desktop and mobile, test links, forms and admin access, and confirm generated CSS and media before launch.

## Boundaries and recovery

The package covers the standard content tables, page builder metadata, comments, terms, menus, options, plugins, themes and uploads. Hostinger keeps its users, passwords, core files and wp-config.php. Authors map to the target administrator. The transfer excludes sandbox database files, MU plugins, hidden files, transient state, Livecrafts history, roles and selected sensitive settings. Reconnect integrations and recheck plugin licenses. Custom tables containing data block the export. Multisite, shops with order data and existing production sites need a separate migration plan. The current limits are 256 MiB compressed and 1 GiB expanded. The exporter expects the standard sandbox SQLite file at /site/wp-content/database/.ht.sqlite.

Preparations and status are in memory. A backend restart loses this state. An SSH interruption, host outage or process kill can leave an incomplete installation. Check the private ~/.livecrafts/<run-id> folder, maintenance status and website before retrying. If automatic recovery did not complete, restore backup.sql to the dedicated database and content.tar.gz to the installation root together with config.bak and htaccess.bak when present. Verify the restored site before clearing maintenance mode. Retain verified backups privately and remove obsolete packages according to your retention policy. An installer success only verifies the homepage marker.

Offline checks use `node --import tsx test/hostinger-migration.ts` and `bash test/hostinger-install.sh` from the backend repository. The shell fixture simulates WP-CLI and HTTP. A real sandbox-to-Hostinger rehearsal remains necessary.
