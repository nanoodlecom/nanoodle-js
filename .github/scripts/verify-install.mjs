// Check the command a new user runs, without pinning the version on their behalf.
import { execFile } from 'node:child_process';
import { globSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { newer, versionParts } from './release-version.mjs';

const registry = 'https://registry.npmjs.org';
const url = registry + '/nanoodle';
const accept = 'application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8, */*';

async function probe(request, path, options) {
  const response = await request(path, {
    signal: AbortSignal.timeout(8000), cache: 'no-cache', redirect: 'error', ...options,
  }).catch(() => null);
  if (!response || response.status === 404 || response.status === 429 || response.status >= 500) return null;
  if (!response.ok) throw new Error('Unexpected HTTP ' + response.status + ' for ' + path);
  return options?.method === 'HEAD' ? true : response.json();
}

// The tag endpoint, metadata npm uses for installation and archive can update separately.
async function pending(request, version, tag, stale) {
  const tagged = await probe(request, url + '/' + tag);
  if (!tagged) return tag + ' endpoint unavailable';
  if (tagged.name !== 'nanoodle') throw new Error('Unexpected package on the ' + tag + ' endpoint');
  if (stale(tagged.version)) return tag + ' endpoint serves ' + tagged.version;

  const info = await probe(request, url, { headers: { accept } });
  if (!info) return 'install metadata unavailable';
  if (info.name !== 'nanoodle') throw new Error('Unexpected package in install metadata');
  const target = info['dist-tags']?.[tag];
  if (!target || stale(target)) return 'install metadata has ' + tag + ' at ' + target;
  const release = info.versions?.[version];
  if (!release?.dist?.tarball) return 'install metadata lacks an archive for ' + version;
  const archive = url + '/-/nanoodle-' + version + '.tgz';
  if ((release.name ?? 'nanoodle') !== 'nanoodle' || release.version !== version || release.dist.tarball !== archive) {
    throw new Error('Unexpected npm archive for ' + version);
  }
  if (!await probe(request, archive, { method: 'HEAD' })) return 'archive unavailable';
}

async function launch(run, spec) {
  const cwd = mkdtempSync(join(tmpdir(), 'nanoodle-npx-'));
  const cache = join(cwd, 'cache');
  try {
    const { stdout } = await run('timeout', ['180', 'npx', '--yes', spec, '--version'], {
      cwd, env: { ...process.env, npm_config_cache: cache, npm_config_registry: registry,
        npm_config_ignore_scripts: 'true', npm_config_audit: 'false' },
    });
    const actual = /^nanoodle (\S+)(?:\r?\n)?$/.exec(stdout)?.[1];
    const manifests = globSync('_npx/*/node_modules/nanoodle/package.json', { cwd: cache });
    if (!actual || manifests.length !== 1) throw new Error('Could not verify a clean npx install of nanoodle');
    const pkg = JSON.parse(readFileSync(join(cache, manifests[0]), 'utf8'));
    if (pkg.name !== 'nanoodle' || pkg.version !== actual) throw new Error('CLI version disagrees with the installed package');
    return actual;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

export async function verifyInstall(version, { request = fetch, run = promisify(execFile), wait = delay } = {}) {
  const expected = versionParts(version);
  const tag = version.includes('-') ? 'next' : 'latest';
  const spec = tag === 'next' ? 'nanoodle@next' : 'nanoodle';
  function stale(actual) {
    if (actual === version) return false;
    if (typeof actual !== 'string' || !newer(expected, versionParts(actual))) {
      throw new Error('Expected nanoodle ' + version + ', got ' + actual);
    }
    return true;
  }

  // Leave room in the 12-minute job for the final 180-second invocation.
  const deadline = performance.now() + 300_000;
  for (let attempt = 1; ; attempt++) {
    let reason = await pending(request, version, tag, stale);
    if (!reason) {
      // A different registry edge may still give npx an older version. Only
      // retry a successful launch corroborated by its own fresh installation.
      const actual = await launch(run, spec);
      if (!stale(actual)) {
        console.log('npx installed nanoodle ' + actual);
        return;
      }
      reason = 'npx installed nanoodle ' + actual;
    }
    if (attempt >= 31 || performance.now() >= deadline) {
      throw new Error('npm did not serve nanoodle ' + version + ': ' + reason);
    }
    console.warn('Waiting for nanoodle ' + version + ': ' + reason);
    await wait(10_000);
  }
}

if (import.meta.main) await verifyInstall(process.env.VERSION);
