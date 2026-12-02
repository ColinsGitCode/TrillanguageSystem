'use strict';

const express = require('express');
const { nurseryEnabled, readReviewedPage } = require('../services/handbooks/nursery');
const { openRelease, renderAudioPage, scriptHash, validClip } = require('../services/handbooks/nurseryAudio');

function createNurseryHandbookRouter(policy, { env = process.env, readPage = readReviewedPage, readRelease = openRelease } = {}) {
  const router = express.Router();
  router.get('/handbook/nursery', async (_req, res) => {
    res.set({
      'Cache-Control': 'private, no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    });
    if (!nurseryEnabled(policy, env)) return res.sendStatus(404);
    try {
      const page = await readPage(env.TEXTBOOK_SOURCE_ROOT);
      // An absent, incomplete or retired manifest must not take down the text edition.
      if (await readRelease(env.TEXTBOOK_SOURCE_ROOT).catch(() => null)) {
        res.set('Content-Security-Policy', res.get('Content-Security-Policy') +
          "; media-src 'self'; script-src 'sha256-" + scriptHash + "'");
        return res.type('html').send(renderAudioPage(page));
      }
      return res.type('html').send(page);
    } catch {
      return res.status(503).type('text').send('学习内容暂不可用。');
    }
  });
  router.get('/handbook/nursery/audio/v1/:name', async (req, res) => {
    res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    const name = req.params.name;
    if (!nurseryEnabled(policy, env) || !validClip.test(name)) return res.sendStatus(404);
    try {
      const release = await readRelease(env.TEXTBOOK_SOURCE_ROOT);
      const bytes = await release.readClip(name);
      res.type('audio/wav').set('Accept-Ranges', 'bytes');
      if (req.headers.range) {
        const ranges = req.range(bytes.length);
        if (!Array.isArray(ranges) || ranges.type !== 'bytes' || ranges.length !== 1) {
          return res.status(416).set('Content-Range', 'bytes */' + bytes.length).end();
        }
        const { start, end } = ranges[0];
        return res.status(206).set('Content-Range', 'bytes ' + start + '-' + end + '/' + bytes.length)
          .send(bytes.subarray(start, end + 1));
      }
      return res.send(bytes);
    } catch {
      return res.sendStatus(503);
    }
  });
  return router;
}

module.exports = { createNurseryHandbookRouter };
