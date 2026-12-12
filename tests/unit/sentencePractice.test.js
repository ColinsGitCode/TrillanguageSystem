'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const Database = require('better-sqlite3');
const { createSentencePracticeService } = require('../../services/practice/sentencePracticeService');

const markdown = [
  '# Requests', '## 1. 英文:', '- **翻译**: Could you…?',
  '- **例句1**: Could you send the report?', '  - 你能发一下报告吗？',
  '- **例句2**: Could you open the window?', '  - 你能开一下窗吗？',
  '## 2. 日本語:', '- **翻訳**: いただけますか',
  '- **例句1**: 報告書を送っていただけますか。', '  - 能请你发一下报告吗？',
  '- **例句2**: 窓を開けていただけますか。', '  - 能请你开一下窗吗？',
  '## 3. 中文:', '- **翻译**: 礼貌请求',
].join('\n');

function fixture(t, ask) {
  const db = new Database(':memory:');
  db.exec(fs.readFileSync(path.join(__dirname, '../../database/schema.sql'), 'utf8'));
  db.exec('PRAGMA foreign_keys = ON');
  const id = Number(db.prepare(`
    INSERT INTO generations(phrase,llm_provider,folder_name,base_filename,md_file_path,html_file_path,markdown_content,content_hash)
    VALUES ('Requests','test','20261122','requests','requests.md','requests.html',?,?)
  `).run(markdown, 'a'.repeat(64)).lastInsertRowid);
  t.after(() => db.close());
  return { db, id, service: createSentencePracticeService({ db, ask }) };
}

test('both languages use card material without revealing a reference, and only completed attempts are in history', async t => {
  let calls = 0;
  const { service, id } = fixture(t, async () => {
    calls++;
    return { feedback: '礼貌而且意思准确。', suggestion: '' };
  });
  const [ja, en] = await Promise.all([
    service.issue({ language: 'ja', generationId: id }),
    service.issue({ language: 'en' }),
  ]);
  assert.deepEqual(Object.keys(ja), ['id', 'generationId', 'language', 'scene', 'cue']);
  assert.equal(ja.cue, '能请你发一下报告吗？');
  assert.equal(en.cue, '你能发一下报告吗？');
  assert.equal(calls, 0);
  assert.deepEqual(service.history(), []);
  await assert.rejects(service.assess(ja.id, { disputed: true }), { code: 'PRACTICE_UNANSWERED' });
  await assert.rejects(service.submit(ja.id, ' '), { code: 'PRACTICE_ANSWER' });
  await assert.rejects(service.issue({ language: ['ja'] }), { code: 'PRACTICE_LANGUAGE' });
});

test('save answer before AI, coalesce duplicate requests, and preserve self-assessment and disagreement on scenario change', async t => {
  let calls = 0;
  const { service, db, id } = fixture(t, async (_prompt, input) => {
    calls++;
    assert.equal(db.prepare('SELECT answer FROM sentence_practice_attempts WHERE answer IS NOT NULL').get().answer, input.answer);
    return { feedback: '请求表达清楚。', suggestion: '' };
  });
  const tables = ['learning_review_events', 'learning_schedule_states', 'learning_daily_queues', 'card_engagement_events', 'generations'];
  const snapshot = () => tables.map(table => db.prepare('SELECT * FROM ' + table).all());
  const before = snapshot();
  const prompt = await service.issue({ language: 'en', generationId: id });
  const answer = 'Could you send me the report?';
  const [a, b] = await Promise.all([service.submit(prompt.id, answer), service.submit(prompt.id, answer)]);
  assert.equal(calls, 1);
  assert.deepEqual(a, b);
  assert.equal(a.score, undefined);
  await assert.rejects(service.submit(prompt.id, 'overwritten'), { code: 'PRACTICE_ALREADY_ANSWERED' });
  await service.assess(prompt.id, { selfAssessment: 'independent' });
  await service.assess(prompt.id, { disputed: true });
  const next = await service.issue({ language: 'en', previousId: prompt.id });
  assert.equal(next.generationId, prompt.generationId);
  assert.equal(next.cue, '你能开一下窗吗？');
  assert.equal(calls, 1);
  assert.equal(service.history()[0].selfAssessment, 'independent');
  assert.equal(service.history()[0].disputed, true);
  assert.equal(service.history().length, 1);
  assert.deepEqual(snapshot(), before);
});

