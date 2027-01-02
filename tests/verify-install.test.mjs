import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { verifyInstall } from '../.github/scripts/verify-install.mjs';

const name = 'nanoodle', latest = '0.41.2', previous = '0.41.1';
const url = 'https://registry.npmjs.org/nanoodle';

// Simulate the registry reads and the separate resolution done by npx.
// Repeating the last response also exercises the bound without a real wait.
function fixture(t, steps, version = latest) {
  const tag = version.includes('-') ? 'next' : 'latest';
  const archive = url + '/-/nanoodle-' + version + '.tgz';
  const launches = [], dirs = new Set();
  let attempt = 0;
  const current = () => steps[Math.min(attempt, steps.length - 1)];
  t.mock.method(console, 'warn', () => {});
  t.after(() => { for (const dir of dirs) assert.ok(!existsSync(dir), 'left a cached install behind'); });

  async function request(path, { method = 'GET', redirect, headers }) {
    assert.equal(redirect, 'error');
    const step = current();
    if (path === url + '/' + tag) return Response.json({ name: step.name ?? name, version: step.tag ?? version });
    if (path === url) {
      assert.match(headers.accept, /^application\/vnd\.npm\.install-v1\+json/);
      const row = { version, dist: { tarball: step.tarball ?? archive } };
      return Response.json({ name, 'dist-tags': { [tag]: step.index ?? version },
        versions: step.missing ? {} : { [version]: row } });
    }
    assert.equal(path, archive);
    assert.equal(method, 'HEAD');
    return new Response(null, { status: step.status ?? 200 });
  }

  async function run(bin, args, { cwd, env }) {
    assert.equal(bin, 'timeout');
    assert.deepEqual(args, ['180', 'npx', '--yes', tag === 'latest' ? name : name + '@next', '--version']);
    assert.equal(env.npm_config_ignore_scripts, 'true');
    assert.equal(env.npm_config_audit, 'false');
    assert.equal(env.npm_config_cache, join(cwd, 'cache'));
    assert.ok(!existsSync(env.npm_config_cache));
    assert.ok(!dirs.has(cwd));
    dirs.add(cwd);
    launches.push(attempt + 1);
    const { installed = version, stdout = 'nanoodle ' + installed + '\n', failure } = current();
    if (failure) throw new Error(failure);
    if (installed) {
      const dir = join(env.npm_config_cache, '_npx/fake/node_modules', name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version: installed }));
    }
    return { stdout };
  }
  async function wait(ms) { assert.equal(ms, 10_000); attempt++; }
  return { check: () => verifyInstall(version, { request, run, wait }), launches, waits: () => attempt };
}

test('the public npx job invokes the install gate without restoring a cache', () => {
  const job = readFileSync(new URL('../.github/workflows/test.yml', import.meta.url), 'utf8').split('  verify-install:')[1];
  assert.match(job, /package-manager-cache: false/);
  assert.match(job, /run: node \.github\/scripts\/verify-install\.mjs/);
});

test('wait for the tag, install metadata and archive before starting npx', async t => {
  const { check, launches } = fixture(t, [{ tag: previous }, { index: previous }, { missing: true }, { status: 404 }, {}]);
  await check();
  assert.deepEqual(launches, [5]);
});

for (const [version, older] of [[latest, previous], ['0.42.0-rc.10', '0.42.0-rc.9']]) {
  test('npx resolving an older version of ' + version + ' retries the same public command cold', async t => {
    const { check, launches } = fixture(t, [{ installed: older }, {}], version);
    await check();
    assert.deepEqual(launches, [1, 2]);
  });
}

test('stale metadata has a finite retry budget', async t => {
  const { check, launches, waits } = fixture(t, [{ index: previous }]);
  await assert.rejects(check(), /did not serve.*install metadata/);
  assert.equal(waits(), 30);
  assert.deepEqual(launches, []);
});

for (const [issue, first, error] of [
  ['incorrect package identity', { name: 'another-package' }, /Unexpected package/],
  ['an unauthorized registry read', { status: 403 }, /Unexpected HTTP 403/],
  ['a newer tag', { index: '0.42.0' }, /Expected nanoodle/],
  ['a mismatched archive', { tarball: url + '/another.tgz' }, /Unexpected npm archive/],
  ['a newer installed version', { installed: '0.42.0' }, /Expected nanoodle/],
  ['a wrong installed version', { installed: previous, stdout: 'nanoodle ' + latest }, /disagrees/],
  ['a wrong CLI version', { stdout: 'nanoodle ' + previous }, /disagrees/],
  ['malformed output', { stdout: 'nanoodle 0.41.1\nmore output' }, /clean npx/],
  ['no installed manifest', { installed: null, stdout: 'nanoodle ' + previous }, /clean npx/],
  ['a malformed installed version', { installed: '0.1' }, /Invalid release version/],
  ['a nonzero exit', { failure: 'npx failed' }, /npx failed/],
]) {
  test('never retry ' + issue, async t => {
    const { check, waits } = fixture(t, [first, {}]);
    await assert.rejects(check(), error);
    assert.equal(waits(), 0);
  });
}
