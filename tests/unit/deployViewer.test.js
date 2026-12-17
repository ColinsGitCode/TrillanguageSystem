'use strict';

// npm run deploy:viewer must back up and check the database and tag the running image
// before it rebuilds anything, and must fail loudly, with the rollback script, when the
// new build is not the one answering or a route that worked stopped working.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { deployViewer } = require('../../scripts/build/rebuildViewer');
const { PROBES, RETIRED } = require('../../scripts/build/releaseSafety');

const NOW = new Date('2026-12-17T03:04:05.678Z');
const PREVIOUS_COMMIT = 'a'.repeat(40);
const SECRET = 'sk-fixture-secret-value';

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'viewer-deploy-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'checkout');
  fs.mkdirSync(root);
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  git('init');
  fs.writeFileSync(path.join(root, '.gitignore'), '.env\n');
  fs.writeFileSync(path.join(root, 'source.js'), 'original');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '-m', 'fixture');
  fs.writeFileSync(path.join(root, '.env'), `DEEPSEEK_API_KEY=${SECRET}`);
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  return { root, head, releases: path.join(base, 'releases') };
}

// A fake Docker CLI and a fake viewer that share one "restarted" flag.
function fakeHost({ head, running = true, backup = 'ok', after = {}, commitAfter = head } = {}) {
  const state = { restarted: false };
  const calls = [];
  const run = (command, args) => {
    assert.equal(command, 'docker');
    calls.push(args);
    if (args.includes('ps')) return running ? `${state.restarted ? 'new-container' : 'old-container'}\n` : '';
    if (args[0] === 'inspect' && args[2] === '{{.Image}}') return 'sha256:previous-image\n';
    if (args[0] === 'inspect') return `NURSERY_HANDBOOK_ENABLED=\nDEEPSEEK_API_KEY=${SECRET}\nPORT=3010\n`;
    if (args[0] === 'context') return 'colima\n';
    if (args.includes('exec') && args.includes('node')) {
      if (backup === 'error') throw new Error('exec failed');
      return `${JSON.stringify({ quickCheck: backup })}\n`;
    }
    if (args.includes('cp')) {
      fs.writeFileSync(args.at(-1), 'SQLite format 3\0fixture');
      return '';
    }
    if (args.includes('rm') || args[0] === 'tag' || args.includes('build')) return '';
    if (args.includes('up')) {
      state.restarted = true;
      return '';
    }
    throw new Error(`unexpected docker call: ${args.join(' ')}`);
  };
  const fetchImpl = async (url) => {
    const route = `${url.pathname}${url.search}`;
    let status = RETIRED.includes(route) ? 404 : 200;
    if (state.restarted && route in after) status = after[route];
    const build = { commit: state.restarted ? commitAfter : PREVIOUS_COMMIT, dirty: false };
    return {
      status,
      ok: status >= 200 && status < 300,
      json: async () => ({ build }),
      arrayBuffer: async () => new ArrayBuffer(0),
    };
  };
  return { run, calls, fetchImpl, state };
}

function deploy(root, releases, host) {
  const lines = [];
  const promise = deployViewer({
    root,
    run: host.run,
    env: { THREE_LANS_RELEASES_DIR: releases },
    fetchImpl: host.fetchImpl,
    sleep: async () => {},
    now: () => NOW,
    log: (line) => lines.push(line),
  });
  return { promise, lines };
}

const indexOf = (calls, predicate) => calls.findIndex(predicate);
const isBuild = (args) => args.includes('build');
const isUp = (args) => args.includes('up');