test('feedback failures and scored replies keep the answer without overwriting, and permit explicit retry', async t => {
  let calls = 0;
  const { service } = fixture(t, async () => {
    if (++calls === 1) throw Error('timeout');
    if (calls === 2) return { feedback: '这句 95 分。', suggestion: '' };
    return { feedback: '可以再明确一下礼貌程度。', suggestion: '送っていただけますか。' };
  });
  const p = await service.issue({ language: 'ja' });
  const answer = '送ってもらえますか。';
  assert.equal((await service.submit(p.id, answer)).feedback, null);
  assert.equal((await service.submit(p.id, answer)).feedback, null);
  assert.equal(service.history()[0].answer, answer);
  await service.assess(p.id, { selfAssessment: 'keep_practicing' });
  assert.equal((await service.submit(p.id, answer)).suggestion, '送っていただけますか。');
  assert.equal(service.history()[0].selfAssessment, 'keep_practicing');
});

test('saved handbook source issues ja and en prompts without leaking reference and supports scenario continuation', async t => {
  const db = new Database(':memory:');
  db.exec(fs.readFileSync(path.join(__dirname, '../../database/schema.sql'), 'utf8'));
  db.exec('PRAGMA foreign_keys = ON');
  t.after(() => db.close());

  const savedUnits = [
    {
      scope: 'life',
      courseTitle: '去理发店',
      topic: '整体长度',
      sentences: [{
        cue: '整体大概剪短两到三厘米就行。',
        ja: '全体的に二、三センチくらい短くしてください。',
        en: 'Could you take about two to three centimeters off all over?',
      }, {
        cue: '请尽量保持现在的发型轮廓。',
        ja: '今の形をキープして整えてください。',
        en: 'Please keep the current shape and tidy it up.',
      }],
    },
  ];

  const service = createSentencePracticeService({
    db,
    savedSource: { enabled: () => true, list: async scope => (scope === 'nursery' ? [] : savedUnits) },
    ask: async () => ({ feedback: '自然而且礼貌。', suggestion: '' }),
  });

  const summary = await service.savedSummary();
  assert.deepEqual(summary, { enabled: true, total: 1, ja: 1, en: 1, byScope: { nursery: 0, life: 1 } });

  await assert.rejects(service.issue({ language: 'ja', source: 'saved', scope: 'nursery' }), { code: 'PRACTICE_NO_SAVED' });

  const prompt = await service.issue({ language: 'ja', source: 'saved', scope: 'life' });
  assert.equal(prompt.generationId, null);
  assert.match(prompt.scene, /还想练 · 去理发店/);
  assert.equal(prompt.cue, '整体大概剪短两到三厘米就行。');
  assert.equal(prompt.reference_answer, undefined);

  const answered = await service.submit(prompt.id, '全体的に二センチくらい短くしてください。');
  assert.equal(answered.feedback, '自然而且礼貌。');

  const next = await service.issue({ language: 'ja', previousId: prompt.id });
  assert.equal(next.cue, '请尽量保持现在的发型轮廓。');

  const enPrompt = await service.issue({ language: 'en', source: 'saved' });
  assert.equal(enPrompt.language, 'en');
  assert.equal(enPrompt.cue, '整体大概剪短两到三厘米就行。');
});

test('closing handbook access hides saved attempts without deleting them or blocking normal practice', async t => {
  const { db, id } = fixture(t);
  let enabled = true;
  let calls = 0;
  const service = createSentencePracticeService({
    db,
    savedSource: {
      enabled: () => enabled,
      list: async () => [{ scope: 'life', courseTitle: 'Demo', sentences: [{ cue: '早安', ja: 'おはよう。' }] }],
    },
    ask: async () => { calls++; return { feedback: '句意清楚。', suggestion: '' }; },
  });
  const normal = await service.issue({ language: 'ja', generationId: id });
  await service.submit(normal.id, 'お願いできますか。');
  const pending = await service.issue({ language: 'ja', source: 'saved' });
  let done;
  for (let i = 0; i < 30; i++) {
    done = await service.issue({ language: 'ja', source: 'saved' });
    await service.submit(done.id, 'おはよう。');
  }
  const before = service.history();
  assert.equal(before.length, 30);
  const previousCalls = calls;
  enabled = false;
  const denied = { code: 'PRACTICE_SAVED_DISABLED', status: 404 };
  await assert.rejects(service.submit(pending.id, 'おはよう。'), denied);
  await assert.rejects(service.submit(done.id, 'おはよう。'), denied);
  await assert.rejects(service.issue({ language: 'ja', previousId: done.id }), denied);
  await assert.rejects(service.assess(done.id, { disputed: true }), denied);
  assert.equal(calls, previousCalls);
  assert.deepEqual(service.history().map(row => row.id), [normal.id]);
  assert.equal((await service.issue({ language: 'ja', generationId: id })).generationId, id);
  enabled = true;
  assert.deepEqual(service.history(), before);
  assert.equal(db.prepare('SELECT answer FROM sentence_practice_attempts WHERE id = ?').get(pending.id).answer, null);
});
