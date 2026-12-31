// Runs the real shell steps from reusable-deploy.yml with `node` replaced by a
// recorder, so what reaches the scripts is checked without deploying.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const yaml = readFileSync(new URL('../.github/workflows/reusable-deploy.yml', import.meta.url), 'utf8')
  .replaceAll('\r\n', '\n');

function stepScript(name) {
  const step = yaml.split(/\n(?= {6}- name: )/).find((s) => s.includes(`- name: ${name}\n`));
  const run = step.split('        run: |\n')[1];
  return run.split('\n').map((line) => line.slice(10)).join('\n');
}

function runStep(name, env) {
  const recorder = `node() { printf '%s\\0' "$@"; }\n`;
  const r = spawnSync('bash', ['-e'], {
    input: recorder + stepScript(name),
    encoding: 'utf8',
    env: { PATH: process.env.PATH, GITHUB_WORKSPACE: '/work', GITHUB_REPOSITORY: 'o/r', ...env },
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.split('\0').slice(0, -1);
}

const hostile = `x" $(echo ran) 'y'; echo z`;
const pages = '.deploy-pipeline/scripts/deploy-pages.mjs';
const render = '.deploy-pipeline/scripts/deploy-render.mjs';

test('no input is pasted into a shell script', () => {
  for (const name of ['Deploy to Cloudflare Pages', 'Deploy to Render']) {
    assert.doesNotMatch(stepScript(name), /\$\{\{|\beval\b/);
  }
});

test('Pages: the arguments GetNotes and quickdraw rely on', () => {
  assert.deepEqual(
    runStep('Deploy to Cloudflare Pages', { INPUT_NAME: 'quickdraw', INPUT_DIST_DIR: '.', INPUT_BUILD: '' }),
    [pages, 'quickdraw', '.', '--root', '/work']
  );
});

test('Pages: a build command arrives whole', () => {
  for (const build of ['npm run build', 'VITE_TOKEN=abc npm run build', hostile]) {
    assert.deepEqual(
      runStep('Deploy to Cloudflare Pages', { INPUT_NAME: 'demo', INPUT_DIST_DIR: 'dist', INPUT_BUILD: build }),
      [pages, 'demo', 'dist', '--root', '/work', '--build', build]
    );
  }
});

test('Render: the arguments stamped relies on', () => {
  assert.deepEqual(
    runStep('Deploy to Render', {
      INPUT_NAME: 'stamped', INPUT_BRANCH: 'master', INPUT_BUILD: 'npm install', INPUT_START: 'npm start',
    }),
    [render, 'stamped', '--repo', 'https://github.com/o/r', '--branch', 'master', '--start', 'npm start', '--build', 'npm install']
  );
});

test('Render: hostile text stays text and an empty build is left out', () => {
  assert.deepEqual(
    runStep('Deploy to Render', { INPUT_NAME: 'demo', INPUT_BRANCH: 'main', INPUT_BUILD: '', INPUT_START: hostile }),
    [render, 'demo', '--repo', 'https://github.com/o/r', '--branch', 'main', '--start', hostile]
  );
});
