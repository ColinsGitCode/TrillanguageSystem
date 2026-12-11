'use strict';

const express = require('express');
const { nurseryEnabled, readReviewedPage } = require('../services/handbooks/nursery');
const { openRelease, renderAudioPage, scriptHash, validClip } = require('../services/handbooks/nurseryAudio');
const { listLessons, readActive, slugOK } = require('../services/handbooks/lessonLibrary');
const { createLessonOutline } = require('../services/handbooks/lessonOutline');
const views = require('../services/handbooks/lessonViews');
const shell = require('../services/handbooks/lessonShell');
const fullCard = require('../services/handbooks/fullCard');
const { markHash, withMarks } = require('../services/handbooks/markControls');
const { progressHash, withProgress } = require('../services/handbooks/catalogProgress');
const { searchLessons } = require('../services/handbooks/catalogSearch');

const { nursery, life, forSlug } = require('../services/handbooks/collections');
const csp = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
function shellPolicy(hashes, connect = false) {
  return csp.replace("style-src 'unsafe-inline'", "style-src 'self'") + '; script-src ' +
    [shell.themeHash, ...hashes].map(h => "'sha256-" + h + "'").join(' ') + (connect ? "; connect-src 'self'" : '');
}
function playable(res, html, marksEnabled = false, modern = false, hasFullCard = false) {
  const hashes = [scriptHash, ...(marksEnabled ? [markHash] : []), ...(hasFullCard ? [fullCard.hash] : [])];
  const policy = modern ? shellPolicy(hashes, marksEnabled) + (hasFullCard ? "; frame-src 'self'" : '')
    : csp + "; script-src 'sha256-" + scriptHash + "'";
  res.set('Content-Security-Policy', policy + "; media-src 'self'");
  const page = hasFullCard ? html.replace('</main>', () => '<script>' + fullCard.script + '</script></main>') : html;
  return res.type('html').send(renderAudioPage(marksEnabled ? withMarks(page) : page, modern));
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
function collectionRouter(scope, policy, { env = process.env, readPage = readReviewedPage, readRelease = openRelease, marks = null } = {}) {
  const router = express.Router();
  const { base } = scope;
  const source = () => env.TEXTBOOK_SOURCE_ROOT;
  const belongs = slug => forSlug(slug) === scope;
  const courses = async () => (await listLessons(source())).filter(l => belongs(l.slug));
  router.param('slug', (_req, res, next, slug) => belongs(slug) ? next() : res.sendStatus(404));
  // The catalog place is a label only: an unreadable catalog must not hide a readable lesson or card.
  const outline = createLessonOutline();
  const placeOf = async release => views.lessonPlace(await outline(source(), release).catch(() => []), release.data.slug);
  async function renderLesson(res, release) {
    let marked = null;
    try { if (marks) marked = new Map(marks.forLesson(release.data.slug).map(m => [m.id, m.token])); }
    catch { /* Fail closed for marks, but keep the lesson readable. */ }
    const place = await placeOf(release);
    return playable(res, views.lesson(release, marked, place), Boolean(marked), true, release.data.units.some(u => u.fullCard));
  }
  if (scope === nursery) router.use('/lesson-card', (_req, res, next) => {
    res.set({ 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "frame-ancestors 'self'; object-src 'none'; base-uri 'self'" });
    return nurseryEnabled(policy, env) ? next() : res.sendStatus(404);
  });
  router.use(base, (_req, res, next) => {
    res.set({ 'Cache-Control': 'private, no-store', 'Content-Security-Policy': csp, 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' });
    if (!nurseryEnabled(policy, env)) return res.sendStatus(404);
    return next();
  });
  if (scope === nursery) router.get(shell.asset, (_req, res) => res.set('Cache-Control', 'private, max-age=31536000, immutable').type('css').send(shell.css));
  router.get(base + '/lessons/:slug/cards/:id', async (req, res) => {
    const { slug, id } = req.params;
    if (!slugOK(slug) || !slugOK(id)) return res.sendStatus(404);
    try {
      const release = await readActive(source(), slug);
      const unit = release?.data.units.find(u => u.id === id);
      if (!unit?.fullCard) return res.sendStatus(404);
      let mark = null;
      if (marks) {
        try {
          const row = marks.forLesson(slug).find(m => m.id === id);
          mark = { url: base + '/saved/' + encodeURIComponent(slug) + '/' + encodeURIComponent(id), token: row?.token || '' };
        } catch { /* Fail closed for marks, keep the card readable. */ }
      }
      const projected = fullCard.project(release, unit, await placeOf(release), mark);
      if (req.query.from === 'saved' && marks) {
        try {
          const rows = marks.list().filter(r => belongs(r.slug));
          const uniqueSlugs = [...new Set(rows.map(r => r.slug))];
          const releases = new Map(await Promise.all(uniqueSlugs.map(async s => [
            s,
            s === slug ? release : await readActive(source(), s).catch(() => null),
          ])));
          const savedCards = [];
          for (const r of rows) {
            const rel = releases.get(r.slug);
            const u = rel?.data.units.find(item => item.id === r.id);
            if (u?.fullCard) savedCards.push({ slug: r.slug, id: u.id, title: u.fullCard.title });
          }
          const idx = savedCards.findIndex(item => item.slug === slug && item.id === id);
          if (idx >= 0) {
            projected.position = idx + 1;
            projected.total = savedCards.length;
            projected.prev = savedCards[idx - 1] || null;
            projected.next = savedCards[idx + 1] || null;
            projected.fromSaved = true;
          }
        } catch { /* Fail closed: keep single-lesson paging. */ }
      }
      return res.json(projected);
    } catch { return res.sendStatus(503); }
  });
  router.get(base + '/search', async (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const lessons = q.trim() ? await courses() : [];
      return res.json(searchLessons(lessons, q, scope));
    } catch { return res.sendStatus(503); }
  });
  router.get(base + '/lessons', async (_req, res) => {
    res.set('Content-Security-Policy', shellPolicy([progressHash]));
    let saved = null;
    try { if (marks) saved = marks.list().reduce((m, r) => m.set(r.slug, (m.get(r.slug) || 0) + 1), new Map()); }
    catch { /* The counts are a hint: an unreadable mark store must not hide the catalog. */ }
    try { return res.type('html').send(withProgress(views.catalog(await courses(), saved, scope))); }
    catch { return res.sendStatus(503); }
  });
  router.get(base + '/saved', async (_req, res) => {
    if (!marks) return res.sendStatus(503);
    try {
      const rows = marks.list().filter(r => belongs(r.slug));
      const lessons = rows.length ? await courses().catch(() => []) : [];
      const uniqueSlugs = [...new Set(rows.map(r => r.slug))];
      const digests = new Map();
      if (uniqueSlugs.length) {
        const active = await Promise.all(uniqueSlugs.map(async s => [s, await readActive(source(), s).catch(() => null)]));
        for (const [s, rel] of active) if (rel?.digest) digests.set(s, rel.digest);
      }
      const courseMap = new Map(lessons.map(l => [l.slug, l]));
      const hasFullCard = rows.some(r => Boolean(courseMap.get(r.slug)?.units.find(item => item.id === r.id)?.fullCard));
      const html = views.savedList(rows, lessons, scope, digests);
      if (digests.size || hasFullCard) return playable(res, html, true, true, hasFullCard);
      res.set('Content-Security-Policy', shellPolicy([markHash], true));
      return res.type('html').send(withMarks(html));
    } catch { return res.status(503).type('text').send('暂时无法读取标记，请刷新重试。'); }
  });
  router.route(base + '/saved/:slug/:id')
    .all((req, res, next) => {
      if (!['PUT', 'DELETE'].includes(req.method)) return res.sendStatus(405);
      if (req.get('X-Nursery-Action') !== 'practice-mark' ||
        (req.get('Sec-Fetch-Site') && req.get('Sec-Fetch-Site') !== 'same-origin')) return res.sendStatus(403);
      if (!slugOK(req.params.slug) || !slugOK(req.params.id)) return res.sendStatus(404);
      if (!marks) return res.sendStatus(503);
      return next();
    })
    .put(async (req, res) => {
      const { slug, id } = req.params;
      try {
        const release = await readActive(source(), slug);
        if (!release?.data.units.some(u => u.id === id)) return res.sendStatus(404);
        const result = await marks.save(slug, id);
        return res.status(result.created ? 201 : 200).json({ success: true, ...result });
      } catch { return res.sendStatus(503); }
    })
    .delete(async (req, res) => {
      const match = /^"([a-f0-9-]{36})"$/.exec(req.get('If-Match') || '');
      if (!match) return res.sendStatus(428);
      try {
        if (!await marks.remove(req.params.slug, req.params.id, match[1])) return res.sendStatus(412);
        return res.json({ success: true, mark: null });
      } catch { return res.sendStatus(503); }
    });
  router.get(base + '/lessons/:slug', async (req, res) => {
    if (!slugOK(req.params.slug)) return res.sendStatus(404);
    try {
      const release = await readActive(source(), req.params.slug);
      return release ? await renderLesson(res, release) : res.sendStatus(404);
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
  if (scope === life) {
    router.get(base, (_req, res) => res.redirect(302, scope.home));
    return router;
  }
  router.get(base, async (_req, res) => {
    try {
      const core = await readActive(source(), 'core-30').catch(() => null);
      if (core) return await renderLesson(res, core);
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
function createNurseryHandbookRouter(policy, options) {
  return express.Router().use(collectionRouter(nursery, policy, options), collectionRouter(life, policy, options));
}
module.exports = { createNurseryHandbookRouter };
