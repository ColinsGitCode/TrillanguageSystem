'use strict';

process.env.DB_PATH = ':memory:';
process.env.LOG_SILENT = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseService } = require('../../services/storage/databaseService');
const { GenerationJobService } = require('../../services/generation/generationJobService');
const { createGenerationJobStore } = require('../../services/generation/generationJobStore');

// The persistent queue as the generation job service uses it, bound to this database.
function jobRows(db) {
  return createGenerationJobStore({ dbService: db });
}

function jobPayload(phrase, overrides = {}) {
  return {
    jobType: 'trilingual',
    phraseRaw: phrase,
    phraseNormalized: phrase,
    sourceMode: 'input',
    provider: 'deepseek',
    llmModel: 'deepseek-v4-pro',
    maxRetries: 2,
    sourceContext: {},
    requestPayload: { phrase },
    ...overrides,
  };
}

async function waitFor(predicate, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('condition timed out');
}

test.describe('GenerationJobService', () => {
  test.it('executes a queued row directly and persists success metadata', async () => {
    const db = new DatabaseService(':memory:');
    const calls = [];
    const synced = [];
    const store = {
      ...jobRows(db),
      syncLinkedTextbookDerivation: (jobId) => { synced.push(jobId); return null; },
    };
    const service = new GenerationJobService({
      store,
      executor: async (job) => {
        calls.push(job.id);
        return {
          success: true,
          result: { folder: '2026.07.13', baseName: 'handoff' },
          provider_used: 'deepseek',
          observability: { metadata: { model: 'deepseek-v4-pro' } },
        };
      },
    });
    try {
      const job = service.enqueue(jobPayload('handoff'));
      const completed = await waitFor(() => {
        const current = jobRows(db).getById(job.id);
        return current.status === 'success' ? current : null;
      });
      await waitFor(() => !service.running);

      assert.deepEqual(calls, [job.id]);
      assert.deepEqual(synced, [job.id]);
      assert.equal(completed.resultGenerationId, null);
      assert.equal(completed.resultFolder, '2026.07.13');
      assert.equal(completed.resultBaseFilename, 'handoff');
      assert.deepEqual(
        jobRows(db).listEvents({ jobId: job.id, limit: 10 }).map((event) => event.eventType),
        ['created', 'picked', 'succeeded']
      );
    } finally {
      await service.shutdown({ timeoutMs: 100 });
      db.close();
    }
  });

  for (const code of ['SQLITE_BUSY', 'SQLITE_IOERR']) {
    test.it(`does not replay a committed result when its success event fails with ${code}`, async () => {
      const db = new DatabaseService(':memory:');
      const rows = jobRows(db);
      const synced = [];
      let executions = 0;
      const service = new GenerationJobService({
        store: {
          ...rows,
          appendEvent(id, type, payload) {
            if (type === 'succeeded') throw Object.assign(new Error('audit unavailable'), { code });
            return rows.appendEvent(id, type, payload);
          },
          syncLinkedTextbookDerivation: id => synced.push(id),
        },
        executor: async () => {
          executions++;
          const result = db.db.prepare(`
            INSERT INTO generations (phrase, llm_provider, folder_name, base_filename,
              md_file_path, html_file_path, markdown_content, content_hash)
            VALUES ('fixture', 'stub', 'test', 'card', 'card.md', 'card.html', 'test', ?)
          `).run('a'.repeat(64));
          return { success: true, generationId: result.lastInsertRowid };
        },
      });
      try {
        const { id } = service.enqueue(jobPayload('fixture'));
        await service.processQueue();
        const job = rows.getById(id);
        assert.equal(job.status, 'success');
        assert.equal(job.resultGenerationId, 1);
        assert.equal(job.resultSummary.success, true);
        assert.equal(service.bootstrap(), 0);
        assert.equal(rows.takeNextQueued(), null);
        assert.equal(executions, 1);
        assert.deepEqual(synced, [id]);
      } finally {
        await service.shutdown({ timeoutMs: 100 });
        db.close();
      }
    });
  }

  test.it('syncs a linked textbook derivation after a terminal failure', async () => {
    const db = new DatabaseService(':memory:');
    const synced = [];
    const store = {
      ...jobRows(db),
      syncLinkedTextbookDerivation: (jobId) => { synced.push(jobId); return null; },
    };
    const service = new GenerationJobService({
      store,
      executor: async () => { throw new Error('terminal failure'); },
    });
    try {
      const job = service.enqueue(jobPayload('failed textbook selection', { maxRetries: 0 }));
      const failed = await waitFor(() => {
        const current = jobRows(db).getById(job.id);
        return current.status === 'failed' ? current : null;
      });
      assert.equal(failed.errorMessage, 'terminal failure');
      assert.deepEqual(synced, [job.id]);
    } finally {
      await service.shutdown({ timeoutMs: 100 });
      db.close();
    }
  });

  test.it('drains the active job during shutdown and leaves later jobs queued', async () => {
    const db = new DatabaseService(':memory:');
    let releaseFirst;
    let markStarted;
    const started = new Promise((resolve) => { markStarted = resolve; });
    const gate = new Promise((resolve) => { releaseFirst = resolve; });
    const executed = [];
    const service = new GenerationJobService({
      dbService: db,
      executor: async (job) => {
        executed.push(job.phraseNormalized);
        markStarted();
        await gate;
        return { success: true };
      },
    });
    try {
      const first = service.enqueue(jobPayload('first'));
      // The worker wakeup is unref'ed; keep this HTTP-free test alive until it runs.
      await waitFor(() => service.running);
      await started;
      const second = service.enqueue(jobPayload('second'));

      const shutdownPromise = service.shutdown({ timeoutMs: 500 });
      releaseFirst();
      const shutdownResult = await shutdownPromise;

      assert.deepEqual(shutdownResult, { drained: true, currentJobId: null });
      assert.deepEqual(executed, ['first']);
      assert.equal(jobRows(db).getById(first.id).status, 'success');
      assert.equal(jobRows(db).getById(second.id).status, 'queued');
      assert.throws(
        () => service.enqueue(jobPayload('third')),
        { code: 'GENERATION_WORKER_SHUTTING_DOWN' }
      );
    } finally {
      releaseFirst();
      db.close();
    }
  });

  test.it('reports the active job when drain exceeds its timeout', async () => {
    const db = new DatabaseService(':memory:');
    let release;
    let markStarted;
    const started = new Promise((resolve) => { markStarted = resolve; });
    const gate = new Promise((resolve) => { release = resolve; });
    const service = new GenerationJobService({
      dbService: db,
      executor: async () => {
        markStarted();
        await gate;
        return { success: true };
      },
    });
    try {
      const job = service.enqueue(jobPayload('slow'));
      await waitFor(() => service.running);
      await started;
      assert.deepEqual(
        await service.shutdown({ timeoutMs: 5 }),
        { drained: false, currentJobId: job.id }
      );
      release();
      await waitFor(() => !service.running);
    } finally {
      release();
      db.close();
    }
  });

  test.it('recovers stale running jobs during bootstrap', () => {
    const db = new DatabaseService(':memory:');
    const queued = jobRows(db).create(jobPayload('recover-on-start'));
    jobRows(db).takeNextQueued();
    const service = new GenerationJobService({ dbService: db });
    try {
      assert.equal(service.bootstrap(), 1);
      assert.equal(service.bootstrap(), 0);
      assert.equal(jobRows(db).getById(queued.id).status, 'queued');
    } finally {
      service.resetForTests();
      db.close();
    }
  });

  test.it('classifies SQLite contention as a bounded retryable failure', () => {
    const service = new GenerationJobService({ dbService: {} });
    const error = Object.assign(new Error('database is locked'), { code: 'SQLITE_LOCKED' });
    assert.deepEqual(service.classifyTransientError(error), {
      retryable: true,
      code: 'SQLITE_BUSY',
      status: null,
    });
    assert.equal(service.getRetryDelayMs({ attempts: 1 }, 'SQLITE_BUSY'), 500);
  });

  test.it('uses structured provider codes for direct-call retry decisions', () => {
    const service = new GenerationJobService({ dbService: {} });
    const error = Object.assign(new Error('upstream timed out'), {
      code: 'LLM_TIMEOUT',
      status: 504,
    });
    assert.deepEqual(service.classifyTransientError(error), {
      retryable: true,
      code: 'LLM_TIMEOUT',
      status: 504,
    });
  });

  test.it('decides provider retries from codes and HTTP status, never from message text', () => {
    const service = new GenerationJobService({ dbService: {} });
    assert.deepEqual(
      service.classifyTransientError(Object.assign(new Error('busy'), { code: 'MODEL_CAPACITY_EXHAUSTED', status: 429 })),
      { retryable: true, code: 'MODEL_CAPACITY_EXHAUSTED', status: 429 }
    );
    assert.deepEqual(
      service.classifyTransientError(Object.assign(new Error('slow down'), { status: 429 })),
      { retryable: true, code: 'RATE_LIMITED', status: 429 }
    );
    assert.deepEqual(
      service.classifyTransientError(new Error('No capacity available for model; rate limited')),
      { retryable: false, code: '', status: null }
    );
  });

  test.it('re-rolls card validation failures instead of failing on one bad generation', () => {
    const service = new GenerationJobService({ dbService: {} });
    const error = Object.assign(
      new Error('DeepSeek markdown response failed card validation: scenario_phrase requires exactly 20 expression blocks'),
      { code: 'CARD_VALIDATION_FAILED' }
    );
    assert.deepEqual(service.classifyTransientError(error), {
      retryable: true,
      code: 'CARD_VALIDATION_FAILED',
      status: null,
    });
  });

  test.it('backs off card validation re-rolls faster than provider capacity waits', () => {
    const service = new GenerationJobService({ dbService: {} });
    assert.equal(service.getRetryDelayMs({ attempts: 1 }, 'CARD_VALIDATION_FAILED'), 2_000);
    assert.equal(service.getRetryDelayMs({ attempts: 2 }, 'CARD_VALIDATION_FAILED'), 4_000);
    // Capacity/rate-limit backoff stays on the slow path.
    assert.equal(service.getRetryDelayMs({ attempts: 1 }, 'RATE_LIMITED'), 60_000);
  });

  test.it('still fails permanently on errors that a re-roll cannot fix', () => {
    const service = new GenerationJobService({ dbService: {} });
    assert.deepEqual(service.classifyTransientError(new Error('Invalid folder name')), {
      retryable: false,
      code: '',
      status: null,
    });
  });
});
