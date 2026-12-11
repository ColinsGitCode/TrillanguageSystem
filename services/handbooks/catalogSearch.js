'use strict';

function anchorOf(slug, id) {
  return (slug === 'core-30' ? 'nursery-core-' : 'item-') + id;
}

function searchLessons(lessons, rawQuery, scope) {
  const query = typeof rawQuery === 'string' ? rawQuery.trim().slice(0, 80) : '';
  if (!query) return { query: '', total: 0, results: [] };
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
  const results = [];
  let total = 0;
  for (const course of lessons) {
    const courseHaystack = [course.title, course.slug].filter(Boolean).join(' ').toLowerCase();
    for (const u of course.units) {
      const hay = [
        courseHaystack,
        u.topic,
        u.cue,
        u.ja,
        u.reading,
        u.parallel?.en || '',
        u.note,
        u.fullCard?.title || '',
        u.fullCard?.point || '',
      ].join('\n').toLowerCase();
      if (!tokens.every(t => hay.includes(t))) continue;
      total += 1;
      if (results.length < 30) {
        results.push({
          slug: course.slug,
          courseTitle: course.title,
          id: u.id,
          topic: u.topic,
          cue: u.cue,
          ja: u.ja,
          reading: u.reading,
          en: u.parallel?.en || '',
          hasFullCard: Boolean(u.fullCard),
          lessonUrl: scope.home + '/' + course.slug + '#' + anchorOf(course.slug, u.id),
          cardUrl: u.fullCard ? '/lesson-card/' + course.slug + '/' + u.id : '',
        });
      }
    }
  }
  return { query, total, results };
}

function buildSearchIndex(lessons, scope) {
  const items = [];
  for (const course of lessons) {
    for (const u of course.units || []) {
      if (!u || !u.id || !u.cue) continue;
      items.push({
        s: course.slug,
        ct: course.title,
        id: u.id,
        tp: u.topic || '',
        c: u.cue,
        j: u.ja || '',
        r: u.reading || '',
        e: u.parallel?.en || '',
        n: u.note || '',
        ft: u.fullCard?.title || '',
        u: scope.home + '/' + course.slug + '#' + anchorOf(course.slug, u.id),
        k: u.fullCard ? '/lesson-card/' + course.slug + '/' + u.id : '',
      });
    }
  }
  return JSON.stringify(items).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

module.exports = { searchLessons, buildSearchIndex };
