'use strict';

const express = require('express');
const { nurseryEnabled, readReviewedPage } = require('../services/handbooks/nursery');

function createNurseryHandbookRouter(policy, { env = process.env, readPage = readReviewedPage } = {}) {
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
      return res.type('html').send(page);
    } catch {
      return res.status(503).type('text').send('学习内容暂不可用。');
    }
  });
  return router;
}

module.exports = { createNurseryHandbookRouter };
