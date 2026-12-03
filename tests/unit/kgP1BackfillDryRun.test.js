'use strict';

process.env.DB_PATH = ':memory:';
process.env.LOG_SILENT = '1';

const assert = require('node:assert/strict');
const test = require('node:test');
const databaseModule = require('../../services/storage/databaseService');
const { DatabaseService } = databaseModule;
const {
  buildKnowledgeBackfillManifest,
  studyItemSources,
} = require('../../services/kg/application/buildKnowledgeBackfillManifest');
const { prepareSourceText, stripJapaneseRuby } = require('../../services/kg/domain/sourceTextQuality');
const { buildKnowledgePointIdentity, buildSurfaceIdentity } = require('../../services/kg/domain/knowledgeIdentity');

const NOW = '2026-07-16T04:00:00.000Z';
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

function seedSources(db) {
  const generationId = Number(db.prepare(`
    INSERT INTO generations(
      phrase, phrase_language, card_type, source_mode, llm_provider, llm_model,
      folder_name, base_filename, md_file_path, html_file_path, meta_file_path,
      markdown_content, content_hash, en_translation, ja_translation, zh_translation,
      generation_date, request_id
    ) VALUES ('handoff', 'en', 'trilingual', 'input', 'deepseek', 'deepseek-v4-pro',
      '20260716', 'dry-run', '/tmp/dry-run.md', '/tmp/dry-run.html', '/tmp/dry-run.json',
      '# handoff', ?, 'handoff', '<ruby>引<rt>ひ</rt></ruby>き<ruby>継<rt>つ</rt></ruby>ぐ', '交接',
      '2026-07-16', 'kg-p1-dry-run')
  `).run(HASH_A).lastInsertRowid);
  db.prepare(`
    INSERT INTO learning_source_admissions(
      generation_id, status, content_hash, reasons_json, decision_version, state_version,
      materialization_disposition, identity_anchor_generation_id, admission_source,
      evaluated_at_utc, created_at_utc, updated_at_utc
    ) VALUES (?, 'eligible', ?, '[]', 'fixture-v1', 'fixture-v1',
      'create-items', ?, 'manual', ?, ?, ?)
  `).run(generationId, HASH_A, generationId, NOW, NOW, NOW);
  const insertItem = db.prepare(`
    INSERT INTO study_items(
      generation_id, source_generation_id, unit_key, unit_kind, unit_locator_json,
      content_hash, content_revision, lifecycle, created_at_utc, updated_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, 1, 'active', ?, ?)
  `);
  insertItem.run(generationId, generationId, 'en', 'trilingual_en', '{}', HASH_A, NOW, NOW);
  insertItem.run(generationId, generationId, 'ja', 'trilingual_ja', '{}', HASH_A, NOW, NOW);
  insertItem.run(generationId, generationId, 'whole', 'whole_card', '{}', HASH_A, NOW, NOW);

  const courseId = Number(db.prepare(`
    INSERT INTO textbook_courses(course_key, title, source_notice, created_at_utc, updated_at_utc)
    VALUES ('fixture-course', 'Fixture Course', 'Synthetic test data', ?, ?)
  `).run(NOW, NOW).lastInsertRowid);
  const trackId = Number(db.prepare(`
    INSERT INTO textbook_tracks(
      course_id, track_number, title, display_order, status, created_at_utc, updated_at_utc
    ) VALUES (?, 1, 'Morning', 1, 'published', ?, ?)
  `).run(courseId, NOW, NOW).lastInsertRowid);
  const revisionId = Number(db.prepare(`
    INSERT INTO textbook_track_revisions(
      track_id, revision_number, status, origin, manifest_schema_version,
      manifest_relative_path, manifest_hash, source_fingerprint, content_hash,
      projection_hash, expression_count, skill_name, skill_version,
      skill_input_summary_json, change_summary_json, created_at_utc, verified_at_utc
    ) VALUES (?, 1, 'published', 'import', 'fixture/v1', 'fixture/manifest.json', ?, ?, ?,
      ?, 1, 'fixture', '1', '{}', '{}', ?, ?)
  `).run(trackId, HASH_A, HASH_B, HASH_A, HASH_B, NOW, NOW).lastInsertRowid);
  const expressionId = Number(db.prepare(`
    INSERT INTO textbook_expressions(
      track_id, expression_key, lifecycle, created_revision_id, created_at_utc, updated_at_utc
    ) VALUES (?, 'expr:01', 'active', ?, ?, ?)
  `).run(trackId, revisionId, NOW, NOW).lastInsertRowid);
  db.prepare(`
    INSERT INTO textbook_expression_revisions(
      revision_id, expression_id, display_ordinal, official_en_text, official_ja_text,
      zh_cue_text, ja_ruby_html, phrase_analysis_json, grammar_points_json,
      confidence_json, source_spans_json, provenance_json, en_unit_hash, ja_unit_hash,
      created_at_utc
    ) VALUES (?, ?, 1, 'Good morning.', 'おはようございます。', '早上好。', 'おはようございます。',
      '{}', '[]', '{}', '[]', '{}', ?, ?, ?)
  `).run(revisionId, expressionId, HASH_A, HASH_B, NOW);
  db.prepare('UPDATE textbook_tracks SET current_revision_id = ? WHERE id = ?').run(revisionId, trackId);
}