test('backs up and checks the database and tags the running image before rebuilding', async (t) => {
  const { root, head, releases } = fixture(t);
  const host = fakeHost({ head });
  const { promise, lines } = deploy(root, releases, host);
  const record = await promise;

  const backup = indexOf(host.calls, (args) => args.includes('exec') && args.includes('node'));
  const tag = indexOf(host.calls, (args) => args[0] === 'tag');
  assert.ok(backup >= 0 && tag > backup, 'backup, then tag');
  assert.ok(indexOf(host.calls, isBuild) > tag, 'build only after backup and tag');
  assert.ok(indexOf(host.calls, isUp) > indexOf(host.calls, isBuild));
  assert.deepEqual(host.calls[tag], ['tag', 'sha256:previous-image', 'three_lans_system-viewer:rollback-20261217T030405Z-aaaaaaa']);
  assert.ok(!host.calls.some((args) => args.includes('down') || args.includes('-v') || args.includes('prune')));

  const dir = path.join(releases, `deploy-20261217T030405Z-${head.slice(0, 7)}`);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(dir, 'pre-deploy.sqlite')).mode & 0o777, 0o600);
  const script = fs.readFileSync(path.join(dir, 'rollback-viewer.sh'), 'utf8');
  assert.equal(fs.statSync(path.join(dir, 'rollback-viewer.sh')).mode & 0o777, 0o700);
  assert.match(script, /export DOCKER_CONTEXT=colima/);
  assert.match(script, /export PATH="\$PATH:\/usr\/local\/bin:\/opt\/homebrew\/bin"/);
  assert.match(script, /docker tag three_lans_system-viewer:rollback-20261217T030405Z-aaaaaaa three_lans_system-viewer:latest/);
  assert.match(script, /up -d --no-build --no-deps viewer\n/);

  const saved = fs.readFileSync(path.join(dir, 'release.json'), 'utf8');
  assert.equal(JSON.parse(saved).result, 'ok');
  assert.equal(record.backup.quickCheck, 'ok');
  assert.match(record.backup.sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(record.switchesBefore, ['NURSERY_HANDBOOK_ENABLED=']);
  assert.ok(!saved.includes(SECRET), 'the release record keeps only *_ENABLED switches');
  assert.ok(lines.some((line) => line.startsWith(`live: ${head}`)));
});

test('changes nothing when the viewer is not running', async (t) => {
  const { root, head, releases } = fixture(t);
  const host = fakeHost({ head, running: false });
  await assert.rejects(deploy(root, releases, host).promise, /not running/);
  assert.ok(!host.calls.some((args) => isBuild(args) || isUp(args) || args[0] === 'tag'));
  assert.equal(fs.existsSync(releases), false);
});

for (const backup of ['error', 'database disk image is malformed']) {
  test(`does not rebuild when the backup ${backup === 'error' ? 'fails' : 'fails quick_check'}`, async (t) => {
    const { root, head, releases } = fixture(t);
    const host = fakeHost({ head, backup });
    await assert.rejects(deploy(root, releases, host).promise, /Database backup failed/);
    assert.ok(!host.calls.some((args) => isBuild(args) || isUp(args) || args[0] === 'tag'));
    const [dir] = fs.readdirSync(releases);
    assert.equal(JSON.parse(fs.readFileSync(path.join(releases, dir, 'release.json'), 'utf8')).result, 'failed');
  });
}

test('fails with the rollback script when a route that answered 200 stops answering', async (t) => {
  const { root, head, releases } = fixture(t);
  const host = fakeHost({ head, after: { '/api/briefs/latest': 500 } });
  await assert.rejects(deploy(root, releases, host).promise, (error) => {
    assert.match(error.message, /\/api\/briefs\/latest answered 500 \(200 before\)/);
    assert.match(error.message, /rollback-viewer\.sh/);
    return true;
  });
  const [dir] = fs.readdirSync(releases);
  const record = JSON.parse(fs.readFileSync(path.join(releases, dir, 'release.json'), 'utf8'));
  assert.equal(record.result, 'failed');
  assert.ok(record.failures.some((line) => line.includes('/api/briefs/latest')));
});

test('fails when the viewer still reports the old build or a retired route comes back', async (t) => {
  const { root, head, releases } = fixture(t);
  const host = fakeHost({ head, commitAfter: PREVIOUS_COMMIT, after: { '/api/srs': 200 } });
  await assert.rejects(deploy(root, releases, host).promise, (error) => {
    assert.match(error.message, new RegExp(`reports commit ${PREVIOUS_COMMIT}, expected ${head}`));
    assert.match(error.message, /retired \/api\/srs answered 200, expected 404/);
    return true;
  });
});

test('a route that newly answers is reported as a change, not a failure', async (t) => {
  const { root, head, releases } = fixture(t);
  const host = fakeHost({ head });
  const original = host.fetchImpl;
  host.fetchImpl = async (url) => {
    const response = await original(url);
    if (url.pathname === '/brief' && !host.state.restarted) return { ...response, status: 404, ok: false };
    return response;
  };
  const record = await deploy(root, releases, host).promise;
  assert.equal(record.result, 'ok');
  assert.deepEqual(record.changes, ['/brief: 404 -> 200']);
  assert.ok(PROBES.includes('/brief'));
});
