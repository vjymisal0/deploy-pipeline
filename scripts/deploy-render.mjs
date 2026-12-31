#!/usr/bin/env node
// Deploys a persistent-server repo (Express, etc.) to Render and wires it up
// at <name>.vijaymisal.tech. Use this instead of deploy.mjs for anything that
// needs a long-running process, a native module, or a real filesystem —
// Cloudflare Pages is edge/static-only and can't run these.
//
// Usage:
//   node deploy-render.mjs <name> --repo <githubUrl> [--branch main] [--build "npm install"] [--start "npm start"]
//
// Example:
//   node deploy-render.mjs stamped --repo https://github.com/vjymisal0/stamped --branch master
//
// Requires RENDER_API_KEY (dashboard.render.com -> Account Settings -> API Keys)
// and CF_DNS_TOKEN (see deploy.mjs) in the environment.

const OWNER_ID = 'tea-csppavt6l47c73cudre0'; // vijay's Workspace on Render
const ZONE_ID = '0d34399c8416bd5d13863de63d528c79'; // vijaymisal.tech
const ROOT_DOMAIN = 'vijaymisal.tech';

function usageError(msg) {
  console.error(`Error: ${msg}\n`);
  console.error('Usage: node deploy-render.mjs <name> --repo <githubUrl> [--branch main] [--build "cmd"] [--start "cmd"]');
  process.exit(1);
}

function parseArgs(argv) {
  const args = { branch: 'main', build: 'npm install', start: 'npm start' };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const value = () => argv[++i] ?? usageError(`${argv[i - 1]} needs a value`);
    if (argv[i] === '--repo') args.repo = value();
    else if (argv[i] === '--branch') args.branch = value();
    else if (argv[i] === '--build') args.build = value();
    else if (argv[i] === '--start') args.start = value();
    else if (argv[i].startsWith('--')) usageError(`unknown option ${argv[i]}`);
    else positional.push(argv[i]);
  }
  if (!positional[0]) usageError('missing <name> (becomes <name>.vijaymisal.tech)');
  args.name = positional[0];
  if (!/^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/i.test(args.name)) {
    usageError(`"${args.name}" is not a valid subdomain label`);
  }
  if (!args.repo) usageError('missing --repo <githubUrl>');
  return args;
}

async function render(apiKey, renderPath, options = {}) {
  const res = await fetch(`https://api.render.com${renderPath}`, {
    ...options,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', ...options.headers },
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`Render API ${renderPath} failed (${res.status}): ${JSON.stringify(body)}`);
  return body;
}

async function cfDns(dnsToken, method, cfPath, body) {
  const res = await fetch(`https://api.cloudflare.com/client/v4${cfPath}`, {
    method,
    headers: { Authorization: `Bearer ${dnsToken}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  if (!json.success) throw new Error(`Cloudflare DNS ${cfPath} failed: ${JSON.stringify(json.errors)}`);
  return json;
}

async function waitForDeploy(apiKey, serviceId, deployId) {
  const terminal = ['live', 'build_failed', 'update_failed', 'canceled', 'deactivated'];
  for (;;) {
    const deploy = await render(apiKey, `/v1/services/${serviceId}/deploys/${deployId}`);
    console.log(`Deploy status: ${deploy.status}`);
    if (terminal.includes(deploy.status)) return deploy.status;
    await new Promise((r) => setTimeout(r, 15000));
  }
}

async function main() {
  const { name, repo, branch, build, start } = parseArgs(process.argv.slice(2));
  const apiKey = process.env.RENDER_API_KEY;
  const dnsToken = process.env.CF_DNS_TOKEN;
  if (!apiKey) throw new Error('RENDER_API_KEY env var is not set.');
  if (!dnsToken) throw new Error('CF_DNS_TOKEN env var is not set.');

  const subdomain = `${name}.${ROOT_DOMAIN}`;
  console.log(`== ${name} -> ${subdomain} ==`);

  // 1. Find or create the Render web service.
  const existing = await render(apiKey, `/v1/services?name=${encodeURIComponent(name)}&limit=20`);
  let service = existing.find((s) => s.service.name === name)?.service;
  let deployId;
  if (!service) {
    console.log(`Creating Render service "${name}"...`);
    const created = await render(apiKey, '/v1/services', {
      method: 'POST',
      body: {
        type: 'web_service',
        name,
        ownerId: OWNER_ID,
        repo,
        branch,
        autoDeploy: 'yes',
        serviceDetails: {
          env: 'node',
          region: 'oregon',
          plan: 'free',
          envSpecificDetails: { buildCommand: build, startCommand: start },
        },
      },
    });
    service = created.service;
    deployId = created.deployId;
  } else {
    console.log(`Render service "${name}" already exists — triggering a new deploy.`);
    const deploy = await render(apiKey, `/v1/services/${service.id}/deploys`, { method: 'POST', body: {} });
    deployId = deploy.id;
  }

  // 2. Wait for the deploy to finish.
  const status = await waitForDeploy(apiKey, service.id, deployId);
  if (status !== 'live') throw new Error(`Deploy ended with status "${status}" — check ${service.dashboardUrl}`);

  const onrenderHost = new URL(service.serviceDetails.url).host; // e.g. stamped-rlbd.onrender.com

  // 3. Attach the custom domain on Render (idempotent).
  const domains = await render(apiKey, `/v1/services/${service.id}/custom-domains`);
  const hasDomain = domains.some((d) => d.customDomain.name === subdomain);
  if (!hasDomain) {
    console.log(`Attaching custom domain ${subdomain} on Render...`);
    await render(apiKey, `/v1/services/${service.id}/custom-domains`, {
      method: 'POST',
      body: { name: subdomain },
    });
  } else {
    console.log(`Custom domain ${subdomain} already attached on Render.`);
  }

  // 4. Create the CNAME record in Cloudflare.
  const records = await cfDns(dnsToken, 'GET', `/zones/${ZONE_ID}/dns_records?type=CNAME&name=${subdomain}`);
  if (records.result.length === 0) {
    console.log(`Creating CNAME ${name} -> ${onrenderHost}...`);
    // DNS-only (not proxied): Render terminates TLS itself and validates
    // domain ownership by resolving the hostname directly.
    await cfDns(dnsToken, 'POST', `/zones/${ZONE_ID}/dns_records`, {
      type: 'CNAME', name, content: onrenderHost, proxied: false,
    });
  } else {
    console.log(`CNAME for ${subdomain} already exists.`);
  }

  console.log(`\nDone. https://${subdomain} (Render issues its own cert once DNS resolves — can take a few minutes)`);
  console.log(`Render free plan: spins down after 15min idle, first request after that is slow.`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
