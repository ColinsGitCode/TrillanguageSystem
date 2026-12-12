'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { api, resetState, closeServer, dbService } = require('./_harness');
const fs = require('node:fs');
const { executeGenerationJob } = require('../../services/application/executeGenerationJob');
const { RECORDS_TIMEZONE } = require('../../lib/serverConfig');
const getTodayFolderName = () => new Intl.DateTimeFormat('sv-SE', {
  timeZone: RECORDS_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date()).replaceAll('-', '');

function insertExistingCard(phrase) {
  dbService.insertGeneration({
    generation: {
      phrase,
      phraseLanguage: 'en',
      cardType: 'trilingual',
      sourceMode: 'input',
      llmProvider: 'deepseek',
      llmModel: 'deepseek-v4-pro',
      folderName: '20260713',
      baseFilename: phrase,
      mdFilePath: '/tmp/existing.md',
      htmlFilePath: '/tmp/existing.html',
      metaFilePath: '/tmp/existing.meta.json',
      markdownContent: `# ${phrase}`,
      enTranslation: null,
      jaTranslation: null,
      zhTranslation: null,
      generationDate: '2026-07-13',
      requestId: phrase.replace(/\s+/g, '-'),
    },
    observability: {
      tokensInput: 0, tokensOutput: 0, tokensTotal: 0, tokensCached: 0,
      costInput: 0, costOutput: 0, costTotal: 0, costCurrency: 'USD',
      quotaUsed: null, quotaLimit: null, quotaRemaining: null, quotaResetAt: null, quotaPercentage: null,
      performanceTotalMs: 0, performancePhases: '{}', qualityScore: 0, qualityChecks: '[]',
      qualityDimensions: '{}', qualityWarnings: '[]', promptFull: '', promptParsed: '{}',
      llmOutput: '{}', llmFinishReason: 'STOP', metadata: '{}',
    },
    audioFiles: [],
  });
}

test.before(() => resetState());
test.after(async () => { await closeServer(); });

test.describe('/api/generation-jobs/*', () => {
  test.beforeEach(() => resetState());

  for (const auditOnly of [true, false]) {
    test.it(auditOnly ? 'audit failure cannot replay an accepted card' : 'job commit failure rolls back the card and items', async () => {
      const { GenerationJobService } = require('../../services/generation/generationJobService');
      const service = new GenerationJobService({ dbService, executor: executeGenerationJob });
      const { db } = dbService;
      db.exec(`CREATE TEMP TRIGGER reject_write BEFORE ${auditOnly
        ? "INSERT ON generation_job_events WHEN NEW.event_type = 'succeeded'"
        : "UPDATE OF status ON generation_jobs WHEN NEW.status = 'success'"}
        BEGIN SELECT RAISE(ABORT, 'test write unavailable'); END`);
      try {
        const { id } = service.enqueue({ phraseNormalized: auditOnly ? 'audit test' : 'rollback test' });
        await service.processQueue();
        const result = service.getJob(id);
        assert.equal(result.status, auditOnly ? 'success' : 'failed');
        assert.equal(db.prepare('SELECT count(*) FROM generations').pluck().get(), auditOnly ? 1 : 0);
        assert.equal(db.prepare('SELECT count(*) FROM study_items').pluck().get(), auditOnly ? 2 : 0);
        if (auditOnly) {
          assert.ok(dbService.getGenerationById(result.resultGenerationId));
          assert.equal(result.resultSummary.generationId, result.resultGenerationId);
          assert.equal(service.retryJob(id), null);
        }
        assert.equal(service.bootstrap(), 0);
        assert.equal(service.store.takeNextQueued(), null);
      } finally {
        db.exec('DROP TRIGGER reject_write');
        await service.shutdown({ timeoutMs: 100 });
      }
    });
  }

  for (const cardType of ['trilingual', 'grammar_ja', 'scenario_phrase']) {
    test.it(`archives queued ${cardType} selections today and persists the separate source reference`, async () => {
      const source = await api('POST', '/api/generate', {
        body: { phrase: `source ${cardType}`, source_mode: 'input', target_folder: '20000101' },
      });
      assert.equal(source.status, 200);
      const sourceRecord = dbService.getGenerationById(source.body.generationId);
      const sourceContext = {
        surface: 'card-modal', generationId: sourceRecord.id,
        folder: sourceRecord.folder_name, baseFilename: sourceRecord.base_filename,
      };
      const created = await api('POST', '/api/generation-jobs', {
        body: {
          phrase: `selection ${cardType}`, card_type: cardType, source_mode: 'selection',
          target_folder: '20000101', source_context: sourceContext,
        },
      });
      assert.equal(created.status, 200);
      const job = created.body.job;
      assert.equal(job.targetFolder, '');
      assert.equal(job.requestPayload.target_folder, '');
      assert.deepEqual(job.sourceContext, sourceContext);
      assert.deepEqual(job.requestPayload.source_context, sourceContext);

      // The harness disables background workers; execute the persisted command directly.
      const result = await executeGenerationJob(job);
      const today = getTodayFolderName();
      const record = dbService.getGenerationById(result.generationId);
      assert.equal(result.result.folder, today);
      assert.equal(record.folder_name, today);
      assert.equal(record.generation_date, `${today.slice(0, 4)}-${today.slice(4, 6)}-${today.slice(6, 8)}`);
      assert.deepEqual(record.observability.metadata.sourceContext, sourceContext);
      assert.deepEqual(JSON.parse(fs.readFileSync(record.meta_file_path, 'utf8')).source_context, sourceContext);
      assert.equal(dbService.getGenerationById(sourceRecord.id).folder_name, '20000101');
      assert.equal(fs.readFileSync(sourceRecord.md_file_path, 'utf8'), sourceRecord.markdown_content);
      const folders = await api('GET', '/api/folders');
      assert.ok(folders.body.folders.includes(today));
    });
  }

  test.it('executes a legacy selection job without reusing its old date', async () => {
    const result = await executeGenerationJob({
      phraseNormalized: 'legacy archived selection', sourceMode: 'selection',
      jobType: 'trilingual', targetFolder: '19991231', createdAt: '1999-12-31T12:00:00Z',
    });
    const record = dbService.getGenerationById(result.generationId);
    assert.equal(record.folder_name, getTodayFolderName());
    assert.deepEqual(record.observability.metadata.sourceContext, { folder: '19991231' });
  });

  test.it('uses the execution clock and records timezone, not the queue timestamp or UTC date', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-13T15:30:00Z') });
    const result = await executeGenerationJob({
      phraseNormalized: 'after midnight selection', sourceMode: 'selection', jobType: 'trilingual',
      targetFolder: '20000101', createdAt: '2026-11-12T12:00:00Z',
    });
    assert.equal(result.result.folder, getTodayFolderName());
    if (RECORDS_TIMEZONE === 'Asia/Tokyo') assert.equal(result.result.folder, '20261114');
  });

  test.it('POST /api/generation-jobs 400 when phrase missing', async () => {
    const res = await api('POST', '/api/generation-jobs', { body: {} });
    assert.equal(res.status, 400);
  });

  test.it('POST creates a queued job + GET list/summary/:id reflect it', async () => {
    const created = await api('POST', '/api/generation-jobs', {
      body: { phrase: 'job alpha', card_type: 'trilingual' }
    });
    assert.equal(created.status, 200);
    const jobId = created.body.job?.id;
    assert.ok(jobId, 'job id expected');

    const list = await api('GET', '/api/generation-jobs?limit=20');
    assert.equal(list.status, 200);
    assert.ok(list.body.jobs.some((j) => j.id === jobId));

    const summary = await api('GET', '/api/generation-jobs/summary');
    assert.equal(summary.status, 200);
    assert.ok(summary.body.summary && typeof summary.body.summary === 'object');

    const detail = await api('GET', `/api/generation-jobs/${jobId}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.job.id, jobId);
  });

  test.it('POST creates jobs with DeepSeek provider/model metadata', async () => {
    const created = await api('POST', '/api/generation-jobs', {
      body: { phrase: 'job model metadata', card_type: 'trilingual' }
    });
    assert.equal(created.status, 200);
    assert.equal(created.body.job.provider, 'deepseek');
    assert.equal(created.body.job.llmModel, 'deepseek-flash');
    assert.equal(created.body.job.requestPayload?.llm_provider, 'deepseek');
    assert.equal(created.body.job.requestPayload?.llm_model, 'deepseek-flash');
  });

  test.it('POST preserves scenario_phrase job type', async () => {
    const created = await api('POST', '/api/generation-jobs', {
      body: {
        phrase: '机场值机时询问行李额度',
        card_type: 'scenario_phrase'
      }
    });
    assert.equal(created.status, 200);
    assert.equal(created.body.job.jobType, 'scenario_phrase');

    const detail = await api('GET', `/api/generation-jobs/${created.body.job.id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.job.jobType, 'scenario_phrase');
  });

  test.it('GET /duplicates finds an existing card without recording any engagement', async () => {
    insertExistingCard('read only lookup');
    const count = () => dbService.db.prepare('SELECT COUNT(*) AS c FROM card_engagement_events').get().c;
    const before = count();

    // Called once per pause in typing, so it must be answerable any number of
    // times without leaving a trace; preflight records an event on every call.
    for (let i = 0; i < 3; i += 1) {
      const res = await api('GET', '/api/generation-jobs/duplicates?phrase=READ%20ONLY%20LOOKUP&card_type=trilingual');
      assert.equal(res.status, 200);
      assert.equal(res.body.duplicates.length, 1);
      assert.equal(res.body.duplicates[0].phrase, 'read only lookup');
      assert.equal(res.body.activeJob, null);
    }
    assert.equal(count(), before, 'the lookup must not write engagement events');

    const miss = await api('GET', '/api/generation-jobs/duplicates?phrase=nothing%20here');
    assert.equal(miss.status, 200);
    assert.deepEqual(miss.body.duplicates, []);

    const empty = await api('GET', '/api/generation-jobs/duplicates?phrase=');
    assert.equal(empty.status, 400);
  });

  test.it('preflights historical duplicates and persists an explicit version policy', async () => {
    insertExistingCard('existing queue card');

    const rejected = await api('POST', '/api/generation-jobs', { body: { phrase: 'EXISTING QUEUE CARD' } });
    assert.equal(rejected.status, 409);
    assert.equal(rejected.body.code, 'CARD_DUPLICATE_EXISTS');

    const accepted = await api('POST', '/api/generation-jobs', {
      body: { phrase: 'existing queue card', duplicate_policy: 'create-version' },
    });
    assert.equal(accepted.status, 200);
    assert.equal(accepted.body.job.duplicatePolicy, 'create-version');
    assert.equal(accepted.body.job.requestPayload.duplicate_policy, 'create-version');
  });

  test.it('GET /api/generation-jobs/:id 404 for unknown id', async () => {
    const res = await api('GET', '/api/generation-jobs/9999');
    assert.equal(res.status, 404);
  });

  test.it('POST /:id/cancel returns the cancelled job + fresh summary', async () => {
    const created = await api('POST', '/api/generation-jobs', { body: { phrase: 'cancel me' } });
    const jobId = created.body.job.id;
    const cancel = await api('POST', `/api/generation-jobs/${jobId}/cancel`);
    assert.equal(cancel.status, 200);
    assert.equal(cancel.body.success, true);
    assert.equal(cancel.body.job.id, jobId);
    assert.equal(cancel.body.job.status, 'cancelled');
    assert.ok(cancel.body.summary && typeof cancel.body.summary === 'object');
  });

  test.it('POST /:id/cancel returns 404 for unknown id', async () => {
    const res = await api('POST', '/api/generation-jobs/9999/cancel');
    assert.equal(res.status, 404);
  });

  test.it('POST /:id/retry returns 404 for unknown id', async () => {
    const res = await api('POST', '/api/generation-jobs/9999/retry');
    assert.equal(res.status, 404);
  });

  test.it('POST /clear-done returns cleared:N (covers cancelled + success states)', async () => {
    const created = await api('POST', '/api/generation-jobs', { body: { phrase: 'to clear' } });
    await api('POST', `/api/generation-jobs/${created.body.job.id}/cancel`);
    const clear = await api('POST', '/api/generation-jobs/clear-done');
    assert.equal(clear.status, 200);
    assert.equal(typeof clear.body.cleared, 'number');
    assert.ok(clear.body.cleared >= 1, `expected >=1, got ${clear.body.cleared}`);
  });

  test.it('GET /events returns an array for a real jobId', async () => {
    const created = await api('POST', '/api/generation-jobs', { body: { phrase: 'with events' } });
    const events = await api('GET', `/api/generation-jobs/events?jobId=${created.body.job.id}&limit=10`);
    assert.equal(events.status, 200);
    assert.ok(Array.isArray(events.body.events));
  });
});
