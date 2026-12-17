'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const safety = require('./releaseSafety');

function collectBuildMetadata(root) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  const commit = git('rev-parse', 'HEAD').trim();
  const dirty = Boolean(git('status', '--porcelain', '--untracked-files=all').trim());
  const files = [...new Set(git('ls-files', '-z', '--cached', '--others', '--exclude-standard')
    .split('\0').filter(Boolean))].sort();
  const hash = createHash('sha256');
  // Fingerprint Git-visible source only; ignored secrets/runtime data are not inputs.
  for (const file of files) {
    const fullPath = path.join(root, file);
    let stat;
    try { stat = fs.lstatSync(fullPath); } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    if (!stat.isFile() && !stat.isSymbolicLink()) throw new Error(`Unsupported source entry: ${file}`);
    const contents = stat.isSymbolicLink() ? fs.readlinkSync(fullPath) : fs.readFileSync(fullPath);
    hash.update(JSON.stringify([file, stat.mode, createHash('sha256').update(contents).digest('hex')]));
  }
  return { commit, dirty, sourceHash: hash.digest('hex'), builtAtUtc: new Date().toISOString() };
}

// A host may run the viewer from a separate runtime directory that holds its
// own .env and Compose file (X86-MAC: /Users/colin/ThreeLANS/app). The image is
// still built from this checkout, but the container must be recreated with the
// runtime directory's configuration. Without one, Compose reads the checkout's
// .env; X86-MAC's checkout deliberately has none, and recreating the viewer
// there would start it with every secret and setting blank.
function runtimeCompose(root, runtimeDir) {
  if (!runtimeDir) {
    if (!fs.existsSync(path.join(root, '.env'))) {
      throw new Error('This checkout has no .env, so the viewer would start without its configuration. '
        + 'Set THREE_LANS_RUNTIME_DIR to the directory holding the live .env and Compose file '
        + '(X86-MAC: /Users/colin/ThreeLANS/app); viewer was not rebuilt.');
    }
    return { args: ['compose', '-p', 'three_lans_system'], cwd: root, pull: [] };
  }
  const dir = path.resolve(runtimeDir);
  const composeFile = path.join(dir, 'docker-compose.yml');
  for (const required of [composeFile, path.join(dir, '.env')]) {
    if (!fs.existsSync(required)) throw new Error(`Runtime directory is missing ${required}; viewer was not rebuilt.`);
  }
  if (!fs.readFileSync(composeFile).equals(fs.readFileSync(path.join(root, 'docker-compose.yml')))) {
    throw new Error(`${composeFile} differs from this checkout's docker-compose.yml; sync it deliberately before deploying.`);
  }
  return {
    args: ['compose', '-p', 'three_lans_system', '--project-directory', dir, '-f', composeFile],
    cwd: dir,
    pull: ['--pull', 'never'],
  };
}

function rebuildViewer({
  root = path.resolve(__dirname, '../..'),
  run = execFileSync,
  runtimeDir = process.env.THREE_LANS_RUNTIME_DIR || '',
} = {}) {
  const target = runtimeCompose(root, runtimeDir);
  const metadata = collectBuildMetadata(root);
  const compose = ['compose', '-p', 'three_lans_system'];
  const buildArgs = Object.entries({
    BUILD_COMMIT: metadata.commit,
    BUILD_TIME: metadata.builtAtUtc,
    BUILD_DIRTY: metadata.dirty,
    BUILD_SOURCE_HASH: metadata.sourceHash,
  }).flatMap(([key, value]) => ['--build-arg', `${key}=${value}`]);
  console.log(JSON.stringify(metadata));
  run('docker', [...compose, 'build', ...buildArgs, 'viewer'], { cwd: root, stdio: 'inherit' });
  const after = collectBuildMetadata(root);
  if (after.commit !== metadata.commit || after.dirty !== metadata.dirty || after.sourceHash !== metadata.sourceHash) {
    throw new Error('Source changed during build; viewer was not restarted. Rebuild from a stable checkout.');
  }
  run('docker', [...target.args, 'up', '-d', '--no-build', '--no-deps', ...target.pull, 'viewer'], { cwd: target.cwd, stdio: 'inherit' });
  return metadata;
}

function switchChanges(before, after) {
  if (!after) return ['the new viewer container could not be inspected'];
  return [
    ...before.filter((line) => !after.includes(line)).map((line) => `- ${line}`),
    ...after.filter((line) => !before.includes(line)).map((line) => `+ ${line}`),
  ];
}

