'use strict';

// The safety steps around a viewer deploy (npm run deploy:viewer).
//
// Before the build: an online SQLite backup taken inside the running viewer and checked
// with quick_check, a rollback tag on the image the viewer is actually running, and a
// rollback script. After the restart: read-only checks that the new build is live and
// that nothing which answered 200 before stopped doing so. Everything is recorded in
// one release directory (mode 0700) under the releases root.

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const IMAGE_REPOSITORY = 'three_lans_system-viewer';
const CONTAINER_BACKUP_PATH = '/tmp/three-lans-release-backup.sqlite';

// Read-only GET requests; none of them writes anything.
const PROBES = [
  '/api/health',
  '/api/runtime',
  '/',
  '/api/textbooks/courses',
  '/api/learning/plan',
  '/api/tts/selection',
  '/api/onboarding',
  '/api/activity',
  '/api/briefs/latest',
  '/brief',
  '/handbook/nursery',
  '/api/kg/resolution-cases?limit=1',
  '/api/language-metadata?targetKind=generation&targetId=1',
  '/api/local-glossary/capabilities',
];
// Retired pages and APIs, which must keep answering 404.
const RETIRED = ['/api/dashboard', '/api/knowledge', '/api/srs', '/__rr-poc', '/index.html'];

// Runs inside the viewer container, where DB_PATH and better-sqlite3 are available.
const BACKUP_SCRIPT = `
const Database = require('better-sqlite3');
const target = ${JSON.stringify(CONTAINER_BACKUP_PATH)};
const source = new Database(process.env.DB_PATH, { readonly: true, fileMustExist: true });
source.backup(target).then(() => {
  source.close();
  const copy = new Database(target, { readonly: true });
  const quickCheck = copy.pragma('quick_check', { simple: true });
  copy.close();
  process.stdout.write(JSON.stringify({ quickCheck }));
  process.exitCode = quickCheck === 'ok' ? 0 : 1;
}).catch((error) => { process.stderr.write(String(error.message)); process.exitCode = 1; });
`;

function releaseStamp(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

function shellQuote(value) {
  const text = String(value);
  return /^[\w@%+=:,./-]+$/u.test(text) ? text : `'${text.replace(/'/g, `'\\''`)}'`;
}

function compose(run, target, args) {
  return String(run('docker', [...target.args, ...args], { cwd: target.cwd, encoding: 'utf8' }) ?? '');
}

// The running viewer container and the image it runs; fails before anything is changed.
function runningViewer(run, target) {
  const id = compose(run, target, ['ps', '--status', 'running', '-q', 'viewer']).trim().split('\n')[0];
  if (!id) {
    throw new Error('The viewer is not running, so its database cannot be backed up online; nothing was changed. '
      + 'Start it first, or back up the database by hand and deploy by hand.');
  }
  const image = String(run('docker', ['inspect', '--format', '{{.Image}}', id], { encoding: 'utf8' })).trim();
  return { id, image };
}

// Only the *_ENABLED switches, never the rest of the environment, which holds secrets.
function viewerSwitches(run, containerId) {
  const env = String(run('docker', ['inspect', '--format', '{{range .Config.Env}}{{println .}}{{end}}', containerId], { encoding: 'utf8' }));
  return env.split('\n').filter((line) => /^[A-Z0-9_]+_ENABLED=/u.test(line)).sort();
}

function sha256File(file) {
  const hash = createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(1 << 20);
    let bytes;
    while ((bytes = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, bytes));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function backupDatabase(run, target, releaseDir) {
  const file = path.join(releaseDir, 'pre-deploy.sqlite');
  try {
    const output = compose(run, target, ['exec', '-T', 'viewer', 'node', '-e', BACKUP_SCRIPT]);
    const { quickCheck } = JSON.parse(output.trim().split('\n').pop());
    if (quickCheck !== 'ok') throw new Error(`quick_check returned ${quickCheck}`);
    compose(run, target, ['cp', `viewer:${CONTAINER_BACKUP_PATH}`, file]);
  } catch (error) {
    throw new Error(`Database backup failed (${error.message}); viewer was not rebuilt.`);
  } finally {
    try { compose(run, target, ['exec', '-T', 'viewer', 'rm', '-f', CONTAINER_BACKUP_PATH]); } catch { /* best effort */ }
  }
  const { size } = fs.statSync(file);
  if (!size) throw new Error('Database backup is empty; viewer was not rebuilt.');
  fs.chmodSync(file, 0o600);
  return { file: path.basename(file), bytes: size, sha256: sha256File(file), quickCheck: 'ok' };
}

function writeRollbackScript({ releaseDir, target, rollbackTag, label, dockerContext }) {
  const lines = [
    '#!/bin/sh',
    `# Put back the viewer image that was live before release ${label}.`,
    '# The database is not touched. To restore data as well, stop the viewer and follow the',
    '# SQLite restore steps in Docs/Operations/Textbook_Courses_Runbook.md with pre-deploy.sqlite.',
    'set -eu',
    // A plain `ssh host script` gets only /usr/bin:/bin, where docker is not installed.
    'export PATH="$PATH:/usr/local/bin:/opt/homebrew/bin"',
    ...(dockerContext ? [`export DOCKER_CONTEXT=${shellQuote(dockerContext)}`] : []),
    `cd ${shellQuote(target.cwd)}`,
    `docker tag ${shellQuote(rollbackTag)} ${IMAGE_REPOSITORY}:latest`,
    ['docker', ...target.args, 'up', '-d', '--no-build', '--no-deps', ...target.pull, 'viewer'].map(shellQuote).join(' '),
    '',
  ];
  const file = path.join(releaseDir, 'rollback-viewer.sh');
  fs.writeFileSync(file, lines.join('\n'), { mode: 0o700 });
  return file;
}

