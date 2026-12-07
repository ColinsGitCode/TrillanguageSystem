'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { readBounded, readPinned } = require('../../services/handbooks/nursery');
const { library, tracksFor, maxPack, slugOK, validateLesson, releaseDir, readVersion } = require('../../services/handbooks/lessonLibrary');

function pcmDuration(b) {
  if (b.length < 44 || b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE' ||
    b.readUInt32LE(4) !== b.length - 8) throw new Error('Invalid WAV container');
  let rate = 0;
  let samples = 0;
  for (let i = 12; i + 8 <= b.length;) {
    const size = b.readUInt32LE(i + 4);
    const start = i + 8;
    if (size > b.length - start) throw new Error('Truncated WAV');
    const tag = b.toString('ascii', i, i + 4);
    if (tag === 'fmt ') {
      if (size < 16 || b.readUInt16LE(start) !== 1 || b.readUInt16LE(start + 2) !== 1 ||
        b.readUInt16LE(start + 14) !== 16) throw new Error('Expected mono PCM16');
      rate = b.readUInt32LE(start + 4);
    }
    if (tag === 'data') samples = size / 2;
    i = start + size + size % 2;
  }
  if (!Number.isInteger(samples) || !samples || rate < 8000 || rate > 96000) throw new Error('Invalid WAV samples');
  return samples / rate;
}

async function inspect(pack, copyTo = null) {
  const raw = await readBounded(pack, 'lesson.json', maxPack);
  const data = validateLesson(JSON.parse(raw));
  const digest = createHash('sha256').update(raw).digest('hex');
  if (copyTo) {
    await fs.mkdir(path.join(copyTo, 'audio'), { mode: 0o700 });
    await fs.writeFile(path.join(copyTo, 'lesson.json'), raw, { mode: 0o600 });
  }
  for (const u of data.units) {
    let normal = 0;
    for (const speed of tracksFor(u)) {
      const c = u.audio[speed];
      const rel = 'audio/' + u.id + '-' + speed + '.wav';
      const b = await readPinned(pack, rel, c.sha256, c.bytes);
      if (b.length !== c.bytes) throw new Error('Invalid WAV length: ' + rel);
      const duration = pcmDuration(b);
      if (speed === 'normal') normal = duration;
      else if (speed === 'slow' && duration <= normal) throw new Error('Slow recording is not longer: ' + rel);
      if (copyTo) await fs.writeFile(path.join(copyTo, rel), b, { mode: 0o600 });
    }
  }
  return { slug: data.slug, digest, units: data.units.length };
}

async function ensureDir(root, rel) {
  let dir = await fs.realpath(root);
  for (const part of rel.split('/')) {
    dir = path.join(dir, part);
    await fs.mkdir(dir, { mode: 0o700 }).catch(e => { if (e.code !== 'EEXIST') throw e; });
    if (await fs.realpath(dir) !== dir || !(await fs.stat(dir)).isDirectory()) throw new Error('Invalid release directory');
  }
  return dir;
}

async function change(action, root, slug, digest, pack) {
  if (!['publish', 'activate', 'withdraw'].includes(action) || !slugOK(slug)) throw new Error('Invalid operation');
  const rel = releaseDir(slug, digest);
  const active = await ensureDir(root, library + '/active');
  const pointer = path.join(active, slug + '.json');
  const lock = path.join(active, '.' + slug + '.lock');
  await fs.mkdir(lock, { mode: 0o700 });
  try {
    let previous = null;
    try { previous = JSON.parse(await readBounded(root, library + '/active/' + slug + '.json', 1024)).digest; }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (action === 'withdraw') {
      if (previous !== digest) throw new Error('Active revision differs; no change');
      await fs.unlink(pointer);
      return { slug, previous, active: null };
    }
    if (action === 'publish') {
      const parent = await ensureDir(root, path.posix.dirname(rel));
      const tmp = await fs.mkdtemp(path.join(parent, '.stage-'));
      try {
        const found = await inspect(pack, tmp);
        if (found.slug !== slug || found.digest !== digest) throw new Error('Unapproved revision; no change');
        const target = path.join(parent, digest);
        try { await fs.rename(tmp, target); }
        catch (e) { if (!['EEXIST', 'ENOTEMPTY'].includes(e.code)) throw e; }
      } finally { await fs.rm(tmp, { recursive: true, force: true }); }
    }
    const release = await readVersion(root, slug, digest);
    for (const u of release.data.units) for (const speed of tracksFor(u)) await release.readClip(u.id + '-' + speed + '.wav');
    const temp = path.join(active, '.' + randomUUID());
    try {
      await fs.writeFile(temp, JSON.stringify({ digest }) + '\n', { flag: 'wx', mode: 0o600 });
      await fs.rename(temp, pointer);
    } finally { await fs.rm(temp, { force: true }); }
    return { slug, previous, active: digest };
  } finally { await fs.rmdir(lock); }
}

if (require.main === module) {
  const [cmd, ...args] = process.argv.slice(2);
  const task = cmd === 'check' && args.length === 1 ? inspect(args[0])
    : ((cmd === 'publish' && args.length === 4) || (['activate', 'withdraw'].includes(cmd) && args.length === 3))
      ? change(cmd, ...args) : Promise.reject(new Error('check PACK | publish ROOT SLUG DIGEST PACK | activate/withdraw ROOT SLUG DIGEST'));
  task.then(result => console.log(JSON.stringify(result))).catch(e => { console.error(e.message); process.exitCode = 1; });
}
module.exports = { inspect, change };