test.after(() => databaseModule.close());

test('source extraction limits Markdown to scenarios and batches only requested textbook revisions', () => {
  const database = new DatabaseService(':memory:');
  const db = database.db;
  try {
    seedSources(db);
    const generation = db.prepare('SELECT id FROM generations').pluck().get();
    const revision = db.prepare('SELECT id FROM textbook_expression_revisions').pluck().get();
    db.prepare('UPDATE generations SET markdown_content=? WHERE id=?').run(
      '### 01.\n- **英文**: Test scene.\n- **日本語**: テスト。', generation);
    const insert = db.prepare(`INSERT INTO study_items(generation_id, source_generation_id, unit_key,
      unit_kind, unit_locator_json, content_hash, content_revision, lifecycle, created_at_utc, updated_at_utc)
      VALUES (?, ?, ?, ?, ?, ?, 1, 'active', ?, ?)`);
    const add = (key, kind, locator) => Number(insert.run(generation, generation, key, kind,
      JSON.stringify(locator), HASH_A, NOW, NOW).lastInsertRowid);
    add('scene', 'scenario_bilingual', { sourceHeading: '01' });
    for (let i = 0; i < 501; i++) add('missing-' + i, 'textbook_en', { expressionRevisionId: revision + i + 1 });
    const en = add('book-en', 'textbook_en', { expressionRevisionId: String(revision) });
    const ja = add('book-ja', 'textbook_ja', { expressionRevisionId: revision });

    let expressionReads = 0;
    let unusedMarkdownBytes = 0;
    const observed = { prepare(sql) {
      const stmt = db.prepare(sql);
      if (/FROM textbook_expression_revisions\b/i.test(sql)) {
        const count = method => (...args) => { expressionReads++; return stmt[method](...args); };
        return { get: count('get'), all: count('all') };
      }
      if (!/FROM study_items item\b/i.test(sql)) return stmt;
      return { all(...args) {
        const rows = stmt.all(...args);
        for (const row of rows) if (row.unit_kind !== 'scenario_bilingual') {
          unusedMarkdownBytes += Buffer.byteLength(row.markdown_content || '');
        }
        return rows;
      } };
    } };
    const result = studyItemSources(observed);
    assert.equal(result.unresolved.filter(s => s.reason === 'textbook-expression-revision-missing').length, 501);
    assert.deepEqual(result.sources.filter(s => s.locator.unitKind === 'scenario_bilingual').map(s => s.text),
      ['Test scene.', 'テスト。']);
    const book = result.sources.filter(s => [en, ja].includes(s.sourceRefId));
    assert.deepEqual(book.map(s => [s.language, s.text]), [['en', 'Good morning.'], ['ja', 'おはようございます。']]);
    assert.ok(expressionReads > 0 && expressionReads < 5, `unexpected textbook queries: ${expressionReads}`);
    assert.equal(unusedMarkdownBytes, 0);
    expressionReads = 0;
    assert.deepEqual(studyItemSources(observed, { sourceRefIds: [ja] }), { sources: [book[1]], rowCount: 1, unresolved: [] });
    assert.equal(expressionReads, 1);
  } finally {
    database.close();
  }
});

