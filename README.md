# deploy-pipeline

Shared GitHub Actions reusable workflow that deploys any repo under
`vjymisal0` to `<name>.vijaymisal.tech` automatically on every push to
`main`. This repo holds no app code and no secrets — just the workflow and
the two deploy scripts it runs (CI-adapted copies of the ones in
`D:/projects/.claude/skills/deploy-vijaymisal/`).

## Quick-start checklist (new repo)

1. Decide the type: **`pages`** (static site or one with a build step —
   React/Vite/plain HTML, no long-running server) or **`render`**
   (Express/Node server, database, anything that needs to stay running).
2. If the app needs credentials at build or runtime (a database URI, a
   Mapbox/API token, etc.) — get those from wherever the app's original
   author put them (own accounts, existing `.env.example` in the repo) and
   add them as **repo secrets**, never commit them. See
   [Secrets & security](#secrets--security).
3. Add the repo secrets listed under [One-time setup](#one-time-setup-per-target-repo).
4. Add `.github/workflows/deploy.yml` (templates below).
5. Push to `main`. Check the Actions tab; verify with:
   ```bash
   node -e "fetch('https://<name>.vijaymisal.tech').then(r=>console.log(r.status))"
   ```
   (not `curl` — this machine's TLS stack has a known issue that produces
   false negatives on some Cloudflare certs.)

## One-time setup per target repo

1. Add repo secrets (Settings -> Secrets and variables -> Actions):
   - `CF_DNS_TOKEN` — Cloudflare API token, "Edit zone DNS" for `vijaymisal.tech`. Same token used everywhere else in this pipeline.
   - `CLOUDFLARE_API_TOKEN` — only for `type: pages` repos. Cloudflare API token scoped to Account -> Cloudflare Pages -> Edit. Also picked up natively by the `wrangler` CLI, so no `wrangler login` is needed in CI.
   - `RENDER_API_KEY` — only for `type: render` repos. From dashboard.render.com -> Account Settings -> API Keys.
   - Any app-specific secrets the code needs (e.g. `MONGODB_URI`, `VITE_MAPBOX_TOKEN`, `JWT_SECRET`) — see [Secrets & security](#secrets--security) for how these flow into the build/runtime without ever touching this repo.

2. Add `.github/workflows/deploy.yml` to the repo:

   Both templates run the repo's own checks first and deploy only if they
   pass. `ci.yml` needs `workflow_call:` next to `pull_request:` under `on:`.

   **Static / buildable site (Cloudflare Pages):**
   ```yaml
   name: Deploy
   on:
     push:
       branches: [main]
   jobs:
     check:
       uses: ./.github/workflows/ci.yml
     deploy:
       needs: check
       uses: vjymisal0/deploy-pipeline/.github/workflows/reusable-deploy.yml@main
       with:
         name: quickdraw          # -> quickdraw.vijaymisal.tech
         type: pages
         distDir: dist            # "." if there's no build step
         buildCommand: npm run build   # omit if there's no build step
       secrets: inherit
   ```

   **Persistent server (Render):**
   ```yaml
   name: Deploy
   on:
     push:
       branches: [main]
   jobs:
     check:
       uses: ./.github/workflows/ci.yml
     deploy:
       needs: check
       uses: vjymisal0/deploy-pipeline/.github/workflows/reusable-deploy.yml@main
       with:
         name: stamped            # -> stamped.vijaymisal.tech
         type: render
         branch: master
         buildCommand: npm install
         startCommand: npm start
       secrets: inherit
   ```

`secrets: inherit` only forwards secrets that exist on the calling repo —
it's safe to include even if a repo only has `CF_DNS_TOKEN` set.

## What happens on push

0. The calling repo's `check` job runs. If it fails, nothing below happens.
1. GitHub Actions checks out the pushed repo, plus this repo's `scripts/`.
2. For `type: pages`: installs wrangler, runs `deploy-pages.mjs` — creates
   the Pages project if missing, builds, deploys, attaches the custom
   domain, creates the CNAME.
3. For `type: render`: runs `deploy-render.mjs` — creates the Render
   service if missing (or triggers a redeploy), waits for it to go live,
   attaches the custom domain, creates the CNAME.

Both scripts are idempotent — safe to run on every push.

## Apps that need their own secrets (database URIs, API keys)

Some apps need more than the pipeline's own Cloudflare/Render credentials —
e.g. a full-stack app with a MongoDB backend, or a frontend that calls a
mapping API. Two extra things to wire up beyond the checklist above:

- **Backend runtime secrets** (e.g. `MONGODB_URI`, `JWT_SECRET`): these
  need to reach the *Render service's own environment*, not just GitHub
  Actions. `deploy-render.mjs` doesn't currently push arbitrary env vars to
  Render — for now, set these directly on the Render service (dashboard ->
  service -> Environment) once, by hand. They're runtime secrets for that
  one service, not something this shared pipeline needs to see.
- **Frontend build-time secrets** (e.g. `VITE_MAPBOX_TOKEN`,
  `VITE_API_BASE_URL`): Vite bakes these into the built JS at build time.
  Add them as a repo secret, then reference them in the `buildCommand`
  input so they're set for that one build step only:
  ```yaml
  with:
    name: mapfolio
    type: pages
    distDir: dist
    buildCommand: 'VITE_MAPBOX_TOKEN=${{ secrets.VITE_MAPBOX_TOKEN }} npm run build'
  secrets: inherit
  ```
  This only works because the reusable workflow runs on `ubuntu-latest`
  (inline `VAR=value cmd` shell syntax) — don't try this pattern locally on
  Windows with `deploy.mjs`.

Never put a real value for either kind of secret directly in a `deploy.yml`
`with:` block — those are visible in plaintext in the workflow file and in
Actions logs. Only ever reference `secrets.<NAME>`.

## Secrets & security

This pipeline is designed so that **no credential ever needs to be
committed to any git repo** — pipeline repo, app repos, or this machine's
scratch files:

- Cloudflare/Render/app credentials live only as **GitHub Actions repo
  secrets** (Settings -> Secrets and variables -> Actions on each app
  repo). GitHub encrypts these at rest and redacts any value that matches
  a stored secret from workflow logs automatically.
- `secrets: inherit` on a `workflow_call` only forwards secrets that exist
  on the *calling* repo into the reusable workflow — it does not expose
  secrets from other repos, and a repo with no relevant secret set simply
  gets an empty/unset value for that input.
- This `deploy-pipeline` repo itself is intentionally public but contains
  **zero credentials** — only workflow YAML and deploy scripts that read
  tokens from `process.env` at runtime. Verified clean of any token
  pattern (`cfut_...`, `rnd_...`, etc.) in both the working tree and full
  git history before writing this doc.
- Never paste a real token value into a `deploy.yml`, a commit message, an
  issue, or this README — only ever `${{ secrets.NAME }}` references.
- If a token is ever pasted somewhere it shouldn't be (chat, a commit,
  etc.), treat it as compromised: revoke/rotate it immediately in the
  Cloudflare/Render dashboard and issue a fresh one rather than trying to
  scrub history.
- Before adding a new repo to the pipeline, quickly check it for
  already-committed `.env` files or hardcoded keys (`git log -p | grep`,
  or just `git grep` on the current tree) — this pipeline can't protect
  against a secret that was already committed to the *app's own* history
  before you started.

## Known tradeoff (Render)

Render's own GitHub integration already auto-deploys on push once a service
exists (`autoDeploy: 'yes'`, set at creation). Having this workflow *also*
call `deploy-render.mjs` on every push means a service that already exists
gets a second, redundant deploy triggered alongside Render's own. Harmless
on the free plan (just uses a bit more build-minute quota) but worth
knowing about — the workflow's actual job for an already-created Render
service is really just "keep the custom domain/DNS steps idempotent," not
"cause the deploy."

It also means Render's own deploy does not wait for the `check` job. To make
it wait, set the service's Auto-Deploy to "After CI Checks Pass" (or off) in
the Render dashboard.

## Working on this repo

Needs Node 24 or newer. There are no dependencies to install.

```bash
npm run check   # syntax of both scripts
npm test        # argument handling, API calls and the workflow's shell steps
```

The tests replace `fetch` and `wrangler` with recorders, so they need no
tokens and never deploy. CI runs the same commands and lints the workflows on
every pull request.

This repo has no deployment of its own. Callers use `@main`, so a merge here
takes effect on their next push.

## Adding a new repo to the pipeline

There's no auto-detection on repo creation — you add the `deploy.yml` file
(above) and secrets to a repo once, deliberately. That's intentional: an
opt-in file is a much safer trigger than trying to guess from repo contents
whether something should go live on the internet.

## Repos currently on this pipeline

| Repo | Subdomain | Type |
|---|---|---|
| `quickdraw` | quickdraw.vijaymisal.tech | pages |
| `GetNotes` | getnotes.vijaymisal.tech | pages |
| `stamped` | stamped.vijaymisal.tech | render |

Deployed once by hand before this pipeline existed, not yet wired to
auto-deploy on push — add `deploy.yml` to these when convenient:
`credit-card-compare-india` (credit-cards.vijaymisal.tech),
`pune-metro-3d` (pune-metro-3d.vijaymisal.tech).
