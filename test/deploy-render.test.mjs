import test from 'node:test';
import assert from 'node:assert/strict';
import { runScript } from './helpers.mjs';

const DNS = '/client/v4/zones/0d34399c8416bd5d13863de63d528c79/dns_records';
const env = { RENDER_API_KEY: 'render-test', CF_DNS_TOKEN: 'dns-test' };
const ok = (result) => ({ success: true, result });
const service = {
  id: 'srv-1',
  name: 'demo',
  dashboardUrl: 'https://dashboard.example/srv-1',
  serviceDetails: { url: 'https://demo-xyz.onrender.com' },
};
const live = {
  // Render's name filter is a prefix-style match, so a near miss comes first.
  'GET /v1/services': [{ service: { ...service, id: 'srv-other', name: 'demo-two' } }, { service }],
  'POST /v1/services/srv-1/deploys': { id: 'dep-1' },
  'GET /v1/services/srv-1/deploys/dep-1': { status: 'live' },
  'GET /v1/services/srv-1/custom-domains': [{ customDomain: { name: 'demo.vijaymisal.tech' } }],
  [`GET ${DNS}`]: ok([{ id: 'existing' }]),
};
const args = ['demo', '--repo', 'https://github.com/o/demo'];
const run = (t, a, options) => runScript(t, 'deploy-render.mjs', a, options);
const writes = (r) => r.calls.filter((c) => c.method !== 'GET');

test('bad arguments stop before any request', (t) => {
  for (const [bad, message] of [
    [[], /missing <name>/],
    [['demo'], /missing --repo/],
    [['demo&x=1', '--repo', 'r'], /not a valid subdomain label/],
    [['demo', '--repo'], /--repo needs a value/],
    [[...args, '--brnach', 'x'], /unknown option --brnach/],
  ]) {
    const r = run(t, bad, { env, routes: live });
    assert.equal(r.status, 1);
    assert.match(r.stderr, message);
    assert.deepEqual(r.calls, []);
  }
});

test('a missing token stops before any request', (t) => {
  for (const key of Object.keys(env)) {
    const r = run(t, args, { env: { ...env, [key]: '' }, routes: live });
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(`${key} env var is not set`));
    assert.deepEqual(r.calls, []);
  }
});

test('an existing service only gets a new deploy', (t) => {
  const r = run(t, args, { env, routes: live });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(writes(r).map((c) => c.path), ['/v1/services/srv-1/deploys']);
});

test('a new service is created with the given settings, domain and DNS', (t) => {
  const r = run(t, [...args, '--branch', 'master', '--build', 'npm ci', '--start', 'node app.js'], {
    env,
    routes: {
      ...live,
      'GET /v1/services': [],
      'POST /v1/services': { service, deployId: 'dep-1' },
      'GET /v1/services/srv-1/custom-domains': [],
      'POST /v1/services/srv-1/custom-domains': [],
      [`GET ${DNS}`]: ok([]),
      [`POST ${DNS}`]: ok({}),
    },
  });
  assert.equal(r.status, 0, r.stderr);
  const [created, domain, dns] = writes(r);
  assert.equal(created.body.branch, 'master');
  assert.deepEqual(created.body.serviceDetails.envSpecificDetails, {
    buildCommand: 'npm ci',
    startCommand: 'node app.js',
  });
  assert.deepEqual(domain.body, { name: 'demo.vijaymisal.tech' });
  assert.deepEqual(dns.body, { type: 'CNAME', name: 'demo', content: 'demo-xyz.onrender.com', proxied: false });
});

test('a failed Render deploy fails the run and leaves domains alone', (t) => {
  const r = run(t, args, {
    env,
    routes: { ...live, 'GET /v1/services/srv-1/deploys/dep-1': { status: 'update_failed' } },
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /update_failed/);
  assert.ok(!r.calls.some((c) => c.path.includes('custom-domains') || c.path.includes('dns_records')));
});
