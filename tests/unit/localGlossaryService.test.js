'use strict';

process.env.DB_PATH = ':memory:';
process.env.LOG_SILENT = '1';

const assert = require('node:assert/strict');
const test = require('node:test');
const databaseModule = require('../../services/storage/databaseService');
const localGlossaryRows = require('../../services/storage/db/localGlossary');
const { DatabaseService } = databaseModule;
const { LocalGlossaryService } = require('../../services/localGlossary/localGlossaryService');
const { englishAliases, normalizeTerm } = require('../../services/localGlossary/localGlossaryNormalizer');

const HASH = 'a'.repeat(64);

function seedGeneration(service) {
  return Number(service.db.prepare(`
    INSERT INTO generations(
      phrase, phrase_language, card_type, source_mode, llm_provider, llm_model,
      folder_name, base_filename, md_file_path, html_file_path, meta_file_path,
      markdown_content, content_hash, generation_date, request_id
    ) VALUES (
      '勤務表', 'ja', 'trilingual', 'input', 'deepseek', 'deepseek-v4-pro',
      '20260804', 'local-glossary', '/tmp/gloss.md', '/tmp/gloss.html', '/tmp/gloss.json',
      @markdown, @hash, '2026-08-04', @requestId
    )
  `).run({
    hash: HASH,
    requestId: `local-glossary-${Date.now()}-${Math.random()}`,
    markdown: [
      '# 勤務表',
      '## 1. 英文',
      '- **例句1**: I fill in my timesheet every Friday.',
      '  - 我每周五填写考勤表。',
      '## 2. 日本語',
      '- **例句1**: 毎週金曜日に勤務表を記入します。',
      '  - 我每周五填写考勤表。',
    ].join('\n'),
  }).lastInsertRowid);
}

test.after(() => databaseModule.close());

test('normalizes English inflections and a single Japanese conjugation conservatively', async () => {
  assert.ok(englishAliases('studies').includes('study'));
  const japanese = await normalizeTerm('食べた', 'ja');
  assert.ok(japanese.aliases.includes('食べた'));
  assert.equal(japanese.canonicalForm, '食べる');
});

test('maps an inflected Japanese selection to its dictionary form after the form as written', async () => {
  const cases = {
    落ち着いて: ['落ち着いて', '落ち着く'],
    挟んで: ['挟んで', '挟む'],
    乱れています: ['乱れています', '乱れる'],
    寝ちゃった: ['寝ちゃった', '寝る'],
    楽しかった: ['楽しかった', '楽しい'],
    楽しくて: ['楽しくて', '楽しい'],
    見ないで: ['見ないで', '見る'],
    言われて: ['言われて', '言われる', '言う'],
    受診しました: ['受診しました', '受診する', '受診'],
    処方してもらいました: ['処方してもらいました', '処方する', '処方'],
    体を動かして: ['体を動かして', '体を動かす'],
    楽しみにしています: ['楽しみにしています', '楽しみにする'],
    活発な: ['活発な', '活発'],
    元気でした: ['元気でした', '元気'],
  };
  for (const [text, aliases] of Object.entries(cases)) {
    const term = await normalizeTerm(text, 'ja');
    assert.deepEqual(term.aliases, aliases, text);
    assert.equal(term.normalizedForm, aliases[1], text);
  }
});

test('leaves Japanese words and phrases that are not one inflected word as written', async () => {
  for (const text of ['体を動かす', '読み聞かせ', 'じゃれ合う', '楽しそう', '起きた後', '入園してから', 'ています', '依然として']) {
    const term = await normalizeTerm(text, 'ja');
    assert.deepEqual(term.aliases, [text], text);
    assert.equal(term.normalizedForm, text, text);
  }
});

test('does not give a dictionary-form selection the translation of an inflected card sentence', async () => {
  const database = new DatabaseService(':memory:');
  try {
    const generationId = Number(database.db.prepare(`
      INSERT INTO generations(
        phrase, phrase_language, card_type, source_mode, llm_provider, llm_model,
        folder_name, base_filename, md_file_path, html_file_path, meta_file_path,
        markdown_content, content_hash, generation_date, request_id
      ) VALUES (
        '楽しかった', 'ja', 'trilingual', 'input', 'deepseek', 'deepseek-v4-pro',
        '20261204', 'local-glossary', '/tmp/fun.md', '/tmp/fun.html', '/tmp/fun.json',
        @markdown, @hash, '2026-12-04', @requestId
      )
    `).run({
      hash: HASH,
      requestId: `local-glossary-fun-${Date.now()}`,
      markdown: ['# 楽しかった', '## 2. 日本語', '- **例句1**: 楽しかった。', '  - 刚才真愉快。'].join('\n'),
    }).lastInsertRowid);
    const service = new LocalGlossaryService({ database, llmEnabled: false });
    await service.createEntry({ language: 'ja', canonicalForm: '楽しい', zhGloss: '开心、有趣', sourceKind: 'imported' });
    const dictionaryForm = await service.lookup({ language: 'ja', text: '楽しい', generationId });
    assert.equal(dictionaryForm.gloss.zhGloss, '开心、有趣');
    const asWritten = await service.lookup({ language: 'ja', text: '楽しかった', generationId });
    assert.equal(asWritten.gloss.sourceKind, 'current-card');
    assert.equal(asWritten.gloss.zhGloss, '刚才真愉快。');
  } finally {
    database.close();
  }
});