async function probe(baseUrl, paths, fetchImpl) {
  const codes = {};
  for (const route of paths) {
    try {
      const response = await fetchImpl(new URL(route, baseUrl), { redirect: 'manual', signal: AbortSignal.timeout(15000) });
      codes[route] = response.status;
      await response.arrayBuffer().catch(() => {});
    } catch {
      codes[route] = null;
    }
  }
  return codes;
}

async function runtimeBuild(baseUrl, fetchImpl) {
  try {
    const response = await fetchImpl(new URL('/api/runtime', baseUrl), { signal: AbortSignal.timeout(15000) });
    if (!response.ok) return null;
    return (await response.json())?.build || null;
  } catch {
    return null;
  }
}

async function waitForHealth(baseUrl, fetchImpl, sleep, timeoutMs = 120000, intervalMs = 2000) {
  for (let waited = 0; waited <= timeoutMs; waited += intervalMs) {
    const { '/api/health': code } = await probe(baseUrl, ['/api/health'], fetchImpl);
    if (code === 200) return true;
    await sleep(intervalMs);
  }
  return false;
}

// What went wrong after the restart. Routes that newly answer 200 are changes, not failures.
function compareRelease({ expected, buildAfter, probesBefore, probesAfter }) {
  const failures = [];
  if (!buildAfter) failures.push('/api/runtime did not answer after the restart');
  else {
    if (buildAfter.commit !== expected.commit) failures.push(`the viewer reports commit ${buildAfter.commit}, expected ${expected.commit}`);
    if (buildAfter.dirty !== expected.dirty) failures.push(`the viewer reports dirty=${buildAfter.dirty}, expected ${expected.dirty}`);
  }
  if (probesAfter['/api/health'] !== 200) failures.push(`/api/health answered ${probesAfter['/api/health']}`);
  for (const route of PROBES) {
    if (probesBefore[route] === 200 && probesAfter[route] !== 200) failures.push(`${route} answered ${probesAfter[route]} (200 before)`);
  }
  for (const route of RETIRED) {
    if (probesAfter[route] !== 404) failures.push(`retired ${route} answered ${probesAfter[route]}, expected 404`);
  }
  const changes = [...PROBES, ...RETIRED]
    .filter((route) => probesBefore[route] !== probesAfter[route])
    .map((route) => `${route}: ${probesBefore[route]} -> ${probesAfter[route]}`);
  return { failures, changes };
}

function writeRecord(releaseDir, record) {
  fs.writeFileSync(path.join(releaseDir, 'release.json'), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
}

module.exports = {
  IMAGE_REPOSITORY,
  PROBES,
  RETIRED,
  backupDatabase,
  compareRelease,
  probe,
  releaseStamp,
  runningViewer,
  runtimeBuild,
  viewerSwitches,
  waitForHealth,
  writeRecord,
  writeRollbackScript,
};
