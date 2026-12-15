'use strict';

const express = require('express');
const log = require('../lib/logger').child({ module: 'route/daily-brief' });
const {
  briefEnabled,
  isValidBriefDate,
  listBriefs,
  readBrief,
  readLatestBrief,
  resolveBriefRoot,
} = require('../services/dailyBrief/dailyBriefService');

function createDailyBriefRouter(policy, { env = process.env } = {}) {
  const router = express.Router();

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
      const briefs = await listBriefs(root, { limit });
      return res.json({ success: true, briefs });
    } catch (error) {
      log.warn({ err: error }, 'failed to list daily briefs');
      return next(error);
    }
  });

  router.get('/api/briefs/latest', async (_req, res, next) => {
    try {
      const root = resolveBriefRoot(env);
      const [brief, summaries] = await Promise.all([
        readLatestBrief(root),
        listBriefs(root, { limit: 60 }),
      ]);
      return res.json({
        success: true,
        brief,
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
      const brief = await readBrief(root, date);
      if (!brief) {
        return res.status(404).json({
          error: '未找到该日期的时政综述',
          code: 'BRIEF_NOT_FOUND',
        });
      }
      return res.json({ success: true, brief });
    } catch (error) {
      log.warn({ err: error, date: req.params.date }, 'failed to read daily brief');
      return next(error);
    }
  });

  return router;
}

module.exports = { createDailyBriefRouter };
