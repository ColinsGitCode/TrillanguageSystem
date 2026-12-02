'use strict';

const express = require('express');
const { nurseryEnabled, readReviewedPage } = require('../services/handbooks/nursery');
const { openRelease, renderAudioPage, scriptHash, validClip } = require('../services/handbooks/nurseryAudio');
const { listLessons, readActive, slugOK } = require('../services/handbooks/lessonLibrary');
const views = require('../services/handbooks/lessonViews');

const base = '/handbook/nursery';
const csp = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
function playable(res, html) {
  res.set('Content-Security-Policy', csp + "; media-src 'self'; script-src 'sha256-" + scriptHash + "'");
  return res.type('html').send(renderAudioPage(html));
}
function sendAudio(req, res, bytes) {
  if (!bytes) return res.sendStatus(404);
  res.type('audio/wav').set('Accept-Ranges', 'bytes');
  if (!req.headers.range) return res.send(bytes);
  const ranges = req.range(bytes.length);
  if (!Array.isArray(ranges) || ranges.type !== 'bytes' || ranges.length !== 1) {
    return res.status(416).set('Content-Range', 'bytes */' + bytes.length).end();
  }
  const { start, end } = ranges[0];
  return res.status(206).set('Content-Range', 'bytes ' + start + '-' + end + '/' + bytes.length)
    .send(bytes.subarray(start, end + 1));
}
function createNurseryHandbookRouter(policy, { env = process.env, readPage = readReviewedPage, readRelease = openRelease } = {}) {
  const router = express.Router();
  const source = () => env.TEXTBOOK_SOURCE_ROOT;
  router.use(base, (_req, res, next) => {
    res.set({ 'Cache-Control': 'private, no-store', 'Content-Security-Policy': csp, 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' });
    if (!nurseryEnabled(policy, env)) return res.sendStatus(404);
    return next();
  });
  router.get(base + '/lessons', async (_req, res) => {
    try { return res.type('html').send(views.catalog(await listLessons(source()))); }
    catch { return res.sendStatus(503); }
  });
  router.get(base + '/lessons/:slug', async (req, res) => {
    if (!slugOK(req.params.slug)) return res.sendStatus(404);
    try {
      const release = await readActive(source(), req.params.slug);
      return release ? playable(res, views.lesson(release)) : res.sendStatus(404);
    } catch { return res.sendStatus(503); }
  });
  router.get(base + '/lessons/:slug/audio/:revision/:name', async (req, res) => {
    const { slug, revision, name } = req.params;
    if (!slugOK(slug) || !/^[a-f0-9]{64}$/.test(revision)) return res.sendStatus(404);
    try {
      const release = await readActive(source(), slug);
      if (release?.digest !== revision) return res.sendStatus(404);
      return sendAudio(req, res, await release.readClip(name));
    } catch { return res.sendStatus(503); }
  });
  router.get(base, async (_req, res) => {
    try {
      const core = await readActive(source(), 'core-30').catch(() => null);
      if (core) return playable(res, views.lesson(core));
      const page = await readPage(source());
      if (await readRelease(source()).catch(() => null)) return playable(res, page);
      return res.type('html').send(page);
    } catch { return res.status(503).type('text').send('学习内容暂不可用。'); }
  });
  router.get(base + '/audio/v1/:name', async (req, res) => {
    if (!validClip.test(req.params.name)) return res.sendStatus(404);
    try { return sendAudio(req, res, await (await readRelease(source())).readClip(req.params.name)); }
    catch { return res.sendStatus(503); }
  });
  return router;
}
module.exports = { createNurseryHandbookRouter };
