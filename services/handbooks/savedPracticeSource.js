'use strict';

const { nurseryEnabled } = require('./nursery');
const { readActive } = require('./lessonLibrary');
const { forSlug } = require('./collections');

// Keep the pack schema, release lookup and marks private to the handbook.
function practiceSentence(unit) {
  return { cue: unit.originalZh || unit.cue, ja: unit.ja, en: unit.parallel?.en };
}

function createSavedPracticeSource(policy, { marks, env = process.env }) {
  const enabled = () => Boolean(marks && env.TEXTBOOK_SOURCE_ROOT && nurseryEnabled(policy, env));
  async function list(scope) {
    if (!enabled()) return [];
    const rows = marks.list().filter(row => scope === 'all' || forSlug(row.slug).key === scope);
    const slugs = [...new Set(rows.map(row => row.slug))];
    const releases = new Map(await Promise.all(slugs.map(async slug => [
      slug, await readActive(env.TEXTBOOK_SOURCE_ROOT, slug).catch(() => null),
    ])));
    const items = [];
    for (const { slug, id } of rows) {
      const lesson = releases.get(slug)?.data;
      const unit = lesson?.units.find(entry => entry.id === id);
      if (!unit) continue;
      const related = (unit.fullCard?.examples || []).slice(1)
        .map(example => lesson.units.find(entry => entry.id === example.id)).filter(Boolean);
      items.push({
        scope: forSlug(slug).key,
        courseTitle: lesson.title,
        topic: unit.topic,
        sentences: [unit, ...related].map(practiceSentence),
      });
    }
    return items;
  }
  return { enabled, list };
}

module.exports = { createSavedPracticeSource };
