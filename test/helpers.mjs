import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const mock = pathToFileURL(path.join(here, 'fixtures/mock-network.mjs')).href;
const fakeWrangler = path.join(here, 'fixtures/fake-wrangler.mjs');

/** Runs a deploy script with a fake network and a fake wrangler. */
export function runScript(t, script, args, { routes = {}, env = {} } = {}) {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'deploy-pipeline-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const log = path.join(dir, 'calls.log');
  writeFileSync(path.join(dir, 'wrangler.cmd'), `@"${process.execPath}" "${fakeWrangler}" %*\r\n`);
  writeFileSync(path.join(dir, 'wrangler'), `#!/bin/sh\nexec "${process.execPath}" "${fakeWrangler}" "$@"\n`);
  chmodSync(path.join(dir, 'wrangler'), 0o755);

  // Real tokens in the developer's shell must never reach a test.
  const base = { ...process.env };
  for (const key of ['CLOUDFLARE_API_TOKEN', 'CF_DNS_TOKEN', 'RENDER_API_KEY']) delete base[key];
  const pathKey = Object.keys(base).find((k) => k.toUpperCase() === 'PATH');

  const result = spawnSync(
    process.execPath,
    ['--import', mock, path.join(here, '../scripts', script), ...args],
    {
      cwd: dir,
      encoding: 'utf8',
      timeout: 30_000,
      env: {
        ...base,
        [pathKey]: dir + path.delimiter + base[pathKey],
        MOCK_ROUTES: JSON.stringify(routes),
        MOCK_LOG: log,
        ...env,
      },
    }
  );
  const calls = existsSync(log)
    ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    : [];
  return { dir, calls, status: result.status, stdout: result.stdout, stderr: result.stderr };
}