test('KG source preparation strips Japanese ruby and rejects target-language or markup drift', () => {
  assert.equal(stripJapaneseRuby('<ruby>引<rt>ひ</rt></ruby>き<ruby>継<rt>つ</rt></ruby>ぐ'), '引き継ぐ');
  assert.deepEqual(
    prepareSourceText('<ruby>引<rt>ひ</rt></ruby>き<ruby>継<rt>つ</rt></ruby>ぐ', 'ja'),
    { status: 'ready', text: '引き継ぐ' }
  );
  assert.equal(prepareSourceText('仓鼠', 'en').reason, 'source-language-mismatch');
  assert.equal(prepareSourceText('API', 'ja').reason, 'source-language-mismatch');
  assert.equal(prepareSourceText('<span>handoff</span>', 'en').reason, 'source-markup-unsupported');
});

test('KG-P1 backfill builds a stable read-only manifest from eligible and textbook sources', async () => {
  const database = new DatabaseService(':memory:');
  try {
    seedSources(database.db);
    const analyzedJapanese = [];
    const analyzeJapanese = async (text) => {
      analyzedJapanese.push(text);
      const pointIdentity = buildKnowledgePointIdentity({
        kpKind: 'lexeme', language: 'ja', canonicalForm: text, canonicalReading: 'ひきつぐ',
      });
      return {
        status: 'resolved',
        pointIdentity,
        surfaceIdentity: buildSurfaceIdentity({ language: 'ja', surfaceText: text, reading: 'ひきつぐ' }),
        relation: { linkKind: 'canonical', formKind: 'dictionary' },
        analyzer: { id: 'fixture', version: '1', ruleVersion: 'fixture-v1' },
      };
    };
    const before = database.db.prepare('SELECT COUNT(*) AS count FROM kg_points').get().count;
    const first = await buildKnowledgeBackfillManifest({ db: database.db, now: NOW, analyzeJapanese });
    const second = await buildKnowledgeBackfillManifest({ db: database.db, now: NOW, analyzeJapanese });
    const later = await buildKnowledgeBackfillManifest({ db: database.db, now: '2026-07-17T03:00:00.000Z', analyzeJapanese });
    const after = database.db.prepare('SELECT COUNT(*) AS count FROM kg_points').get().count;

    assert.equal(before, 0);
    assert.equal(after, 0);
    assert.equal(first.mode, 'read-only-dry-run');
    assert.equal(first.summary.activeEligibleStudyItems, 3);
    assert.equal(first.summary.extractedStudyItemSources, 2);
    assert.equal(first.summary.publishedTextbookSources, 2);
    assert.equal(first.summary.resolvedCandidates, 4);
    assert.equal(first.summary.unresolvedCandidates, 1);
    assert.equal(first.unresolved[0].reason, 'whole-card-extractor-unavailable');
    assert.ok(first.candidates.every((candidate) => !/<\/?(?:ruby|rt)\b/iu.test(candidate.source.text)));
    assert.deepEqual(analyzedJapanese, ['引き継ぐ', '引き継ぐ', '引き継ぐ']);
    assert.equal(first.manifestHash, second.manifestHash);
    assert.equal(first.manifestHash, later.manifestHash);
  } finally {
    database.close();
  }
});
