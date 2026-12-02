'use strict';

const { randomUUID } = require('node:crypto');

function createPracticeMarks(db, runWrite = op => op()) {
  const cols = 'lesson_slug AS slug, unit_id AS id, marked_at_utc AS markedAt, mark_token AS token';
  const where = ' WHERE lesson_slug = ? AND unit_id = ?';
  const all = db.prepare('SELECT ' + cols + ' FROM nursery_practice_marks ORDER BY marked_at_utc DESC, lesson_slug, unit_id');
  const byLesson = db.prepare('SELECT ' + cols + ' FROM nursery_practice_marks WHERE lesson_slug = ?');
  const one = db.prepare('SELECT ' + cols + ' FROM nursery_practice_marks' + where);
  const add = db.prepare('INSERT INTO nursery_practice_marks (lesson_slug, unit_id, marked_at_utc, mark_token) VALUES (?, ?, ?, ?) ON CONFLICT (lesson_slug, unit_id) DO NOTHING');
  const remove = db.prepare('DELETE FROM nursery_practice_marks' + where + ' AND mark_token = ?');
  const save = db.transaction((slug, id) => {
    const { changes } = add.run(slug, id, new Date().toISOString(), randomUUID());
    return { created: changes === 1, mark: one.get(slug, id) };
  });
  const drop = db.transaction((slug, id, token) => {
    const row = one.get(slug, id);
    if (!row) return true;
    if (row.token !== token) return false;
    return remove.run(slug, id, token).changes === 1;
  });
  return {
    list: () => all.all(),
    forLesson: slug => byLesson.all(slug),
    save: (slug, id) => runWrite(() => save.immediate(slug, id)),
    remove: (slug, id, token) => runWrite(() => drop.immediate(slug, id, token)),
  };
}

module.exports = { createPracticeMarks };