test('finds a local entry stored by dictionary form from its te-form selection', async () => {
  const database = new DatabaseService(':memory:');
  try {
    const service = new LocalGlossaryService({ database, llmEnabled: false });
    await service.createEntry({ language: 'ja', canonicalForm: '落ち着く', zhGloss: '平静、稳定', sourceKind: 'imported' });
    await service.createEntry({ language: 'ja', canonicalForm: '受診', zhGloss: '就诊', sourceKind: 'imported' });
    const teForm = await service.lookup({ language: 'ja', text: '落ち着いて' });
    assert.equal(teForm.status, 'exact');
    assert.equal(teForm.gloss.zhGloss, '平静、稳定');
    const suru = await service.lookup({ language: 'ja', text: '受診しました' });
    assert.equal(suru.gloss.zhGloss, '就诊');
    assert.equal(suru.status, 'candidate');
  } finally {
    database.close();
  }
});

test('reads an exact Chinese example translation from the current card without writing glossary rows', async () => {
  const database = new DatabaseService(':memory:');
  try {
    const generationId = seedGeneration(database);
    const service = new LocalGlossaryService({ database, llmEnabled: false });
    const result = await service.lookup({
      language: 'en',
      text: 'I fill in my timesheet every Friday.',
      generationId,
    });
    assert.equal(result.status, 'exact');
    assert.equal(result.gloss.zhGloss, '我每周五填写考勤表。');
    assert.equal(result.gloss.sourceKind, 'current-card');
    assert.equal(database.db.prepare('SELECT COUNT(*) AS count FROM local_glossary_entries').get().count, 0);
    assert.equal(database.db.prepare('SELECT COUNT(*) AS count FROM local_glossary_proposals').get().count, 0);
  } finally {
    database.close();
  }
});

test('creates, edits and archives a manually confirmed local gloss with optimistic versions', async () => {
  const database = new DatabaseService(':memory:');
  try {
    const service = new LocalGlossaryService({ database, llmEnabled: false });
    const created = await service.createEntry({ language: 'en', canonicalForm: 'timesheet', zhGloss: '考勤表' });
    assert.equal(created.version, 1);
    const lookup = await service.lookup({ language: 'en', text: 'timesheets' });
    assert.equal(lookup.gloss.zhGloss, '考勤表');
    assert.equal(lookup.gloss.sourceKind, 'manual');
    const updated = await service.updateEntry(created.id, {
      expectedVersion: 1,
      canonicalForm: 'timesheet',
      zhGloss: '工时表；考勤表',
    });
    assert.equal(updated.version, 2);
    await assert.rejects(
      service.updateEntry(created.id, { expectedVersion: 1, zhGloss: '旧版本' }),
      (error) => error.code === 'LOCAL_GLOSSARY_VERSION_CONFLICT'
    );
    const archived = service.archiveEntry(created.id, { expectedVersion: 2 });
    assert.equal(archived.status, 'archived');
  } finally {
    database.close();
  }
});

test('reports a duplicate active gloss as a conflict from the SQLite error code', async () => {
  const database = new DatabaseService(':memory:');
  try {
    const service = new LocalGlossaryService({ database, llmEnabled: false });
    const first = await service.createEntry({ language: 'en', canonicalForm: 'invoice', zhGloss: '发票' });
    await assert.rejects(
      service.createEntry({ language: 'en', canonicalForm: 'invoice', zhGloss: '账单' }),
      (error) => error.code === 'LOCAL_GLOSSARY_ENTRY_CONFLICT' && error.status === 409
    );
    service.archiveEntry(first.id, { expectedVersion: first.version });
    await service.createEntry({ language: 'en', canonicalForm: 'invoice', zhGloss: '账单' });
    const archived = localGlossaryRows.getEntry(database.db, first.id);
    assert.throws(
      () => service.restoreEntry(first.id, { expectedVersion: archived.version }),
      (error) => error.code === 'LOCAL_GLOSSARY_ENTRY_CONFLICT' && error.status === 409
    );
  } finally {
    database.close();
  }
});

