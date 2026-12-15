'use strict';

const express = require('express');
const log = require('../lib/logger').child({ module: 'route/daily-brief' });
const {
  briefEnabled,
  enrichBriefRuby,
  isValidBriefDate,
  listBriefs,
  readBrief,
  readLatestBrief,
  resolveBriefRoot,
  searchBriefs,
} = require('../services/dailyBrief/dailyBriefService');

function collectBriefPhrases(brief) {
  if (!brief) return [];
  const phrases = [];
  for (const item of brief.items || []) {
    if (item.nhkQuote?.ja) phrases.push(item.nhkQuote.ja);
  }
  for (const v of brief.vocabulary || []) {
    if (v.ja) phrases.push(v.ja);
  }
  return [...new Set(phrases)];
}

function createDailyBriefRouter(policy, {
  env = process.env,
  annotateRuby = null,
  findExistingPhrases = null,
} = {}) {
  const router = express.Router();
  const rubyCache = new Map();

  async function enrich(brief) {
    if (!brief || typeof annotateRuby !== 'function') return brief;
    const key = `${brief.date}:${brief.generatedAtUtc}`;
    if (rubyCache.has(key)) return rubyCache.get(key);
    const enriched = await enrichBriefRuby(brief, annotateRuby);
    rubyCache.set(key, enriched);
    if (rubyCache.size > 30) {
      const oldestKey = rubyCache.keys().next().value;
      rubyCache.delete(oldestKey);
    }
    return enriched;
  }

  function resolveExisting(brief) {
    if (!brief || typeof findExistingPhrases !== 'function') return [];
    try {
      return findExistingPhrases(collectBriefPhrases(brief)) || [];
    } catch {
      return [];
    }
  }

  router.use('/api/briefs', (_req, res, next) => {
    res.set({
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    if (!briefEnabled(policy, env)) {
      return res.status(404).json({
        error: '当前工作区未启用每日时政',
        code: 'DAILY_BRIEF_DISABLED',
      });
    }
    return next();
  });

  router.get('/api/briefs', async (req, res, next) => {
    try {
      const root = resolveBriefRoot(env);
      const limit = Number(req.query.limit) || 60;
      const query = String(req.query.q || '').trim();
      const briefs = query
        ? await searchBriefs(root, query, { limit })
        : await listBriefs(root, { limit });
      return res.json({ success: true, query, briefs });
    } catch (error) {
      log.warn({ err: error }, 'failed to list daily briefs');
      return next(error);
    }
  });

  router.get('/api/briefs/latest', async (_req, res, next) => {
    try {
      const root = resolveBriefRoot(env);
      const [rawBrief, summaries] = await Promise.all([
        readLatestBrief(root),
        listBriefs(root, { limit: 60 }),
      ]);
      const brief = await enrich(rawBrief);
      return res.json({
        success: true,
        brief,
        existingPhrases: resolveExisting(brief),
        availableDates: summaries.map((entry) => entry.date),
      });
    } catch (error) {
      log.warn({ err: error }, 'failed to read latest daily brief');
      return next(error);
    }
  });

  router.get('/api/briefs/:date', async (req, res, next) => {
    try {
      const { date } = req.params;
      if (!isValidBriefDate(date)) {
        return res.status(400).json({
          error: '日期格式无效，请使用 YYYY-MM-DD',
          code: 'INVALID_BRIEF_DATE',
        });
      }
      const root = resolveBriefRoot(env);
      const rawBrief = await readBrief(root, date);
      if (!rawBrief) {
        return res.status(404).json({
          error: '未找到该日期的时政综述',
          code: 'BRIEF_NOT_FOUND',
        });
      }
      const brief = await enrich(rawBrief);
      return res.json({
        success: true,
        brief,
        existingPhrases: resolveExisting(brief),
      });
    } catch (error) {
      log.warn({ err: error, date: req.params.date }, 'failed to read daily brief');
      return next(error);
    }
  });

  return router;
}

module.exports = { createDailyBriefRouter };
