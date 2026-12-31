#!/usr/bin/env node
// CI variant of deploy.mjs — same steps, but authenticates with a plain
// Cloudflare API token (CLOUDFLARE_API_TOKEN) instead of `wrangler login`
// OAuth, since CI runners can't do an interactive login.
//
// Usage:
//   node deploy-pages.mjs <name> [distDir] [--build "npm run build"] [--root <repoDir>]
//
// Requires env vars:
//   CLOUDFLARE_API_TOKEN  - scoped to Account:Cloudflare Pages:Edit (also
//                           picked up automatically by the wrangler CLI)
//   CF_DNS_TOKEN          - scoped to Zone:DNS:Edit for vijaymisal.tech

import { execSync, execFileSync } from 'node:child_process';
import path from 'node:path';

const WINDOWS = process.platform === 'win32';
const WRANGLER = WINDOWS ? 'wrangler.cmd' : 'wrangler';
const ACCOUNT_ID = 'c1a26117261a9908b3888ffe43cdcb1e'; // misalvijay153@gmail.com
const ZONE_ID = '0d34399c8416bd5d13863de63d528c79'; // vijaymisal.tech
const ROOT_DOMAIN = 'vijaymisal.tech';
const PROJECT_NOT_FOUND = 8000007;

function usageError(msg) {
  console.error(`Error: ${msg}\n`);
  console.error('Usage: node deploy-pages.mjs <name> [distDir] [--build "cmd"] [--root <dir>]');
  process.exit(1);
}

function parseArgs(argv) {
  const args = { distDir: '.', build: null, root: process.cwd() };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const value = () => argv[++i] ?? usageError(`${argv[i - 1]} needs a value`);
    if (argv[i] === '--build') args.build = value();
    else if (argv[i] === '--root') args.root = value();
    else if (argv[i].startsWith('--')) usageError(`unknown option ${argv[i]}`);
    else positional.push(argv[i]);
  }
  if (!positional[0]) usageError('missing <name> (becomes <name>.vijaymisal.tech)');
  args.name = positional[0];
  if (positional[1]) args.distDir = positional[1];
  if (!/^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/i.test(args.name)) {
    usageError(`"${args.name}" is not a valid subdomain label`);
  }
  return args;
}

async function cf(token, cfPath, options = {}) {
  const res = await fetch(`https://api.cloudflare.com/client/v4${cfPath}`, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...options.headers },
  });
  const body = await res.json();
  if (!body.success && !options.allow4xx) {
    throw new Error(`Cloudflare API ${cfPath} failed: ${JSON.stringify(body.errors)}`);
  }
  return body;
}

async function main() {
  const { name, distDir, build, root } = parseArgs(process.argv.slice(2));
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const dnsToken = process.env.CF_DNS_TOKEN;
  if (!token) throw new Error('CLOUDFLARE_API_TOKEN env var is not set.');
  if (!dnsToken) throw new Error('CF_DNS_TOKEN env var is not set.');

  const subdomain = `${name}.${ROOT_DOMAIN}`;
  console.log(`== ${name} -> ${subdomain} ==`);

  // 1. Ensure the Pages project exists.
  // Ask for it by name: the project list is paged, so later projects would look missing.
  const projectPath = `/accounts/${ACCOUNT_ID}/pages/projects/${name}`;
  const found = await cf(token, projectPath, { allow4xx: true });
  const missing = found.errors?.some((e) => e.code === PROJECT_NOT_FOUND);
  if (!found.success && !missing) {
    throw new Error(`Cloudflare API ${projectPath} failed: ${JSON.stringify(found.errors)}`);
  }
  let project = found.result;
  if (missing) {
    console.log(`Creating Pages project "${name}"...`);
    execFileSync(WRANGLER, ['pages', 'project', 'create', name, '--production-branch', 'main'], {
      stdio: 'inherit', shell: WINDOWS,
    });
    const refreshed = await cf(token, projectPath);
    project = refreshed.result;
  } else {
    console.log(`Pages project "${name}" already exists.`);
  }
  const pagesDevHost = project.subdomain; // e.g. quickdraw-7zg.pages.dev

  // 2. Build, if requested.
  if (build) {
    console.log(`Building: ${build}`);
    execSync(build, { cwd: root, stdio: 'inherit' });
  }

  // 3. Deploy.
  console.log(`Deploying ${path.join(root, distDir)}...`);
  execFileSync(
    WRANGLER,
    ['pages', 'deploy', distDir, '--project-name', name, '--branch', 'main', '--commit-dirty=true'],
    { cwd: root, stdio: 'inherit', shell: WINDOWS }
  );

  // 4. Attach the custom domain (idempotent).
  const domains = await cf(token, `/accounts/${ACCOUNT_ID}/pages/projects/${name}/domains`);
  const hasDomain = domains.result.some((d) => d.name === subdomain);
  if (!hasDomain) {
    console.log(`Attaching custom domain ${subdomain}...`);
    await cf(token, `/accounts/${ACCOUNT_ID}/pages/projects/${name}/domains`, {
      method: 'POST',
      body: JSON.stringify({ name: subdomain }),
    });
  } else {
    console.log(`Custom domain ${subdomain} already attached.`);
  }

  // 5. Create the CNAME record (Pages does not auto-create this).
  const dnsRes = await fetch(
    `https://api.cloudflare.com/client/v4/zones/${ZONE_ID}/dns_records?type=CNAME&name=${subdomain}`,
    { headers: { Authorization: `Bearer ${dnsToken}` } }
  );
  const dnsBody = await dnsRes.json();
  if (!dnsBody.success) throw new Error(`DNS lookup failed: ${JSON.stringify(dnsBody.errors)}`);
  if (dnsBody.result.length === 0) {
    console.log(`Creating CNAME ${name} -> ${pagesDevHost}...`);
    const createRes = await fetch(`https://api.cloudflare.com/client/v4/zones/${ZONE_ID}/dns_records`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${dnsToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'CNAME', name, content: pagesDevHost, proxied: true }),
    });
    const createBody = await createRes.json();
    if (!createBody.success) throw new Error(`DNS create failed: ${JSON.stringify(createBody.errors)}`);
  } else {
    console.log(`CNAME for ${subdomain} already exists.`);
  }

  console.log(`\nDone. https://${subdomain} (may take a minute for the certificate to activate)`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