// npm run deploy:viewer: the rebuild above, wrapped in the safety steps of releaseSafety.js.
// Nothing is changed unless the viewer is running and its database was backed up and checked.
async function deployViewer({
  root = path.resolve(__dirname, '../..'),
  run = execFileSync,
  env = process.env,
  fetchImpl = globalThis.fetch,
  sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
  now = () => new Date(),
  log = (line) => console.log(line),
} = {}) {
  const runtimeDir = env.THREE_LANS_RUNTIME_DIR || '';
  const target = runtimeCompose(root, runtimeDir);
  const baseUrl = env.THREE_LANS_VIEWER_URL || 'http://127.0.0.1:3010';
  const releasesRoot = path.resolve(env.THREE_LANS_RELEASES_DIR || path.join(path.dirname(target.cwd), 'releases'));
  const preview = collectBuildMetadata(root);

  const viewer = safety.runningViewer(run, target);
  const buildBefore = await safety.runtimeBuild(baseUrl, fetchImpl);
  const probesBefore = await safety.probe(baseUrl, [...safety.PROBES, ...safety.RETIRED], fetchImpl);
  const switchesBefore = safety.viewerSwitches(run, viewer.id);
  let dockerContext = env.DOCKER_CONTEXT || '';
  if (!dockerContext) {
    try { dockerContext = String(run('docker', ['context', 'show'], { encoding: 'utf8' })).trim(); } catch { dockerContext = ''; }
  }

  const started = now();
  const stamp = safety.releaseStamp(started);
  const label = `deploy-${stamp}-${preview.commit.slice(0, 7)}${preview.dirty ? '-dirty' : ''}`;
  fs.mkdirSync(releasesRoot, { recursive: true, mode: 0o700 });
  const releaseDir = path.join(releasesRoot, label);
  fs.mkdirSync(releaseDir, { mode: 0o700 });
  log(`release directory: ${releaseDir}`);

  const record = {
    label,
    startedAtUtc: started.toISOString(),
    previous: { build: buildBefore, image: viewer.image },
    probesBefore,
    switchesBefore,
  };
  const fail = (message) => {
    Object.assign(record, { result: 'failed', error: message, finishedAtUtc: now().toISOString() });
    safety.writeRecord(releaseDir, record);
    return new Error(message);
  };

  try {
    record.backup = safety.backupDatabase(run, target, releaseDir);
  } catch (error) {
    throw fail(error.message);
  }
  log(`database backup: ${record.backup.file}, ${record.backup.bytes} bytes, quick_check ok`);

  const previousCommit = /^[0-9a-f]{7,40}$/u.test(buildBefore?.commit || '') ? `-${buildBefore.commit.slice(0, 7)}` : '';
  record.rollbackTag = `${safety.IMAGE_REPOSITORY}:rollback-${stamp}${previousCommit}`;
  run('docker', ['tag', viewer.image, record.rollbackTag], { stdio: 'inherit' });
  const rollbackScript = safety.writeRollbackScript({ releaseDir, target, rollbackTag: record.rollbackTag, label, dockerContext });
  log(`rollback image: ${record.rollbackTag}`);

  try {
    record.build = rebuildViewer({ root, run, runtimeDir });
  } catch (error) {
    throw fail(`${error.message} If the viewer is unhealthy, roll back with ${rollbackScript}`);
  }

  const healthy = await safety.waitForHealth(baseUrl, fetchImpl, sleep);
  const buildAfter = await safety.runtimeBuild(baseUrl, fetchImpl);
  const probesAfter = await safety.probe(baseUrl, [...safety.PROBES, ...safety.RETIRED], fetchImpl);
  let switchesAfter = null;
  try { switchesAfter = safety.viewerSwitches(run, safety.runningViewer(run, target).id); } catch { switchesAfter = null; }
  const { failures, changes } = safety.compareRelease({ expected: record.build, buildAfter, probesBefore, probesAfter });
  if (!healthy) failures.unshift('/api/health did not answer 200 within two minutes');
  Object.assign(record, { buildAfter, probesAfter, switchesAfter, changes, switchChanges: switchChanges(switchesBefore, switchesAfter) });

  if (failures.length) {
    record.failures = failures;
    throw fail(`Post-deploy checks failed:\n- ${failures.join('\n- ')}\nRoll back with ${rollbackScript}`);
  }
  Object.assign(record, { result: 'ok', finishedAtUtc: now().toISOString() });
  safety.writeRecord(releaseDir, record);
  log(`live: ${buildAfter.commit} (dirty ${buildAfter.dirty}); checks passed`);
  for (const line of [...record.changes, ...record.switchChanges]) log(`changed: ${line}`);
  log(`record: ${path.join(releaseDir, 'release.json')}; roll back with ${rollbackScript}`);
  return record;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--metadata-only') {
    console.log(JSON.stringify(collectBuildMetadata(path.resolve(__dirname, '../..')), null, 2));
  } else if (args.length) {
    throw new Error('Usage: npm run deploy:viewer [-- --metadata-only]');
  } else {
    deployViewer().catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
  }
}

module.exports = { collectBuildMetadata, deployViewer, rebuildViewer };
