import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { runScript } from './helpers.mjs';

const ACCOUNT = '/client/v4/accounts/c1a26117261a9908b3888ffe43cdcb1e/pages/projects';
const DNS = '/client/v4/zones/0d34399c8416bd5d13863de63d528c79/dns_records';
const env = { CLOUDFLARE_API_TOKEN: 'pages-test', CF_DNS_TOKEN: 'dns-test' };
const ok = (result) => ({ success: true, result });
const notFound = { success: false, errors: [{ code: 8000007, message: 'Project not found.' }] };
const project = { name: 'demo', subdomain: 'demo-abc.pages.dev' };
const live = {
  [`GET ${ACCOUNT}/demo`]: ok(project),
  [`GET ${ACCOUNT}/demo/domains`]: ok([{ name: 'demo.vijaymisal.tech' }]),
  [`GET ${DNS}`]: ok([{ id: 'existing' }]),
};
const run = (t, args, options) => runScript(t, 'deploy-pages.mjs', args, options);
const wranglerCalls = (r) => r.calls.filter((c) => c.type === 'wrangler').map((c) => c.args);
const writes = (r) => r.calls.filter((c) => c.type === 'fetch' && c.method !== 'GET');

test('bad arguments stop before any request or upload', (t) => {
  for (const [args, message] of [
    [[], /missing <name>/],
    [['not a name'], /not a valid subdomain label/],
    [['demo;id'], /not a valid subdomain label/],
    [['demo', '--build'], /--build needs a value/],
    [['demo', '--biuld', 'x'], /unknown option --biuld/],
  ]) {
    const r = run(t, args, { env, routes: live });
    assert.equal(r.status, 1);
    assert.match(r.stderr, message);
    assert.deepEqual(r.calls, []);
  }
});

test('a missing token stops before any request', (t) => {
  for (const key of Object.keys(env)) {
    const r = run(t, ['demo'], { env: { ...env, [key]: '' }, routes: live });
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(`${key} env var is not set`));
    assert.deepEqual(r.calls, []);
  }
});

test('an existing site is uploaded and nothing else is changed', (t) => {
  const r = run(t, ['demo', '.'], { env, routes: live });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(wranglerCalls(r), [
    ['pages', 'deploy', '.', '--project-name', 'demo', '--branch', 'main', '--commit-dirty=true'],
  ]);
  assert.deepEqual(writes(r), []);
});

test('an empty distDir falls back to the repo root', (t) => {
  const r = run(t, ['demo', ''], { env, routes: live });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(wranglerCalls(r)[0][2], '.');
});

test('a new site gets a project, a domain and a proxied CNAME', (t) => {
  const r = run(t, ['demo', 'dist'], {
    env,
    routes: {
      [`GET ${ACCOUNT}/demo`]: { sequence: [notFound, ok(project)] },
      [`GET ${ACCOUNT}/demo/domains`]: ok([]),
      [`POST ${ACCOUNT}/demo/domains`]: ok({}),
      [`GET ${DNS}`]: ok([]),
      [`POST ${DNS}`]: ok({}),
    },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(wranglerCalls(r)[0], ['pages', 'project', 'create', 'demo', '--production-branch', 'main']);
  const [domain, dns] = writes(r);
  assert.deepEqual(domain.body, { name: 'demo.vijaymisal.tech' });
  assert.equal(domain.auth, 'Bearer pages-test');
  assert.deepEqual(dns.body, { type: 'CNAME', name: 'demo', content: 'demo-abc.pages.dev', proxied: true });
  assert.equal(dns.auth, 'Bearer dns-test');
});

test('the build runs in --root before the upload, and a failed build stops it', (t) => {
  const good = run(t, ['demo', '.', '--build', 'node -e "fs.writeFileSync(\'built\', \'\')"'], { env, routes: live });
  assert.equal(good.status, 0, good.stderr);
  assert.equal(wranglerCalls(good).length, 1);
  assert.ok(existsSync(path.join(good.dir, 'built')));

  const bad = run(t, ['demo', '.', '--build', 'exit 3'], { env, routes: live });
  assert.equal(bad.status, 1);
  assert.deepEqual(wranglerCalls(bad), []);
});

test('a Cloudflare error fails the deploy', (t) => {
  const r = run(t, ['demo'], {
    env,
    routes: { [`GET ${ACCOUNT}/demo`]: { success: false, errors: [{ message: 'bad token' }] } },
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /bad token/);
  assert.deepEqual(wranglerCalls(r), []);
});

// cmd.exe always goes through a shell, so this only holds on the CI runner.
test('distDir is passed as one literal argument', { skip: process.platform === 'win32' }, (t) => {
  const r = run(t, ['demo', 'my dist; touch hacked'], { env, routes: live });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(wranglerCalls(r)[0][2], 'my dist; touch hacked');
  assert.ok(!existsSync(path.join(r.dir, 'hacked')));
});
