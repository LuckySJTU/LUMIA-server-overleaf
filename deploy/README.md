# Lumia Overleaf Docker deployment

## Files

- `deploy/overleaf.lumia.env.example`: runtime environment template
- `deploy/docker-compose.lumia.yml`: Mongo, Redis, and the Overleaf CE container
- `deploy/build-image.sh`: image build script
- `deploy/deploy.sh`: compose deployment script
- `deploy/texlive-packages.lumia.md`: curated TeX Live package manifest for Lumia
- `deploy/nginx/overleaf-public.conf.example`: host Nginx TLS reverse-proxy example

## Prepare

1. Copy `deploy/overleaf.lumia.env.example` to `deploy/overleaf.lumia.env`.
2. Fill in at least:
   - `OVERLEAF_SITE_URL`
   - `OVERLEAF_SESSION_SECRET`
   - `WEB_API_PASSWORD`
   - `OVERLEAF_LDAP_BIND_CREDENTIALS`
3. Configure email delivery before you rely on invitations, password resets, or account activation.
   - Copy the SMTP host/port/auth/TLS settings from `/etc/slurm-mail/slurm-mail.conf` into the `OVERLEAF_EMAIL_*` variables in `deploy/overleaf.lumia.env`.
   - On Lumia that file is owned by `root`, so you need sudo/root access to read it.
   - Keep `OVERLEAF_APP_NAME=LUMIA Overleaf`.
   - Set `OVERLEAF_EMAIL_FROM_ADDRESS` to a branded sender such as `"LUMIA Overleaf <noreply@your-domain>"`.
4. Review the LDAP search filter.
   - This setup assumes Lumia LDAP users log in with `uid`, so the default filter is `(uid={{username}})`.
5. Keep `OVERLEAF_LDAP_OVERLEAF_EMAIL_DOMAIN=lumia.cn` unless you want a different local Overleaf email suffix.
6. If you plan to publish the service on the public Internet behind HTTPS, keep:
   - `OVERLEAF_HTTP_BIND_IP=127.0.0.1`
   - `OVERLEAF_SITE_URL=https://your-domain`
   - `OVERLEAF_SECURE_COOKIE=true`