test('keeps DeepSeek output pending until a user accepts an editable Chinese candidate', async () => {
  const database = new DatabaseService(':memory:');
  let calls = 0;
  try {
    const service = new LocalGlossaryService({
      database,
      llmEnabled: true,
      now: () => '2026-08-04T00:00:00.000Z',
      llm: {
        async generateJson() {
          calls += 1;
          return {
            text: JSON.stringify({ zhGloss: '接手；交接', explanation: '工作场景中的责任转移。' }),
            rawOutput: '{"zhGloss":"接手；交接"}',
            model: 'deepseek-v4-pro',
            usage: { input: 10, output: 8, total: 18 },
          };
        },
      },
    });
    const proposed = await service.propose({
      requestKey: 'unit-request-001',
      language: 'en',
      text: 'handoff',
      contextLabel: '工作交接',
    });
    assert.equal(calls, 1);
    assert.equal(proposed.proposal.status, 'pending');
    assert.equal(database.db.prepare('SELECT COUNT(*) AS count FROM local_glossary_entries').get().count, 0);

    const accepted = await service.acceptProposal(proposed.proposal.id, { zhGloss: '工作交接' });
    assert.equal(accepted.proposal.status, 'accepted');
    assert.equal(accepted.entry.zhGloss, '工作交接');
    assert.equal(accepted.entry.sourceKind, 'llm-confirmed');
    const lookup = await service.lookup({ language: 'en', text: 'handoff' });
    assert.equal(lookup.gloss.zhGloss, '工作交接');
  } finally {
    database.close();
  }
});

test('does not call DeepSeek when proposal generation is disabled', async () => {
  const database = new DatabaseService(':memory:');
  try {
    const service = new LocalGlossaryService({
      database,
      llmEnabled: false,
      llm: { generateJson: async () => { throw new Error('must not run'); } },
    });
    await assert.rejects(
      service.propose({ requestKey: 'disabled-request', language: 'ja', text: '勤務表' }),
      (error) => error.code === 'LOCAL_GLOSSARY_LLM_DISABLED'
    );
  } finally {
    database.close();
  }
});

test('context explanation is opt-in, bounded and writes no glossary or proposal rows', async () => {
  const database = new DatabaseService(':memory:');
  let calls = 0;
  const llm = { generateJson: async (prompt) => {
    calls += 1;
    assert.match(prompt, /原文数据/);
    return { text: JSON.stringify({ explanation: '这里表示用户账号。' }), model: 'fixture' };
  } };
  try {
    const disabled = new LocalGlossaryService({ database, llm, llmEnabled: false });
    await assert.rejects(disabled.explainContext({ text: 'ユーザー', language: 'ja', context: 'ユーザーアカウント' }), { code: 'LOCAL_GLOSSARY_LLM_DISABLED' });
    assert.equal(calls, 0);
    const service = new LocalGlossaryService({ database, llm, llmEnabled: true });
    await assert.rejects(service.explainContext({ text: 'ユーザー', language: 'ja', context: '別の文' }), { code: 'LOCAL_GLOSSARY_CONTEXT_MISMATCH' });
    await assert.rejects(service.explainContext({ text: 'a', language: 'en', context: 'a'.repeat(401) }), { code: 'LOCAL_GLOSSARY_TEXT_INVALID' });
    assert.equal(calls, 0);
    const before = database.db.prepare('SELECT total_changes() AS count').get().count;
    assert.equal((await service.explainContext({ text: 'ユーザー', language: 'ja', context: 'ユーザーアカウント' })).explanation, '这里表示用户账号。');
    assert.equal(database.db.prepare('SELECT total_changes() AS count').get().count, before);
    service.llm = { generateJson: async () => ({ text: '{"explanation":123}' }) };
    await assert.rejects(service.explainContext({ text: 'user', language: 'en', context: 'user account' }), { code: 'LOCAL_GLOSSARY_LLM_INVALID_RESPONSE' });
  } finally { database.close(); }
});

test('context explanation respects sandbox high-cost gates and generation quotas', () => {
  const { isHighCostRequest, authorizeWorkspaceRequest } = require('../../lib/workspaceAccess');
  const { classifyQuotaRequest } = require('../../services/sandbox/sandboxQuotaService');
  const path = '/api/local-glossary/explain';
  assert.equal(isHighCostRequest('POST', path), true);
  assert.equal(classifyQuotaRequest('POST', path), 'generation');
  assert.equal(authorizeWorkspaceRequest({ mode: 'sandbox', sandboxWriteEnabled: true, sandboxHighCostEnabled: false }, { method: 'POST', path }).code, 'WORKSPACE_HIGH_COST_DISABLED');
});
