# deploy-pipeline

Shared GitHub Actions reusable workflow that deploys any repo under
`vjymisal0` to `<name>.vijaymisal.tech` automatically on every push to
`main`. This repo holds no app code and no secrets — just the workflow and
the two deploy scripts it runs (CI-adapted copies of the ones in
`D:/projects/.claude/skills/deploy-vijaymisal/`).

## One-time setup per target repo

1. Add repo secrets (Settings -> Secrets and variables -> Actions):
   - `CF_DNS_TOKEN` — Cloudflare API token, "Edit zone DNS" for `vijaymisal.tech`. Same token used everywhere else in this pipeline.
   - `CLOUDFLARE_API_TOKEN` — only for `type: pages` repos. Cloudflare API token scoped to Account -> Cloudflare Pages -> Edit. Also picked up natively by the `wrangler` CLI, so no `wrangler login` is needed in CI.
   - `RENDER_API_KEY` — only for `type: render` repos. From dashboard.render.com -> Account Settings -> API Keys.

2. Add `.github/workflows/deploy.yml` to the repo:

   **Static / buildable site (Cloudflare Pages):**
   ```yaml
   name: Deploy
   on:
     push:
       branches: [main]
   jobs:
     deploy:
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
     deploy:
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

1. GitHub Actions checks out the pushed repo, plus this repo's `scripts/`.
2. For `type: pages`: installs wrangler, runs `deploy-pages.mjs` — creates
   the Pages project if missing, builds, deploys, attaches the custom
   domain, creates the CNAME.
3. For `type: render`: runs `deploy-render.mjs` — creates the Render
   service if missing (or triggers a redeploy), waits for it to go live,
   attaches the custom domain, creates the CNAME.

Both scripts are idempotent — safe to run on every push.

## Known tradeoff (Render)

Render's own GitHub integration already auto-deploys on push once a service
exists (`autoDeploy: 'yes'`, set at creation). Having this workflow *also*
call `deploy-render.mjs` on every push means a service that already exists
gets a second, redundant deploy triggered alongside Render's own. Harmless
on the free plan (just uses a bit more build-minute quota) but worth
knowing about — the workflow's actual job for an already-created Render
service is really just "keep the custom domain/DNS steps idempotent," not
"cause the deploy."

## Adding a new repo to the pipeline

There's no auto-detection on repo creation — you add the `deploy.yml` file
(above) and secrets to a repo once, deliberately. That's intentional: an
opt-in file is a much safer trigger than trying to guess from repo contents
whether something should go live on the internet.