7. GitHub sync is controlled by the server-side `GITHUB_SYNC_*` variables.
   - Keep `GITHUB_SYNC_ENABLED=true` to expose the GitHub sync panel and API.
   - `GITHUB_SYNC_ROOT_DIR` controls the temporary git checkout location inside the container.
   - `GITHUB_SYNC_GIT_TIMEOUT_MS` controls the git command timeout.
   - `GITHUB_SYNC_PROXY_URL` is used by Git and GitHub API/OAuth requests on the server. It is not sent to the browser or stored per project. If unset, the backend uses `http://192.168.102.101:7890`; set it to `none`, `off`, `false`, `direct`, or an empty value to disable the proxy. Use HTTP(S) or direct access for the GitHub App.
   - To let users connect their GitHub accounts instead of entering personal tokens, configure the [optional GitHub App](#github-app).
   - Overleaf review comments and tracked changes are mirrored through the server-generated `.overleaf/review.json` file in the linked GitHub repository. Keep this metadata file in sync with text changes made outside Overleaf to preserve review anchors.
8. Keep `OVERLEAF_MONGO_IMAGE=mongo:8.0`.
   - Current Overleaf startup checks require MongoDB 8.0 or newer.
9. `OVERLEAF_TEXLIVE_SCHEME` controls the base TeX Live scheme installed by `install-tl`.
   - Default is `scheme-medium`.
   - The official TeX Live guide describes `medium` as `small + more packages and languages`, while `small` already includes `basic + xetex, metapost, a few languages`.
   - This is more stable than starting from `scheme-basic` and then asking `tlmgr` to install many large collections in one step.
10. `OVERLEAF_TEXLIVE_EXTRA_PACKAGES` controls extra LaTeX packages installed after the base scheme.
   - Default is `"collection-langcjk microtype tools caption booktabs multirow cleveref mathtools todonotes xcolor hyperref enumitem algorithms algorithmicx natbib biblatex biblatex-gb7714-2015 biber url xurl units wrapfig float sttools adjustbox threeparttable tablefootnote soul ulem listings pgf pgfplots siunitx makecell preprint forloop xifthen ifmtarg cmap psnfss textcase changepage datetime fmtcount fancyhdr lastpage titlesec needspace kvoptions tcolorbox fontawesome5 xcharter fontaxes mweights newtx zlmtt extsizes geometry colortbl forest elocalloc changes xstring truncate bclogo mdframed zref lipsum tocloft bbding epigraph nextpage minitoc textgreek cjk greek-fontenc cbfonts cbfonts-fd silence tikzfill ifoddpage relsize inconsolata upquote placeins"`.
   - This keeps Chinese and common typography support on top of `scheme-medium`.
   - The default now also covers a broader ML/NLP paper stack used by ICML, NeurIPS, ICLR, EMNLP and similar templates: `array.sty`, `tabularx.sty`, `multicol.sty`, `afterpage.sty` and `xspace.sty` via `tools`, `subcaption` via `caption`, `nicefrac` via `units`, `stfloats` via `sttools`, `balance` via `preprint`, `pifont` via `psnfss`, `newtxmath` via `newtx`, `extarticle` via `extsizes`, `xifthen` plus `ifmtarg`, `datetime` plus `fmtcount`, `XCharter` plus `fontaxes`, `forest` plus `elocalloc`, `changes` plus `xstring` and `truncate`, `bclogo` with `mdframed` and TikZ support via `pgf`, `epigraph` plus `nextpage`, `CJKutf8` via `cjk`, `textgreek` with Greek font support via `greek-fontenc`, `cbfonts`, and `cbfonts-fd`, `xurl.sty` via `xurl`, `\forloop` via `forloop`, and `FloatBarrier`/`placeins.sty` via `placeins`, plus common packages for algorithms, lists, tables, fonts, notes, colors, headers/footers and hyperlinks.
   - Add more package names separated by spaces if your templates need them, for example `"collection-langcjk microtype tools caption booktabs multirow cleveref mathtools todonotes xcolor hyperref enumitem algorithms algorithmicx natbib url units wrapfig float sttools adjustbox threeparttable tablefootnote soul ulem listings pgfplots siunitx makecell preprint forloop xifthen cmap psnfss textcase changepage datetime fancyhdr lastpage titlesec needspace kvoptions tcolorbox fontawesome5 xcharter newtx zlmtt extsizes geometry colortbl minted"`.
   - If you change either TeX Live variable after the base image already exists, `deploy.sh` will build the app image first and then derive the configured patched runtime image with the requested TeX Live packages. Set `OVERLEAF_FORCE_BASE_REBUILD=true` only when you intentionally want to rebuild the full base image.
   - Conference template files themselves such as `icml2026.sty`, `neurips_2026.sty`, `iclr2026_conference.sty`, or ACL/EMNLP style files are not installed from TeX Live. Those still need to live inside the project source tree.
   - The curated build-from-scratch package manifest is tracked in [texlive-packages.lumia.md](/Users/yxwang/Documents/codex_lumia/LUMIA-server-overleaf/deploy/texlive-packages.lumia.md).
11. `OVERLEAF_PHUSION_BASEIMAGE_TAG` controls the parent image used by [server-ce/Dockerfile-base](/Users/yxwang/Documents/codex_lumia/LUMIA-server-overleaf/server-ce/Dockerfile-base).
   - Default is `phusion/baseimage:noble-1.0.2`.
   - If your Docker daemon's mirror rate-limits Docker Hub, point this to a locally loaded image tag or another reachable registry path.

## GitHub App

1. [Register a GitHub App](https://github.com/settings/apps/new) under the operator's personal account or an organization. Use a unique name and set Homepage URL to the public HTTPS origin from `OVERLEAF_SITE_URL`, including any nonstandard port.
2. Set **Callback URL** to `<OVERLEAF_SITE_URL>/github-sync/oauth/callback` without a trailing slash. Keep **Expire user authorization tokens** enabled. Leave **Request user authorization (OAuth) during installation**, **Enable Device Flow**, and **Webhook → Active** unchecked. Leave Setup URL blank. Authorization starts in an authenticated Overleaf session, separately from installation.
3. Set **Repository permissions → Contents** to **Read and write**. Leave **Metadata** read-only and other permissions unset. No Actions workflow permission is required for ordinary project files. Select **Any account** for users with their own repositories. Marketplace listing is not required.
4. Copy the app slug (from `github.com/apps/<slug>`) and **Client ID** (not the numeric App ID). Generate a **Client secret**. This user-token flow does not use a GitHub App private key or a shared installation token.
5. Set the following in the untracked server file `deploy/overleaf.lumia.env`. Generate the last value once using `openssl rand -base64 32`. Keep it stable across deployments, back it up securely outside MongoDB, and never commit real secrets. A lost or replaced key requires users to reconnect.

   ```dotenv
   GITHUB_SYNC_ENABLED=true
   GITHUB_SYNC_APP_SLUG=<app-slug>
   GITHUB_SYNC_CLIENT_ID=<client-id>
   GITHUB_SYNC_CLIENT_SECRET=<client-secret>
   GITHUB_SYNC_TOKEN_KEY=<base64-encoded-32-byte-key>
   ```

6. Once the updated service is running, the repository owner installs the app on **Only select repositories** via `https://github.com/apps/<slug>/installations/new`. An organization owner may need to approve it. Each collaborator connects their own GitHub account under **Account settings → GitHub 账号**. The browser needs access to the callback URL; the server needs outbound access to `github.com` and `api.github.com`.

Owners and project administrators manage the shared repository and branch. Project readers can compare and project writers can pull or push, subject to their own GitHub access and the app installation. Branch protection still applies. Pulling makes the imported files visible to project members even without GitHub access. The app uses encrypted per-user credentials, refreshes expiring tokens on demand and does not grant access via the project owner's account.

Disconnecting removes the local credentials and attempts to revoke that user's token without unlinking any projects or uninstalling the app. For manual mode leave the four app fields empty. An explicitly entered personal token overrides the connected identity for that request only; anonymous reads of public repositories remain available.

## Release announcements

Edit `services/web/app/src/Features/Tutorial/ReleaseNotes.mjs` and deploy the
updated web service. Set the eligibility condition, title, paragraphs, and an
optional action with a site-relative link. Use a new `lumia-release-...` key
(letters, digits and hyphens) for each announcement. Keep the key for copy
edits, or return `null` to turn the announcement off.

The next visible project list or editor page claims the current announcement
once per signed-in account, across tabs and devices. The server records the
claim in `completedTutorials` before returning the text. Only the current
announcement is offered; older ones do not queue up.

## Personal and operations support links

- `OVERLEAF_PERSONAL_WEBSITE_URL` defaults to `https://github.com/LuckySJTU`.
- `OVERLEAF_OPERATIONS_SUPPORT_URL` defaults to `/support`.
- Set either value to an empty string to hide that link. The editor help menu uses the same community links as the site footer.
- A custom `OVERLEAF_LEFT_FOOTER` or `OVERLEAF_RIGHT_FOOTER` replaces the corresponding default list. Keep `group: "lumia-community"` on custom entries that should also appear in the editor help menu.
- `/support` contains a text-only QR code, not a payment request. It encodes only the thank-you message in the generator, with no URL or payment data.
- Regenerate the PNG with `node services/web/scripts/generate-lumia-support-qr.mjs` after installing the existing web development dependencies.

## Build

```bash
./deploy/build-image.sh ./deploy/overleaf.lumia.env
```

Notes:

- The build now uses the repo's local [server-ce/Dockerfile-base](/Users/yxwang/Documents/codex_lumia/LUMIA-server-overleaf/server-ce/Dockerfile-base), which installs Node 22 and npm 11.6.2.
- This avoids failures from stale external `sharelatex/sharelatex-base:latest` images that still carry Node 16.
- The first base-image build is heavy because it includes TeX Live. Later runs reuse the local Docker cache and the existing `lumia-overleaf-base:latest` image.
- If you intentionally want to rebuild the base image, set `OVERLEAF_FORCE_BASE_REBUILD=true` in the env file.
- When `OVERLEAF_TEXLIVE_EXTRA_PACKAGES` is set and `OVERLEAF_IMAGE` points at a `:texlive-patched` tag, `deploy.sh` builds the source app image as `:latest`, then derives the patched image. This keeps source redeploys from overwriting the TeX Live patched runtime image.
- If the build fails while pulling `phusion/baseimage:noble-1.0.2` with a mirror-side `429 Too Many Requests`, either retry later or load the image locally and point `OVERLEAF_PHUSION_BASEIMAGE_TAG` at that local tag.
- If TeX package installation fails near the end of a long `tlmgr install`, the visible final package line is often just the last meta-package processed, not the real failing dependency. Installing a larger built-in scheme first is usually more reliable.

## Deploy

```bash
./deploy/deploy.sh ./deploy/overleaf.lumia.env
```

If you previously started the stack with `mongo:6.0` and this is still a fresh deployment with no data you need to keep, remove the old Mongo data directory before redeploying so the new container can initialize cleanly:

```bash
rm -rf deploy/data/mongo
```

## Patch an already built image with extra TeX packages

If the site is already deployed and you only want to add a few missing TeX packages, you do not need to rebuild the full base image. Build a small derived image on top of the app image instead:

```bash
./deploy/extend-texlive-image.sh ./deploy/overleaf.lumia.env placeins
```

`placeins.sty` comes from the TeX Live `placeins` package, so the command above is the direct fix for the error you posted. Replace `placeins` with another TeX Live package name when patching a different missing file.

After the derived image is built, point `OVERLEAF_IMAGE` at the new tag and restart the stack:

```bash
sed -i 's#^OVERLEAF_IMAGE=.*#OVERLEAF_IMAGE=lumia-overleaf:texlive-patched#' deploy/overleaf.lumia.env
docker compose --env-file deploy/overleaf.lumia.env -f deploy/docker-compose.lumia.yml up -d
```

This approach is useful for one-off incremental fixes. For long-term reproducibility, also add the same packages to `OVERLEAF_TEXLIVE_EXTRA_PACKAGES`; future `deploy.sh` runs will preserve the patched runtime image instead of overwriting it with the app build.

## Online backup

If you want a low-friction recurring backup without taking Overleaf offline, use the helper script:

```bash
./deploy/backup-overleaf.sh ./deploy/overleaf.lumia.env
```

By default it writes a timestamped backup under `deploy/backups/` and includes:

- a logical MongoDB dump of the `sharelatex` database via `mongodump`
- a tarball of `deploy/data/overleaf`
- a Redis snapshot copied after `BGSAVE`
- a small manifest and SHA256 checksums

You can override the backup destination with a second argument:

```bash
./deploy/backup-overleaf.sh ./deploy/overleaf.lumia.env /srv/overleaf-backups
```

Notes:

- This is an online backup, so it avoids a maintenance window.
- MongoDB is backed up logically, which is safer than copying `deploy/data/mongo` while the server is live.
- `deploy/data/overleaf` is archived directly from disk and is usually fine for routine backups on a small instance.
- For major upgrades or migration dry runs, it is still worth taking one extra short offline backup.

## Restore from backup

To restore a backup created by `backup-overleaf.sh`, use the restore helper:

```bash
./deploy/restore-overleaf.sh ./deploy/overleaf.lumia.env ./deploy/backups/2026-04-01-150517 --yes
```

Behavior:

- stops the Overleaf stack
- verifies `SHA256SUMS` when present
- moves the current `deploy/data/{mongo,redis,overleaf}` directories into `deploy/restore-safety/<timestamp>/`
- restores `overleaf-data.tar.gz`
- restores Redis from `redis-dump.rdb.gz` when present
- starts Mongo alone, restores the logical Mongo dump, then starts the full stack

Notes:

- This is intentionally an offline restore. Do not try to overwrite a live instance in place.
- The script keeps the pre-restore data under `deploy/restore-safety/` instead of deleting it.
- After recovery is confirmed, you can manually clean up old safety copies and old backups.

## HTTPS

For public deployment, do not expose Overleaf itself directly on a public port with TLS disabled. The recommended layout is:

- Overleaf listens only on `127.0.0.1:${OVERLEAF_HTTP_PORT}`
- A host-level reverse proxy such as Nginx terminates TLS on `443`
- The proxy forwards requests to `http://127.0.0.1:${OVERLEAF_HTTP_PORT}`

Required Overleaf settings:

- `OVERLEAF_HTTP_BIND_IP=127.0.0.1`
- `OVERLEAF_SITE_URL=https://your-domain`
- `OVERLEAF_SECURE_COOKIE=true`
- Keep `OVERLEAF_TRUSTED_PROXY_IPS` including `loopback`

Why these matter:

- `OVERLEAF_SITE_URL` must use the final public `https://` origin so redirects, links, and callback URLs are generated correctly.
- `OVERLEAF_SECURE_COOKIE=true` makes session cookies carry the `Secure` flag.
- Overleaf already runs with `behindProxy: true`; it trusts proxy headers according to `OVERLEAF_TRUSTED_PROXY_IPS`.
- Your reverse proxy must send `X-Forwarded-Proto https`, `X-Forwarded-For`, and `Host`, and must preserve WebSocket upgrade headers for realtime collaboration.

A host Nginx example is provided in [overleaf-public.conf.example](/Users/yxwang/Documents/codex_lumia/LUMIA-server-overleaf/deploy/nginx/overleaf-public.conf.example).

Typical rollout:

```bash
sed -i 's#^OVERLEAF_HTTP_BIND_IP=.*#OVERLEAF_HTTP_BIND_IP=127.0.0.1#' deploy/overleaf.lumia.env
sed -i 's#^OVERLEAF_SITE_URL=.*#OVERLEAF_SITE_URL=https://overleaf.example.com#' deploy/overleaf.lumia.env
grep -q '^OVERLEAF_SECURE_COOKIE=' deploy/overleaf.lumia.env \
  && sed -i 's#^OVERLEAF_SECURE_COOKIE=.*#OVERLEAF_SECURE_COOKIE=true#' deploy/overleaf.lumia.env \
  || echo 'OVERLEAF_SECURE_COOKIE=true' >> deploy/overleaf.lumia.env

docker compose --env-file deploy/overleaf.lumia.env -f deploy/docker-compose.lumia.yml up -d
```

After that, install and enable a host-side TLS proxy using your certificate files.

## First admin bootstrap

When `EXTERNAL_AUTH=ldap` is enabled, self-service registration is disabled and LDAP login will not create new Overleaf users.

Use the launchpad page to create the first local Overleaf account record for the admin, then authenticate with LDAP:

```text
http://YOUR_HOST_OR_IP:38080/launchpad
```

## External accounts under LDAP

When LDAP is the default authentication method, site admins can still create fully independent external accounts that sign in with email and password.

- Admins open `/admin/external-users`
- Enter one or more external email addresses
- Overleaf creates independent local accounts and sends activation emails
- Invited users set their password from the activation link
- Invited users sign in through `/login/external`

This is separate from LDAP-backed users:

- External accounts are independent Overleaf accounts with their own password
- They are not secondary emails on an admin account
- Ordinary users cannot create external accounts for other people
- External-account users can still change their own primary email through account settings
- LDAP-backed users are treated as read-only for email changes in account settings
- LDAP-backed users should generally keep their mapped Overleaf email unchanged unless you also change the LDAP-to-Overleaf lookup rule

## Pre-provision normal LDAP users

Normal LDAP users must already exist in Overleaf before they can log in. Two supported ways are:

- Invite them from an existing project, which creates a holding account that LDAP login can activate.
- Pre-create them with the helper script inside the running container:

```bash
docker exec -it lumia-overleaf bash -lc \
  "cd /overleaf/services/web && node scripts/provision_ldap_user.mjs --email=user@example.com"
```

You can also set names and admin status:

```bash
docker exec -it lumia-overleaf bash -lc \
  "cd /overleaf/services/web && node scripts/provision_ldap_user.mjs --email=user@example.com --first-name=Given --last-name=Family --admin"
```

## Batch sync Lumia LDAP users

If you want to bulk import LDAP users into Overleaf, use:

```bash
docker exec -it lumia-overleaf bash -lc \
  "cd /overleaf/services/web && node scripts/sync_ldap_users_to_overleaf.mjs"
```

Dry run:

```bash
docker exec -it lumia-overleaf bash -lc \
  "cd /overleaf/services/web && node scripts/sync_ldap_users_to_overleaf.mjs --dry-run"
```

Behavior:

- Search under `ou=People,dc=sugon,dc=com`
- Read `uid` and `cn`
- Create Overleaf users as `uid@lumia.cn`
- Set the Overleaf display name from `cn`
- LDAP login also resolves Overleaf accounts with the same `uid@lumia.cn` rule
- Leave existing Overleaf users untouched

## Enabled behavior

- LDAP login uses `192.168.102.101:389`.
- Only users already present in Overleaf can log in.
- Existing holding accounts are activated on first successful LDAP login.
- Review/comments UI is enabled with `OVERLEAF_ENABLE_COMMENTS=true`.
