'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { readBounded, readPinned } = require('./nursery');

const library = 'personal-handbooks/nursery/library-v1';
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const digestPattern = /^[a-f0-9]{64}$/;
const speeds = ['normal', 'slow'];
const speakers = ['teacher', 'parent'];
const tracksFor = u => u.parallel ? ['normal', 'slow', 'en'] : speeds;
const isHan = /^[\p{Script=Han}々]+$/u;
function validateParallel(u) {
  if (u.parallel === undefined) {
    ensure(u.audio?.en === undefined);
    return;
  }
  const { en, ruby } = u.parallel || {};
  ensure(textOK(en, 1500) && /[a-z]/i.test(en));
  ensure(Array.isArray(ruby) && ruby.length > 0 && ruby.length <= 1000);
  for (const part of ruby) {
    if (typeof part === 'string') ensure(part.length > 0 && !/[\p{Script=Han}々]/u.test(part));
    else ensure(part && typeof part.base === 'string' && isHan.test(part.base) &&
      textOK(part.reading, 200) && /^[ぁ-ゖー]+$/u.test(part.reading));
  }
  ensure(ruby.map(part => typeof part === 'string' ? part : part.base).join('') === u.ja);
}
const maxPack = 512 * 1024;
const maxClip = 4 * 1024 * 1024;
function ensure(ok) { if (!ok) throw new Error('Invalid lesson package'); }
function slugOK(s) { return typeof s === 'string' && s.length <= 48 && slugPattern.test(s); }
function textOK(s, n) { return typeof s === 'string' && s.trim().length > 0 && s.length <= n; }
function validateLesson(data) {
  ensure(data?.format === 'nursery-lesson/v1' && slugOK(data.slug));
  ensure(textOK(data.title, 100) && textOK(data.intro, 500) && Number.isSafeInteger(data.order));
  ensure(Array.isArray(data.units) && data.units.length >= 1 && data.units.length <= 200);
  const seen = new Set();
  for (const u of data.units) {
    ensure(u && slugOK(u.id) && !seen.has(u.id));
    seen.add(u.id);
    ensure(['表达', '词汇', '句型', '练习'].includes(u.kind) && textOK(u.topic, 100));
    for (const k of ['cue', 'ja', 'reading', 'note']) ensure(textOK(u[k], 1500));
    ensure(u.originalZh === undefined || textOK(u.originalZh, 1500));
    // Optional: who says the sentence in the scene. Older packs leave it out.
    ensure(u.speaker === undefined || speakers.includes(u.speaker));
    if (u.studyCard !== undefined) {
      ensure(u.studyCard && ['front', 'pattern', 'contrast'].every(k => textOK(u.studyCard[k], 500)));
    }
    validateParallel(u);
    for (const s of tracksFor(u)) {
      const c = u.audio?.[s];
      ensure(typeof c?.sha256 === 'string' && digestPattern.test(c.sha256));
      ensure(Number.isSafeInteger(c.bytes) && c.bytes > 0 && c.bytes <= maxClip);
    }
  }
  ensure(data.quickPhraseId === undefined || seen.has(data.quickPhraseId));
  if (data.resources !== undefined) {
    ensure(Array.isArray(data.resources) && data.resources.length <= 5);
    for (const entry of data.resources) {
      ensure(entry && textOK(entry.label, 100) && textOK(entry.url, 2048));
      const url = new URL(entry.url);
      ensure(url.protocol === 'https:' && !url.username && !url.password);
    }
  }
  for (const u of data.units) {
    const c = u.fullCard;
    if (c === undefined) continue;
    ensure(!u.studyCard && c && ['title', 'point', 'structure', 'scene', 'usage'].every(k => textOK(c[k], 500)));
    ensure(Array.isArray(c.mistakes) && c.mistakes.length > 0 && c.mistakes.length <= 5 && c.mistakes.every(s => textOK(s, 500)));
    ensure(Array.isArray(c.examples) && c.examples.length > 0 && c.examples.length <= 4 && c.examples[0]?.id === u.id);
    ensure(c.examples.every(e => e && seen.has(e.id) && textOK(e.zh, 500)) && new Set(c.examples.map(e => e.id)).size === c.examples.length);
  }
  for (const u of data.units) {
    if (u.parallel && u.fullCard) ensure(u.fullCard.examples.every(e => data.units.find(v => v.id === e.id)?.parallel));
  }
  return data;
}
function releaseDir(slug, digest) {
  ensure(slugOK(slug) && typeof digest === 'string' && digestPattern.test(digest));
  return library + '/releases/' + slug + '/' + digest;
}
async function readVersion(root, slug, digest) {
  const dir = releaseDir(slug, digest);
  const data = validateLesson(JSON.parse(await readPinned(root, dir + '/lesson.json', digest, maxPack)));
  ensure(data.slug === slug);
  return { data, digest, async readClip(name) {
    const match = /^([a-z0-9-]+)-(normal|slow|en)\.wav$/.exec(name);
    const unit = match && data.units.find(u => u.id === match[1]);
    if (!unit || !tracksFor(unit).includes(match[2])) return null;
    const c = unit.audio[match[2]];
    return readPinned(root, dir + '/audio/' + name, c.sha256, c.bytes);
  } };
}
async function readActiveDigest(root, slug) {
  ensure(slugOK(slug));
  let bytes;
  try { bytes = await readBounded(root, library + '/active/' + slug + '.json', 1024); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const { digest } = JSON.parse(bytes);
  ensure(typeof digest === 'string' && digestPattern.test(digest));
  return digest;
}
async function readActive(root, slug) {
  const digest = await readActiveDigest(root, slug);
  return digest === null ? null : readVersion(root, slug, digest);
}
async function activeSlugs(root) {
  const dir = path.join(await fs.realpath(root), library, 'active');
  let names;
  try {
    ensure(await fs.realpath(dir) === dir);
    names = await fs.readdir(dir);
  } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  return names.filter(name => name.endsWith('.json')).map(name => name.slice(0, -5)).filter(slugOK);
}
const compareLessons = (a, b) => a.order - b.order || a.slug.localeCompare(b.slug);
async function listLessons(root) {
  const out = [];
  for (const slug of await activeSlugs(root)) {
    // One damaged release cannot suppress independently published lessons.
    const entry = await readActive(root, slug).catch(() => null);
    if (entry) out.push(entry.data);
  }
  return out.sort(compareLessons);
}

module.exports = { library, maxPack, maxClip, speeds, tracksFor, speakers, slugOK, validateLesson, releaseDir, readVersion, readActiveDigest, readActive, activeSlugs, compareLessons, listLessons };
